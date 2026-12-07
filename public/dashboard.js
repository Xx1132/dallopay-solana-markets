import { addBet, auditSimulation, commitPlan, executePlan, newMarket } from './judge-simulation.js';
import { formatDisplay } from './amount.js';
import { publicReader, runLiveAudit } from './judge/devnet-audit.js';
import { PRESETS, DEMO_KRW_PER_USDC, RECORDED_DEVNET_PAYMENTS, checkReferenceOnChain,
  checkoutMemo, createOrder, explorerAddress, explorerTx, formatFiat, newLedger, replay, settle, sha256Hex, simulatePayment,
  verifyPayment } from './merchant-checkout.js';
import { canonicalJson } from './canonical-json.js';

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

let market, committed, payout, audit;
let pending = false;
function refreshSimulation() {
  show('create-box', !market);
  show('bet-box', Boolean(market && !committed));
  show('plan-box', Boolean(committed));
  show('settle', !payout);
  show('verify', Boolean(payout));
  show('reset', Boolean(market));
  show('sim-proof', Boolean(audit));
  text('market-status', audit ? (audit.verified ? 'Verified locally' : 'Mismatch') : payout ? 'Settled' : committed ? 'Plan committed' : market ? 'Open' : 'Ready to create');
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
  el('pool-bar').setAttribute('aria-label', 'YES ' + display(yes) + ' and NO ' + display(no) + ' simulated tUSDC');
  const entries = el('positions');
  entries.replaceChildren();
  if (!positions.length) entries.append(node('p', 'Your sample bets will appear here.', 'muted'));
  text('position-label', payout ? 'Executed payouts' : 'Positions' + (positions.length ? ' · ' + positions.length : ''));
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
    text('plan-state', payout ? 'Simulated pre-commit at slot ' + committed.commitment.slot + ' · payouts at slot ' + payout.slot + '.' :
      'Outcome ' + committed.plan.outcome + ' · pre-committed at simulated slot ' + committed.commitment.slot + '.');
  }
  if (audit) {
    text('proof-title', audit.verified ? 'Receipt verified locally' : 'Verification mismatch');
    const labels = {rules:'Payout rules recomputed from all bets',hash:'Canonical plan SHA-256',precommit:'Separate pre-commit before payout',memo:'Settlement Memo matches',transfers:'Every recipient and base-unit amount matches'};
    el('proof-checks').replaceChildren(...Object.entries(audit.checks).map(([key, ok]) => node('li', (ok ? 'Pass · ' : 'Failed · ') + labels[key])));
    text('proof-json', JSON.stringify({ plan: committed.plan, hash: committed.hash, simulatedPrecommit: committed.commitment, simulatedSettlement: payout }, null, 2));
  }
}

el('create').addEventListener('click', () => {
  market = newMarket();
  refreshSimulation();
  feedback('sim-feedback', 'Market opened. Place a sample bet to fund the pool.');
});
el('bet-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!market || committed || pending) return;
  try {
    const side = event.submitter?.value ?? 'YES';
    const trader = el('trader');
    market = addBet(market, trader.value, side, el('amount').value);
    feedback('sim-feedback', trader.value + ' placed a ' + side + ' bet. Add another or pre-commit the outcome.');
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
  feedback('sim-feedback', 'The simulated ledger now holds a memo-only pre-commit.');
}));
el('settle').addEventListener('click', () => runSimulation(async () => {
  payout = await executePlan(committed);
  feedback('sim-feedback', 'Simulated payouts recorded. Recompute the receipt and compare every transfer.');
}));
el('verify').addEventListener('click', () => runSimulation(async () => {
  audit = await auditSimulation(market, committed, payout);
  feedback('sim-feedback', audit.verified ? 'All five simulated receipt checks passed.' : 'The receipt failed verification.', !audit.verified);
}));
el('reset').addEventListener('click', () => {
  market = committed = payout = audit = undefined;
  el('bet-form').reset();
  el('outcome').selectedIndex = 0;
  feedback('sim-feedback', '');
  refreshSimulation();
  el('create').focus();
});

let evidence, evidenceLoad, running = false;
const stateLabels = { verified:'Verified', mismatch:'Mismatch', unavailable:'Unavailable', pending:'Checking…', unchecked:'Unchecked' };
function rowsFromReceipt() {
  if (!evidence) return [];
  return [...evidence.deposits.map(d => ({ signature:d.signature, kind:'deposit' })),
    ...evidence.settlementTransactions.map(s => ({ signature:s.signature, kind:'settlement' }))];
}
function renderTransactions(results = [], state = 'unchecked') {
  const list = el('tx-list');
  const rows = rowsFromReceipt();
  if (!rows.length) {
    list.replaceChildren(node('p', 'Receipt data unavailable.', 'muted'));
    return;
  }
  list.replaceChildren(...rows.map((row, i) => {
    const result = results.find(r => r.signature === row.signature);
    const status = result?.status ?? state;
    const entry = node('div', '', 'tx-row');
    const sig = row.signature;
    const tx = node('a', sig.slice(0, 12) + '…' + sig.slice(-10));
    tx.href = 'https://explorer.solana.com/tx/' + encodeURIComponent(sig) + '?cluster=devnet';
    tx.target = '_blank'; tx.rel = 'noopener'; tx.title = sig;
    const badge = node('span', stateLabels[status], 'status');
    badge.dataset.state = status;
    entry.append(node('strong', row.kind === 'deposit' ? 'Deposit ' + (i + 1) : 'Settlement'), tx, badge);
    if (result) entry.append(node('small', (result.slot ? 'Slot ' + result.slot + ' · ' : '') + result.detail));
    return entry;
  }));
}
async function loadEvidence() {
  if (evidence) return evidence;
  if (evidenceLoad) return evidenceLoad;
  evidenceLoad = (async () => {
    const response = await fetch('./devnet-receipt.json', { cache:'no-store' });
    if (!response.ok) throw new Error('The archived receipt could not be loaded.');
    const received = await response.json();
    if (!Array.isArray(received.deposits) || !Array.isArray(received.settlementTransactions)) throw new Error('The archived transaction index is unavailable.');
    evidence = received;
    renderTransactions();
    return received;
  })();
  try { return await evidenceLoad; } finally { evidenceLoad = undefined; }
}
function setLiveState(state, label = stateLabels[state]) {
  text('live-status', label);
  el('live-status').dataset.state = state;
}
el('run-audit').addEventListener('click', async () => {
  if (running) return;
  running = true;
  el('run-audit').disabled = true;
  setLiveState('pending');
  feedback('live-feedback', 'Querying the Devnet genesis hash and finalized transactions…');
  show('audit-detail', false);
  try {
    const document = await loadEvidence();
    renderTransactions([], 'pending');
    const result = await runLiveAudit(document);
    setLiveState(result.status);
    // A global mismatch or RPC outage prevents the individual checks from running.
    renderTransactions(result.transactions, 'unchecked');
    feedback('live-feedback', result.message + ' Checked ' + new Date(result.checkedAt).toLocaleTimeString() + '.', result.status !== 'verified');
    show('audit-detail', Boolean(result.planHash));
    text('audit-hash', result.planHash ?? 'Unavailable');
    text('audit-memo', result.memo ?? 'No matching settlement Memo observed in this check.');
  } catch (error) {
    setLiveState('unavailable');
    renderTransactions();
    feedback('live-feedback', error.message + ' Retry the live check.', true);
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
window.addEventListener('hashchange', changeMode);
changeMode();
refreshSimulation();

// --- Busan merchant one-click checkout ------------------------------------------------------------
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const pause = ms => new Promise(resolve => setTimeout(resolve, reduceMotion ? 0 : ms));
const shortKey = value => value.length > 18 ? value.slice(0, 8) + '…' + value.slice(-6) : value;
let checkoutBusy = false, currentOrder;
function link(label, href) {
  const a = node('a', label);
  a.href = href; a.target = '_blank'; a.rel = 'noopener';
  return a;
}
function setCheckoutBusy(busy) {
  checkoutBusy = busy;
  for (const button of document.querySelectorAll('#checkout button')) button.disabled = busy;
}
function resetCheckout(mode) {
  show('checkout-result', true);
  show('receipt-card', false);
  show('checkout-details', mode === 'preset');
  el('checkout-steps').replaceChildren();
  el('verify-log').replaceChildren();
  text('log-summary', '');
  feedback('checkout-feedback', '');
}
function step(title, detail, state = 'done') {
  const item = node('li', '', 'step');
  item.dataset.state = state;
  item.append(node('strong', title), node('span', detail));
  el('checkout-steps').append(item);
  return item;
}
function logVerdict(title, verdict, extra) {
  const row = node('li', '', 'log-row');
  row.dataset.state = verdict.ok ? 'ok' : 'rejected';
  const badge = node('span', verdict.ok ? '승인' : '거절 · ' + verdict.code, 'code');
  const body = node('div', '');
  body.append(node('strong', title), node('small', verdict.ok
    ? verdict.checks.length + '개 검증 통과 · ' + verdict.checks.map(c => c.label).join(' · ')
    : verdict.detail));
  if (extra) body.append(extra);
  row.append(badge, body);
  el('verify-log').append(row);
  const rows = [...el('verify-log').children];
  text('log-summary', '승인 ' + rows.filter(r => r.dataset.state === 'ok').length + ' · 거절 ' + rows.filter(r => r.dataset.state === 'rejected').length);
}
function renderReceipt(receipt, receiptHash, note) {
  const props = el('receipt-props');
  props.replaceChildren();
  const rows = [
    ['영수증 번호', receipt.receiptNo], ['주문번호', receipt.orderNo], ['가맹점', receipt.merchant], ['품목', receipt.item],
    ['결제 금액', receipt.fiat + (receipt.krwPerUsdc ? ' (1 USDC = ' + receipt.krwPerUsdc.toLocaleString('ko-KR') + '원)' : ' (USD 1:1)')],
    ['정산 금액', receipt.amountDisplay + ' USDC · ' + receipt.amountUnits + ' base units'],
    ['USDC 민트', link(shortKey(receipt.mint) + ' ↗', explorerAddress(receipt.mint))],
    ['가맹점 지갑', link(shortKey(receipt.merchantWallet) + ' ↗', explorerAddress(receipt.merchantWallet))],
    ['reference', shortKey(receipt.reference)], ['서명', shortKey(receipt.signature) + ' (시뮬레이션)'],
    ['온체인 Memo', receipt.memo], ['영수증 SHA-256', receiptHash],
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

async function runPreset(id) {
  const preset = PRESETS[id];
  resetCheckout('preset');
  const ledger = newLedger();
  const order = currentOrder = await createOrder(preset);
  const fx = preset.currency === 'KRW'
    ? formatFiat('KRW', preset.fiatMinor) + ' ÷ ' + DEMO_KRW_PER_USDC.toLocaleString('ko-KR') + '원/USDC (고정 데모 환율)'
    : formatFiat('USD', preset.fiatMinor) + ' → USDC 1:1';
  step('1. 견적', fx + ' = ' + display(order.amountUnits) + ' USDC · ' + order.amountUnits + ' base units');
  await pause(320);
  step('2. Solana Pay 요청 생성', 'reference ' + shortKey(order.reference) + ' · Memo ' + order.memo.slice(0, 40) + '…');
  text('pay-url', order.payUrl);
  await pause(320);
  const honest = simulatePayment(order, { slot: 1 });
  step('3. 지갑 결제 (시뮬레이션)', 'Memo + USDC transferChecked · 서명 ' + shortKey(honest.transaction.signatures[0]));
  await pause(320);
  const verdict = await verifyPayment(order, honest, ledger);
  step('4. 온체인 규칙 검증', verdict.ok ? verdict.checks.length + '개 항목 통과: ' + verdict.checks.map(c => c.label).join(' · ') : verdict.detail, verdict.ok ? 'done' : 'failed');
  logVerdict('정상 결제 · ' + display(order.amountUnits) + ' USDC', verdict);
  if (!verdict.ok) throw new Error('정상 결제가 거절되었습니다: ' + verdict.detail);
  await pause(320);
  const { receipt, receiptHash } = await settle(order, verdict, ledger, 'simulated');
  step('5. 결제 완료 · 영수증 발급', receipt.receiptNo + ' · SHA-256 ' + receiptHash.slice(0, 16) + '…');
  renderReceipt(receipt, receiptHash, '시뮬레이션 서명은 체인에 없으므로 거래 Explorer 링크를 만들지 않습니다. 민트와 가맹점 지갑은 실제 Devnet 주소입니다.');

  const forgedHash = await sha256Hex(canonicalJson({ ...order.invoice, fiatMinor: Math.round(preset.fiatMinor / 2) }));
  const attacks = [
    ['같은 서명 재제출 (리플레이)', replay(honest)],
    ['결제 완료 후 두 번째 송금 (중복 결제)', simulatePayment(order, { slot: 2 })],
    ['1 base unit 부족 송금', simulatePayment(order, { slot: 3, amountUnits: String(BigInt(order.amountUnits) - 1n) })],
    ['인보이스 금액을 절반으로 바꾼 Memo 해시', simulatePayment(order, { slot: 4, memo: checkoutMemo(order.orderNo, forgedHash) })],
  ];
  for (const [title, tx] of attacks) {
    await pause(220);
    const result = await verifyPayment(order, tx, ledger);
    logVerdict(title, result);
    if (result.ok) throw new Error('공격 시나리오가 승인되었습니다: ' + title);
  }
  text('checkout-json', JSON.stringify({ invoice: order.invoice, invoiceHash: order.invoiceHash, memo: order.memo, receipt, receiptHash }, null, 2));
  feedback('checkout-feedback', receipt.receiptNo + ' 발급 완료. 정상 결제 1건만 승인되고 중복·금액 불일치·Memo 변조 4건은 자동 거절되었습니다.');
}

async function runDevnetRecheck() {
  resetCheckout('devnet');
  const rpc = publicReader(fetch);
  const genesis = step('Devnet RPC 연결', '공식 Devnet RPC(실패 시 Tatum)에 연결하고 genesis hash를 확인합니다…', 'pending');
  let ok = 0;
  for (const recorded of RECORDED_DEVNET_PAYMENTS) {
    const result = await checkReferenceOnChain(recorded.order, rpc);
    genesis.dataset.state = 'done';
    genesis.lastChild.textContent = 'genesis hash 확인 · getSignaturesForAddress(reference) → getTransaction(finalized)';
    const attempt = result.attempts.find(a => a.signature === recorded.signature);
    if (!attempt) throw new Error(recorded.order.orderNo + '의 reference에서 기록된 서명을 찾지 못했습니다.');
    const explorer = node('small', '');
    explorer.append('slot ' + (attempt.slot ?? '—') + ' · ', link('Solana Explorer에서 보기 ↗', explorerTx(attempt.signature)));
    logVerdict('실제 Devnet · ' + recorded.order.orderNo + ' · ' + recorded.label, attempt, explorer);
    step(recorded.order.orderNo, (attempt.ok ? '승인' : '거절 ' + attempt.code) + ' · 기대 결과 ' + (recorded.expect === 'paid' ? '승인' : '거절'),
      (attempt.ok === (recorded.expect === 'paid')) ? 'done' : 'failed');
    if (attempt.ok === (recorded.expect === 'paid')) ok++;
  }
  const all = ok === RECORDED_DEVNET_PAYMENTS.length;
  feedback('checkout-feedback', all ? '실제 Devnet 거래 2건을 다시 읽었습니다. 0.10 USDC 결제는 승인, 0.05 USDC 부족 결제는 amount_mismatch로 거절되었습니다.'
    : '기록과 다른 결과가 나왔습니다. 로그를 확인하세요.', !all);
}

async function runLookup() {
  if (!currentOrder) return;
  const result = await checkReferenceOnChain(currentOrder, publicReader(fetch));
  if (result.state === 'pending') {
    feedback('checkout-feedback', 'Devnet에서 reference ' + shortKey(currentOrder.reference) + '를 포함한 거래가 아직 없습니다. 지갑 결제 후 다시 조회하세요.');
    return;
  }
  for (const attempt of result.attempts) {
    const explorer = node('small', '');
    explorer.append(link('Solana Explorer에서 보기 ↗', explorerTx(attempt.signature)));
    logVerdict('실제 Devnet 지갑 결제 · ' + currentOrder.orderNo, attempt, explorer);
  }
  feedback('checkout-feedback', result.state === 'paid' ? 'Devnet에서 이 주문의 결제를 확인했습니다.' : 'Devnet 거래가 있지만 검증 규칙을 통과하지 못했습니다.', result.state !== 'paid');
}

async function guarded(action) {
  if (checkoutBusy) return;
  setCheckoutBusy(true);
  try { await action(); }
  catch (error) { feedback('checkout-feedback', (error?.message ?? String(error)) + ' 다시 시도하세요.', true); }
  finally { setCheckoutBusy(false); }
}
for (const button of document.querySelectorAll('#checkout [data-preset]')) {
  button.addEventListener('click', () => guarded(() => runPreset(button.dataset.preset)));
}
el('devnet-recheck').addEventListener('click', () => guarded(runDevnetRecheck));
el('lookup-reference').addEventListener('click', () => guarded(runLookup));
