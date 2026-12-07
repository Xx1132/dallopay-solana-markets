/**
 * Settlement receipts.
 *
 * The plan (who gets what, from which bets, under which outcome) is fixed
 * before any money moves. Its canonical JSON is hashed with sha256, and every
 * settlement transaction carries a Solana Memo that commits to that hash:
 *
 *   DPSR1 <receiptId> <batch>/<batches> sha256:<64 hex>
 *
 * Anyone holding the receipt JSON can re-hash it and compare the result with
 * the memo in each transaction, and check the transfers against the plan.
 */

import { z } from 'zod';
import { canonicalHash, canonicalJson } from './canonical.js';
import { explorerTx, MEMO_PROGRAM, type ChainReader, type ParsedTransaction } from './chain.js';
import { computeSettlement, MAX_FEE_BPS, type SettlementMath } from './payout.js';
import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import type {
  Bet,
  Market,
  PlannedTransfer,
  ReceiptCheck,
  PrecommitVerification,
  ReceiptVerification,
  SettlementPlan,
  SettlementSummary,
} from './types.js';
import { analyzeSettlementTransaction, memosOf } from './verify.js';

export const MEMO_PREFIX = 'DPSR1';

const address = z.string().min(32).max(44).refine((s) => {
  try { return new PublicKey(s).toBase58() === s; } catch { return false; }
});
const signature = z.string().min(64).max(88).refine((s) => {
  try { return bs58.decode(s).length === 64; } catch { return false; }
});
const units = z.string().regex(/^(0|[1-9]\d{0,19})$/).refine((s) => s.length < 20 || s <= '18446744073709551615');
const side = z.enum(['YES', 'NO']);
const index = z.number().int().positive().safe();
const transfer = z.object({ kind: z.enum(['payout', 'fee']), wallet: address, amount: units }).strict();
export const receiptInputSchema = z.object({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  plan: z.object({
    schema: z.literal('dallopay.prediction-settlement/v1'),
    precommit: z.literal('memo-before-payout/v1').optional(),
    receiptId: z.string().min(1), marketId: z.string().min(1), question: z.string().min(1),
    outcome: side, mode: z.enum(['WINNERS', 'REFUND', 'EMPTY']), cluster: z.enum(['simulated', 'devnet']),
    token: z.object({ mint: address, symbol: z.string().min(1), decimals: z.number().int().min(0).max(9) }).strict(),
    poolWallet: address, feeWallet: address, feeBps: z.number().int().min(0).max(MAX_FEE_BPS),
    resolvedAt: z.string().datetime(),
    totals: z.object({ pool: units, yes: units, no: units, winning: units, losing: units, fee: units, paidOut: units }).strict(),
    bets: z.array(z.object({ betId: z.string().min(1), wallet: address, side, amount: units, signature }).strict()),
    payouts: z.array(z.object({ wallet: address, stake: units, payout: units }).strict()),
    batches: z.array(z.object({ index, transfers: z.array(transfer) }).strict()).nonempty(),
  }).strict(),
  batches: z.array(z.object({ index, signature: signature.nullable() })).nonempty(),
  precommit: z.object({ signature: signature.nullable(), slot: z.number().int().safe().nonnegative().nullable() }).optional(),
});

export function receiptIdFor(marketId: string): string {
  return `RC-${marketId.replace(/^MK-/, '')}`;
}

export function summarize(math: SettlementMath): SettlementSummary {
  return {
    mode: math.mode,
    totalPool: math.totalPool.toString(),
    yesPool: math.yesPool.toString(),
    noPool: math.noPool.toString(),
    winningPool: math.winningPool.toString(),
    losingPool: math.losingPool.toString(),
    fee: math.fee.toString(),
    payouts: math.payouts.map((p) => ({ wallet: p.wallet, stake: p.stake.toString(), payout: p.payout.toString() })),
  };
}

/** Split the planned transfers into batches that fit one transaction each. The fee rides in the last batch. */
function transfersFor(summary: SettlementSummary, feeWallet: string, poolWallet: string): PlannedTransfer[] {
  const transfers: PlannedTransfer[] = summary.payouts.map((p) => ({ kind: 'payout', wallet: p.wallet, amount: p.payout }));
  if (BigInt(summary.fee) > 0n && feeWallet !== poolWallet) transfers.push({ kind: 'fee', wallet: feeWallet, amount: summary.fee });
  return transfers;
}

export function planBatches(summary: SettlementSummary, feeWallet: string, poolWallet: string, batchSize: number): SettlementPlan['batches'] {
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError('Batch size must be a positive integer.');
  const transfers = transfersFor(summary, feeWallet, poolWallet);
  const batches: SettlementPlan['batches'] = [];
  for (let i = 0; i < transfers.length; i += batchSize) {
    batches.push({ index: batches.length + 1, transfers: transfers.slice(i, i + batchSize) });
  }
  // A market with nothing to pay still anchors its (empty) receipt with one memo-only transaction.
  if (!batches.length) batches.push({ index: 1, transfers: [] });
  return batches;
}

function totalsFor(summary: SettlementSummary): SettlementPlan['totals'] {
  return {
    pool: summary.totalPool, yes: summary.yesPool, no: summary.noPool, winning: summary.winningPool,
    losing: summary.losingPool, fee: summary.fee,
    paidOut: summary.payouts.reduce((a, p) => a + BigInt(p.payout), 0n).toString(),
  };
}

export function buildPlan(market: Market, confirmedBets: Bet[], batchSize: number, cluster: string): SettlementPlan {
  const resolution = market.resolution;
  if (!resolution) throw new Error('Market is not resolved.');
  const summary = resolution.preview;
  return {
    schema: 'dallopay.prediction-settlement/v1',
    ...(summary.mode !== 'EMPTY' && { precommit: 'memo-before-payout/v1' as const }),
    receiptId: receiptIdFor(market.id),
    marketId: market.id,
    question: market.question,
    outcome: resolution.outcome,
    mode: summary.mode,
    cluster,
    token: market.token,
    poolWallet: market.poolWallet,
    feeWallet: market.feeWallet,
    feeBps: market.feeBps,
    resolvedAt: resolution.resolvedAt,
    totals: totalsFor(summary),
    bets: confirmedBets.map((b) => ({ betId: b.id, wallet: b.wallet, side: b.side, amount: b.amountBaseUnits, signature: b.payment!.signature })),
    payouts: summary.payouts,
    batches: planBatches(summary, market.feeWallet, market.poolWallet, batchSize),
  };
}

export function memoFor(plan: SettlementPlan, hash: string, batchIndex: number): string {
  return `${MEMO_PREFIX} ${plan.receiptId} ${batchIndex}/${plan.batches.length} sha256:${hash}`;
}

export function hashPlan(plan: SettlementPlan): string {
  return canonicalHash(plan);
}

type ReceiptProof = {
  hash: string;
  plan: SettlementPlan;
  batches: { index: number; signature: string | null }[];
  precommit?: { signature: string | null; slot: number | null };
};

export function precommitMemo(plan: SettlementPlan, hash: string): string {
  return `DPSR-PRE1 ${plan.receiptId} sha256:${hash}`;
}

export function precommitChecks(tx: ParsedTransaction, plan: SettlementPlan, hash: string, signature: string) {
  const { instructions, accountKeys } = tx.transaction.message;
  return [
    { name: 'precommit_succeeded', ok: tx.meta?.err === null && tx.transaction.signatures[0] === signature,
      detail: 'Successful transaction with the recorded signature.' },
    { name: 'precommit_has_slot', ok: Number.isSafeInteger(tx.slot) && tx.slot > 0, detail: 'RPC supplies a valid inclusion slot.' },
    { name: 'precommit_pool_signed', ok: accountKeys[0]?.pubkey === plan.poolWallet && accountKeys[0]?.signer === true,
      detail: 'The organizer signed the pre-commit transaction as its fee payer.' },
    { name: 'precommit_memo_only', ok: instructions.length === 1 && instructions[0].programId === MEMO_PROGRAM &&
        !(tx.meta?.innerInstructions ?? []).some(g => g.instructions.length) &&
        memosOf(tx)[0] === precommitMemo(plan, hash),
      detail: 'Only the Memo instruction commits the receipt ID and canonical plan hash.' },
  ];
}

async function checkPrecommit(receipt: ReceiptProof, hash: string, reader: ChainReader): Promise<PrecommitVerification> {
  const signature = receipt.precommit?.signature ?? null;
  const result: PrecommitVerification = { status: 'failed', signature, slot: null, memo: null, checks: [] };
  if (!receipt.plan.precommit && !receipt.precommit) {
    result.status = receipt.plan.mode === 'EMPTY' ? 'not_required' : 'legacy';
    return result;
  }
  if (!receipt.plan.precommit || !signature) {
    result.checks.push({ name: 'precommit_proof', ok: false, detail: 'Missing the hash-bound policy or its pre-commit signature.' });
    return result;
  }
  const tx = await reader.getParsedTransaction(signature);
  if (!tx) {
    result.checks.push({ name: 'precommit_found', ok: false, detail: 'Pre-commit transaction unavailable.' });
    return result;
  }
  result.slot = tx.slot;
  result.memo = memosOf(tx)[0] ?? null;
  result.checks = precommitChecks(tx, receipt.plan, hash, signature);
  result.checks.push({ name: 'precommit_slot', ok: receipt.precommit?.slot === tx.slot,
    detail: 'The recorded pre-commit slot matches the RPC slot.' });
  if (result.checks.every(c => c.ok)) result.status = 'verified';
  return result;
}

function matchesSettlementRules({ plan, batches }: ReceiptProof): boolean {
  const unique = (ids: (string | number | null)[]) => new Set(ids).size === ids.length;
  if (plan.receiptId !== receiptIdFor(plan.marketId) || batches.length !== plan.batches.length ||
      !unique(batches.map((b) => b.index)) || !unique(batches.map((b) => b.signature)) ||
      !plan.batches.every((b, i) => b.index === i + 1) ||
      !unique(plan.bets.map((b) => b.betId)) || !unique(plan.bets.map((b) => b.signature)) ||
      plan.bets.some((b) => b.amount === '0' || b.wallet === plan.poolWallet || b.wallet === plan.feeWallet)) return false;
  const stakes = plan.bets.map((b, order) => ({ ...b, order, amount: BigInt(b.amount) }));
  const summary = summarize(computeSettlement(stakes, plan.outcome, plan.feeBps));
  return plan.mode === summary.mode && canonicalJson(plan.totals) === canonicalJson(totalsFor(summary)) &&
    canonicalJson(plan.payouts) === canonicalJson(summary.payouts) &&
    canonicalJson(plan.batches.flatMap((b) => b.transfers)) === canonicalJson(transfersFor(summary, plan.feeWallet, plan.poolWallet));
}

/**
 * Verify a receipt: re-hash the plan, then read every batch transaction and
 * check its memo against the recomputed hash and its transfers against the plan.
 */
export async function verifyReceipt(
  receipt: ReceiptProof,
  reader: ChainReader,
  now: Date = new Date(),
): Promise<ReceiptVerification> {
  const recomputedHash = hashPlan(receipt.plan);
  const hashMatches = recomputedHash === receipt.hash;
  const planMatches = matchesSettlementRules(receipt);
  const onchain: ReceiptCheck[] = [];
  const precommit = await checkPrecommit(receipt, recomputedHash, reader);
  for (const planned of receipt.plan.batches) {
    const record = receipt.batches.find((b) => b.index === planned.index);
    const signature = record?.signature ?? null;
    const expectedMemo = memoFor(receipt.plan, recomputedHash, planned.index);
    if (!signature) {
      onchain.push({ batch: planned.index, signature: null, explorerUrl: null, ok: false, memo: null, memoHash: null, checks: [{ name: 'sent', ok: false, detail: 'No transaction recorded for this batch.' }] });
      continue;
    }
    const tx = await reader.getParsedTransaction(signature);
    if (!tx) {
      onchain.push({ batch: planned.index, signature, explorerUrl: explorerTx(signature, receipt.plan.cluster), ok: false, memo: null, memoHash: null, checks: [{ name: 'found', ok: false, detail: 'The transaction was not found on chain.' }] });
      continue;
    }
    const checks = analyzeSettlementTransaction(tx, {
      memo: expectedMemo,
      poolWallet: receipt.plan.poolWallet,
      mint: receipt.plan.token.mint,
      transfers: planned.transfers,
    });
    if (receipt.plan.precommit) {
      const earlier = precommit.slot !== null && precommit.slot < tx.slot;
      const detail = `Pre-commit slot ${precommit.slot ?? 'unknown'}, payout slot ${tx.slot}.`;
      checks.push({ name: 'precommit_precedes_payout', ok: earlier, detail });
      if (!earlier) {
        precommit.status = 'failed';
        precommit.checks.push({ name: 'precommit_precedes_payout', ok: false, detail });
      }
    }
    checks.push({ name: 'transaction_signature_matches', ok: tx.transaction.signatures[0] === signature, detail: 'RPC transaction signature matches the recorded batch.' });
    const memo = memosOf(tx).find((m) => m.startsWith(MEMO_PREFIX)) ?? null;
    onchain.push({
      batch: planned.index,
      signature,
      explorerUrl: explorerTx(signature, receipt.plan.cluster),
      ok: checks.every((c) => c.ok),
      memo,
      memoHash: memo?.match(/sha256:([0-9a-f]{64})/)?.[1] ?? null,
      checks,
    });
  }
  return {
    receiptId: receipt.plan.receiptId,
    precommit,
    verified: precommit.status !== 'failed' && hashMatches && planMatches && onchain.length > 0 && onchain.every((c) => c.ok),
    planMatches,
    storedHash: receipt.hash,
    recomputedHash,
    hashMatches,
    onchain,
    checkedAt: now.toISOString(),
  };
}
