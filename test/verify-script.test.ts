// scripts/verify.mjs is the one-line judge self-check (curl | node). These tests pin it to the
// same rules as the rail: canonical hashes, the browser live audit and the DPAY1 checkout verifier.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { canonicalHash } from '../src/canonical.js';
import { DEVNET_GENESIS_HASH, type ParsedTransaction } from '../src/chain.js';
import { canonicalJson } from '../src/canonical-json.js';
import { checkoutMemo, fiatToUsdcUnits, sha256Hex, simulatePayment, type Invoice } from '../src/merchant-checkout.js';
import { SimulatedLedger } from '../src/simulated.js';
import type { Evidence } from '../scripts/devnet-verify.js';

type Rpc = (method: string, params: unknown[]) => Promise<unknown>;
(globalThis as { __DPAY_VERIFY_IMPORT__?: boolean }).__DPAY_VERIFY_IMPORT__ = true;
const verify = await import(new URL('../scripts/verify.mjs', import.meta.url).href) as {
  GENESIS: string; PLAN_HASH: string; SAMPLE_INVOICE: Invoice;
  canonicalJson(value: unknown): string;
  checkDpay1(tx: unknown, invoice: Invoice): Promise<{ memo: string; hash: string }>;
  main(argv: string[], options: { rpc: Rpc; fetchImpl?: typeof fetch }): Promise<number>;
};

function devnet() {
  const evidence: Evidence = JSON.parse(readFileSync(new URL('../docs/devnet-receipt.json', import.meta.url), 'utf8'));
  const { plan } = evidence.receipt;
  const ledger = new SimulatedLedger();
  const slots = [530108123, 530108126, 530108130];
  for (const [i, bet] of plan.bets.entries()) {
    ledger.record({ feePayer: bet.wallet, signature: bet.signature, references: [evidence.deposits[i].reference],
      memo: `DPSR bet ${bet.betId}`, transfers: [{ from: bet.wallet, to: plan.poolWallet,
        mint: plan.token.mint, decimals: plan.token.decimals, amount: BigInt(bet.amount) }] });
    ledger.transactions.get(bet.signature)!.slot = slots[i];
  }
  const batch = evidence.receipt.batches[0];
  ledger.record({ feePayer: plan.poolWallet, signature: batch.signature!, memo: batch.memo,
    transfers: plan.batches[0].transfers.map(row => ({ from: plan.poolWallet, to: row.wallet,
      mint: plan.token.mint, decimals: plan.token.decimals, amount: BigInt(row.amount) })) });
  const settlement = ledger.transactions.get(batch.signature!)! as ParsedTransaction;
  settlement.slot = batch.slot!;
  const rpc: Rpc = async (method, params) => method === 'getGenesisHash' ? DEVNET_GENESIS_HASH
    : ledger.transactions.get(String(params[0])) ?? null;
  return { evidence, settlement, rpc };
}

const quiet = async <T>(fn: () => Promise<T>) => {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
};

test('verify.mjs is ASCII-only so a pasted pipe works in any terminal code page', () => {
  const source = readFileSync(new URL('../scripts/verify.mjs', import.meta.url), 'utf8');
  assert.equal(/[^\x00-\x7f]/.test(source), false);
});

test('verify.mjs pins the same Devnet genesis and the published plan hash, with the rail canonical JSON', () => {
  const evidence: Evidence = JSON.parse(readFileSync(new URL('../docs/devnet-receipt.json', import.meta.url), 'utf8'));
  assert.equal(verify.GENESIS, DEVNET_GENESIS_HASH);
  assert.equal(verify.PLAN_HASH, evidence.receipt.hash);
  assert.equal(verify.canonicalJson(evidence.receipt.plan), canonicalJson(evidence.receipt.plan));
  assert.equal(canonicalHash(evidence.receipt.plan), verify.PLAN_HASH);
});

test('verify.mjs passes the four finalized transactions of the published receipt', async () => {
  const { evidence, settlement, rpc } = devnet();
  settlement.meta!.preTokenBalances = settlement.meta!.preTokenBalances!.filter(b => b.owner !== evidence.receipt.plan.feeWallet);
  const fetchImpl = (async () => new Response(JSON.stringify(evidence))) as unknown as typeof fetch;
  assert.equal(await quiet(() => verify.main(['--evidence', 'https://example.test/receipt.json'], { rpc, fetchImpl })), 0);
});

test('verify.mjs fails on a one-base-unit payout difference, a changed Memo or an edited receipt', async () => {
  {
    const { evidence, settlement, rpc } = devnet();
    settlement.meta!.postTokenBalances!.find(b => b.owner === evidence.receipt.plan.payouts[0].wallet)!.uiTokenAmount!.amount = '2979999';
    const fetchImpl = (async () => new Response(JSON.stringify(evidence))) as unknown as typeof fetch;
    assert.equal(await quiet(() => verify.main(['--evidence', 'https://example.test/r.json'], { rpc, fetchImpl })), 1);
  }
  {
    const { evidence, settlement, rpc } = devnet();
    const memo = settlement.transaction.message.instructions.find(ix => typeof ix.parsed === 'string')!;
    memo.parsed = String(memo.parsed).replace(/.$/, '0');
    const fetchImpl = (async () => new Response(JSON.stringify(evidence))) as unknown as typeof fetch;
    assert.ok(await quiet(() => verify.main(['--evidence', 'https://example.test/r.json'], { rpc, fetchImpl })) >= 1);
  }
  {
    const { evidence, rpc } = devnet();
    evidence.receipt.plan.totals.fee = '30001';
    const fetchImpl = (async () => new Response(JSON.stringify(evidence))) as unknown as typeof fetch;
    assert.ok(await quiet(() => verify.main(['--evidence', 'https://example.test/r.json'], { rpc, fetchImpl })) >= 1);
  }
});

test('verify.mjs DPAY1 sample uses the checkout invoice schema, rate and hash, and rejects an edited Memo', async () => {
  const invoice = verify.SAMPLE_INVOICE;
  assert.equal(invoice.amountUnits, fiatToUsdcUnits('KRW', 4500).toString());
  const hash = await sha256Hex(canonicalJson(invoice));
  const order = { orderNo: invoice.orderNo, merchantWallet: invoice.merchantWallet, mint: invoice.mint,
    amountUnits: invoice.amountUnits, reference: invoice.reference, memo: checkoutMemo(invoice.orderNo, hash), invoice, invoiceHash: hash };
  const paid = simulatePayment(order);
  assert.deepEqual(await verify.checkDpay1(paid, invoice), { memo: order.memo, hash });
  await assert.rejects(verify.checkDpay1(simulatePayment(order, { memo: checkoutMemo(invoice.orderNo, '0'.repeat(64)) }), invoice), /memo_hash_mismatch/);
  await assert.rejects(verify.checkDpay1(simulatePayment(order, { amountUnits: '3214285' }), invoice), /exact transfer/);
  await assert.rejects(verify.checkDpay1(paid, { ...invoice, fiatMinor: 4501 }), /memo_hash_mismatch/);
});
