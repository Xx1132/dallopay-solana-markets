/**
 * Configuration. Two modes:
 *   SOLANA_MODE=simulated (default)  an in-memory ledger; nothing touches a network.
 *   SOLANA_MODE=devnet               real Solana devnet reads and settlement transactions.
 * Mainnet is refused at startup: there is no setting that turns it on.
 */

import { createHash } from 'node:crypto';
import { Keypair, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { parseAmount } from './amount.js';
import { MAX_FEE_BPS } from './payout.js';
import type { SolanaMode, TokenInfo } from './types.js';

/** Circle's USDC on Solana devnet (6 decimals). */
export const DEVNET_USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

export interface AppConfig {
  mode: SolanaMode;
  cluster: 'devnet' | 'simulated';
  rpcUrl: string;
  port: number;
  host: string;
  token: TokenInfo;
  poolWallet: string;
  /** Devnet only: the market organizer's pool key, used to sign settlement batches. Never logged or returned. */
  poolSigner: Keypair | null;
  feeWallet: string;
  feeBps: number;
  operatorToken: string | null;
  dataDir: string | null;
  quoteTtlSeconds: number;
  minBetBaseUnits: bigint;
  maxBetBaseUnits: bigint;
  batchSize: number;
  label: string;
}

export class ConfigError extends Error {}

export function isWallet(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  try {
    return PublicKey.isOnCurve(new PublicKey(value).toBytes()) && new PublicKey(value).toBase58() === value;
  } catch {
    return false;
  }
}

/** Accepts base58 of a 64-byte secret key or 32-byte seed, or a solana-keygen JSON array. */
export function keypairFromSecret(raw: string): Keypair {
  const text = raw.trim();
  let bytes: Uint8Array;
  if (text.startsWith('[')) bytes = Uint8Array.from(JSON.parse(text) as number[]);
  else bytes = bs58.decode(text);
  if (bytes.length === 64) return Keypair.fromSecretKey(bytes);
  if (bytes.length === 32) return Keypair.fromSeed(bytes);
  throw new ConfigError('A secret key must be 64 bytes (or a 32-byte seed).');
}

/** Fixed, public keys for the simulated ledger. They hold nothing anywhere. */
export function simulatedKey(name: string): Keypair {
  return Keypair.fromSeed(createHash('sha256').update(`dallopay-solana-markets:simulated:${name}`).digest());
}

function int(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new ConfigError(`${name} must be an integer from ${min} to ${max}.`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const mode = (env.SOLANA_MODE || 'simulated').toLowerCase();
  if (mode !== 'simulated' && mode !== 'devnet') throw new ConfigError(`SOLANA_MODE must be "simulated" or "devnet", got "${mode}".`);

  const rpcUrl = env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
  if (/mainnet/i.test(rpcUrl) || /mainnet/i.test(env.SOLANA_CLUSTER ?? '')) {
    throw new ConfigError('Mainnet is not supported. This rail runs on Solana devnet or in simulation only.');
  }

  const decimals = int(env, 'TOKEN_DECIMALS', 6, 0, 9);
  const token: TokenInfo = { mint: env.TOKEN_MINT || DEVNET_USDC_MINT, symbol: env.TOKEN_SYMBOL || 'USDC', decimals };
  if (!isWallet(token.mint) && !looksLikeMint(token.mint)) throw new ConfigError('TOKEN_MINT is not a valid address.');

  let poolSigner: Keypair | null = null;
  let poolWallet: string;
  let feeWallet: string;
  if (mode === 'devnet') {
    if (!env.POOL_SECRET_KEY) throw new ConfigError('Devnet mode needs POOL_SECRET_KEY (the market organizer\'s devnet test key).');
    poolSigner = keypairFromSecret(env.POOL_SECRET_KEY);
    poolWallet = poolSigner.publicKey.toBase58();
    if (env.POOL_WALLET && env.POOL_WALLET !== poolWallet) throw new ConfigError('POOL_WALLET does not match POOL_SECRET_KEY.');
    feeWallet = env.FEE_WALLET || poolWallet;
    if ((env.OPERATOR_TOKEN ?? '').length < 24) throw new ConfigError('Devnet mode needs OPERATOR_TOKEN of at least 24 characters.');
  } else {
    poolWallet = env.POOL_WALLET || simulatedKey('pool').publicKey.toBase58();
    feeWallet = env.FEE_WALLET || simulatedKey('fee').publicKey.toBase58();
  }
  if (!isWallet(poolWallet)) throw new ConfigError('POOL_WALLET is not a valid wallet address.');
  if (!isWallet(feeWallet)) throw new ConfigError('FEE_WALLET is not a valid wallet address.');

  const minBet = parseAmount(env.MIN_BET || '0.01', decimals);
  const maxBet = parseAmount(env.MAX_BET || '100', decimals);
  if (minBet <= 0n || maxBet < minBet) throw new ConfigError('MIN_BET must be positive and not above MAX_BET.');

  const operatorToken = env.OPERATOR_TOKEN ? env.OPERATOR_TOKEN : null;

  return {
    mode,
    cluster: mode === 'devnet' ? 'devnet' : 'simulated',
    rpcUrl,
    port: int(env, 'PORT', 3000, 0, 65535),
    host: env.HOST || '127.0.0.1',
    token,
    poolWallet,
    poolSigner,
    feeWallet,
    feeBps: int(env, 'FEE_BPS', 200, 0, MAX_FEE_BPS),
    operatorToken,
    // The simulated ledger lives in memory, so its markets do too unless DATA_DIR is set.
    dataDir: env.DATA_DIR === '' ? null : env.DATA_DIR || (mode === 'devnet' ? 'data' : null),
    quoteTtlSeconds: int(env, 'QUOTE_TTL_SECONDS', 900, 15, 86_400),
    minBetBaseUnits: minBet,
    maxBetBaseUnits: maxBet,
    batchSize: int(env, 'SETTLE_BATCH_SIZE', 5, 1, 8),
    label: env.LABEL || 'DalloPay Markets',
  };
}

/** Mint addresses are not necessarily on the ed25519 curve; accept any 32-byte base58 key. */
function looksLikeMint(value: string): boolean {
  try {
    return new PublicKey(value).toBase58() === value;
  } catch {
    return false;
  }
}
