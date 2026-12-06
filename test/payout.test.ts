import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeSettlement, PayoutError, type Stake } from '../src/payout.js';

const U = 1_000_000n; // 6 decimals

test('YES wins: winners get stake plus pro-rata share of the losing pool minus a fee on winnings', () => {
  const stakes: Stake[] = [
    { wallet: 'alice', side: 'YES', amount: 2n * U, order: 0 },
    { wallet: 'bob', side: 'NO', amount: 1_500_000n, order: 1 },
    { wallet: 'carol', side: 'YES', amount: 1n * U, order: 2 },
  ];
  const r = computeSettlement(stakes, 'YES', 200);
  assert.equal(r.mode, 'WINNERS');
  assert.equal(r.totalPool, 4_500_000n);
  assert.equal(r.fee, 30_000n); // 2% of the 1.5 losing pool
  assert.deepEqual(
    r.payouts.map((p) => [p.wallet, p.payout]),
    [
      ['alice', 2_980_000n],
      ['carol', 1_490_000n],
    ],
  );
});

test('leftover base units go to the largest remainders, so payouts plus fee equal the pool exactly', () => {
  const stakes: Stake[] = [
    { wallet: 'a', side: 'NO', amount: 1n, order: 0 },
    { wallet: 'b', side: 'NO', amount: 1n, order: 1 },
    { wallet: 'c', side: 'NO', amount: 1n, order: 2 },
    { wallet: 'd', side: 'YES', amount: 100n, order: 3 },
  ];
  const r = computeSettlement(stakes, 'NO', 0);
  // prize 100 split three ways: 33, 33, 33, one unit left; equal remainders -> the first bettor gets it
  assert.deepEqual(r.payouts.map((p) => p.payout), [35n, 34n, 34n]);
  assert.equal(r.payouts.reduce((s, p) => s + p.payout, 0n) + r.fee, r.totalPool);
});

test('several bets from one wallet become one payout line', () => {
  const r = computeSettlement(
    [
      { wallet: 'a', side: 'YES', amount: U, order: 0 },
      { wallet: 'b', side: 'NO', amount: U, order: 1 },
      { wallet: 'a', side: 'YES', amount: U, order: 2 },
    ],
    'YES',
    100,
  );
  assert.equal(r.payouts.length, 1);
  assert.equal(r.payouts[0].stake, 2n * U);
  assert.equal(r.payouts[0].payout, 2n * U + U - 10_000n);
});

test('nobody on the winning side: every stake is refunded, no fee', () => {
  const r = computeSettlement(
    [
      { wallet: 'a', side: 'NO', amount: U, order: 0 },
      { wallet: 'b', side: 'NO', amount: 3n * U, order: 1 },
    ],
    'YES',
    500,
  );
  assert.equal(r.mode, 'REFUND');
  assert.equal(r.fee, 0n);
  assert.deepEqual(r.payouts.map((p) => p.payout), [U, 3n * U]);
});

test('everyone on the winning side: each gets exactly the stake back and the fee is zero', () => {
  const r = computeSettlement(
    [
      { wallet: 'a', side: 'YES', amount: U, order: 0 },
      { wallet: 'b', side: 'YES', amount: 7n, order: 1 },
    ],
    'YES',
    1000,
  );
  assert.equal(r.fee, 0n);
  assert.deepEqual(r.payouts.map((p) => p.payout), [U, 7n]);
});

test('empty market has nothing to pay', () => {
  const r = computeSettlement([], 'NO', 200);
  assert.equal(r.mode, 'EMPTY');
  assert.equal(r.payouts.length, 0);
});

test('rejects fees above 10% and non-positive stakes', () => {
  assert.throws(() => computeSettlement([], 'YES', 1001), PayoutError);
  assert.throws(() => computeSettlement([{ wallet: 'a', side: 'YES', amount: 0n, order: 0 }], 'YES', 0), PayoutError);
});

test('randomized markets: the sum always balances and no winner gets less than the stake', () => {
  let seed = 42;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let round = 0; round < 300; round++) {
    const count = 1 + rnd(12);
    const stakes: Stake[] = Array.from({ length: count }, (_, i) => ({
      wallet: `w${rnd(6)}`,
      side: rnd(2) ? 'YES' : 'NO',
      amount: BigInt(1 + rnd(5_000_000)),
      order: i,
    }));
    const outcome = rnd(2) ? 'YES' : 'NO';
    const fee = rnd(1001);
    const r = computeSettlement(stakes, outcome, fee);
    assert.equal(r.payouts.reduce((s, p) => s + p.payout, 0n) + r.fee, r.totalPool);
    for (const p of r.payouts) assert.ok(p.payout >= p.stake);
    if (r.mode === 'WINNERS') {
      const prize = r.losingPool - r.fee;
      for (const p of r.payouts) {
        const exactTimesW = prize * p.stake; // payout - stake should be within one unit of prize*stake/W
        const got = (p.payout - p.stake) * r.winningPool;
        assert.ok(got <= exactTimesW + r.winningPool && got + r.winningPool >= exactTimesW);
      }
    }
  }
});
