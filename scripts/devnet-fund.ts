/**
 * Prepare Solana devnet test wallets for one end-to-end run. Devnet test funds only.
 *
 *   npm run devnet:fund               # keys, SOL airdrop, USDC distribution
 *   npm run devnet:fund -- --test-mint  # use a fresh 6-decimal test SPL token instead of Circle devnet USDC
 *
 * 1. Creates the missing devnet test keys in .env: POOL (market organizer's pool),
 *    FEE (rail fee wallet), FUNDER, and three bettors ALICE, BOB, CAROL; plus
 *    OPERATOR_TOKEN and SOLANA_MODE=devnet. Prints public addresses only.
 * 2. Requests test SOL using the RPC requestAirdrop method. If unavailable,
 *    waits for the same public funder address to receive a faucet transfer.
 * 3. Distributes USDC from FUNDER to the bettors. FUNDER's USDC comes from
 *    Circle's faucet (https://faucet.circle.com, Solana Devnet) or, with
 *    --test-mint, from a test token minted here.
 * 4. Creates the pool's token account so bettors can pay into it.
 * Writes the public funding record to the run's evidence directory.
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMint,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  getMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from '@solana/spl-token';
import { DEVNET_USDC_MINT } from '../src/config.js';
import { assertDevnet } from '../src/chain.js';
import { ensureKey, ensureToken, explorer, loadEnv, refuseMainnet, remember, sleep, solBalance, tokenBalance } from './lib.js';

const DECIMALS = 6;
const TARGETS: Record<string, bigint> = { ALICE: 2_500_000n, BOB: 2_000_000n, CAROL: 1_500_000n };

loadEnv();
const testMint = process.argv.includes('--test-mint');
const rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const airdropUrl = process.env.AIRDROP_RPC_URL || rpcUrl;
refuseMainnet(rpcUrl);
refuseMainnet(airdropUrl);
const connection = new Connection(rpcUrl, 'confirmed');
const record: { network: string; note: string; steps: { what: string; signature: string; explorer: string }[]; wallets: Record<string, string> } = {
  network: 'solana-devnet',
  note: 'Devnet test funds only. Not mainnet funds.',
  steps: [],
  wallets: {},
};
const step = (what: string, signature: string) => {
  record.steps.push({ what, signature, explorer: explorer(signature) });
  console.log(`  ✓ ${what}\n    ${explorer(signature)}`);
};

if (!process.env.SOLANA_MODE) remember('SOLANA_MODE', 'devnet');
const keys: Record<string, Keypair> = {};
for (const role of ['POOL', 'FEE', 'FUNDER', 'ALICE', 'BOB', 'CAROL']) keys[role] = ensureKey(`${role}_SECRET_KEY`);
if (!process.env.FEE_WALLET) remember('FEE_WALLET', keys.FEE.publicKey.toBase58());
ensureToken('OPERATOR_TOKEN');
for (const [role, key] of Object.entries(keys)) record.wallets[role.toLowerCase()] = key.publicKey.toBase58();
console.log('\nDevnet test wallets (public keys):');
for (const [role, address] of Object.entries(record.wallets)) console.log(`  ${role.padEnd(7)} ${address}`);
if (process.argv.includes('--wallets-only')) {
  if (process.env.PUBLIC_FUNDER_FILE) writeFileSync(process.env.PUBLIC_FUNDER_FILE, record.wallets.funder + '\n');
  process.exit(0);
}

// Verify the actual ledger even if a custom RPC URL has an ambiguous hostname.
await assertDevnet(connection);

// --- SOL ---------------------------------------------------------------------
const funder = keys.FUNDER;
const fundingThreshold = 0.09;
if ((await solBalance(connection, funder.publicKey)) < fundingThreshold) {
  console.log(`\nRequesting 1 devnet SOL for FUNDER via requestAirdrop at ${new URL(airdropUrl).host} …`);
  const airdrop = new Connection(airdropUrl, { commitment: 'confirmed', disableRetryOnRateLimit: true });
  let signature: string | undefined;
  try {
    await assertDevnet(airdrop);
    signature = await airdrop.requestAirdrop(funder.publicKey, LAMPORTS_PER_SOL);
  } catch {
    console.log('The RPC airdrop was unavailable. Waiting for a devnet faucet deposit.');
  }
  const waitSeconds = Number(process.env.FAUCET_WAIT_SECONDS || 90);
  if (!Number.isSafeInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > 1500) throw new Error('Invalid FAUCET_WAIT_SECONDS.');
  console.log(`Devnet public funding address: ${funder.publicKey.toBase58()} (needs at least ${fundingThreshold} test SOL)`);
  const deadline = Date.now() + waitSeconds * 1000;
  while ((await solBalance(connection, funder.publicKey)) < fundingThreshold) {
    if (Date.now() >= deadline) throw new Error(`Faucet funding timed out for ${funder.publicKey.toBase58()}.`);
    await sleep(4000);
  }
  if (signature) step('requestAirdrop 1 test SOL to FUNDER', signature);
}

const solTargets: [string, number][] = [['POOL', 0.025], ['ALICE', 0.005], ['BOB', 0.005], ['CAROL', 0.005]];
const solTx = new Transaction();
for (const [role, want] of solTargets) {
  const have = await solBalance(connection, keys[role].publicKey);
  if (have < want / 2) solTx.add(SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: keys[role].publicKey, lamports: Math.round(want * LAMPORTS_PER_SOL) }));
}
if (solTx.instructions.length) step('FUNDER -> pool and bettors: SOL for transaction fees', await sendAndConfirmTransaction(connection, solTx, [funder]));

// --- token -------------------------------------------------------------------
let mintAddress = process.env.TOKEN_MINT || (testMint ? '' : DEVNET_USDC_MINT);
if (!mintAddress) {
  const mint = await createMint(connection, funder, funder.publicKey, null, DECIMALS);
  mintAddress = mint.toBase58();
  remember('TOKEN_MINT', mintAddress);
  remember('TOKEN_SYMBOL', 'tUSDC');
}
const mint = new PublicKey(mintAddress);
record.wallets.token_mint = mintAddress;
const mintInfo = await getMint(connection, mint, 'confirmed');
if (mintInfo.decimals !== DECIMALS) throw new Error('The funding script requires a six-decimal SPL token.');

const missing: [string, bigint][] = [];
for (const [role, want] of Object.entries(TARGETS)) {
  const have = await tokenBalance(connection, mint, keys[role].publicKey);
  if (have < want) missing.push([role, want - have]);
}
const total = missing.reduce((s, [, n]) => s + n, 0n);
let funderHas = await tokenBalance(connection, mint, funder.publicKey);
if (funderHas < total && testMint && mintAddress !== DEVNET_USDC_MINT && mintInfo.mintAuthority?.equals(funder.publicKey)) {
  const account = await getOrCreateAssociatedTokenAccount(connection, funder, mint, funder.publicKey);
  const signature = await mintTo(connection, funder, mint, account.address, funder, total - funderHas);
  step(`Minted ${total - funderHas} base units of the custom SPL test token to FUNDER`, signature);
  funderHas = await tokenBalance(connection, mint, funder.publicKey);
}
console.log(`\nFUNDER holds ${Number(funderHas) / 1e6} of mint ${mintAddress}; bettors need ${Number(total) / 1e6} more.`);
if (funderHas < total) {
  console.log(`\nNext: request devnet USDC for FUNDER ${funder.publicKey.toBase58()}\n  at https://faucet.circle.com (network: Solana Devnet), then run this script again.\n  Or run with --test-mint to use a test SPL token instead.`);
  process.exit(2);
}

const tokenTx = new Transaction();
const funderAta = getAssociatedTokenAddressSync(mint, funder.publicKey);
for (const [role, amount] of missing) {
  const owner = keys[role].publicKey;
  const ata = getAssociatedTokenAddressSync(mint, owner);
  tokenTx.add(createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, ata, owner, mint));
  tokenTx.add(createTransferCheckedInstruction(funderAta, mint, ata, funder.publicKey, amount, DECIMALS));
}
const poolAta = getAssociatedTokenAddressSync(mint, keys.POOL.publicKey);
tokenTx.add(createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, poolAta, keys.POOL.publicKey, mint));
step(`FUNDER -> bettors: ${missing.map(([r, n]) => `${r} ${Number(n) / 1e6}`).join(', ') || 'none needed'}; pool token account created`, await sendAndConfirmTransaction(connection, tokenTx, [funder]));

console.log('\nBalances now:');
for (const role of ['POOL', 'ALICE', 'BOB', 'CAROL', 'FUNDER']) {
  console.log(`  ${role.padEnd(7)} ${(await solBalance(connection, keys[role].publicKey)).toFixed(4)} SOL · ${Number(await tokenBalance(connection, mint, keys[role].publicKey)) / 1e6} token`);
}
const proofDir = process.env.DEVNET_PROOF_DIR || 'run-evidence';
mkdirSync(proofDir, { recursive: true });
writeFileSync(join(proofDir, 'devnet-funding.json'), JSON.stringify({ ...record, generatedAt: new Date().toISOString() }, null, 2) + '\n');
console.log('\nFunding complete. Next: npm run devnet:cycle');
