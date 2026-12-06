import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RailError } from '../src/service.js';
import { pay, simRuntime, wallet } from './helpers.js';

async function market(rt: ReturnType<typeof simRuntime>, minutes = 60) {
  return rt.service.createMarket({ question: 'Will SOL close above $250 on Dec 31?', closesInMinutes: minutes });
}

async function rejects(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (e: unknown) => e instanceof RailError && e.code === code);
}

test('quote validation: wallet, side, amount, limits, pool wallet', async () => {
  const rt = simRuntime({ MAX_BET: '10' });
  const m = await market(rt);
  await rejects(rt.service.quoteBet(m.id, { wallet: 'not-a-wallet', side: 'YES', amount: '1' }), 'invalid_wallet');
  await rejects(rt.service.quoteBet(m.id, { wallet: m.poolWallet, side: 'YES', amount: '1' }), 'invalid_wallet');
  await rejects(rt.service.quoteBet(m.id, { wallet: wallet(), side: 'MAYBE', amount: '1' }), 'invalid_side');
  await rejects(rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '1.0000001' }), 'invalid_amount');
  await rejects(rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '10.01' }), 'invalid_amount');
  await rejects(rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '0' }), 'invalid_amount');
  const bet = await rt.service.quoteBet(m.id, { wallet: wallet(), side: 'no', amount: '2.50' });
  assert.equal(bet.side, 'NO');
  assert.equal(bet.amountBaseUnits, '2500000');
  assert.equal(bet.status, 'QUOTED');
  const url = rt.service.payUrl(bet);
  assert.ok(url.includes(`reference=${bet.reference}`) && url.includes('amount=2.5'));
});

test('wrong amount is refused and the quote stays open; the right payment then confirms it', async () => {
  const rt = simRuntime();
  const m = await market(rt);
  const bet = await rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '1' });
  assert.equal((await rt.service.verifyBet(m.id, bet.id)).state, 'pending');
  pay(rt, bet.id, { amount: 500_000n });
  const refused = await rt.service.verifyBet(m.id, bet.id);
  assert.equal(refused.state, 'rejected');
  assert.equal(refused.code, 'amount_mismatch');
  assert.equal(refused.bet.status, 'QUOTED');
  const good = pay(rt, bet.id);
  const ok = await rt.service.verifyBet(m.id, bet.id);
  assert.equal(ok.state, 'confirmed');
  assert.equal(ok.bet.payment!.signature, good);
  assert.equal(ok.bet.rejectedAttempts.length, 1, 'the refused attempt stays on record, once');
});

test('a payment from another wallet is refused with payer_mismatch', async () => {
  const rt = simRuntime();
  const m = await market(rt);
  const bet = await rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '1' });
  pay(rt, bet.id, { from: wallet() });
  assert.equal((await rt.service.verifyBet(m.id, bet.id)).code, 'payer_mismatch');
});

test('one transaction cannot pay for two bets: duplicate_signature', async () => {
  const rt = simRuntime();
  const m = await market(rt);
  const who = wallet();
  const first = await rt.service.quoteBet(m.id, { wallet: who, side: 'YES', amount: '1' });
  const second = await rt.service.quoteBet(m.id, { wallet: who, side: 'YES', amount: '1' });
  const sig = pay(rt, first.id);
  assert.equal((await rt.service.verifyBet(m.id, first.id)).state, 'confirmed');
  const dup = await rt.service.verifyBet(m.id, second.id, { signature: sig });
  assert.equal(dup.code, 'duplicate_signature');
  assert.equal(dup.bet.status, 'QUOTED');
  // The same transaction carrying both references still pays only the first bet.
  const both = rt.ledger!.record({
    feePayer: who,
    transfers: [{ from: who, to: m.poolWallet, mint: m.token.mint, decimals: 6, amount: 1_000_000n }],
    references: [second.reference, first.reference],
  });
  const third = await rt.service.quoteBet(m.id, { wallet: who, side: 'NO', amount: '1' });
  assert.equal((await rt.service.verifyBet(m.id, second.id, { signature: both })).state, 'confirmed');
  assert.equal((await rt.service.verifyBet(m.id, third.id, { signature: both })).code, 'duplicate_signature');
  await rejects(rt.service.verifyBet(m.id, third.id, { signature: 'not base58!' }), 'invalid_signature');
});

test('an unpaid quote expires; a payment after expiry is refused with quote_expired', async () => {
  const rt = simRuntime();
  const m = await market(rt);
  const bet = await rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '1', ttlSeconds: 30 });
  rt.clock.advance(31);
  const expired = await rt.service.verifyBet(m.id, bet.id);
  assert.equal(expired.state, 'expired');
  assert.equal(expired.code, 'quote_expired');
  pay(rt, bet.id);
  const late = await rt.service.verifyBet(m.id, bet.id);
  assert.equal(late.code, 'quote_expired');
  assert.equal(late.bet.status, 'EXPIRED');
  await rejects(rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '1', ttlSeconds: 5 }), 'invalid_ttl');
});

test('betting closes at closesAt and at resolution', async () => {
  const rt = simRuntime();
  const m = await market(rt, 2);
  const bet = await rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '1' });
  assert.ok(new Date(bet.expiresAt) <= new Date(m.closesAt), 'a quote never outlives the market');
  rt.clock.advance(121);
  await rejects(rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '1' }), 'market_closed');
  const m2 = await market(rt);
  const late = await rt.service.quoteBet(m2.id, { wallet: wallet(), side: 'NO', amount: '1' });
  await rt.service.resolveMarket(m2.id, { outcome: 'YES' });
  assert.equal(rt.service.getBet(m2.id, late.id).status, 'EXPIRED');
  assert.equal(rt.service.getBet(m2.id, late.id).endedBy, 'market_closed');
  pay(rt, late.id);
  assert.equal((await rt.service.verifyBet(m2.id, late.id)).code, 'market_closed');
  await rejects(rt.service.quoteBet(m2.id, { wallet: wallet(), side: 'YES', amount: '1' }), 'market_closed');
});

test('full cycle: resolve picks up an unchecked payment, settles pro-rata, and the receipt verifies', async () => {
  const rt = simRuntime();
  const m = await market(rt);
  const [alice, bob, carol] = [wallet(), wallet(), wallet()];
  const a = await rt.service.quoteBet(m.id, { wallet: alice, side: 'YES', amount: '2' });
  const b = await rt.service.quoteBet(m.id, { wallet: bob, side: 'NO', amount: '1.5' });
  const c = await rt.service.quoteBet(m.id, { wallet: carol, side: 'YES', amount: '1' });
  for (const bet of [a, b, c]) pay(rt, bet.id);
  await rt.service.verifyBet(m.id, a.id);
  await rt.service.verifyBet(m.id, b.id);
  // carol's payment is on chain but nobody asked; resolution must still count it.
  const resolved = await rt.service.resolveMarket(m.id, { outcome: 'YES', note: 'closing price 251.20' });
  assert.equal(resolved.status, 'RESOLVED');
  assert.deepEqual(resolved.resolution!.preview.payouts.map((p) => [p.wallet, p.payout]), [
    [alice, '2980000'],
    [carol, '1490000'],
  ]);
  assert.equal((await rt.service.resolveMarket(m.id, { outcome: 'YES' })).status, 'RESOLVED', 'same outcome again is a no-op');
  await rejects(rt.service.resolveMarket(m.id, { outcome: 'NO' }), 'already_resolved');

  const settled = await rt.service.settleMarket(m.id);
  assert.equal(settled.status, 'SETTLED');
  const s = settled.settlement!;
  assert.equal(s.plan.totals.fee, '30000');
  assert.equal(BigInt(s.plan.totals.paidOut) + BigInt(s.plan.totals.fee), BigInt(s.plan.totals.pool));
  assert.match(s.batches[0].memo, /^DPSR1 RC-\S+ 1\/1 sha256:[0-9a-f]{64}$/);
  assert.ok(s.batches[0].memo.endsWith(s.hash));
  assert.equal(rt.ledger!.received(alice, m.token.mint), 2_980_000n);
  assert.equal(rt.ledger!.received(carol, m.token.mint), 1_490_000n);
  assert.equal(rt.ledger!.received(bob, m.token.mint), 0n);
  assert.equal(rt.ledger!.received(m.feeWallet, m.token.mint), 30_000n);

  const verification = await rt.service.verifyReceipt(s.receiptId);
  assert.equal(verification.verified, true);
  assert.equal(verification.recomputedHash, s.hash);

  // Settling again pays nothing more.
  const before = rt.ledger!.transactions.size;
  await rt.service.settleMarket(m.id);
  assert.equal(rt.ledger!.transactions.size, before);

  // A receipt edited after the fact no longer matches its on-chain memo.
  s.plan.payouts[0].payout = '3000000';
  const tampered = await rt.service.verifyReceipt(s.receiptId);
  assert.equal(tampered.verified, false);
  assert.equal(tampered.hashMatches, false);
  assert.equal(tampered.onchain[0].checks.find((x) => x.name === 'memo_commits_to_receipt_hash')!.ok, false);
});

test('settlement survives a failed send without paying twice', async () => {
  const rt = simRuntime();
  const m = await market(rt);
  const winner = wallet();
  const bet = await rt.service.quoteBet(m.id, { wallet: winner, side: 'NO', amount: '3' });
  pay(rt, bet.id);
  const loser = await rt.service.quoteBet(m.id, { wallet: wallet(), side: 'YES', amount: '1' });
  pay(rt, loser.id);
  await rt.service.resolveMarket(m.id, { outcome: 'NO' });

  rt.ledger!.failNextSend = true;
  await rejects(rt.service.settleMarket(m.id), 'settlement_in_progress');
  const pending = rt.service.getMarket(m.id).settlement!.batches[0];
  assert.equal(pending.status, 'SENT');
  const firstSignature = pending.signature;

  const done = await rt.service.settleMarket(m.id);
  assert.equal(done.status, 'SETTLED');
  assert.equal(done.settlement!.batches[0].signature, firstSignature, 'the retry resent the same signed bytes');
  assert.equal(rt.ledger!.received(winner, m.token.mint), 3_980_000n);
});

test('a batch whose blockhash expired unseen is rebuilt, and lands once', async () => {
  const rt = simRuntime();
  const m = await market(rt);
  const winner = wallet();
  const bet = await rt.service.quoteBet(m.id, { wallet: winner, side: 'YES', amount: '1' });
  pay(rt, bet.id);
  await rt.service.resolveMarket(m.id, { outcome: 'YES' });
  rt.ledger!.dropSends = true;
  await rejects(rt.service.settleMarket(m.id), 'settlement_in_progress');
  const lost = rt.service.getMarket(m.id).settlement!.batches[0].signature;
  rt.ledger!.blockHeight += 1000; // that transaction can no longer land
  rt.ledger!.dropSends = false;
  const done = await rt.service.settleMarket(m.id);
  assert.equal(done.status, 'SETTLED');
  assert.notEqual(done.settlement!.batches[0].signature, lost);
  assert.equal(done.settlement!.batches[0].sendAttempts, 2);
  assert.equal(rt.ledger!.received(winner, m.token.mint), 1_000_000n);
});

test('many winners are split into batches, each memo naming its batch', async () => {
  const rt = simRuntime({ SETTLE_BATCH_SIZE: '2' });
  const m = await market(rt);
  const winners = [wallet(), wallet(), wallet(), wallet(), wallet()];
  for (const w of winners) pay(rt, (await rt.service.quoteBet(m.id, { wallet: w, side: 'YES', amount: '1' })).id);
  pay(rt, (await rt.service.quoteBet(m.id, { wallet: wallet(), side: 'NO', amount: '1' })).id);
  await rt.service.resolveMarket(m.id, { outcome: 'YES' });
  const done = await rt.service.settleMarket(m.id);
  const s = done.settlement!;
  assert.equal(s.batches.length, 3); // 5 payouts + 1 fee transfer, 2 per batch
  assert.deepEqual(s.batches.map((b) => b.memo.split(' ')[2]), ['1/3', '2/3', '3/3']);
  assert.equal((await rt.service.verifyReceipt(s.receiptId)).verified, true);
});

test('no winners: stakes are refunded; empty market anchors a memo-only receipt', async () => {
  const rt = simRuntime();
  const m = await market(rt);
  const w1 = wallet();
  pay(rt, (await rt.service.quoteBet(m.id, { wallet: w1, side: 'NO', amount: '2' })).id);
  await rt.service.resolveMarket(m.id, { outcome: 'YES' });
  const done = await rt.service.settleMarket(m.id);
  assert.equal(done.settlement!.plan.mode, 'REFUND');
  assert.equal(rt.ledger!.received(w1, m.token.mint), 2_000_000n);

  const empty = await market(rt);
  await rt.service.resolveMarket(empty.id, { outcome: 'NO' });
  const anchored = await rt.service.settleMarket(empty.id);
  assert.equal(anchored.settlement!.plan.mode, 'EMPTY');
  assert.equal(anchored.settlement!.batches.length, 1);
  assert.equal((await rt.service.verifyReceipt(anchored.settlement!.receiptId)).verified, true);
});

test('settling before resolution is refused', async () => {
  const rt = simRuntime();
  const m = await market(rt);
  await rejects(rt.service.settleMarket(m.id), 'not_resolved');
  await rejects(rt.service.resolveMarket(m.id, { outcome: 'MAYBE' }), 'invalid_outcome');
});
