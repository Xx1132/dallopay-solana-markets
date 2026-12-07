// One-click merchant checkout for the public judge site (Busan Blockchain Hackathon,
// Solana Venture track). Pure module: it runs in the browser tab and in Node tests.
//
// A fiat-priced order (KRW or USD) becomes a Solana Pay transfer request for Devnet
// USDC with a single-use reference and a Memo that commits to the invoice hash:
//   DPAY1 <orderNo> sha256:<sha256 of the canonical invoice JSON>
// verifyPayment() accepts only a successful transaction whose SPL Token or Token-2022
// transfer pays the merchant the exact base-unit amount of the right mint, carries the
// reference as a read-only key and has a Memo whose hash matches the recomputed invoice.
// Replayed signatures, second payments, under/over payments and Memo edits are rejected.
//
// Simulated payments below are local objects shaped like RPC jsonParsed transactions.
// They never touch a chain. checkReferenceOnChain() is the real Devnet read path.
import { formatDisplay, formatExact } from './amount.js';
import { canonicalJson } from './canonical-json.js';

export const USDC_DEVNET_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const USDC_DECIMALS = 6;
/** Devnet test merchant wallet from the DalloPay Solana Pay checkout evidence. */
export const DEMO_MERCHANT_WALLET = '7JKGkKEMw2F5Sf967Ddnd91CGrxFJ2HDEeDXeXud8VW4';
/** Fixed demonstration rate. It is not a market quote. */
export const DEMO_KRW_PER_USDC = 1400;

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const MEMO_PROGRAMS = new Set([MEMO_PROGRAM, 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo']);

export type Currency = 'KRW' | 'USD';
export interface Preset {
  id: 'busan-cafe' | 'b2b-invoice';
  title: string;
  merchant: string;
  item: string;
  currency: Currency;
  /** Integer minor units: won for KRW, cents for USD. */
  fiatMinor: number;
}

export const PRESETS: Record<Preset['id'], Preset> = {
  'busan-cafe': {
    id: 'busan-cafe', title: '부산 해운대 카페 4,500원 정산', merchant: '해운대 데모 카페 (가상 가맹점)',
    item: '아메리카노 1잔', currency: 'KRW', fiatMinor: 4500,
  },
  'b2b-invoice': {
    id: 'b2b-invoice', title: 'B2B 프리랜서 인보이스 $120 정산', merchant: '부산 데모 스타트업 (가상 거래처)',
    item: '랜딩 페이지 디자인 인보이스', currency: 'USD', fiatMinor: 12000,
  },
};

/** Fiat minor units to USDC base units. KRW uses the fixed demo rate, rounded half up. USD is 1:1. */
export function fiatToUsdcUnits(currency: Currency, fiatMinor: number): bigint {
  if (!Number.isSafeInteger(fiatMinor) || fiatMinor <= 0) throw new Error('Fiat amount must be a positive integer.');
  const scale = 10n ** BigInt(USDC_DECIMALS);
  if (currency === 'USD') return BigInt(fiatMinor) * scale / 100n;
  const rate = BigInt(DEMO_KRW_PER_USDC);
  return (BigInt(fiatMinor) * scale * 2n + rate) / (2n * rate);
}

export function formatFiat(currency: Currency, fiatMinor: number): string {
  return currency === 'KRW' ? fiatMinor.toLocaleString('ko-KR') + '원'
    : '$' + (fiatMinor / 100).toFixed(2);
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = '1' + out; }
  return out;
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export interface Invoice {
  schema: 'dallopay.checkout-invoice/v1';
  orderNo: string;
  merchant: string;
  merchantWallet: string;
  item: string;
  fiatCurrency: Currency;
  fiatMinor: number;
  krwPerUsdc: number | null;
  mint: string;
  amountUnits: string;
  reference: string;
  cluster: 'devnet';
  createdAt: string;
}

export interface Order {
  orderNo: string;
  merchantWallet: string;
  mint: string;
  amountUnits: string;
  reference: string;
  /** Exact Memo text expected on chain. */
  memo: string;
  /** Present for DPAY1 orders: the Memo hash is recomputed from it. */
  invoice?: Invoice;
  invoiceHash?: string;
  payUrl?: string;
}

export function checkoutMemo(orderNo: string, invoiceHash: string) {
  return `DPAY1 ${orderNo} sha256:${invoiceHash}`;
}

export async function createOrder(preset: Preset, now = new Date()): Promise<Order & { invoice: Invoice; invoiceHash: string; payUrl: string }> {
  const day = now.toISOString().slice(0, 10).replaceAll('-', '');
  const suffix = Array.from(randomBytes(2), b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const orderNo = `DP-${day}-${suffix}`;
  const amountUnits = fiatToUsdcUnits(preset.currency, preset.fiatMinor).toString();
  const invoice: Invoice = {
    schema: 'dallopay.checkout-invoice/v1', orderNo, merchant: preset.merchant, merchantWallet: DEMO_MERCHANT_WALLET,
    item: preset.item, fiatCurrency: preset.currency, fiatMinor: preset.fiatMinor,
    krwPerUsdc: preset.currency === 'KRW' ? DEMO_KRW_PER_USDC : null, mint: USDC_DEVNET_MINT,
    amountUnits, reference: base58(randomBytes(32)), cluster: 'devnet', createdAt: now.toISOString(),
  };
  const invoiceHash = await sha256Hex(canonicalJson(invoice));
  const memo = checkoutMemo(orderNo, invoiceHash);
  const params = new URLSearchParams({
    amount: formatExact(amountUnits, USDC_DECIMALS), 'spl-token': USDC_DEVNET_MINT, reference: invoice.reference,
    label: 'DalloPay', message: `${preset.merchant} · ${preset.item}`, memo,
  });
  return { orderNo, merchantWallet: DEMO_MERCHANT_WALLET, mint: USDC_DEVNET_MINT, amountUnits,
    reference: invoice.reference, memo, invoice, invoiceHash,
    payUrl: `solana:${DEMO_MERCHANT_WALLET}?${params.toString().replaceAll('+', '%20')}` };
}

// --- RPC jsonParsed transaction shape (only the fields the verifier reads) ---
export interface AccountKey { pubkey: string; signer: boolean; writable: boolean }
export interface ParsedIx { programId: string; program?: string; parsed?: unknown }
export interface TokenBalance { accountIndex: number; mint: string; owner?: string; programId?: string;
  uiTokenAmount: { amount: string; decimals: number } }
export interface ParsedTx {
  slot: number;
  blockTime?: number | null;
  meta: { err: unknown; innerInstructions?: { instructions: ParsedIx[] }[];
    preTokenBalances?: TokenBalance[]; postTokenBalances?: TokenBalance[] } | null;
  transaction: { signatures: string[]; message: { accountKeys: AccountKey[]; instructions: ParsedIx[] } };
}

export type RejectCode = 'duplicate_signature' | 'transaction_failed' | 'reference_mismatch' | 'no_transfer_found'
  | 'recipient_mismatch' | 'mint_mismatch' | 'amount_mismatch' | 'memo_missing' | 'memo_mismatch'
  | 'memo_hash_mismatch' | 'already_paid';
export interface Check { id: string; label: string; ok: boolean; detail: string }
export type Verdict =
  | { ok: true; signature: string; slot: number; payer: string | null; memo: string; tokenProgram: string; checks: Check[] }
  | { ok: false; signature: string; slot: number | null; code: RejectCode; detail: string; checks: Check[] };

export interface Ledger {
  /** Signatures that already settled an order. */
  usedSignatures: Set<string>;
  /** Orders already PAID. */
  paidOrders: Set<string>;
}
export const newLedger = (): Ledger => ({ usedSignatures: new Set(), paidOrders: new Set() });

const short = (value: string) => value.length > 14 ? value.slice(0, 6) + '…' + value.slice(-4) : value;

/** Verify one transaction against one order. Every check is recorded; the first failure is the verdict. */
export async function verifyPayment(order: Order, tx: ParsedTx, ledger: Ledger = newLedger()): Promise<Verdict> {
  const signature = tx.transaction.signatures[0];
  const checks: Check[] = [];
  const fail = (code: RejectCode, id: string, label: string, detail: string): Verdict => {
    checks.push({ id, label, ok: false, detail });
    return { ok: false, signature, slot: tx.slot ?? null, code, detail, checks };
  };
  const pass = (id: string, label: string, detail: string) => { checks.push({ id, label, ok: true, detail }); };

  if (ledger.usedSignatures.has(signature)) {
    return fail('duplicate_signature', 'replay', '서명 재사용 차단', `이미 정산에 사용된 서명입니다 (${short(signature)}).`);
  }
  pass('replay', '서명 재사용 차단', '처음 보는 서명');
  if (!tx.meta || tx.meta.err !== null) return fail('transaction_failed', 'success', '트랜잭션 성공', '온체인 실행이 실패한 트랜잭션입니다.');
  pass('success', '트랜잭션 성공', 'meta.err = null');

  const keys = tx.transaction.message.accountKeys;
  const ref = keys.find(k => k.pubkey === order.reference);
  if (!ref || ref.signer || ref.writable) {
    return fail('reference_mismatch', 'reference', 'Solana Pay reference', `주문 reference ${short(order.reference)}가 읽기 전용 계정으로 포함되지 않았습니다.`);
  }
  pass('reference', 'Solana Pay reference', `${short(order.reference)} 읽기 전용 포함`);

  const instructions = [...tx.transaction.message.instructions,
    ...(tx.meta.innerInstructions ?? []).flatMap(group => group.instructions)];
  const balances = [...(tx.meta.postTokenBalances ?? []), ...(tx.meta.preTokenBalances ?? [])];
  const transfers = instructions.flatMap(ix => {
    const parsed = ix.parsed as { type?: string; info?: Record<string, unknown> } | undefined;
    if (!TOKEN_PROGRAMS.has(ix.programId) || !parsed || !['transfer', 'transferChecked'].includes(parsed.type ?? '')) return [];
    const info = parsed.info ?? {};
    const amount = (info.tokenAmount as { amount?: unknown } | undefined)?.amount ?? info.amount;
    if (typeof info.destination !== 'string' || typeof amount !== 'string' || !/^\d+$/.test(amount)) return [];
    const index = keys.findIndex(k => k.pubkey === info.destination);
    const account = balances.find(b => b.accountIndex === index);
    const authority = typeof info.authority === 'string' ? info.authority
      : typeof info.multisigAuthority === 'string' ? info.multisigAuthority : null;
    return [{ programId: ix.programId, amount: BigInt(amount), owner: account?.owner ?? null,
      mint: account?.mint ?? (typeof info.mint === 'string' ? info.mint : null), authority }];
  });
  if (!transfers.length) return fail('no_transfer_found', 'recipient', '가맹점 수취', 'SPL Token / Token-2022 전송 명령이 없습니다.');
  const toMerchant = transfers.filter(t => t.owner === order.merchantWallet);
  if (!toMerchant.length) {
    return fail('recipient_mismatch', 'recipient', '가맹점 수취', `수취 토큰 계정의 소유자가 가맹점 지갑이 아닙니다 (실제: ${transfers.map(t => short(t.owner ?? '알 수 없음')).join(', ')}).`);
  }
  pass('recipient', '가맹점 수취', `소유자 ${short(order.merchantWallet)}`);
  const rightMint = toMerchant.filter(t => t.mint === order.mint);
  if (!rightMint.length) {
    return fail('mint_mismatch', 'mint', 'USDC 민트', `토큰 민트가 다릅니다 (기대 ${short(order.mint)}, 실제 ${toMerchant.map(t => short(t.mint ?? '?')).join(', ')}).`);
  }
  pass('mint', 'USDC 민트', `${short(order.mint)} · ${rightMint[0].programId === TOKEN_2022_PROGRAM ? 'Token-2022' : 'SPL Token'}`);
  const expected = BigInt(order.amountUnits);
  const exact = rightMint.find(t => t.amount === expected);
  if (!exact) {
    const actual = rightMint.map(t => t.amount.toString()).join(', ');
    return fail('amount_mismatch', 'amount', '정확한 금액', `금액 불일치: 기대 ${expected} base units (${formatDisplay(expected, USDC_DECIMALS)} USDC), 실제 ${actual}.`);
  }
  pass('amount', '정확한 금액', `${expected} base units = ${formatDisplay(expected, USDC_DECIMALS)} USDC`);

  const memos = instructions.filter(ix => MEMO_PROGRAMS.has(ix.programId) && typeof ix.parsed === 'string').map(ix => ix.parsed as string);
  if (memos.length !== 1) return fail('memo_missing', 'memo', 'Memo 해시', `Memo 프로그램 명령이 정확히 1개가 아닙니다 (${memos.length}개).`);
  const memo = memos[0];
  if (order.invoice) {
    const recomputed = await sha256Hex(canonicalJson(order.invoice));
    const match = /^DPAY1 (\S+) sha256:([0-9a-f]{64})$/.exec(memo);
    if (!match || match[1] !== order.orderNo || match[2] !== recomputed) {
      return fail('memo_hash_mismatch', 'memo', 'Memo 해시', `온체인 Memo 해시가 인보이스 재계산 값과 다릅니다 (기대 ${recomputed.slice(0, 12)}…, 실제 ${match ? match[2].slice(0, 12) + '…' : '형식 오류'}).`);
    }
    pass('memo', 'Memo 해시', `sha256:${recomputed.slice(0, 16)}… 인보이스 재계산 일치`);
  } else if (memo !== order.memo) {
    return fail('memo_mismatch', 'memo', 'Memo 일치', `Memo가 주문과 다릅니다 (기대 "${order.memo}", 실제 "${memo}").`);
  } else {
    pass('memo', 'Memo 일치', `"${memo}"`);
  }

  if (ledger.paidOrders.has(order.orderNo)) {
    return fail('already_paid', 'single', '주문당 1회 정산', '이미 결제 완료된 주문에 대한 두 번째 송금입니다. 환불 대상으로 분리합니다.');
  }
  pass('single', '주문당 1회 정산', '첫 정산');
  return { ok: true, signature, slot: tx.slot, payer: exact.authority, memo, tokenProgram: exact.programId, checks };
}

export interface Receipt {
  receiptNo: string;
  orderNo: string;
  merchant: string;
  item: string;
  fiat: string;
  krwPerUsdc: number | null;
  amountUnits: string;
  amountDisplay: string;
  mint: string;
  merchantWallet: string;
  payer: string | null;
  reference: string;
  signature: string;
  slot: number;
  memo: string;
  invoiceHash: string;
  cluster: 'simulated' | 'devnet';
  issuedAt: string;
}

/** Record a verified payment and issue the receipt with its canonical SHA-256. */
export async function settle(order: Order & { invoice: Invoice; invoiceHash: string }, verdict: Verdict, ledger: Ledger,
  cluster: Receipt['cluster'], now = new Date()) {
  if (!verdict.ok) throw new Error('A rejected payment cannot issue a receipt.');
  ledger.usedSignatures.add(verdict.signature);
  ledger.paidOrders.add(order.orderNo);
  const receipt: Receipt = {
    receiptNo: 'DR-' + order.orderNo.slice(3), orderNo: order.orderNo, merchant: order.invoice.merchant, item: order.invoice.item,
    fiat: formatFiat(order.invoice.fiatCurrency, order.invoice.fiatMinor), krwPerUsdc: order.invoice.krwPerUsdc,
    amountUnits: order.amountUnits, amountDisplay: formatDisplay(order.amountUnits, USDC_DECIMALS), mint: order.mint,
    merchantWallet: order.merchantWallet, payer: verdict.payer, reference: order.reference, signature: verdict.signature,
    slot: verdict.slot, memo: verdict.memo, invoiceHash: order.invoiceHash, cluster, issuedAt: now.toISOString(),
  };
  return { receipt, receiptHash: await sha256Hex(canonicalJson(receipt)) };
}

// --- Local payment simulation, shaped like a Devnet jsonParsed transfer by a Solana Pay wallet ---
export interface SimOptions {
  amountUnits?: string;
  memo?: string;
  mint?: string;
  recipient?: string;
  reference?: string | null;
  tokenProgram?: string;
  failed?: boolean;
  slot?: number;
}

export function simulatePayment(order: Order, options: SimOptions = {}): ParsedTx {
  const payer = base58(randomBytes(32));
  const destination = base58(randomBytes(32));
  const source = base58(randomBytes(32));
  const mint = options.mint ?? order.mint;
  const program = options.tokenProgram ?? TOKEN_PROGRAM;
  const amount = options.amountUnits ?? order.amountUnits;
  const reference = options.reference === undefined ? order.reference : options.reference;
  const keys: AccountKey[] = [
    { pubkey: payer, signer: true, writable: true }, { pubkey: destination, signer: false, writable: true },
    { pubkey: source, signer: false, writable: true }, { pubkey: mint, signer: false, writable: false },
    ...(reference ? [{ pubkey: reference, signer: false, writable: false }] : []),
    { pubkey: MEMO_PROGRAM, signer: false, writable: false }, { pubkey: program, signer: false, writable: false },
  ];
  const balance = (accountIndex: number, owner: string, amountUnits: bigint): TokenBalance => ({
    accountIndex, mint, owner, programId: program, uiTokenAmount: { amount: amountUnits.toString(), decimals: USDC_DECIMALS } });
  const start = 20_000_000n;
  return {
    slot: options.slot ?? 0,
    blockTime: Math.floor(Date.now() / 1000),
    meta: {
      err: options.failed ? { InstructionError: [1, 'Custom'] } : null, innerInstructions: [],
      preTokenBalances: [balance(1, options.recipient ?? order.merchantWallet, 0n), balance(2, payer, start)],
      postTokenBalances: [balance(1, options.recipient ?? order.merchantWallet, BigInt(amount)), balance(2, payer, start - BigInt(amount))],
    },
    transaction: {
      signatures: [base58(randomBytes(64))],
      message: {
        accountKeys: keys,
        instructions: [
          { programId: MEMO_PROGRAM, program: 'spl-memo', parsed: options.memo ?? order.memo },
          { programId: program, program: program === TOKEN_PROGRAM ? 'spl-token' : 'spl-token-2022', parsed: {
            type: 'transferChecked', info: { source, destination, mint, multisigAuthority: payer,
              signers: reference ? [reference] : [], tokenAmount: { amount, decimals: USDC_DECIMALS } } } },
        ],
      },
    },
  };
}

/** Clone a transaction so a replay keeps the original signature. */
export const replay = (tx: ParsedTx): ParsedTx => structuredClone(tx);

// --- Real Devnet read path (Solana Pay reference lookup) ---
export type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

export interface OnChainResult {
  state: 'paid' | 'rejected' | 'pending';
  attempts: Verdict[];
  checkedSignatures: number;
}

/** Find transactions that mention the order's reference on Devnet and verify each, oldest first. */
export async function checkReferenceOnChain(order: Order, rpc: Rpc, ledger: Ledger = newLedger()): Promise<OnChainResult> {
  const signatures = await rpc('getSignaturesForAddress', [order.reference, { limit: 20, commitment: 'finalized' }]);
  if (!Array.isArray(signatures)) throw new Error('Devnet RPC returned no signature list.');
  const ordered = [...signatures as { signature: string; slot?: number }[]].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
  const attempts: Verdict[] = [];
  for (const { signature } of ordered) {
    const tx = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]) as ParsedTx | null;
    if (!tx || tx.transaction?.signatures?.[0] !== signature) {
      attempts.push({ ok: false, signature, slot: null, code: 'transaction_failed', detail: 'RPC가 이 서명의 트랜잭션 본문을 돌려주지 않았습니다.', checks: [] });
      continue;
    }
    const verdict = await verifyPayment(order, tx, ledger);
    attempts.push(verdict);
    if (verdict.ok) {
      ledger.usedSignatures.add(signature);
      ledger.paidOrders.add(order.orderNo);
    }
  }
  return { state: attempts.some(a => a.ok) ? 'paid' : attempts.length ? 'rejected' : 'pending', attempts, checkedSignatures: ordered.length };
}

/** Two real Devnet USDC payments recorded by DalloPay Solana Pay on 30 Nov 2026 (public data). */
export const RECORDED_DEVNET_PAYMENTS: { label: string; expect: 'paid' | 'rejected'; order: Order; signature: string }[] = [
  {
    label: '정상 결제 0.10 USDC', expect: 'paid',
    signature: 'Jij1o6YKqcPyc7Q2SvAw5ZT8GiybQed3joFLwzaGLJzTJwcqUAnXsFr5HckxJevGTwgzEeeoxC9EukGR4C9FAVZ',
    order: { orderNo: 'DP-20261130-2625', merchantWallet: DEMO_MERCHANT_WALLET, mint: USDC_DEVNET_MINT, amountUnits: '100000',
      reference: 'ErXnxivWjHNcQBSqUkXaKg6BrqCNvKToNJvNLjVZshin', memo: 'DalloPay:DP-20261130-2625' },
  },
  {
    label: '금액 부족 0.05 USDC (주문 0.10)', expect: 'rejected',
    signature: 'pwgzG8ExiA9veowbERUMfGEvd8h5LoCFfnpUac9xGo9ybXejvJBSxR7dXjraQZuB9ADM8DHmjatBR6r1ehVd9Ks',
    order: { orderNo: 'DP-20261130-13CE', merchantWallet: DEMO_MERCHANT_WALLET, mint: USDC_DEVNET_MINT, amountUnits: '100000',
      reference: '3enXFwYqKpmSSdAdbYPpf9Ns2HQV5mAC2zQDhXsk8xht', memo: 'DalloPay:DP-20261130-13CE' },
  },
];

export const explorerTx = (signature: string) => `https://explorer.solana.com/tx/${encodeURIComponent(signature)}?cluster=devnet`;
export const explorerAddress = (address: string) => `https://explorer.solana.com/address/${encodeURIComponent(address)}?cluster=devnet`;
