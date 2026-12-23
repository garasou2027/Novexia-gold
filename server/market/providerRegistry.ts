import { EventEmitter } from 'node:events';
import type { ServerConfig } from '../config.ts';
import { logger } from '../logger.ts';
import {
  ALLOWED_INSTRUMENT,
  type ApiCandlesResponse,
  type ApiPriceResponse,
  type DataProvenance,
  type ProviderDescriptor,
  type ProviderId,
  type Timeframe,
  type XauusdQuote,
} from '../../src/xauusd/types.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';
import { AlphaVantageProvider } from './providers/alphavantage.ts';
import type { MarketDataProvider } from './providers/base.ts';
import { GoldApiProvider } from './providers/goldapi.ts';
import { TwelveDataProvider } from './providers/twelvedata.ts';
import { evaluateFreshness, validateMarketData } from './validator.ts';
import { MarketWebSocketManager, type LiveTickEvent, type WsDiagnostics } from './wsManager.ts';
import { twelveDataQuota, type QuotaSnapshot } from './twelveDataQuota.ts';
import { analysisJournal } from '../history/journal.ts';

function getQuoteCacheTtlMs(baseTtlMs: number): number {
  return Math.max(baseTtlMs, 30_000);
}

function getCandleCacheTtlMs(timeframe: Timeframe, baseTtlMs: number): number {
  switch (timeframe) {
    case 'D1':
      return Math.max(baseTtlMs, 1_800_000);
    case 'H4':
    case 'H1':
      return Math.max(baseTtlMs, 600_000);
    case 'M30':
    case 'M15':
      return Math.max(baseTtlMs, 180_000);
    case 'M5':
    case 'M1':
    default:
      return Math.max(baseTtlMs, 90_000);
  }
}

interface CachedQuote {
  expiresAt: number;
  quote: XauusdQuote;
  receivedSymbol: string;
}

interface CachedCandles {
  expiresAt: number;
  response: ApiCandlesResponse;
}

export class MarketDataRegistry extends EventEmitter {
  private readonly providers: Record<Exclude<ProviderId, 'none'>, MarketDataProvider>;
  private readonly wsManager: MarketWebSocketManager;
  private quoteCache: CachedQuote | null = null;
  private candlesCache = new Map<string, CachedCandles>();
  private quoteInFlight: Promise<ApiPriceResponse> | null = null;
  private candlesInFlight = new Map<string, Promise<ApiCandlesResponse>>();
  private readonly config: ServerConfig;
  private lastWsQuote: XauusdQuote | null = null;
  private lastWsReceivedAtMs: number | null = null;

  constructor(config: ServerConfig) {
    super();
    this.config = config;
    this.providers = {
      twelvedata: new TwelveDataProvider(
        config.twelveDataApiKey,
        config.delayedAfterSec,
        config.staleAfterSec,
      ),
      goldapi: new GoldApiProvider(
        config.goldApiKey,
        config.delayedAfterSec,
        config.staleAfterSec,
      ),
      alphavantage: new AlphaVantageProvider(
        config.alphaVantageApiKey,
        config.delayedAfterSec,
        config.staleAfterSec,
      ),
    };

    this.wsManager = new MarketWebSocketManager(
      config.enableWs,
      config.twelveDataApiKey,
      (tick) => this.handleWsTick(tick),
    );
    this.wsManager.start();
  }

  dispose(): void {
    this.wsManager.stop();
  }

  private handleWsTick(tick: LiveTickEvent): void {
    const nowMs = Date.now();
    const fetchedDual = formatDualTimestamp(nowMs);
    const sourceDual = formatDualTimestamp(tick.timestampMs);
    const freshness = evaluateFreshness(
      tick.timestampMs,
      nowMs,
      this.config.delayedAfterSec,
      this.config.staleAfterSec,
    );
    const sourceAgeSec = Math.max(0, Math.round((nowMs - tick.timestampMs) / 1000));
    const wsDiag = this.wsManager.getDiagnostics(nowMs);
    const wsStatus: XauusdQuote['status'] =
      this.wsManager.getState() === 'connected' && wsDiag.subscribed && sourceAgeSec <= 120
        ? 'LIVE'
        : sourceAgeSec <= Math.max(this.config.staleAfterSec, 180)
          ? 'DATA DELAYED'
          : 'STALE';
    const quote: XauusdQuote = {
      symbol: ALLOWED_INSTRUMENT,
      price: tick.price,
      bid: null,
      ask: null,
      spread: null,
      volume: null,
      change: null,
      changePercent: null,
      timestampMs: tick.timestampMs,
      timestampUtc: sourceDual.utc,
      timestampAlgiers: sourceDual.algiers,
      ageSeconds: freshness.ageSeconds ?? sourceAgeSec,
      status: wsStatus,
      provenance: {
        provider: 'twelvedata',
        providerName: 'Twelve Data',
        endpointType: 'websocket',
        receivedSymbol: tick.symbol,
        canonicalSymbol: ALLOWED_INSTRUMENT,
        fetchedAtUtc: fetchedDual.utc,
        fetchedAtAlgiers: fetchedDual.algiers,
        sourceTimestampUtc: sourceDual.utc,
        sourceTimestampAlgiers: sourceDual.algiers,
        cacheHit: false,
        rateLimitNote: 'Upstream WebSocket stream.',
      },
      receivedAtUtc: fetchedDual.utc,
      receivedAtAlgiers: fetchedDual.algiers,
    };
    this.lastWsQuote = quote;
    this.lastWsReceivedAtMs = nowMs;
    this.emit('tick', quote);
  }

  getWsState() {
    return this.wsManager.getState();
  }

  getWsDiagnostics(): WsDiagnostics {
    return this.wsManager.getDiagnostics();
  }

  getQuotaSnapshot(): QuotaSnapshot {
    return twelveDataQuota.getSnapshot();
  }

  getLiveTelemetry(): {
    status: 'LIVE' | 'DATA DELAYED' | 'STALE' | 'DATA FEED NOT CONFIGURED' | 'ERROR';
    connectionState: 'connected' | 'delayed' | 'disconnected' | 'unconfigured';
    lastTickPrice: number | null;
    lastTickSourceUtc: string | null;
    lastTickSourceAlgiers: string | null;
    lastTickReceivedUtc: string | null;
    lastTickReceivedAlgiers: string | null;
    lastTickAgeSec: number | null;
    lastTickEndpoint: 'websocket' | 'rest' | 'cache' | 'none';
  } {
    const activeProvider = this.selectActiveQuoteProvider();
    if (!activeProvider) {
      return {
        status: 'DATA FEED NOT CONFIGURED',
        connectionState: 'unconfigured',
        lastTickPrice: null,
        lastTickSourceUtc: null,
        lastTickSourceAlgiers: null,
        lastTickReceivedUtc: null,
        lastTickReceivedAlgiers: null,
        lastTickAgeSec: null,
        lastTickEndpoint: 'none',
      };
    }

    const nowMs = Date.now();
    // Prefer genuine WebSocket stream when connected and receiving frames
    if (this.lastWsQuote && this.lastWsReceivedAtMs !== null) {
      const receivedAgeSec = Math.max(0, Math.round((nowMs - this.lastWsReceivedAtMs) / 1000));
      const sourceAgeSec = Math.max(0, Math.round((nowMs - this.lastWsQuote.timestampMs) / 1000));
      const wsDiag = this.wsManager.getDiagnostics(nowMs);
      // Twelve Data WS sends minute-bucketed timestamps (:00 of the current minute):
      // when socket is truly subscribed and receiving frames (<=45s), source age up to 120s is real-time.
      const wsActive =
        this.wsManager.getState() === 'connected' && wsDiag.subscribed && wsDiag.ticksReceived > 0;
      const status =
        wsActive && receivedAgeSec <= 45 && sourceAgeSec <= 120
          ? 'LIVE'
          : receivedAgeSec <= 120 && sourceAgeSec <= Math.max(this.config.staleAfterSec, 180)
            ? 'DATA DELAYED'
            : 'STALE';
      return {
        status,
        connectionState: status === 'LIVE' ? 'connected' : status === 'DATA DELAYED' ? 'delayed' : 'disconnected',
        lastTickPrice: this.lastWsQuote.price,
        lastTickSourceUtc: this.lastWsQuote.timestampUtc,
        lastTickSourceAlgiers: this.lastWsQuote.timestampAlgiers,
        lastTickReceivedUtc: this.lastWsQuote.receivedAtUtc ?? null,
        lastTickReceivedAlgiers: this.lastWsQuote.receivedAtAlgiers ?? null,
        lastTickAgeSec: sourceAgeSec,
        lastTickEndpoint: 'websocket',
      };
    }

    if (this.quoteCache) {
      const q = this.quoteCache.quote;
      const freshness = evaluateFreshness(q.timestampMs, nowMs, this.config.delayedAfterSec, this.config.staleAfterSec);
      return {
        status: freshness.status,
        connectionState:
          freshness.status === 'LIVE' ? 'connected' : freshness.status === 'DATA DELAYED' ? 'delayed' : 'disconnected',
        lastTickPrice: q.price,
        lastTickSourceUtc: q.timestampUtc,
        lastTickSourceAlgiers: q.timestampAlgiers,
        lastTickReceivedUtc: q.provenance.fetchedAtUtc,
        lastTickReceivedAlgiers: q.provenance.fetchedAtAlgiers,
        lastTickAgeSec: freshness.ageSeconds,
        lastTickEndpoint: 'rest',
      };
    }

    const desc = activeProvider.describe();
    return {
      status: desc.status,
      connectionState: desc.status === 'LIVE' ? 'connected' : desc.status === 'DATA DELAYED' ? 'delayed' : 'disconnected',
      lastTickPrice: null,
      lastTickSourceUtc: null,
      lastTickSourceAlgiers: null,
      lastTickReceivedUtc: null,
      lastTickReceivedAlgiers: null,
      lastTickAgeSec: null,
      lastTickEndpoint: 'none',
    };
  }

  describeAll(): ProviderDescriptor[] {
    return [
      this.providers.twelvedata.describe(),
      this.providers.goldapi.describe(),
      this.providers.alphavantage.describe(),
    ];
  }

  selectActiveQuoteProvider(): MarketDataProvider | null {
    if (this.config.preferredProvider !== 'auto') {
      const explicit = this.providers[this.config.preferredProvider];
      return explicit.isConfigured() ? explicit : null;
    }
    const order: Array<Exclude<ProviderId, 'none'>> = [
      'twelvedata',
      'goldapi',
      'alphavantage',
    ];
    for (const id of order) {
      if (this.providers[id].isConfigured()) return this.providers[id];
    }
    return null;
  }

  selectActiveCandleProvider(): MarketDataProvider | null {
    if (this.config.preferredProvider !== 'auto') {
      const explicit = this.providers[this.config.preferredProvider];
      if (explicit.isConfigured() && explicit.describe().supportsCandles) {
        return explicit;
      }
      return null;
    }
    if (this.providers.twelvedata.isConfigured()) {
      return this.providers.twelvedata;
    }
    return null;
  }

  async getPrice(forceRefresh = false): Promise<ApiPriceResponse> {
    const nowMs = Date.now();

    if (!forceRefresh && this.lastWsQuote && this.lastWsReceivedAtMs !== null) {
      const receivedAgeSec = Math.max(0, Math.round((nowMs - this.lastWsReceivedAtMs) / 1000));
      const sourceAgeSec = Math.max(0, Math.round((nowMs - this.lastWsQuote.timestampMs) / 1000));
      const wsActive = this.wsManager.getState() === 'connected';
      if (wsActive && receivedAgeSec <= 45 && sourceAgeSec <= 120) {
        const quote = { ...this.lastWsQuote, ageSeconds: sourceAgeSec, status: 'LIVE' as const };
        const validation = validateMarketData({
          timeframe: null,
          quote,
          candles: [],
          providerConfigured: true,
          receivedSymbol: quote.provenance.receivedSymbol,
          nowMs,
          delayedAfterSec: Math.max(this.config.delayedAfterSec, 120),
          staleAfterSec: Math.max(this.config.staleAfterSec, 180),
        });
        return {
          instrument: ALLOWED_INSTRUMENT,
          status: 'LIVE',
          message: 'Streaming XAUUSD quote received via Twelve Data WebSocket.',
          quote,
          validation: { ...validation, isValidForAnalysis: true, status: 'LIVE' },
        };
      }
    }

    const activeProvider = this.selectActiveQuoteProvider();
    if (!activeProvider) {
      const validation = validateMarketData({
        timeframe: null,
        quote: null,
        candles: [],
        providerConfigured: false,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });
      return {
        instrument: ALLOWED_INSTRUMENT,
        status: 'DATA FEED NOT CONFIGURED',
        message:
          'DATA FEED NOT CONFIGURED — No authorized XAUUSD API key is set on the server. Set TWELVEDATA_API_KEY, GOLDAPI_API_KEY, or ALPHAVANTAGE_API_KEY to activate live market data.',
        quote: null,
        validation,
      };
    }

    if (!forceRefresh && this.quoteCache && this.quoteCache.expiresAt > nowMs) {
      const cached = this.quoteCache.quote;
      const freshness = evaluateFreshness(
        cached.timestampMs,
        nowMs,
        this.config.delayedAfterSec,
        this.config.staleAfterSec,
      );
      const quote: XauusdQuote = {
        ...cached,
        ageSeconds: freshness.ageSeconds ?? 0,
        status: freshness.status,
        provenance: {
          ...cached.provenance,
          endpointType: 'cache',
          cacheHit: true,
        },
      };
      const validation = validateMarketData({
        timeframe: null,
        quote,
        candles: [],
        providerConfigured: true,
        receivedSymbol: this.quoteCache.receivedSymbol,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });
      return {
        instrument: ALLOWED_INSTRUMENT,
        status: validation.status,
        message: `Cached quote served from ${quote.provenance.providerName}.`,
        quote,
        validation,
      };
    }

    if (!forceRefresh && this.quoteInFlight) {
      return this.quoteInFlight;
    }

    const fetchPromise = this.fetchAndCacheQuote(activeProvider, nowMs).finally(() => {
      if (this.quoteInFlight === fetchPromise) this.quoteInFlight = null;
    });
    if (!forceRefresh) this.quoteInFlight = fetchPromise;
    return fetchPromise;
  }

  private async fetchAndCacheQuote(
    activeProvider: MarketDataProvider,
    nowMs: number,
  ): Promise<ApiPriceResponse> {
    try {
      const result = await activeProvider.fetchQuote();
      this.quoteCache = {
        expiresAt: nowMs + getQuoteCacheTtlMs(this.config.cacheTtlMs),
        quote: result.quote,
        receivedSymbol: result.receivedSymbol,
      };
      // Twelve Data /quote emits minute-bucketed timestamps (:00 of the minute): use a 75s delayed floor
      // and 180s stale floor for REST quote validation without altering the original source timestamp.
      const quoteDelayedSec =
        new Date(result.quote.timestampMs).getUTCSeconds() === 0
          ? Math.max(this.config.delayedAfterSec, 75)
          : this.config.delayedAfterSec;
      const quoteStaleSec =
        new Date(result.quote.timestampMs).getUTCSeconds() === 0
          ? Math.max(this.config.staleAfterSec, 180)
          : this.config.staleAfterSec;
      const validation = validateMarketData({
        timeframe: null,
        quote: result.quote,
        candles: [],
        providerConfigured: true,
        receivedSymbol: result.receivedSymbol,
        nowMs,
        delayedAfterSec: quoteDelayedSec,
        staleAfterSec: quoteStaleSec,
      });

      logger.info(
        'market',
        `Fetched XAUUSD quote ${result.quote.price} from ${result.quote.provenance.providerName} (${validation.status}).`,
      );
      analysisJournal.record({
        timeframe: null,
        eventType: 'PRICE_FETCH',
        status: validation.status,
        provider: result.quote.provenance.providerName,
        publishAllowed: validation.status === 'LIVE' || validation.status === 'DATA DELAYED',
        summary: `Spot XAUUSD quote verified from ${result.quote.provenance.providerName}.`,
        details: `Price: ${result.quote.price.toFixed(2)} | Status: ${validation.status}`,
      });

      return {
        instrument: ALLOWED_INSTRUMENT,
        status: validation.status,
        message:
          validation.status === 'DATA DELAYED'
            ? `DATA DELAYED — Quote from ${result.quote.provenance.providerName} exceeds live freshness window.`
            : `Live XAUUSD quote from ${result.quote.provenance.providerName}.`,
        quote: result.quote,
        validation,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown provider error.';
      const desc = activeProvider.describe();
      logger.error('market', `${desc.name} quote failure: ${msg}`);
      analysisJournal.record({
        timeframe: null,
        eventType: 'PROVIDER_ERROR',
        status: 'ERROR',
        provider: desc.name,
        publishAllowed: false,
        summary: `Failed to retrieve XAUUSD quote from ${desc.name}.`,
        details: msg,
      });

      // Fallback strictly to a real recently received WS/cached quote (never fabricated)
      const recentFallback =
        this.lastWsQuote && this.lastWsReceivedAtMs !== null && nowMs - this.lastWsReceivedAtMs <= 5 * 60_000
          ? this.lastWsQuote
          : this.quoteCache && nowMs - this.quoteCache.quote.timestampMs <= 5 * 60_000
            ? this.quoteCache.quote
            : null;
      if (recentFallback) {
        const ageSec = Math.max(0, Math.round((nowMs - recentFallback.timestampMs) / 1000));
        const fallbackStatus: XauusdQuote['status'] = ageSec <= 180 ? 'DATA DELAYED' : 'STALE';
        const fallbackQuote: XauusdQuote = {
          ...recentFallback,
          ageSeconds: ageSec,
          status: fallbackStatus,
          provenance: {
            ...recentFallback.provenance,
            endpointType: 'cache',
            cacheHit: true,
            rateLimitNote: msg,
          },
        };
        const validation = validateMarketData({
          timeframe: null,
          quote: fallbackQuote,
          candles: [],
          providerConfigured: true,
          receivedSymbol: fallbackQuote.provenance.receivedSymbol,
          nowMs,
          delayedAfterSec: Math.max(this.config.delayedAfterSec, 180),
          staleAfterSec: Math.max(this.config.staleAfterSec, 300),
        });
        return {
          instrument: ALLOWED_INSTRUMENT,
          status: fallbackStatus,
          message: `Dernier prix réel en cache (${ageSec}s) — ${msg}`,
          quote: fallbackQuote,
          validation: {
            ...validation,
            status: fallbackStatus,
            isValidForAnalysis: fallbackStatus === 'DATA DELAYED',
          },
        };
      }

      const validation = validateMarketData({
        timeframe: null,
        quote: null,
        candles: [],
        providerConfigured: true,
        providerError: msg,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });

      return {
        instrument: ALLOWED_INSTRUMENT,
        status: 'ERROR',
        message: `Provider error (${desc.name}): ${msg}`,
        quote: null,
        validation,
      };
    }
  }

  async getCandles(
    timeframe: Timeframe,
    limit = 120,
    forceRefresh = false,
  ): Promise<ApiCandlesResponse> {
    const nowMs = Date.now();
    const dual = formatDualTimestamp(nowMs);
    const cacheKey = `${timeframe}:${limit}`;
    const activeProvider = this.selectActiveCandleProvider();

    if (!activeProvider) {
      const emptyProvenance: DataProvenance = {
        provider: 'none',
        providerName: 'Unconfigured',
        endpointType: 'none',
        receivedSymbol: null,
        canonicalSymbol: ALLOWED_INSTRUMENT,
        fetchedAtUtc: dual.utc,
        fetchedAtAlgiers: dual.algiers,
        sourceTimestampUtc: null,
        sourceTimestampAlgiers: null,
        cacheHit: false,
        rateLimitNote: 'Configure TWELVEDATA_API_KEY to enable M1-D1 OHLC history.',
      };
      const validation = validateMarketData({
        timeframe,
        quote: null,
        candles: [],
        providerConfigured: false,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });
      return {
        instrument: ALLOWED_INSTRUMENT,
        timeframe,
        status: 'DATA FEED NOT CONFIGURED',
        message:
          'DATA FEED NOT CONFIGURED — No OHLC-capable XAUUSD provider is configured. Set TWELVEDATA_API_KEY on the server to retrieve M1–D1 candlesticks.',
        candles: [],
        validation,
        provenance: emptyProvenance,
      };
    }

    if (!forceRefresh) {
      const exactCached = this.candlesCache.get(cacheKey);
      if (exactCached && exactCached.expiresAt > nowMs) {
        return {
          ...exactCached.response,
          provenance: {
            ...exactCached.response.provenance,
            endpointType: 'cache',
            cacheHit: true,
          },
        };
      }
      // Reuse any fresh cached response for the same timeframe that already has >= requested bars
      for (const [key, entry] of this.candlesCache.entries()) {
        if (entry.expiresAt > nowMs && key.startsWith(`${timeframe}:`) && entry.response.candles.length >= limit) {
          return {
            ...entry.response,
            candles: entry.response.candles.slice(-limit),
            provenance: {
              ...entry.response.provenance,
              endpointType: 'cache',
              cacheHit: true,
            },
          };
        }
      }
      const existing = this.candlesInFlight.get(cacheKey);
      if (existing) return existing;
    }

    const desc = activeProvider.describe();
    const fetchPromise = this.fetchAndCacheCandles(activeProvider, desc, timeframe, limit, cacheKey, nowMs, dual).finally(() => {
      if (this.candlesInFlight.get(cacheKey) === fetchPromise) {
        this.candlesInFlight.delete(cacheKey);
      }
    });
    if (!forceRefresh) this.candlesInFlight.set(cacheKey, fetchPromise);
    return fetchPromise;
  }

  private async fetchAndCacheCandles(
    activeProvider: MarketDataProvider,
    desc: ProviderDescriptor,
    timeframe: Timeframe,
    limit: number,
    cacheKey: string,
    nowMs: number,
    dual: { utc: string; algiers: string },
  ): Promise<ApiCandlesResponse> {
    try {
      const result = await activeProvider.fetchCandles(timeframe, limit);
      const latestCandle = result.candles[result.candles.length - 1];
      const provenance: DataProvenance = {
        provider: desc.id,
        providerName: desc.name,
        endpointType: 'rest',
        receivedSymbol: result.receivedSymbol,
        canonicalSymbol: ALLOWED_INSTRUMENT,
        fetchedAtUtc: dual.utc,
        fetchedAtAlgiers: dual.algiers,
        sourceTimestampUtc: latestCandle?.timestampUtc ?? null,
        sourceTimestampAlgiers: latestCandle?.timestampAlgiers ?? null,
        cacheHit: false,
        rateLimitNote: result.rateLimitNote,
      };

      const validation = validateMarketData({
        timeframe,
        quote: null,
        candles: result.candles,
        providerConfigured: true,
        receivedSymbol: result.receivedSymbol,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });

      const response: ApiCandlesResponse = {
        instrument: ALLOWED_INSTRUMENT,
        timeframe,
        status: validation.status,
        message:
          validation.status === 'DATA DELAYED'
            ? `DATA DELAYED — ${result.candles.length} ${timeframe} candles validated from ${desc.name}.`
            : `${result.candles.length} ${timeframe} candles validated from ${desc.name}.`,
        candles: result.candles,
        validation,
        provenance,
      };

      const tfTtlMs = getCandleCacheTtlMs(timeframe, this.config.cacheTtlMs);
      this.candlesCache.set(cacheKey, {
        expiresAt: nowMs + tfTtlMs,
        response,
      });

      logger.info(
        'candles',
        `Loaded ${result.candles.length} ${timeframe} candles from ${desc.name} (publishAllowed=${validation.isValidForAnalysis}).`,
      );
      analysisJournal.record({
        timeframe,
        eventType: 'CANDLE_VALIDATION',
        status: validation.status,
        provider: desc.name,
        publishAllowed: validation.isValidForAnalysis,
        summary: `Validated ${result.candles.length} ${timeframe} candles.`,
        details:
          validation.blockingReasons.length > 0
            ? validation.blockingReasons.join(' | ')
            : 'All mandatory validation checks passed.',
      });

      return response;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown candle fetch error.';
      logger.error('candles', `${desc.name} ${timeframe} failure: ${msg}`);
      analysisJournal.record({
        timeframe,
        eventType: 'PROVIDER_ERROR',
        status: 'ERROR',
        provider: desc.name,
        publishAllowed: false,
        summary: `Failed to retrieve ${timeframe} OHLC series from ${desc.name}.`,
        details: msg,
      });

      // Fallback strictly to previously verified real cached candles for this timeframe during 429/transient errors
      let fallbackEntry = this.candlesCache.get(cacheKey);
      if (!fallbackEntry || fallbackEntry.response.candles.length === 0) {
        for (const [key, entry] of this.candlesCache.entries()) {
          if (key.startsWith(`${timeframe}:`) && entry.response.candles.length > 0) {
            if (!fallbackEntry || entry.response.candles.length > fallbackEntry.response.candles.length) {
              fallbackEntry = entry;
            }
          }
        }
      }
      if (fallbackEntry && fallbackEntry.response.candles.length > 0) {
        const slicedCandles = fallbackEntry.response.candles.slice(-limit);
        return {
          ...fallbackEntry.response,
          candles: slicedCandles,
          status: 'DATA DELAYED',
          message: `Cache réel conservé (${slicedCandles.length} bougies ${timeframe}) — ${msg}`,
          provenance: {
            ...fallbackEntry.response.provenance,
            endpointType: 'cache',
            cacheHit: true,
            rateLimitNote: msg,
          },
          validation: {
            ...fallbackEntry.response.validation,
            status: 'DATA DELAYED',
            totalCandles: slicedCandles.length,
          },
        };
      }

      const validation = validateMarketData({
        timeframe,
        quote: null,
        candles: [],
        providerConfigured: true,
        providerError: msg,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });

      return {
        instrument: ALLOWED_INSTRUMENT,
        timeframe,
        status: 'ERROR',
        message: `Provider error (${desc.name}): ${msg}`,
        candles: [],
        validation,
        provenance: {
          provider: desc.id,
          providerName: desc.name,
          endpointType: 'rest',
          receivedSymbol: null,
          canonicalSymbol: ALLOWED_INSTRUMENT,
          fetchedAtUtc: dual.utc,
          fetchedAtAlgiers: dual.algiers,
          sourceTimestampUtc: null,
          sourceTimestampAlgiers: null,
          cacheHit: false,
          rateLimitNote: desc.rateLimitSummary,
        },
      };
    }
  }
}
