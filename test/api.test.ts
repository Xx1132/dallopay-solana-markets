import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { call, listen, simRuntime, wallet } from './helpers.js';

const rt = simRuntime();
let url = '';
let close: () => Promise<void>;

before(async () => {
  ({ url, close } = await listen(rt));
});
after(() => close());

test('operator actions need the operator token', async () => {
  const r = await call(url, '/api/markets', { method: 'POST', body: { question: 'Will it rain in Seoul tomorrow?' } });
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, 'operator_token_required');
});

test('the HTTP lifecycle: market, bet quote, payment checks, resolve, settle, receipt', async () => {
  const created = await call(url, '/api/markets', { method: 'POST', operator: true, body: { question: 'Will SOL perps funding turn negative this week?', closesInMinutes: 30 } });
  assert.equal(created.status, 200);
  const id = created.body.market.id as string;

  const yes = wallet();
  const no = wallet();
  const q1 = await call(url, `/api/markets/${id}/bet`, { method: 'POST', body: { wallet: yes, side: 'YES', amount: '4' } });
  assert.equal(q1.status, 201);
  assert.ok(q1.body.bet.payUrl.startsWith(`solana:${rt.config.poolWallet}?amount=4&spl-token=`));
  assert.equal(q1.body.bet.qrPath, `/qr/${q1.body.bet.id}.png`);
  const qr = await fetch(url + q1.body.bet.qrPath);
  assert.equal(qr.headers.get('content-type'), 'image/png');

  const q2 = await call(url, `/api/markets/${id}/bet`, { method: 'POST', body: { wallet: no, side: 'NO', amount: '1' } });
  const bad = await call(url, `/api/markets/${id}/bet`, { method: 'POST', body: { wallet: 'abc', side: 'YES', amount: '1' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'invalid_wallet');

  // Wrong amount from the simulated wallet: refused, quote stays open.
  await call(url, '/api/sim/pay', { method: 'POST', body: { marketId: id, betId: q1.body.bet.id, amount: '3.99' } });
  const refused = await call(url, `/api/markets/${id}/bet/${q1.body.bet.id}/verify`, { method: 'POST', body: {} });
  assert.equal(refused.body.state, 'rejected');
  assert.equal(refused.body.code, 'amount_mismatch');

  const paid = await call(url, '/api/sim/pay', { method: 'POST', body: { marketId: id, betId: q1.body.bet.id } });
  const ok = await call(url, `/api/markets/${id}/bet/${q1.body.bet.id}/verify`, { method: 'POST', body: {} });
  assert.equal(ok.body.state, 'confirmed');
  assert.equal(ok.body.bet.payment.signature, paid.body.signature);

  // The same transaction offered for the other bet is a duplicate.
  const dup = await call(url, `/api/markets/${id}/bet/${q2.body.bet.id}/verify`, { method: 'POST', body: { signature: paid.body.signature } });
  assert.equal(dup.body.code, 'duplicate_signature');
  await call(url, '/api/sim/pay', { method: 'POST', body: { marketId: id, betId: q2.body.bet.id } });
  assert.equal((await call(url, `/api/markets/${id}/bet/${q2.body.bet.id}/verify`, { method: 'POST', body: {} })).body.state, 'confirmed');

  const resolved = await call(url, `/api/markets/${id}/resolve`, { method: 'POST', operator: true, body: { outcome: 'YES' } });
  assert.equal(resolved.body.market.status, 'RESOLVED');
  assert.deepEqual(resolved.body.market.resolution.preview.payouts, [{ wallet: yes, stake: '4000000', payout: '4980000' }]);

  const settled = await call(url, `/api/markets/${id}/settle`, { method: 'POST', operator: true, body: {} });
  assert.equal(settled.status, 200);
  assert.equal(settled.body.state, 'settled');
  const receiptId = settled.body.market.settlement.receiptId as string;
  assert.equal(settled.body.market.settlement.batches[0].wire, undefined, 'signed bytes are not exposed');

  const doc = await call(url, `/api/receipts/${receiptId}`);
  assert.equal(doc.body.plan.schema, 'dallopay.prediction-settlement/v1');
  const verified = await call(url, `/api/receipts/${receiptId}/verify`);
  assert.equal(verified.body.verified, true);

  // Anyone can post the receipt JSON they hold; an edited one fails.
  assert.equal((await call(url, '/api/receipts/verify', { method: 'POST', body: doc.body })).body.verified, true);
  const edited = structuredClone(doc.body);
  edited.plan.payouts[0].wallet = wallet();
  const editedCheck = await call(url, '/api/receipts/verify', { method: 'POST', body: edited });
  assert.equal(editedCheck.body.verified, false);
  assert.equal(editedCheck.body.hashMatches, false);
});

test('errors are JSON with a code', async () => {
  assert.equal((await call(url, '/api/markets/MK-none')).body.error.code, 'market_not_found');
  assert.equal((await call(url, '/api/receipts/RC-none/verify')).body.error.code, 'receipt_not_found');
  assert.equal((await call(url, '/api/nope')).status, 404);
  const res = await fetch(url + '/api/markets', { method: 'POST', headers: { 'content-type': 'application/json', 'x-operator-token': 'x' }, body: '{' });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as any).error.code, 'invalid_json');
});

test('the dashboard is served with a mode banner and a content security policy', async () => {
  const res = await fetch(url + '/');
  const html = await res.text();
  assert.match(html, /SIMULATED · no network, no funds/);
  assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  const config = await call(url, '/api/config');
  assert.equal(config.body.mode, 'simulated');
  assert.equal(config.body.operatorTokenRequired, true);
  assert.equal(JSON.stringify(config.body).includes('Secret'), false);
});
