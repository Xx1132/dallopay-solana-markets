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
import { assertDevnet, MEMO_PROGRAM, type BatchState, type BuiltBatch, type SettlementSender } from './chain.js';
import { parseTransferRequest } from './solana-pay.js';
import type { PlannedTransfer, TokenInfo } from './types.js';

export const MAX_TX_BYTES = 1232;

/** Identify an expired draft on finalized Devnet before a wallet signs it for reconciliation. */
export async function archivedDevnetBlockhash(connection: Connection, hash: string, contextSlot: number | undefined): Promise<boolean> {
  if (contextSlot === undefined || !Number.isSafeInteger(contextSlot) || contextSlot < 0) return false;
  await assertDevnet(connection);
  // The reported slot can be skipped or a few banks newer than the selected blockhash.
  const slots = await connection.getBlocks(Math.max(0, contextSlot - 32), contextSlot, 'finalized');
  for (const slot of slots.slice(-8).reverse()) {
    const block = await connection.getBlock(slot, {
      commitment: 'finalized', transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: 0,
    });
    if (block?.blockhash === hash) return true;
  }
  return false;
}

export function memoInstruction(memo: string, signer: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM),
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(memo, 'utf8'),
  });
}

export function settlementTransaction(pool: PublicKey, transfers: PlannedTransfer[], memo: string, token: TokenInfo): Transaction {
  const mint = new PublicKey(token.mint);
  const poolAta = getAssociatedTokenAddressSync(mint, pool);
  const tx = new Transaction();
  for (const transfer of transfers) {
    const owner = new PublicKey(transfer.wallet);
    const destination = getAssociatedTokenAddressSync(mint, owner);
    tx.add(createAssociatedTokenAccountIdempotentInstruction(pool, destination, owner, mint));
    tx.add(createTransferCheckedInstruction(poolAta, mint, destination, pool, BigInt(transfer.amount), token.decimals));
  }
  tx.add(memoInstruction(memo, pool));
  tx.feePayer = pool;
  return tx;
}

export class DevnetSender implements SettlementSender {
  private readonly owner: PublicKey;
  constructor(private readonly connection: Connection, private readonly pool: Keypair | PublicKey) {
    this.owner = pool instanceof PublicKey ? pool : pool.publicKey;
  }

  async build(transfers: PlannedTransfer[], memo: string, token: TokenInfo): Promise<BuiltBatch> {
    await assertDevnet(this.connection);
    const tx = settlementTransaction(this.owner, transfers, memo, token);
    const { value: { blockhash, lastValidBlockHeight }, context } = await this.connection.getLatestBlockhashAndContext('finalized');
    tx.recentBlockhash = blockhash;
    if (!(this.pool instanceof PublicKey)) tx.sign(this.pool);
    const bytes = tx.serialize({ requireAllSignatures: false });
    if (bytes.length > MAX_TX_BYTES) throw new Error(`Settlement batch is ${bytes.length} bytes; lower SETTLE_BATCH_SIZE.`);
    return {
      signature: tx.signature ? bs58.encode(tx.signature) : null, wire: Buffer.from(bytes).toString('base64'),
      lastValidBlockHeight, blockhashSlot: context.slot,
    };
  }

  acceptSignature(unsignedWire: string, signedWire: string): string {
    if (signedWire.length > 4 * Math.ceil(MAX_TX_BYTES / 3)) throw new Error('Signed transaction exceeds packet size.');
    const wire = Buffer.from(signedWire, 'base64');
    const draft = Transaction.from(Buffer.from(unsignedWire, 'base64'));
    const signed = Transaction.from(wire);
    if (!signed.feePayer?.equals(this.owner) || !signed.serializeMessage().equals(draft.serializeMessage())) {
      throw new Error('Signed transaction differs from the pending payout instructions.');
    }
    if (!signed.signature || signed.signatures.length !== 1 || !signed.verifySignatures() || !signed.serialize().equals(wire)) {
      throw new Error('A valid signature from the pool wallet is required.');
    }
    return bs58.encode(signed.signature);
  }

  async send(wire: string): Promise<void> {
    await assertDevnet(this.connection);
    await this.connection.sendRawTransaction(Buffer.from(wire, 'base64'), { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 });
  }

  async status(signature: string, lastValidBlockHeight: number): Promise<BatchState> {
    await assertDevnet(this.connection);
    const height = await this.connection.getBlockHeight('finalized');
    const { value } = await this.connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const status = value[0];
    if (status) return status.confirmationStatus === 'finalized' ? (status.err ? 'failed' : 'confirmed') : 'pending';
    if (height <= lastValidBlockHeight) return 'pending';
    const recorded = await this.connection.getTransaction(signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
    if (recorded) return !recorded.meta ? 'pending' : recorded.meta.err ? 'failed' : 'confirmed';
    // Null historical lookups from a pruned node are ambiguous. A recent blockhash is
    // valid for 150 blocks; require the endpoint to retain that entire window.
    const first = await this.connection.getFirstAvailableBlock();
    if (first > 0) {
      const retained = await this.connection.getBlock(first, {
        commitment: 'finalized', transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: 0,
      });
      if (!retained || !('blockHeight' in retained) || typeof retained.blockHeight !== 'number' ||
          retained.blockHeight > lastValidBlockHeight - 151) return 'pending';
    }
    return 'expired';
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
  await assertDevnet(connection);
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
  const confirmation = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
  if (confirmation.value.err) throw new Error(`Devnet payment failed: ${signature}`);
  return signature;
}
