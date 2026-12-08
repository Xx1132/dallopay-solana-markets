// Korean is written in the page itself; this file holds the English for every [data-i18n] key.
// The Korean is read from the page once, so the two cannot drift by a missed copy.
const EN = {
  source: 'Source code',
  trustAria: 'Operating status',
  b1: 'Korea financial regulatory sandbox consulting completed (#1182)',
  b1t: 'Record of the in-person consulting at a fintech lab · pre-consulting, not a sandbox designation',
  b2wait: 'Checking the live catalog…',
  fH: 'How a USDC payment becomes a KRW receipt', fWait: 'Waiting',
  c0: 'One line: verify the Devnet transactions and Memo hashes (no install, Node 18+)',
  scN: 'Read-only: it calls only getGenesisHash and getTransaction. The DPAY1 line recomputes the hash of a public sample invoice; no DPAY1 payment is recorded on Devnet yet. Check one you paid yourself with --dpay1 <signature> --invoice <file>.',
  h1a: 'Only payments the chain confirms', h1b: 'become receipts',
  s1t: 'B2B invoices', s1: 'Invoices are paid in Devnet USDC and a receipt is issued only after the chain itself is checked.',
  s2t: 'KRW prices', s2: 'A ₩4,500 café price becomes a Solana Pay request, matched down to one base unit.',
  s3t: 'Payments by AI agents', s3: 'Replays, double payments, short payments and edited Memos are rejected by rule.',
  cta: 'Run a sample payment', cta2: 'Verify it yourself',
  railCap: 'The path of one payment',
  r1: 'Quote', r2: 'Solana Pay request', r3: 'Wallet payment', r4: '8 on-chain checks',
  r4s: 'Mint · recipient · amount · Memo hash · single settlement', r5: 'Receipt issued', r6: 'Rejection codes',
  kpiAria: 'Key figures',
  k1: 'Real Devnet payments verified', k1u: '', k1s: '1 accepted · 1 rejected, re-read from RPC',
  k2: 'Rejection rules', k2u: '', k2s: 'Replay · double payment · amount · Memo',
  k3: 'Token programs', k3s: 'transferChecked verified on both programs',
  k4: 'Memo hash check', k4u: 's', k4s: 'Invoice SHA-256 recomputed in your browser',
  demoH: 'Live demo',
  t1: 'Sample payment', t2: 'Rejected cases', t3: 'Devnet transactions', t4: 'Verify yourself',
  p1h: 'From quote to receipt',
  p1p: 'KRW or USD price → Solana Pay USDC request → reference check → Memo hash check → receipt, followed by four faulty payments to the same order being rejected. It is a simulation in your browser, so no wallet or token is needed.',
  pre1: 'Café ₩4,500', pre2: 'B2B invoice $120',
  rcpt: 'Receipt', paid: 'Paid', logH: 'Automatic verification log',
  detailsS: 'Solana Pay link · invoice · receipt JSON', payReq: 'Solana Pay transfer request',
  lookup: 'Look up this reference on Devnet',
  lookupNote: 'Pay the link above with a real Devnet wallet, then press this to find it over RPC and check it by the same rules.',
  p2h: 'Four faulty payments',
  p2p: 'One honest payment settles a café order first. Each faulty transaction then targets the same order and must be rejected with its own code.',
  attackAll: 'Run all four', run: 'Run',
  a1: 'Resubmit the same signature', a1s: 'Sends the already settled transaction again (replay).',
  a2: 'Second transfer after payment', a2s: 'Sends the exact amount again to the same order (double payment).',
  a3: 'One base unit short', a3s: 'Sends 3.214285 USDC, 0.000001 USDC less than the order.',
  a4: 'Edited Memo hash', a4s: 'Puts the hash of an invoice with half the price into the Memo.',
  p3h: 'Re-read two Devnet transactions',
  p3p: 'Your browser checks the Solana Devnet genesis hash, reads each transaction itself with getSignaturesForAddress(reference) → getTransaction(finalized) and judges it by the same rules.',
  recheck: 'Re-check over Devnet RPC',
  p3n: 'DalloPay Solana Pay made both transactions in Devnet USDC on 30 Nov 2026. Their Memo predates DPAY1, so they are checked by exact Memo text instead of a hash.',
  p4h: 'Commands to check it yourself',
  p4p: 'These commands read this demo and Solana Devnet directly.',
  c1: 'The live demo answers', c2: 'Read the accepted 0.10 USDC payment from Devnet',
  c3: 'Run every verification-rule test', c4: 'Re-verify the published Devnet settlement receipt',
  copy: 'Copy', expect: 'Expected', c4e: 'verified',
  mH: 'Prediction market settlement',
  mP: 'Split a YES/NO market pool among the winners and trace every base unit to its receipt.',
  simTab: 'Simulation', auditTab: 'Devnet receipt audit',
  mkt: 'Market', mQ: 'Will the sample market resolve YES?',
  mCreate: 'Open the market, bet YES or NO, choose the outcome and settle. Refreshing this tab clears its ledger.',
  create: 'Create sample market', acct: 'Sample account', stake: 'Stake in tUSDC', outcome: 'Resolved outcome',
  commit: 'Pre-commit plan', settle: 'Settle payouts', verifyR: 'Verify SHA-256 receipt', reset: 'Start a new market',
  pool: 'Pool ledger', testToken: 'Test token', feeL: 'Settlement fee', feeV: '2% of the losing pool',
  inspect: 'Inspect plan and ledger entries',
  archived: 'Archived evidence', aH: 'Market settlement receipt', recorded: 'Recorded', sslot: 'Settlement slot', token: 'Token',
  prior: 'Prior plan commitment', priorV: 'Unavailable in this historical receipt',
  aP: 'The original payout Memo commits to the plan in the settlement transaction. New settlements record a separate Memo before payouts.',
  runAudit: 'Verify 4 transactions', aPay: 'Archived payouts', yesWon: 'YES won',
  aNote: 'These amounts come from the saved receipt. Run the verifier to compare them with the chain.',
  txH: 'Transaction checks', rh: 'Recomputed plan SHA-256', om: 'Observed settlement Memo',
  foot: 'Fixed demo rate 1 USDC = ₩1,400 (not a live quote) · the sample payments and rejected cases run in your browser and move no funds · merchant names are fictional · the real chain records are in ③ Devnet transactions, with Solana Explorer links · all assets are Devnet test funds; mainnet payments are not verified.',
  fontL: 'Font licence',
};

const KO = {};
const listeners = new Set();
let current = 'ko';

function readKorean() {
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.dataset.i18n;
    if (!(key in KO)) KO[key] = node.textContent;
  }
  for (const node of document.querySelectorAll('[data-i18n-aria]')) {
    const key = node.dataset.i18nAria;
    if (!(key in KO)) KO[key] = node.getAttribute('aria-label') ?? '';
  }
  for (const node of document.querySelectorAll('[data-i18n-title]')) {
    const key = node.dataset.i18nTitle;
    if (!(key in KO)) KO[key] = node.getAttribute('title') ?? '';
  }
}

export const lang = () => current;
/** Pick the Korean or English text for a line the script writes. */
export const L = (ko, en) => (current === 'en' ? en : ko);
export const onLanguage = fn => listeners.add(fn);

export function setLanguage(next, remember = true) {
  current = next === 'en' ? 'en' : 'ko';
  const dict = current === 'en' ? EN : KO;
  document.documentElement.lang = current;
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const value = dict[node.dataset.i18n];
    if (value !== undefined) node.textContent = value;
  }
  for (const node of document.querySelectorAll('[data-i18n-aria]')) {
    const value = dict[node.dataset.i18nAria];
    if (value !== undefined) node.setAttribute('aria-label', value);
  }
  for (const node of document.querySelectorAll('[data-i18n-title]')) {
    const value = dict[node.dataset.i18nTitle];
    if (value !== undefined) node.setAttribute('title', value);
  }
  for (const button of document.querySelectorAll('[data-lang]')) {
    button.setAttribute('aria-pressed', String(button.dataset.lang === current));
  }
  document.title = current === 'en' ? 'DalloPay · On-chain verified payments' : 'DalloPay · 온체인 검증 결제 데모';
  if (remember) { try { localStorage.setItem('dallopay.lang', current); } catch { /* private mode */ } }
  for (const fn of listeners) fn(current);
}

export function initLanguage() {
  readKorean();
  let start = 'ko';
  const asked = new URLSearchParams(location.search).get('lang');
  let saved = null;
  try { saved = localStorage.getItem('dallopay.lang'); } catch { /* private mode */ }
  if (asked === 'en' || asked === 'ko') start = asked;
  else if (saved === 'en' || saved === 'ko') start = saved;
  for (const button of document.querySelectorAll('[data-lang]')) {
    button.addEventListener('click', () => setLanguage(button.dataset.lang));
  }
  setLanguage(start, false);
}
