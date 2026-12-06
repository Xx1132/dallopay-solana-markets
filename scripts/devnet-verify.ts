import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Connection } from '@solana/web3.js';
import { assertDevnet, RpcReader } from '../src/chain.js';
import type { MarketService } from '../src/service.js';
import { verifyReceipt } from '../src/receipt.js';
import { analyzeBetTransaction } from '../src/verify.js';
import { explorer, loadEnv, sleep } from './lib.js';

export type PublicReceipt = ReturnType<MarketService['receiptDocument']>;
export interface Evidence {
  schema: 'dallopay.devnet-evidence/v1';
  status: 'verified';
  network: 'solana-devnet';
  asset: string;
  note: string;
  commitment: 'finalized';
  verifiedAt: string;
  receipt: PublicReceipt;
  deposits: { betId: string; reference: string; signature: string; explorer: string }[];
  settlementTransactions: { signature: string; explorer: string }[];
}

/** A fresh, read-only RPC check. No server, operator token or keypair is needed. */
export async function recheck(connection: Connection, evidence: Evidence) {
  await assertDevnet(connection);
  const receipt = evidence.receipt;
  if (evidence.status !== 'verified' || !receipt || receipt.status !== 'SETTLED' ||
      receipt.plan.cluster !== 'devnet' || receipt.plan.bets.length !== 3 || receipt.plan.payouts.length !== 2) {
    throw new Error('Expected a completed devnet cycle with three funded bets and two winners.');
  }
  const signatures = [...receipt.plan.bets.map(b => b.signature), ...receipt.batches.map(b => b.signature)];
  if (signatures.includes(null) || new Set(signatures).size !== signatures.length) throw new Error('Missing or repeated signatures.');
  const reader = new RpcReader(connection.rpcEndpoint);
  const settlement = await verifyReceipt(receipt, reader);
  if (!settlement.verified) throw new Error('The on-chain settlement transfers or memo failed verification.');
  const statuses = await connection.getSignatureStatuses(signatures as string[], { searchTransactionHistory: true });
  if (statuses.value.some(s => !s || s.err || s.confirmationStatus !== 'finalized')) throw new Error('Waiting for finalized transactions.');
  if (evidence.deposits.length !== receipt.plan.bets.length || evidence.settlementTransactions.length !== receipt.batches.length) {
    throw new Error('The transaction index does not match the receipt.');
  }
  for (const bet of receipt.plan.bets) {
    const proof = evidence.deposits.find(d => d.betId === bet.betId);
    if (!proof || proof.signature !== bet.signature || proof.explorer !== explorer(bet.signature)) throw new Error('Deposit index mismatch.');
    const tx = await reader.getParsedTransaction(proof.signature);
    if (!tx || tx.transaction.signatures[0] !== proof.signature) throw new Error('Missing deposit transaction.');
    const verdict = analyzeBetTransaction({ wallet: bet.wallet, reference: proof.reference, mint: receipt.plan.token.mint,
      amountBaseUnits: bet.amount, poolWallet: receipt.plan.poolWallet }, tx, bet.signature);
    if (!verdict.ok) throw new Error(`Deposit ${bet.betId}: ${verdict.code}`);
  }
  for (const b of receipt.batches) {
    if (!b.signature || !evidence.settlementTransactions.some(t => t.signature === b.signature && t.explorer === explorer(b.signature!))) {
      throw new Error('Settlement transaction index mismatch.');
    }
  }
  return settlement;
}

export async function waitForFinality(connection: Connection, evidence: Evidence) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await recheck(connection, evidence);
    } catch (error) {
      if (attempt >= 30 || !(error instanceof Error) || error.message !== 'Waiting for finalized transactions.') throw error;
      await sleep(2000);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnv();
  const evidence = JSON.parse(readFileSync(process.argv[2] || 'docs/devnet-receipt.json', 'utf8')) as Evidence;
  const connection = new Connection(process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com', 'finalized');
  const verification = await recheck(connection, evidence);
  console.log(JSON.stringify({ verified: verification.verified, receiptId: verification.receiptId, hash: verification.recomputedHash,
    deposits: evidence.deposits.map(p => p.explorer), settlements: evidence.settlementTransactions.map(t => t.explorer) }, null, 2));
}
