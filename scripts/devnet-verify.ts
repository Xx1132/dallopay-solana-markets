import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Connection } from '@solana/web3.js';
import { assertDevnet, RpcReader } from '../src/chain.js';
import type { MarketService } from '../src/service.js';
import { memoFor, receiptInputSchema, verifyReceipt } from '../src/receipt.js';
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
  if (evidence.schema !== 'dallopay.devnet-evidence/v1' || evidence.status !== 'verified' ||
      evidence.network !== 'solana-devnet' || evidence.commitment !== 'finalized' || !receipt ||
      receipt.status !== 'SETTLED' || !receiptInputSchema.safeParse(receipt).success ||
      receipt.plan.cluster !== 'devnet' || receipt.receiptId !== receipt.plan.receiptId) {
    throw new Error('Expected a completed settlement and its finalized Devnet evidence.');
  }
  const signatures = [...receipt.plan.bets.map(b => b.signature), ...receipt.batches.map(b => b.signature)];
  if (receipt.precommit) signatures.push(receipt.precommit.signature);
  if (signatures.includes(null) || new Set(signatures).size !== signatures.length) throw new Error('Missing or repeated signatures.');
  const finalizedSlots = new Map<string, number>();
  // Solana accepts up to 256 signatures per status request.
  for (let i = 0; i < signatures.length; i += 256) {
    const chunk = signatures.slice(i, i + 256) as string[];
    const { value } = await connection.getSignatureStatuses(chunk, { searchTransactionHistory: true });
    if (value.length !== chunk.length) throw new Error('Incomplete signature-status response.');
    for (const [j, status] of value.entries()) {
      if (!status || status.err || status.confirmationStatus !== 'finalized') throw new Error('Waiting for finalized transactions.');
      finalizedSlots.set(chunk[j], status.slot);
    }
  }
  const reader = new RpcReader(connection.rpcEndpoint, fetch, 'finalized');
  const settlement = await verifyReceipt(receipt, reader);
  if (!settlement.verified) throw new Error('The on-chain settlement transfers or memo failed verification.');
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
    if (verdict.payment.memo !== `DPSR bet ${bet.betId}`) throw new Error(`Deposit ${bet.betId} has the wrong Memo.`);
  }
  for (const b of receipt.batches) {
    if (!b.signature || b.slot !== finalizedSlots.get(b.signature) || b.memo !== memoFor(receipt.plan, receipt.hash, b.index)) {
      throw new Error('Payout slot or recorded memo does not match the batch.');
    }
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
  const document = JSON.parse(readFileSync(process.argv[2] || 'docs/devnet-receipt.json', 'utf8'));
  const connection = new Connection(process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com', 'finalized');
  if (document.schema === 'dallopay.devnet-evidence/v1') {
    const evidence = document as Evidence;
    const verification = await recheck(connection, evidence);
    console.log(JSON.stringify({ ...verification, deposits: evidence.deposits.map(p => p.explorer),
      settlements: evidence.settlementTransactions.map(t => t.explorer) }, null, 2));
  } else {
    const receipt = receiptInputSchema.parse(document);
    if (receipt.plan.cluster !== 'devnet') throw new Error('This CLI audits finalized Devnet receipts.');
    const reader = new RpcReader(connection.rpcEndpoint, fetch, 'finalized');
    const verification = await verifyReceipt(receipt, reader);
    console.log(JSON.stringify(verification, null, 2));
    if (!verification.verified) process.exitCode = 1;
  }
}
