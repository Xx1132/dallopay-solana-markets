import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { canonicalJson } from '../src/canonical-json.js';
import {
  DEMO_MERCHANT_WALLET, PRESETS, RECORDED_DEVNET_PAYMENTS, TOKEN_2022_PROGRAM, USDC_DEVNET_MINT,
  checkReferenceOnChain, checkoutMemo, createOrder, fiatToUsdcUnits, newLedger, replay, settle, sha256Hex,
  simulatePayment, verifyPayment, type ParsedTx, type Rpc,
} from '../src/merchant-checkout.js';

const fixture = (name: string): ParsedTx => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

test('KRW and USD presets convert to exact USDC base units', () => {
  assert.equal(fiatToUsdcUnits('KRW', 4500), 3_214_286n); // 4,500 / 1,400 = 3.2142857 -> half up
  assert.equal(fiatToUsdcUnits('KRW', 700), 500_000n);
  assert.equal(fiatToUsdcUnits('USD', 12000), 120_000_000n);
  assert.throws(() => fiatToUsdcUnits('KRW', 0));
  assert.throws(() => fiatToUsdcUnits('USD', 1.5));
});

test('an order commits its invoice hash in the Memo and the Solana Pay URL', async () => {
  const order = await createOrder(PRESETS['busan-cafe'], new Date('2026-12-09T09:00:00Z'));
  assert.match(order.orderNo, /^DP-20261209-[0-9A-F]{4}$/);
  assert.equal(order.invoiceHash, await sha256Hex(canonicalJson(order.invoice)));
  assert.equal(order.memo, checkoutMemo(order.orderNo, order.invoiceHash));
  const url = new URL(order.payUrl);
  assert.equal(url.protocol, 'solana:');
  assert.equal(url.pathname, DEMO_MERCHANT_WALLET);
  assert.equal(url.searchParams.get('amount'), '3.214286');
  assert.equal(url.searchParams.get('spl-token'), USDC_DEVNET_MINT);
  assert.equal(url.searchParams.get('reference'), order.reference);
  assert.equal(url.searchParams.get('memo'), order.memo);
  assert.ok(!order.payUrl.includes('+'), 'spaces are percent-encoded for wallets');
  assert.equal(order.reference.length >= 32 && order.reference.length <= 44, true);
});

test('one-click flow: exact payment issues a receipt; replay, second payment, 1-unit short and Memo edits are rejected', async () => {
  const order = await createOrder(PRESETS['b2b-invoice']);
  const ledger = newLedger();
  const honest = simulatePayment(order, { slot: 10 });
  const verdict = await verifyPayment(order, honest, ledger);
  assert.equal(verdict.ok, true);
  assert.ok(verdict.checks.every(c => c.ok));
  const { receipt, receiptHash } = await settle(order, verdict, ledger, 'simulated');
  assert.equal(receipt.amountUnits, '120000000');
  assert.equal(receipt.fiat, '$120.00');
  assert.equal(receiptHash, await sha256Hex(canonicalJson(receipt)));

  const codes = async (tx: ParsedTx) => {
    const v = await verifyPayment(order, tx, ledger);
    return v.ok ? 'ok' : v.code;
  };
  assert.equal(await codes(replay(honest)), 'duplicate_signature');
  assert.equal(await codes(simulatePayment(order)), 'already_paid');
  assert.equal(await codes(simulatePayment(order, { amountUnits: '119999999' })), 'amount_mismatch');
  assert.equal(await codes(simulatePayment(order, { amountUnits: '120000001' })), 'amount_mismatch');
  const forged = checkoutMemo(order.orderNo, await sha256Hex(canonicalJson({ ...order.invoice, fiatMinor: 100 })));
  assert.equal(await codes(simulatePayment(order, { memo: forged })), 'memo_hash_mismatch');
  assert.equal(await codes(simulatePayment(order, { memo: 'DPAY1 ' + order.orderNo })), 'memo_hash_mismatch');
  assert.equal(ledger.usedSignatures.size, 1);
  await assert.rejects(settle(order, await verifyPayment(order, replay(honest), ledger), ledger, 'simulated'));
});

test('wrong reference, recipient, mint, failed execution and missing Memo are rejected before a receipt', async () => {
  const order = await createOrder(PRESETS['busan-cafe']);
  const code = async (tx: ParsedTx) => { const v = await verifyPayment(order, tx); return v.ok ? 'ok' : v.code; };
  assert.equal(await code(simulatePayment(order, { reference: null })), 'reference_mismatch');
  assert.equal(await code(simulatePayment(order, { recipient: 'SomeoneElse111111111111111111111111111111111' })), 'recipient_mismatch');
  assert.equal(await code(simulatePayment(order, { mint: 'So11111111111111111111111111111111111111112' })), 'mint_mismatch');
  assert.equal(await code(simulatePayment(order, { failed: true })), 'transaction_failed');
  const noMemo = simulatePayment(order);
  noMemo.transaction.message.instructions.shift();
  assert.equal(await code(noMemo), 'memo_missing');
  const writableRef = simulatePayment(order);
  writableRef.transaction.message.accountKeys.find(k => k.pubkey === order.reference)!.writable = true;
  assert.equal(await code(writableRef), 'reference_mismatch');
  const otherProgram = simulatePayment(order, { tokenProgram: 'Fake1111111111111111111111111111111111111111' });
  assert.equal(await code(otherProgram), 'no_transfer_found');
});

test('a Token-2022 USDC transfer passes the same checks', async () => {
  const order = await createOrder(PRESETS['busan-cafe']);
  const verdict = await verifyPayment(order, simulatePayment(order, { tokenProgram: TOKEN_2022_PROGRAM }));
  assert.equal(verdict.ok, true);
  assert.equal(verdict.ok && verdict.tokenProgram, TOKEN_2022_PROGRAM);
});

test('real Devnet transactions: the 0.10 USDC payment is accepted and the 0.05 USDC underpayment is rejected', async () => {
  const [paid, short] = RECORDED_DEVNET_PAYMENTS;
  const txs = new Map<string, ParsedTx>([
    [paid.signature, fixture('devnet-payment-accepted.json')],
    [short.signature, fixture('devnet-payment-underpaid.json')],
  ]);
  const byReference = new Map([[paid.order.reference, paid], [short.order.reference, short]]);
  const calls: string[] = [];
  const rpc: Rpc = async (method, params) => {
    calls.push(method);
    if (method === 'getSignaturesForAddress') {
      const row = byReference.get(String(params[0]));
      return row ? [{ signature: row.signature, slot: txs.get(row.signature)!.slot }] : [];
    }
    assert.equal(method, 'getTransaction');
    return txs.get(String(params[0])) ?? null;
  };
  const accepted = await checkReferenceOnChain(paid.order, rpc);
  assert.equal(accepted.state, 'paid');
  assert.equal(accepted.attempts[0].ok && accepted.attempts[0].payer, 'bC7zHbwgxNJBy4KMktWD3wQMcHj6syprAw169ZoHJRG');
  assert.equal(accepted.attempts[0].ok && accepted.attempts[0].slot, 527936894);
  const rejected = await checkReferenceOnChain(short.order, rpc);
  assert.equal(rejected.state, 'rejected');
  assert.equal(!rejected.attempts[0].ok && rejected.attempts[0].code, 'amount_mismatch');
  assert.match(rejected.attempts[0].ok ? '' : rejected.attempts[0].detail, /100000 .* 50000/);
  assert.deepEqual(calls, ['getSignaturesForAddress', 'getTransaction', 'getSignaturesForAddress', 'getTransaction']);

  // The real accepted transaction is still refused for a different order or a replay.
  const ledger = newLedger();
  ledger.usedSignatures.add(paid.signature);
  const again = await verifyPayment(paid.order, fixture('devnet-payment-accepted.json'), ledger);
  assert.equal(!again.ok && again.code, 'duplicate_signature');
  const wrongOrder = await verifyPayment({ ...paid.order, amountUnits: '100001' }, fixture('devnet-payment-accepted.json'));
  assert.equal(!wrongOrder.ok && wrongOrder.code, 'amount_mismatch');
  const editedMemo = fixture('devnet-payment-accepted.json');
  editedMemo.transaction.message.instructions[0].parsed = 'DalloPay:DP-20261130-0000';
  assert.equal((await verifyPayment(paid.order, editedMemo)).ok, false);
});

test('a reference that is not yet on Devnet stays pending', async () => {
  const order = await createOrder(PRESETS['busan-cafe']);
  const result = await checkReferenceOnChain(order, async () => []);
  assert.equal(result.state, 'pending');
});

test('the public demo build publishes the checkout module', () => {
  const build = readFileSync(new URL('../scripts/build-demo.mjs', import.meta.url), 'utf8');
  assert.match(build, /'merchant-checkout'/);
});
