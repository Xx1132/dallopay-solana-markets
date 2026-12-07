/**
 * Keep the organizer key outside the rail. Review the receipt plan, then pin
 * its canonical hash using --expect-hash. This command never broadcasts.
 * For air-gapped signing, produce --checkpoint-out on the networked machine
 * and transfer the checkpoint, request and reviewed hash to the signer.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Connection, Keypair, Transaction } from '@solana/web3.js';
import { assertDevnet } from '../src/chain.js';
import { archivedDevnetBlockhash, settlementTransaction } from '../src/devnet.js';
import { hashPlan, memoFor, precommitMemo } from '../src/receipt.js';
import type { SettlementPlan } from '../src/types.js';

interface RequestEnvelope {
  state: string;
  market: { id: string; settlement: { hash: string; plan: SettlementPlan } };
  signingRequest: {
    batchIndex: number;
    unsignedTransaction: string;
    wallet?: string;
    poolWallet?: string;
    lastValidBlockHeight: number;
    blockhashSlot?: number;
  };
}

interface Checkpoint {
  cluster: string;
  blockhash: string;
  planHash: string;
  batchIndex: number;
  lastValidBlockHeight: number;
}

const { values } = parseArgs({ options: {
  request: { type: 'string' }, keypair: { type: 'string' }, 'expect-hash': { type: 'string' },
  rpc: { type: 'string', default: 'https://api.devnet.solana.com' }, out: { type: 'string' },
  checkpoint: { type: 'string' }, 'checkpoint-out': { type: 'string' },
} });

function writeJson(value: unknown, path?: string): void {
  const body = JSON.stringify(value, null, 2) + '\n';
  if (path) writeFileSync(path, body, { flag: 'wx', mode: 0o600 });
  else process.stdout.write(body);
}

function loadKeypair(path: string): Keypair {
  try {
    const bytes: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(bytes) || bytes.length !== 64 || !bytes.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
      throw new Error();
    }
    return Keypair.fromSecretKey(Uint8Array.from(bytes));
  } catch {
    throw new Error('Could not read a Solana CLI JSON keypair from --keypair.');
  }
}

async function main(): Promise<void> {
  const expectedHash = values['expect-hash'];
  if (!values.request || !expectedHash || !/^[0-9a-f]{64}$/.test(expectedHash)) {
    throw new Error('Pass --request pending.json and --expect-hash <independently reviewed plan SHA-256>.');
  }
  const checkpointOut = values['checkpoint-out'];
  if (checkpointOut && (values.checkpoint || values.out || values.keypair)) {
    throw new Error('--checkpoint-out prepares a trusted blockhash on a networked machine and takes no signing options.');
  }
  if (!checkpointOut && !values.keypair) throw new Error('Pass --keypair <path> to sign the reviewed batch.');
  const request: RequestEnvelope = JSON.parse(readFileSync(values.request, 'utf8').replace(/^\uFEFF/, ''));
  const { market, signingRequest: batch } = request;
  const plan = market?.settlement?.plan;
  if (request.state !== 'awaiting_signature' || !batch || !plan || plan.schema !== 'dallopay.prediction-settlement/v1' ||
      plan.cluster !== 'devnet' || market.id !== plan.marketId || market.settlement.hash !== expectedHash || hashPlan(plan) !== expectedHash) {
    throw new Error('Expected a pending Devnet batch for the reviewed settlement plan.');
  }
  const commitment = batch.batchIndex === 0 && plan.precommit === 'memo-before-payout/v1';
  const planned = commitment ? { index: 0, transfers: [] } : plan.batches[batch.batchIndex - 1];
  if (!Number.isSafeInteger(batch.batchIndex) || !planned || planned.index !== batch.batchIndex ||
      !Number.isSafeInteger(batch.lastValidBlockHeight) || batch.lastValidBlockHeight <= 0 ||
      (batch.wallet ?? batch.poolWallet) !== plan.poolWallet) {
    throw new Error('Batch index, organizer wallet or validity height does not match the plan.');
  }
  const transaction = Transaction.from(Buffer.from(batch.unsignedTransaction, 'base64'));
  const wallet = transaction.feePayer;
  const blockhash = transaction.recentBlockhash;
  if (!wallet || wallet.toBase58() !== plan.poolWallet || !blockhash || transaction.signatures.length !== 1 ||
      transaction.signatures[0].signature !== null || !transaction.signatures[0].publicKey.equals(wallet)) {
    throw new Error('Expected an unsigned transaction with the organizer as its only signer and fee payer.');
  }
  const memo = commitment ? precommitMemo(plan, expectedHash) : memoFor(plan, expectedHash, planned.index);
  const expected = settlementTransaction(wallet, planned.transfers, memo, plan.token);
  expected.recentBlockhash = blockhash;
  expected.feePayer = wallet;
  if (!transaction.serializeMessage().equals(expected.serializeMessage())) {
    throw new Error('Transaction instructions or accounts differ from the reviewed payouts and receipt memo.');
  }
  const checkpoint: Checkpoint = { cluster: 'devnet', blockhash, planHash: expectedHash, batchIndex: planned.index, lastValidBlockHeight: batch.lastValidBlockHeight };
  if (values.checkpoint) {
    const trusted = JSON.parse(readFileSync(values.checkpoint, 'utf8').replace(/^\uFEFF/, ''));
    if (!Object.entries(checkpoint).every(([field, value]) => trusted[field] === value)) {
      throw new Error('Transaction does not match the independently prepared Devnet checkpoint.');
    }
  } else {
    const connection = new Connection(values.rpc!, 'confirmed');
    await assertDevnet(connection);
    const [valid, height] = await Promise.all([connection.isBlockhashValid(blockhash), connection.getBlockHeight()]);
    if (!valid.value || height > batch.lastValidBlockHeight) {
      if (!await archivedDevnetBlockhash(connection, blockhash, batch.blockhashSlot)) {
        throw new Error('Blockhash is neither currently valid nor proven by the finalized Devnet history for this draft. Use a trusted prior checkpoint or an archival Devnet RPC.');
      }
      process.stderr.write('Expired Devnet draft recognized. Return this original signature so the rail can check its final status before preparing another batch.\n');
    }
  }
  if (checkpointOut) return writeJson(checkpoint, checkpointOut);

  const signer = loadKeypair(values.keypair!);
  if (!wallet.equals(signer.publicKey)) throw new Error('The supplied keypair does not match the organizer wallet.');
  transaction.sign(signer);
  writeJson({ batchIndex: planned.index, signedTransaction: transaction.serialize().toString('base64') }, values.out);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Unable to sign the settlement batch.');
  process.exitCode = 1;
});
