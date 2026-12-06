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

import { PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import {
  MEMO_PROGRAM,
  MEMO_V1_PROGRAM,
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
  references: string[];
}

interface Info {
  source?: unknown;
  destination?: unknown;
  mint?: unknown;
  authority?: unknown;
  multisigAuthority?: unknown;
  signers?: unknown;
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
    if (ix.programId !== TOKEN_PROGRAM) continue;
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
      references: Array.isArray(info.signers) ? info.signers.filter((r): r is string => typeof r === 'string') : [],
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
    if (ix.programId !== MEMO_PROGRAM && ix.programId !== MEMO_V1_PROGRAM) continue;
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

/** A newly created ATA can have no pre-balance row. An absent post-balance cannot prove a credit. */
function balanceDelta(tx: ParsedTransaction, account: string, mint: string, owner: string): bigint | null {
  const index = accountKeys(tx).indexOf(account);
  const pre = tx.meta?.preTokenBalances?.find((b) => b.accountIndex === index);
  const post = tx.meta?.postTokenBalances?.find((b) => b.accountIndex === index);
  if (index < 0 || post?.mint !== mint || post?.owner !== owner || !post.uiTokenAmount) return null;
  if (pre && (pre.mint !== mint || pre.owner !== owner || !pre.uiTokenAmount)) return null;
  return BigInt(post.uiTokenAmount.amount) - BigInt(pre?.uiTokenAmount?.amount ?? '0');
}

function associatedAccount(mint: string, owner: string): string {
  return getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true).toBase58();
}

export function analyzeBetTransaction(expect: BetExpectation, tx: ParsedTransaction, signature: string): BetVerdict {
  if (tx.meta?.err !== null || tx.transaction.signatures[0] !== signature) {
    return { ok: false, code: 'transaction_failed', detail: 'The RPC did not return a successful transaction for this signature.' };
  }
  if (!tx.transaction.message.accountKeys.some((k) => k.pubkey === expect.reference && !k.signer && !k.writable)) {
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
  const poolAta = associatedAccount(expect.mint, expect.poolWallet);
  const linked = rightMint.filter((r) => r.t.destination === poolAta && r.t.references.includes(expect.reference));
  if (linked.length === 0) return { ok: false, code: 'reference_mismatch', detail: 'The pool ATA transfer itself must carry this payment reference.' };
  const want = BigInt(expect.amountBaseUnits);
  const exact = linked.find((r) => r.t.amount === want);
  if (!exact || balanceDelta(tx, poolAta, expect.mint, expect.poolWallet) !== want) {
    return {
      ok: false,
      code: 'amount_mismatch',
      detail: `Expected a net deposit of exactly ${want} base units in the pool ATA.`,
    };
  }
  const payer = exact.t.authority;
  if (!exact.t.source || tokenAccountMeta(tx, exact.t.source)?.owner !== expect.wallet || payer !== expect.wallet ||
      !tx.transaction.message.accountKeys.some((k) => k.pubkey === expect.wallet && k.signer)) {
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
  checks.push({ name: 'succeeded', ok: tx.meta?.err === null, detail: tx.meta?.err === null ? 'meta.err is null' : 'RPC success metadata is missing or records a failure.' });
  checks.push({ name: 'pool_signed', ok: tx.transaction.message.accountKeys.some((k) => k.pubkey === expected.poolWallet && k.signer), detail: 'Organizer signature on the batch.' });

  const memos = memosOf(tx);
  const memoOk = memos.includes(expected.memo);
  checks.push({
    name: 'memo_commits_to_receipt_hash',
    ok: memoOk,
    detail: memoOk ? expected.memo : `Expected memo "${expected.memo}", found ${memos.length ? memos.map((m) => `"${m}"`).join(', ') : 'none'}.`,
  });

  const transfers = tokenTransfers(tx).map((t) => ({ t, dest: tokenAccountMeta(tx, t.destination), src: t.source ? tokenAccountMeta(tx, t.source) : null }));
  const poolAta = associatedAccount(expected.mint, expected.poolWallet);
  const fromPool = transfers.filter((r) => r.t.authority === expected.poolWallet || r.src?.owner === expected.poolWallet);
  const remaining = [...fromPool];
  const missing: string[] = [];
  for (const plan of expected.transfers) {
    const i = remaining.findIndex(
      (r) => r.t.source === poolAta && r.t.authority === expected.poolWallet &&
        r.t.destination === associatedAccount(expected.mint, plan.wallet) && r.dest?.owner === plan.wallet &&
        r.dest?.mint === expected.mint && r.t.amount === BigInt(plan.amount),
    );
    if (i < 0) missing.push(`${plan.kind} ${plan.amount} -> ${short(plan.wallet)}`);
    else remaining.splice(i, 1);
  }
  const transfersOk = missing.length === 0 && remaining.length === 0;
  const credits = new Map<string, bigint>();
  for (const p of expected.transfers) credits.set(p.wallet, (credits.get(p.wallet) ?? 0n) + BigInt(p.amount));
  const credited = [...credits].every(([wallet, units]) =>
    balanceDelta(tx, associatedAccount(expected.mint, wallet), expected.mint, wallet) === units);
  const total = [...credits.values()].reduce((sum, units) => sum + units, 0n);
  const debited = credits.size === 0 || balanceDelta(tx, poolAta, expected.mint, expected.poolWallet) === -total;
  checks.push({ name: 'balances_match', ok: credited && debited, detail: 'Net recipient credits and the pool debit match the plan.' });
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
