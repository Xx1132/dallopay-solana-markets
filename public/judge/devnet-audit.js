// Independent read-only browser verifier for the published historical receipt.
// Its inputs are public. It calls two Solana read methods and never opens a wallet.
const GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const PLAN_HASH = '0d3d4dfa2beea7dd7b5ab30c59ee6d5cf7328c4b7c838e4ba72a0db535d80497';
const RECEIPT_ID = 'RC-20261206-21104731E07C6019';
const SETTLEMENT_SIGNATURE = '22KW3t7eM1zjx11hvpfq3ucqCKgjdoppfwVqek3889LzwHCFVin4WjAi7F88mdMSqzLyfzDDQAbm7wxzWc7pYYXH';
const SETTLEMENT_SLOT = 530108140;
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

function requireMatch(ok, message) {
  if (!ok) throw new Error(message);
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

async function hashPlan(plan) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(plan)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function expectedTransactions(evidence, hash) {
  const { receipt, deposits, settlementTransactions } = evidence;
  const { plan } = receipt;
  requireMatch(hash === PLAN_HASH && hash === receipt.hash && receipt.receiptId === RECEIPT_ID,
    'The supplied plan SHA-256 or receipt ID differs from the published evidence.');
  const [batch] = receipt.batches;
  const memo = `DPSR1 ${RECEIPT_ID} 1/1 sha256:${hash}`;
  requireMatch(evidence.network === 'solana-devnet' && receipt.batches.length === 1 &&
    batch.index === 1 && batch.memo === memo && batch.signature === SETTLEMENT_SIGNATURE && batch.slot === SETTLEMENT_SLOT &&
    settlementTransactions.length === 1 && settlementTransactions[0].signature === SETTLEMENT_SIGNATURE &&
    deposits.length === plan.bets.length, 'The document transaction index or settlement Memo is inconsistent.');
  const expected = plan.bets.map(bet => {
    const deposit = deposits.find(row => row.betId === bet.betId);
    requireMatch(deposit && deposit.signature === bet.signature && typeof deposit.reference === 'string' &&
      deposit.reference.length > 0, 'A deposit signature or reference is missing from the index.');
    return { kind: 'deposit', signature: bet.signature, memo: `DPSR bet ${bet.betId}`, signer: bet.wallet,
      reference: deposit.reference, transfers: [{ wallet: plan.poolWallet, amount: bet.amount }] };
  });
  expected.push({ kind: 'settlement', signature: batch.signature, memo, signer: plan.poolWallet,
    slot: batch.slot, transfers: plan.batches[0].transfers });
  return expected;
}

function verifyTransfers(tx, expected, token, instructions) {
  const keys = tx.transaction.message.accountKeys;
  const pre = tx.meta.preTokenBalances;
  const post = tx.meta.postTokenBalances;
  requireMatch(Array.isArray(pre) && Array.isArray(post), 'The transaction is missing SPL token balances.');
  const transfers = instructions.filter(ix => ix.programId === TOKEN_PROGRAM &&
    ['transfer', 'transferChecked'].includes(ix.parsed?.type));
  requireMatch(transfers.length === expected.transfers.length, 'Unexpected number of SPL transfers.');
  const deltas = new Map();
  const remaining = [...expected.transfers];
  for (const ix of transfers) {
    const { info } = ix.parsed;
    const source = keys.findIndex(key => key.pubkey === info.source);
    const destination = keys.findIndex(key => key.pubkey === info.destination);
    const sourceRow = pre.find(row => row.accountIndex === source);
    const destinationRow = post.find(row => row.accountIndex === destination);
    requireMatch(ix.parsed.type === 'transferChecked' && info.mint === token.mint &&
      info.tokenAmount?.decimals === token.decimals && sourceRow?.mint === token.mint &&
      sourceRow.owner === expected.signer && destinationRow?.mint === token.mint &&
      (info.authority ?? info.multisigAuthority) === expected.signer,
      'SPL mint, authority or token account owner differs from the receipt.');
    if (expected.reference) requireMatch(info.signers?.includes(expected.reference),
      'The signed transfer does not contain the recorded Solana Pay reference.');
    const index = remaining.findIndex(row => row.wallet === destinationRow.owner && row.amount === info.tokenAmount.amount);
    requireMatch(index !== -1, 'Recipient or transfer amount differs from the plan.');
    const [{ amount }] = remaining.splice(index, 1);
    deltas.set(source, (deltas.get(source) ?? 0n) - BigInt(amount));
    deltas.set(destination, (deltas.get(destination) ?? 0n) + BigInt(amount));
  }
  // Check the net movement of every recorded account of this mint. A recipient
  // ATA created by the transaction legitimately has no pre-token balance row.
  const indices = new Set([...pre, ...post].filter(row => row.mint === token.mint).map(row => row.accountIndex));
  for (const index of indices) {
    const before = pre.find(row => row.accountIndex === index);
    const after = post.find(row => row.accountIndex === index);
    requireMatch(after?.mint === token.mint && after.uiTokenAmount?.decimals === token.decimals &&
      (!before || (before.mint === after.mint && before.owner === after.owner && before.uiTokenAmount?.decimals === token.decimals)),
      'Token balance metadata changed or is incomplete.');
    const actual = BigInt(after.uiTokenAmount.amount) - BigInt(before?.uiTokenAmount.amount ?? '0');
    requireMatch(actual === (deltas.get(index) ?? 0n), 'A token-account balance differs by at least one base unit.');
  }
}

function verifyTransaction(tx, expected, token) {
  requireMatch(tx.transaction?.signatures?.[0] === expected.signature && tx.meta?.err === null,
    'RPC signature or successful execution does not match.');
  requireMatch(Number.isSafeInteger(tx.slot) && tx.slot > 0 &&
    (expected.kind === 'settlement' ? tx.slot === expected.slot : tx.slot <= SETTLEMENT_SLOT),
    'The finalized slot is inconsistent with this settlement.');
  const { accountKeys, instructions } = tx.transaction.message;
  requireMatch(accountKeys.some(key => key.pubkey === expected.signer && key.signer === true), 'Required wallet did not sign.');
  if (expected.reference) requireMatch(accountKeys.some(key => key.pubkey === expected.reference &&
    !key.signer && !key.writable), 'Missing read-only Solana Pay reference.');
  const all = [...instructions, ...(tx.meta.innerInstructions ?? []).flatMap(group => group.instructions)];
  const memos = all.filter(ix => ix.programId === MEMO_PROGRAM).map(ix => ix.parsed);
  requireMatch(memos.length === 1 && memos[0] === expected.memo, 'Memo program payload differs from the expected text.');
  verifyTransfers(tx, expected, token, all);
  return memos[0];
}

// Reuse a provider's genesis check only within a single button click. The
// primary route is the official Devnet RPC from the judge's own network. Fixed
// methods, signatures and options still come solely from the pinned proof.
function publicReader(fetchImpl) {
  const secondary = 'https://solana-devnet.api.onfinality.io/public';
  const direct = 'https://api.devnet.solana.com';
  let preferred = direct;
  const genesis = new Map();
  async function request(endpoint, method, params) {
    const response = await fetchImpl(endpoint, {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error('Devnet RPC HTTP ' + response.status);
    const body = await response.json();
    if (body.error || body.id !== 1 || body.result == null) throw new Error('Devnet RPC returned no usable result.');
    return body.result;
  }
  const readGenesis = endpoint => {
    if (!genesis.has(endpoint)) genesis.set(endpoint, request(endpoint, 'getGenesisHash', []));
    return genesis.get(endpoint);
  };
  return async (method, params) => {
    for (const endpoint of [preferred, preferred === direct ? secondary : direct]) {
      try {
        const cluster = await readGenesis(endpoint);
        if (method === 'getGenesisHash') {
          preferred = endpoint;
          return cluster;
        }
        if (cluster !== GENESIS) throw new Error('Wrong RPC cluster.');
        const transaction = await request(endpoint, method, params);
        preferred = endpoint;
        return transaction;
      } catch {
        // Transport errors, missing history and rate limiting get one independent read.
      }
    }
    throw new Error('Both live Devnet RPC routes were unavailable.');
  };
}

/** Re-reads the original four finalized transactions. No recorded verdict is used as proof. */
export async function runLiveAudit(evidence, { fetchImpl = fetch, rpc = publicReader(fetchImpl) } = {}) {
  const result = { status: 'mismatch', checkedAt: '', receiptId: RECEIPT_ID, planHash: null,
    precommit: 'not-recorded', memo: null, message: '', transactions: [] };
  const finish = (status, message) => ({ ...result, status, message, checkedAt: new Date().toISOString() });
  let expected;
  try {
    result.planHash = await hashPlan(evidence.receipt.plan);
    expected = expectedTransactions(evidence, result.planHash);
  } catch (error) {
    return finish('mismatch', error.message);
  }
  let genesis;
  try {
    genesis = await rpc('getGenesisHash', []);
  } catch {
    return finish('unavailable', 'Devnet RPC could not be reached. Retry the live audit.');
  }
  if (genesis !== GENESIS) return finish('mismatch', 'The RPC genesis hash does not identify Solana Devnet.');
  async function check(item) {
    const row = { kind: item.kind, signature: item.signature, slot: null, memo: null, status: 'unavailable', detail: '' };
    let tx;
    try {
      tx = await rpc('getTransaction', [item.signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
      if (!tx) throw new Error('Missing transaction');
    } catch {
      return { ...row, detail: 'Finalized transaction unavailable from Devnet RPC. Retry or inspect the Explorer.' };
    }
    row.slot = tx.slot ?? null;
    try {
      row.memo = verifyTransaction(tx, item, evidence.receipt.plan.token);
      return { ...row, status: 'verified', detail: item.kind === 'deposit'
        ? 'Finalized signature, payer, stake, reference and bet Memo match.'
        : 'Finalized signature, slot, plan Memo and every payout/fee base unit match.' };
    } catch (error) {
      return { ...row, status: 'mismatch', detail: error.message };
    }
  }
  // Avoid a four-request burst on shared Devnet RPC addresses.
  for (let offset = 0; offset < expected.length; offset += 2) {
    result.transactions.push(...await Promise.all(expected.slice(offset, offset + 2).map(check)));
  }
  result.memo = result.transactions.find(row => row.kind === 'settlement')?.memo ?? null;
  if (result.transactions.some(row => row.status === 'mismatch')) return finish('mismatch', 'One or more transactions differ from the receipt.');
  if (result.transactions.some(row => row.status === 'unavailable')) return finish('unavailable', 'RPC could not return all four finalized transactions.');
  return finish('verified', 'Four finalized transactions matched, including all base-unit movements and Memos.');
}
