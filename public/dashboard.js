import { addBet, auditSimulation, commitPlan, executePlan, newMarket } from './judge-simulation.js';
import { formatDisplay } from './amount.js';
import { publicReader, runLiveAudit } from './judge/devnet-audit.js';
import { PRESETS, DEMO_KRW_PER_USDC, RECORDED_DEVNET_PAYMENTS, checkReferenceOnChain,
  checkoutMemo, createOrder, explorerAddress, explorerTx, formatFiat, newLedger, replay, settle, sha256Hex, simulatePayment,
  verifyPayment } from './merchant-checkout.js';
import { canonicalJson } from './canonical-json.js';
import { L, initLanguage, lang, onLanguage } from './i18n.js';

const el = id => document.getElementById(id);
const show = (id, visible) => { el(id).hidden = !visible; };
const text = (id, value) => { el(id).textContent = value; };
function node(tag, content, className) {
  const element = document.createElement(tag);
  element.textContent = content;
  if (className) element.className = className;
  return element;
}
const display = units => formatDisplay(units, 6);
function feedback(id, message, error = false) {
  text(id, message);
  el(id).dataset.kind = error ? 'error' : 'info';
}
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const pause = ms => new Promise(resolve => setTimeout(resolve, reduceMotion ? 0 : ms));
const shortKey = value => value.length > 18 ? value.slice(0, 8) + '…' + value.slice(-6) : value;
function link(label, href) {
  const a = node('a', label);
  a.href = href; a.target = '_blank'; a.rel = 'noopener';
  return a;
}

// --- English for the verifier's Korean check names and rejection details --------------------------
const CHECK_EN = { '서명 재사용 차단':'Signature reuse blocked', '트랜잭션 성공':'Transaction succeeded', 'Solana Pay reference':'Solana Pay reference',
  '가맹점 수취':'Merchant received', 'USDC 민트':'USDC mint', '정확한 금액':'Exact amount', 'Memo 해시':'Memo hash', 'Memo 일치':'Memo match',
  '주문당 1회 정산':'One settlement per order' };
const DETAIL_EN = {
  duplicate_signature: 'This signature already settled a payment.',
  transaction_failed: 'The transaction failed on chain or its body was unavailable.',
  reference_mismatch: 'The order reference is not a read-only key of the transaction.',
  no_transfer_found: 'No SPL Token or Token-2022 transfer was found.',
  recipient_mismatch: 'The receiving token account is not owned by the merchant wallet.',
  mint_mismatch: 'The token mint is not Devnet USDC.',
  memo_missing: 'The transaction does not carry exactly one Memo.',
  memo_mismatch: 'The Memo differs from the order.',
  memo_hash_mismatch: 'The on-chain Memo hash differs from the recomputed invoice hash.',
  already_paid: 'A second transfer to an order that is already paid. It is held for refund.',
};
const checkName = label => L(label, CHECK_EN[label] ?? label);
function rejectDetail(verdict) {
  if (lang() !== 'en') return verdict.detail;
  if (verdict.code === 'amount_mismatch') {
    const m = /기대 (\d+) base units .*실제 ([\d, ]+)/.exec(verdict.detail);
    return m ? 'Amount mismatch: expected ' + m[1] + ' base units, received ' + m[2].trim() + '.' : 'The amount differs from the order.';
  }
  return DETAIL_EN[verdict.code] ?? verdict.detail;
}

// --- Prediction market simulator (unchanged behaviour) ---------------------------------------------
let market, committed, payout, audit;
let pending = false;
function refreshSimulation() {
  show('create-box', !market);
  show('bet-box', Boolean(market && !committed));
  show('plan-box', Boolean(committed));
  show('settle', !payout);
  show('verify-receipt', Boolean(payout));
  show('reset', Boolean(market));
  show('sim-proof', Boolean(audit));
  text('market-status', audit ? (audit.verified ? L('로컬 검증 완료', 'Verified locally') : L('불일치', 'Mismatch')) : payout ? L('정산됨', 'Settled')
    : committed ? L('계획 커밋됨', 'Plan committed') : market ? L('열림', 'Open') : L('생성 전', 'Ready to create'));
  el('market-status').dataset.state = audit ? (audit.verified ? 'verified' : 'mismatch') : '';
  const positions = market?.positions ?? [];
  let yes = 0n, no = 0n;
  for (const p of positions) {
    if (p.side === 'YES') yes += BigInt(p.units);
    else no += BigInt(p.units);
  }
  const pool = yes + no;
  text('pool-total', display(pool));
  text('yes-total', display(yes));
  text('no-total', display(no));
  const yesWidth = pool ? Number(yes * 10000n / pool) / 100 : 0;
  el('yes-bar').style.width = yesWidth + '%';
  el('no-bar').style.width = (pool ? 100 - yesWidth : 0) + '%';
  el('pool-bar').setAttribute('aria-label', 'YES ' + display(yes) + ' · NO ' + display(no) + ' tUSDC');
  const entries = el('positions');
  entries.replaceChildren();
  if (!positions.length) entries.append(node('p', L('걸어 본 내역이 여기에 표시됩니다.', 'Your sample bets will appear here.'), 'muted'));
  text('position-label', payout ? L('실행된 지급', 'Executed payouts') : L('포지션', 'Positions') + (positions.length ? ' · ' + positions.length : ''));
  const rows = payout ? payout.transfers.map(t => [t.recipient, display(t.units) + ' tUSDC']) :
    positions.map(p => [p.wallet + ' · ' + p.side, display(p.units) + ' tUSDC']);
  for (const [label, amount] of rows) {
    const row = node('div', '', 'entry');
    row.append(node('span', label), node('strong', amount));
    entries.append(row);
  }
  for (const control of document.querySelectorAll('#simulation-view button, #simulation-view input, #simulation-view select')) control.disabled = pending;
  el('commit').disabled = pending || !positions.length;
  if (committed) {
    text('plan-hash', committed.hash);
    text('plan-state', payout
      ? L('시뮬레이션 사전 커밋 slot ' + committed.commitment.slot + ' · 지급 slot ' + payout.slot + '.', 'Simulated pre-commit at slot ' + committed.commitment.slot + ' · payouts at slot ' + payout.slot + '.')
      : L('결과 ' + committed.plan.outcome + ' · 시뮬레이션 slot ' + committed.commitment.slot + '에 사전 커밋.', 'Outcome ' + committed.plan.outcome + ' · pre-committed at simulated slot ' + committed.commitment.slot + '.'));
  }
  if (audit) {
    text('proof-title', audit.verified ? L('영수증 로컬 검증 완료', 'Receipt verified locally') : L('검증 불일치', 'Verification mismatch'));
    const labels = {
      rules: L('모든 베팅에서 지급 규칙 재계산', 'Payout rules recomputed from all bets'), hash: L('정규화한 계획 SHA-256', 'Canonical plan SHA-256'),
      precommit: L('지급 전 별도 사전 커밋', 'Separate pre-commit before payout'), memo: L('정산 Memo 일치', 'Settlement Memo matches'),
      transfers: L('모든 수령인과 base unit 금액 일치', 'Every recipient and base-unit amount matches') };
    el('proof-checks').replaceChildren(...Object.entries(audit.checks).map(([key, ok]) => {
      const item = node('li', labels[key]);
      item.dataset.state = ok ? 'ok' : 'rejected';
      return item;
    }));
    text('proof-json', JSON.stringify({ plan: committed.plan, hash: committed.hash, simulatedPrecommit: committed.commitment, simulatedSettlement: payout }, null, 2));
  }
}

el('create').addEventListener('click', () => {
  market = newMarket();
  refreshSimulation();
  feedback('sim-feedback', L('시장이 열렸습니다. 샘플 베팅으로 풀을 채우세요.', 'Market opened. Place a sample bet to fund the pool.'));
});
el('bet-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!market || committed || pending) return;
  try {
    const side = event.submitter?.value ?? 'YES';
    const trader = el('trader');
    market = addBet(market, trader.value, side, el('amount').value);
    feedback('sim-feedback', L(trader.value + '이(가) ' + side + '에 걸었습니다. 더 걸거나 결과를 사전 커밋하세요.', trader.value + ' placed a ' + side + ' bet. Add another or pre-commit the outcome.'));
    trader.selectedIndex = (trader.selectedIndex + 1) % trader.options.length;
    refreshSimulation();
  } catch (error) { feedback('sim-feedback', error.message, true); }
});
async function runSimulation(action) {
  if (pending) return;
  pending = true;
  refreshSimulation();
  try { await action(); }
  catch (error) { feedback('sim-feedback', error.message, true); }
  finally { pending = false; refreshSimulation(); }
}
el('commit').addEventListener('click', () => runSimulation(async () => {
  committed = await commitPlan(market, el('outcome').value);
  feedback('sim-feedback', L('시뮬레이션 장부에 Memo만 담은 사전 커밋이 기록되었습니다.', 'The simulated ledger now holds a memo-only pre-commit.'));
}));
el('settle').addEventListener('click', () => runSimulation(async () => {
  payout = await executePlan(committed);
  feedback('sim-feedback', L('시뮬레이션 지급이 기록되었습니다. 영수증을 재계산해 모든 전송을 비교하세요.', 'Simulated payouts recorded. Recompute the receipt and compare every transfer.'));
}));
el('verify-receipt').addEventListener('click', () => runSimulation(async () => {
  audit = await auditSimulation(market, committed, payout);
  feedback('sim-feedback', audit.verified ? L('시뮬레이션 영수증 검사 5개를 모두 통과했습니다.', 'All five simulated receipt checks passed.')
    : L('영수증이 검증을 통과하지 못했습니다.', 'The receipt failed verification.'), !audit.verified);
}));
el('reset').addEventListener('click', () => {
  market = committed = payout = audit = undefined;
  el('bet-form').reset();
  el('outcome').selectedIndex = 0;
  feedback('sim-feedback', '');
  refreshSimulation();
  el('create').focus();
});

// --- Live Devnet audit of the archived market receipt -----------------------------------------------
let evidence, evidenceLoad, running = false, lastAudit;
const stateLabel = state => ({ verified: L('검증됨', 'Verified'), mismatch: L('불일치', 'Mismatch'), unavailable: L('연결 불가', 'Unavailable'),
  pending: L('확인 중…', 'Checking…'), unchecked: L('확인 전', 'Unchecked') })[state];
function rowsFromReceipt() {
  if (!evidence) return [];
  return [...evidence.deposits.map(d => ({ signature:d.signature, kind:'deposit' })),
    ...evidence.settlementTransactions.map(s => ({ signature:s.signature, kind:'settlement' }))];
}
function renderTransactions(results = [], state = 'unchecked') {
  const list = el('tx-list');
  const rows = rowsFromReceipt();
  if (!rows.length) {
    list.replaceChildren(node('p', L('영수증 데이터를 불러오지 못했습니다.', 'Receipt data unavailable.'), 'muted'));
    return;
  }
  list.replaceChildren(...rows.map((row, i) => {
    const result = results.find(r => r.signature === row.signature);
    const status = result?.status ?? state;
    const entry = node('div', '', 'tx-row');
    const sig = row.signature;
    const tx = link(sig.slice(0, 12) + '…' + sig.slice(-10), 'https://explorer.solana.com/tx/' + encodeURIComponent(sig) + '?cluster=devnet');
    tx.title = sig;
    const badge = node('span', stateLabel(status), 'status');
    badge.dataset.state = status;
    entry.append(node('strong', row.kind === 'deposit' ? L('입금 ', 'Deposit ') + (i + 1) : L('정산', 'Settlement')), tx, badge);
    if (result) entry.append(node('small', (result.slot ? 'Slot ' + result.slot + ' · ' : '') + result.detail));
    return entry;
  }));
}
async function loadEvidence() {
  if (evidence) return evidence;
  if (evidenceLoad) return evidenceLoad;
  evidenceLoad = (async () => {
    const response = await fetch('./devnet-receipt.json', { cache:'no-store' });
    if (!response.ok) throw new Error(L('보관된 영수증을 불러오지 못했습니다.', 'The archived receipt could not be loaded.'));
    const received = await response.json();
    if (!Array.isArray(received.deposits) || !Array.isArray(received.settlementTransactions)) throw new Error(L('보관된 거래 목록을 읽을 수 없습니다.', 'The archived transaction index is unavailable.'));
    evidence = received;
    renderTransactions();
    return received;
  })();
  try { return await evidenceLoad; } finally { evidenceLoad = undefined; }
}
function setLiveState(state) {
  text('live-status', stateLabel(state));
  el('live-status').dataset.state = state;
}
el('run-audit').addEventListener('click', async () => {
  if (running) return;
  running = true;
  el('run-audit').disabled = true;
  setLiveState('pending');
  feedback('live-feedback', L('Devnet genesis hash와 확정된 거래를 조회하는 중…', 'Querying the Devnet genesis hash and finalized transactions…'));
  show('audit-detail', false);
  try {
    const document = await loadEvidence();
    renderTransactions([], 'pending');
    const result = lastAudit = await runLiveAudit(document);
    setLiveState(result.status);
    // A global mismatch or RPC outage prevents the individual checks from running.
    renderTransactions(result.transactions, 'unchecked');
    feedback('live-feedback', result.message + ' ' + L('확인 시각 ', 'Checked ') + new Date(result.checkedAt).toLocaleTimeString(lang() === 'en' ? 'en-US' : 'ko-KR') + '.', result.status !== 'verified');
    show('audit-detail', Boolean(result.planHash));
    text('audit-hash', result.planHash ?? 'Unavailable');
    text('audit-memo', result.memo ?? L('이번 확인에서 일치하는 정산 Memo를 관측하지 못했습니다.', 'No matching settlement Memo observed in this check.'));
  } catch (error) {
    setLiveState('unavailable');
    renderTransactions();
    feedback('live-feedback', error.message + ' ' + L('다시 시도하세요.', 'Retry the live check.'), true);
  } finally {
    running = false;
    el('run-audit').disabled = false;
  }
});
function changeMode() {
  const live = location.hash === '#audit';
  show('simulation-view', !live);
  show('audit-view', live);
  for (const [id, active] of [['audit-tab', live], ['sim-tab', !live]]) {
    if (active) el(id).setAttribute('aria-current','page');
    else el(id).removeAttribute('aria-current');
  }
  if (live && !evidence) loadEvidence().catch(error => {
    if (!running) {
      feedback('live-feedback', error.message, true);
      setLiveState('unavailable');
      renderTransactions();
    }
  });
}

// --- Demo tabs ------------------------------------------------------------------------------------
const TABS = ['checkout', 'attacks', 'devnet', 'verify'];
function selectTab(name, focus = false) {
  for (const id of TABS) {
    const tab = el('tab-' + id);
    const on = id === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    el('panel-' + id).hidden = !on;
    if (on && focus) tab.focus();
  }
}
for (const id of TABS) el('tab-' + id).addEventListener('click', () => {
  selectTab(id);
  history.replaceState(null, '', '#' + id);
});
el('tab-checkout').parentElement.addEventListener('keydown', event => {
  const at = TABS.findIndex(id => el('tab-' + id) === document.activeElement);
  if (at < 0) return;
  const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  selectTab(TABS[(next + TABS.length) % TABS.length], true);
});
function bringDemo() {
  el('demo-heading').parentElement.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
}
function routeHash() {
  const name = location.hash.slice(1);
  if (TABS.includes(name)) { selectTab(name); bringDemo(); }
  changeMode();
}
window.addEventListener('hashchange', routeHash);

// --- Busan merchant one-click checkout ------------------------------------------------------------
let checkoutBusy = false, currentOrder, measuredMs;
function setBusy(busy) {
  checkoutBusy = busy;
  for (const button of document.querySelectorAll('.demo button:not([role=tab]):not(.copy), #hero-cta')) button.disabled = busy;
}
function resetCheckout() {
  show('checkout-result', true);
  show('receipt-card', false);
  el('checkout-steps').replaceChildren();
  el('verify-log').replaceChildren();
  text('log-summary', '');
  feedback('checkout-feedback', '');
}
function step(list, title, detail, state = 'done') {
  const item = node('li', '', 'step');
  item.dataset.state = state;
  item.append(node('strong', title), node('span', detail));
  el(list).append(item);
  return item;
}
function logVerdict(title, verdict, extra) {
  const row = node('li', '', 'log-row');
  row.dataset.state = verdict.ok ? 'ok' : 'rejected';
  const badge = node('span', verdict.ok ? L('승인', 'Accepted') : L('거절 · ', 'Rejected · ') + verdict.code, 'code');
  const body = node('div', '');
  body.append(node('strong', title), node('small', verdict.ok
    ? L(verdict.checks.length + '개 검증 통과 · ', verdict.checks.length + ' checks passed · ') + verdict.checks.map(c => checkName(c.label)).join(' · ')
    : rejectDetail(verdict)));
  if (extra) body.append(extra);
  row.append(badge, body);
  el('verify-log').append(row);
  const rows = [...el('verify-log').children];
  const ok = rows.filter(r => r.dataset.state === 'ok').length;
  text('log-summary', L('승인 ' + ok + ' · 거절 ' + (rows.length - ok), ok + ' accepted · ' + (rows.length - ok) + ' rejected'));
}
function renderReceipt(receipt, receiptHash, note) {
  const props = el('receipt-props');
  props.replaceChildren();
  const rows = [
    [L('영수증 번호', 'Receipt'), receipt.receiptNo], [L('주문번호', 'Order'), receipt.orderNo], [L('가맹점', 'Merchant'), receipt.merchant], [L('품목', 'Item'), receipt.item],
    [L('결제 금액', 'Price'), receipt.fiat + (receipt.krwPerUsdc ? ' (1 USDC = ' + receipt.krwPerUsdc.toLocaleString('ko-KR') + L('원)', ' KRW)') : ' (USD 1:1)')],
    [L('정산 금액', 'Settled'), receipt.amountDisplay + ' USDC · ' + receipt.amountUnits + ' base units'],
    [L('USDC 민트', 'USDC mint'), link(shortKey(receipt.mint) + ' ↗', explorerAddress(receipt.mint))],
    [L('가맹점 지갑', 'Merchant wallet'), link(shortKey(receipt.merchantWallet) + ' ↗', explorerAddress(receipt.merchantWallet))],
    ['reference', shortKey(receipt.reference)], [L('서명', 'Signature'), shortKey(receipt.signature) + L(' (시뮬레이션)', ' (simulated)')],
    [L('온체인 Memo', 'On-chain Memo'), receipt.memo], [L('영수증 SHA-256', 'Receipt SHA-256'), receiptHash],
  ];
  for (const [label, value] of rows) {
    const row = node('div', '');
    const dd = node('dd', typeof value === 'string' ? value : '');
    if (typeof value !== 'string') dd.append(value);
    row.append(node('dt', label), dd);
    props.append(row);
  }
  text('receipt-note', note);
  show('receipt-card', true);
}
function renderMeasure() {
  if (measuredMs === undefined) return;
  const value = measuredMs < 1 ? '<1' : String(Math.round(measuredMs));
  for (const id of ['kpi-ms', 'kpi-ms-unit', 'kpi-ms-note']) el(id).removeAttribute('data-i18n');
  text('kpi-ms', value);
  text('kpi-ms-unit', 'ms');
  text('kpi-ms-note', L('방금 8개 항목 검증 실측 (해시 재계산 포함)', 'Measured just now: 8 checks, hash included'));
}

/** Tell the Busan flow cards (trust.js) which stage the one-click checkout reached. */
const emit = (stage, detail = {}) => document.dispatchEvent(new CustomEvent('dallo:checkout', { detail: { stage, ...detail } }));

async function runPreset(id) {
  const preset = PRESETS[id];
  resetCheckout();
  const ledger = newLedger();
  const order = currentOrder = await createOrder(preset);
  emit('start', { preset: id, order });
  const fx = preset.currency === 'KRW'
    ? formatFiat('KRW', preset.fiatMinor) + ' ÷ ' + DEMO_KRW_PER_USDC.toLocaleString('ko-KR') + L('원/USDC (고정 데모 환율)', ' KRW/USDC (fixed demo rate)')
    : formatFiat('USD', preset.fiatMinor) + ' → USDC 1:1';
  step('checkout-steps', L('견적', 'Quote'), fx + ' = ' + display(order.amountUnits) + ' USDC · ' + order.amountUnits + ' base units');
  await pause(300);
  step('checkout-steps', L('Solana Pay 요청 생성', 'Solana Pay request'), 'reference ' + shortKey(order.reference) + ' · Memo ' + order.memo.slice(0, 40) + '…');
  text('pay-url', order.payUrl);
  await pause(300);
  const honest = simulatePayment(order, { slot: 1 });
  emit('paid', { signature: honest.transaction.signatures[0] });
  step('checkout-steps', L('지갑 결제 (시뮬레이션)', 'Wallet payment (simulated)'), 'Memo + USDC transferChecked · ' + L('서명 ', 'signature ') + shortKey(honest.transaction.signatures[0]));
  await pause(300);
  const started = performance.now();
  const verdict = await verifyPayment(order, honest, ledger);
  measuredMs = performance.now() - started;
  renderMeasure();
  step('checkout-steps', L('온체인 규칙 검증', 'On-chain rule checks'), verdict.ok
    ? L(verdict.checks.length + '개 항목 통과 · ', verdict.checks.length + ' checks passed · ') + (measuredMs < 1 ? '<1' : Math.round(measuredMs)) + ' ms'
    : rejectDetail(verdict), verdict.ok ? 'done' : 'failed');
  logVerdict(L('정상 결제 · ', 'Honest payment · ') + display(order.amountUnits) + ' USDC', verdict);
  if (!verdict.ok) throw new Error(L('정상 결제가 거절되었습니다: ', 'The honest payment was rejected: ') + rejectDetail(verdict));
  emit('verified', { checks: verdict.checks.length });
  await pause(300);
  const { receipt, receiptHash } = await settle(order, verdict, ledger, 'simulated');
  emit('receipt', { receipt, receiptHash });
  step('checkout-steps', L('결제 완료 · 영수증 발급', 'Paid · receipt issued'), receipt.receiptNo + ' · SHA-256 ' + receiptHash.slice(0, 16) + '…');
  renderReceipt(receipt, receiptHash, L('시뮬레이션 서명은 체인에 없으므로 거래 Explorer 링크를 만들지 않습니다. 민트와 가맹점 지갑은 실제 Devnet 주소입니다.',
    'A simulated signature is not on chain, so it gets no transaction link. The mint and merchant wallet are real Devnet addresses.'));

  const attacks = await attackTransactions(order, honest, preset);
  for (const attack of attacks) {
    await pause(200);
    const result = await verifyPayment(order, attack.tx, ledger);
    logVerdict(attack.title(), result);
    if (result.ok) throw new Error(L('공격 시나리오가 승인되었습니다: ', 'An attack was accepted: ') + attack.title());
  }
  text('checkout-json', JSON.stringify({ invoice: order.invoice, invoiceHash: order.invoiceHash, memo: order.memo, receipt, receiptHash }, null, 2));
  feedback('checkout-feedback', L(receipt.receiptNo + ' 발급 완료. 정상 결제 1건만 승인되고 중복·금액 불일치·Memo 변조 4건은 자동 거절되었습니다.',
    receipt.receiptNo + ' issued. Only the honest payment was accepted; the replay, double payment, short payment and edited Memo were rejected.'));
}

/** The four attacks against an order whose honest payment already settled. */
async function attackTransactions(order, honest, preset) {
  const forgedHash = await sha256Hex(canonicalJson({ ...order.invoice, fiatMinor: Math.round(preset.fiatMinor / 2) }));
  return [
    { id: 'replay', code: 'duplicate_signature', title: () => L('같은 서명 재제출 (리플레이)', 'Same signature resubmitted (replay)'), tx: replay(honest) },
    { id: 'second', code: 'already_paid', title: () => L('결제 완료 후 두 번째 송금 (중복 결제)', 'Second transfer after payment (double payment)'), tx: simulatePayment(order, { slot: 2 }) },
    { id: 'short', code: 'amount_mismatch', title: () => L('1 base unit 부족 송금', 'One base unit short'), tx: simulatePayment(order, { slot: 3, amountUnits: String(BigInt(order.amountUnits) - 1n) }) },
    { id: 'memo', code: 'memo_hash_mismatch', title: () => L('인보이스 금액을 절반으로 바꾼 Memo 해시', 'Memo hash of an invoice at half price'), tx: simulatePayment(order, { slot: 4, memo: checkoutMemo(order.orderNo, forgedHash) }) },
  ];
}

// --- Attack simulator ------------------------------------------------------------------------------
let attackCtx;
async function attackContext(fresh = false) {
  if (attackCtx && !fresh) return attackCtx;
  const preset = PRESETS['busan-cafe'];
  const ledger = newLedger();
  const order = await createOrder(preset);
  const honest = simulatePayment(order, { slot: 1 });
  const verdict = await verifyPayment(order, honest, ledger);
  if (!verdict.ok) throw new Error(rejectDetail(verdict));
  await settle(order, verdict, ledger, 'simulated');
  attackCtx = { order, ledger, attacks: await attackTransactions(order, honest, preset) };
  return attackCtx;
}
async function runAttack(id) {
  const ctx = await attackContext();
  const attack = ctx.attacks.find(a => a.id === id);
  const row = document.querySelector('[data-attack="' + id + '"]');
  const out = row.querySelector('.verdict');
  out.dataset.state = 'pending';
  out.textContent = L('검증 중…', 'Checking…');
  await pause(240);
  const result = await verifyPayment(ctx.order, attack.tx, ctx.ledger);
  const blocked = !result.ok && result.code === attack.code;
  out.dataset.state = blocked ? 'blocked' : 'failed';
  out.textContent = result.ok ? L('승인됨 · 차단 실패', 'Accepted · not blocked') : L('차단 · ', 'Blocked · ') + result.code;
  out.title = result.ok ? '' : rejectDetail(result);
  row.dataset.state = out.dataset.state;
  return blocked;
}
for (const row of document.querySelectorAll('[data-attack]')) {
  row.querySelector('button').addEventListener('click', () => guarded('attack-feedback', async () => {
    const blocked = await runAttack(row.dataset.attack);
    feedback('attack-feedback', blocked ? L('정해진 코드로 거절되었습니다. 이 거래로는 영수증이 발급되지 않습니다.', 'Rejected with its expected code. No receipt is issued for this transaction.')
      : L('예상과 다른 결과입니다.', 'Unexpected result.'), !blocked);
  }));
}
el('attack-all').addEventListener('click', () => guarded('attack-feedback', async () => {
  await attackContext(true);
  for (const row of document.querySelectorAll('[data-attack] .verdict')) { row.textContent = ''; row.dataset.state = ''; }
  let blocked = 0;
  for (const row of document.querySelectorAll('[data-attack]')) if (await runAttack(row.dataset.attack)) blocked++;
  feedback('attack-feedback', L('공격 ' + blocked + '/4 차단. 정상 결제 1건만 정산되었고, 공격 트랜잭션은 영수증을 받지 못했습니다.',
    blocked + ' of 4 attacks blocked. Only the honest payment settled; no attack transaction received a receipt.'), blocked !== 4);
}));

// --- Real Devnet re-check ----------------------------------------------------------------------------
const onchainResults = new Map();
function renderOnchain() {
  el('onchain-list').replaceChildren(...RECORDED_DEVNET_PAYMENTS.map(recorded => {
    const result = onchainResults.get(recorded.signature);
    const item = node('li', '');
    const head = node('div', '', 'onchain-head');
    head.append(node('strong', recorded.expect === 'paid' ? L('정상 결제 0.10 USDC', 'Payment of 0.10 USDC') : L('금액 부족 0.05 USDC (주문 0.10)', 'Short payment of 0.05 USDC (order 0.10)')),
      node('span', L('기대 ', 'Expected ') + (recorded.expect === 'paid' ? L('승인', 'accept') : L('거절', 'reject')), 'muted'));
    const badge = node('span', '', 'status');
    if (result) {
      badge.dataset.state = result.matched ? 'verified' : 'mismatch';
      badge.textContent = (result.ok ? L('승인', 'Accepted') : L('거절 · ', 'Rejected · ') + result.code);
    } else {
      badge.textContent = L('확인 전', 'Unchecked');
    }
    head.append(badge);
    const meta = node('p', '', 'onchain-meta');
    meta.append(node('code', recorded.order.orderNo), ' · ', 'slot ' + (result?.slot ?? '—') + ' · ',
      link(L('Solana Explorer에서 보기 ↗', 'View on Solana Explorer ↗'), explorerTx(recorded.signature)));
    item.append(head, meta, node('code', recorded.signature, 'hash'));
    if (result) item.append(node('small', result.detail));
    return item;
  }));
}
async function runDevnetRecheck() {
  el('devnet-steps').replaceChildren();
  show('devnet-steps', true);
  feedback('devnet-feedback', '');
  const rpc = publicReader(fetch);
  const genesis = step('devnet-steps', L('Devnet RPC 연결', 'Devnet RPC'), L('공식 Devnet RPC(실패 시 Tatum)에 연결하고 genesis hash를 확인합니다…', 'Connecting to the official Devnet RPC (Tatum as fallback) and checking the genesis hash…'), 'pending');
  let ok = 0;
  for (const recorded of RECORDED_DEVNET_PAYMENTS) {
    const result = await checkReferenceOnChain(recorded.order, rpc);
    genesis.dataset.state = 'done';
    genesis.lastChild.textContent = L('genesis hash 확인 · ', 'Genesis hash confirmed · ') + 'getSignaturesForAddress(reference) → getTransaction(finalized)';
    const attempt = result.attempts.find(a => a.signature === recorded.signature);
    if (!attempt) throw new Error(recorded.order.orderNo + L('의 reference에서 기록된 서명을 찾지 못했습니다.', ': the recorded signature was not found under its reference.'));
    const matched = attempt.ok === (recorded.expect === 'paid');
    onchainResults.set(recorded.signature, { ok: attempt.ok, code: attempt.code, slot: attempt.slot, matched,
      detail: attempt.ok ? L(attempt.checks.length + '개 검증 통과 · ', attempt.checks.length + ' checks passed · ') + attempt.checks.map(c => checkName(c.label)).join(' · ') : rejectDetail(attempt) });
    renderOnchain();
    if (matched) ok++;
  }
  const all = ok === RECORDED_DEVNET_PAYMENTS.length;
  feedback('devnet-feedback', all ? L('실제 Devnet 거래 2건을 다시 읽었습니다. 0.10 USDC 결제는 승인, 0.05 USDC 부족 결제는 amount_mismatch로 거절되었습니다.',
    'Both real Devnet transactions were re-read. The 0.10 USDC payment was accepted and the 0.05 USDC short payment was rejected with amount_mismatch.')
    : L('기록과 다른 결과가 나왔습니다.', 'A result differs from the record.'), !all);
}
async function runLookup() {
  if (!currentOrder) return;
  const result = await checkReferenceOnChain(currentOrder, publicReader(fetch));
  if (result.state === 'pending') {
    feedback('checkout-feedback', L('Devnet에서 reference ' + shortKey(currentOrder.reference) + '를 포함한 거래가 아직 없습니다. 지갑 결제 후 다시 조회하세요.',
      'No Devnet transaction carries reference ' + shortKey(currentOrder.reference) + ' yet. Pay with a wallet, then look again.'));
    return;
  }
  for (const attempt of result.attempts) {
    const explorer = node('small', '');
    explorer.append(link(L('Solana Explorer에서 보기 ↗', 'View on Solana Explorer ↗'), explorerTx(attempt.signature)));
    logVerdict(L('실제 Devnet 지갑 결제 · ', 'Real Devnet wallet payment · ') + currentOrder.orderNo, attempt, explorer);
  }
  feedback('checkout-feedback', result.state === 'paid' ? L('Devnet에서 이 주문의 결제를 확인했습니다.', 'The payment for this order was found on Devnet.')
    : L('Devnet 거래가 있지만 검증 규칙을 통과하지 못했습니다.', 'A Devnet transaction exists but did not pass the checks.'), result.state !== 'paid');
}

async function guarded(feedbackId, action) {
  if (checkoutBusy) return;
  setBusy(true);
  try { await action(); }
  catch (error) {
    emit('error');
    feedback(feedbackId, (error?.message ?? String(error)) + L(' 다시 시도하세요.', ' Please try again.'), true);
  }
  finally { setBusy(false); }
}
for (const button of document.querySelectorAll('[data-preset]')) {
  button.addEventListener('click', () => guarded('checkout-feedback', () => runPreset(button.dataset.preset)));
}
el('devnet-recheck').addEventListener('click', () => guarded('devnet-feedback', runDevnetRecheck));
el('lookup-reference').addEventListener('click', () => guarded('checkout-feedback', runLookup));
el('hero-cta').addEventListener('click', () => {
  selectTab('checkout');
  history.replaceState(null, '', '#checkout');
  bringDemo();
  guarded('checkout-feedback', () => runPreset('busan-cafe'));
});

// --- Copy buttons ------------------------------------------------------------------------------------
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const source = el(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = L('복사됨', 'Copied');
    } catch {
      getSelection().selectAllChildren(source);
      button.textContent = L('선택됨 · Ctrl+C', 'Selected · Ctrl+C');
    }
    setTimeout(() => { button.textContent = L('복사', 'Copy'); }, 1800);
  });
}

initLanguage();
onLanguage(() => {
  refreshSimulation();
  renderOnchain();
  renderMeasure();
  if (evidence) renderTransactions(lastAudit?.transactions ?? [], 'unchecked');
  if (el('live-status').dataset.state) setLiveState(el('live-status').dataset.state);
});
setLiveState('unchecked');
renderOnchain();
routeHash();
refreshSimulation();
