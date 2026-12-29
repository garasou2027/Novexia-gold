import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { logger } from '../logger.ts';
import { getReqAuth, requirePremiumOrSignalCredit } from '../saas/authMiddleware.ts';
import { saasStore } from '../saas/store.ts';
import {
  BINANCE_CONFIRMATION_TF,
  BINANCE_TIMEFRAMES,
  type BinanceStreamEvent,
  type BinanceTimeframe,
} from '../../src/binance/types.ts';
import { generateBinanceSignal } from '../binance/analyzer.ts';
import {
  binancePublicService,
  isValidBinanceTimeframe,
  normalizeBinanceSymbol,
} from '../binance/publicService.ts';

interface RateBucket {
  count: number;
  resetAt: number;
}

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQ = 120;
export const BINANCE_SIGNAL_COOLDOWN_MS = 10_000;

export function createBinanceRouter(): {
  router: Router;
  dispose: () => void;
} {
  const router = express.Router();
  const buckets = new Map<string, RateBucket>();
  const userSignalCooldownUntil = new Map<string, number>();

  router.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const existing = buckets.get(ip);
    if (!existing || existing.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      next();
      return;
    }
    if (existing.count >= RATE_LIMIT_MAX_REQ) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many requests. Please wait a few seconds before retrying.',
      });
      return;
    }
    existing.count += 1;
    next();
  });

  // GET /api/binance/health — Public Binance connectivity & WS diagnostics
  router.get('/health', (_req: Request, res: Response) => {
    res.json(binancePublicService.getHealth());
  });

  // GET /api/binance/catalog — Auto-discovered eligible Spot USDT pairs sorted by 24h quote volume
  router.get('/catalog', async (req: Request, res: Response) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 48) : '';
      const showAll = req.query.all === '1' || req.query.all === 'true';
      const force = req.query.force === '1' || req.query.force === 'true';
      const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : NaN;
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 800) : undefined;

      const catalog = await binancePublicService.getCatalog({
        search,
        showAll,
        force,
        limit,
      });
      res.json(catalog);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch Binance Spot catalog.';
      const isRateLimit = /429|418|rate/i.test(msg);
      logger.warn('binance', `Catalog fetch failed: ${msg}`);
      res.status(isRateLimit ? 429 : 502).json({
        error: isRateLimit ? 'BINANCE_RATE_LIMITED' : 'BINANCE_UPSTREAM_ERROR',
        message: msg,
      });
    }
  });

  // GET /api/binance/klines — Real historical OHLCV candles from https://data-api.binance.vision
  router.get('/klines', async (req: Request, res: Response) => {
    const rawSymbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const symbol = normalizeBinanceSymbol(rawSymbol);
    if (!symbol || !/^[A-Z0-9]{4,24}$/.test(symbol) || !symbol.endsWith('USDT')) {
      res.status(400).json({
        error: 'INVALID_SYMBOL',
        message: 'A valid active Binance Spot USDT pair symbol (e.g. BTCUSDT) is required.',
      });
      return;
    }

    const tfRaw = typeof req.query.tf === 'string' ? req.query.tf.toUpperCase() : 'M15';
    if (!isValidBinanceTimeframe(tfRaw)) {
      res.status(400).json({
        error: 'INVALID_TIMEFRAME',
        message: `Invalid timeframe "${tfRaw}". Allowed values: ${BINANCE_TIMEFRAMES.join(', ')}.`,
      });
      return;
    }

    const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 250;
    const limit = Number.isFinite(rawLimit) ? Math.max(30, Math.min(500, rawLimit)) : 250;
    const force = req.query.force === '1' || req.query.force === 'true';

    try {
      const data = await binancePublicService.getKlines(symbol, tfRaw, limit, force);
      res.json(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch Binance klines.';
      const isUnsupported = /Unsupported or unavailable/i.test(msg);
      const isRateLimit = /429|418|rate/i.test(msg);
      logger.warn('binance', `Klines fetch failed (${symbol} ${tfRaw}): ${msg}`);
      res.status(isUnsupported ? 400 : isRateLimit ? 429 : 502).json({
        error: isUnsupported
          ? 'UNSUPPORTED_SYMBOL'
          : isRateLimit
            ? 'BINANCE_RATE_LIMITED'
            : 'BINANCE_UPSTREAM_ERROR',
        message: msg,
      });
    }
  });

  // GET /api/binance/stream — SSE relay for the single combined Binance public WebSocket stream
  router.get('/stream', async (req: Request, res: Response) => {
    const rawSymbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const symbol = normalizeBinanceSymbol(rawSymbol);
    if (!symbol || !/^[A-Z0-9]{4,24}$/.test(symbol) || !symbol.endsWith('USDT')) {
      res.status(400).json({
        error: 'INVALID_SYMBOL',
        message: 'A valid active Binance Spot USDT pair symbol (e.g. BTCUSDT) is required.',
      });
      return;
    }

    const tfRaw = typeof req.query.tf === 'string' ? req.query.tf.toUpperCase() : 'M15';
    if (!isValidBinanceTimeframe(tfRaw)) {
      res.status(400).json({
        error: 'INVALID_TIMEFRAME',
        message: `Invalid timeframe "${tfRaw}". Allowed values: ${BINANCE_TIMEFRAMES.join(', ')}.`,
      });
      return;
    }

    try {
      const pair = await binancePublicService.resolvePair(symbol);
      if (!pair) {
        res.status(400).json({
          error: 'UNSUPPORTED_SYMBOL',
          message: `Symbol "${symbol}" is not an active eligible Binance Spot USDT pair.`,
        });
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to validate Binance symbol.';
      res.status(502).json({ error: 'BINANCE_UPSTREAM_ERROR', message: msg });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    const writeRaw = (chunk: string) => {
      if (!closed && !res.writableEnded && !res.destroyed) {
        try {
          res.write(chunk);
        } catch {
          closed = true;
        }
      }
    };

    writeRaw(': binance-stream-open\n\n');

    const sendEvent = (event: BinanceStreamEvent) => {
      writeRaw(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    const unsubscribe = binancePublicService.subscribeStream(symbol, tfRaw as BinanceTimeframe, sendEvent);
    const keepAliveTimer = setInterval(() => {
      writeRaw(': keepalive\n\n');
    }, 15_000);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepAliveTimer);
      unsubscribe();
      req.off('close', cleanup);
      res.off('error', cleanup);
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    };

    req.on('close', cleanup);
    res.on('error', cleanup);
  });

  // POST /api/binance/signal — Multi-asset AI Technical Analysis signal (reuses exact existing daily quota & RBAC)
  router.post('/signal', requirePremiumOrSignalCredit, async (req: Request, res: Response) => {
    const rawSymbol = typeof req.body?.symbol === 'string' ? req.body.symbol : '';
    const symbol = normalizeBinanceSymbol(rawSymbol);
    if (!symbol || !/^[A-Z0-9]{4,24}$/.test(symbol) || !symbol.endsWith('USDT')) {
      res.status(400).json({
        error: 'INVALID_SYMBOL',
        message: 'A valid active Binance Spot USDT pair symbol (e.g. BTCUSDT) is required.',
      });
      return;
    }

    const tfRaw = typeof req.body?.tf === 'string' ? req.body.tf.toUpperCase() : 'M15';
    if (!isValidBinanceTimeframe(tfRaw)) {
      res.status(400).json({
        error: 'INVALID_TIMEFRAME',
        message: `Invalid timeframe "${tfRaw}". Allowed values: ${BINANCE_TIMEFRAMES.join(', ')}.`,
      });
      return;
    }

    const authCtx = getReqAuth(req)!;
    const nowCooldownMs = Date.now();
    const cooldownUntil = userSignalCooldownUntil.get(authCtx.user.id) ?? 0;
    if (cooldownUntil > nowCooldownMs) {
      const retryAfterSec = Math.max(1, Math.ceil((cooldownUntil - nowCooldownMs) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'SIGNAL_COOLDOWN',
        retryAfterSec,
        message: `Veuillez patienter ${retryAfterSec}s avant de générer un nouveau signal.`,
      });
      return;
    }

    const reservation = saasStore.reserveSignalCreditForGeneration(authCtx.user.id);
    if (!reservation.allowed) {
      if (reservation.reason === 'GENERATION_IN_PROGRESS') {
        res.status(409).json({
          error: 'GENERATION_IN_PROGRESS',
          message: 'Une génération de signal est déjà en cours pour votre compte.',
        });
        return;
      }
      res.status(402).json({
        error: 'NO_SIGNAL_CREDITS',
        remaining: reservation.remaining ?? 0,
        message: 'Solde de tentatives épuisé.',
      });
      return;
    }

    let generationSucceeded = false;
    try {
      const tf = tfRaw as BinanceTimeframe;
      const confirmationTf = BINANCE_CONFIRMATION_TF[tf];
      const primary = await binancePublicService.getKlines(symbol, tf, 250, false);

      let confirmationCandles = primary.candles;
      let confirmationAvailable = confirmationTf === tf;
      if (confirmationTf !== tf) {
        try {
          const conf = await binancePublicService.getKlines(symbol, confirmationTf, 160, false);
          confirmationCandles = conf.candles;
          confirmationAvailable = !conf.stale && conf.candles.filter((c) => c.closed).length >= 50;
        } catch (confErr) {
          logger.warn(
            'binance',
            `Confirmation TF (${symbol} ${confirmationTf}) fetch failed: ${confErr instanceof Error ? confErr.message : String(confErr)}`,
          );
          confirmationCandles = [];
          confirmationAvailable = false;
        }
      }

      const extraTfs: BinanceTimeframe[] = (['M15', 'H1', 'H4', 'D1'] as BinanceTimeframe[]).filter(
        (extra) => extra !== tf && extra !== confirmationTf,
      );
      const extraSettled = await Promise.allSettled(
        extraTfs.map(async (extraTf) => {
          const r = await binancePublicService.getKlines(symbol, extraTf, 120, false);
          return { tf: extraTf, candles: r.candles };
        }),
      );
      const mtfCandles: Partial<Record<BinanceTimeframe, typeof primary.candles>> = {
        [tf]: primary.candles,
        ...(confirmationCandles.length > 0 ? { [confirmationTf]: confirmationCandles } : {}),
      };
      for (const s of extraSettled) {
        if (s.status === 'fulfilled') mtfCandles[s.value.tf] = s.value.candles;
      }

      const signal = generateBinanceSignal({
        symbol: primary.symbol,
        name: primary.name,
        baseAsset: primary.baseAsset,
        timeframe: tf,
        candles: primary.candles,
        confirmationCandles,
        confirmationAvailable,
        mtfCandles,
        marketPriceOverride: primary.ticker?.price ?? null,
        connectionState: primary.connectionState,
        stale: primary.stale,
        delayed: primary.delayed,
      });

      if (signal.ok && signal.dataQuality !== 'ERROR') {
        generationSucceeded = true;
        try {
          saasStore.saveSignalSnapshot(authCtx.user.id, {
            snapshotId: `BINANCE-${signal.symbol}-${signal.timeframe}-${Date.now()}`,
            symbol: signal.symbol,
            timeframe: signal.timeframe,
            direction: signal.signal,
            entryPrice: signal.entryPrice,
            stopLoss: signal.stopLoss,
            tp1: signal.takeProfit1,
            tp2: signal.takeProfit2,
            tp3: null,
            riskReward: signal.riskRewardRatio,
            confluenceScore: signal.confidenceScore,
            generatedAtUtc: signal.generatedAtUtc,
          });
        } catch (persistErr) {
          logger.warn(
            'binance',
            `Signal snapshot persist warning: ${persistErr instanceof Error ? persistErr.message : String(persistErr)}`,
          );
        }
      }

      res.status(signal.ok ? 200 : 502).json(signal);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate Binance signal.';
      const isUnsupported = /Unsupported or unavailable/i.test(msg);
      const isRateLimit = /429|418|rate/i.test(msg);
      logger.warn('binance', `Signal generation failed (${symbol} ${tfRaw}): ${msg}`);
      res.status(isUnsupported ? 400 : isRateLimit ? 429 : 502).json({
        error: isUnsupported
          ? 'UNSUPPORTED_SYMBOL'
          : isRateLimit
            ? 'BINANCE_RATE_LIMITED'
            : 'BINANCE_UPSTREAM_ERROR',
        message: msg,
      });
    } finally {
      if (generationSucceeded) {
        userSignalCooldownUntil.set(authCtx.user.id, Date.now() + BINANCE_SIGNAL_COOLDOWN_MS);
      }
      saasStore.releaseSignalGenerationLock(
        authCtx.user.id,
        reservation.reservationId,
        !generationSucceeded,
      );
    }
  });

  return {
    router,
    dispose: () => {
      binancePublicService.dispose();
    },
  };
}
