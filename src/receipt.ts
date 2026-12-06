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

import { canonicalHash } from './canonical.js';
import { explorerTx, type ChainReader } from './chain.js';
import type { SettlementMath } from './payout.js';
import type {
  Bet,
  Market,
  PlannedTransfer,
  ReceiptCheck,
  ReceiptVerification,
  SettlementPlan,
  SettlementSummary,
} from './types.js';
import { analyzeSettlementTransaction, memosOf } from './verify.js';

export const MEMO_PREFIX = 'DPSR1';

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
export function planBatches(summary: SettlementSummary, feeWallet: string, poolWallet: string, batchSize: number): SettlementPlan['batches'] {
  const transfers: PlannedTransfer[] = summary.payouts.map((p) => ({ kind: 'payout', wallet: p.wallet, amount: p.payout }));
  if (BigInt(summary.fee) > 0n && feeWallet !== poolWallet) transfers.push({ kind: 'fee', wallet: feeWallet, amount: summary.fee });
  const batches: SettlementPlan['batches'] = [];
  for (let i = 0; i < transfers.length; i += batchSize) {
    batches.push({ index: batches.length + 1, transfers: transfers.slice(i, i + batchSize) });
  }
  // A market with nothing to pay still anchors its (empty) receipt with one memo-only transaction.
  if (!batches.length) batches.push({ index: 1, transfers: [] });
  return batches;
}

export function buildPlan(market: Market, confirmedBets: Bet[], batchSize: number, cluster: string): SettlementPlan {
  const resolution = market.resolution;
  if (!resolution) throw new Error('Market is not resolved.');
  const summary = resolution.preview;
  const paidOut = summary.payouts.reduce((a, p) => a + BigInt(p.payout), 0n);
  return {
    schema: 'dallopay.prediction-settlement/v1',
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
    totals: {
      pool: summary.totalPool,
      yes: summary.yesPool,
      no: summary.noPool,
      winning: summary.winningPool,
      losing: summary.losingPool,
      fee: summary.fee,
      paidOut: paidOut.toString(),
    },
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

/**
 * Verify a receipt: re-hash the plan, then read every batch transaction and
 * check its memo against the recomputed hash and its transfers against the plan.
 */
export async function verifyReceipt(
  receipt: { hash: string; plan: SettlementPlan; batches: { index: number; signature: string | null }[] },
  reader: ChainReader,
  now: Date = new Date(),
): Promise<ReceiptVerification> {
  const recomputedHash = hashPlan(receipt.plan);
  const hashMatches = recomputedHash === receipt.hash;
  const onchain: ReceiptCheck[] = [];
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
    verified: hashMatches && onchain.length > 0 && onchain.every((c) => c.ok),
    storedHash: receipt.hash,
    recomputedHash,
    hashMatches,
    onchain,
    checkedAt: now.toISOString(),
  };
}
