/**
 * Pure analysis of parsed transactions. No I/O: tests drive every branch with fixtures.
 *
 * Bet payments: a bet counts only when the transaction that carries its
 * reference moved exactly the quoted amount of the market's mint into a token
 * account owned by the pool wallet, signed by the wallet that placed the bet.
 *
 * Settlement batches: a batch is verified when its memo commits to the
 * receipt hash and its token transfers are exactly the planned ones.
 */

import {
  MEMO_PROGRAM,
  MEMO_V1_PROGRAM,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  type ParsedInstruction,
  type ParsedTransaction,
} from './chain.js';
import type { PaymentProof, PlannedTransfer, RejectCode } from './types.js';

export interface TokenTransfer {
  source: string | null;
  destination: string;
  amount: bigint;
  mint: string | null;
  authority: string | null;
}

interface Info {
  source?: unknown;
  destination?: unknown;
  mint?: unknown;
  authority?: unknown;
  multisigAuthority?: unknown;
  amount?: unknown;
  tokenAmount?: { amount?: unknown };
  memo?: unknown;
}

function parsedOf(ix: ParsedInstruction): { type: string; info: Info } | null {
  const parsed = ix.parsed;
  if (parsed && typeof parsed === 'object' && typeof (parsed as { type?: unknown }).type === 'string') {
    return { type: (parsed as { type: string }).type, info: ((parsed as { info?: Info }).info ?? {}) as Info };
  }
  return null;
}

export function allInstructions(tx: ParsedTransaction): ParsedInstruction[] {
  const top = tx.transaction?.message?.instructions ?? [];
  const inner = (tx.meta?.innerInstructions ?? []).flatMap((g) => g.instructions ?? []);
  return [...top, ...inner];
}

export function accountKeys(tx: ParsedTransaction): string[] {
  const keys = (tx.transaction?.message?.accountKeys ?? []).map((k) => k.pubkey);
  for (const addr of [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])]) {
    if (!keys.includes(addr)) keys.push(addr);
  }
  return keys;
}

export function tokenTransfers(tx: ParsedTransaction): TokenTransfer[] {
  const out: TokenTransfer[] = [];
  for (const ix of allInstructions(tx)) {
    const isToken = ix.programId === TOKEN_PROGRAM || ix.programId === TOKEN_2022_PROGRAM || ix.program === 'spl-token';
    if (!isToken) continue;
    const parsed = parsedOf(ix);
    if (!parsed || (parsed.type !== 'transfer' && parsed.type !== 'transferChecked')) continue;
    const { info } = parsed;
    const raw = info.tokenAmount?.amount ?? info.amount;
    if (typeof info.destination !== 'string' || typeof raw !== 'string' || !/^\d+$/.test(raw)) continue;
    // A Solana Pay wallet appends the reference to the transfer instruction as an
    // extra read-only key; jsonParsed then reports the owner as multisigAuthority.
    const authority =
      typeof info.authority === 'string' ? info.authority : typeof info.multisigAuthority === 'string' ? info.multisigAuthority : null;
    out.push({
      source: typeof info.source === 'string' ? info.source : null,
      destination: info.destination,
      amount: BigInt(raw),
      mint: typeof info.mint === 'string' ? info.mint : null,
      authority,
    });
  }
  return out;
}

/** Owner and mint of a token account, read from the transaction's own balance tables. */
export function tokenAccountMeta(tx: ParsedTransaction, account: string): { mint: string; owner: string | null } | null {
  const index = accountKeys(tx).indexOf(account);
  if (index < 0) return null;
  const row = [...(tx.meta?.postTokenBalances ?? []), ...(tx.meta?.preTokenBalances ?? [])].find((b) => b.accountIndex === index);
  return row ? { mint: row.mint, owner: row.owner ?? null } : null;
}

export function memosOf(tx: ParsedTransaction): string[] {
  const out: string[] = [];
  for (const ix of allInstructions(tx)) {
    if (ix.programId !== MEMO_PROGRAM && ix.programId !== MEMO_V1_PROGRAM && ix.program !== 'spl-memo') continue;
    if (typeof ix.parsed === 'string') out.push(ix.parsed);
    else if (typeof parsedOf(ix)?.info.memo === 'string') out.push(parsedOf(ix)!.info.memo as string);
  }
  return out;
}

export interface BetExpectation {
  reference: string;
  poolWallet: string;
  mint: string;
  amountBaseUnits: string;
  wallet: string;
}

export type BetVerdict = { ok: true; payment: PaymentProof } | { ok: false; code: RejectCode; detail: string };

export function analyzeBetTransaction(expect: BetExpectation, tx: ParsedTransaction, signature: string): BetVerdict {
  if (tx.meta?.err) return { ok: false, code: 'transaction_failed', detail: 'The transaction failed on chain.' };
  if (!accountKeys(tx).includes(expect.reference)) {
    return { ok: false, code: 'reference_mismatch', detail: `The transaction does not carry this bet's reference ${short(expect.reference)}.` };
  }
  const transfers = tokenTransfers(tx);
  if (!transfers.length) return { ok: false, code: 'no_transfer_found', detail: 'The transaction has no SPL token transfer.' };

  const resolved = transfers.map((t) => ({ t, meta: tokenAccountMeta(tx, t.destination) }));
  const toPool = resolved.filter((r) => r.meta?.owner === expect.poolWallet);
  if (!toPool.length) {
    return { ok: false, code: 'recipient_mismatch', detail: `No transfer went to a token account owned by the pool ${short(expect.poolWallet)}.` };
  }
  const rightMint = toPool.filter((r) => r.meta?.mint === expect.mint && (r.t.mint === null || r.t.mint === expect.mint));
  if (!rightMint.length) {
    return { ok: false, code: 'mint_mismatch', detail: `The transfer to the pool is not in mint ${short(expect.mint)}.` };
  }
  const want = BigInt(expect.amountBaseUnits);
  const exact = rightMint.find((r) => r.t.amount === want);
  if (!exact) {
    return {
      ok: false,
      code: 'amount_mismatch',
      detail: `Expected ${want} base units, the transaction moved ${rightMint.map((r) => r.t.amount.toString()).join(', ')}.`,
    };
  }
  const payer = exact.t.authority ?? (exact.t.source ? tokenAccountMeta(tx, exact.t.source)?.owner ?? null : null);
  if (payer !== expect.wallet) {
    return { ok: false, code: 'payer_mismatch', detail: `The bet was quoted for ${short(expect.wallet)} but ${short(payer ?? 'unknown')} paid.` };
  }
  return {
    ok: true,
    payment: {
      signature,
      slot: tx.slot ?? null,
      blockTime: tx.blockTime ?? null,
      payer,
      amountBaseUnits: exact.t.amount.toString(),
      memo: memosOf(tx)[0] ?? null,
    },
  };
}

export interface BatchCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** Check one settlement transaction against its planned transfers and expected memo. */
export function analyzeSettlementTransaction(
  tx: ParsedTransaction,
  expected: { memo: string; poolWallet: string; mint: string; transfers: PlannedTransfer[] },
): BatchCheck[] {
  const checks: BatchCheck[] = [];
  checks.push({ name: 'succeeded', ok: !tx.meta?.err, detail: tx.meta?.err ? 'The transaction failed on chain.' : 'meta.err is null' });

  const memos = memosOf(tx);
  const memoOk = memos.includes(expected.memo);
  checks.push({
    name: 'memo_commits_to_receipt_hash',
    ok: memoOk,
    detail: memoOk ? expected.memo : `Expected memo "${expected.memo}", found ${memos.length ? memos.map((m) => `"${m}"`).join(', ') : 'none'}.`,
  });

  const transfers = tokenTransfers(tx).map((t) => ({ t, dest: tokenAccountMeta(tx, t.destination), src: t.source ? tokenAccountMeta(tx, t.source) : null }));
  const fromPool = transfers.filter((r) => (r.t.authority ?? r.src?.owner) === expected.poolWallet);
  const remaining = [...fromPool];
  const missing: string[] = [];
  for (const plan of expected.transfers) {
    const i = remaining.findIndex(
      (r) => r.dest?.owner === plan.wallet && r.dest?.mint === expected.mint && r.t.amount === BigInt(plan.amount),
    );
    if (i < 0) missing.push(`${plan.kind} ${plan.amount} -> ${short(plan.wallet)}`);
    else remaining.splice(i, 1);
  }
  const transfersOk = missing.length === 0 && remaining.length === 0;
  checks.push({
    name: 'transfers_match_plan',
    ok: transfersOk,
    detail: transfersOk
      ? `${expected.transfers.length} planned transfer(s) found, no others from the pool.`
      : [missing.length ? `missing: ${missing.join('; ')}` : '', remaining.length ? `${remaining.length} unplanned transfer(s) from the pool` : '']
          .filter(Boolean)
          .join(' · '),
  });
  return checks;
}

export function short(value: string): string {
  return value.length > 12 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}
