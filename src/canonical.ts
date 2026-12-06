/**
 * Canonical JSON and its sha256: the bytes a settlement receipt commits to.
 *
 * Rules: object keys sorted by UTF-16 code unit, no whitespace, strings and
 * safe integers and booleans and null only. Amounts are integer strings, so
 * two implementations that follow these rules produce the same bytes.
 */

import { createHash } from 'node:crypto';

export type Canonical = string | number | boolean | null | Canonical[] | { [key: string]: Canonical };

export function canonicalJson(value: unknown): string {
  return encode(value, '$');
}

function encode(value: unknown, path: string): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError(`${path}: only safe integers are canonical, got ${value}`);
    return String(value);
  }
  if (Array.isArray(value)) return `[${Array.from(value, (item, i) => encode(item, `${path}[${i}]`)).join(',')}]`;
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError(`${path}: expected a plain JSON object`);
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [key, item] of entries) {
      if (item === undefined) throw new TypeError(`${path}.${key}: undefined is not canonical`);
    }
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${encode(item, `${path}.${key}`)}`).join(',')}}`;
  }
  throw new TypeError(`${path}: ${typeof value} is not canonical`);
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function canonicalHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}
