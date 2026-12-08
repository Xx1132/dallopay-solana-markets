// Trust strip and Busan flow for the judge site.
// 1. The dallopay.com/api/v1 badge reads /status/dallopay-catalog, which the Worker answers by
//    asking the production public API server-side (the API refuses browser requests from other origins).
// 2. The three Busan flow cards follow the one-click checkout through the 'dallo:checkout' events
//    dashboard.js emits. Every figure comes from the checkout module; nothing is invented here.
import { formatDisplay } from './amount.js';
import { L, lang, onLanguage } from './i18n.js';
import { DEMO_KRW_PER_USDC, PRESETS, USDC_DECIMALS, fiatToUsdcUnits } from './merchant-checkout.js';

const $ = id => document.getElementById(id);
const short = value => value && value.length > 14 ? value.slice(0, 6) + '…' + value.slice(-4) : value ?? '';

// --- Live catalog badge -------------------------------------------------------------------------
let catalog = null;
function renderCatalog() {
  const badge = $('catalog-badge');
  const state = $('catalog-state');
  if (!badge || !state || !catalog) return;
  state.removeAttribute('data-i18n');
  const time = new Date(catalog.checkedAt).toLocaleTimeString(lang() === 'en' ? 'en-US' : 'ko-KR', { hour: '2-digit', minute: '2-digit' });
  if (catalog.ok) {
    badge.dataset.state = 'ok';
    state.textContent = L(`실시간 카탈로그 연결 · 네트워크 ${catalog.networks} · 자산 ${catalog.assets} · ${time} 확인`,
      `Live catalog connected · ${catalog.networks} networks · ${catalog.assets} assets · checked ${time}`);
    badge.title = L(`응답 ${catalog.latencyMs ?? '?'} ms · 결제 가능 자산 ${catalog.availableAssets}개`,
      `Answered in ${catalog.latencyMs ?? '?'} ms · ${catalog.availableAssets} assets open for payment`);
  } else {
    badge.dataset.state = 'down';
    state.textContent = L(`카탈로그 응답 없음 · ${time} 확인`, `Catalog not answering · checked ${time}`);
    badge.title = catalog.httpStatus ? 'HTTP ' + catalog.httpStatus : '';
  }
}
async function readCatalog() {
  if (document.hidden) return;
  try {
    const response = await fetch('./status/dallopay-catalog', { cache: 'no-store', credentials: 'omit' });
    catalog = response.ok ? await response.json() : { ok: false, checkedAt: new Date().toISOString(), httpStatus: response.status };
  } catch {
    catalog = { ok: false, checkedAt: new Date().toISOString(), httpStatus: null };
  }
  renderCatalog();
}

// --- Busan flow cards ---------------------------------------------------------------------------
const STATES = { idle: ['대기', 'Waiting'], active: ['진행 중', 'In progress'], done: ['완료', 'Done'], failed: ['거절', 'Rejected'] };
const flow = { preset: 'busan-cafe', stages: { pay: 'idle', lock: 'idle', receipt: 'idle' }, facts: {} };

function fiatText(preset) {
  const n = preset.currency === 'KRW' ? preset.fiatMinor.toLocaleString('ko-KR') : (preset.fiatMinor / 100).toFixed(2);
  return preset.currency === 'KRW' ? L(`${n}원`, `₩${n}`) : `$${n}`;
}

function renderFlow() {
  const list = $('busan-flow');
  if (!list) return;
  const preset = PRESETS[flow.preset];
  const krw = preset.currency === 'KRW';
  const units = fiatToUsdcUnits(preset.currency, preset.fiatMinor);
  const usdc = formatDisplay(units, USDC_DECIMALS);
  const rate = DEMO_KRW_PER_USDC.toLocaleString('ko-KR');
  const f = flow.facts;
  list.dataset.flowPreset = flow.preset;
  const cards = {
    pay: {
      title: krw ? L('외국인 고객 USDC 결제', 'Foreign customer pays in USDC') : L('해외 거래처 USDC 결제', 'Overseas client pays in USDC'),
      text: flow.stages.pay === 'done'
        ? L(`서명 ${short(f.signature)} (시뮬레이션) · ${usdc} USDC 전송`, `Signature ${short(f.signature)} (simulated) · ${usdc} USDC sent`)
        : L(`해외 지갑이 Solana Pay 요청으로 ${usdc} USDC를 보냅니다.`, `An overseas wallet sends ${usdc} USDC through the Solana Pay request.`),
    },
    lock: {
      title: krw ? L('환율 락', 'Rate lock') : L('달러 1:1 락', 'USD 1:1 lock'),
      text: flow.stages.lock === 'done'
        ? L(`${units} base units 정확히 일치 · Memo의 인보이스 해시 재계산 일치 · ${f.checks}개 항목 통과`,
          `Exactly ${units} base units · invoice hash in the Memo recomputed and matched · ${f.checks} checks passed`)
        : krw
          ? L(`1 USDC = ${rate}원을 인보이스 SHA-256에 고정하고, 받은 금액을 base unit까지 대조합니다.`,
            `1 USDC = ₩${rate} is fixed inside the invoice SHA-256, and the amount received is matched to the base unit.`)
          : L('$1 = 1 USDC를 인보이스 SHA-256에 고정하고, 받은 금액을 base unit까지 대조합니다.',
            '$1 = 1 USDC is fixed inside the invoice SHA-256, and the amount received is matched to the base unit.'),
    },
    receipt: {
      title: krw ? L('부산 가맹점 원화 기준 영수증', 'Busan merchant receipt in KRW terms') : L('부산 가맹점 달러 기준 영수증', 'Busan merchant receipt in USD terms'),
      text: flow.stages.receipt === 'done'
        ? L(`${f.receiptNo} · ${fiatText(preset)} = ${usdc} USDC · SHA-256 ${f.receiptHash.slice(0, 12)}…`,
          `${f.receiptNo} · ${fiatText(preset)} = ${usdc} USDC · SHA-256 ${f.receiptHash.slice(0, 12)}…`)
        : L(`${fiatText(preset)} 주문 금액을 기준으로 영수증을 발급합니다. 가맹점이 받는 것은 USDC입니다.`,
          `The receipt is issued against the ${fiatText(preset)} order price. The merchant receives USDC.`),
    },
  };
  for (const [stage, card] of Object.entries(cards)) {
    const item = list.querySelector(`[data-stage="${stage}"]`);
    item.dataset.state = flow.stages[stage];
    $(`flow-${stage}-t`).textContent = card.title;
    $(`flow-${stage}`).textContent = card.text;
    const label = $(`flow-${stage}-s`);
    label.removeAttribute('data-i18n');
    label.textContent = L(...STATES[flow.stages[stage]]);
  }
}

document.addEventListener('dallo:checkout', event => {
  const { stage, ...detail } = event.detail ?? {};
  if (stage === 'start') {
    flow.preset = detail.preset in PRESETS ? detail.preset : 'busan-cafe';
    flow.stages = { pay: 'active', lock: 'idle', receipt: 'idle' };
    flow.facts = {};
  } else if (stage === 'paid') {
    flow.facts.signature = detail.signature;
    flow.stages.pay = 'done';
    flow.stages.lock = 'active';
  } else if (stage === 'verified') {
    flow.facts.checks = detail.checks;
    flow.stages.lock = 'done';
    flow.stages.receipt = 'active';
  } else if (stage === 'receipt') {
    flow.facts.receiptNo = detail.receipt.receiptNo;
    flow.facts.receiptHash = detail.receiptHash;
    flow.stages.receipt = 'done';
  } else if (stage === 'error') {
    for (const key of Object.keys(flow.stages)) if (flow.stages[key] === 'active') flow.stages[key] = 'failed';
  } else return;
  renderFlow();
});

onLanguage(() => { renderFlow(); renderCatalog(); });
renderFlow();
readCatalog();
setInterval(readCatalog, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && catalog && Date.now() - Date.parse(catalog.checkedAt) > 60_000) readCatalog(); });
