import express, { type Request, type Response, type Router } from 'express';
import {
  QUANT_TIMEFRAMES,
  type QuantModelWeights,
  type QuantTimeframe,
  type VolatilityRegime,
} from '../../src/quant/types.ts';
import type { FeedStatus, OhlcCandle, Timeframe } from '../../src/xauusd/types.ts';
import { loadServerConfig } from '../config.ts';
import type { MarketDataRegistry } from '../market/providerRegistry.ts';
import { EconomicNewsService } from '../news/newsService.ts';
import { getReqAuth, requireAdmin, requireAuth } from '../saas/authMiddleware.ts';
import { DEFAULT_QUANT_BT_CONFIG, runQuantBacktestV2 } from '../quant/backtestV2.ts';
import { listEvImportReports, processEvJsonGzUpload } from '../quant/evImporter.ts';
import {
  computeSeasonalityReport,
  parseHistoricalCsv,
  quantHistoricalStore,
} from '../quant/historicalStore.ts';
import {
  DEFAULT_MODEL_WEIGHTS,
  generateQuantV2Overview,
  quantModelRegistry,
} from '../quant/quantEngine.ts';

function isQuantTimeframe(raw: string): raw is QuantTimeframe {
  return (QUANT_TIMEFRAMES as readonly string[]).includes(raw);
}

function parseTfParam(raw: unknown, fallback: QuantTimeframe = 'M15'): QuantTimeframe {
  const s = typeof raw === 'string' ? raw.toUpperCase() : fallback;
  return isQuantTimeframe(s) ? s : fallback;
}

function clampFloat(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number.parseFloat(String(raw ?? ''));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export function createQuantRouter(registry: MarketDataRegistry): { router: Router } {
  const router = express.Router();
  const config = loadServerConfig();
  const newsService = new EconomicNewsService(config);

  router.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Public read-only live XAUUSD Quant V2 overview (reuses single Twelve Data registry)
  router.get('/overview', async (req: Request, res: Response) => {
    try {
      const tf = parseTfParam(req.query.tf, 'M15');
      const mtfFrames: Timeframe[] = ['D1', 'H4', 'H1', 'M15', 'M5', 'M1'];

      const [priceResp, newsPayload, ...candleResults] = await Promise.all([
        registry.getPrice(false, 'XAUUSD'),
        newsService.getNews(false).catch(() => null),
        ...mtfFrames.map((frame) =>
          registry.getCandles(frame, frame === tf ? 220 : 80, false, 'XAUUSD').catch(() => null),
        ),
      ]);

      const candlesByTf: Partial<Record<Timeframe, { candles: OhlcCandle[]; status: FeedStatus }>> = {};
      mtfFrames.forEach((frame, idx) => {
        const cr = candleResults[idx];
        if (cr) {
          candlesByTf[frame] = { candles: cr.candles, status: cr.status };
        }
      });

      const tel = registry.getLiveTelemetry('XAUUSD');
      const dataStatus: 'LIVE' | 'DATA DELAYED' | 'DISCONNECTED' =
        tel.status === 'LIVE'
          ? 'LIVE'
          : tel.status === 'DELAYED' || tel.status === 'STALE'
            ? 'DATA DELAYED'
            : 'DISCONNECTED';

      const bid = priceResp.quote?.bid;
      const ask = priceResp.quote?.ask;
      const liveSpread =
        typeof bid === 'number' && typeof ask === 'number' && ask >= bid
          ? Number((ask - bid).toFixed(3))
          : null;

      const histCount = QUANT_TIMEFRAMES.reduce(
        (sum, f) => sum + quantHistoricalStore.getBars(f).length,
        0,
      );

      const overview = generateQuantV2Overview({
        timeframe: tf,
        dataStatus,
        livePrice: priceResp.quote?.price ?? tel.lastTickPrice ?? null,
        liveSpread,
        candlesByTf,
        newsPayload,
        historicalBarCount: histCount,
      });

      res.json(overview);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to compute Quant V2 overview.',
      });
    }
  });

  // Public read-only 10-year historical coverage audit (2016-01-01 → 2025-12-31)
  router.get('/coverage', (_req: Request, res: Response) => {
    res.json(quantHistoricalStore.getCoverageReport());
  });

  // Public read-only time & seasonality report (uses imported 10-year CSVs when available, else live closed candles honestly labeled)
  router.get('/seasonality', async (req: Request, res: Response) => {
    const tf = parseTfParam(req.query.tf, 'H1');
    const histBars = quantHistoricalStore.getBars(tf);
    if (histBars.length > 0) {
      res.json(computeSeasonalityReport(tf, histBars));
      return;
    }
    try {
      const live = await registry.getCandles(tf, 500, false, 'XAUUSD');
      res.json(computeSeasonalityReport(tf, live.candles));
    } catch {
      res.json(computeSeasonalityReport(tf, []));
    }
  });

  // Public read-only macro news intelligence summary
  router.get('/macro', async (_req: Request, res: Response) => {
    const tf: QuantTimeframe = 'M15';
    const [priceResp, newsPayload, candlesResp] = await Promise.all([
      registry.getPrice(false, 'XAUUSD').catch(() => null),
      newsService.getNews(false).catch(() => null),
      registry.getCandles(tf, 80, false, 'XAUUSD').catch(() => null),
    ]);
    const bid = priceResp?.quote?.bid;
    const ask = priceResp?.quote?.ask;
    const liveSpread =
      typeof bid === 'number' && typeof ask === 'number' && ask >= bid
        ? Number((ask - bid).toFixed(3))
        : null;
    const overview = generateQuantV2Overview({
      timeframe: tf,
      dataStatus: candlesResp?.status === 'LIVE' ? 'LIVE' : 'DATA DELAYED',
      livePrice: priceResp?.quote?.price ?? null,
      liveSpread,
      candlesByTf: candlesResp ? { [tf]: { candles: candlesResp.candles, status: candlesResp.status } } : {},
      newsPayload,
      historicalBarCount: quantHistoricalStore.getBars(tf).length,
    });
    res.json(overview.macro);
  });

  // Public read-only adaptive model registry snapshot
  router.get('/models', (_req: Request, res: Response) => {
    res.json({
      activeModel: quantModelRegistry.getActiveModel(),
      versions: quantModelRegistry.listVersions(),
      recentOutcomes: quantModelRegistry.listOutcomes(40),
    });
  });

  // Authenticated: Walk-Forward Backtest V2 (uses imported 10-yr archive when available, else Twelve Data candles)
  router.get('/backtest', requireAuth, async (req: Request, res: Response) => {
    try {
      const tf = parseTfParam(req.query.tf, 'M15');
      const histCandles = quantHistoricalStore.toOhlcCandles(tf);
      let candles: OhlcCandle[] = histCandles;
      let sourceLabel = `Imported 10-Year Historical Archive (${tf})`;

      if (candles.length < 100) {
        const liveResp = await registry.getCandles(tf, 500, false, 'XAUUSD');
        if (liveResp.candles.length > candles.length) {
          candles = liveResp.candles;
          sourceLabel = `Twelve Data Live XAUUSD (${liveResp.candles.length} recent bars — import 2016–2025 CSV for full decade)`;
        }
      }

      const report = runQuantBacktestV2(candles, tf, sourceLabel, {
        spread: clampFloat(req.query.spread, DEFAULT_QUANT_BT_CONFIG.spread, 0, 10),
        slippage: clampFloat(req.query.slippage, DEFAULT_QUANT_BT_CONFIG.slippage, 0, 5),
        commission: clampFloat(req.query.commission, DEFAULT_QUANT_BT_CONFIG.commission, 0, 5),
        latencyBars: Math.round(clampFloat(req.query.latencyBars, DEFAULT_QUANT_BT_CONFIG.latencyBars, 1, 5)),
        riskReward: clampFloat(req.query.riskReward, DEFAULT_QUANT_BT_CONFIG.riskReward, 1, 6),
        atrSlMult: clampFloat(req.query.atrSlMult, DEFAULT_QUANT_BT_CONFIG.atrSlMult, 0.5, 5),
      });
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Backtest V2 execution failed.',
      });
    }
  });

  // Authenticated: record a verified TP/SL outcome for adaptive calibration
  router.post('/outcomes', requireAuth, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const dir = body.direction === 'BUY' || body.direction === 'SELL' ? body.direction : null;
    const outcome =
      body.outcome === 'TP_HIT' ||
      body.outcome === 'SL_HIT' ||
      body.outcome === 'EXPIRED' ||
      body.outcome === 'MANUAL_CLOSE'
        ? body.outcome
        : null;
    const entryPrice = Number(body.entryPrice);
    const stopLoss = Number(body.stopLoss);
    const tp1 = Number(body.tp1);
    const predictedProbability = Number(body.predictedProbability ?? 0.5);
    const realizedR = Number(body.realizedR ?? (outcome === 'TP_HIT' ? 1.6 : outcome === 'SL_HIT' ? -1 : 0));

    if (
      !dir ||
      !outcome ||
      !Number.isFinite(entryPrice) ||
      !Number.isFinite(stopLoss) ||
      !Number.isFinite(tp1) ||
      !Number.isFinite(predictedProbability) ||
      !Number.isFinite(realizedR)
    ) {
      res.status(400).json({ error: 'Invalid outcome payload.' });
      return;
    }

    const validRegime: VolatilityRegime =
      body.marketRegime === 'LOW' ||
      body.marketRegime === 'HIGH' ||
      body.marketRegime === 'EXTREME'
        ? body.marketRegime
        : 'NORMAL';

    const recorded = quantModelRegistry.recordOutcome({
      signalId: String(body.signalId ?? `manual-${Date.now()}`).slice(0, 80),
      modelVersion: quantModelRegistry.getActiveModel().version,
      direction: dir,
      entryPrice,
      stopLoss,
      tp1,
      predictedProbability: Math.max(0, Math.min(1, predictedProbability)),
      outcome,
      realizedR: Math.max(-10, Math.min(20, realizedR)),
      marketRegime: validRegime,
      newsRisk: String(body.newsRisk ?? 'NORMAL').slice(0, 32),
    });

    res.status(201).json({
      outcome: recorded,
      activeModel: quantModelRegistry.getActiveModel(),
    });
  });

  // Admin: Import verifiable Dukascopy / OHLCV historical CSV (2016-2025)
  router.post(
    '/history/import',
    requireAdmin,
    express.text({ type: ['text/csv', 'text/plain'], limit: '8mb' }),
    (req: Request, res: Response) => {
      const isTextBody = typeof req.body === 'string';
      const bodyObj = !isTextBody && req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const tfRaw = String(req.query.tf ?? bodyObj.timeframe ?? 'H1').toUpperCase();
      if (!isQuantTimeframe(tfRaw)) {
        res.status(400).json({
          error: `Invalid timeframe "${tfRaw}". Allowed: ${QUANT_TIMEFRAMES.join(', ')}.`,
        });
        return;
      }
      const sourceLabel = String(req.query.source ?? bodyObj.source ?? 'Dukascopy CSV').trim().slice(0, 64) || 'Dukascopy CSV';
      const csvText = isTextBody ? req.body : typeof bodyObj.csvText === 'string' ? bodyObj.csvText : '';
      if (!csvText.trim()) {
        res.status(400).json({ error: 'CSV content is empty.' });
        return;
      }
      if (csvText.length > 8_000_000) {
        res.status(413).json({ error: 'CSV payload exceeds 8MB limit per chunk.' });
        return;
      }

      const parsed = parseHistoricalCsv(csvText, sourceLabel);
      if (parsed.length === 0) {
        res.status(400).json({
          error: 'No valid OHLC/Bid-Ask rows could be parsed. Expected timestamp,open,high,low,close[,askClose,volume].',
        });
        return;
      }

      const stats = quantHistoricalStore.ingestBars(tfRaw, parsed);
      res.json({
        timeframe: tfRaw,
        parsedRows: parsed.length,
        addedRows: stats.added,
        totalBars: stats.total,
        coverage: quantHistoricalStore.getTimeframeCoverage(tfRaw),
      });
    },
  );

  // Admin: Manual EV Trading Labs .json.gz historical XAUUSD M1 upload (preview or commit; pilot locked to Q1 2024)
  router.post(
    '/ev-import',
    requireAdmin,
    express.raw({
      type: ['application/gzip', 'application/x-gzip', 'application/octet-stream', 'application/json'],
      limit: '25mb',
    }),
    (req: Request, res: Response) => {
      const rawBuf = Buffer.isBuffer(req.body)
        ? req.body
        : req.body && typeof req.body === 'object'
          ? Buffer.from(JSON.stringify(req.body), 'utf8')
          : Buffer.alloc(0);
      if (rawBuf.length === 0) {
        res.status(400).json({ error: 'Uploaded file is empty.' });
        return;
      }

      const Q1_2024_PILOT = ['2024-01', '2024-02', '2024-03'];
      const mode: 'preview' | 'commit' = req.query.mode === 'preview' ? 'preview' : 'commit';
      const allowOtherMonths = req.query.allowOtherMonths === 'true';
      const filename = String(req.query.filename ?? 'XAUUSD_2024.json.gz').slice(0, 128);
      const monthsParam = String(req.query.months ?? Q1_2024_PILOT.join(','));
      const requestedMonths = monthsParam
        .split(',')
        .map((m) => m.trim())
        .filter((m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m));

      const pilotSet = new Set(Q1_2024_PILOT);
      if (!allowOtherMonths && requestedMonths.some((m) => !pilotSet.has(m))) {
        res.status(400).json({
          error: 'First pilot import is strictly locked to 2024-01, 2024-02, and 2024-03. Additional months/years require explicit approval.',
        });
        return;
      }

      const pilotMonths = allowOtherMonths && requestedMonths.length > 0 ? requestedMonths : Q1_2024_PILOT;
      const expBarsRaw = req.query.expectedBars !== undefined ? Number(req.query.expectedBars) : null;
      const expSizeRaw = req.query.expectedSizeBytes !== undefined ? Number(req.query.expectedSizeBytes) : null;
      const expSha = typeof req.query.expectedSha256 === 'string' ? req.query.expectedSha256.trim() : null;

      const { report, bars } = processEvJsonGzUpload({
        rawBytes: rawBuf,
        filename,
        mode,
        pilotMonths,
        expectedBars: expBarsRaw !== null && Number.isFinite(expBarsRaw) ? expBarsRaw : null,
        expectedSizeBytes: expSizeRaw !== null && Number.isFinite(expSizeRaw) ? expSizeRaw : null,
        expectedSha256: expSha || null,
      });

      if (mode === 'commit' && report.status === 'COMMITTED' && bars.length > 0) {
        quantHistoricalStore.ingestBars('M1', bars);
      }

      const statusCode =
        report.status === 'COMMITTED' ||
        report.status === 'PREVIEW_READY' ||
        report.status === 'EMPTY_PILOT_SLICE'
          ? 200
          : 422;
      res.status(statusCode).json(report);
    },
  );

  // Admin: List recent EV Trading Labs manual import audit reports
  router.get('/ev-imports', requireAdmin, (_req: Request, res: Response) => {
    res.json({ reports: listEvImportReports() });
  });

  // Admin: Validation-gated promotion of candidate model weights
  router.post('/models/evaluate', requireAdmin, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawW = (body.weights && typeof body.weights === 'object' ? body.weights : {}) as Record<string, unknown>;
    const weights: QuantModelWeights = {
      trend: clampFloat(rawW.trend, DEFAULT_MODEL_WEIGHTS.trend, 0, 1),
      momentum: clampFloat(rawW.momentum, DEFAULT_MODEL_WEIGHTS.momentum, 0, 1),
      structure: clampFloat(rawW.structure, DEFAULT_MODEL_WEIGHTS.structure, 0, 1),
      mtf: clampFloat(rawW.mtf, DEFAULT_MODEL_WEIGHTS.mtf, 0, 1),
      volatility: clampFloat(rawW.volatility, DEFAULT_MODEL_WEIGHTS.volatility, 0, 1),
      session: clampFloat(rawW.session, DEFAULT_MODEL_WEIGHTS.session, 0, 1),
      news: clampFloat(rawW.news, DEFAULT_MODEL_WEIGHTS.news, 0, 1),
    };
    const candidateBrierScore = Number(body.candidateBrierScore);
    const note = typeof body.note === 'string' ? body.note : '';
    const result = quantModelRegistry.evaluateAndPromote(weights, note, candidateBrierScore);
    res.status(result.promoted ? 200 : 409).json(result);
  });

  // Admin: Roll back active model weights to previous version
  router.post('/models/rollback', requireAdmin, (req: Request, res: Response) => {
    const adminEmail = getReqAuth(req)?.user.email ?? 'admin';
    const result = quantModelRegistry.rollbackToPrevious(adminEmail);
    res.status(result.rolledBack ? 200 : 409).json(result);
  });

  return { router };
}
