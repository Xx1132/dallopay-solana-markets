/**
 * The dashboard: one server-rendered page, no build step, no framework.
 * DalloPay's deep navy field with cobalt actions. All data comes from the
 * JSON API; the page never holds a key.
 */

import { simulatedKey, type AppConfig } from './config.js';

export function dashboardHtml(config: AppConfig): string {
  const banner = config.mode === 'devnet' ? 'Solana devnet · test funds only' : 'SIMULATED · no network, no funds';
  const isDemo = config.mode === 'simulated';
  const sampleWallets = isDemo ? ['A', 'B', 'C'].map(name => simulatedKey('sample-' + name).publicKey.toBase58()).join(',') : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DalloPay · Prediction Settlement Rail</title>
<style>${CSS}</style>
</head>
<body data-mode="${config.mode}" data-sample-wallets="${sampleWallets}">
<header class="top">
  <div class="brand"><span class="mark" aria-hidden="true">D</span><strong>DalloPay</strong></div>
  <span class="pill ${config.mode === 'devnet' ? 'pill-live' : 'pill-sim'}" id="mode-pill">${banner}</span>
  <label class="op" ${config.operatorToken ? '' : 'hidden'}><span>Operator token</span><input id="op-token" type="password" autocomplete="off" placeholder="Enter access token"></label>
</header>
<div class="intro"><h1>Prediction settlement rail</h1><p>Collect positions, split the pool and verify the settlement receipt.</p></div>
<main class="grid">
  <aside class="panel side">
    <h2>Create a market</h2>
    <form id="create-form" class="stack">
      <label>Question<input name="question" required minlength="8" maxlength="200" placeholder="Will SOL close above $250 on Dec 31?"></label>
      <label>Minutes until close<input name="closesInMinutes" type="number" min="1" max="129600" value="60" required></label>
      <button type="submit" class="btn btn-main">Create market</button>
      <p class="hint" id="create-msg" role="status"></p>
    </form>
    <h2 class="section">Markets</h2><ul id="market-list" class="market-list" aria-label="Markets"></ul>
    <div class="facts" id="facts"></div>
  </aside>
  <section class="panel detail" id="detail" aria-label="Market activity">
    <div class="empty"><h2>${isDemo ? 'Try a split payout' : 'Your first market'}</h2>
    <p>${isDemo ? 'Start with three simulated positions. Choose an outcome, settle the market and check the receipt.' : 'Create a YES/NO market to collect Devnet deposits and settle the pool.'}</p>
    ${isDemo ? '<div class="sample-stakes"><span><strong>YES</strong> 4 tokens</span><span><strong>YES</strong> 2 tokens</span><span><strong>NO</strong> 3 tokens</span></div><button type="button" class="btn btn-main" data-act="sample">Load sample market</button>' : ''}
    <p role="status" id="sample-msg"></p></div>
  </section>
</main>
<footer class="foot">DalloPay · ${isDemo ? 'Simulated ledger' : 'Solana Devnet · Test funds only'} · Perps &amp; Prediction Markets Hackathon</footer>
${isDemo ? '' : '<script src="/assets/solana-web3.min.js"></script>'}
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
.brand .mark { color: #fff; font: 800 21px/1 Inter, "Segoe UI", sans-serif; }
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
.btn { display: inline-block; text-align: center; text-decoration: none; border: 1px solid transparent; border-radius: 10px; padding: 9px 14px; font: inherit; font-weight: 600; cursor: pointer; color: var(--ink); }
.btn-main { background: var(--action); color: #fff; } .btn-main:hover { background: var(--action-hi); }
.btn-quiet { background: rgba(156, 197, 255, 0.08); border-color: var(--line); } .btn-quiet:hover { border-color: rgba(156, 197, 255, 0.4); }
.btn[disabled] { opacity: 0.45; cursor: not-allowed; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.hint { margin: 0; color: var(--muted); font-size: 12px; min-height: 1em; }
.err { color: var(--bad); }
.market-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.market-list button { width: 100%; text-align: left; background: transparent; border: 1px solid var(--line); border-radius: 14px; padding: 11px 12px; color: var(--ink); cursor: pointer; font: inherit; }
.market-list button[aria-current="true"] { border-color: var(--action); background: rgba(47, 107, 255, 0.12); }
.market-list .q { display: block; font-weight: 600; margin-bottom: 4px; }
.market-list .m { color: var(--muted); font-size: 12px; }
.facts { margin-top: 18px; border-top: 1px solid var(--line); padding-top: 14px; font-size: 12px; color: var(--muted); display: grid; gap: 4px; }
.facts b { color: var(--ink); font-weight: 600; }
.intro { max-width: 1400px; margin: auto; padding: 42px 24px 5px; }
.intro h1 { margin: 0; font-size: clamp(32px, 4.4vw, 62px); font-weight: 650; letter-spacing: -.055em; line-height: 1.06; }
.intro p { color: var(--muted); margin: 9px 0; font-size: 15px; }
.panel, .card, .quote > * { min-width: 0; }
.side { align-self: start; }
.detail:has(.empty) { display: grid; align-content: center; background: linear-gradient(125deg,#0c2347,#0a1938 75%); }
.empty { color: var(--muted); padding: clamp(12px, 3.5vw, 48px); max-width: 650px; }
.empty h2 { color: var(--ink); font-size: clamp(26px, 3vw, 42px); margin: 0; letter-spacing: -.04em; }
.empty p { margin: 8px 0 20px; }
.empty p:empty { display: none; }
.sample-stakes { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:22px; }
.sample-stakes span { border:1px solid var(--line); padding:6px 10px; border-radius:6px; }
.sample-stakes strong { color:var(--ink); margin-right:4px; }
[hidden] { display: none !important; }
.table-scroll { overflow-x: auto; }
.signing { margin-top: 14px; border-left: 3px solid var(--action); padding-left: 14px; }
.signing textarea { width: 100%; min-height: 64px; resize: vertical; border:1px solid var(--line); border-radius:8px; background:var(--bg0); color:var(--ink); padding:8px; font:12px var(--mono); }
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
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 16px; }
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
.quote { display: grid; grid-template-columns: 130px minmax(0, 1fr); gap: 14px; align-items: start; margin-top: 12px; }
.quote img { width: 130px; height: 130px; border-radius: 12px; background: #fff; padding: 6px; }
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
.checks li { display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: 6px; font-size: 12.5px; overflow-wrap: anywhere; }
.checks .ok { color: var(--ok); } .checks .no { color: var(--bad); }
.hash { word-break: break-all; font-size: 12px; }
.verdict { font-size: 15px; font-weight: 700; }
.foot { text-align: center; color: var(--muted); font-size: 12px; padding: 10px 24px 28px; }
@media (max-width: 600px) { .top, .intro, .grid { padding-left:14px; padding-right:14px; } .panel { padding:15px; } .timeline { gap:10px; } }
@media (prefers-reduced-motion: no-preference) { .btn { transition: background-color .12s, border-color .12s; } }
`;

const CLIENT = String.raw`
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const h = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const simulated = document.body.dataset.mode === 'simulated';
  const sampleWallets = simulated ? document.body.dataset.sampleWallets.split(',') : [];
  const state = { config: null, markets: [], selected: null, market: null, quote: null, verifyResult: null, receiptCheck: null, signingRequest: null, busy: false, msg: '' };
  const opInput = $('#op-token');

  async function api(path, options = {}) {
    const headers = { 'content-type': 'application/json' };
    if (options.operator && opInput.value) headers['x-operator-token'] = opInput.value;
    const res = await fetch(path, { method: options.method || 'GET', headers, cache: 'no-store', body: options.body ? JSON.stringify(options.body) : undefined });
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
  const betChip = (b) => b.status === 'CONFIRMED' ? chip(simulated ? 'Simulated payment' : 'Confirmed on Devnet', 'ok') : b.status === 'EXPIRED' ? chip(b.endedBy === 'market_closed' ? 'Closed unpaid' : 'Quote expired', 'muted') : chip('Awaiting payment', 'wait');
  const link = (url, text) => (typeof url === 'string' && url.startsWith('https://explorer.solana.com/') && !simulated ? '<a href="' + h(url) + '" target="_blank" rel="noopener noreferrer" aria-label="View ' + h(text) + ' on Solana Explorer">' + h(text) + ' ↗</a>' : '<span class="mono">' + h(text) + '</span>');

  async function loadConfig() {
    state.config = await api('/api/config');
    const c = state.config;
    $('#facts').innerHTML =
      '<div>Token <b>' + h(c.token.symbol) + '</b> · ' + link(c.links.mint, short(c.token.mint)) + '</div>' +
      '<div>Pool wallet ' + link(c.links.pool, short(c.poolWallet)) + '</div>' +
      '<div>Fee <b>' + (c.feeBps / 100).toFixed(2) + '%</b> of the losing pool · quotes last ' + Math.round(c.quoteTtlSeconds / 60) + ' min</div>' +
      (c.operatorTokenRequired ? '<div>Enter the operator token to create, resolve or settle a market.</div>' : '');
  }

  async function loadMarkets() {
    state.markets = (await api('/api/markets')).markets;
    if (!state.selected && state.markets[0]) state.selected = state.markets[0].id;
    renderList();
    if (state.selected) await loadMarket();
  }
  async function loadMarket() {
    if (!state.selected) return;
    const id = state.selected;
    const result = await api('/api/markets/' + encodeURIComponent(id));
    if (state.selected !== id) return;
    state.market = result.market;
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
      ['Deposits', m.stats.confirmedBets + (simulated ? ' simulated' : ' confirmed'), m.stats.confirmedBets > 0 || m.status !== 'OPEN'],
      ['Resolved', m.resolution ? m.resolution.outcome + ' · ' + when(m.resolution.resolvedAt) : 'closes ' + when(m.closesAt), Boolean(m.resolution)],
      ['Settled', s ? s.batches.filter((b) => b.status === 'CONFIRMED').length + '/' + s.batches.length + ' batches' : 'not yet', m.status === 'SETTLED'],
      ['Receipt verified', verified ? 'memo hash matches' : 're-hash after settling', verified],
    ];
    let current = steps.findIndex((x) => !x[2]);
    return '<ol class="timeline">' + steps.map((x, i) => '<li class="' + (x[2] ? 'done' : i === current ? 'now' : '') + '"><b>' + h(x[0]) + '</b>' + h(x[1]) + '</li>').join('') + '</ol>';
  }

  function poolCard(m) {
    const y = BigInt(m.stats.yesPool), n = BigInt(m.stats.noPool), t = y + n;
    const yPct = t > 0n ? Number((y * 1000n) / t) / 10 : 0;
    const nPct = t > 0n ? 100 - yPct : 0;
    return '<div class="card"><h3>Pool</h3><div class="legend"><span>YES <b>' + fmt(y) + '</b></span><span>NO <b>' + fmt(n) + '</b></span></div>' +
      '<div class="bar" role="img" aria-label="YES ' + yPct + ' percent, NO ' + nPct + ' percent"><span class="y" style="width:' + yPct + '%"></span><span class="n" style="width:' + nPct + '%"></span></div>' +
      '<div class="legend"><span>' + m.stats.confirmedBets + ' confirmed bet(s) · ' + m.stats.openQuotes + ' open quote(s)</span><span>' + fmt(t) + ' ' + h(sym()) + '</span></div>' +
      '<p class="hint">Pool wallet ' + link(m.links.pool, short(m.poolWallet)) + ' · fee ' + (m.feeBps / 100).toFixed(2) + '% of the losing pool</p></div>';
  }

  function betCard(m) {
    if (m.status !== 'OPEN' || new Date(m.closesAt).getTime() <= Date.now()) return '<div class="card"><h3>Place a bet</h3><p class="hint">Betting is closed.</p></div>';
    const q = state.quote && state.quote.marketId === m.id ? state.quote : null;
    let quoteHtml = '';
    if (q) {
      const r = state.verifyResult && state.verifyResult.bet.id === q.id ? state.verifyResult : null;
      quoteHtml = '<div class="section"><div class="row">' + betChip(q) + '<span class="hint">' + h(q.id) + ' · ' + h(q.side) + ' ' + h(q.amount) + ' ' + h(sym()) + '</span></div>' +
        (q.payUrl ? '<div class="' + (simulated ? 'section' : 'quote') + '">' + (simulated ? '' : '<img src="/qr/' + encodeURIComponent(q.id) + '.png" alt="Devnet Solana Pay QR code">') + '<div class="stack"><span class="hint">' + (simulated ? 'Simulated Solana Pay link' : 'Use a wallet set to Solana Devnet') + '</span><code class="url">' + h(q.payUrl) + '</code>' +
          '<span class="hint">reference <span class="mono">' + h(short(q.reference)) + '</span> · expires <span data-expires="' + h(q.expiresAt) + '">' + when(q.expiresAt) + '</span></span>' +
          '<div class="row">' + (simulated ? '<button class="btn btn-main" data-act="sim-pay">Simulate payment</button><button class="btn btn-quiet" data-act="sim-wrong">Try wrong amount</button>' : (q.payUrl.startsWith('solana:') ? '<a class="btn btn-main" href="' + h(q.payUrl) + '">Open in wallet</a>' : '') + '<button class="btn btn-quiet" data-act="verify">Check Devnet payment</button>') + '</div></div></div>' : '') +
        (q.payment ? '<p class="hint">Paid by ' + h(short(q.payment.payer)) + ' · ' + link(q.explorerUrl, short(q.payment.signature)) + '</p>' : '') +
        (r && r.code ? '<p class="err">' + h(r.code) + ': ' + h(r.detail) + '</p>' : r && r.state === 'pending' ? '<p class="hint">' + h(r.detail) + '</p>' : '') + '</div>';
    }
    return '<div class="card"><h3>Place a bet</h3><form id="bet-form" class="stack">' +
      (simulated ? '<label>Sample wallet<select id="sample-wallet"><option value="">Select a test address</option>' + sampleWallets.map((w,i) => '<option value="' + h(w) + '">Wallet ' + 'ABC'[i] + ' · ' + h(short(w)) + '</option>').join('') + '</select></label>' : '') +
      '<label>Bettor wallet<input name="wallet" required placeholder="Solana wallet address" value="' + h(state.lastWallet || '') + '"></label>' +
      '<div class="side-toggle" role="radiogroup" aria-label="Side"><label><input type="radio" name="side" value="YES" checked><span>YES</span></label><label><input type="radio" name="side" value="NO"><span>NO</span></label></div>' +
      '<label>Amount (' + h(sym()) + ')<input name="amount" required inputmode="decimal" placeholder="1.00"></label>' +
      '<button class="btn btn-quiet" type="submit">Create Solana Pay link</button></form>' + quoteHtml + '</div>';
  }

  function betsTable(m) {
    if (!m.bets.length) return '<p class="hint">No bets yet.</p>';
    return '<div class="table-scroll"><table><thead><tr><th>Bet</th><th>Wallet</th><th>Side</th><th class="num">Amount</th><th>Status</th><th>Transaction</th></tr></thead><tbody>' +
      m.bets.map((b) => '<tr><td class="mono">' + h(b.id) + '</td><td class="mono">' + h(short(b.wallet)) + '</td><td>' + h(b.side) + '</td><td class="num">' + h(b.amount) + '</td><td>' + betChip(b) +
        (b.rejectedAttempts.length ? '<div class="codes">' + b.rejectedAttempts.map((a) => '<span>' + h(a.code) + (a.signature ? ' · ' + h(short(a.signature)) : '') + '</span>').join('') + '</div>' : '') +
        '</td><td>' + (b.payment ? link(b.explorerUrl, short(b.payment.signature)) : '<button class="btn btn-quiet" data-check="' + h(b.id) + '"' + (b.status === 'QUOTED' ? '' : ' disabled') + '>View quote</button>') + '</td></tr>').join('') + '</tbody></table></div>';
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
      settle = '<div class="row section"><button class="btn btn-main" data-act="settle">' + (state.signingRequest ? 'Refresh signing request' : s ? 'Continue settlement' : 'Settle payouts and anchor receipt') + '</button></div>';
      if (state.signingRequest && s) settle += signingBlock(state.signingRequest);
    }
    let batches = '';
    if (s) {
      batches = '<div class="section"><h3>Settlement transactions</h3><div class="table-scroll"><table><thead><tr><th>Batch</th><th>Status</th><th>' + (simulated ? 'Simulated signature' : 'Solana Explorer') + '</th><th>Memo</th></tr></thead><tbody>' +
        (s.precommit ? [s.precommit, ...s.batches] : s.batches).map((b) => '<tr><td>' + (b.index === 0 ? 'Plan pre-commit' : b.index + '/' + s.batches.length) + '</td><td>' + (b.status === 'CONFIRMED' ? chip('Confirmed', 'ok') : chip(b.status, 'wait')) + (b.slot == null ? '' : '<br>Slot ' + h(b.slot)) + '</td><td>' + (b.signature ? link('https://explorer.solana.com/tx/' + encodeURIComponent(b.signature) + '?cluster=devnet', short(b.signature)) : '—') + '</td><td class="mono" style="font-size:11px;word-break:break-all">' + h(b.memo) + '</td></tr>').join('') +
        '</tbody></table></div></div>';
    }
    return '<div class="card" style="grid-column:1/-1"><h3>Resolution · ' + h(m.resolution.outcome) + ' · ' + h(p.mode) + '</h3>' +
      '<p class="hint">Pool ' + fmt(p.totalPool) + ' · winning side ' + fmt(p.winningPool) + ' · losing side ' + fmt(p.losingPool) + ' · fee ' + fmt(p.fee) + ' ' + h(sym()) + '</p>' +
      (rows ? '<div class="table-scroll"><table><thead><tr><th>' + (p.mode === 'REFUND' ? 'Refund wallet' : 'Winner') + '</th><th class="num">Stake</th><th class="num">Payout</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<p class="hint">Nothing to pay out.</p>') +
      settle + batches + '</div>';
  }

  function receiptBlock(m) {
    const s = m.settlement;
    if (!s) return '';
    const c = state.receiptCheck && state.receiptCheck.receiptId === s.receiptId ? state.receiptCheck : null;
    let result = '';
    if (c) {
      result = '<p role="status" class="verdict ' + (c.verified ? 'c-ok' : 'c-bad') + '">' + (c.verified ? (simulated ? 'Verified in simulation · memo and payouts match' : 'Verified on Devnet · memo and payouts match') : 'Verification failed') + '</p>' +
        '<p>Plan pre-commit · ' + h(({ verified: 'Memo verified at slot ' + c.precommit.slot, legacy: 'Historical receipt with a same-transaction Memo', not_required: 'Empty market', failed: 'Verification failed' })[c.precommit.status]) + '</p>' +
        '<ul class="checks"><li><span class="' + (c.hashMatches ? 'ok' : 'no') + '">' + (c.hashMatches ? '✓' : '✗') + '</span><span>Re-hashed receipt <span class="mono hash">' + h(c.recomputedHash) + '</span></span></li>' +
        c.onchain.map((o) => o.checks.map((k) => '<li><span class="' + (k.ok ? 'ok' : 'no') + '">' + (k.ok ? '✓' : '✗') + '</span><span>Batch ' + o.batch + ' · ' + h(k.name) + ' — ' + h(k.detail) + '</span></li>').join('')).join('') + '</ul>';
    }
    return '<section class="card" aria-label="Trustless Audit View"><h3>Trustless Audit View</h3><p class="mono">' + h(s.receiptId) + '</p><p class="hash mono">Plan SHA-256 ' + h(s.hash) + '</p>' +
      '<div class="row"><button class="btn btn-main" data-act="verify-receipt"' + (m.status === 'SETTLED' ? '' : ' disabled') + '>Re-hash &amp; verify</button><a class="btn btn-quiet" href="/api/receipts/' + encodeURIComponent(s.receiptId) + '" target="_blank" rel="noopener">Receipt JSON</a></div>' + result + '</section>';
  }

  function signingBlock(request) {
    const wallet = request.poolWallet || request.wallet;
    const settlement = state.market.settlement;
    const transfers = settlement.plan.batches.find((batch) => batch.index === request.batchIndex)?.transfers || [];
    const title = request.batchIndex === 0 ? 'Pre-commit the settlement plan on Devnet' : 'Approve Devnet payout batch ' + h(request.batchIndex);
    return '<section class="signing stack"><h3>' + title + '</h3>' +
      '<p class="hint">Organizer wallet <code class="hash">' + h(wallet) + '</code></p>' +
      '<p class="hint">Settlement plan SHA-256 <code class="hash">' + h(settlement.hash) + '</code></p>' +
      (transfers.length ? '<div class="table-scroll"><table><thead><tr><th>Transfer</th><th>Recipient</th><th class="num">' + h(sym()) + '</th></tr></thead><tbody>' + transfers.map(t => '<tr><td>' + h(t.kind) + '</td><td class="hash mono">' + h(t.wallet) + '</td><td class="num">' + fmt(t.amount) + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="hint">Memo anchor only. This batch has no token transfers.</p>') +
      '<button type="button" class="btn btn-main" data-act="wallet-sign">Sign with Solana wallet</button>' +
      '<details><summary>Use the command-line signer</summary><div class="stack">' +
      '<button type="button" class="btn btn-quiet" data-act="download-request">Download pending.json</button>' +
      '<p class="hint">Review the plan and its SHA-256 before signing. The signer checks the batch and returns signed.json.</p>' +
      '<code class="url">npm run wallet:sign -- --request pending.json --expect-hash &lt;reviewed-plan-sha256&gt; --keypair &lt;local-keypair-path&gt; --out signed.json</code>' +
      '<label>Signed batch<textarea id="signed-tx" spellcheck="false" placeholder="Paste signed.json or the signed transaction in base64"></textarea></label>' +
      '<button type="button" class="btn btn-quiet" data-act="submit-signed">Submit signed batch</button></div></details></section>';
  }

  async function settleMarket(marketId, body = {}) {
    const result = await api('/api/markets/' + encodeURIComponent(marketId) + '/settle', { method: 'POST', operator: true, body });
    state.signingRequest = result.signingRequest || null;
    if (result.market?.id === state.selected) state.market = result.market;
    if (result.state === 'settling') state.msg = result.message || 'Waiting for Devnet confirmation. Choose Continue settlement to check again.';
  }

  async function signWithWallet(market) {
    const request = state.signingRequest;
    if (!request || simulated) return;
    const provider = window.phantom?.solana || window.solflare || window.solana;
    if (!provider || !provider.signTransaction || !window.solanaWeb3) throw new Error('Open a Solana wallet extension or use the command-line signer.');
    const wallet = request.poolWallet || request.wallet;
    const tx = window.solanaWeb3.Transaction.from(Uint8Array.from(atob(request.unsignedTransaction), (c) => c.charCodeAt(0)));
    if (wallet !== market.poolWallet || tx.feePayer?.toBase58() !== wallet) throw new Error('The signing request does not match this market’s organizer wallet.');
    await provider.connect();
    if (provider.publicKey?.toBase58() !== wallet) throw new Error('Switch your wallet to the organizer address shown in this request.');
    const signed = await provider.signTransaction(tx);
    await settleMarket(market.id, { batchIndex: request.batchIndex, signedTransaction: btoa(String.fromCharCode(...signed.serialize())) });
  }

  async function sampleMarket() {
    if (!simulated || !state.config || sampleWallets.length !== 3) return;
    const created = await api('/api/markets', { method: 'POST', operator: true, body: { question: 'Will the sample oracle report YES?', closesInMinutes: 10 } });
    state.selected = created.market.id;
    const path = '/api/markets/' + encodeURIComponent(state.selected);
    const stakes = [['YES', '4'], ['YES', '2'], ['NO', '3']];
    for (const [i, [side, amount]] of stakes.entries()) {
      const { bet } = await api(path + '/bet', { method: 'POST', body: { wallet: sampleWallets[i], side, amount } });
      const { signature } = await api('/api/sim/pay', { method: 'POST', body: { marketId: state.selected, betId: bet.id } });
      const proof = await api(path + '/bet/' + encodeURIComponent(bet.id) + '/verify', { method: 'POST', body: { signature } });
      if (proof.state !== 'confirmed') throw new Error('Could not verify the sample deposit for wallet ' + 'ABC'[i] + '.');
    }
  }

  function renderDetail() {
    const m = state.market;
    if (!m) return;
    $('#detail').innerHTML = '<div class="head"><div><h2>' + h(m.question) + '</h2><div class="sub mono">' + h(m.id) + ' · closes ' + h(when(m.closesAt)) + '</div></div>' + marketChip(m.status) + '</div>' +
      receiptBlock(m) + timeline(m) + '<p class="hint err" id="detail-msg" role="alert">' + h(state.msg) + '</p>' +
      '<div class="cards">' + poolCard(m) + betCard(m) + resolutionCard(m) + '</div>' +
      '<div class="section"><h3>Bets</h3>' + betsTable(m) + '</div>';
    const form = $('#bet-form');
    if (form) form.addEventListener('submit', onBet);
    $('#sample-wallet')?.addEventListener('change', (ev) => { if (ev.target.value) form.elements.wallet.value = ev.target.value; });
  }

  async function run(task) {
    if (state.busy) return;
    state.busy = true; state.msg = '';
    $('#detail').setAttribute('aria-busy', 'true');
    document.querySelectorAll('#detail button, #market-list button, #create-form button').forEach((b) => (b.disabled = true));
    try { await task(); } catch (e) { state.msg = (e.code ? e.code + ': ' : '') + e.message; }
    try { await loadMarkets(); } catch (e) { state.msg = state.msg || e.message; }
    state.busy = false; $('#detail').removeAttribute('aria-busy');
    if (state.market) renderDetail();
    renderList();
    $('#create-form button').disabled = false;
    const sample = $('[data-act="sample"]');
    if (sample) sample.disabled = false;
    if ($('#sample-msg')) $('#sample-msg').textContent = state.msg;
  }

  async function onBet(ev) {
    ev.preventDefault();
    const f = new FormData(ev.target);
    state.lastWallet = String(f.get('wallet') || '');
    await run(async () => {
      const res = await api('/api/markets/' + encodeURIComponent(state.selected) + '/bet', { method: 'POST', body: { wallet: f.get('wallet'), side: f.get('side'), amount: f.get('amount') } });
      state.quote = res.bet; state.verifyResult = null;
    });
  }
  async function verify(betId, signature) {
    const id = state.selected;
    const res = await api('/api/markets/' + encodeURIComponent(id) + '/bet/' + encodeURIComponent(betId) + '/verify', { method: 'POST', body: {signature} });
    if (id !== state.selected) return res;
    state.verifyResult = res;
    if (state.quote && state.quote.id === betId) state.quote = res.bet;
    return res;
  }

  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('button[data-pick], button[data-act], button[data-resolve], button[data-check]');
    if (!t || state.busy) return;
    if (t.dataset.pick) return run(() => { state.selected = t.dataset.pick; state.quote = null; state.verifyResult = null; state.signingRequest = null; });
    const m = state.market;
    if (t.dataset.check) return run(() => { state.quote = m.bets.find(b => b.id === t.dataset.check); return verify(t.dataset.check); });
    if (t.dataset.resolve) return run(() => api('/api/markets/' + encodeURIComponent(m.id) + '/resolve', { method: 'POST', operator: true, body: { outcome: t.dataset.resolve } }));
    const act = t.dataset.act;
    if (act === 'sample') return run(sampleMarket);
    if (act === 'verify') return run(() => verify(state.quote.id));
    if (act === 'sim-pay' || act === 'sim-wrong') {
      return run(async () => {
        const q = state.quote;
        const wrong = act === 'sim-wrong' ? fmt(BigInt(q.amountBaseUnits) + 1n) : undefined;
        const payment = await api('/api/sim/pay', { method: 'POST', body: { marketId: m.id, betId: q.id, amount: wrong } });
        await verify(q.id, payment.signature);
      });
    }
    if (act === 'settle') return run(() => settleMarket(m.id));
    if (act === 'download-request' && state.signingRequest) {
      const envelope = { state: 'awaiting_signature', market: m, signingRequest: state.signingRequest };
      const url = URL.createObjectURL(new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = 'pending.json'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    if (act === 'wallet-sign') return run(() => signWithWallet(m));
    if (act === 'submit-signed') return run(() => {
      let signedTransaction = $('#signed-tx').value.trim();
      if (!signedTransaction) throw new Error('Paste the signed transaction first.');
      if (signedTransaction.startsWith('{')) {
        const signed = JSON.parse(signedTransaction);
        if (signed.batchIndex !== state.signingRequest.batchIndex || typeof signed.signedTransaction !== 'string') throw new Error('The signed file must match the pending batch.');
        signedTransaction = signed.signedTransaction;
      }
      return settleMarket(m.id, { batchIndex: state.signingRequest.batchIndex, signedTransaction });
    });
    if (act === 'verify-receipt') return run(async () => { state.receiptCheck = await api('/api/receipts/' + encodeURIComponent(m.settlement.receiptId) + '/verify'); });
  });

  $('#create-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (state.busy) return;
    const f = new FormData(ev.target);
    const msg = $('#create-msg');
    msg.textContent = ''; msg.classList.remove('err');
    await run(async () => {
      const res = await api('/api/markets', { method: 'POST', operator: true, body: { question: f.get('question'), closesInMinutes: Number(f.get('closesInMinutes')) } });
      state.selected = res.market.id; state.quote = null; state.signingRequest = null; state.verifyResult = null; ev.target.reset();
    });
    if (state.msg) { msg.textContent = state.msg; msg.classList.add('err'); }
  });

  setInterval(() => {
    document.querySelectorAll('[data-expires]').forEach((el) => {
      const left = Math.round((new Date(el.dataset.expires).getTime() - Date.now()) / 1000);
      el.textContent = left > 0 ? 'in ' + Math.floor(left / 60) + 'm ' + String(left % 60).padStart(2, '0') + 's' : 'now (expired)';
    });
  }, 1000);
  // While a quote waits for payment, ask the server to look for it every 6 seconds.
  setInterval(() => {
    if (!simulated && !state.busy && !document.hidden && state.quote && state.quote.status === 'QUOTED') {
      const id = state.selected, betId = state.quote.id;
      verify(betId).then((r) => {
        if (id === state.selected && betId === state.quote?.id && !state.busy && r.bet.status !== 'QUOTED') return loadMarkets();
      }).catch(() => undefined);
    }
  }, 6000);

  loadConfig().then(loadMarkets).catch((e) => { $('#detail').innerHTML = '<p class="err">' + h(e.message) + '</p>'; });
})();
`;
