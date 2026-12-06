import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Keypair } from '@solana/web3.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createApp, createRuntime, type Runtime } from '../src/server.js';

export const OPERATOR = 'test-operator-token-0123456789abcdef';

export class Clock {
  constructor(public t = Date.parse('2026-12-06T12:00:00Z')) {}
  now = () => new Date(this.t);
  advance(seconds: number) {
    this.t += seconds * 1000;
  }
}

export function wallet(): string {
  return Keypair.generate().publicKey.toBase58();
}

export function simConfig(env: Record<string, string> = {}): AppConfig {
  return loadConfig({ SOLANA_MODE: 'simulated', OPERATOR_TOKEN: OPERATOR, FEE_BPS: '200', DATA_DIR: '', ...env });
}

export function simRuntime(env: Record<string, string> = {}, clock = new Clock()): Runtime & { clock: Clock } {
  return { ...createRuntime(simConfig(env), { now: clock.now, confirmTimeoutMs: 50, pollMs: 5 }), clock };
}

/** Pay a bet from the simulated ledger the way a wallet would; overrides make it wrong on purpose. */
export function pay(rt: Runtime, betId: string, override: { amount?: bigint; from?: string; to?: string; mint?: string; reference?: string | null; failed?: boolean } = {}): string {
  const bet = rt.service.getBet(Object.values(rt.service.listMarkets()).find((m) => rt.service.betsFor(m.id).some((b) => b.id === betId))!.id, betId);
  const market = rt.service.getMarket(bet.marketId);
  return rt.ledger!.record({
    feePayer: override.from ?? bet.wallet,
    transfers: [
      {
        from: override.from ?? bet.wallet,
        to: override.to ?? market.poolWallet,
        mint: override.mint ?? market.token.mint,
        decimals: market.token.decimals,
        amount: override.amount ?? BigInt(bet.amountBaseUnits),
      },
    ],
    references: override.reference === null ? [] : [override.reference ?? bet.reference],
    memo: bet.memo,
    failed: override.failed,
  });
}

export async function listen(rt: Runtime): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createApp(rt).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    }),
  };
}

export async function call(url: string, path: string, options: { method?: string; body?: unknown; operator?: boolean } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.operator) headers['x-operator-token'] = OPERATOR;
  const res = await fetch(url + path, { method: options.method ?? 'GET', headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}
