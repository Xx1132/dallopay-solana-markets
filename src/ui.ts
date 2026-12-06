/**
 * The dashboard: one server-rendered page, no build step, no framework.
 * DalloPay's deep navy field with cobalt actions. All data comes from the
 * JSON API; the page never holds a key.
 */

import type { AppConfig } from './config.js';

export function dashboardHtml(config: AppConfig): string {
  const banner = config.mode === 'devnet' ? 'Solana devnet · test funds only' : 'SIMULATED · no network, no funds';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DalloPay · Prediction Settlement Rail</title>
<style>${CSS}</style>
</head>
<body data-mode="${config.mode}">
<header class="top">
  <div class="brand"><span class="mark" aria-hidden="true">D</span><div><strong>DalloPay</strong><span>Prediction Settlement Rail</span></div></div>
  <span class="pill ${config.mode === 'devnet' ? 'pill-live' : 'pill-sim'}" id="mode-pill">${banner}</span>
  <label class="op"><span>Operator token</span><input id="op-token" type="password" autocomplete="off" placeholder="x-operator-token"></label>
</header>
<main class="grid">
  <aside class="panel side">
    <h2>Markets</h2>
    <form id="create-form" class="stack">
      <label>Question<input name="question" required minlength="8" maxlength="200" placeholder="Will SOL close above $250 on Dec 31?"></label>
      <label>Betting closes in (minutes)<input name="closesInMinutes" type="number" min="2" max="129600" value="60"></label>
      <button type="submit" class="btn btn-quiet">Create market</button>
      <p class="hint" id="create-msg" role="status"></p>
    </form>
    <ul id="market-list" class="market-list" aria-label="Markets"></ul>
    <div class="facts" id="facts"></div>
  </aside>
  <section class="panel detail" id="detail" aria-live="polite">
    <p class="empty">Create a market or pick one on the left.</p>
  </section>
</main>
<footer class="foot">Non-custodial settlement rail demo. ${config.mode === 'devnet' ? 'Every transaction here uses Solana devnet test tokens, not mainnet funds.' : 'SIMULATED mode records transactions in memory only.'} Built during the Solana Perps &amp; Prediction Markets hackathon.</footer>
<script>${CLIENT}</script>
</body>
</html>`;
}

const CSS = String.raw`
:root {
  --bg0: #01001e; --bg1: #072645; --panel: rgba(9, 26, 56, 0.82); --panel-2: rgba(14, 36, 74, 0.9);
  --line: rgba(214, 228, 255, 0.11); --ink: #e6edf8; --muted: #94a3b8; --link: #9cc5ff;
  --action: #2f6bff; --action-hi: #4680ff; --ok: #4ade80; --wait: #fbbf24; --bad: #f87171;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body { min-height: 100vh; color: var(--ink); font: 14px/1.5 Inter, "Segoe UI", system-ui, sans-serif;
  background: radial-gradient(1200px 700px at 70% -10%, rgba(47, 107, 255, 0.22), transparent 60%), linear-gradient(160deg, var(--bg1), var(--bg0) 70%) fixed; }
a { color: var(--link); }
code, .mono { font-family: var(--mono); font-variant-ligatures: none; }
.top { display: flex; align-items: center; gap: 16px; padding: 16px 24px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 12px; margin-right: auto; }
.brand strong { display: block; font-size: 16px; letter-spacing: -0.01em; }
.brand span { color: var(--muted); font-size: 12px; }
.mark { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; font-weight: 800; background: linear-gradient(140deg, #3d78ff, #1b3fa8); }
.pill { border-radius: 999px; padding: 4px 12px; font-size: 12px; font-weight: 600; border: 1px solid; }
.pill-live { color: var(--wait); border-color: rgba(251, 191, 36, 0.4); background: rgba(251, 191, 36, 0.08); }
.pill-sim { color: var(--link); border-color: rgba(156, 197, 255, 0.35); background: rgba(156, 197, 255, 0.08); }
.op { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; }
.op input { width: 190px; }
.grid { display: grid; grid-template-columns: 340px minmax(0, 1fr); gap: 20px; padding: 20px 24px; max-width: 1400px; margin: 0 auto; }
@media (max-width: 960px) { .grid { grid-template-columns: 1fr; } }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 20px; padding: 20px; }
h2 { margin: 0 0 12px; font-size: 15px; } h3 { margin: 0 0 10px; font-size: 13px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; }
.stack { display: grid; gap: 10px; }
label { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
input, select { width: 100%; padding: 9px 11px; border-radius: 10px; border: 1px solid var(--line); background: rgba(3, 12, 30, 0.7); color: var(--ink); font: inherit; }
input:focus-visible, button:focus-visible, a:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.btn { border: 1px solid transparent; border-radius: 10px; padding: 9px 14px; font: inherit; font-weight: 600; cursor: pointer; color: var(--ink); }
.btn-main { background: var(--action); color: #fff; } .btn-main:hover { background: var(--action-hi); }
.btn-quiet { background: rgba(156, 197, 255, 0.08); border-color: var(--line); } .btn-quiet:hover { border-color: rgba(156, 197, 255, 0.4); }
.btn[disabled] { opacity: 0.45; cursor: not-allowed; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.hint { margin: 0; color: var(--muted); font-size: 12px; min-height: 1em; }
.err { color: var(--bad); }
.market-list { list-style: none; margin: 18px 0 0; padding: 0; display: grid; gap: 8px; }
.market-list button { width: 100%; text-align: left; background: transparent; border: 1px solid var(--line); border-radius: 14px; padding: 11px 12px; color: var(--ink); cursor: pointer; font: inherit; }
.market-list button[aria-current="true"] { border-color: var(--action); background: rgba(47, 107, 255, 0.12); }
.market-list .q { display: block; font-weight: 600; margin-bottom: 4px; }
.market-list .m { color: var(--muted); font-size: 12px; }
.facts { margin-top: 18px; border-top: 1px solid var(--line); padding-top: 14px; font-size: 12px; color: var(--muted); display: grid; gap: 4px; }
.facts b { color: var(--ink); font-weight: 600; }
.empty { color: var(--muted); }
.chip { display: inline-flex; align-items: center; gap: 6px; border-radius: 999px; padding: 2px 10px; font-size: 12px; font-weight: 600; border: 1px solid currentColor; white-space: nowrap; }
.chip::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.c-ok { color: var(--ok); } .c-wait { color: var(--wait); } .c-bad { color: var(--bad); } .c-info { color: var(--link); } .c-muted { color: var(--muted); }
.head { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; }
.head h2 { font-size: 20px; margin: 0 0 4px; letter-spacing: -0.01em; }
.sub { color: var(--muted); font-size: 12px; }
.timeline { list-style: none; display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; padding: 0; margin: 18px 0; counter-reset: step; }
.timeline li { border-top: 3px solid var(--line); padding-top: 8px; font-size: 12px; color: var(--muted); }
.timeline li b { display: block; color: var(--ink); font-size: 13px; }
.timeline li.done { border-color: var(--ok); } .timeline li.now { border-color: var(--action); }
@media (max-width: 720px) { .timeline { grid-template-columns: 1fr 1fr; } }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
.card { background: var(--panel-2); border: 1px solid var(--line); border-radius: 16px; padding: 16px; }
.bar { display: flex; height: 10px; border-radius: 999px; overflow: hidden; background: rgba(255, 255, 255, 0.06); margin: 8px 0; }
.bar .y { background: var(--action); } .bar .n { background: #a78bfa; }
.legend { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); }
.legend b { color: var(--ink); }
.side-toggle { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.side-toggle input { position: absolute; opacity: 0; width: 1px; height: 1px; }
.side-toggle label { display: block; text-align: center; padding: 8px; border-radius: 10px; border: 1px solid var(--line); cursor: pointer; color: var(--ink); font-weight: 600; font-size: 13px; }
.side-toggle input:checked + span { color: #fff; }
.side-toggle label:has(input:checked) { background: var(--action); border-color: var(--action); }
.side-toggle label:has(input:focus-visible) { outline: 2px solid var(--link); outline-offset: 2px; }
.quote { display: grid; grid-template-columns: 150px 1fr; gap: 14px; align-items: start; margin-top: 12px; }
.quote img { width: 150px; height: 150px; border-radius: 12px; background: #fff; padding: 6px; }
@media (max-width: 520px) { .quote { grid-template-columns: 1fr; } }
.url { display: block; word-break: break-all; font-size: 11px; line-height: 1.45; padding: 8px 10px; border-radius: 10px; background: rgba(3, 12, 30, 0.75); border: 1px solid var(--line); color: #cfe0ff; }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
th { text-align: left; color: var(--muted); font-weight: 600; padding: 6px 8px; border-bottom: 1px solid var(--line); }
td { padding: 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.codes { display: grid; gap: 2px; margin-top: 4px; }
.codes span { color: var(--bad); font-size: 11.5px; }
.section { margin-top: 18px; }
.checks { list-style: none; padding: 0; margin: 10px 0 0; display: grid; gap: 6px; }
.checks li { display: grid; grid-template-columns: 20px 1fr; gap: 6px; font-size: 12.5px; }
.checks .ok { color: var(--ok); } .checks .no { color: var(--bad); }
.hash { word-break: break-all; font-size: 12px; }
.verdict { font-size: 15px; font-weight: 700; }
.foot { text-align: center; color: var(--muted); font-size: 12px; padding: 10px 24px 28px; }
@media (prefers-reduced-motion: no-preference) { .btn { transition: background-color .12s, border-color .12s; } }
`;

const CLIENT = String.raw`
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const h = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const state = { config: null, markets: [], selected: null, market: null, quote: null, verifyResult: null, receiptCheck: null, busy: false, msg: '' };
  const opInput = $('#op-token');
  opInput.value = sessionStorage.getItem('dp-op-token') || '';
  opInput.addEventListener('input', () => sessionStorage.setItem('dp-op-token', opInput.value));

  async function api(path, options = {}) {
    const headers = { 'content-type': 'application/json' };
    if (opInput.value) headers['x-operator-token'] = opInput.value;
    const res = await fetch(path, { method: options.method || 'GET', headers, body: options.body ? JSON.stringify(options.body) : undefined });
    const body = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 202) {
      const e = new Error(body.error ? body.error.message : 'HTTP ' + res.status);
      e.code = body.error && body.error.code;
      throw e;
    }
    return body;
  }
  const dec = () => (state.config ? state.config.token.decimals : 6);
  const sym = () => (state.config ? state.config.token.symbol : 'USDC');
  function fmt(units) {
    const d = dec(); const n = BigInt(units || '0'); const f = 10n ** BigInt(d);
    const frac = (n % f).toString().padStart(d, '0').replace(/0+$/, '');
    return (n / f).toString() + '.' + frac.padEnd(2, '0');
  }
  const short = (v) => (v && v.length > 12 ? v.slice(0, 4) + '…' + v.slice(-4) : v || '');
  const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { hour12: false }) : '—');
  const chip = (text, tone) => '<span class="chip c-' + tone + '">' + h(text) + '</span>';
  const marketChip = (s) => ({ OPEN: chip('Open', 'info'), RESOLVED: chip('Resolved', 'wait'), SETTLING: chip('Settling', 'wait'), SETTLED: chip('Settled', 'ok') }[s] || chip(s, 'muted'));
  const betChip = (b) => b.status === 'CONFIRMED' ? chip('Confirmed on chain', 'ok') : b.status === 'EXPIRED' ? chip(b.endedBy === 'market_closed' ? 'Closed unpaid' : 'Quote expired', 'muted') : chip('Awaiting payment', 'wait');
  const link = (url, text) => (url ? '<a href="' + h(url) + '" target="_blank" rel="noopener">' + h(text) + '</a>' : '<span class="mono">' + h(text) + '</span>');

  async function loadConfig() {
    state.config = await api('/api/config');
    const c = state.config;
    $('#facts').innerHTML =
      '<div>Token <b>' + h(c.token.symbol) + '</b> · ' + link(c.links.mint, short(c.token.mint)) + '</div>' +
      '<div>Pool wallet ' + link(c.links.pool, short(c.poolWallet)) + '</div>' +
      '<div>Fee <b>' + (c.feeBps / 100).toFixed(2) + '%</b> of the losing pool · quotes last ' + Math.round(c.quoteTtlSeconds / 60) + ' min</div>' +
      (c.operatorTokenRequired ? '<div>Create, resolve and settle need the operator token.</div>' : '<div>No operator token is set on this server.</div>');
  }

  async function loadMarkets() {
    state.markets = (await api('/api/markets')).markets;
    if (!state.selected && state.markets[0]) state.selected = state.markets[0].id;
    renderList();
    if (state.selected) await loadMarket();
  }
  async function loadMarket() {
    if (!state.selected) return;
    state.market = (await api('/api/markets/' + encodeURIComponent(state.selected))).market;
    if (state.quote) state.quote = state.market.bets.find((b) => b.id === state.quote.id) || state.quote;
    renderDetail();
  }

  function renderList() {
    $('#market-list').innerHTML = state.markets.map((m) =>
      '<li><button type="button" data-pick="' + h(m.id) + '" aria-current="' + (m.id === state.selected) + '">' +
      '<span class="q">' + h(m.question) + '</span><span class="m">' + marketChip(m.status) + ' · YES ' + fmt(m.stats.yesPool) + ' / NO ' + fmt(m.stats.noPool) + ' ' + h(sym()) + '</span></button></li>').join('') ||
      '<li class="hint">No markets yet.</li>';
  }

  function timeline(m) {
    const s = m.settlement;
    const verified = state.receiptCheck && state.receiptCheck.receiptId === (s && s.receiptId) && state.receiptCheck.verified;
    const steps = [
      ['Created', when(m.createdAt), true],
      ['Bets confirmed', m.stats.confirmedBets + ' on chain', m.stats.confirmedBets > 0 || m.status !== 'OPEN'],
      ['Resolved', m.resolution ? m.resolution.outcome + ' · ' + when(m.resolution.resolvedAt) : 'closes ' + when(m.closesAt), Boolean(m.resolution)],
      ['Settled', s ? s.batches.filter((b) => b.status === 'CONFIRMED').length + '/' + s.batches.length + ' batches' : 'not yet', m.status === 'SETTLED'],
      ['Receipt verified', verified ? 'memo hash matches' : 're-hash after settling', verified],
    ];
    let current = steps.findIndex((x) => !x[2]);
    return '<ol class="timeline">' + steps.map((x, i) => '<li class="' + (x[2] ? 'done' : i === current ? 'now' : '') + '"><b>' + h(x[0]) + '</b>' + h(x[1]) + '</li>').join('') + '</ol>';
  }

  function poolCard(m) {
    const y = BigInt(m.stats.yesPool), n = BigInt(m.stats.noPool), t = y + n;
    const yPct = t > 0n ? Number((y * 1000n) / t) / 10 : 50;
    return '<div class="card"><h3>Pool</h3><div class="legend"><span>YES <b>' + fmt(y) + '</b></span><span>NO <b>' + fmt(n) + '</b></span></div>' +
      '<div class="bar" role="img" aria-label="YES ' + yPct + ' percent of the pool"><span class="y" style="width:' + yPct + '%"></span><span class="n" style="width:' + (100 - yPct) + '%"></span></div>' +
      '<div class="legend"><span>' + m.stats.confirmedBets + ' confirmed bet(s) · ' + m.stats.openQuotes + ' open quote(s)</span><span>' + fmt(t) + ' ' + h(sym()) + '</span></div>' +
      '<p class="hint">Pool wallet ' + link(m.links.pool, short(m.poolWallet)) + ' · fee ' + (m.feeBps / 100).toFixed(2) + '% of the losing pool</p></div>';
  }

  function betCard(m) {
    if (m.status !== 'OPEN') return '<div class="card"><h3>Place a bet</h3><p class="hint">Betting is closed.</p></div>';
    const q = state.quote && state.quote.marketId === m.id ? state.quote : null;
    const sim = state.config.mode === 'simulated';
    let quoteHtml = '';
    if (q) {
      const r = state.verifyResult && state.verifyResult.bet.id === q.id ? state.verifyResult : null;
      quoteHtml = '<div class="section"><div class="row">' + betChip(q) + '<span class="hint">' + h(q.id) + ' · ' + h(q.side) + ' ' + h(q.amount) + ' ' + h(sym()) + '</span></div>' +
        (q.payUrl ? '<div class="quote"><img src="' + h(q.qrPath) + '" alt="Solana Pay QR code for this bet"><div class="stack"><code class="url">' + h(q.payUrl) + '</code>' +
          '<span class="hint">reference <span class="mono">' + h(short(q.reference)) + '</span> · expires <span data-expires="' + h(q.expiresAt) + '">' + when(q.expiresAt) + '</span></span>' +
          '<div class="row"><button class="btn btn-main" data-act="verify">Check payment on chain</button>' +
          (sim ? '<button class="btn btn-quiet" data-act="sim-pay">Simulate wallet payment</button><button class="btn btn-quiet" data-act="sim-wrong">Simulate wrong amount</button>' : '') +
          '<a class="btn btn-quiet" href="' + h(q.payUrl) + '">Open in wallet</a></div></div></div>' : '') +
        (q.payment ? '<p class="hint">Paid by ' + h(short(q.payment.payer)) + ' · ' + link(q.explorerUrl, short(q.payment.signature)) + '</p>' : '') +
        (r && r.code ? '<p class="err">' + h(r.code) + ': ' + h(r.detail) + '</p>' : r && r.state === 'pending' ? '<p class="hint">' + h(r.detail) + '</p>' : '') + '</div>';
    }
    return '<div class="card"><h3>Place a bet</h3><form id="bet-form" class="stack">' +
      '<label>Bettor wallet<input name="wallet" required placeholder="Solana wallet address" value="' + h(localStorage.getItem('dp-wallet') || '') + '"></label>' +
      '<div class="side-toggle" role="radiogroup" aria-label="Side"><label><input type="radio" name="side" value="YES" checked><span>YES</span></label><label><input type="radio" name="side" value="NO"><span>NO</span></label></div>' +
      '<label>Amount (' + h(sym()) + ')<input name="amount" required inputmode="decimal" placeholder="1.00"></label>' +
      '<button class="btn btn-quiet" type="submit">Create Solana Pay link</button></form>' + quoteHtml + '</div>';
  }

  function betsTable(m) {
    if (!m.bets.length) return '<p class="hint">No bets yet.</p>';
    return '<table><thead><tr><th>Bet</th><th>Wallet</th><th>Side</th><th class="num">Amount</th><th>Status</th><th>Transaction</th></tr></thead><tbody>' +
      m.bets.map((b) => '<tr><td class="mono">' + h(b.id) + '</td><td class="mono">' + h(short(b.wallet)) + '</td><td>' + h(b.side) + '</td><td class="num">' + h(b.amount) + '</td><td>' + betChip(b) +
        (b.rejectedAttempts.length ? '<div class="codes">' + b.rejectedAttempts.map((a) => '<span>' + h(a.code) + (a.signature ? ' · ' + h(short(a.signature)) : '') + '</span>').join('') + '</div>' : '') +
        '</td><td>' + (b.payment ? link(b.explorerUrl, short(b.payment.signature)) : '<button class="btn btn-quiet" data-check="' + h(b.id) + '"' + (b.status === 'QUOTED' ? '' : ' disabled') + '>Check</button>') + '</td></tr>').join('') + '</tbody></table>';
  }

  function resolutionCard(m) {
    if (!m.resolution) {
      return '<div class="card"><h3>Resolve</h3><p class="hint">Fixing the outcome re-checks open quotes, closes betting and computes every payout.</p><div class="row"><button class="btn btn-quiet" data-resolve="YES">Resolve YES</button><button class="btn btn-quiet" data-resolve="NO">Resolve NO</button></div></div>';
    }
    const p = m.resolution.preview;
    const rows = p.payouts.map((x) => '<tr><td class="mono">' + h(short(x.wallet)) + '</td><td class="num">' + fmt(x.stake) + '</td><td class="num"><b>' + fmt(x.payout) + '</b></td></tr>').join('');
    const s = m.settlement;
    let settle = '';
    if (!s || m.status !== 'SETTLED') {
      settle = '<div class="row section"><button class="btn btn-main" data-act="settle">' + (s ? 'Continue settlement' : 'Settle: pay winners + anchor receipt') + '</button></div>';
    }
    let batches = '';
    if (s) {
      batches = '<div class="section"><h3>Settlement transactions</h3><table><thead><tr><th>Batch</th><th>Status</th><th>Signature</th><th>Memo</th></tr></thead><tbody>' +
        s.batches.map((b) => '<tr><td>' + b.index + '/' + s.batches.length + '</td><td>' + (b.status === 'CONFIRMED' ? chip('Confirmed', 'ok') : chip(b.status, 'wait')) + '</td><td>' + (b.signature ? link(b.explorerUrl, short(b.signature)) : '—') + '</td><td class="mono" style="font-size:11px;word-break:break-all">' + h(b.memo) + '</td></tr>').join('') +
        '</tbody></table></div>';
    }
    return '<div class="card" style="grid-column:1/-1"><h3>Resolution · ' + h(m.resolution.outcome) + ' · ' + h(p.mode) + '</h3>' +
      '<p class="hint">Pool ' + fmt(p.totalPool) + ' · winning side ' + fmt(p.winningPool) + ' · losing side ' + fmt(p.losingPool) + ' · fee ' + fmt(p.fee) + ' ' + h(sym()) + '</p>' +
      (rows ? '<table><thead><tr><th>Winner</th><th class="num">Stake</th><th class="num">Payout</th></tr></thead><tbody>' + rows + '</tbody></table>' : '<p class="hint">Nothing to pay out.</p>') +
      settle + batches + receiptBlock(m) + '</div>';
  }

  function receiptBlock(m) {
    const s = m.settlement;
    if (!s) return '';
    const c = state.receiptCheck && state.receiptCheck.receiptId === s.receiptId ? state.receiptCheck : null;
    let result = '';
    if (c) {
      result = '<p class="verdict ' + (c.verified ? 'c-ok' : 'c-bad') + '">' + (c.verified ? 'Verified: the on-chain memo commits to this receipt' : 'Not verified') + '</p>' +
        '<ul class="checks"><li><span class="' + (c.hashMatches ? 'ok' : 'no') + '">' + (c.hashMatches ? '✓' : '✗') + '</span><span>Re-hashed receipt <span class="mono hash">' + h(c.recomputedHash) + '</span></span></li>' +
        c.onchain.map((o) => o.checks.map((k) => '<li><span class="' + (k.ok ? 'ok' : 'no') + '">' + (k.ok ? '✓' : '✗') + '</span><span>Batch ' + o.batch + ' · ' + h(k.name) + ' — ' + h(k.detail) + '</span></li>').join('')).join('') + '</ul>';
    }
    return '<div class="section"><h3>Receipt ' + h(s.receiptId) + '</h3><p class="hash mono">sha256 ' + h(s.hash) + '</p>' +
      '<div class="row"><button class="btn btn-quiet" data-act="verify-receipt"' + (m.status === 'SETTLED' ? '' : ' disabled') + '>Re-hash &amp; verify on chain</button><a class="btn btn-quiet" href="/api/receipts/' + encodeURIComponent(s.receiptId) + '" target="_blank" rel="noopener">Receipt JSON</a></div>' + result + '</div>';
  }

  function renderDetail() {
    const m = state.market;
    if (!m) return;
    $('#detail').innerHTML = '<div class="head"><div><h2>' + h(m.question) + '</h2><div class="sub mono">' + h(m.id) + ' · closes ' + h(when(m.closesAt)) + '</div></div>' + marketChip(m.status) + '</div>' +
      timeline(m) + '<p class="hint err" id="detail-msg" role="alert">' + h(state.msg) + '</p>' +
      '<div class="cards">' + poolCard(m) + betCard(m) + resolutionCard(m) + '</div>' +
      '<div class="section"><h3>Bets</h3>' + betsTable(m) + '</div>';
    const form = $('#bet-form');
    if (form) form.addEventListener('submit', onBet);
  }

  async function run(task) {
    if (state.busy) return;
    state.busy = true; state.msg = '';
    document.querySelectorAll('#detail button').forEach((b) => (b.disabled = true));
    try { await task(); } catch (e) { state.msg = (e.code ? e.code + ': ' : '') + e.message; }
    state.busy = false;
    await loadMarkets().catch(() => undefined);
  }

  async function onBet(ev) {
    ev.preventDefault();
    const f = new FormData(ev.target);
    localStorage.setItem('dp-wallet', String(f.get('wallet') || ''));
    await run(async () => {
      const res = await api('/api/markets/' + encodeURIComponent(state.selected) + '/bet', { method: 'POST', body: { wallet: f.get('wallet'), side: f.get('side'), amount: f.get('amount') } });
      state.quote = res.bet; state.verifyResult = null;
    });
  }
  async function verify(betId) {
    const res = await api('/api/markets/' + encodeURIComponent(state.selected) + '/bet/' + encodeURIComponent(betId) + '/verify', { method: 'POST', body: {} });
    state.verifyResult = res;
    if (state.quote && state.quote.id === betId) state.quote = res.bet;
  }

  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('button[data-pick], button[data-act], button[data-resolve], button[data-check]');
    if (!t) return;
    if (t.dataset.pick) { state.selected = t.dataset.pick; state.quote = null; state.verifyResult = null; state.msg = ''; loadMarkets(); return; }
    const m = state.market;
    if (t.dataset.check) return run(() => verify(t.dataset.check));
    if (t.dataset.resolve) return run(() => api('/api/markets/' + encodeURIComponent(m.id) + '/resolve', { method: 'POST', body: { outcome: t.dataset.resolve } }));
    const act = t.dataset.act;
    if (act === 'verify') return run(() => verify(state.quote.id));
    if (act === 'sim-pay' || act === 'sim-wrong') {
      return run(async () => {
        const q = state.quote;
        const wrong = act === 'sim-wrong' ? fmt((BigInt(q.amountBaseUnits) / 2n).toString()) : undefined;
        await api('/api/sim/pay', { method: 'POST', body: { marketId: m.id, betId: q.id, amount: wrong } });
        await verify(q.id);
      });
    }
    if (act === 'settle') return run(async () => { const r = await api('/api/markets/' + encodeURIComponent(m.id) + '/settle', { method: 'POST', body: {} }); if (r.state === 'settling') state.msg = r.message; });
    if (act === 'verify-receipt') return run(async () => { state.receiptCheck = await api('/api/receipts/' + encodeURIComponent(m.settlement.receiptId) + '/verify'); });
  });

  $('#create-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    const msg = $('#create-msg');
    msg.textContent = ''; msg.classList.remove('err');
    try {
      const res = await api('/api/markets', { method: 'POST', body: { question: f.get('question'), closesInMinutes: Number(f.get('closesInMinutes')) } });
      state.selected = res.market.id; state.quote = null; ev.target.reset();
      await loadMarkets();
    } catch (e) { msg.textContent = (e.code ? e.code + ': ' : '') + e.message; msg.classList.add('err'); }
  });

  setInterval(() => {
    document.querySelectorAll('[data-expires]').forEach((el) => {
      const left = Math.round((new Date(el.dataset.expires).getTime() - Date.now()) / 1000);
      el.textContent = left > 0 ? 'in ' + Math.floor(left / 60) + 'm ' + String(left % 60).padStart(2, '0') + 's' : 'now (expired)';
    });
  }, 1000);
  // While a quote waits for payment, ask the server to look for it every 6 seconds.
  setInterval(() => {
    if (!state.busy && !document.hidden && state.quote && state.quote.status === 'QUOTED') verify(state.quote.id).then(loadMarket).catch(() => undefined);
  }, 6000);

  loadConfig().then(loadMarkets).catch((e) => { $('#detail').innerHTML = '<p class="err">' + h(e.message) + '</p>'; });
})();
`;
