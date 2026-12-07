/**
 * MCP adapter: lets an AI agent drive the settlement rail as tools.
 *
 *   list_markets               read markets, pools and status
 *   create_bet_quote           get a Solana Pay link for a wallet's bet (moves no funds)
 *   verify_bet_payment         ask the rail to find and check the payment on chain
 *   resolve_and_settle_market  fix the outcome, pay winners, anchor the receipt (operator token)
 *   verify_settlement_receipt  re-hash a receipt and compare it with the on-chain memo
 *
 * The adapter talks to a running rail over HTTP (RAIL_URL). It holds no wallet
 * key: bettors sign in their own wallets, and settlement is signed by the rail's
 * organizer's external wallet in the default devnet mode. The operator token
 * authorizes a request to the rail and cannot sign a Solana transaction.
 *
 * Run: RAIL_URL=http://127.0.0.1:3000 [RAIL_OPERATOR_TOKEN=...] npm run mcp
 */

import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

export interface RailClient {
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown, operator?: boolean): Promise<unknown>;
}

export class RailHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function createRailClient(options: { baseUrl: string; operatorToken?: string; fetchImpl?: typeof fetch; timeoutMs?: number }): RailClient {
  const base = new URL(options.baseUrl);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) {
    throw new Error('RAIL_URL must be https, or http on a loopback address.');
  }
  if (base.username || base.password) throw new Error('RAIL_URL must not carry credentials.');
  const doFetch = options.fetchImpl ?? fetch;
  const request = async (path: string, init: RequestInit, operator: boolean) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (operator) {
      if (!options.operatorToken) throw new RailHttpError(401, 'operator_token_required', 'Set RAIL_OPERATOR_TOKEN for the MCP adapter to resolve and settle markets.');
      headers['x-operator-token'] = options.operatorToken;
    }
    const res = await doFetch(new URL(path, base), { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs ?? 120_000) });
    const body = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } };
    if (!res.ok && res.status !== 202) throw new RailHttpError(res.status, body.error?.code ?? 'http_error', body.error?.message ?? `HTTP ${res.status}`);
    return body;
  };
  return {
    get: (path) => request(path, { method: 'GET' }, false),
    post: (path, body, operator = false) => request(path, { method: 'POST', body: JSON.stringify(body ?? {}) }, operator),
  };
}

const enc = encodeURIComponent;

type Json = Record<string, unknown>;

function result(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }], structuredContent: data as Json };
}

function failure(error: unknown) {
  const e = error instanceof RailHttpError ? { code: error.code, status: error.status, message: error.message } : { code: 'adapter_error', message: error instanceof Error ? error.message : String(error) };
  return { content: [{ type: 'text' as const, text: JSON.stringify({ error: e }, null, 2) }], structuredContent: { error: e } as Json, isError: true };
}

async function safely(task: () => Promise<unknown>) {
  try {
    return result(await task());
  } catch (error) {
    return failure(error);
  }
}

function slimMarket(m: Json) {
  const stats = m.stats as Json | undefined;
  const settlement = m.settlement as Json | null | undefined;
  return {
    market_id: m.id,
    question: m.question,
    status: m.status,
    closes_at: m.closesAt,
    token: m.token,
    pool_wallet: m.poolWallet,
    fee_bps: m.feeBps,
    yes_pool_units: stats?.yesPool,
    no_pool_units: stats?.noPool,
    confirmed_bets: stats?.confirmedBets,
    outcome: (m.resolution as Json | undefined)?.outcome ?? null,
    receipt_id: settlement?.receiptId ?? null,
  };
}

export function createMcpServer(client: RailClient): McpServer {
  const server = new McpServer({ name: 'dallopay-prediction-settlement', version: '0.1.0' });

  server.registerTool(
    'list_markets',
    {
      title: 'List prediction markets',
      description: 'List markets on the DalloPay settlement rail with their status, YES/NO pools (token base units), and receipt id once settled.',
      inputSchema: { status: z.enum(['OPEN', 'RESOLVED', 'SETTLING', 'SETTLED']).optional().describe('Only markets in this status.') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ status }) =>
      safely(async () => {
        const { markets } = (await client.get('/api/markets')) as { markets: Json[] };
        return { markets: markets.filter((m) => !status || m.status === status).map(slimMarket) };
      }),
  );

  server.registerTool(
    'create_bet_quote',
    {
      title: 'Quote a bet as a Solana Pay link',
      description:
        'Create a bet quote: a Solana Pay transfer-request URL with a unique reference and an expiry. It moves no funds. The bettor opens the link in their own wallet and pays; the payment must come from `wallet` and match the amount exactly.',
      inputSchema: {
        market_id: z.string().min(4),
        wallet: z.string().min(32).max(44).describe('The bettor\'s Solana wallet address. Payouts go back to this wallet.'),
        side: z.enum(['YES', 'NO']),
        amount: z.string().regex(/^\d+(\.\d+)?$/).describe('Decimal token amount, e.g. "1.50".'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ market_id, wallet, side, amount }) =>
      safely(async () => {
        const { bet } = (await client.post(`/api/markets/${enc(market_id)}/bet`, { wallet, side, amount })) as { bet: Json };
        return { bet_id: bet.id, market_id: bet.marketId, wallet: bet.wallet, side: bet.side, amount: bet.amount, pay_url: bet.payUrl, reference: bet.reference, expires_at: bet.expiresAt, status: bet.status };
      }),
  );

  server.registerTool(
    'verify_bet_payment',
    {
      title: 'Verify a bet payment on chain',
      description:
        'Ask the rail to find the bet\'s payment by its reference and check pool, mint, exact amount, payer and timing. Returns state confirmed, pending, rejected or expired with a code such as amount_mismatch, duplicate_signature, payer_mismatch or quote_expired. An optional signature is only a hint; it is fetched and checked, never trusted.',
      inputSchema: { market_id: z.string().min(4), bet_id: z.string().min(4), signature: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ market_id, bet_id, signature }) =>
      safely(async () => {
        const r = (await client.post(`/api/markets/${enc(market_id)}/bet/${enc(bet_id)}/verify`, signature ? { signature } : {})) as Json & { bet: Json };
        return { state: r.state, code: r.code, detail: r.detail, bet_id: r.bet.id, status: r.bet.status, payment: r.bet.payment, explorer_url: r.bet.explorerUrl, rejected_attempts: r.bet.rejectedAttempts };
      }),
  );

  server.registerTool(
    'resolve_and_settle_market',
    {
      title: 'Resolve a market and settle the winners',
      description:
        'Operator action. Fix a YES/NO outcome and prepare pro-rata payouts and their Memo. In external signing mode, return the exact unsigned batch for the organizer wallet. Resume with that signed transaction to broadcast devnet test tokens. Repeat until settled.',
      inputSchema: {
        market_id: z.string().min(4), outcome: z.enum(['YES', 'NO']), note: z.string().max(200).optional(),
        signed_batch: z.object({ batchIndex: z.number().int().nonnegative(), signedTransaction: z.string().min(1).max(1700) }).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ market_id, outcome, note, signed_batch }) =>
      safely(async () => {
        await client.post(`/api/markets/${enc(market_id)}/resolve`, { outcome, note }, true);
        const r = (await client.post(`/api/markets/${enc(market_id)}/settle`, signed_batch ?? {}, true)) as { state: string; message?: string; signingRequest?: Json; market: Json };
        const s = r.market.settlement as Json | null;
        const resolution = r.market.resolution as Json;
        return {
          state: r.state,
          signing_request: r.signingRequest ?? null,
          wallet_signing_envelope: r.signingRequest ? { state: r.state, signingRequest: r.signingRequest, market: r.market } : undefined,
          message: r.message ?? null,
          market_id,
          outcome,
          payouts: (resolution.preview as Json).payouts,
          fee_units: (resolution.preview as Json).fee,
          receipt_id: s?.receiptId ?? null,
          receipt_hash: s?.hash ?? null,
          batches: s?.batches ?? [],
        };
      }),
  );

  server.registerTool(
    'verify_settlement_receipt',
    {
      title: 'Verify a settlement receipt',
      description: 'Re-hash the receipt (sha256 of its canonical JSON) and compare it with the memo in every settlement transaction, and check that each transaction\'s transfers match the plan.',
      inputSchema: { receipt_id: z.string().min(4) },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ receipt_id }) => safely(() => client.get(`/api/receipts/${enc(receipt_id)}/verify`)),
  );

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const client = createRailClient({ baseUrl: process.env.RAIL_URL || 'http://127.0.0.1:3000', operatorToken: process.env.RAIL_OPERATOR_TOKEN || undefined });
  await createMcpServer(client).connect(new StdioServerTransport());
}
