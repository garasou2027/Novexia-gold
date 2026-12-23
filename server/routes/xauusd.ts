import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { loadServerConfig } from '../config.ts';
import { logger } from '../logger.ts';
import { ALLOWED_TRACKING_STATUSES, analysisJournal } from '../history/journal.ts';
import { MarketDataRegistry } from '../market/providerRegistry.ts';
import { validateXauusdSymbol } from '../market/validator.ts';
import { EconomicNewsService } from '../news/newsService.ts';
import { runFullXauusdAnalysis } from '../analysis/orchestrator.ts';
import { generateAiExplanation } from '../analysis/aiEngine.ts';
import { DEFAULT_BACKTEST_CONFIG, runWalkForwardBacktest } from '../analysis/backtest.ts';
import { computeChartOverlays } from '../analysis/chartOverlays.ts';
import { analyzeMarketStructure } from '../analysis/structure.ts';
import { buildSupportResistanceZones } from '../analysis/supportResistance.ts';
import { selectConfirmedClosedCandles } from '../analysis/multiTimeframe.ts';
import type { SignalTrackingStatus } from '../../src/xauusd/analysisTypes.ts';
import {
  ALLOWED_INSTRUMENT,
  TIMEFRAMES,
  type ApiStatusResponse,
  type XauusdQuote,
} from '../../src/xauusd/types.ts';
import { formatDualTimestamp, isValidTimeframe } from '../../src/xauusd/timeframes.ts';
import { getReqAuth, requireAdmin, requireAuth, requirePremiumOrSignalCredit } from '../saas/authMiddleware.ts';
import { saasStore } from '../saas/store.ts';

interface RateBucket {
  count: number;
  resetAt: number;
}

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQ = 90;
export const SIGNAL_COOLDOWN_MS = 10_000;

export function createXauusdRouter(): {
  router: Router;
  dispose: () => void;
} {
  const config = loadServerConfig();
  const registry = new MarketDataRegistry(config);
  const newsService = new EconomicNewsService(config);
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
        error: 'Rate limit exceeded. Wait before retrying to protect market data quotas.',
      });
      return;
    }
    existing.count++;
    next();
  });

  // Enforce XAUUSD-only instrument policy on every query that includes `symbol`
  const enforceXauusdParam = (req: Request, res: Response): boolean => {
    const rawSymbol = req.query.symbol;
    if (rawSymbol === undefined) return true;
    const symbolStr = Array.isArray(rawSymbol) ? String(rawSymbol[0]) : String(rawSymbol);
    const check = validateXauusdSymbol(symbolStr);
    if (!check.valid) {
      logger.warn('guard', check.reason);
      analysisJournal.record({
        timeframe: null,
        eventType: 'SYMBOL_REJECTED',
        status: 'REJECTED',
        provider: 'Instrument Guard',
        publishAllowed: false,
        summary: `Rejected unauthorized symbol request: ${symbolStr}`,
        details: check.reason,
      });
      res.status(400).json({
        error: check.reason,
        allowedInstrument: ALLOWED_INSTRUMENT,
      });
      return false;
    }
    return true;
  };

  const requireOptionalInternalToken = (req: Request, res: Response, next: NextFunction) => {
    if (!config.internalApiToken) {
      next();
      return;
    }
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const expected = Buffer.from(config.internalApiToken, 'utf8');
    const provided = Buffer.from(token, 'utf8');
    if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
      res.status(401).json({ error: 'Unauthorized: valid Bearer token required.' });
      return;
    }
    next();
  };

  // GET /api/xauusd/status
  router.get('/status', (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const dual = formatDualTimestamp(Date.now());
    const providers = registry.describeAll();
    const newsProviders = newsService.describeProviders();
    const activeProvider = registry.selectActiveQuoteProvider();
    const activeDesc = activeProvider?.describe();
    const candleProvider = registry.selectActiveCandleProvider();

    const telemetry = registry.getLiveTelemetry();

    const payload: ApiStatusResponse = {
      module: 'NOVEXIA XAUUSD PRO AI',
      phase: '1/3 — Architecture & Market Data',
      instrument: ALLOWED_INSTRUMENT,
      instrumentLabel: 'XAUUSD — GOLD — OR',
      excludedSymbolsNote:
        'All non-XAUUSD instruments (EURUSD, GBPUSD, XAGUSD, BTCUSD, etc.) are strictly rejected by the server symbol validator.',
      status: telemetry.status,
      connectionState: telemetry.connectionState,
      activeProvider: activeDesc?.id ?? 'none',
      activeProviderName: activeDesc?.name ?? 'None configured',
      wsEnabled: config.enableWs,
      wsState: registry.getWsState(),
      lastTickPrice: telemetry.lastTickPrice,
      lastTickSourceUtc: telemetry.lastTickSourceUtc,
      lastTickSourceAlgiers: telemetry.lastTickSourceAlgiers,
      lastTickReceivedUtc: telemetry.lastTickReceivedUtc,
      lastTickReceivedAlgiers: telemetry.lastTickReceivedAlgiers,
      lastTickAgeSec: telemetry.lastTickAgeSec,
      lastTickEndpoint: telemetry.lastTickEndpoint,
      quota: registry.getQuotaSnapshot(),
      wsDiagnostics: registry.getWsDiagnostics(),
      serverTimeUtc: dual.utc,
      serverTimeAlgiers: dual.algiers,
      cacheTtlMs: config.cacheTtlMs,
      delayedAfterSec: config.delayedAfterSec,
      staleAfterSec: config.staleAfterSec,
      supportedTimeframes: [...TIMEFRAMES],
      providers,
      newsProviders,
      recentLogs: logger.getRecent(25),
      readinessForPart2: {
        priceFeed: Boolean(activeProvider),
        ohlcHistory: Boolean(candleProvider),
        validationEngine: true,
        newsModule: newsProviders.some((p) => p.configured),
        quantEngineStub: true,
        aiEngineStub: true,
      },
    };
    res.json(payload);
  });

  // Signal generation SSE stream:
  // - ADMIN: unlimited, 0 credits consumed.
  // - FREE & AD_FREE: consumes 1 daily free attempt first; FREE may also consume SSV-verified rewarded credits (max 10/day).
  // Does NOT alter any XAUUSD analysis algorithm.
  router.get('/analyze-stream', requirePremiumOrSignalCredit, async (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const tfRaw = typeof req.query.timeframe === 'string' ? req.query.timeframe.toUpperCase() : 'M15';
    if (!isValidTimeframe(tfRaw)) {
      res.status(400).json({ error: `Invalid timeframe "${tfRaw}". Allowed values: ${TIMEFRAMES.join(', ')}.` });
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

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let clientClosed = false;
    const onClientClose = () => {
      clientClosed = true;
    };
    req.on('close', onClientClose);
    res.on('error', onClientClose);

    const writeRaw = (chunk: string) => {
      if (!clientClosed && !res.writableEnded && !res.destroyed) {
        try {
          res.write(chunk);
        } catch {
          clientClosed = true;
        }
      }
    };

    const sendEvent = (event: string, data: unknown) => {
      writeRaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Open stream immediately and keep proxies/Cloud Run alive during 15-step + optional Gemini call
    writeRaw(': stream-open\n\n');
    const keepAliveTimer = setInterval(() => {
      writeRaw(': keepalive\n\n');
    }, 4_000);

    const parseOptNum = (raw: unknown, min: number, max: number): number | undefined => {
      if (raw === undefined) return undefined;
      const n = Number.parseFloat(String(raw));
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : undefined;
    };

    const includeAi = req.query.includeAi === '1' || req.query.includeAi === 'true';
    const minConfluenceForSignal = parseOptNum(req.query.minConfluence, 30, 95);
    const minRiskReward = parseOptNum(req.query.minRiskReward, 1.0, 5.0);
    const blockOnHighImpactNewsMinutes = parseOptNum(req.query.newsBlackoutMin, 0, 120);

    try {
      const result = await runFullXauusdAnalysis({
        registry,
        newsService,
        timeframe: tfRaw,
        includeAi,
        config: {
          ...(minConfluenceForSignal !== undefined ? { minConfluenceForSignal } : {}),
          ...(minRiskReward !== undefined ? { minRiskReward } : {}),
          ...(blockOnHighImpactNewsMinutes !== undefined ? { blockOnHighImpactNewsMinutes } : {}),
        },
        onProgress: (step) => sendEvent('step', step),
      });
      try {
        saasStore.saveSignalSnapshot(authCtx.user.id, {
          snapshotId: result.snapshotId,
          symbol: 'XAUUSD',
          timeframe: result.timeframe,
          direction: result.direction,
          entryPrice: result.entry_price_indicative,
          stopLoss: result.stop_loss,
          tp1: result.take_profit_1,
          tp2: result.take_profit_2,
          tp3: result.take_profit_3,
          riskReward: result.risk_reward?.tp2 ?? null,
          confluenceScore: result.confluence_score.total,
          generatedAtUtc: result.market_timestamp ?? formatDualTimestamp(Date.now()).utc,
        });
      } catch (persistErr) {
        logger.warn(
          'sse',
          `Snapshot persistence warning (SSE result preserved): ${persistErr instanceof Error ? persistErr.message : String(persistErr)}`,
        );
      }
      sendEvent('result', result);
    } catch (err) {
      logger.error(
        'sse',
        `analyze-stream failure: ${err instanceof Error ? err.message : String(err)}`,
      );
      sendEvent('error', {
        message: err instanceof Error ? err.message : 'Erreur interne du pipeline d’analyse XAUUSD.',
      });
    } finally {
      clearInterval(keepAliveTimer);
      req.off('close', onClientClose);
      res.off('error', onClientClose);
      userSignalCooldownUntil.set(authCtx.user.id, Date.now() + SIGNAL_COOLDOWN_MS);
      saasStore.releaseSignalGenerationLock(authCtx.user.id, reservation.reservationId, false);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  });

  // Freemium model: all authenticated FREE, AD_FREE, and ADMIN users may access dashboard market data & read tools
  router.use(requireAuth);

  // GET /api/xauusd/price
  router.get('/price', async (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const payload = await registry.getPrice(forceRefresh);
    res.json(payload);
  });

  // GET /api/xauusd/candles?timeframe=M15&limit=120
  router.get('/candles', async (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const tfRaw = typeof req.query.timeframe === 'string' ? req.query.timeframe.toUpperCase() : 'M15';
    if (!isValidTimeframe(tfRaw)) {
      res.status(400).json({
        error: `Invalid timeframe "${tfRaw}". Allowed values: ${TIMEFRAMES.join(', ')}.`,
      });
      return;
    }
    const rawLimit = Number.parseInt(String(req.query.limit ?? '120'), 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(10, Math.min(rawLimit, 500)) : 120;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const payload = await registry.getCandles(tfRaw, limit, forceRefresh);
    res.json(payload);
  });

  // GET /api/xauusd/history
  router.get('/history', (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const rawLimit = Number.parseInt(String(req.query.limit ?? '50'), 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(rawLimit, 200)) : 50;
    res.json(analysisJournal.list(limit));
  });

  // GET /api/xauusd/news
  router.get('/news', async (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const payload = await newsService.getNews(forceRefresh);
    res.json(payload);
  });

  // POST /api/xauusd/test-connection
  router.post('/test-connection', requireAdmin, requireOptionalInternalToken, async (_req: Request, res: Response) => {
    const startedAt = Date.now();
    const dual = formatDualTimestamp(startedAt);
    const priceResult = await registry.getPrice(true);
    const candleProvider = registry.selectActiveCandleProvider();
    let candleCheck: { ok: boolean; count: number; status: string; message: string } = {
      ok: false,
      count: 0,
      status: 'DATA FEED NOT CONFIGURED',
      message: 'No OHLC-capable provider configured (set TWELVEDATA_API_KEY).',
    };

    if (candleProvider) {
      const candles = await registry.getCandles('M15', 50, true);
      candleCheck = {
        ok: candles.validation.isValidForAnalysis,
        count: candles.candles.length,
        status: candles.status,
        message: candles.message,
      };
    }

    const latencyMs = Date.now() - startedAt;
    analysisJournal.record({
      timeframe: 'M15',
      eventType: 'CONNECTION_TEST',
      status: priceResult.status,
      provider: priceResult.quote?.provenance.providerName ?? 'None configured',
      publishAllowed: candleCheck.ok,
      summary: `Connection test completed in ${latencyMs}ms (${priceResult.status}).`,
      details: candleCheck.message,
    });

    res.json({
      testedAtUtc: dual.utc,
      testedAtAlgiers: dual.algiers,
      latencyMs,
      status: priceResult.status,
      quoteCheck: {
        ok: priceResult.quote !== null,
        status: priceResult.status,
        message: priceResult.message,
      },
      candleCheck,
    });
  });

  // GET /api/xauusd/analysis?timeframe=M15&includeAi=0
  router.get('/analysis', async (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const tfRaw = typeof req.query.timeframe === 'string' ? req.query.timeframe.toUpperCase() : 'M15';
    if (!isValidTimeframe(tfRaw)) {
      res.status(400).json({
        error: `Invalid timeframe "${tfRaw}". Allowed values: ${TIMEFRAMES.join(', ')}.`,
      });
      return;
    }
    const includeAi = req.query.includeAi === '1' || req.query.includeAi === 'true';
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const analysis = await runFullXauusdAnalysis({
      registry,
      newsService,
      timeframe: tfRaw,
      includeAi,
      forceRefresh,
    });
    res.json(analysis);
  });

  // POST /api/xauusd/ai-explain
  router.post('/ai-explain', async (req: Request, res: Response) => {
    const tfRaw =
      typeof req.body?.timeframe === 'string' ? req.body.timeframe.toUpperCase() : 'M15';
    if (!isValidTimeframe(tfRaw)) {
      res.status(400).json({
        error: `Invalid timeframe "${tfRaw}". Allowed values: ${TIMEFRAMES.join(', ')}.`,
      });
      return;
    }
    const analysis = await runFullXauusdAnalysis({
      registry,
      newsService,
      timeframe: tfRaw,
      includeAi: false,
      forceRefresh: false,
    });
    const aiExplanation = await generateAiExplanation(analysis);
    res.json({
      snapshotId: analysis.snapshotId,
      direction: analysis.direction,
      data_status: analysis.data_status,
      ai_explanation: aiExplanation,
    });
  });

  // GET /api/xauusd/backtest?timeframe=M15&spread=0.35&slippage=0.1&commission=0.05&latencyBars=1
  router.get('/backtest', async (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const tfRaw = typeof req.query.timeframe === 'string' ? req.query.timeframe.toUpperCase() : 'M15';
    if (!isValidTimeframe(tfRaw)) {
      res.status(400).json({
        error: `Invalid timeframe "${tfRaw}". Allowed values: ${TIMEFRAMES.join(', ')}.`,
      });
      return;
    }

    const clampFloat = (raw: unknown, fallback: number, min: number, max: number): number => {
      const n = Number.parseFloat(String(raw ?? ''));
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
    };

    const candlesResp = await registry.getCandles(tfRaw, 500, false);
    const report = runWalkForwardBacktest(candlesResp.candles, tfRaw, {
      spread: clampFloat(req.query.spread, DEFAULT_BACKTEST_CONFIG.spread, 0, 10),
      slippage: clampFloat(req.query.slippage, DEFAULT_BACKTEST_CONFIG.slippage, 0, 5),
      commissionPerTrade: clampFloat(req.query.commission, DEFAULT_BACKTEST_CONFIG.commissionPerTrade, 0, 5),
      latencyBars: Math.round(clampFloat(req.query.latencyBars, DEFAULT_BACKTEST_CONFIG.latencyBars, 1, 5)),
      minRiskReward: clampFloat(req.query.minRiskReward, DEFAULT_BACKTEST_CONFIG.minRiskReward, 1, 5),
      atrSlMultiplier: clampFloat(req.query.atrSlMultiplier, DEFAULT_BACKTEST_CONFIG.atrSlMultiplier, 0.5, 5),
    });
    res.json(report);
  });

  // GET /api/xauusd/snapshots — immutable published analysis archive
  router.get('/snapshots', (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const rawLimit = Number.parseInt(String(req.query.limit ?? '20'), 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(rawLimit, 100)) : 20;
    const snapshots = analysisJournal.listSnapshots(limit);
    res.json({
      instrument: ALLOWED_INSTRUMENT,
      total: snapshots.length,
      snapshots,
    });
  });

  // GET /api/xauusd/chart-overlays?timeframe=M15&limit=120
  router.get('/chart-overlays', async (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const tfRaw = typeof req.query.timeframe === 'string' ? req.query.timeframe.toUpperCase() : 'M15';
    if (!isValidTimeframe(tfRaw)) {
      res.status(400).json({ error: `Invalid timeframe "${tfRaw}". Allowed values: ${TIMEFRAMES.join(', ')}.` });
      return;
    }
    const rawLimit = Number.parseInt(String(req.query.limit ?? '120'), 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(20, Math.min(rawLimit, 300)) : 120;
    const candlesResp = await registry.getCandles(tfRaw, limit, false);
    const closedInfo = selectConfirmedClosedCandles(candlesResp.candles, tfRaw, Date.now());
    const closed = closedInfo.closed;
    const structure = closed.length >= 10 ? analyzeMarketStructure(closed, tfRaw) : null;
    const marketPrice = closed.length > 0 ? closed[closed.length - 1].close : null;
    const { supports, resistances } =
      structure && closed.length >= 10
        ? buildSupportResistanceZones([{ timeframe: tfRaw, candles: closed, structure }], marketPrice)
        : { supports: [], resistances: [] };
    res.json(
      computeChartOverlays({
        candles: candlesResp.candles,
        timeframe: tfRaw,
        dataStatus: candlesResp.status,
        supports,
        resistances,
        structure,
      }),
    );
  });

  // (/analyze-stream is mounted above requireActivePremium with requirePremiumOrSignalCredit)

  // GET /api/xauusd/signals-history — immutable analyses + separate tracking statuses & observed stats
  router.get('/signals-history', (req: Request, res: Response) => {
    if (!enforceXauusdParam(req, res)) return;
    const rawLimit = Number.parseInt(String(req.query.limit ?? '50'), 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(rawLimit, 100)) : 50;
    res.json({
      instrument: ALLOWED_INSTRUMENT,
      ...analysisJournal.getSignalHistory(limit),
    });
  });

  // POST /api/xauusd/signals-history/:id/status — update tracking outcome WITHOUT mutating initial analysis
  router.post('/signals-history/:id/status', (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const rawStatus = typeof req.body?.status === 'string' ? req.body.status.toUpperCase() : '';
    if (!ALLOWED_TRACKING_STATUSES.includes(rawStatus as SignalTrackingStatus)) {
      res.status(400).json({
        error: `Invalid status "${rawStatus}". Allowed values: ${ALLOWED_TRACKING_STATUSES.join(', ')}.`,
      });
      return;
    }
    const note = typeof req.body?.note === 'string' ? req.body.note : '';
    const updated = analysisJournal.updateSignalStatus(id, rawStatus as SignalTrackingStatus, note);
    if (!updated) {
      res.status(404).json({ error: 'Analysis snapshot not found.' });
      return;
    }
    res.json(updated);
  });

  // GET /api/xauusd/stream — Server-Sent Events stream for real-time ticks & status heartbeats
  router.get('/stream', (req: Request, res: Response) => {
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
    const sendEvent = (event: string, data: unknown) => {
      writeRaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    writeRaw('retry: 4000\n\n');
    const active = registry.selectActiveQuoteProvider()?.describe();
    const initTel = registry.getLiveTelemetry();
    const initDiag = registry.getWsDiagnostics();
    sendEvent('status', {
      status: initTel.status,
      provider: active?.name ?? 'None configured',
      wsState: registry.getWsState(),
      wsSubscribed: initDiag.subscribed,
      wsTicksReceived: initDiag.ticksReceived,
      wsLastError: initDiag.lastError,
      lastTickPrice: initTel.lastTickPrice,
      lastTickSourceUtc: initTel.lastTickSourceUtc,
      lastTickReceivedUtc: initTel.lastTickReceivedUtc,
      serverTimeUtc: formatDualTimestamp(Date.now()).utc,
    });

    const onTick = (quote: XauusdQuote) => {
      sendEvent('tick', quote);
    };
    registry.on('tick', onTick);

    const heartbeat = setInterval(() => {
      const tel = registry.getLiveTelemetry();
      const diag = registry.getWsDiagnostics();
      sendEvent('heartbeat', {
        status: tel.status,
        wsState: registry.getWsState(),
        wsSubscribed: diag.subscribed,
        wsTicksReceived: diag.ticksReceived,
        wsLastError: diag.lastError,
        lastTickPrice: tel.lastTickPrice,
        lastTickSourceUtc: tel.lastTickSourceUtc,
        lastTickReceivedUtc: tel.lastTickReceivedUtc,
        serverTimeUtc: formatDualTimestamp(Date.now()).utc,
      });
    }, 10_000);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      registry.off('tick', onTick);
    };
    req.on('close', cleanup);
    res.on('error', cleanup);
  });

  return {
    router,
    dispose: () => {
      registry.dispose();
    },
  };
}
