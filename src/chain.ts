/**
 * The chain port. The service reads transactions and sends settlement batches
 * only through these two interfaces, so the same code runs against Solana
 * devnet (src/devnet.ts) and the in-memory ledger (src/simulated.ts).
 *
 * Transactions are read in the RPC's `jsonParsed` shape. The simulated ledger
 * produces the same shape, so one analyzer (src/verify.ts) checks both.
 */

import type { PlannedTransfer, TokenInfo } from './types.js';

export interface SignatureInfo {
  signature: string;
  slot: number | null;
  blockTime: number | null;
  err: unknown;
}

export interface ParsedInstruction {
  programId?: string;
  program?: string;
  parsed?: unknown;
  accounts?: string[];
}

export interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount?: { amount: string; decimals: number };
}

export interface ParsedTransaction {
  slot: number;
  blockTime: number | null;
  meta: {
    err: unknown;
    innerInstructions?: { index: number; instructions: ParsedInstruction[] }[];
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
    loadedAddresses?: { writable?: string[]; readonly?: string[] };
  } | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: { pubkey: string; signer?: boolean; writable?: boolean }[];
      instructions: ParsedInstruction[];
    };
  };
}

export interface ChainReader {
  getSignaturesForAddress(address: string, limit?: number): Promise<SignatureInfo[]>;
  getParsedTransaction(signature: string): Promise<ParsedTransaction | null>;
}

export interface BuiltBatch {
  signature: string;
  /** Signed transaction bytes, base64. */
  wire: string;
  lastValidBlockHeight: number;
}

export type BatchState = 'confirmed' | 'failed' | 'pending' | 'expired';

export interface SettlementSender {
  /** Sign a batch of transfers from the pool plus the receipt memo. Does not send. */
  build(transfers: PlannedTransfer[], memo: string, token: TokenInfo): Promise<BuiltBatch>;
  /** Submit signed bytes. Sending the same bytes twice cannot pay twice: the signature is the same. */
  send(wire: string): Promise<void>;
  status(signature: string, lastValidBlockHeight: number): Promise<BatchState>;
}

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const MEMO_V1_PROGRAM = 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo';

export function explorerTx(signature: string, cluster: string): string | null {
  return cluster === 'devnet' ? `https://explorer.solana.com/tx/${signature}?cluster=devnet` : null;
}

export function explorerAddress(address: string, cluster: string): string | null {
  return cluster === 'devnet' ? `https://explorer.solana.com/address/${address}?cluster=devnet` : null;
}

/** JSON-RPC reader used in devnet mode and by the standalone receipt verifier. */
export class RpcReader implements ChainReader {
  constructor(private readonly url: string, private readonly fetchImpl: typeof fetch = fetch) {}

  async call<T>(method: string, params: unknown[]): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 429 || res.status >= 500) throw new Error(`RPC HTTP ${res.status}`);
        const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
        if (body.error) throw new Error(`${method}: ${body.error.message}`);
        return body.result as T;
      } catch (error) {
        lastError = error;
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1) ** 2));
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async getSignaturesForAddress(address: string, limit = 50): Promise<SignatureInfo[]> {
    const rows = await this.call<SignatureInfo[]>('getSignaturesForAddress', [address, { limit, commitment: 'confirmed' }]);
    return rows.map((r) => ({ signature: r.signature, slot: r.slot ?? null, blockTime: r.blockTime ?? null, err: r.err ?? null }));
  }

  async getParsedTransaction(signature: string): Promise<ParsedTransaction | null> {
    return this.call<ParsedTransaction | null>('getTransaction', [
      signature,
      { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 },
    ]);
  }
}
