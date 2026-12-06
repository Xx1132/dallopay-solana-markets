/**
 * Pro-rata split payout for a resolved binary market. Pure integer math.
 *
 * Policy (parimutuel, fee on winnings):
 *   - Every confirmed stake joins one pool. The losing side's pool is the prize.
 *   - The rail fee is feeBps of the losing pool, rounded down. Winners therefore
 *     never get back less than they staked, and a market where everyone picked
 *     the right side pays everyone exactly their stake.
 *   - Each winning wallet receives its stake plus prize * stake / winningPool,
 *     rounded down; the leftover base units go one each to the largest
 *     remainders (ties: the wallet that bet first, then the address), so the
 *     payouts plus the fee add up to the pool exactly.
 *   - If nobody bet on the winning side, every stake is refunded in full and no
 *     fee is taken.
 *
 * Invariant, checked on every call: sum(payouts) + fee === totalPool.
 */

import type { Side } from './types.js';

export interface Stake {
  wallet: string;
  side: Side;
  amount: bigint;
  /** Position of the bet in confirmation order; breaks ties deterministically. */
  order: number;
}

export interface PayoutLine {
  wallet: string;
  /** For WINNERS: the wallet's stake on the winning side. For REFUND: everything it staked. */
  stake: bigint;
  payout: bigint;
}

export interface SettlementMath {
  mode: 'WINNERS' | 'REFUND' | 'EMPTY';
  totalPool: bigint;
  yesPool: bigint;
  noPool: bigint;
  winningPool: bigint;
  losingPool: bigint;
  fee: bigint;
  payouts: PayoutLine[];
}

export const MAX_FEE_BPS = 1000;

export class PayoutError extends Error {}

export function computeSettlement(stakes: Stake[], outcome: Side, feeBps: number): SettlementMath {
  if (outcome !== 'YES' && outcome !== 'NO') throw new PayoutError('Outcome must be YES or NO.');
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > MAX_FEE_BPS) {
    throw new PayoutError(`feeBps must be an integer from 0 to ${MAX_FEE_BPS}, got ${feeBps}.`);
  }
  for (const stake of stakes) {
    if (stake.amount <= 0n) throw new PayoutError(`Stake of ${stake.wallet} must be positive.`);
    if (stake.side !== 'YES' && stake.side !== 'NO') throw new PayoutError(`Unknown side ${String(stake.side)}.`);
  }

  const yesPool = sum(stakes.filter((s) => s.side === 'YES').map((s) => s.amount));
  const noPool = sum(stakes.filter((s) => s.side === 'NO').map((s) => s.amount));
  const totalPool = yesPool + noPool;
  const winningPool = outcome === 'YES' ? yesPool : noPool;
  const losingPool = totalPool - winningPool;

  if (totalPool === 0n) {
    return { mode: 'EMPTY', totalPool, yesPool, noPool, winningPool, losingPool, fee: 0n, payouts: [] };
  }

  if (winningPool === 0n) {
    const payouts = aggregate(stakes).map((w) => ({ wallet: w.wallet, stake: w.amount, payout: w.amount }));
    return check({ mode: 'REFUND', totalPool, yesPool, noPool, winningPool, losingPool, fee: 0n, payouts });
  }

  const fee = (losingPool * BigInt(feeBps)) / 10_000n;
  const prize = losingPool - fee;
  const winners = aggregate(stakes.filter((s) => s.side === outcome));

  const lines = winners.map((w) => ({
    wallet: w.wallet,
    stake: w.amount,
    order: w.order,
    share: (prize * w.amount) / winningPool,
    remainder: (prize * w.amount) % winningPool,
  }));
  let leftover = prize - sum(lines.map((l) => l.share));
  const byRemainder = [...lines].sort(
    (a, b) => (a.remainder === b.remainder ? 0 : a.remainder > b.remainder ? -1 : 1) || a.order - b.order || cmp(a.wallet, b.wallet),
  );
  const bonus = new Map<string, bigint>();
  for (const line of byRemainder) {
    if (leftover === 0n) break;
    bonus.set(line.wallet, 1n);
    leftover -= 1n;
  }
  if (leftover !== 0n) throw new PayoutError('Remainder allocation did not converge.');

  const payouts = lines.map((l) => ({ wallet: l.wallet, stake: l.stake, payout: l.stake + l.share + (bonus.get(l.wallet) ?? 0n) }));
  return check({ mode: 'WINNERS', totalPool, yesPool, noPool, winningPool, losingPool, fee, payouts });
}

/** One line per wallet, in the order each wallet first bet. */
function aggregate(stakes: Stake[]): { wallet: string; amount: bigint; order: number }[] {
  const byWallet = new Map<string, { wallet: string; amount: bigint; order: number }>();
  for (const stake of [...stakes].sort((a, b) => a.order - b.order)) {
    const line = byWallet.get(stake.wallet);
    if (line) line.amount += stake.amount;
    else byWallet.set(stake.wallet, { wallet: stake.wallet, amount: stake.amount, order: stake.order });
  }
  return [...byWallet.values()];
}

function check(math: SettlementMath): SettlementMath {
  const paid = sum(math.payouts.map((p) => p.payout));
  if (paid + math.fee !== math.totalPool) {
    throw new PayoutError(`Payouts (${paid}) plus fee (${math.fee}) do not equal the pool (${math.totalPool}).`);
  }
  if (math.payouts.some((p) => p.payout <= 0n)) throw new PayoutError('A payout line is not positive.');
  return math;
}

function sum(values: bigint[]): bigint {
  return values.reduce((a, b) => a + b, 0n);
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
