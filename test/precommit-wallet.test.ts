import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Keypair, Transaction } from '@solana/web3.js';
import { settlementTransaction } from '../src/devnet.js';
import { hashPlan, precommitMemo } from '../src/receipt.js';
import type { SettlementPlan } from '../src/types.js';

test('offline CLI signs only the exact memo-only Solana transaction for a pre-commit', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rail-precommit-signer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const organizer = Keypair.generate();
  const historical = JSON.parse(readFileSync(new URL('../docs/devnet-receipt.json', import.meta.url), 'utf8'));
  const plan: SettlementPlan = { ...historical.receipt.plan, poolWallet: organizer.publicKey.toBase58(), precommit: 'memo-before-payout/v1' };
  const hash = hashPlan(plan);
  const memo = precommitMemo(plan, hash);
  const blockhash = Keypair.generate().publicKey.toBase58();
  const height = 1200;
  const write = (name: string, body: unknown) => writeFileSync(join(dir, name), JSON.stringify(body), { mode: 0o600 });
  write('wallet.json', [...organizer.secretKey]);
  write('checkpoint.json', { cluster: 'devnet', blockhash, lastValidBlockHeight: height, planHash: hash, batchIndex: 0 });

  function sign(draft: Transaction) {
    draft.recentBlockhash = blockhash;
    write('request.json', {
      state: 'awaiting_signature', market: { id: plan.marketId, settlement: { plan, hash } },
      signingRequest: { batchIndex: 0, wallet: plan.poolWallet, lastValidBlockHeight: height,
        unsignedTransaction: draft.serialize({ requireAllSignatures: false }).toString('base64') },
    });
    return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/sign-batch.ts',
      '--request', join(dir, 'request.json'), '--keypair', join(dir, 'wallet.json'),
      '--expect-hash', hash, '--checkpoint', join(dir, 'checkpoint.json')], { encoding: 'utf8' });
  }

  const draft = settlementTransaction(organizer.publicKey, [], memo, plan.token);
  const accepted = sign(draft);
  assert.equal(accepted.status, 0, accepted.stderr);
  const result = JSON.parse(accepted.stdout);
  assert.equal(result.batchIndex, 0);
  const signed = Transaction.from(Buffer.from(result.signedTransaction, 'base64'));
  assert.equal(signed.verifySignatures(), true);
  assert.deepEqual(signed.serializeMessage(), draft.serializeMessage());

  const mixed = settlementTransaction(organizer.publicKey, plan.batches[0].transfers, memo, plan.token);
  const rejected = sign(mixed);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /instructions or accounts differ/);
  assert.equal(rejected.stdout.trim(), '');
});
