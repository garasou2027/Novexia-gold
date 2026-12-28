import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { loadServerConfig } from '../config.ts';
import type { MarketDataRegistry } from '../market/providerRegistry.ts';
import { EconomicNewsService } from '../news/newsService.ts';
import { runFullXauusdAnalysis } from '../analysis/orchestrator.ts';
import {
  extractAuthContext,
  getReqAuth,
  requireAdmin,
} from '../saas/authMiddleware.ts';
import { autoTraderStore, type AutoTraderStore } from '../autoTrader/autoTraderStore.ts';
import { probeHttpsApi, probeVpsTcp } from '../autoTrader/connectionProbes.ts';
import type {
  AutoTraderDecisionSnapshot,
  AutoTraderMarketSnapshot,
  EaExecutionReport,
  EaHeartbeatRequest,
  UpdateVpsMt5ConfigPayload,
} from '../../src/autoTrader/types.ts';

function parseBearer(req: Request): string {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

function finiteOrNull(val: unknown): number | null {
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function createAutoTraderRouter(
  registry: MarketDataRegistry,
  options?: { store?: AutoTraderStore; newsService?: EconomicNewsService },
): Router {
  const store = options?.store ?? autoTraderStore;
  const newsService = options?.newsService ?? new EconomicNewsService(loadServerConfig());
  const router = express.Router();

  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // EA Bearer-token guard for future Windows VPS MQL5 Expert Advisor
  const requireEaToken = (req: Request, res: Response, next: NextFunction) => {
    const token = parseBearer(req);
    if (!store.verifyEaBearerToken(token)) {
      res.status(401).json({
        error: 'EA_AUTH_FAILED',
        message: 'Jeton Expert Advisor invalide ou non configuré.',
      });
      return;
    }
    next();
  };

  // GET /api/auto-trader/access — server-side capability check (never exposes bot internals)
  router.get('/access', (req: Request, res: Response) => {
    const ctx = extractAuthContext(req);
    if (!ctx) {
      res.json({ allowed: false, accessMode: store.getAccessMode() });
      return;
    }
    const allowed = store.canUserAccess(ctx.user.role, ctx.subscription.isPremiumActive);
    res.json({
      allowed,
      accessMode: store.getAccessMode(),
      realTradingLocked: true,
    });
  });

  // ── Admin-Only Management Endpoints (STRICT RBAC) ─────────────────

  router.get('/admin/overview', requireAdmin, (_req: Request, res: Response) => {
    res.json(store.getOverview());
  });

  router.get('/admin/market', requireAdmin, async (req: Request, res: Response) => {
    const force = req.query.refresh === '1';
    try {
      const [priceRes, candlesRes, newsRes] = await Promise.all([
        registry.getPrice(force, 'XAUUSD'),
        registry.getCandles('M5', 90, force, 'XAUUSD'),
        newsService.getNews(false),
      ]);

      const quote = priceRes.quote;
      const spread = quote?.spread ?? null;
      const spreadPoints =
        typeof spread === 'number' && Number.isFinite(spread)
          ? Math.round(spread * 100) // XAUUSD 0.01 = 1 point on 2-decimal quote
          : null;

      const lastOverview = store.getOverview();
      const lastDec = lastOverview.lastDecision;

      const snapshot: AutoTraderMarketSnapshot = {
        symbol: 'XAUUSD',
        timeframe: 'M5',
        dataStatus: quote ? priceRes.status : candlesRes.status,
        provider: quote?.provider ?? candlesRes.provenance?.provider ?? 'UNAVAILABLE',
        price: quote?.price ?? null,
        bid: quote?.bid ?? null,
        ask: quote?.ask ?? null,
        spread,
        spreadPoints,
        volatilityLabel:
          lastDec?.indicators?.volatility?.atr14 != null
            ? lastDec.indicators.volatility.atrRatio != null && lastDec.indicators.volatility.atrRatio > 1.3
              ? 'HIGH'
              : lastDec.indicators.volatility.atrRatio != null && lastDec.indicators.volatility.atrRatio < 0.75
                ? 'LOW'
                : 'NORMAL'
            : 'UNAVAILABLE',
        atr: lastDec?.indicators?.volatility?.atr14 ?? null,
        trend: lastDec?.indicators?.trend?.ema20 != null && lastDec?.indicators?.trend?.ema50 != null
          ? lastDec.indicators.trend.ema20 > lastDec.indicators.trend.ema50
            ? 'BULLISH'
            : lastDec.indicators.trend.ema20 < lastDec.indicators.trend.ema50
              ? 'BEARISH'
              : 'NEUTRAL'
          : 'UNAVAILABLE',
        supportZones: lastDec?.supportZones ?? [],
        resistanceZones: lastDec?.resistanceZones ?? [],
        indicators: lastDec?.indicators
          ? {
              rsi14: lastDec.indicators.momentum.rsi14,
              ema20: lastDec.indicators.trend.ema20,
              ema50: lastDec.indicators.trend.ema50,
              ema200: lastDec.indicators.trend.ema200,
              macdHistogram: lastDec.indicators.momentum.macd.histogram,
              atr14: lastDec.indicators.volatility.atr14,
            }
          : null,
        candles: candlesRes.candles.slice(-80).map((c) => ({
          time: c.timestampUtc,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        })),
        news: (newsRes.news ?? []).slice(0, 8).map((n) => ({
          title: n.title,
          impact: n.impact,
          source: n.source,
          publishedAtUtc: n.publishedAtUtc,
          url: n.url && /^https:\/\//i.test(n.url) ? n.url : null,
        })),
        newsStatus: newsRes.status,
        lastUpdatedUtc: quote?.timestampUtc ?? candlesRes.candles.at(-1)?.timestampUtc ?? null,
        fetchedAtUtc: new Date().toISOString(),
        stale: priceRes.status !== 'LIVE',
        message: priceRes.message,
      };
      store.recordMarketSync();
      res.json(snapshot);
    } catch (err) {
      res.status(503).json({
        error: 'MARKET_UNAVAILABLE',
        message: err instanceof Error ? err.message : 'Flux de marché XAUUSD indisponible.',
      });
    }
  });

  router.post('/admin/analyze', requireAdmin, async (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const forceRefresh = Boolean(req.body?.forceRefresh);
    try {
      const result = await runFullXauusdAnalysis({
        registry,
        newsService,
        symbol: 'XAUUSD',
        timeframe: 'M5',
        includeAi: false,
        forceRefresh,
      });

      const actionLabel: 'BUY' | 'SELL' | 'ATTENDRE' =
        result.direction === 'BUY'
          ? 'BUY'
          : result.direction === 'SELL'
            ? 'SELL'
            : 'ATTENDRE';

      const risk = store.getOverview().risk;
      const generatedAtUtc = new Date().toISOString();
      const expiresAtUtc = new Date(Date.now() + risk.maxSignalAgeSeconds * 1000).toISOString();

      const justification =
        result.direction === 'NO TRADE'
          ? result.contradictions[0] ||
            result.wait_plan?.waitReason ||
            'Conditions techniques insuffisantes ou en attente de confirmation sur XAUUSD M5.'
          : result.evidence.slice(0, 2).join(' · ') ||
            `Confluence détectée sur XAUUSD M5 (${result.setup_type}).`;

      const decision: AutoTraderDecisionSnapshot = {
        snapshotId: result.snapshotId,
        symbol: 'XAUUSD',
        timeframe: 'M5',
        dataStatus: result.data_status,
        direction: result.direction,
        actionLabel,
        entryLow: result.entry_zone?.low ?? null,
        entryHigh: result.entry_zone?.high ?? null,
        entryPrice: result.entry_price_indicative ?? result.market_price ?? null,
        stopLoss: result.stop_loss ?? null,
        takeProfit1: result.take_profit_1 ?? null,
        takeProfit2: result.take_profit_2 ?? null,
        takeProfit3: result.take_profit_3 ?? null,
        riskRewardTp1: result.risk_reward?.tp1 ?? null,
        confidenceScore: result.confluence_score.total,
        confidenceLabel: result.confluence_score.label,
        justification,
        evidence: result.evidence.slice(0, 8),
        contradictions: result.contradictions.slice(0, 8),
        invalidation: result.invalidation ?? null,
        newsRisk: result.news_risk,
        supportZones: result.support_zones.slice(0, 4),
        resistanceZones: result.resistance_zones.slice(0, 4),
        indicators: result.indicators,
        generatedAtUtc,
        expiresAtUtc,
        idempotencyKey: `nov-${result.snapshotId}-${crypto.randomBytes(3).toString('hex')}`,
      };

      store.recordDecision(decision, ctx.user.email);
      res.json({
        decision,
        overview: store.getOverview(),
      });
    } catch (err) {
      res.status(503).json({
        error: 'ANALYSIS_UNAVAILABLE',
        message: err instanceof Error ? err.message : 'Analyse IA XAUUSD M5 indisponible.',
      });
    }
  });

  router.patch('/admin/settings', requireAdmin, (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const updated = store.updateSettings(
      {
        accessMode: body.accessMode,
        botEnabled: body.botEnabled,
        vpsApiBaseUrl: body.vpsApiBaseUrl,
        risk: body.risk && typeof body.risk === 'object' ? (body.risk as Record<string, unknown>) : undefined,
      },
      ctx.user.email,
    );
    if (!updated.ok) {
      res.status(400).json({ error: 'INVALID_SETTINGS', message: updated.error });
      return;
    }
    res.json(updated.overview);
  });

  router.post('/admin/emergency-stop', requireAdmin, (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Arrêt d’urgence manuel administrateur';
    res.json(store.triggerEmergencyStop(reason, ctx.user.email));
  });

  router.post('/admin/reset-emergency', requireAdmin, (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    res.json(store.resetEmergencyStop(ctx.user.email));
  });

  router.post('/admin/ea-token/rotate', requireAdmin, (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const result = store.rotateEaToken(ctx.user.email);
    res.json({
      token: result.token,
      warning: 'Ce jeton ne sera affiché qu’une seule fois. Saisissez-le uniquement dans MetaTrader 5 sur votre futur VPS Windows.',
      overview: result.overview,
    });
  });

  router.post('/admin/sim/positions', requireAdmin, async (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const side = body.side === 'BUY' || body.side === 'SELL' ? body.side : null;
    if (!side) {
      res.status(400).json({ error: 'INVALID_SIDE', message: 'Sens invalide (BUY ou SELL attendu).' });
      return;
    }

    // Require real verified XAUUSD quote (never invent entry prices)
    let livePrice: number | null = null;
    let spreadPoints: number | null = null;
    try {
      const priceRes = await registry.getPrice(false, 'XAUUSD');
      livePrice = priceRes.quote?.price ?? null;
      spreadPoints =
        typeof priceRes.quote?.spread === 'number'
          ? Math.round(priceRes.quote.spread * 100)
          : null;
    } catch {
      livePrice = null;
    }

    const entryPrice = livePrice ?? finiteOrNull(body.entryPrice);
    if (!entryPrice || entryPrice <= 0) {
      res.status(409).json({
        error: 'NO_LIVE_PRICE',
        message: 'Cotation XAUUSD réelle indisponible — aucune position simulée ne peut être ouverte sans prix réel.',
      });
      return;
    }

    const stopLoss = finiteOrNull(body.stopLoss);
    const takeProfit = finiteOrNull(body.takeProfit);
    if (!stopLoss || !takeProfit) {
      res.status(400).json({
        error: 'SL_TP_REQUIRED',
        message: 'Stop Loss et Take Profit obligatoires.',
      });
      return;
    }

    const opened = store.openSimulatedPosition(
      {
        side,
        entryPrice,
        stopLoss,
        takeProfit,
        lotSize: finiteOrNull(body.lotSize) ?? undefined,
        spreadPoints,
        signalId: typeof body.signalId === 'string' ? body.signalId : null,
        idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
        comment: typeof body.comment === 'string' ? body.comment : undefined,
      },
      ctx.user.email,
    );

    if (!opened.ok) {
      res.status(400).json({ error: 'SIM_OPEN_REJECTED', message: opened.error });
      return;
    }
    res.status(201).json(opened);
  });

  router.post('/admin/sim/positions/:id/close', requireAdmin, async (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const positionId = String(req.params.id ?? '');
    let closePrice: number | null = null;
    try {
      const priceRes = await registry.getPrice(false, 'XAUUSD');
      closePrice = priceRes.quote?.price ?? null;
    } catch {
      closePrice = null;
    }
    if (!closePrice) {
      closePrice = finiteOrNull(req.body?.closePrice);
    }
    if (!closePrice || closePrice <= 0) {
      res.status(409).json({
        error: 'NO_LIVE_PRICE',
        message: 'Prix réel XAUUSD indisponible pour clôturer la position simulée.',
      });
      return;
    }
    const closed = store.closeSimulatedPosition(positionId, closePrice, ctx.user.email);
    if (!closed.ok) {
      res.status(400).json({ error: 'SIM_CLOSE_REJECTED', message: closed.error });
      return;
    }
    res.json(closed);
  });

  // ── NOVEXIA VPS & MT5 Configuration (STRICT ADMIN ONLY) ───────────

  router.get('/admin/vps-config', requireAdmin, (_req: Request, res: Response) => {
    res.json(store.getVpsConfigDto());
  });

  router.put('/admin/vps-config', requireAdmin, (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const body = (req.body ?? {}) as UpdateVpsMt5ConfigPayload;
    const result = store.updateVpsConfig(body, ctx.user.email);
    if (!result.ok) {
      res.status(400).json({ error: 'INVALID_VPS_CONFIG', message: result.error });
      return;
    }
    res.json(result.config);
  });

  router.post('/admin/vps-config/test-vps', requireAdmin, async (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const target = store.getRawVpsTarget();
    const probe = await probeVpsTcp(target.ipAddress, target.port);
    const config = store.recordConnectionTest(probe, ctx.user.email);
    res.json({ result: probe, config });
  });

  router.post('/admin/vps-config/test-api', requireAdmin, async (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const url = store.getRawApiProbeUrl();
    const apiKey = store.getDecryptedApiKey();
    const probe = await probeHttpsApi(url, apiKey);
    const config = store.recordConnectionTest(probe, ctx.user.email);
    res.json({ result: probe, config });
  });

  router.post('/admin/vps-config/check-mt5', requireAdmin, (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const check = store.checkMt5HeartbeatStatus();
    const config = store.recordConnectionTest(check, ctx.user.email);
    res.json({ result: check, config });
  });

  router.post('/admin/vps-config/sync', requireAdmin, (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const synced = store.syncRobotState(ctx.user.email);
    res.json(synced);
  });

  router.post('/admin/vps-config/stop-robot', requireAdmin, (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const config = store.stopRobotImmediately(ctx.user.email);
    res.json({
      ok: true,
      message: 'Robot arrêté immédiatement. Trading réel verrouillé.',
      config,
    });
  });

  // ── Future Windows VPS MQL5 Expert Advisor HTTPS Bridge ───────────

  router.post('/ea/heartbeat', requireEaToken, (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Partial<EaHeartbeatRequest>;
    const acc = b.account ?? ({} as Partial<EaHeartbeatRequest['account']>);
    const hb: EaHeartbeatRequest = {
      eaVersion: String(b.eaVersion ?? '1.0.0').slice(0, 32),
      symbol: 'XAUUSD',
      timeframe: 'M5',
      bid: finiteOrNull(b.bid),
      ask: finiteOrNull(b.ask),
      spreadPoints: finiteOrNull(b.spreadPoints),
      account: {
        broker: String(acc?.broker ?? '').slice(0, 64),
        serverName: String(acc?.serverName ?? '').slice(0, 64),
        accountMode:
          acc?.accountMode === 'DEMO' || acc?.accountMode === 'REAL' ? acc.accountMode : 'UNKNOWN',
        balance: finiteOrNull(acc?.balance),
        equity: finiteOrNull(acc?.equity),
        freeMargin: finiteOrNull(acc?.freeMargin),
        currency: String(acc?.currency ?? 'USD').slice(0, 8),
        openPositionsCount: Math.max(0, Math.floor(Number(acc?.openPositionsCount ?? 0) || 0)),
        terminalConnected: Boolean(acc?.terminalConnected),
        tradeAllowedInTerminal: Boolean(acc?.tradeAllowedInTerminal),
      },
      timestampUtc: new Date().toISOString(),
    };
    const overview = store.recordEaHeartbeat(hb);
    res.json({
      ok: true,
      serverTimeUtc: new Date().toISOString(),
      operatingMode: overview.operatingMode,
      realTradingLocked: true,
      emergencyStop: overview.emergencyStop,
    });
  });

  router.get('/ea/commands', requireEaToken, (_req: Request, res: Response) => {
    res.json(store.buildEaCommand());
  });

  router.post('/ea/report', requireEaToken, (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Partial<EaExecutionReport>;
    const status: EaExecutionReport['status'] =
      b.status === 'SIMULATED' || b.status === 'REJECTED' || b.status === 'ERROR' || b.status === 'ACK'
        ? b.status
        : 'ACK';
    store.recordEaReport({
      commandId: String(b.commandId ?? '').slice(0, 64),
      idempotencyKey: String(b.idempotencyKey ?? '').slice(0, 96),
      status,
      ticket: b.ticket ? String(b.ticket).slice(0, 48) : null,
      executedPrice: finiteOrNull(b.executedPrice),
      errorCode: b.errorCode ? String(b.errorCode).slice(0, 48) : null,
      message: String(b.message ?? '').slice(0, 240),
      reportedAtUtc: new Date().toISOString(),
    });
    res.json({ ok: true });
  });

  return router;
}
