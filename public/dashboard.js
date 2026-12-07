import { addBet, auditSimulation, commitPlan, executePlan, newMarket } from './judge-simulation.js';
import { formatDisplay } from './amount.js';
import { runLiveAudit } from './judge/devnet-audit.js';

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
