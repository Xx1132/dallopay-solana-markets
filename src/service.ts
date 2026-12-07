/**
 * The market lifecycle:
 *
 *   OPEN ──bet quotes + on-chain verification──▶ RESOLVED ──settle──▶ SETTLING ──▶ SETTLED
 *
 * - A bet is a Solana Pay quote (fixed wallet, side, amount, reference, expiry).
 *   It counts only after the server finds and checks the payment on chain.
 * - Resolving re-checks every open quote, then closes betting and computes the
 *   payouts. Resolution may come before the scheduled close; it closes the market.
 * - Settling fixes the receipt plan and its hash, then sends the batches. Each
 *   batch is signed and stored before it is sent, so a retry resends the same
 *   bytes (same signature) or, once that blockhash has expired unseen, rebuilds.
 *   A batch is never sent twice in a way that could land twice.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Keypair } from '@solana/web3.js';
import { AmountError, formatExact, parseAmount } from './amount.js';
import type { ChainReader, SettlementSender } from './chain.js';
import { isWallet, type AppConfig } from './config.js';
import { computeSettlement, type Stake } from './payout.js';
import { buildPlan, hashPlan, memoFor, precommitChecks, precommitMemo, summarize, verifyReceipt } from './receipt.js';
import { encodeTransferRequest } from './solana-pay.js';
import type { Store } from './store.js';
import type { BatchRecord, Bet, Market, ReceiptVerification, RejectCode, RejectedAttempt, Side } from './types.js';
import { analyzeBetTransaction, analyzeSettlementTransaction } from './verify.js';

export class RailError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export interface ServiceDeps {
  config: AppConfig;
  store: Store;
  reader: ChainReader;
  settlementReader?: ChainReader;
  sender: SettlementSender | null;
  now?: () => Date;
  /** How long one settle call waits for a sent batch to confirm. */
  confirmTimeoutMs?: number;
  pollMs?: number;
}

export interface VerifyResult {
  state: 'confirmed' | 'pending' | 'rejected' | 'expired';
  code: RejectCode | null;
  detail: string | null;
  bet: Bet;
}

export class MarketService {
  readonly config: AppConfig;
  private readonly store: Store;
  private readonly reader: ChainReader;
  private readonly settlementReader: ChainReader;
  private readonly sender: SettlementSender | null;
  private readonly now: () => Date;
  private readonly confirmTimeoutMs: number;
  private readonly pollMs: number;

  constructor(deps: ServiceDeps) {
    this.config = deps.config;
    this.store = deps.store;
    this.store.bind(deps.config.cluster, deps.config.poolWallet);
    this.reader = deps.reader;
    this.settlementReader = deps.settlementReader ?? deps.reader;
    this.sender = deps.sender;
    this.now = deps.now ?? (() => new Date());
    this.confirmTimeoutMs = deps.confirmTimeoutMs ?? 60_000;
    this.pollMs = deps.pollMs ?? 1_500;
  }

  checkOperator(token: unknown): void {
    const want = this.config.operatorToken;
    if (!want) return;
    const got = typeof token === 'string' ? Buffer.from(token) : Buffer.alloc(0);
    const expected = Buffer.from(want);
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
      throw new RailError(401, 'operator_token_required', 'This action needs the operator token (header x-operator-token).');
    }
  }

  // ---- markets -------------------------------------------------------------

  listMarkets(): Market[] {
    return Object.values(this.store.data.markets).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  getMarket(id: string): Market {
    const market = Object.hasOwn(this.store.data.markets, id) ? this.store.data.markets[id] : null;
    if (!market) throw new RailError(404, 'market_not_found', `No market ${id}.`);
    return market;
  }

  betsFor(marketId: string): Bet[] {
    return Object.values(this.store.data.bets)
      .filter((b) => b.marketId === marketId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  createMarket(input: { question?: unknown; closesAt?: unknown; closesInMinutes?: unknown }): Market {
    const question = typeof input.question === 'string' ? input.question.trim() : '';
    if (question.length < 8 || question.length > 200) throw new RailError(400, 'invalid_question', 'The question must be 8 to 200 characters.');
    const now = this.now();
    let closesAt: Date;
    if (input.closesAt !== undefined) {
      closesAt = new Date(String(input.closesAt));
    } else {
      const minutes = Number(input.closesInMinutes ?? 60);
      if (!Number.isFinite(minutes)) throw new RailError(400, 'invalid_close_time', 'closesInMinutes must be a number.');
      closesAt = new Date(now.getTime() + minutes * 60_000);
    }
    if (Number.isNaN(closesAt.getTime()) || closesAt.getTime() < now.getTime() + 60_000 || closesAt.getTime() > now.getTime() + 90 * 86_400_000) {
      throw new RailError(400, 'invalid_close_time', 'The market must close between 1 minute and 90 days from now.');
    }
    const id = nextId('MK', now, this.store.data.markets);
    const market: Market = {
      id,
      question,
      outcomes: ['YES', 'NO'],
      createdAt: now.toISOString(),
      closesAt: closesAt.toISOString(),
      status: 'OPEN',
      token: this.config.token,
      poolWallet: this.config.poolWallet,
      feeWallet: this.config.feeWallet,
      feeBps: this.config.feeBps,
    };
    this.store.data.markets[id] = market;
    this.store.save();
    return market;
  }

  // ---- bets ----------------------------------------------------------------

  payUrl(bet: Bet): string {
    const market = this.getMarket(bet.marketId);
    return encodeTransferRequest({
      recipient: market.poolWallet,
      amount: formatExact(bet.amountBaseUnits, market.token.decimals),
      splToken: market.token.mint,
      reference: bet.reference,
      label: this.config.label,
      message: `${bet.side} · ${market.question}`.slice(0, 120),
      memo: bet.memo,
    });
  }

  async quoteBet(marketId: string, input: { wallet?: unknown; side?: unknown; amount?: unknown; ttlSeconds?: unknown }): Promise<Bet> {
    return this.store.withLock(marketId, async () => {
      const market = this.getMarket(marketId);
      const now = this.now();
      if (market.status !== 'OPEN' || now >= new Date(market.closesAt)) {
        throw new RailError(409, 'market_closed', 'This market no longer takes bets.');
      }
      if (!isWallet(input.wallet)) throw new RailError(400, 'invalid_wallet', 'wallet must be a Solana wallet address (base58, on curve).');
      if (input.wallet === market.poolWallet || input.wallet === market.feeWallet) {
        throw new RailError(400, 'invalid_wallet', 'The pool and fee wallets cannot bet.');
      }
      const side = String(input.side ?? '').toUpperCase();
      if (side !== 'YES' && side !== 'NO') throw new RailError(400, 'invalid_side', 'side must be YES or NO.');
      let amount: bigint;
      try {
        amount = parseAmount(input.amount, market.token.decimals);
      } catch (error) {
        throw new RailError(400, 'invalid_amount', error instanceof AmountError ? error.message : 'Invalid amount.');
      }
      if (amount < this.config.minBetBaseUnits || amount > this.config.maxBetBaseUnits) {
        throw new RailError(400, 'invalid_amount', `Bets run from ${formatExact(this.config.minBetBaseUnits, market.token.decimals)} to ${formatExact(this.config.maxBetBaseUnits, market.token.decimals)} ${market.token.symbol}.`);
      }
      let ttl = this.config.quoteTtlSeconds;
      if (input.ttlSeconds !== undefined) {
        const asked = Number(input.ttlSeconds);
        if (!Number.isInteger(asked) || asked < 15 || asked > this.config.quoteTtlSeconds) {
          throw new RailError(400, 'invalid_ttl', `ttlSeconds must be an integer from 15 to ${this.config.quoteTtlSeconds}.`);
        }
        ttl = asked;
      }
      const expiresAt = new Date(Math.min(now.getTime() + ttl * 1000, new Date(market.closesAt).getTime()));
      const id = nextId('BT', now, this.store.data.bets);
      const bet: Bet = {
        id,
        marketId,
        wallet: input.wallet,
        side: side as Side,
        amount: formatExact(amount, market.token.decimals),
        amountBaseUnits: amount.toString(),
        reference: Keypair.generate().publicKey.toBase58(),
        memo: `DPSR bet ${id}`,
        createdAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
        status: 'QUOTED',
        endedBy: null,
        payment: null,
        confirmedAt: null,
        rejectedAttempts: [],
      };
      this.store.data.bets[id] = bet;
      this.store.save();
      return bet;
    });
  }

  getBet(marketId: string, betId: string): Bet {
    const bet = this.store.data.bets[betId];
    if (!bet || bet.marketId !== marketId) throw new RailError(404, 'bet_not_found', `No bet ${betId} in market ${marketId}.`);
    return bet;
  }

  /**
   * Look for the bet's payment on chain. The caller may name a signature; it is
   * still fetched and checked like any other candidate, never trusted.
   */
  async verifyBet(marketId: string, betId: string, hint?: { signature?: unknown }): Promise<VerifyResult> {
    return this.store.withLock(marketId, () => this.verifyBetUnlocked(marketId, betId, hint));
  }

  private async verifyBetUnlocked(marketId: string, betId: string, hint?: { signature?: unknown }): Promise<VerifyResult> {
    const market = this.getMarket(marketId);
    const bet = this.getBet(marketId, betId);
    if (bet.status === 'CONFIRMED') return { state: 'confirmed', code: null, detail: null, bet };

    const now = this.now();
    const hinted = typeof hint?.signature === 'string' && hint.signature.trim() ? hint.signature.trim() : null;
    if (hinted !== null && !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(hinted)) {
      throw new RailError(400, 'invalid_signature', 'signature must be a base58 transaction signature.');
    }

    const candidates: { signature: string; failed: boolean }[] = [];
    if (hinted) candidates.push({ signature: hinted, failed: false });
    else {
      const found = await this.reader.getSignaturesForAddress(bet.reference, 25);
      found.sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
      for (const s of found) candidates.push({ signature: s.signature, failed: Boolean(s.err) });
    }

    let last: { code: RejectCode; detail: string } | null = null;
    for (const candidate of candidates) {
      const owner = this.store.data.signatures[candidate.signature];
      if (owner && owner !== bet.id) {
        last = this.reject(bet, candidate.signature, 'duplicate_signature', `This transaction already paid for bet ${owner}.`);
        continue;
      }
      if (candidate.failed) {
        last = this.reject(bet, candidate.signature, 'transaction_failed', 'The transaction failed on chain.');
        continue;
      }
      const tx = await this.reader.getParsedTransaction(candidate.signature);
      if (!tx) {
        last = this.reject(bet, candidate.signature, 'transaction_not_found', 'The transaction was not found (it may not be confirmed yet).');
        continue;
      }
      const verdict = analyzeBetTransaction(
        { reference: bet.reference, poolWallet: market.poolWallet, mint: market.token.mint, amountBaseUnits: bet.amountBaseUnits, wallet: bet.wallet },
        tx,
        candidate.signature,
      );
      if (!verdict.ok) {
        last = this.reject(bet, candidate.signature, verdict.code, verdict.detail);
        continue;
      }
      if (verdict.payment.blockTime === null) {
        last = this.reject(bet, candidate.signature, 'transaction_time_unavailable', 'The chain has not supplied a payment time. Retry verification.');
        continue;
      }
      const paidAt = new Date(verdict.payment.blockTime * 1000);
      if (paidAt >= new Date(bet.expiresAt)) {
        last = this.reject(bet, candidate.signature, 'quote_expired', `Paid at ${paidAt.toISOString()}, after the quote expired at ${bet.expiresAt}.`);
        continue;
      }
      if (paidAt >= new Date(market.closesAt)) {
        last = this.reject(bet, candidate.signature, 'market_closed', `Paid at ${paidAt.toISOString()}, after betting closed at ${market.closesAt}.`);
        continue;
      }
      if (market.resolution) {
        // The payouts were fixed at resolution; a payment seen only afterwards is not part of them.
        last = this.reject(bet, candidate.signature, 'market_closed', 'The market was resolved before this payment was verified, so it is not in the settlement.');
        continue;
      }
      // RPC reads yield. Another market may have claimed this signature in the meantime.
      const claimant = this.store.data.signatures[candidate.signature];
      if (claimant && claimant !== bet.id) {
        last = this.reject(bet, candidate.signature, 'duplicate_signature', `This transaction already paid for bet ${claimant}.`);
        continue;
      }
      bet.status = 'CONFIRMED';
      bet.payment = verdict.payment;
      bet.confirmedAt = now.toISOString();
      bet.endedBy = null;
      this.store.data.signatures[candidate.signature] = bet.id;
      this.store.save();
      return { state: 'confirmed', code: null, detail: null, bet };
    }

    if (bet.status === 'QUOTED' && now >= new Date(bet.expiresAt)) {
      bet.status = 'EXPIRED';
      bet.endedBy = 'quote_expired';
    }
    this.store.save();
    if (bet.status === 'EXPIRED') {
      return { state: 'expired', code: last?.code ?? bet.endedBy, detail: last?.detail ?? 'The quote expired before a valid payment arrived.', bet };
    }
    if (last) return { state: 'rejected', code: last.code, detail: last.detail, bet };
    return { state: 'pending', code: null, detail: 'No transaction with this reference yet.', bet };
  }

  private reject(bet: Bet, signature: string | null, code: RejectCode, detail: string): { code: RejectCode; detail: string } {
    const seen = bet.rejectedAttempts.some((a) => a.signature === signature && a.code === code);
    if (!seen) {
      const attempt: RejectedAttempt = { signature, code, detail, checkedAt: this.now().toISOString() };
      bet.rejectedAttempts.push(attempt);
    }
    return { code, detail };
  }

  // ---- resolution ----------------------------------------------------------

  async resolveMarket(marketId: string, input: { outcome?: unknown; note?: unknown }): Promise<Market> {
    return this.store.withLock(marketId, async () => {
      const market = this.getMarket(marketId);
      const outcome = String(input.outcome ?? '').toUpperCase();
      if (outcome !== 'YES' && outcome !== 'NO') throw new RailError(400, 'invalid_outcome', 'outcome must be YES or NO.');
      if (market.resolution) {
        if (market.resolution.outcome === outcome) return market;
        throw new RailError(409, 'already_resolved', `Market already resolved ${market.resolution.outcome}.`);
      }
      // Catch payments that landed before resolution but were not checked yet.
      for (const bet of this.betsFor(marketId)) {
        if (bet.status !== 'CONFIRMED') {
          const check = await this.verifyBetUnlocked(marketId, bet.id);
          if (check.code === 'transaction_time_unavailable' || check.code === 'transaction_not_found') {
            throw new RailError(503, 'payment_proof_pending', 'A referenced payment is awaiting complete chain data. Retry resolution.');
          }
        }
      }
      const resolvedAt = this.now().toISOString();
      const confirmed = this.betsFor(marketId).filter((b) => b.status === 'CONFIRMED');
      const stakes: Stake[] = confirmed.map((b, order) => ({ wallet: b.wallet, side: b.side, amount: BigInt(b.amountBaseUnits), order }));
      const math = computeSettlement(stakes, outcome as Side, market.feeBps);
      for (const bet of this.betsFor(marketId)) {
        if (bet.status === 'QUOTED') {
          bet.status = 'EXPIRED';
          bet.endedBy = 'market_closed';
        }
      }
      market.resolution = {
        outcome: outcome as Side,
        resolvedAt,
        note: typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 200) : null,
        preview: summarize(math),
      };
      market.status = 'RESOLVED';
      this.store.save();
      // Publish the plan at resolution. External wallets receive this memo-only
      // draft on their next settle call. An interrupted anchor resumes there too.
      if (confirmed.length && this.sender) {
        const commitment = this.prepareSettlement(market).precommit!;
        await this.driveBatch(commitment, [], market);
      }
      return market;
    });
  }

  // ---- settlement ----------------------------------------------------------

  private prepareSettlement(market: Market) {
    const old = market.settlement;
    if (old && hashPlan(old.plan) !== old.hash) {
      throw new RailError(409, 'settlement_plan_changed', 'Stored settlement plan does not match its pinned hash.');
    }
    // An old unsigned/signed transaction may already be held by a wallet. Only
    // migrate a legacy plan when no draft was ever issued or broadcast.
    const upgrade = old && old.plan.mode !== 'EMPTY' && !old.plan.precommit &&
      old.batches.every(b => b.status === 'PENDING' && !b.wire && !b.signature && b.sendAttempts === 0);
    if (!old || upgrade) {
      const confirmed = this.betsFor(market.id).filter(b => b.status === 'CONFIRMED');
      const plan = old ? { ...old.plan, precommit: 'memo-before-payout/v1' as const }
        : buildPlan(market, confirmed, this.config.batchSize, this.config.cluster);
      const hash = hashPlan(plan);
      market.settlement = {
        receiptId: plan.receiptId, hash, plan,
        ...(plan.precommit && { precommit: pendingBatch(0, precommitMemo(plan, hash)) }),
        batches: plan.batches.map(b => pendingBatch(b.index, memoFor(plan, hash, b.index))),
        startedAt: old?.startedAt ?? this.now().toISOString(), settledAt: null,
      };
      this.store.save();
    }
    const record = market.settlement!;
    if (Boolean(record.precommit) !== Boolean(record.plan.precommit) ||
        (record.precommit && (record.precommit.index !== 0 || record.precommit.memo !== precommitMemo(record.plan, record.hash))) ||
        record.batches.length !== record.plan.batches.length ||
        !record.batches.every((b, i) => b.index === i + 1 && b.memo === memoFor(record.plan, record.hash, b.index))) {
      throw new RailError(409, 'settlement_plan_changed', 'The stored transaction schedule does not match its pinned plan.');
    }
    return record;
  }

  async settleMarket(marketId: string, walletSignature?: { batchIndex: number; signedTransaction: string }): Promise<Market> {
    return this.store.withLock(marketId, async () => {
      const market = this.getMarket(marketId);
      if (market.status === 'SETTLED') return market;
      if (!market.resolution) throw new RailError(409, 'not_resolved', 'Resolve the market before settling it.');
      if (!this.sender) throw new RailError(503, 'settlement_unavailable', 'No settlement signer is configured.');

      const record = this.prepareSettlement(market);
      market.status = 'SETTLING';
      this.store.save();
      const anchor = record.precommit;
      if (anchor?.status === 'CONFIRMED') {
        // Reopen the durable proof after a restart before trusting an old status flag.
        const tx = anchor.signature && await this.settlementReader.getParsedTransaction(anchor.signature);
        if (!tx || tx.slot !== anchor.slot || precommitChecks(tx, record.plan, record.hash, anchor.signature!).some(c => !c.ok)) {
          throw new RailError(503, 'precommit_proof_unavailable', 'Cannot verify the pre-commit transaction before releasing payouts.');
        }
      }
      const steps = anchor ? [anchor, ...record.batches] : record.batches;
      if (walletSignature && (!Number.isInteger(walletSignature.batchIndex) ||
          !steps.some((b) => b.index === walletSignature.batchIndex) ||
          typeof walletSignature.signedTransaction !== 'string' || !walletSignature.signedTransaction.length)) {
        throw new RailError(400, 'invalid_signed_batch', 'Supply a valid batchIndex and a signed transaction.');
      }
      for (const batch of steps) {
        if (batch.status === 'CONFIRMED') continue;
        const transfers = batch.index === 0 ? [] : record.plan.batches[batch.index - 1].transfers;
        const confirmed = await this.driveBatch(batch, transfers, market, walletSignature);
        if (!confirmed) {
          this.store.save();
          if (batch.status === 'AWAITING_SIGNATURE') return market;
          throw new RailError(202, 'settlement_in_progress', `Transaction ${batch.index} awaits confirmation. Retry to resume from its stored signature.`);
        }
      }
      record.settledAt = this.now().toISOString();
      market.status = 'SETTLED';
      this.store.save();
      return market;
    });
  }

  /** Bring one batch to CONFIRMED, or return false and leave it safe to retry. */
  private async driveBatch(
    batch: NonNullable<Market['settlement']>['batches'][number],
    transfers: NonNullable<Market['settlement']>['plan']['batches'][number]['transfers'],
    market: Market,
    walletSignature?: { batchIndex: number; signedTransaction: string },
  ): Promise<boolean> {
    const sender = this.sender!;
    if (batch.status === 'SENT' && batch.signature && batch.lastValidBlockHeight !== null) {
      const state = await sender.status(batch.signature, batch.lastValidBlockHeight);
      if (state === 'confirmed') return this.markConfirmed(batch, market);
      if (state === 'pending') {
        await sender.send(batch.wire!).catch(() => undefined);
        return this.waitFor(batch, market);
      }
      // 'failed' changed nothing on chain (transactions are atomic); 'expired' can no longer land. Rebuild.
      batch.status = 'PENDING';
      batch.signature = null;
      batch.wire = null;
    }
    if (batch.status === 'AWAITING_SIGNATURE') {
      if (!walletSignature || walletSignature.batchIndex !== batch.index) return false;
      if (!sender.acceptSignature) throw new RailError(409, 'signer_mode_changed', 'Use the organizer wallet signing mode that prepared this batch.');
      try {
        batch.signature = sender.acceptSignature(batch.wire!, walletSignature.signedTransaction);
      } catch {
        throw new RailError(400, 'invalid_wallet_signature', 'The signed transaction must match this batch and include the organizer signature.');
      }
      batch.wire = walletSignature.signedTransaction;
    } else {
      const built = await sender.build(transfers, batch.memo, market.settlement!.plan.token);
      batch.signature = built.signature;
      batch.wire = built.wire;
      batch.lastValidBlockHeight = built.lastValidBlockHeight;
      batch.blockhashSlot = built.blockhashSlot;
      if (built.signature === null) {
        batch.status = 'AWAITING_SIGNATURE';
        this.store.save();
        return false;
      }
    }
    batch.status = 'SENT';
    batch.sendAttempts += 1;
    this.store.save(); // persisted before sending: a crash after this line retries the same bytes
    try {
      await sender.send(batch.wire!);
    } catch {
      return false;
    }
    return this.waitFor(batch, market);
  }

  private async waitFor(batch: NonNullable<Market['settlement']>['batches'][number], market: Market): Promise<boolean> {
    const deadline = Date.now() + this.confirmTimeoutMs;
    for (;;) {
      const state = await this.sender!.status(batch.signature!, batch.lastValidBlockHeight!);
      if (state === 'confirmed') return this.markConfirmed(batch, market);
      if (state !== 'pending' || Date.now() >= deadline) return false;
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
  }

  private async markConfirmed(batch: NonNullable<Market['settlement']>['batches'][number], market: Market): Promise<boolean> {
    const tx = await this.settlementReader.getParsedTransaction(batch.signature!).catch(() => null);
    if (!tx) return false;
    const plan = market.settlement!.plan;
    const checks = batch.index === 0 ? precommitChecks(tx, plan, market.settlement!.hash, batch.signature!) :
      analyzeSettlementTransaction(tx, { memo: batch.memo, poolWallet: plan.poolWallet, mint: plan.token.mint,
        transfers: plan.batches[batch.index - 1].transfers });
    const commitment = market.settlement!.precommit;
    const wrongSlot = commitment && batch.index > 0 && (commitment.slot === null || tx.slot <= commitment.slot);
    if (wrongSlot || tx.transaction.signatures[0] !== batch.signature || checks.some((c) => !c.ok)) {
      throw new RailError(503, 'settlement_proof_mismatch', 'The finalized transaction did not match the stored batch. Inspect its signature before retrying.');
    }
    batch.status = 'CONFIRMED';
    batch.slot = tx.slot;
    batch.blockTime = tx.blockTime;
    batch.wire = null;
    this.store.save();
    return true;
  }

  // ---- receipts ------------------------------------------------------------

  findReceipt(receiptId: string): Market {
    const market = Object.values(this.store.data.markets).find((m) => m.settlement?.receiptId === receiptId);
    if (!market?.settlement) throw new RailError(404, 'receipt_not_found', `No receipt ${receiptId}.`);
    return market;
  }

  receiptDocument(receiptId: string) {
    const market = this.findReceipt(receiptId);
    const s = market.settlement!;
    return {
      receiptId: s.receiptId,
      hash: s.hash,
      hashAlgorithm: 'sha256(canonical JSON of plan)',
      status: market.status,
      settledAt: s.settledAt,
      plan: s.plan,
      ...(s.precommit && { precommit: publicBatch(s.precommit) }),
      batches: s.batches.map(publicBatch),
    };
  }

  async verifyReceipt(receiptId: string): Promise<ReceiptVerification> {
    const market = this.findReceipt(receiptId);
    return this.auditReceipt(market.settlement!);
  }

  auditReceipt(document: Parameters<typeof verifyReceipt>[0]) {
    return verifyReceipt(document, this.settlementReader, this.now());
  }
}

function pendingBatch(index: number, memo: string): BatchRecord {
  return { index, memo, status: 'PENDING', signature: null, wire: null, lastValidBlockHeight: null,
    slot: null, blockTime: null, sendAttempts: 0 };
}

export function publicBatch(b: BatchRecord) {
  return { index: b.index, memo: b.memo, status: b.status, signature: b.signature, slot: b.slot, blockTime: b.blockTime };
}

function stamp(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

function nextId(prefix: string, date: Date, existing: Record<string, unknown>): string {
  let id: string;
  do {
    id = `${prefix}-${stamp(date)}-${randomBytes(8).toString('hex').toUpperCase()}`;
  } while (Object.hasOwn(existing, id));
  return id;
}
