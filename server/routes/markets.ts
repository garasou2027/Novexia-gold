import express, { type Request, type Response, type Router } from 'express';
import type { ServerConfig } from '../config.ts';
import {
  MARKET_TIMEFRAMES,
  type MarketCandleDto,
  type MarketCatalogResponseDto,
  type MarketCategory,
  type MarketInstrumentDto,
  type MarketProviderHealthDto,
  type MarketTimeframe,
} from '../../src/markets/types.ts';
import {
  SUPPORTED_INSTRUMENTS,
  getInstrumentSpec,
  resolveInstrumentSpec,
} from '../../src/xauusd/instruments.ts';
import { analyzeMarketCandles } from '../markets/analyzer.ts';
import { MultiMarketRegistry } from '../markets/registry.ts';
import type { MarketDataRegistry } from '../market/providerRegistry.ts';

function parseTimeframe(raw: unknown): MarketTimeframe | null {
  if (typeof raw !== 'string') return 'H1';
  const upper = raw.trim().toUpperCase();
  if (MARKET_TIMEFRAMES.includes(upper as MarketTimeframe)) {
    return upper as MarketTimeframe;
  }
  return null;
}

function buildTwelveDataCatalogDto(registry: MarketDataRegistry): MarketCatalogResponseDto {
  const snaps = registry.getInstrumentSnapshots();
  const wsDiag = registry.getWsDiagnostics();
  const tdConfigured = Boolean(registry.selectActiveQuoteProvider());
  const countsByCategory: Record<MarketCategory, number> = {
    CRYPTO: 0,
    FOREX: 0,
    METALS: 0,
    OTHER: 0,
  };

  const instruments: MarketInstrumentDto[] = snaps.map((s) => {
    countsByCategory[s.category] += 1;
    return {
      symbol: s.symbol,
      providerSymbol: s.twelveDataSymbol,
      displayName: s.displayName,
      category: s.category,
      provider: 'twelvedata',
      baseAsset: getInstrumentSpec(s.symbol).baseAsset,
      quoteAsset: getInstrumentSpec(s.symbol).quoteAsset,
      decimals: s.decimals,
      available: s.available !== false,
      price: s.price,
      changePercent24h: s.changePercent,
      volume24h: null,
      supportedTimeframes: ['M1', 'M5', 'M15', 'H1', 'H4'],
      dataTimestampUtc: s.lastQuoteUtc,
      delayed: s.displayState !== 'LIVE',
    };
  });

  const liveCount = snaps.filter((s) => s.displayState === 'LIVE').length;
  const knownAvailable = snaps.filter((s) => s.available === true).length;
  const health: MarketProviderHealthDto = {
    id: 'twelvedata',
    name: 'Twelve Data (Source unique — Forex, Métaux & Crypto)',
    categories: ['FOREX', 'METALS', 'CRYPTO'],
    status: !tdConfigured ? 'UNCONFIGURED' : liveCount > 0 ? 'ONLINE' : 'DEGRADED',
    availableCount: knownAvailable > 0 ? knownAvailable : instruments.length,
    latencyMs: null,
    lastCheckedUtc: new Date().toISOString(),
    supportedTimeframes: ['M1', 'M5', 'M15', 'H1', 'H4'],
    note: `${SUPPORTED_INSTRUMENTS.length} instruments configurés · ${knownAvailable} vérifiés · ${liveCount} LIVE · WS ${wsDiag.state.toUpperCase()} (${wsDiag.subscribedSymbols.length}/${wsDiag.maxSymbols}).`,
    error: wsDiag.lastError,
  };

  return {
    updatedAtUtc: new Date().toISOString(),
    cacheTtlSec: 30,
    totalAvailable: instruments.length,
    countsByCategory,
    providers: [health],
    instruments,
  };
}

export function createMarketsRouter(
  config: ServerConfig,
  sharedRegistry?: MarketDataRegistry,
): Router {
  const router = express.Router();
  const useExclusiveTwelveData = config.marketDataMode === 'twelvedata' && Boolean(sharedRegistry);
  const legacyRegistry = useExclusiveTwelveData ? null : new MultiMarketRegistry(config);

  router.get('/catalog', async (req: Request, res: Response) => {
    try {
      if (useExclusiveTwelveData && sharedRegistry) {
        const force = req.query.force === '1' || req.query.force === 'true';
        if (force) {
          // Probe a small safe batch only (max 3 credits) to preserve Twelve Data free-tier quotas
          const unprobed = sharedRegistry
            .getInstrumentSnapshots()
            .filter((s) => s.available === null)
            .slice(0, 3)
            .map((s) => s.symbol);
          if (unprobed.length > 0) {
            try {
              await sharedRegistry.probeInstruments(unprobed);
            } catch {
              // Keep honest cached/unknown availability on quota limit
            }
          }
        }
        res.json(buildTwelveDataCatalogDto(sharedRegistry));
        return;
      }
      const force = req.query.force === '1' || req.query.force === 'true';
      const catalog = await legacyRegistry!.getCatalog(force);
      res.json(catalog);
    } catch (err) {
      res.status(502).json({
        error: 'MARKET_CATALOG_ERROR',
        message: err instanceof Error ? err.message : 'Impossible de charger le catalogue multi-marchés.',
      });
    }
  });

  router.get('/health', async (req: Request, res: Response) => {
    try {
      if (useExclusiveTwelveData && sharedRegistry) {
        const dto = buildTwelveDataCatalogDto(sharedRegistry);
        res.json({
          updatedAtUtc: dto.updatedAtUtc,
          totalAvailable: dto.totalAvailable,
          providers: dto.providers,
        });
        return;
      }
      const force = req.query.force === '1' || req.query.force === 'true';
      const health = await legacyRegistry!.getHealth(force);
      res.json(health);
    } catch (err) {
      res.status(502).json({
        error: 'MARKET_HEALTH_ERROR',
        message: err instanceof Error ? err.message : 'Erreur de vérification des fournisseurs.',
      });
    }
  });

  router.get('/candles', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const tf = parseTimeframe(req.query.tf);
    if (!symbol.trim()) {
      res.status(400).json({ error: 'MISSING_SYMBOL', message: 'Paramètre symbol requis.' });
      return;
    }
    if (!tf) {
      res.status(400).json({
        error: 'INVALID_TIMEFRAME',
        message: `Unité de temps invalide. Valeurs acceptées : ${MARKET_TIMEFRAMES.join(', ')}.`,
      });
      return;
    }
    try {
      if (useExclusiveTwelveData && sharedRegistry) {
        const spec = resolveInstrumentSpec(symbol);
        if (!spec) {
          res.status(400).json({
            error: 'UNSUPPORTED_SYMBOL',
            message: `Symbole non pris en charge par le catalogue Twelve Data : ${symbol}`,
          });
          return;
        }
        const tdRes = await sharedRegistry.getCandles(tf, 180, false, spec.symbol);
        const candles: MarketCandleDto[] = tdRes.candles.map((c) => ({
          timeSec: Math.floor(c.timestampMs / 1000),
          timeUtc: new Date(c.timestampMs).toISOString(),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume ?? 0,
        }));
        res.json({
          symbol: spec.symbol,
          displayName: spec.displayName,
          category: spec.category,
          provider: 'twelvedata',
          timeframe: tf,
          decimals: spec.decimals,
          candles,
          fetchedAtUtc: new Date().toISOString(),
          stale: tdRes.status === 'STALE' || tdRes.status === 'ERROR',
          delayed: tdRes.status !== 'LIVE',
        });
        return;
      }
      const payload = await legacyRegistry!.getCandles(symbol, tf);
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        error: 'CANDLES_UNAVAILABLE',
        message: err instanceof Error ? err.message : 'Données historiques indisponibles.',
      });
    }
  });

  router.get('/analyze', async (req: Request, res: Response) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
    const tf = parseTimeframe(req.query.tf);
    if (!symbol.trim()) {
      res.status(400).json({ error: 'MISSING_SYMBOL', message: 'Paramètre symbol requis.' });
      return;
    }
    if (!tf) {
      res.status(400).json({
        error: 'INVALID_TIMEFRAME',
        message: `Unité de temps invalide. Valeurs acceptées : ${MARKET_TIMEFRAMES.join(', ')}.`,
      });
      return;
    }
    if (useExclusiveTwelveData && sharedRegistry) {
      const spec = resolveInstrumentSpec(symbol);
      if (!spec) {
        res.status(400).json({
          error: 'UNSUPPORTED_SYMBOL',
          message: `Symbole non pris en charge par le catalogue Twelve Data : ${symbol}`,
        });
        return;
      }
      const tdRes = await sharedRegistry.getCandles(tf, 180, false, spec.symbol);
      const candles: MarketCandleDto[] = tdRes.candles.map((c) => ({
        timeSec: Math.floor(c.timestampMs / 1000),
        timeUtc: new Date(c.timestampMs).toISOString(),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume ?? 0,
      }));
      const result = analyzeMarketCandles({
        instrument: {
          symbol: spec.symbol,
          providerSymbol: spec.twelveDataSymbol,
          displayName: spec.displayName,
          category: spec.category,
          provider: 'twelvedata',
          baseAsset: spec.baseAsset,
          quoteAsset: spec.quoteAsset,
          decimals: spec.decimals,
          available: tdRes.candles.length > 0,
          price: tdRes.candles.at(-1)?.close ?? null,
          changePercent24h: null,
          volume24h: null,
          supportedTimeframes: ['M1', 'M5', 'M15', 'H1', 'H4'],
          dataTimestampUtc: tdRes.provenance.sourceTimestampUtc,
          delayed: tdRes.status !== 'LIVE',
        },
        timeframe: tf,
        candles,
        changePercent24h: null,
      });
      res.status(result.status === 'PROVIDER_ERROR' ? 502 : 200).json(result);
      return;
    }
    const result = await legacyRegistry!.analyze(symbol, tf);
    res.status(result.status === 'PROVIDER_ERROR' ? 502 : 200).json(result);
  });

  return router;
}
