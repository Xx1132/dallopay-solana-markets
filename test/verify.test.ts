import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@solana/web3.js';
import { SimulatedLedger } from '../src/simulated.js';
import { analyzeBetTransaction, analyzeSettlementTransaction, type BetExpectation } from '../src/verify.js';

const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const OTHER_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const w = () => Keypair.generate().publicKey.toBase58();

function setup(overrides: Partial<{ amount: bigint; from: string; to: string; mint: string; reference: string | null; failed: boolean }> = {}) {
  const ledger = new SimulatedLedger();
  const bettor = w();
  const pool = w();
  const expect: BetExpectation = { reference: w(), poolWallet: pool, mint: MINT, amountBaseUnits: '1500000', wallet: bettor };
  const from = overrides.from ?? bettor;
  const signature = ledger.record({
    feePayer: from,
    transfers: [{ from, to: overrides.to ?? pool, mint: overrides.mint ?? MINT, decimals: 6, amount: overrides.amount ?? 1_500_000n }],
    references: overrides.reference === null ? [] : [overrides.reference ?? expect.reference],
    memo: 'DPSR bet BT-1',
    failed: overrides.failed,
  });
  return { ledger, expect, signature, tx: ledger.transactions.get(signature)! };
}

test('an exact payment from the quoted wallet to the pool verifies', () => {
  const { expect, signature, tx } = setup();
  const v = analyzeBetTransaction(expect, tx, signature);
  assert.equal(v.ok, true);
  if (v.ok) {
    assert.equal(v.payment.payer, expect.wallet);
    assert.equal(v.payment.amountBaseUnits, '1500000');
    assert.equal(v.payment.memo, 'DPSR bet BT-1');
  }
});

for (const [name, overrides, code] of [
  ['wrong amount', { amount: 750_000n }, 'amount_mismatch'],
  ['wrong recipient', { to: w() }, 'recipient_mismatch'],
  ['wrong mint', { mint: OTHER_MINT }, 'mint_mismatch'],
  ['missing reference', { reference: null }, 'reference_mismatch'],
  ['another wallet paid', { from: w() }, 'payer_mismatch'],
  ['failed transaction', { failed: true }, 'transaction_failed'],
] as const) {
  test(`refuses a bet payment: ${name} -> ${code}`, () => {
    const { expect, signature, tx } = setup(overrides as never);
    const v = analyzeBetTransaction(expect, tx, signature);
    assert.equal(v.ok, false);
    if (!v.ok) assert.equal(v.code, code);
  });
}

test('accepts the multisigAuthority shape RPC returns when a reference rides on the transfer', () => {
  const { expect, signature, tx } = setup();
  const ix = tx.transaction.message.instructions[0] as { parsed: { info: Record<string, unknown> } };
  ix.parsed.info.multisigAuthority = ix.parsed.info.authority;
  ix.parsed.info.signers = [ix.parsed.info.authority];
  delete ix.parsed.info.authority;
  assert.equal(analyzeBetTransaction(expect, tx, signature).ok, true);
});

test('a settlement transaction verifies only with the exact memo and exactly the planned transfers', () => {
  const ledger = new SimulatedLedger();
  const pool = w();
  const a = w();
  const b = w();
  const memo = 'DPSR1 RC-X 1/1 sha256:' + 'a'.repeat(64);
  const sig = ledger.record({
    feePayer: pool,
    memo,
    transfers: [
      { from: pool, to: a, mint: MINT, decimals: 6, amount: 2n },
      { from: pool, to: b, mint: MINT, decimals: 6, amount: 3n },
    ],
  });
  const tx = ledger.transactions.get(sig)!;
  const plan = { memo, poolWallet: pool, mint: MINT, transfers: [{ kind: 'payout' as const, wallet: a, amount: '2' }, { kind: 'payout' as const, wallet: b, amount: '3' }] };
  assert.ok(analyzeSettlementTransaction(tx, plan).every((c) => c.ok));

  const wrongMemo = analyzeSettlementTransaction(tx, { ...plan, memo: memo.replace('a', 'b') });
  assert.equal(wrongMemo.find((c) => c.name === 'memo_commits_to_receipt_hash')!.ok, false);

  const fewer = analyzeSettlementTransaction(tx, { ...plan, transfers: plan.transfers.slice(0, 1) });
  assert.equal(fewer.find((c) => c.name === 'transfers_match_plan')!.ok, false, 'an unplanned transfer from the pool must fail');

  const changed = analyzeSettlementTransaction(tx, { ...plan, transfers: [plan.transfers[0], { ...plan.transfers[1], amount: '4' }] });
  assert.equal(changed.find((c) => c.name === 'transfers_match_plan')!.ok, false);
});
