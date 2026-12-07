import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DEVNET_GENESIS_HASH, type ParsedTransaction } from '../src/chain.js';
import { SimulatedLedger } from '../src/simulated.js';
import type { Evidence } from '../scripts/devnet-verify.js';

interface AuditRow {
  kind: 'deposit' | 'settlement';
  status: 'verified' | 'mismatch' | 'unavailable';
  slot: number | null;
  detail: string;
}
type Rpc = (method: string, params: unknown[]) => Promise<unknown>;
const { runLiveAudit } = await import(new URL('../public/judge/devnet-audit.js', import.meta.url).href) as {
  runLiveAudit(evidence: Evidence, options: { rpc?: Rpc; fetchImpl?: typeof fetch }): Promise<{
    status: AuditRow['status']; planHash: string; precommit: string; memo: string | null; transactions: AuditRow[];
  }>;
};

function fixtures() {
  const evidence: Evidence = JSON.parse(readFileSync(new URL('../docs/devnet-receipt.json', import.meta.url), 'utf8'));
  const { receipt } = evidence;
  const { plan } = receipt;
  const ledger = new SimulatedLedger();
  const slots = [530108123, 530108126, 530108130];
  for (const [i, bet] of plan.bets.entries()) {
    ledger.record({ feePayer: bet.wallet, signature: bet.signature, references: [evidence.deposits[i].reference],
      memo: `DPSR bet ${bet.betId}`, transfers: [{ from: bet.wallet, to: plan.poolWallet,
        mint: plan.token.mint, decimals: plan.token.decimals, amount: BigInt(bet.amount) }] });
    ledger.transactions.get(bet.signature)!.slot = slots[i];
  }
  const batch = receipt.batches[0];
  ledger.record({ feePayer: plan.poolWallet, signature: batch.signature!, memo: batch.memo,
    transfers: plan.batches[0].transfers.map(row => ({ from: plan.poolWallet, to: row.wallet,
      mint: plan.token.mint, decimals: plan.token.decimals, amount: BigInt(row.amount) })) });
  const settlement = ledger.transactions.get(batch.signature!)!;
  settlement.slot = batch.slot!;
  const rpc: Rpc = async (method, params) => {
    if (method === 'getGenesisHash') {
      assert.deepEqual(params, []);
      return DEVNET_GENESIS_HASH;
    }
    assert.equal(method, 'getTransaction');
    assert.deepEqual(params[1], { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 });
    return ledger.transactions.get(String(params[0])) ?? null;
  };
  return { evidence, ledger, settlement, rpc };
}

test('browser audit requires finalized RPC reads for three deposits and the payout, including all Memos', async () => {
  const { evidence, settlement, rpc } = fixtures();
  // The fee recipient ATA was created inside the published payout transaction.
  settlement.meta!.preTokenBalances = settlement.meta!.preTokenBalances!.filter(b => b.owner !== evidence.receipt.plan.feeWallet);
  const result = await runLiveAudit(evidence, { rpc });
  assert.equal(result.status, 'verified');
  assert.equal(result.planHash, evidence.receipt.hash);
  assert.equal(result.precommit, 'not-recorded');
  assert.equal(result.memo, evidence.receipt.batches[0].memo);
  assert.deepEqual(result.transactions.map(row => row.slot), [530108123, 530108126, 530108130, 530108140]);
});

test('browser audit rejects a one-base-unit net balance difference even with a valid signed transfer and Memo', async () => {
  const { evidence, settlement, rpc } = fixtures();
  settlement.meta!.postTokenBalances!.find(b => b.owner === evidence.receipt.plan.payouts[0].wallet)!.uiTokenAmount!.amount = '2979999';
  const result = await runLiveAudit(evidence, { rpc });
  assert.equal(result.status, 'mismatch');
  assert.match(result.transactions[3].detail, /base unit/i);
});

test('browser audit checks the RPC signature, settlement slot, deposit reference, signer and program-owned Memo', async () => {
  const changes: Array<{ row: number; change: (tx: ParsedTransaction) => void }> = [
    { row: 0, change: tx => { tx.transaction.signatures[0] = 'different'; } },
    { row: 3, change: tx => { tx.slot += 1; } },
    { row: 1, change: tx => { tx.transaction.message.accountKeys[0].signer = false; } },
    { row: 2, change: tx => { tx.transaction.message.instructions[1].programId = 'other-program'; } },
    { row: 0, change: tx => { const parsed = tx.transaction.message.instructions[0].parsed as { info: { signers: string[] } };
      parsed.info.signers = []; } },
    { row: 3, change: tx => { tx.transaction.message.instructions.at(-1)!.parsed = 'different Memo'; } },
  ];
  for (const { row, change } of changes) {
    const { evidence, ledger, rpc } = fixtures();
    change([...ledger.transactions.values()][row]);
    const result = await runLiveAudit(evidence, { rpc });
    assert.equal(result.status, 'mismatch');
    assert.equal(result.transactions[row].status, 'mismatch');
  }
});

test('browser audit fails closed on a changed receipt, wrong genesis, unavailable RPC or pruned historical transaction', async () => {
  const { evidence, rpc, ledger } = fixtures();
  const altered = structuredClone(evidence);
  altered.receipt.plan.payouts[0].payout = '2979999';
  assert.equal((await runLiveAudit(altered, { rpc })).status, 'mismatch');
  assert.equal((await runLiveAudit(evidence, { rpc: async () => 'mainnet' })).status, 'mismatch');
  assert.equal((await runLiveAudit(evidence, { rpc: async () => { throw Error('429'); } })).status, 'unavailable');
  ledger.transactions.delete(evidence.deposits[0].signature);
  const result = await runLiveAudit(evidence, { rpc });
  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.transactions.map(row => row.status), ['unavailable', 'verified', 'verified', 'verified']);
});

test('browser retries unavailable historical reads on a fixed independent Devnet route with its own genesis check', async () => {
  const { evidence, rpc } = fixtures();
  const calls: { endpoint: string; method: string }[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    const { method, params } = JSON.parse(String(init?.body));
    const endpoint = String(url);
    calls.push({ endpoint, method });
    assert.ok(['https://solana-devnet.api.onfinality.io/public', 'https://api.devnet.solana.com'].includes(endpoint));
    assert.equal(init?.credentials, 'omit');
    if (endpoint === 'https://api.devnet.solana.com' && method === 'getTransaction') return new Response(null, { status: 502 });
    return Response.json({ jsonrpc: '2.0', id: 1, result: await rpc(method, params) });
  };
  assert.equal((await runLiveAudit(evidence, { fetchImpl })).status, 'verified');
  assert.equal(calls.filter(c => c.endpoint === 'https://solana-devnet.api.onfinality.io/public' && c.method === 'getGenesisHash').length, 1);
  assert.equal(calls.filter(c => c.endpoint === 'https://solana-devnet.api.onfinality.io/public' && c.method === 'getTransaction').length, 4);
});

test('browser cannot use a fallback transaction from a provider on another cluster', async () => {
  const { evidence } = fixtures();
  const fetchImpl: typeof fetch = async (url, init) => {
    const { method } = JSON.parse(String(init?.body));
    if (String(url) === 'https://api.devnet.solana.com') {
      return Response.json({ jsonrpc: '2.0', id: 1, result: method === 'getGenesisHash' ? DEVNET_GENESIS_HASH : null });
    }
    assert.equal(method, 'getGenesisHash');
    return Response.json({ jsonrpc: '2.0', id: 1, result: 'different-cluster' });
  };
  assert.equal((await runLiveAudit(evidence, { fetchImpl })).status, 'unavailable');
});
