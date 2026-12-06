/**
 * Prepare Solana devnet test wallets for one end-to-end run. Devnet test funds only.
 *
 *   npm run devnet:fund               # keys, SOL airdrop, USDC distribution
 *   npm run devnet:fund -- --test-mint  # use a fresh 6-decimal test SPL token instead of Circle devnet USDC
 *
 * 1. Creates the missing devnet test keys in .env: POOL (market organizer's pool),
 *    FEE (rail fee wallet), FUNDER, and three bettors ALICE, BOB, CAROL; plus
 *    OPERATOR_TOKEN and SOLANA_MODE=devnet. Prints public addresses only.
 * 2. Requests devnet SOL for FUNDER with the RPC `requestAirdrop` method (what
 *    `solana airdrop` calls). api.devnet.solana.com has closed that method
 *    (HTTP 410), so it goes to AIRDROP_RPC_URL, by default Alchemy's public
 *    devnet endpoint. FUNDER then forwards a little SOL for fees.
 * 3. Distributes USDC from FUNDER to the bettors. FUNDER's USDC comes from
 *    Circle's faucet (https://faucet.circle.com, Solana Devnet) or, with
 *    --test-mint, from a test token minted here.
 * 4. Creates the pool's token account so bettors can pay into it.
 * Writes docs/devnet-funding.json with every signature.
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMint,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from '@solana/spl-token';
import { DEVNET_USDC_MINT } from '../src/config.js';
import { ensureKey, ensureToken, explorer, loadEnv, refuseMainnet, remember, sleep, solBalance, tokenBalance } from './lib.js';

const DECIMALS = 6;
const U = 10n ** BigInt(DECIMALS);
const TARGETS: Record<string, bigint> = { ALICE: 2_500_000n, BOB: 2_000_000n, CAROL: 1_500_000n };

loadEnv();
const testMint = process.argv.includes('--test-mint');
const rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const airdropUrl = process.env.AIRDROP_RPC_URL || 'https://solana-devnet.g.alchemy.com/v2/demo';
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

// --- SOL ---------------------------------------------------------------------
const funder = keys.FUNDER;
if ((await solBalance(connection, funder.publicKey)) < 0.3) {
  console.log(`\nRequesting 1 devnet SOL for FUNDER via requestAirdrop at ${new URL(airdropUrl).host} …`);
  let signature: string | null = null;
  let last = '';
  // Public faucets rate-limit bursts (HTTP 429 with an empty body); back off and retry for a few minutes.
  for (const wait of [0, 15, 30, 60, 90, 120]) {
    if (wait) {
      console.log(`  faucet answered ${last}; retrying in ${wait}s`);
      await sleep(wait * 1000);
    }
    const res = await fetch(airdropUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [funder.publicKey.toBase58(), LAMPORTS_PER_SOL] }),
    });
    const text = await res.text();
    const body = (text ? JSON.parse(text) : {}) as { result?: string; error?: { message: string } };
    if (body.result) {
      signature = body.result;
      break;
    }
    last = body.error?.message ?? `HTTP ${res.status}`;
  }
  if (!signature) throw new Error(`Airdrop refused (${last}). Fund ${funder.publicKey.toBase58()} at https://faucet.solana.com and run again.`);
  for (let i = 0; i < 30 && (await solBalance(connection, funder.publicKey)) < 0.3; i++) await sleep(2000);
  step('requestAirdrop 1 SOL -> FUNDER', signature);
}

const solTargets: [string, number][] = [['POOL', 0.1], ['ALICE', 0.02], ['BOB', 0.02], ['CAROL', 0.02]];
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
  const funderAccount = await getOrCreateAssociatedTokenAccount(connection, funder, mint, funder.publicKey);
  const sig = await mintTo(connection, funder, mint, funderAccount.address, funder, 20n * U);
  step(`created test mint ${mintAddress} and minted 20 tUSDC to FUNDER`, sig);
}
const mint = new PublicKey(mintAddress);
record.wallets.token_mint = mintAddress;

const missing: [string, bigint][] = [];
for (const [role, want] of Object.entries(TARGETS)) {
  const have = await tokenBalance(connection, mint, keys[role].publicKey);
  if (have < want) missing.push([role, want - have]);
}
const total = missing.reduce((s, [, n]) => s + n, 0n);
const funderHas = await tokenBalance(connection, mint, funder.publicKey);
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
mkdirSync('docs', { recursive: true });
writeFileSync('docs/devnet-funding.json', JSON.stringify({ ...record, generatedAt: new Date().toISOString() }, null, 2) + '\n');
console.log('\nWrote docs/devnet-funding.json. Next: npm run devnet:cycle');
