/**
 * HTTP API and dashboard.
 *
 *   GET  /api/config                         mode, token, pool and fee wallets
 *   GET  /api/markets                        markets with pool totals
 *   POST /api/markets                        create a market            (operator)
 *   GET  /api/markets/:id                    market, bets, settlement
 *   POST /api/markets/:id/bet                quote a bet: Solana Pay link + reference
 *   POST /api/markets/:id/bet/:betId/verify  check the bet's payment on chain
 *   POST /api/markets/:id/resolve            fix the outcome and payouts (operator)
 *   POST /api/markets/:id/settle             send payouts + memo receipt (operator)
 *   GET  /api/receipts/:id                   receipt JSON
 *   GET  /api/receipts/:id/verify            re-hash + read the memos back from chain
 *   POST /api/receipts/verify                verify a receipt JSON you hold
 *   POST /api/sim/pay                        simulated wallet payment (SIMULATED mode only)
 */

import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Connection, PublicKey } from '@solana/web3.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { parseAmount } from './amount.js';
import { explorerAddress, explorerTx, RpcReader, type ChainReader, type SettlementSender } from './chain.js';
import { isWallet, loadConfig, type AppConfig } from './config.js';
import { DevnetSender } from './devnet.js';
import { receiptInputSchema } from './receipt.js';
import { MarketService, publicBatch, RailError } from './service.js';
import { SimulatedLedger, simulatedSender } from './simulated.js';
import { Store } from './store.js';
import type { Bet, Market } from './types.js';
import { dashboardHtml } from './ui.js';

export interface Runtime {
  config: AppConfig;
  service: MarketService;
  reader: ChainReader;
  ledger: SimulatedLedger | null;
}

export function createRuntime(config: AppConfig, options: { now?: () => Date; confirmTimeoutMs?: number; pollMs?: number } = {}): Runtime {
  const store = new Store(config.dataDir);
  let reader: ChainReader;
  let sender: SettlementSender;
  let ledger: SimulatedLedger | null = null;
  if (config.mode === 'simulated') {
    ledger = new SimulatedLedger(options.now);
    reader = ledger;
    sender = simulatedSender(ledger, config.poolWallet);
  } else {
    reader = new RpcReader(config.rpcUrl);
    sender = new DevnetSender(new Connection(config.rpcUrl, 'confirmed'), config.poolSigner ?? new PublicKey(config.poolWallet));
  }
  const settlementReader = ledger ?? new RpcReader(config.rpcUrl, fetch, 'finalized');
  const service = new MarketService({ config, store, reader, settlementReader, sender, now: options.now, confirmTimeoutMs: options.confirmTimeoutMs, pollMs: options.pollMs });
  return { config, service, reader, ledger };
}

function betView(service: MarketService, bet: Bet, cluster: string) {
  return {
    ...bet,
    payUrl: bet.status === 'QUOTED' ? service.payUrl(bet) : null,
    qrPath: bet.status === 'QUOTED' ? `/qr/${bet.id}.png` : null,
    explorerUrl: bet.payment ? explorerTx(bet.payment.signature, cluster) : null,
  };
}

function marketView(service: MarketService, market: Market, withBets = true) {
  const bets = service.betsFor(market.id);
  const confirmed = bets.filter((b) => b.status === 'CONFIRMED');
  const pool = (side: string) => confirmed.filter((b) => b.side === side).reduce((a, b) => a + BigInt(b.amountBaseUnits), 0n).toString();
  const cluster = service.config.cluster;
  const s = market.settlement;
  return {
    ...market,
    settlement: s
      ? {
          receiptId: s.receiptId,
          hash: s.hash,
          startedAt: s.startedAt,
          settledAt: s.settledAt,
          plan: s.plan,
          ...(s.precommit && { precommit: publicBatch(s.precommit) }),
          batches: s.batches.map((b) => ({
            index: b.index,
            memo: b.memo,
            status: b.status,
            signature: b.signature,
            slot: b.slot,
            blockTime: b.blockTime,
            sendAttempts: b.sendAttempts,
            explorerUrl: b.signature && b.status === 'CONFIRMED' ? explorerTx(b.signature, cluster) : null,
          })),
        }
      : null,
    stats: {
      yesPool: pool('YES'),
      noPool: pool('NO'),
      confirmedBets: confirmed.length,
      openQuotes: bets.filter((b) => b.status === 'QUOTED').length,
    },
    links: { pool: explorerAddress(market.poolWallet, cluster), fee: explorerAddress(market.feeWallet, cluster) },
    bets: withBets ? bets.map((b) => betView(service, b, cluster)) : undefined,
  };
}

export function createApp(runtime: Runtime): express.Express {
  const { service, config, ledger } = runtime;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  app.use((_req, res, next) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    next();
  });

  const operator = (req: Request) => service.checkOperator(req.get('x-operator-token'));
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .then((body) => {
        if (!res.headersSent) res.json(body);
      })
      .catch(next);
  };

  app.get('/', (_req, res) => {
    res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
    res.type('html').send(dashboardHtml(config));
  });
  if (config.mode === 'devnet') {
    const sdk = createRequire(import.meta.url).resolve('@solana/web3.js');
    app.get('/assets/solana-web3.min.js', (_req, res) => res.sendFile(join(dirname(sdk), 'index.iife.min.js')));
  }

  app.get('/api/config', (_req, res) => {
    res.json({
      mode: config.mode,
      cluster: config.cluster,
      token: config.token,
      poolWallet: config.poolWallet,
      feeWallet: config.feeWallet,
      feeBps: config.feeBps,
      quoteTtlSeconds: config.quoteTtlSeconds,
      operatorTokenRequired: Boolean(config.operatorToken),
      signerMode: config.mode === 'simulated' ? 'simulated' : config.poolSigner ? 'local' : 'external',
      links: { pool: explorerAddress(config.poolWallet, config.cluster), mint: explorerAddress(config.token.mint, config.cluster) },
    });
  });

  app.get('/api/markets', wrap(() => ({ markets: service.listMarkets().map((m) => marketView(service, m, false)) })));
  app.post('/api/markets', wrap((req) => {
    operator(req);
    return { market: marketView(service, service.createMarket(req.body ?? {})) };
  }));
  app.get('/api/markets/:id', wrap((req) => ({ market: marketView(service, service.getMarket(String(req.params.id))) })));

  app.post('/api/markets/:id/bet', wrap(async (req, res) => {
    const bet = await service.quoteBet(String(req.params.id), req.body ?? {});
    res.status(201);
    return { bet: betView(service, bet, config.cluster) };
  }));
  app.get('/api/markets/:id/bets/:betId', wrap((req) => ({ bet: betView(service, service.getBet(String(req.params.id), String(req.params.betId)), config.cluster) })));
  app.post('/api/markets/:id/bet/:betId/verify', wrap(async (req) => {
    const result = await service.verifyBet(String(req.params.id), String(req.params.betId), req.body ?? {});
    return { ...result, bet: betView(service, result.bet, config.cluster) };
  }));

  app.post('/api/markets/:id/resolve', wrap(async (req) => {
    operator(req);
    return { market: marketView(service, await service.resolveMarket(String(req.params.id), req.body ?? {})) };
  }));
  app.post('/api/markets/:id/settle', wrap(async (req, res) => {
    operator(req);
    const id = String(req.params.id);
    const { batchIndex, signedTransaction } = req.body ?? {};
    const signing = batchIndex !== undefined || signedTransaction !== undefined;
    if (signing && (!Number.isSafeInteger(batchIndex) || batchIndex < 0 ||
        typeof signedTransaction !== 'string' || signedTransaction.length > 1700 || !signedTransaction.length)) {
      throw new RailError(400, 'invalid_signed_batch', 'Provide the batch index and its signed base64 transaction.');
    }
    try {
      const market = await service.settleMarket(id, signing ? { batchIndex, signedTransaction } : undefined);
      const record = market.settlement!;
      const next = record.precommit?.status === 'AWAITING_SIGNATURE' ? record.precommit :
        record.batches.find((b) => b.status === 'AWAITING_SIGNATURE');
      if (next) {
        res.status(202);
        return {
          state: 'awaiting_signature',
          signingRequest: {
            kind: next.index === 0 ? 'precommit' : 'payout',
            batchIndex: next.index,
            unsignedTransaction: next.wire,
            wallet: market.poolWallet,
            poolWallet: market.poolWallet,
            lastValidBlockHeight: next.lastValidBlockHeight,
            blockhashSlot: next.blockhashSlot,
          },
          market: marketView(service, market),
        };
      }
      return { state: 'settled', market: marketView(service, market) };
    } catch (error) {
      if (error instanceof RailError && error.status === 202) {
        res.status(202);
        return { state: 'settling', message: error.message, market: marketView(service, service.getMarket(id)) };
      }
      throw error;
    }
  }));

  app.get('/api/receipts/:id', wrap((req) => service.receiptDocument(String(req.params.id))));
  app.get('/api/receipts/:id/verify', wrap((req) => service.verifyReceipt(String(req.params.id))));
  app.post('/api/receipts/verify', wrap((req) => {
    const parsed = receiptInputSchema.safeParse(req.body);
    if (!parsed.success) throw new RailError(400, 'invalid_receipt', 'Provide the full receipt document returned by GET /api/receipts/:id.');
    const body = parsed.data;
    if (body.plan.cluster !== config.cluster) throw new RailError(400, 'cluster_mismatch', 'Receipt and rail must use the same cluster.');
    return service.auditReceipt(body);
  }));

  if (ledger) {
    // Stand-in for a bettor's wallet in SIMULATED mode. Lets the demo show refusals too.
    app.post('/api/sim/pay', wrap((req) => {
      const { marketId, betId, amount, wallet } = (req.body ?? {}) as Record<string, unknown>;
      const market = service.getMarket(String(marketId));
      const bet = service.getBet(market.id, String(betId));
      const payer = wallet === undefined ? bet.wallet : wallet;
      if (!isWallet(payer)) throw new RailError(400, 'invalid_wallet', 'wallet must be a Solana wallet address.');
      const units = amount === undefined ? BigInt(bet.amountBaseUnits) : parseAmount(amount, market.token.decimals);
      const signature = ledger.record({
        feePayer: payer,
        transfers: [{ from: payer, to: market.poolWallet, mint: market.token.mint, decimals: market.token.decimals, amount: units }],
        references: [bet.reference],
        memo: bet.memo,
      });
      return { signature, simulated: true };
    }));
  }

  app.get('/qr/:betId.png', wrap(async (req, res) => {
    const bet = Object.values(service.listMarkets()).flatMap((m) => service.betsFor(m.id)).find((b) => b.id === req.params.betId);
    if (!bet || bet.status !== 'QUOTED') throw new RailError(404, 'bet_not_found', 'No open quote with that id.');
    const png = await QRCode.toBuffer(service.payUrl(bet), { margin: 1, width: 360, errorCorrectionLevel: 'M' });
    res.type('png').send(png);
  }));

  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'No such endpoint.' } }));
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof RailError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof SyntaxError) {
      res.status(400).json({ error: { code: 'invalid_json', message: 'The request body is not valid JSON.' } });
      return;
    }
    console.error('Request failed:', error instanceof Error ? error.name : 'UnknownError');
    res.status(500).json({ error: { code: 'internal_error', message: 'The rail could not complete this request. Check the server and RPC connection.' } });
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { existsSync } = await import('node:fs');
  const envFile = process.env.RAIL_ENV_FILE || '.env';
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const config = loadConfig();
  const app = createApp(createRuntime(config));
  app.listen(config.port, config.host, () => {
    console.log(`DalloPay Prediction Settlement Rail · ${config.mode === 'devnet' ? 'Solana devnet (test funds only)' : 'SIMULATED'}`);
    console.log(`  http://${config.host}:${config.port}`);
    console.log(`  pool ${config.poolWallet} · fee ${config.feeWallet} · ${config.feeBps} bps · ${config.token.symbol} ${config.token.mint}`);
  });
}
