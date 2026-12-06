/**
 * Exact decimal <-> base-unit conversion for SPL token amounts.
 *
 * Amounts live as integer strings of base units in the store, the receipt and
 * every comparison, so nothing passes through a float.
 */

export class AmountError extends Error {}

const DECIMAL_RE = /^(?:0|[1-9]\d{0,11})(?:\.(\d{1,18}))?$/;

/** Parse a user-supplied decimal string ("0.10") into base units. */
export function parseAmount(input: unknown, decimals: number): bigint {
  if (typeof input !== 'string' && typeof input !== 'number') throw new AmountError('Enter a decimal amount.');
  const raw = String(input ?? '').trim();
  if (!raw) throw new AmountError('Enter an amount.');
  if (!DECIMAL_RE.test(raw)) throw new AmountError(`Amount must be a plain decimal such as 1.5, got "${raw}".`);
  const [whole, fracRaw = ''] = raw.split('.');
  if (fracRaw.length > decimals) {
    throw new AmountError(`This token has ${decimals} decimals; "${raw}" has more.`);
  }
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fracRaw.padEnd(decimals, '0') || '0');
}

/** Integer base units from a bigint or an integer string. */
export function units(value: bigint | string): bigint {
  if (typeof value === 'bigint') return value;
  if (!/^\d+$/.test(value)) throw new AmountError(`Base units must be an integer string, got "${value}".`);
  return BigInt(value);
}

/** Exact decimal with no trailing zeros, for the Solana Pay `amount` field: 1500000n -> "1.5". */
export function formatExact(value: bigint | string, decimals: number): string {
  const n = units(value);
  if (decimals === 0) return n.toString();
  const factor = 10n ** BigInt(decimals);
  const frac = n % factor;
  if (frac === 0n) return (n / factor).toString();
  return `${n / factor}.${frac.toString().padStart(decimals, '0').replace(/0+$/, '')}`;
}

/** Display string with at least two decimals: 1500000n -> "1.50". */
export function formatDisplay(value: bigint | string, decimals: number): string {
  if (decimals === 0) return formatExact(value, 0);
  const [whole, frac = ''] = formatExact(value, decimals).split('.');
  return `${whole}.${frac.padEnd(Math.min(2, decimals), '0')}`;
}
