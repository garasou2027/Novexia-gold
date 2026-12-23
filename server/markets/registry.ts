import type { ServerConfig } from '../config.ts';
import type {
  MarketAnalysisResultDto,
  MarketCandleDto,
  MarketCandlesResponseDto,
  MarketCatalogResponseDto,
  MarketCategory,
  MarketInstrumentDto,
  MarketProviderHealthDto,
  MarketTimeframe,
} from '../../src/markets/types.ts';
import { MARKET_TIMEFRAMES } from '../../src/markets/types.ts';
import { analyzeMarketCandles, evaluateFreshnessForTimeframe, sanitizeCandles } from './analyzer.ts';
import {
  fetchBinanceCandles,
  fetchFrankfurterDailyCandles,
  fetchTwelveDataCandles,
  loadBinanceCatalog,
  loadFrankfurterFallbackCatalog,
  loadTwelveDataCatalog,
} from './providers.ts';

const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const CANDLES_CACHE_TTL_MS = 30 * 1000;

export interface MarketRegistryDeps {
  loadBinance?: () => Promise<{ instruments: MarketInstrumentDto[]; health: MarketProviderHealthDto }>;
  loadTwelveData?: (apiKey: string) => Promise<{ instruments: MarketInstrumentDto[]; health: MarketProviderHealthDto }>;
  loadFrankfurter?: () => Promise<{ instruments: MarketInstrumentDto[]; health: MarketProviderHealthDto }>;
  fetchBinanceCandles?: (providerSymbol: string, tf: MarketTimeframe) => Promise<MarketCandleDto[]>;
  fetchTwelveDataCandles?: (providerSymbol: string, tf: MarketTimeframe, apiKey: string) => Promise<MarketCandleDto[]>;
  fetchFrankfurterCandles?: (providerSymbol: string) => Promise<MarketCandleDto[]>;
}

export class MultiMarketRegistry {
  private readonly twelveDataApiKey: string;
  private readonly deps: Required<MarketRegistryDeps>;
  private catalogCache: { data: MarketCatalogResponseDto; fetchedAtMs: number } | null = null;
  private candlesCache = new Map<string, { candles: MarketCandleDto[]; fetchedAtMs: number }>();

  constructor(config: Pick<ServerConfig, 'twelveDataApiKey'>, deps: MarketRegistryDeps = {}) {
    this.twelveDataApiKey = config.twelveDataApiKey;
    this.deps = {
      loadBinance: deps.loadBinance ?? (() => loadBinanceCatalog(60)),
      loadTwelveData: deps.loadTwelveData ?? ((k) => loadTwelveDataCatalog(k)),
      loadFrankfurter: deps.loadFrankfurter ?? (() => loadFrankfurterFallbackCatalog()),
      fetchBinanceCandles: deps.fetchBinanceCandles ?? ((s, tf) => fetchBinanceCandles(s, tf, 220)),
      fetchTwelveDataCandles: deps.fetchTwelveDataCandles ?? ((s, tf, k) => fetchTwelveDataCandles(s, tf, k, 180)),
      fetchFrankfurterCandles: deps.fetchFrankfurterCandles ?? ((s) => fetchFrankfurterDailyCandles(s)),
    };
  }

  async getCatalog(forceRefresh = false): Promise<MarketCatalogResponseDto> {
    const nowMs = Date.now();
    if (!forceRefresh && this.catalogCache && nowMs - this.catalogCache.fetchedAtMs < CATALOG_CACHE_TTL_MS) {
      return this.catalogCache.data;
    }

    // Run independent provider checks in parallel so one failure never blocks the others
    const [binanceRes, tdRes] = await Promise.all([
      this.deps.loadBinance(),
      this.deps.loadTwelveData(this.twelveDataApiKey),
    ]);

    const providers: MarketProviderHealthDto[] = [binanceRes.health, tdRes.health];
    const instruments: MarketInstrumentDto[] = [
      ...binanceRes.instruments.filter((i) => i.available),
      ...tdRes.instruments.filter((i) => i.available),
    ];

    // If Twelve Data Forex is unavailable or unconfigured, probe independent ECB D1 reference fallback
    const hasLiveForex = tdRes.instruments.some((i) => i.available && i.category === 'FOREX');
    if (!hasLiveForex) {
      const fxRes = await this.deps.loadFrankfurter();
      providers.push(fxRes.health);
      instruments.push(...fxRes.instruments.filter((i) => i.available));
    }

    const countsByCategory: Record<MarketCategory, number> = {
      CRYPTO: 0,
      FOREX: 0,
      METALS: 0,
      OTHER: 0,
    };
    for (const inst of instruments) {
      countsByCategory[inst.category] += 1;
    }

    const data: MarketCatalogResponseDto = {
      updatedAtUtc: new Date(nowMs).toISOString(),
      cacheTtlSec: Math.round(CATALOG_CACHE_TTL_MS / 1000),
      totalAvailable: instruments.length,
      countsByCategory,
      providers,
      instruments,
    };
    this.catalogCache = { data, fetchedAtMs: nowMs };
    return data;
  }

  async getHealth(forceRefresh = false): Promise<{
    updatedAtUtc: string;
    totalAvailable: number;
    providers: MarketProviderHealthDto[];
  }> {
    const catalog = await this.getCatalog(forceRefresh);
    return {
      updatedAtUtc: catalog.updatedAtUtc,
      totalAvailable: catalog.totalAvailable,
      providers: catalog.providers,
    };
  }

  async resolveInstrument(symbolRaw: string): Promise<MarketInstrumentDto | null> {
    const norm = symbolRaw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!norm) return null;
    const catalog = await this.getCatalog(false);
    return catalog.instruments.find((i) => i.symbol.toUpperCase() === norm && i.available) ?? null;
  }

  async getCandles(symbolRaw: string, tf: MarketTimeframe): Promise<MarketCandlesResponseDto> {
    if (!MARKET_TIMEFRAMES.includes(tf)) {
      throw new Error(`Unité de temps invalide : ${tf}`);
    }
    const inst = await this.resolveInstrument(symbolRaw);
    if (!inst) {
      throw new Error(`Instrument indisponible ou non vérifié : ${symbolRaw}`);
    }
    if (!inst.supportedTimeframes.includes(tf)) {
      throw new Error(
        `Unité de temps ${tf} non disponible pour ${inst.symbol} via ${inst.provider} (disponibles : ${inst.supportedTimeframes.join(', ')}).`,
      );
    }

    const cacheKey = `${inst.provider}:${inst.symbol}:${tf}`;
    const nowMs = Date.now();
    const cached = this.candlesCache.get(cacheKey);
    let rawCandles: MarketCandleDto[];

    if (cached && nowMs - cached.fetchedAtMs < CANDLES_CACHE_TTL_MS) {
      rawCandles = cached.candles;
    } else {
      if (inst.provider === 'binance') {
        rawCandles = await this.deps.fetchBinanceCandles(inst.providerSymbol, tf);
      } else if (inst.provider === 'twelvedata') {
        rawCandles = await this.deps.fetchTwelveDataCandles(inst.providerSymbol, tf, this.twelveDataApiKey);
      } else if (inst.provider === 'frankfurter') {
        rawCandles = await this.deps.fetchFrankfurterCandles(inst.providerSymbol);
      } else {
        throw new Error(`Fournisseur non pris en charge : ${inst.provider}`);
      }
      rawCandles = sanitizeCandles(rawCandles);
      this.candlesCache.set(cacheKey, { candles: rawCandles, fetchedAtMs: nowMs });
    }

    const last = rawCandles.at(-1) ?? null;
    const freshness = evaluateFreshnessForTimeframe(last?.timeSec ?? null, tf, nowMs);

    return {
      symbol: inst.symbol,
      displayName: inst.displayName,
      category: inst.category,
      provider: inst.provider,
      timeframe: tf,
      decimals: inst.decimals,
      candles: rawCandles,
      fetchedAtUtc: new Date(nowMs).toISOString(),
      stale: freshness.stale,
      delayed: freshness.delayed,
    };
  }

  async analyze(symbolRaw: string, tf: MarketTimeframe): Promise<MarketAnalysisResultDto> {
    const inst = await this.resolveInstrument(symbolRaw);
    if (!inst) {
      return {
        ok: false,
        status: 'PROVIDER_ERROR',
        symbol: symbolRaw.trim().toUpperCase(),
        displayName: symbolRaw.trim().toUpperCase(),
        category: 'OTHER',
        provider: 'binance',
        timeframe: tf,
        decimals: 2,
        currentPrice: null,
        changePercent: null,
        stance: 'NEUTRAL',
        trendLabel: 'NEUTRE (Indisponible)',
        volatilityLevel: 'UNKNOWN',
        volatilityLabel: 'Indéterminée',
        confidenceScore: 0,
        confidenceReason: 'Instrument indisponible ou fournisseur hors ligne.',
        candleCount: 0,
        lastCandleUtc: null,
        analyzedAtUtc: new Date().toISOString(),
        stale: true,
        delayed: true,
        bullishFactors: 0,
        bearishFactors: 0,
        indicators: {
          ema20: null, ema50: null, ema200: null, sma20: null, sma50: null,
          rsi14: null, macdLine: null, macdSignal: null, macdHistogram: null,
          stochK: null, stochD: null, bollingerUpper: null, bollingerMiddle: null,
          bollingerLower: null, atr14: null, atrPercent: null,
        },
        zones: [],
        observations: [
          'Impossible de récupérer des données vérifiées pour cet instrument.',
          'Aucun résultat fictif n’a été généré. Vérifiez la connexion ou cliquez sur Réessayer.',
        ],
        recentCandles: [],
        disclaimer:
          'Analyse purement informative et pédagogique basée sur les données de marché disponibles. Aucune garantie de performance ni conseil financier.',
        error: `Instrument ${symbolRaw} indisponible.`,
      };
    }

    try {
      const candlePayload = await this.getCandles(inst.symbol, tf);
      return analyzeMarketCandles({
        instrument: inst,
        timeframe: tf,
        candles: candlePayload.candles,
        changePercent24h: tf === 'D1' ? inst.changePercent24h : null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erreur fournisseur.';
      return {
        ok: false,
        status: 'PROVIDER_ERROR',
        symbol: inst.symbol,
        displayName: inst.displayName,
        category: inst.category,
        provider: inst.provider,
        timeframe: tf,
        decimals: inst.decimals,
        currentPrice: inst.price,
        changePercent: inst.changePercent24h,
        stance: 'NEUTRAL',
        trendLabel: 'NEUTRE (Erreur flux)',
        volatilityLevel: 'UNKNOWN',
        volatilityLabel: 'Indéterminée',
        confidenceScore: 0,
        confidenceReason: message,
        candleCount: 0,
        lastCandleUtc: null,
        analyzedAtUtc: new Date().toISOString(),
        stale: true,
        delayed: true,
        bullishFactors: 0,
        bearishFactors: 0,
        indicators: {
          ema20: null, ema50: null, ema200: null, sma20: null, sma50: null,
          rsi14: null, macdLine: null, macdSignal: null, macdHistogram: null,
          stochK: null, stochD: null, bollingerUpper: null, bollingerMiddle: null,
          bollingerLower: null, atr14: null, atrPercent: null,
        },
        zones: [],
        observations: [
          `Erreur lors de la récupération des bougies (${inst.provider}) : ${message}`,
          'Aucun chiffre fictif n’est affiché. Réessayez dans quelques instants.',
        ],
        recentCandles: [],
        disclaimer:
          'Analyse purement informative et pédagogique basée sur les données de marché disponibles. Aucune garantie de performance ni conseil financier.',
        error: message,
      };
    }
  }
}
