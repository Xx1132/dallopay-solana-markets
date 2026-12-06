import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Connection, Keypair, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { DEVNET_GENESIS_HASH } from '../src/chain.js';
import { DEVNET_USDC_MINT, loadConfig } from '../src/config.js';
import { archivedDevnetBlockhash, DevnetSender } from '../src/devnet.js';

const token = { mint: DEVNET_USDC_MINT, decimals: 6, symbol: 'USDC' };

function mockConnection(overrides: Record<string, unknown> = {}): Connection {
  return {
    getGenesisHash: async () => DEVNET_GENESIS_HASH,
    getLatestBlockhashAndContext: async () => ({
      context: { slot: 4500 }, value: { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 4000 },
    }),
    getBlockHeight: async () => 4001,
    getSignatureStatuses: async () => ({ value: [null] }),
    getTransaction: async () => null,
    getFirstAvailableBlock: async () => 0,
    ...overrides,
  } as unknown as Connection;
}

test('external Devnet organizer signs only the prepared payout and receipt', async () => {
  const organizer = Keypair.generate();
  const env = { SOLANA_MODE: 'devnet', POOL_WALLET: organizer.publicKey.toBase58(), OPERATOR_TOKEN: 'x'.repeat(24) };
  const config = loadConfig(env);
  assert.equal(config.poolSigner, null);
  assert.throws(() => loadConfig({ ...env, POOL_SECRET_KEY: bs58.encode(organizer.secretKey) }), /external signing/i);
  const sender = new DevnetSender(mockConnection(), organizer.publicKey);
  const transfers = [{ wallet: Keypair.generate().publicKey.toBase58(), amount: '1000000', kind: 'payout' as const }];
  const draft = await sender.build(transfers, 'DPSR1 receipt hash', token);
  assert.equal(draft.signature, null);
  assert.throws(() => sender.acceptSignature(draft.wire, draft.wire));
  const walletTx = Transaction.from(Buffer.from(draft.wire, 'base64'));
  walletTx.sign(organizer);
  assert.equal(sender.acceptSignature(draft.wire, walletTx.serialize().toString('base64')), bs58.encode(walletTx.signature!));
  walletTx.instructions.at(-1)!.data = Buffer.from('different receipt');
  walletTx.sign(organizer);
  assert.throws(() => sender.acceptSignature(draft.wire, walletTx.serialize().toString('base64')), /differs/);
});

test('an RPC with the wrong genesis cannot prepare or send transactions', async () => {
  const sender = new DevnetSender(mockConnection({ getGenesisHash: async () => 'wrong-cluster' }), Keypair.generate());
  await assert.rejects(sender.build([], 'memo', token), /genesis/);
  await assert.rejects(sender.send(''), /genesis/);
});

test('expired blockhash recovery waits for finality and usable RPC history', async () => {
  const owner = Keypair.generate().publicKey;
  const state = (overrides: Record<string, unknown>) => new DevnetSender(mockConnection(overrides), owner).status('signature', 4000);
  assert.equal(await state({ getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'processed', err: null }] }) }), 'pending');
  assert.equal(await state({ getTransaction: async () => ({ meta: { err: null } }) }), 'confirmed');
  assert.equal(await state({ getFirstAvailableBlock: async () => 4321, getBlock: async () => ({ blockHeight: 3999 }) }), 'pending');
  assert.equal(await state({}), 'expired');
});

test('wallet can reconcile an expired draft only with its exact finalized Devnet blockhash', async () => {
  const rpc = mockConnection({
    getBlocks: async (start: number, end: number, commitment: string) => {
      assert.deepEqual([start, end, commitment], [448, 480, 'finalized']);
      return [475, 478];
    },
    getBlock: async (slot: number) => ({ blockhash: slot === 475 ? 'matching' : 'different' }),
  });
  assert.equal(await archivedDevnetBlockhash(rpc, 'matching', 480), true);
  assert.equal(await archivedDevnetBlockhash(rpc, 'unknown', 480), false);
  assert.equal(await archivedDevnetBlockhash(rpc, 'matching', undefined), false);
});
