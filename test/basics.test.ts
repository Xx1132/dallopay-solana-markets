import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AmountError, formatDisplay, formatExact, parseAmount } from '../src/amount.js';
import { canonicalHash, canonicalJson } from '../src/canonical.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { encodeTransferRequest, parseTransferRequest } from '../src/solana-pay.js';

test('amounts are exact base units, never floats', () => {
  assert.equal(parseAmount('1.5', 6), 1_500_000n);
  assert.equal(parseAmount('0.000001', 6), 1n);
  assert.equal(formatExact(1_500_000n, 6), '1.5');
  assert.equal(formatDisplay('2980000', 6), '2.98');
  assert.throws(() => parseAmount('0.0000001', 6), AmountError);
  assert.throws(() => parseAmount('1e3', 6), AmountError);
  assert.throws(() => parseAmount('-1', 6), AmountError);
  assert.throws(() => parseAmount('', 6), AmountError);
});

test('canonical JSON ignores key order and refuses values that would not round-trip', () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, 'x'] }), '{"a":[true,null,"x"],"b":1}');
  assert.equal(canonicalHash({ b: 1, a: 2 }), canonicalHash({ a: 2, b: 1 }));
  assert.throws(() => canonicalJson({ a: 1.5 }), TypeError);
  assert.throws(() => canonicalJson({ a: undefined }), TypeError);
  assert.throws(() => canonicalJson({ a: 10n }), TypeError);
});

test('canonical hash is stable against a fixed vector', () => {
  // printf '%s' '{"amount":"100","wallet":"w"}' | sha256sum
  assert.equal(canonicalJson({ wallet: 'w', amount: '100' }), '{"amount":"100","wallet":"w"}');
  assert.equal(canonicalHash({ wallet: 'w', amount: '100' }), '554ad927ca2540d07bcd421a32698f87a1c6c62b0e3171f7377e3aa0aabb4221');
});

test('Solana Pay transfer requests round-trip and carry exactly one reference', () => {
  const url = encodeTransferRequest({
    recipient: '7JKGkKEMw2F5Sf967Ddnd91CGrxFJ2HDEeDXeXud8VW4',
    amount: '1.5',
    splToken: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    reference: 'ErXnxivWjHNcQBSqUkXaKg6BrqCNvKToNJvNLjVZshin',
    label: 'DalloPay Markets',
    message: 'YES · Will it rain?',
    memo: 'DPSR bet BT-1',
  });
  assert.ok(url.startsWith('solana:7JKGkKEMw2F5Sf967Ddnd91CGrxFJ2HDEeDXeXud8VW4?amount=1.5&spl-token='));
  assert.ok(!url.includes('+'));
  const parsed = parseTransferRequest(url);
  assert.equal(parsed.amount, '1.5');
  assert.equal(parsed.message, 'YES · Will it rain?');
  assert.throws(() => parseTransferRequest(url + '&reference=11111111111111111111111111111111'));
});

test('mainnet is refused and devnet needs a pool key and an operator token', () => {
  assert.throws(() => loadConfig({ SOLANA_MODE: 'devnet', SOLANA_RPC_URL: 'https://api.mainnet-beta.solana.com' }), ConfigError);
  assert.throws(() => loadConfig({ SOLANA_MODE: 'devnet' }), /POOL_SECRET_KEY/);
  assert.throws(() => loadConfig({ SOLANA_MODE: 'mainnet' }), ConfigError);
  assert.throws(() => loadConfig({ SOLANA_MODE: 'simulated', FEE_BPS: '1500' }), ConfigError);
  const sim = loadConfig({ SOLANA_MODE: 'simulated' });
  assert.equal(sim.cluster, 'simulated');
  assert.equal(sim.dataDir, null);
});
