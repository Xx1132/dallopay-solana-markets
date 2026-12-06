/** Shared helpers for the devnet scripts. Keys live only in .env (git-ignored); nothing here prints a secret. */

import { appendFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import { getAccount, getAssociatedTokenAddressSync } from '@solana/spl-token';
import bs58 from 'bs58';
import { keypairFromSecret } from '../src/config.js';

export const ENV_FILE = process.env.RAIL_ENV_FILE || '.env';

export function loadEnv(): void {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}

export function remember(name: string, value: string): void {
  appendFileSync(ENV_FILE, `\n${name}=${value}`);
  process.env[name] = value;
}

/** Return the key stored under `name`, creating and saving one if missing. */
export function ensureKey(name: string): Keypair {
  const existing = process.env[name];
  if (existing) return keypairFromSecret(existing);
  const key = Keypair.generate();
  remember(name, bs58.encode(key.secretKey));
  return key;
}

export function ensureToken(name: string): void {
  if ((process.env[name] ?? '').length < 24) remember(name, randomBytes(24).toString('hex'));
}

export function refuseMainnet(url: string): void {
  if (/mainnet/i.test(url)) throw new Error('Mainnet RPC refused: these scripts run on Solana devnet only.');
}

export async function solBalance(connection: Connection, owner: PublicKey): Promise<number> {
  return (await connection.getBalance(owner, 'confirmed')) / LAMPORTS_PER_SOL;
}

export async function tokenBalance(connection: Connection, mint: PublicKey, owner: PublicKey): Promise<bigint> {
  try {
    return (await getAccount(connection, getAssociatedTokenAddressSync(mint, owner), 'confirmed')).amount;
  } catch {
    return 0n;
  }
}

export const explorer = (signature: string) => `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
export const explorerAccount = (address: string) => `https://explorer.solana.com/address/${address}?cluster=devnet`;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
