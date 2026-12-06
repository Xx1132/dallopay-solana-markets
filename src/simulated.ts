/**
 * SIMULATED mode: an in-memory ledger that records transactions in the same
 * jsonParsed shape the Solana RPC returns, so the real analyzers check them.
 * Nothing here touches a network or holds value.
 */

import { randomBytes } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import bs58 from 'bs58';
import {
  MEMO_PROGRAM,
  TOKEN_PROGRAM,
  type BatchState,
  type BuiltBatch,
  type ChainReader,
  type ParsedInstruction,
  type ParsedTransaction,
  type SettlementSender,
  type SignatureInfo,
  type TokenBalance,
} from './chain.js';
import type { PlannedTransfer, TokenInfo } from './types.js';

export interface SimTransfer {
  from: string;
  to: string;
  mint: string;
  decimals: number;
  amount: bigint;
}

export function ata(mint: string, owner: string): string {
  return getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true).toBase58();
}

export class SimulatedLedger implements ChainReader, SettlementSender {
  readonly transactions = new Map<string, ParsedTransaction>();
  private readonly byAddress = new Map<string, string[]>();
  private slot = 300_000_000;
  blockHeight = 280_000_000;
  /** Test hooks. */
  failNextSend = false;
  dropSends = false;

  constructor(private readonly now: () => Date = () => new Date()) {}

  /** Record a transaction that moves tokens, optionally carrying a reference key and a memo. */
  record(input: { feePayer: string; transfers: SimTransfer[]; references?: string[]; memo?: string; failed?: boolean; signature?: string }): string {
    const signature = input.signature ?? bs58.encode(randomBytes(64));
    const keys: { pubkey: string; signer?: boolean; writable?: boolean }[] = [];
    const indexOf = (pubkey: string, signer = false, writable = false): number => {
      const i = keys.findIndex((k) => k.pubkey === pubkey);
      if (i >= 0) return i;
      keys.push({ pubkey, signer, writable });
      return keys.length - 1;
    };
    indexOf(input.feePayer, true, true);
    const accounts = new Map<number, { mint: string; owner: string; decimals: number; outgoing: bigint; incoming: bigint }>();
    const instructions: ParsedInstruction[] = [];
    for (const t of input.transfers) {
      const source = ata(t.mint, t.from);
      const destination = ata(t.mint, t.to);
      const si = indexOf(source, false, true);
      const di = indexOf(destination, false, true);
      if (!accounts.has(si)) accounts.set(si, { mint: t.mint, owner: t.from, decimals: t.decimals, outgoing: 0n, incoming: 0n });
      if (!accounts.has(di)) accounts.set(di, { mint: t.mint, owner: t.to, decimals: t.decimals, outgoing: 0n, incoming: 0n });
      accounts.get(si)!.outgoing += t.amount;
      accounts.get(di)!.incoming += t.amount;
      indexOf(t.mint);
      instructions.push({
        programId: TOKEN_PROGRAM,
        program: 'spl-token',
        parsed: {
          type: 'transferChecked',
          info: {
            source, destination, mint: t.mint, tokenAmount: { amount: t.amount.toString(), decimals: t.decimals },
            ...(input.references?.length ? { multisigAuthority: t.from, signers: input.references } : { authority: t.from }),
          },
        },
      });
    }
    for (const reference of input.references ?? []) indexOf(reference);
    if (input.memo) instructions.push({ programId: MEMO_PROGRAM, program: 'spl-memo', parsed: input.memo });
    indexOf(TOKEN_PROGRAM);
    if (input.memo) indexOf(MEMO_PROGRAM);

    const balances = (when: 'pre' | 'post'): TokenBalance[] => [...accounts].map(([accountIndex, a]) => ({
      accountIndex, owner: a.owner, mint: a.mint,
      uiTokenAmount: { decimals: a.decimals, amount: (when === 'pre' || input.failed ? a.outgoing : a.incoming).toString() },
    }));
    this.slot += 3;
    const tx: ParsedTransaction = {
      slot: this.slot,
      blockTime: Math.floor(this.now().getTime() / 1000),
      meta: { err: input.failed ? { InstructionError: [0, 'Custom'] } : null, preTokenBalances: balances('pre'), postTokenBalances: balances('post') },
      transaction: { signatures: [signature], message: { accountKeys: keys, instructions } },
    };
    this.transactions.set(signature, tx);
    for (const key of keys) {
      const list = this.byAddress.get(key.pubkey) ?? [];
      list.unshift(signature);
      this.byAddress.set(key.pubkey, list);
    }
    return signature;
  }

  async getSignaturesForAddress(address: string, limit = 50): Promise<SignatureInfo[]> {
    return (this.byAddress.get(address) ?? []).slice(0, limit).map((signature) => {
      const tx = this.transactions.get(signature)!;
      return { signature, slot: tx.slot, blockTime: tx.blockTime, err: tx.meta?.err ?? null };
    });
  }

  async getParsedTransaction(signature: string): Promise<ParsedTransaction | null> {
    return this.transactions.get(signature) ?? null;
  }

  async build(transfers: PlannedTransfer[], memo: string, token: TokenInfo, pool?: string): Promise<BuiltBatch> {
    const signature = bs58.encode(randomBytes(64));
    const wire = Buffer.from(JSON.stringify({ signature, pool, memo, token, transfers })).toString('base64');
    return { signature, wire, lastValidBlockHeight: this.blockHeight + 150 };
  }

  async send(wire: string): Promise<void> {
    if (this.failNextSend) {
      this.failNextSend = false;
      throw new Error('simulated network failure while sending');
    }
    if (this.dropSends) return;
    const body = JSON.parse(Buffer.from(wire, 'base64').toString('utf8')) as {
      signature: string;
      pool: string;
      memo: string;
      token: TokenInfo;
      transfers: PlannedTransfer[];
    };
    if (this.transactions.has(body.signature)) return; // same bytes, same signature: lands once
    this.record({
      signature: body.signature,
      feePayer: body.pool,
      memo: body.memo,
      transfers: body.transfers.map((t) => ({ from: body.pool, to: t.wallet, mint: body.token.mint, decimals: body.token.decimals, amount: BigInt(t.amount) })),
    });
  }

  async status(signature: string, lastValidBlockHeight: number): Promise<BatchState> {
    const tx = this.transactions.get(signature);
    if (tx) return tx.meta?.err ? 'failed' : 'confirmed';
    return this.blockHeight > lastValidBlockHeight ? 'expired' : 'pending';
  }

  /** Total moved to `owner` in `mint` across every recorded, successful transaction. */
  received(owner: string, mint: string): bigint {
    let total = 0n;
    for (const tx of this.transactions.values()) {
      if (tx.meta?.err) continue;
      for (const ix of tx.transaction.message.instructions) {
        const info = (ix.parsed as { info?: { destination?: string; mint?: string; tokenAmount?: { amount: string } } })?.info;
        if (info?.destination === ata(mint, owner) && info.mint === mint) total += BigInt(info.tokenAmount!.amount);
      }
    }
    return total;
  }
}

/** Adapter so the service can pass the pool wallet to the simulated builder. */
export function simulatedSender(ledger: SimulatedLedger, poolWallet: string): SettlementSender {
  return {
    build: (transfers, memo, token) => ledger.build(transfers, memo, token, poolWallet),
    send: (wire) => ledger.send(wire),
    status: (signature, lvbh) => ledger.status(signature, lvbh),
  };
}
