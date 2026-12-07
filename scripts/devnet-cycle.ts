import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Connection, PublicKey, Transaction } from '@solana/web3.js';
import { getMint } from '@solana/spl-token';
import { assertDevnet } from '../src/chain.js';
import { DEVNET_USDC_MINT, keypairFromSecret, loadConfig } from '../src/config.js';
import { payTransferRequest } from '../src/devnet.js';
import { createRuntime } from '../src/server.js';
import { RailError } from '../src/service.js';
import { explorer, loadEnv, sleep } from './lib.js';
import { recheck, waitForFinality, type Evidence } from './devnet-verify.js';

loadEnv();
const rpc = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const connection = new Connection(rpc, 'confirmed');
await assertDevnet(connection);
const proofDir = process.env.DEVNET_PROOF_DIR || 'run-evidence';
const output = join(proofDir, 'devnet-receipt.json');
if (existsSync(output)) {
  const existing = JSON.parse(readFileSync(output, 'utf8'));
  if (existing.status === 'verified') {
    const result = await recheck(connection, existing);
    console.log(`Existing finalized receipt ${result.receiptId} verified: ${result.recomputedHash}`);
    process.exit(0);
  }
}
function wallet(role: string) {
  const secret = process.env[`${role}_SECRET_KEY`];
  if (!secret) throw new Error(`Missing devnet ${role} wallet. Run npm run devnet:fund first.`);
  return keypairFromSecret(secret);
}
const organizer = wallet('POOL');
// Keep wallet secrets on the wallet side of this local integration harness.
const railEnv = { ...process.env };
for (const key of Object.keys(railEnv)) if (key.endsWith('_SECRET_KEY')) delete railEnv[key];
const config = loadConfig({ ...railEnv, SIGNER_MODE: 'external', SOLANA_MODE: 'devnet', POOL_WALLET: organizer.publicKey.toBase58(),
  DATA_DIR: process.env.DATA_DIR || 'data' });
if (config.poolSigner !== null) throw new Error('The rail must run without a pool signing key.');
const mint = await getMint(connection, new PublicKey(config.token.mint), 'confirmed');
if (mint.decimals !== 6 || config.token.decimals !== 6) throw new Error('The devnet sample requires a six-decimal mint.');
const { service } = createRuntime(config);
const participants = [
  { role: 'ALICE', side: 'YES', amount: '2' },
  { role: 'BOB', side: 'NO', amount: '1.5' },
  { role: 'CAROL', side: 'YES', amount: '1' },
] as const;
const checkpointPath = join(config.dataDir!, 'devnet-cycle.json');
type Attempt = { id: string; submitted: boolean; signature?: string };
type Checkpoint = { marketId: string; attempts: Record<string, Attempt> };
const atomicJSON = (path: string, value: unknown) => {
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n');
  renameSync(path + '.tmp', path);
};
const checkpoint: Checkpoint = existsSync(checkpointPath) ? JSON.parse(readFileSync(checkpointPath, 'utf8')) : {
  marketId: service.createMarket({ question: 'Will the public demo outcome resolve YES?', closesInMinutes: 5 }).id, attempts: {},
};
const save = () => atomicJSON(checkpointPath, checkpoint);
save();
const market = service.getMarket(checkpoint.marketId);
if (market.poolWallet !== config.poolWallet || market.token.mint !== config.token.mint) throw new Error('Checkpoint points to a different mint or organizer.');
for (const { role, amount, side } of participants) {
  const payer = wallet(role);
  let attempt = checkpoint.attempts[role];
  if (!attempt) {
    const bet = await service.quoteBet(market.id, { wallet: payer.publicKey.toBase58(), side, amount });
    checkpoint.attempts[role] = attempt = { id: bet.id, submitted: false };
    save();
  }
  const bet = service.getBet(market.id, attempt.id);
  if (bet.wallet !== payer.publicKey.toBase58() || bet.side !== side) throw new Error('The checkpoint and bettor wallet do not match.');
  if (bet.status === 'CONFIRMED') continue;
  if (!attempt.submitted) {
    attempt.submitted = true;
    save(); // If submission is interrupted the next run searches its reference and never pays it twice.
    attempt.signature = await payTransferRequest(connection, payer, service.payUrl(bet), 6);
    save();
  }
  for (let i = 0; ; i++) {
    const checked = await service.verifyBet(market.id, bet.id, attempt.signature ? { signature: attempt.signature } : undefined);
    if (checked.state === 'confirmed') {
      console.log(`${role} ${side} ${amount} ${config.token.symbol}: ${explorer(checked.bet.payment!.signature)}`);
      break;
    }
    if (i >= 15 || checked.state === 'expired' || (checked.state === 'rejected' && checked.code !== 'transaction_not_found')) {
      throw new Error(`Deposit for ${bet.id} was not verified: ${checked.code || checked.state}. Re-run to check this reference.`);
    }
    await sleep(2000);
  }
}
if (market.status === 'OPEN') await service.resolveMarket(market.id, { outcome: 'YES', note: 'Organizer-declared result for the Devnet test market.' });
for (let i = 0; service.getMarket(market.id).status !== 'SETTLED'; i++) {
  if (i >= 24) throw new Error('Settlement is still pending. Re-run the cycle to resume.');
  try {
    const settlement = service.getMarket(market.id).settlement;
    const batch = settlement?.precommit?.status === 'AWAITING_SIGNATURE' ? settlement.precommit :
      settlement?.batches.find(b => b.status === 'AWAITING_SIGNATURE');
    if (batch?.wire) {
      const tx = Transaction.from(Buffer.from(batch.wire, 'base64'));
      tx.partialSign(organizer);
      await service.settleMarket(market.id, { batchIndex: batch.index, signedTransaction: tx.serialize().toString('base64') });
    } else {
      await service.settleMarket(market.id);
    }
  } catch (error) {
    if (!(error instanceof RailError && error.status === 202)) throw error;
    await sleep(2000);
  }
}
const record = service.getMarket(market.id).settlement!;
const receipt = service.receiptDocument(record.receiptId);
const evidence: Evidence = {
  schema: 'dallopay.devnet-evidence/v1', status: 'verified', network: 'solana-devnet', commitment: 'finalized',
  note: 'Devnet test funds only. The integration harness emulated a wallet client with disposable test keys. The rail used its external-signature interface and received no organizer key.',
  asset: config.token.mint === DEVNET_USDC_MINT ? 'Circle devnet USDC' : 'Custom SPL test token (not Circle USDC)',
  verifiedAt: new Date().toISOString(), receipt,
  deposits: service.betsFor(market.id).map(b => ({ betId: b.id, reference: b.reference, signature: b.payment!.signature, explorer: explorer(b.payment!.signature) })),
  settlementTransactions: receipt.batches.map(b => ({ signature: b.signature!, explorer: explorer(b.signature!) })),
};
const verification = await waitForFinality(connection, evidence);
evidence.verifiedAt = verification.checkedAt;
mkdirSync(proofDir, { recursive: true });
atomicJSON(output, evidence);
console.log(`Finalized ${record.receiptId}, SHA-256 ${verification.recomputedHash}`);
for (const t of evidence.settlementTransactions) console.log(t.explorer);
