// DalloPay 10-second self-check. No install, no wallet, no keys: Node 18+ only.
//
//   curl -s https://raw.githubusercontent.com/Xx1132/dallopay-solana-markets/main/scripts/verify.mjs | node --input-type=module -
//
// 1. Downloads the published receipt (docs/devnet-receipt.json) and recomputes its plan SHA-256.
// 2. Reads the four finalized Solana Devnet transactions behind it from public RPC (genesis hash checked)
//    and checks every signer, reference, base-unit transfer and the Memo
//    "DPSR1 <receipt> 1/1 sha256:<plan hash>" against the recomputed hash.
// 3. Recomputes the DPAY1 checkout Memo "DPAY1 <order> sha256:<invoice hash>" for the public sample
//    invoice and shows that changing one field (4,500 -> 4,501 KRW) breaks the hash.
//    The sample is not on chain. To check a DPAY1 payment you made on Devnet:
//      node scripts/verify.mjs --dpay1 <signature> --invoice <invoice.json path or URL>
//
// Read-only: it only calls getGenesisHash and getTransaction. Exit code 0 means every check passed.

const REPO_RAW = 'https://raw.githubusercontent.com/Xx1132/dallopay-solana-markets/main';
export const GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const PLAN_HASH = '0d3d4dfa2beea7dd7b5ab30c59ee6d5cf7328c4b7c838e4ba72a0db535d80497';
export const RECEIPT_ID = 'RC-20261206-21104731E07C6019';
const SETTLEMENT_SIGNATURE = '22KW3t7eM1zjx11hvpfq3ucqCKgjdoppfwVqek3889LzwHCFVin4WjAi7F88mdMSqzLyfzDDQAbm7wxzWc7pYYXH';
const SETTLEMENT_SLOT = 530108140;
const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MEMO_PROGRAMS = new Set(['MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo']);
const RPCS = ['https://api.devnet.solana.com', 'https://solana-devnet.gateway.tatum.io'];

/** Public sample of a Busan cafe order. Same schema as src/merchant-checkout.ts createOrder(). Not on chain. */
export const SAMPLE_INVOICE = Object.freeze({
  schema: 'dallopay.checkout-invoice/v1', orderNo: 'DP-20261208-B5AN', merchant: '\ud574\uc6b4\ub300 \ub370\ubaa8 \uce74\ud398 (\uac00\uc0c1 \uac00\ub9f9\uc810)',
  merchantWallet: '7JKGkKEMw2F5Sf967Ddnd91CGrxFJ2HDEeDXeXud8VW4', item: '\uc544\uba54\ub9ac\uce74\ub178 1\uc794', fiatCurrency: 'KRW', fiatMinor: 4500,
  krwPerUsdc: 1400, mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', amountUnits: '3214286',
  reference: 'ErXnxivWjHNcQBSqUkXaKg6BrqCNvKToNJvNLjVZshin', cluster: 'devnet', createdAt: '2026-12-08T00:00:00.000Z',
});

const fail = message => { throw new Error(message); };
const need = (ok, message) => { if (!ok) fail(message); };

/** Canonical JSON: sorted keys, no whitespace, safe integers only (src/canonical-json.ts). */
export function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') { need(Number.isSafeInteger(value), 'Non-integer number in canonical JSON.'); return String(value); }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => {
      need(value[k] !== undefined, `undefined at ${k}`);
      return JSON.stringify(k) + ':' + canonicalJson(value[k]);
    }).join(',') + '}';
  }
  return fail(`${typeof value} is not canonical`);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export const dpay1Memo = (orderNo, hash) => `DPAY1 ${orderNo} sha256:${hash}`;

/** Devnet JSON-RPC with the official route first and one independent fallback; each route must prove Devnet genesis. */
export function devnetRpc(fetchImpl = fetch, endpoints = RPCS) {
  const genesis = new Map();
  async function call(endpoint, method, params) {
    const res = await fetchImpl(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) fail('HTTP ' + res.status);
    const body = await res.json();
    if (body.error || body.result == null) fail('RPC returned no result');
    return body.result;
  }
  return async (method, params) => {
    let last;
    for (const endpoint of endpoints) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (!genesis.has(endpoint)) genesis.set(endpoint, call(endpoint, 'getGenesisHash', []));
          const cluster = await genesis.get(endpoint).catch(e => { genesis.delete(endpoint); throw e; });
          if (cluster !== GENESIS) fail('RPC is not Solana Devnet');
          if (method === 'getGenesisHash') return cluster;
          return await call(endpoint, method, params);
        } catch (error) {
          last = error;
          await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
        }
      }
    }
    throw new Error('Devnet RPC unavailable: ' + (last?.message ?? 'unknown'));
  };
}

const allInstructions = tx => [...tx.transaction.message.instructions,
  ...(tx.meta?.innerInstructions ?? []).flatMap(g => g.instructions)];
const memosOf = tx => allInstructions(tx).filter(ix => MEMO_PROGRAMS.has(ix.programId))
  .map(ix => typeof ix.parsed === 'string' ? ix.parsed : ix.parsed?.info?.memo).filter(m => typeof m === 'string');

/** The four transactions the published receipt claims, derived from the receipt and the pinned hash only. */
export function expectedTransactions(evidence, hash) {
  const { receipt, deposits, settlementTransactions } = evidence;
  const { plan } = receipt;
  need(hash === PLAN_HASH && hash === receipt.hash && receipt.receiptId === RECEIPT_ID,
    'Recomputed plan SHA-256 or receipt ID differs from the pinned proof.');
  const [batch] = receipt.batches;
  const memo = `DPSR1 ${RECEIPT_ID} 1/1 sha256:${hash}`;
  need(evidence.network === 'solana-devnet' && receipt.batches.length === 1 && batch.memo === memo &&
    batch.signature === SETTLEMENT_SIGNATURE && batch.slot === SETTLEMENT_SLOT && settlementTransactions.length === 1 &&
    settlementTransactions[0].signature === SETTLEMENT_SIGNATURE && deposits.length === plan.bets.length,
    'Receipt transaction index or settlement Memo is inconsistent.');
  const out = plan.bets.map(bet => {
    const deposit = deposits.find(row => row.betId === bet.betId);
    need(deposit && deposit.signature === bet.signature && deposit.reference, 'Deposit index is incomplete.');
    return { kind: 'deposit', label: `bet ${bet.betId.slice(-6)}`, signature: bet.signature, memo: `DPSR bet ${bet.betId}`,
      signer: bet.wallet, reference: deposit.reference, transfers: [{ wallet: plan.poolWallet, amount: bet.amount }] };
  });
  out.push({ kind: 'settlement', label: 'payout + fee', signature: batch.signature, memo, signer: plan.poolWallet,
    slot: batch.slot, transfers: plan.batches[0].transfers });
  return out;
}

/** Same rules as public/judge/devnet-audit.js: every transfer and every token-account delta, to the base unit. */
export function checkTransaction(tx, expected, token) {
  need(tx?.transaction?.signatures?.[0] === expected.signature && tx.meta?.err === null, 'signature or success differs');
  need(Number.isSafeInteger(tx.slot) && (expected.kind === 'settlement' ? tx.slot === expected.slot : tx.slot <= SETTLEMENT_SLOT),
    'finalized slot is inconsistent');
  const keys = tx.transaction.message.accountKeys;
  need(keys.some(k => k.pubkey === expected.signer && k.signer === true), 'required wallet did not sign');
  if (expected.reference) need(keys.some(k => k.pubkey === expected.reference && !k.signer && !k.writable), 'Solana Pay reference missing');
  const memos = memosOf(tx);
  need(memos.length === 1 && memos[0] === expected.memo, `Memo differs (on chain: ${JSON.stringify(memos)})`);
  const pre = tx.meta.preTokenBalances ?? [];
  const post = tx.meta.postTokenBalances ?? [];
  const transfers = allInstructions(tx).filter(ix => ix.programId === TOKEN_PROGRAM && ['transfer', 'transferChecked'].includes(ix.parsed?.type));
  need(transfers.length === expected.transfers.length, 'unexpected number of SPL transfers');
  const remaining = [...expected.transfers];
  const deltas = new Map();
  for (const ix of transfers) {
    const { info } = ix.parsed;
    const src = keys.findIndex(k => k.pubkey === info.source);
    const dst = keys.findIndex(k => k.pubkey === info.destination);
    const srcRow = pre.find(r => r.accountIndex === src);
    const dstRow = post.find(r => r.accountIndex === dst);
    need(ix.parsed.type === 'transferChecked' && info.mint === token.mint && info.tokenAmount?.decimals === token.decimals &&
      srcRow?.owner === expected.signer && dstRow?.mint === token.mint && (info.authority ?? info.multisigAuthority) === expected.signer,
      'mint, authority or token-account owner differs');
    if (expected.reference) need(info.signers?.includes(expected.reference), 'transfer does not carry the reference');
    const i = remaining.findIndex(r => r.wallet === dstRow.owner && r.amount === info.tokenAmount.amount);
    need(i !== -1, 'recipient or base-unit amount differs from the plan');
    const [{ amount }] = remaining.splice(i, 1);
    deltas.set(src, (deltas.get(src) ?? 0n) - BigInt(amount));
    deltas.set(dst, (deltas.get(dst) ?? 0n) + BigInt(amount));
  }
  for (const index of new Set([...pre, ...post].filter(r => r.mint === token.mint).map(r => r.accountIndex))) {
    const before = pre.find(r => r.accountIndex === index);
    const after = post.find(r => r.accountIndex === index);
    need(after, 'token balance row missing');
    need(BigInt(after.uiTokenAmount.amount) - BigInt(before?.uiTokenAmount.amount ?? '0') === (deltas.get(index) ?? 0n),
      'a token balance moved by an amount the plan does not explain');
  }
  return memos[0];
}

/** Verify a DPAY1 checkout payment: the on-chain Memo hash must equal the recomputed invoice hash, and the merchant must receive the exact amount. */
export async function checkDpay1(tx, invoice) {
  const hash = await sha256Hex(canonicalJson(invoice));
  need(tx?.meta?.err === null, 'transaction failed or missing');
  const memos = memosOf(tx);
  need(memos.length === 1, `expected exactly one Memo, found ${memos.length}`);
  const match = /^DPAY1 (\S+) sha256:([0-9a-f]{64})$/.exec(memos[0]);
  need(match, `Memo is not DPAY1: ${JSON.stringify(memos[0])}`);
  need(match[1] === invoice.orderNo, 'order number differs');
  need(match[2] === hash, `memo_hash_mismatch: chain ${match[2].slice(0, 12)}\u2026 vs invoice ${hash.slice(0, 12)}\u2026`);
  const keys = tx.transaction.message.accountKeys;
  need(keys.some(k => k.pubkey === invoice.reference && !k.signer && !k.writable), 'reference_mismatch');
  const balances = [...(tx.meta.postTokenBalances ?? []), ...(tx.meta.preTokenBalances ?? [])];
  const paid = allInstructions(tx).some(ix => {
    if (!TOKEN_PROGRAMS.has(ix.programId) || !['transfer', 'transferChecked'].includes(ix.parsed?.type)) return false;
    const info = ix.parsed.info;
    const row = balances.find(b => b.accountIndex === keys.findIndex(k => k.pubkey === info.destination));
    return row?.owner === invoice.merchantWallet && (row?.mint ?? info.mint) === invoice.mint &&
      (info.tokenAmount?.amount ?? info.amount) === invoice.amountUnits;
  });
  need(paid, 'no exact transfer of the invoice amount to the merchant');
  return { memo: memos[0], hash };
}

async function loadJson(source, fetchImpl) {
  if (/^https:\/\//.test(source)) {
    const res = await fetchImpl(source, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) fail(`${source} HTTP ${res.status}`);
    return res.json();
  }
  const { readFile } = await import('node:fs/promises');
  return JSON.parse(await readFile(source, 'utf8'));
}

const color = process.stdout?.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => color ? `\x1b[${code}m${text}\x1b[0m` : text;
const ok = text => console.log(paint('32', '  \u2713 ') + text);
const bad = text => console.log(paint('31', '  \u2717 ') + text);
const head = text => console.log('\n' + paint('1', text));
const dim = text => console.log(paint('2', '    ' + text));
const explorer = sig => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

export async function main(argv = [], { fetchImpl = fetch, rpc = devnetRpc(fetchImpl) } = {}) {
  const started = Date.now();
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  let failures = 0;
  const step = async (label, fn) => {
    try { const note = await fn(); ok(label); if (note) dim(note); return true; }
    catch (error) { failures++; bad(`${label} \u2014 ${error.message}`); return false; }
  };
  console.log(paint('1', 'DalloPay \u00b7 Solana Devnet self-check (read-only, no wallet)'));

  head('1) Published receipt \u2192 plan SHA-256 (\uacf5\uac1c \uc601\uc218\uc99d \ud574\uc2dc \uc7ac\uacc4\uc0b0)');
  const evidenceSource = arg('--evidence') ?? `${REPO_RAW}/docs/devnet-receipt.json`;
  let evidence, planHash, expected;
  await step(`Downloaded ${evidenceSource.replace(REPO_RAW + '/', '')}`, async () => { evidence = await loadJson(evidenceSource, fetchImpl); });
  if (evidence) {
    await step('Recomputed sha256(canonical plan) = pinned hash', async () => {
      planHash = await sha256Hex(canonicalJson(evidence.receipt.plan));
      expected = expectedTransactions(evidence, planHash);
      return `sha256:${planHash}`;
    });
  }

  head('2) Finalized Devnet transactions (Devnet \uc2e4\uac70\ub798 \uc7ac\uc870\ud68c)');
  if (expected) {
    const genesisOk = await step('RPC genesis hash is Solana Devnet', async () => {
      need(await rpc('getGenesisHash', []) === GENESIS, 'wrong cluster');
      return GENESIS;
    });
    if (genesisOk) {
      for (const item of expected) {
        await step(`${item.kind.padEnd(10)} ${item.label.padEnd(13)} ${item.signature.slice(0, 10)}\u2026`, async () => {
          const tx = await rpc('getTransaction', [item.signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
          const memo = checkTransaction(tx, item, evidence.receipt.plan.token);
          return `slot ${tx.slot} \u00b7 Memo "${memo.length > 60 ? memo.slice(0, 57) + '\u2026' : memo}"\n    ${explorer(item.signature)}`;
        });
      }
    }
  } else {
    bad('Skipped: the receipt did not verify.');
    failures++;
  }

  head('3) DPAY1 checkout Memo hash (DPAY1 Memo \ud574\uc2dc \uaddc\uce59)');
  const signature = arg('--dpay1');
  if (signature) {
    const invoiceSource = arg('--invoice');
    await step(`DPAY1 payment ${signature.slice(0, 10)}\u2026 matches its invoice`, async () => {
      need(invoiceSource, '--invoice <file or https URL> is required with --dpay1');
      const invoice = await loadJson(invoiceSource, fetchImpl);
      const tx = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
      const { memo } = await checkDpay1(tx, invoice);
      return `Memo "${memo}"\n    ${explorer(signature)}`;
    });
  } else {
    const hash = await sha256Hex(canonicalJson(SAMPLE_INVOICE));
    await step('Sample invoice \u2192 DPAY1 Memo recomputed', async () => `${dpay1Memo(SAMPLE_INVOICE.orderNo, hash)}`);
    await step('Changing 4,500 \u2192 4,501 KRW breaks the hash (memo_hash_mismatch)', async () => {
      const tampered = await sha256Hex(canonicalJson({ ...SAMPLE_INVOICE, fiatMinor: 4501 }));
      need(tampered !== hash, 'hash did not change');
      return `sha256:${tampered.slice(0, 16)}\u2026 \u2260 sha256:${hash.slice(0, 16)}\u2026`;
    });
    dim('Offline sample, not an on-chain payment. Verify your own Devnet DPAY1 payment with:');
    dim('node scripts/verify.mjs --dpay1 <signature> --invoice <invoice.json>');
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log('\n' + (failures === 0
    ? paint('32;1', `PASS \u00b7 all checks passed in ${seconds}s`)
    : paint('31;1', `FAIL \u00b7 ${failures} check(s) failed in ${seconds}s`)));
  return failures;
}

// Run unless imported by the test suite.
if (!globalThis.__DPAY_VERIFY_IMPORT__) {
  const argv = process.argv.slice(2).filter(a => a !== '-');
  main(argv).then(failures => { process.exitCode = failures ? 1 : 0; }, error => { console.error(error); process.exitCode = 1; });
}
