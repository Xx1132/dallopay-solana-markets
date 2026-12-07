import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { SettlementSender } from '../src/chain.js';
import { hashPlan, precommitMemo, receiptInputSchema, verifyReceipt } from '../src/receipt.js';
import { MarketService, RailError } from '../src/service.js';
import { simulatedSender } from '../src/simulated.js';
import { Store } from '../src/store.js';
import { pay, simRuntime, wallet } from './helpers.js';

async function resolved() {
  const rt = simRuntime({ SETTLE_BATCH_SIZE: '1' });
  const market = rt.service.createMarket({ question: 'Will the benchmark close above 200?' });
  for (const side of ['YES', 'YES', 'NO']) {
    pay(rt, (await rt.service.quoteBet(market.id, { wallet: wallet(), side, amount: '1' })).id);
  }
  await rt.service.resolveMarket(market.id, { outcome: 'YES' });
  return { rt, market };
}

test('one finalized memo commits all base-unit payouts before the first transfer', async () => {
  const { rt, market } = await resolved();
  const record = market.settlement!;
  const anchor = record.precommit!;
  assert.equal(anchor.memo, precommitMemo(record.plan, hashPlan(record.plan)));
  assert.equal(anchor.status, 'CONFIRMED');
  assert.ok(record.batches.every(b => b.status === 'PENDING' && b.signature === null));
  assert.equal(rt.ledger!.transactions.size, 4); // three stakes and a memo-only transaction
  const [first, second] = await Promise.all([rt.service.settleMarket(market.id), rt.service.settleMarket(market.id)]);
  assert.equal(first.status, 'SETTLED');
  assert.equal(second.settlement!.precommit!.signature, anchor.signature);
  assert.equal(rt.ledger!.transactions.size, 7); // two winners and a fee in different batches
  assert.ok(record.batches.every(b => b.slot! > anchor.slot!));
  const doc = receiptInputSchema.parse(rt.service.receiptDocument(record.receiptId));
  const audit = await verifyReceipt(doc, rt.reader);
  assert.equal(audit.precommit.status, 'verified');
  assert.equal(audit.verified, true);

  const tx = rt.ledger!.transactions.get(record.batches[0].signature!)!;
  const credit = tx.meta!.postTokenBalances!.find(b => b.owner === record.plan.payouts[0].wallet)!;
  credit.uiTokenAmount!.amount = (BigInt(credit.uiTokenAmount!.amount) - 1n).toString();
  const offByOne = await verifyReceipt(doc, rt.reader);
  assert.equal(offByOne.hashMatches, true);
  assert.equal(offByOne.verified, false);
  assert.equal(offByOne.onchain[0].checks.find(c => c.name === 'balances_match')!.ok, false);
});

test('a payout cannot start without readable original pre-commit or with a changed plan', async () => {
  const { rt, market } = await resolved();
  const record = market.settlement!;
  const anchor = rt.ledger!.transactions.get(record.precommit!.signature!)!;
  anchor.transaction.message.instructions.push(anchor.transaction.message.instructions[0]);
  await assert.rejects(rt.service.settleMarket(market.id), (e: unknown) =>
    e instanceof RailError && e.code === 'precommit_proof_unavailable');
  assert.ok(record.batches.every(b => b.sendAttempts === 0));
  anchor.transaction.message.instructions.pop();
  record.plan.totals.fee = (BigInt(record.plan.totals.fee) + 1n).toString();
  await assert.rejects(rt.service.settleMarket(market.id), (e: unknown) =>
    e instanceof RailError && e.code === 'settlement_plan_changed');
  assert.ok(record.batches.every(b => b.sendAttempts === 0));
});

test('receipt rejects missing anchor, different signer, and same-slot or after-the-fact commitment', async () => {
  const { rt, market } = await resolved();
  await rt.service.settleMarket(market.id);
  const doc = rt.service.receiptDocument(market.settlement!.receiptId);
  const stripped = { ...doc, precommit: undefined };
  assert.equal((await verifyReceipt(stripped, rt.reader)).verified, false);

  const fake = rt.ledger!.record({ feePayer: wallet(), transfers: [], memo: doc.precommit!.memo });
  const forged = { ...doc, precommit: { signature: fake, slot: rt.ledger!.transactions.get(fake)!.slot } };
  const wrongSigner = await verifyReceipt(forged, rt.reader);
  assert.equal(wrongSigner.precommit.checks.find(c => c.name === 'precommit_pool_signed')!.ok, false);
  for (const delay of [0, 1]) {
    const anchor = rt.ledger!.transactions.get(doc.precommit!.signature!)!;
    doc.precommit!.slot = anchor.slot = doc.batches[0].slot! + delay;
    const late = await verifyReceipt(doc, rt.reader);
    assert.equal(late.verified, false);
    assert.equal(late.precommit.status, 'failed');
    assert.equal(late.onchain[0].checks.find(c => c.name === 'precommit_precedes_payout')!.ok, false);
  }
});

test('external signing requests the memo at index zero and a distinct payout approval at index one', async () => {
  const rt = simRuntime();
  const delegate = simulatedSender(rt.ledger!, rt.config.poolWallet);
  const sender: SettlementSender = {
    ...delegate,
    async build(transfers, memo, token) {
      return { ...await delegate.build(transfers, memo, token), signature: null };
    },
    acceptSignature(unsigned, signed) {
      assert.equal(unsigned, signed);
      return JSON.parse(Buffer.from(signed, 'base64').toString()).signature;
    },
  };
  const service = new MarketService({ config: rt.config, sender, reader: rt.reader, store: new Store(null), now: rt.clock.now });
  const market = service.createMarket({ question: 'Can the wallet review both transactions?' });
  const bettor = wallet();
  const bet = await service.quoteBet(market.id, { wallet: bettor, side: 'YES', amount: '2' });
  rt.ledger!.record({ feePayer: bettor, transfers: [{ from: bettor, to: market.poolWallet, mint: market.token.mint,
    decimals: 6, amount: 2_000_000n }], references: [bet.reference] });
  await service.resolveMarket(market.id, { outcome: 'YES' });
  const record = (await service.settleMarket(market.id)).settlement!;
  assert.equal(record.precommit!.status, 'AWAITING_SIGNATURE');
  assert.equal(record.batches[0].wire, null);
  const memoWire = record.precommit!.wire!;
  await service.settleMarket(market.id, { batchIndex: 0, signedTransaction: memoWire });
  assert.equal(record.precommit!.status, 'CONFIRMED');
  assert.equal(record.batches[0].status, 'AWAITING_SIGNATURE');
  assert.equal(rt.ledger!.received(bettor, market.token.mint), 0n);
  await assert.rejects(service.settleMarket(market.id, { batchIndex: 1, signedTransaction: memoWire }), /signed transaction must match/i);
  await service.settleMarket(market.id, { batchIndex: 1, signedTransaction: record.batches[0].wire! });
  assert.equal((await service.verifyReceipt(record.receiptId)).verified, true);
});

test('the archived Devnet proof retains its original canonical plan hash and legacy status', async () => {
  const envelope = JSON.parse(readFileSync(new URL('../docs/devnet-receipt.json', import.meta.url), 'utf8'));
  const receipt = receiptInputSchema.parse(envelope.receipt);
  assert.equal(receipt.plan.receiptId, 'RC-20261206-21104731E07C6019');
  assert.equal(hashPlan(receipt.plan), receipt.hash);
  const audit = await verifyReceipt(receipt, { getParsedTransaction: async () => null, getSignaturesForAddress: async () => [] });
  assert.equal(audit.precommit.status, 'legacy');
  assert.equal(audit.verified, false);
});

test('interrupted pre-commit uses the same signature on retry and never builds an early payout', async () => {
  const rt = simRuntime();
  const market = rt.service.createMarket({ question: 'Can an interrupted plan resume?' });
  pay(rt, (await rt.service.quoteBet(market.id, { wallet: wallet(), side: 'YES', amount: '1' })).id);
  rt.ledger!.failNextSend = true;
  await rt.service.resolveMarket(market.id, { outcome: 'YES' });
  const record = market.settlement!;
  const originalSignature = record.precommit!.signature;
  assert.equal(record.precommit!.status, 'SENT');
  assert.ok(record.batches.every(b => !b.signature && !b.wire));
  await rt.service.settleMarket(market.id);
  assert.equal(record.precommit!.signature, originalSignature);
  assert.ok(record.precommit!.slot! < record.batches[0].slot!);
  assert.equal(rt.ledger!.transactions.size, 3);
});
