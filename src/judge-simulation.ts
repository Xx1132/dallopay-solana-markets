// This ledger lives in one browser tab. Its entries never represent Solana transactions.
import { parseAmount } from './amount.js';
import { canonicalJson } from './canonical-json.js';
import { computeSettlement } from './payout.js';
import type { Side } from './types.js';

export const QUESTION = 'Will the sample market resolve YES?';
export const WALLETS = ['Ada', 'Bo', 'Cy'] as const;
export type Trader = (typeof WALLETS)[number];
type Position = { wallet: Trader; side: Side; units: string };
type Transfer = { recipient: string; units: string };
type Entry = { slot: number; memo: string; transfers: Transfer[] };
const FEE_BPS = 200;
const MAX_POOL = (1n << 64n) - 1n;

export function newMarket() {
  return { id: 'SIM-' + crypto.randomUUID(), question: QUESTION, positions: [] as Position[] };
}
type Market = ReturnType<typeof newMarket>;

export function addBet(market: Market, wallet: Trader, side: Side, amount: string): Market {
  if (!WALLETS.includes(wallet) || !['YES', 'NO'].includes(side)) throw new Error('Choose a sample account and a side.');
  const units = parseAmount(amount, 6);
  if (units <= 0n) throw new Error('The bet must be at least one base unit (0.000001 tUSDC).');
  const newPool = market.positions.reduce((sum, p) => sum + BigInt(p.units), units);
  if (newPool > MAX_POOL) throw new Error('This bet exceeds the token pool limit.');
  return { ...market, positions: [...market.positions, { wallet, side, units: units.toString() }] };
}

function planFor(market: Market, outcome: Side) {
  if (!market.positions.length) throw new Error('Add a bet before resolving the market.');
  const stakes = market.positions.map((p, order) => ({ ...p, order, amount: BigInt(p.units) }));
  const math = computeSettlement(stakes, outcome, FEE_BPS);
  const transfers = math.payouts.map(p => ({ recipient: p.wallet, units: String(p.payout) }));
  if (math.fee > 0n) transfers.push({ recipient: 'Rail fee', units: String(math.fee) });
  return {
    schema: 'dallopay.browser-simulation/v1', cluster: 'simulated', marketId: market.id, question: market.question,
    receiptId: 'RC-' + market.id, outcome, mode: math.mode, feeBps: FEE_BPS,
    precommit: 'memo-before-payout/v1', positions: structuredClone(market.positions),
    pool: String(math.totalPool), fee: String(math.fee), transfers,
  };
}

async function hashOf(value: unknown) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(value)));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function precommitMemo(receipt: string, hash: string) {
  return 'DPSR-PRE1 ' + receipt + ' sha256:' + hash;
}

function payoutMemo(receipt: string, hash: string) {
  return 'DPSR1 ' + receipt + ' 1/1 sha256:' + hash;
}

export async function commitPlan(market: Market, outcome: Side) {
  const plan = planFor(market, outcome);
  const hash = await hashOf(plan);
  return { plan, hash, commitment: { slot: market.positions.length + 1, memo: precommitMemo(plan.receiptId, hash), transfers: [] } as Entry };
}
type Committed = Awaited<ReturnType<typeof commitPlan>>;

export async function executePlan(committed: Committed): Promise<Entry> {
  const { plan, hash, commitment } = committed;
  if (await hashOf(plan) !== hash || commitment.memo !== precommitMemo(plan.receiptId, hash) || commitment.transfers.length) {
    throw new Error('The payout plan no longer matches the simulated pre-commit.');
  }
  return { slot: commitment.slot + 1, memo: payoutMemo(plan.receiptId, hash), transfers: structuredClone(plan.transfers) };
}

export async function auditSimulation(market: Market, committed: Committed, payout: Entry) {
  const { plan, hash, commitment } = committed;
  const expected = planFor(market, plan.outcome);
  const recomputedHash = await hashOf(plan);
  const checks = {
    rules: canonicalJson(expected) === canonicalJson(plan),
    hash: hash === recomputedHash,
    precommit: commitment.memo === precommitMemo(plan.receiptId, recomputedHash) &&
      commitment.transfers.length === 0 && commitment.slot < payout.slot,
    memo: payout.memo === payoutMemo(plan.receiptId, recomputedHash),
    transfers: canonicalJson(expected.transfers) === canonicalJson(payout.transfers),
  };
  return { verified: Object.values(checks).every(Boolean), checks, recomputedHash };
}
