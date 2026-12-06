/**
 * Solana devnet: settlement transactions signed by the market organizer's
 * pool key, and a wallet-side helper that pays a Solana Pay transfer request
 * (used by the scripts to stand in for a bettor's wallet).
 */

import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { parseAmount } from './amount.js';
import { MEMO_PROGRAM, type BatchState, type BuiltBatch, type SettlementSender } from './chain.js';
import { parseTransferRequest } from './solana-pay.js';
import type { PlannedTransfer, TokenInfo } from './types.js';

export const MAX_TX_BYTES = 1232;

export function memoInstruction(memo: string, signer: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM),
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(memo, 'utf8'),
  });
}

export class DevnetSender implements SettlementSender {
  constructor(private readonly connection: Connection, private readonly pool: Keypair) {}

  async build(transfers: PlannedTransfer[], memo: string, token: TokenInfo): Promise<BuiltBatch> {
    const mint = new PublicKey(token.mint);
    const poolAta = getAssociatedTokenAddressSync(mint, this.pool.publicKey);
    const tx = new Transaction();
    for (const transfer of transfers) {
      const owner = new PublicKey(transfer.wallet);
      const destination = getAssociatedTokenAddressSync(mint, owner);
      tx.add(createAssociatedTokenAccountIdempotentInstruction(this.pool.publicKey, destination, owner, mint));
      tx.add(createTransferCheckedInstruction(poolAta, mint, destination, this.pool.publicKey, BigInt(transfer.amount), token.decimals));
    }
    tx.add(memoInstruction(memo, this.pool.publicKey));
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash('confirmed');
    tx.recentBlockhash = blockhash;
    tx.feePayer = this.pool.publicKey;
    tx.sign(this.pool);
    const bytes = tx.serialize();
    if (bytes.length > MAX_TX_BYTES) throw new Error(`Settlement batch is ${bytes.length} bytes; lower SETTLE_BATCH_SIZE.`);
    return { signature: bs58.encode(tx.signature!), wire: Buffer.from(bytes).toString('base64'), lastValidBlockHeight };
  }

  async send(wire: string): Promise<void> {
    await this.connection.sendRawTransaction(Buffer.from(wire, 'base64'), { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 });
  }

  async status(signature: string, lastValidBlockHeight: number): Promise<BatchState> {
    const { value } = await this.connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const status = value[0];
    if (status && (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized')) {
      return status.err ? 'failed' : 'confirmed';
    }
    const height = await this.connection.getBlockHeight('confirmed');
    return height > lastValidBlockHeight ? 'expired' : 'pending';
  }
}

/**
 * Pay a Solana Pay transfer request from a wallet key, the way a wallet would:
 * transferChecked to the recipient's token account with the reference appended
 * as a read-only key, plus the request's memo. `amountOverride` exists only so
 * the demo can prove that a wrong amount is refused.
 */
export async function payTransferRequest(
  connection: Connection,
  payer: Keypair,
  url: string,
  decimals: number,
  amountOverride?: string,
): Promise<string> {
  const request = parseTransferRequest(url);
  const mint = new PublicKey(request.splToken);
  const recipient = new PublicKey(request.recipient);
  const source = getAssociatedTokenAddressSync(mint, payer.publicKey);
  const destination = getAssociatedTokenAddressSync(mint, recipient);
  const amount = parseAmount(amountOverride ?? request.amount, decimals);
  const transfer = createTransferCheckedInstruction(source, mint, destination, payer.publicKey, amount, decimals);
  transfer.keys.push({ pubkey: new PublicKey(request.reference), isSigner: false, isWritable: false });
  const tx = new Transaction();
  if (request.memo) tx.add(memoInstruction(request.memo, payer.publicKey));
  tx.add(transfer);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  tx.recentBlockhash = blockhash;
  tx.feePayer = payer.publicKey;
  tx.sign(payer);
  const signature = await connection.sendRawTransaction(tx.serialize(), { preflightCommitment: 'confirmed' });
  await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
  return signature;
}
