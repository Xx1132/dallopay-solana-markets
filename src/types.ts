export type Side = 'YES' | 'NO';

export type SolanaMode = 'simulated' | 'devnet';

export type MarketStatus = 'OPEN' | 'RESOLVED' | 'SETTLING' | 'SETTLED';

export type BetStatus = 'QUOTED' | 'CONFIRMED' | 'EXPIRED';

/** Every way an on-chain bet payment can be refused. Returned to callers as `code`. */
export type RejectCode =
  | 'amount_mismatch'
  | 'recipient_mismatch'
  | 'mint_mismatch'
  | 'reference_mismatch'
  | 'payer_mismatch'
  | 'duplicate_signature'
  | 'quote_expired'
  | 'market_closed'
  | 'transaction_failed'
  | 'transaction_not_found'
  | 'transaction_time_unavailable'
  | 'no_transfer_found';

export interface TokenInfo {
  mint: string;
  symbol: string;
  decimals: number;
}

export interface Market {
  id: string;
  question: string;
  outcomes: Side[];
  createdAt: string;
  closesAt: string;
  status: MarketStatus;
  token: TokenInfo;
  poolWallet: string;
  feeWallet: string;
  feeBps: number;
  resolution?: Resolution;
  settlement?: SettlementRecord;
}

export interface Resolution {
  outcome: Side;
  resolvedAt: string;
  note: string | null;
  /** Settlement math computed at resolution, base units as strings. */
  preview: SettlementSummary;
}

export interface SettlementSummary {
  mode: 'WINNERS' | 'REFUND' | 'EMPTY';
  totalPool: string;
  yesPool: string;
  noPool: string;
  winningPool: string;
  losingPool: string;
  fee: string;
  payouts: { wallet: string; stake: string; payout: string }[];
}

export interface PaymentProof {
  signature: string;
  slot: number | null;
  blockTime: number | null;
  payer: string | null;
  amountBaseUnits: string;
  memo: string | null;
}

export interface RejectedAttempt {
  signature: string | null;
  code: RejectCode;
  detail: string;
  checkedAt: string;
}

export interface Bet {
  id: string;
  marketId: string;
  wallet: string;
  side: Side;
  amount: string;
  amountBaseUnits: string;
  reference: string;
  memo: string;
  createdAt: string;
  expiresAt: string;
  status: BetStatus;
  /** Why an unpaid quote ended: quote_expired or market_closed. */
  endedBy: RejectCode | null;
  payment: PaymentProof | null;
  confirmedAt: string | null;
  rejectedAttempts: RejectedAttempt[];
}

export interface PlannedTransfer {
  kind: 'payout' | 'fee';
  wallet: string;
  amount: string;
}

/** The hashed body of a settlement receipt. Canonical JSON of this object is what the memo commits to. */
export interface SettlementPlan {
  /** Part of the hash; legacy receipts predate the separate memo transaction. */
  precommit?: 'memo-before-payout/v1';
  schema: 'dallopay.prediction-settlement/v1';
  receiptId: string;
  marketId: string;
  question: string;
  outcome: Side;
  mode: 'WINNERS' | 'REFUND' | 'EMPTY';
  cluster: string;
  token: TokenInfo;
  poolWallet: string;
  feeWallet: string;
  feeBps: number;
  resolvedAt: string;
  totals: {
    pool: string;
    yes: string;
    no: string;
    winning: string;
    losing: string;
    fee: string;
    paidOut: string;
  };
  bets: { betId: string; wallet: string; side: Side; amount: string; signature: string }[];
  payouts: { wallet: string; stake: string; payout: string }[];
  batches: { index: number; transfers: PlannedTransfer[] }[];
}

export type BatchStatus = 'PENDING' | 'AWAITING_SIGNATURE' | 'SENT' | 'CONFIRMED';

export interface BatchRecord {
  index: number;
  memo: string;
  status: BatchStatus;
  signature: string | null;
  /** Unsigned transaction awaiting the pool wallet, or the signed bytes retained for safe rebroadcast. */
  wire: string | null;
  lastValidBlockHeight: number | null;
  /** RPC context slot used to locate the draft blockhash for offline signing after expiry. */
  blockhashSlot?: number;
  slot: number | null;
  blockTime: number | null;
  sendAttempts: number;
}

export interface SettlementRecord {
  receiptId: string;
  hash: string;
  plan: SettlementPlan;
  precommit?: BatchRecord;
  batches: BatchRecord[];
  startedAt: string;
  settledAt: string | null;
}

export interface ReceiptCheck {
  batch: number;
  signature: string | null;
  explorerUrl: string | null;
  ok: boolean;
  memo: string | null;
  memoHash: string | null;
  checks: { name: string; ok: boolean; detail: string }[];
}

export interface PrecommitVerification {
  status: 'verified' | 'failed' | 'legacy' | 'not_required';
  signature: string | null;
  slot: number | null;
  memo: string | null;
  checks: { name: string; ok: boolean; detail: string }[];
}

export interface ReceiptVerification {
  precommit: PrecommitVerification;
  receiptId: string;
  verified: boolean;
  planMatches: boolean;
  storedHash: string;
  recomputedHash: string;
  hashMatches: boolean;
  onchain: ReceiptCheck[];
  checkedAt: string;
}
