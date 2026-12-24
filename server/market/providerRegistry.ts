import { EventEmitter } from 'node:events';
import type { ServerConfig } from '../config.ts';
import { logger } from '../logger.ts';
import {
  type ApiCandlesResponse,
  type ApiPriceResponse,
  type DataProvenance,
  type FeedStatus,
  type ProviderDescriptor,
  type ProviderId,
  type Timeframe,
  type XauusdQuote,
} from '../../src/xauusd/types.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';
import {
  DEFAULT_INSTRUMENT_SYMBOL,
  SUPPORTED_INSTRUMENTS,
  getInstrumentSpec,
  mapFeedStatusToDisplayState,
  type InstrumentCategory,
  type InstrumentDisplayState,
  type SupportedSymbol,
} from '../../src/xauusd/instruments.ts';
import { applyLiveTickToCandles } from '../../src/xauusd/liveSync.ts';
import { AlphaVantageProvider } from './providers/alphavantage.ts';
import type { MarketDataProvider } from './providers/base.ts';
import { GoldApiProvider } from './providers/goldapi.ts';
import { TwelveDataProvider, type TwelveDataApiUsage } from './providers/twelvedata.ts';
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

interface SymbolAvailabilityState {
  available: boolean;
  price: number | null;
  checkedAtUtc: string | null;
  error: string | null;
}

export interface InstrumentStatusSnapshot {
  symbol: SupportedSymbol;
  twelveDataSymbol: string;
  displayName: string;
  shortLabel: string;
  category: InstrumentCategory;
  decimals: number;
  pricePrefix: string;
  provider: 'twelvedata';
  available: boolean | null; // null = not yet probed live on Twelve Data
  status: FeedStatus;
  displayState: InstrumentDisplayState;
  wsSubscribed: boolean;
  price: number | null;
  changePercent: number | null;
  lastQuoteUtc: string | null;
  lastQuoteAlgiers: string | null;
  lastReceivedUtc: string | null;
  ageSeconds: number | null;
  source: 'websocket' | 'rest' | 'cache' | 'none';
  error: string | null;
}

export class MarketDataRegistry extends EventEmitter {
  private readonly twelveData: TwelveDataProvider;
  private readonly providers: Record<Exclude<ProviderId, 'none'>, MarketDataProvider>;
  private readonly wsManager: MarketWebSocketManager;
  private quoteCacheBySymbol = new Map<SupportedSymbol, CachedQuote>();
  private candlesCache = new Map<string, CachedCandles>();
  private quoteInFlightBySymbol = new Map<SupportedSymbol, Promise<ApiPriceResponse>>();
  private candlesInFlight = new Map<string, Promise<ApiCandlesResponse>>();
  private lastWsQuoteBySymbol = new Map<SupportedSymbol, XauusdQuote>();
  private lastWsReceivedAtBySymbol = new Map<SupportedSymbol, number>();
  private availabilityBySymbol = new Map<SupportedSymbol, SymbolAvailabilityState>();
  private readonly config: ServerConfig;

  constructor(config: ServerConfig) {
    super();
    this.config = config;
    this.twelveData = new TwelveDataProvider(
      config.twelveDataApiKey,
      config.delayedAfterSec,
      config.staleAfterSec,
    );
    this.providers = {
      twelvedata: this.twelveData,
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
      {
        maxSymbols: config.wsMaxSymbols,
        initialSymbols: [DEFAULT_INSTRUMENT_SYMBOL],
        onRecovered: (symbols) => {
          logger.info('ws', `WebSocket recovered for ${symbols.join(', ')} — quote cache marked for fresh sync.`);
          for (const sym of symbols) {
            const cached = this.quoteCacheBySymbol.get(sym);
            if (cached) cached.expiresAt = 0;
          }
        },
      },
    );
    this.wsManager.start();
  }

  dispose(): void {
    this.wsManager.stop();
  }

  getMarketDataMode(): 'twelvedata' | 'legacy' {
    return this.config.marketDataMode;
  }

  requestWsSymbol(symbol: SupportedSymbol): boolean {
    if (!this.config.enableWs || !this.twelveData.isConfigured()) return false;
    return this.wsManager.requestSymbolSubscription(symbol);
  }

  private handleWsTick(tick: LiveTickEvent): void {
    const sym = tick.canonicalSymbol;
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
      this.wsManager.getState() === 'connected' &&
      wsDiag.subscribedSymbols.includes(sym) &&
      sourceAgeSec <= 120
        ? 'LIVE'
        : sourceAgeSec <= Math.max(this.config.staleAfterSec, 180)
          ? 'DATA DELAYED'
          : 'STALE';
    const quote: XauusdQuote = {
      symbol: sym,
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
        canonicalSymbol: sym,
        fetchedAtUtc: fetchedDual.utc,
        fetchedAtAlgiers: fetchedDual.algiers,
        sourceTimestampUtc: sourceDual.utc,
        sourceTimestampAlgiers: sourceDual.algiers,
        cacheHit: false,
        rateLimitNote: 'Upstream Twelve Data WebSocket stream.',
      },
      receivedAtUtc: fetchedDual.utc,
      receivedAtAlgiers: fetchedDual.algiers,
    };

    this.lastWsQuoteBySymbol.set(sym, quote);
    this.lastWsReceivedAtBySymbol.set(sym, nowMs);
    this.availabilityBySymbol.set(sym, {
      available: true,
      price: tick.price,
      checkedAtUtc: fetchedDual.utc,
      error: null,
    });

    // Update any cached OHLC forming candle in-place from genuine incoming tick
    for (const [key, entry] of this.candlesCache.entries()) {
      if (!key.startsWith(`${sym}:`) || entry.response.candles.length === 0) continue;
      const updated = applyLiveTickToCandles(
        entry.response.candles,
        tick.price,
        tick.timestampMs,
        entry.response.timeframe,
      );
      if (updated) {
        entry.response = {
          ...entry.response,
          candles: updated.candles,
          status: wsStatus,
          displayState: mapFeedStatusToDisplayState(wsStatus),
        };
      }
    }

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

  async getApiUsage(): Promise<TwelveDataApiUsage> {
    return this.twelveData.fetchApiUsage();
  }

  async probeInstruments(
    symbols: SupportedSymbol[],
  ): Promise<Array<{ symbol: SupportedSymbol; available: boolean; price: number | null; error: string | null }>> {
    const items = await this.twelveData.probeBatchPrices(symbols);
    for (const item of items) {
      this.availabilityBySymbol.set(item.symbol, {
        available: item.available,
        price: item.price,
        checkedAtUtc: item.timestampUtc,
        error: item.error,
      });
      if (item.available && item.price !== null) {
        const nowMs = Date.now();
        const dual = formatDualTimestamp(nowMs);
        const existing = this.quoteCacheBySymbol.get(item.symbol);
        if (!existing || existing.expiresAt <= nowMs) {
          this.quoteCacheBySymbol.set(item.symbol, {
            expiresAt: nowMs + getQuoteCacheTtlMs(this.config.cacheTtlMs),
            receivedSymbol: item.twelveDataSymbol,
            quote: {
              symbol: item.symbol,
              price: item.price,
              bid: null,
              ask: null,
              spread: null,
              volume: null,
              change: null,
              changePercent: null,
              timestampMs: nowMs,
              timestampUtc: dual.utc,
              timestampAlgiers: dual.algiers,
              ageSeconds: 0,
              status: 'DATA DELAYED',
              provenance: {
                provider: 'twelvedata',
                providerName: 'Twelve Data',
                endpointType: 'rest',
                receivedSymbol: item.twelveDataSymbol,
                canonicalSymbol: item.symbol,
                fetchedAtUtc: dual.utc,
                fetchedAtAlgiers: dual.algiers,
                sourceTimestampUtc: dual.utc,
                sourceTimestampAlgiers: dual.algiers,
                cacheHit: false,
                rateLimitNote: 'Sonde groupée Twelve Data /price (statut DELAYED jusqu’à réception quote/WS complet).',
              },
            },
          });
        }
      }
    }
    return items.map((i) => ({
      symbol: i.symbol,
      available: i.available,
      price: i.price,
      error: i.error,
    }));
  }

  getLiveTelemetry(symbol: SupportedSymbol = DEFAULT_INSTRUMENT_SYMBOL): {
    symbol: SupportedSymbol;
    status: FeedStatus;
    displayState: InstrumentDisplayState;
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
        symbol,
        status: 'DATA FEED NOT CONFIGURED',
        displayState: 'OFFLINE',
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
    const lastWsQuote = this.lastWsQuoteBySymbol.get(symbol);
    const lastWsReceivedAtMs = this.lastWsReceivedAtBySymbol.get(symbol);
    if (lastWsQuote && lastWsReceivedAtMs !== undefined) {
      const receivedAgeSec = Math.max(0, Math.round((nowMs - lastWsReceivedAtMs) / 1000));
      const sourceAgeSec = Math.max(0, Math.round((nowMs - lastWsQuote.timestampMs) / 1000));
      const wsDiag = this.wsManager.getDiagnostics(nowMs);
      const wsActive =
        this.wsManager.getState() === 'connected' &&
        wsDiag.subscribedSymbols.includes(symbol) &&
        (wsDiag.ticksBySymbol[symbol] ?? 0) > 0;
      const status: FeedStatus =
        wsActive && receivedAgeSec <= 45 && sourceAgeSec <= 120
          ? 'LIVE'
          : receivedAgeSec <= 120 && sourceAgeSec <= Math.max(this.config.staleAfterSec, 180)
            ? 'DATA DELAYED'
            : 'STALE';
      return {
        symbol,
        status,
        displayState: mapFeedStatusToDisplayState(status),
        connectionState:
          status === 'LIVE' ? 'connected' : status === 'DATA DELAYED' ? 'delayed' : 'disconnected',
        lastTickPrice: lastWsQuote.price,
        lastTickSourceUtc: lastWsQuote.timestampUtc,
        lastTickSourceAlgiers: lastWsQuote.timestampAlgiers,
        lastTickReceivedUtc: lastWsQuote.receivedAtUtc ?? null,
        lastTickReceivedAlgiers: lastWsQuote.receivedAtAlgiers ?? null,
        lastTickAgeSec: sourceAgeSec,
        lastTickEndpoint: 'websocket',
      };
    }

    const cached = this.quoteCacheBySymbol.get(symbol);
    if (cached) {
      const q = cached.quote;
      const freshness = evaluateFreshness(
        q.timestampMs,
        nowMs,
        this.config.delayedAfterSec,
        this.config.staleAfterSec,
      );
      return {
        symbol,
        status: freshness.status,
        displayState: mapFeedStatusToDisplayState(freshness.status),
        connectionState:
          freshness.status === 'LIVE'
            ? 'connected'
            : freshness.status === 'DATA DELAYED'
              ? 'delayed'
              : 'disconnected',
        lastTickPrice: q.price,
        lastTickSourceUtc: q.timestampUtc,
        lastTickSourceAlgiers: q.timestampAlgiers,
        lastTickReceivedUtc: q.provenance.fetchedAtUtc,
        lastTickReceivedAlgiers: q.provenance.fetchedAtAlgiers,
        lastTickAgeSec: freshness.ageSeconds,
        lastTickEndpoint: q.provenance.cacheHit ? 'cache' : 'rest',
      };
    }

    return {
      symbol,
      status: 'DATA DELAYED',
      displayState: 'OFFLINE',
      connectionState: 'disconnected',
      lastTickPrice: null,
      lastTickSourceUtc: null,
      lastTickSourceAlgiers: null,
      lastTickReceivedUtc: null,
      lastTickReceivedAlgiers: null,
      lastTickAgeSec: null,
      lastTickEndpoint: 'none',
    };
  }

  getInstrumentSnapshots(): InstrumentStatusSnapshot[] {
    const wsDiag = this.wsManager.getDiagnostics();
    return SUPPORTED_INSTRUMENTS.map((spec) => {
      const tel = this.getLiveTelemetry(spec.symbol);
      const cached = this.quoteCacheBySymbol.get(spec.symbol);
      const avail = this.availabilityBySymbol.get(spec.symbol);
      const hasRealData = tel.lastTickPrice !== null;
      return {
        symbol: spec.symbol,
        twelveDataSymbol: spec.twelveDataSymbol,
        displayName: spec.displayName,
        shortLabel: spec.shortLabel,
        category: spec.category,
        decimals: spec.decimals,
        pricePrefix: spec.pricePrefix,
        provider: 'twelvedata',
        available: avail ? avail.available : hasRealData ? true : null,
        status: hasRealData ? tel.status : this.twelveData.isConfigured() ? 'DATA DELAYED' : 'DATA FEED NOT CONFIGURED',
        displayState: hasRealData ? tel.displayState : 'OFFLINE',
        wsSubscribed: wsDiag.subscribedSymbols.includes(spec.symbol),
        price: tel.lastTickPrice,
        changePercent: cached?.quote.changePercent ?? null,
        lastQuoteUtc: tel.lastTickSourceUtc,
        lastQuoteAlgiers: tel.lastTickSourceAlgiers,
        lastReceivedUtc: tel.lastTickReceivedUtc,
        ageSeconds: tel.lastTickAgeSec,
        source: tel.lastTickEndpoint,
        error: avail?.error ?? null,
      };
    });
  }

  describeAll(): ProviderDescriptor[] {
    const td = this.providers.twelvedata.describe();
    if (this.twelveData.isConfigured()) {
      const tel = this.getLiveTelemetry(DEFAULT_INSTRUMENT_SYMBOL);
      if (tel.lastTickEndpoint === 'websocket' && (tel.status === 'LIVE' || tel.status === 'DATA DELAYED' || tel.status === 'STALE')) {
        td.status = tel.status;
        td.lastCheckedUtc = tel.lastTickReceivedUtc ?? td.lastCheckedUtc;
      }
      if (this.wsManager.getState() === 'error') {
        td.lastError = this.wsManager.getDiagnostics().lastError ?? td.lastError;
      }
    }
    if (this.config.marketDataMode === 'twelvedata') {
      return [td];
    }
    return [
      td,
      this.providers.goldapi.describe(),
      this.providers.alphavantage.describe(),
    ];
  }

  selectActiveQuoteProvider(): MarketDataProvider | null {
    if (this.config.marketDataMode === 'twelvedata') {
      return this.twelveData.isConfigured() ? this.twelveData : null;
    }
    if (this.config.preferredProvider !== 'auto') {
      const explicit = this.providers[this.config.preferredProvider];
      return explicit.isConfigured() ? explicit : null;
    }
    const order: Array<Exclude<ProviderId, 'none'>> = ['twelvedata', 'goldapi', 'alphavantage'];
    for (const id of order) {
      if (this.providers[id].isConfigured()) return this.providers[id];
    }
    return null;
  }

  selectActiveCandleProvider(): MarketDataProvider | null {
    if (this.config.marketDataMode === 'twelvedata') {
      return this.twelveData.isConfigured() ? this.twelveData : null;
    }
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

  async getPrice(
    forceRefresh = false,
    symbol: SupportedSymbol = DEFAULT_INSTRUMENT_SYMBOL,
  ): Promise<ApiPriceResponse> {
    const spec = getInstrumentSpec(symbol);
    const nowMs = Date.now();

    const lastWsQuote = this.lastWsQuoteBySymbol.get(spec.symbol);
    const lastWsReceivedAtMs = this.lastWsReceivedAtBySymbol.get(spec.symbol);
    if (!forceRefresh && lastWsQuote && lastWsReceivedAtMs !== undefined) {
      const receivedAgeSec = Math.max(0, Math.round((nowMs - lastWsReceivedAtMs) / 1000));
      const sourceAgeSec = Math.max(0, Math.round((nowMs - lastWsQuote.timestampMs) / 1000));
      const wsActive =
        this.wsManager.getState() === 'connected' && this.wsManager.isSymbolSubscribed(spec.symbol);
      if (wsActive && receivedAgeSec <= 45 && sourceAgeSec <= 120) {
        const quote: XauusdQuote = { ...lastWsQuote, ageSeconds: sourceAgeSec, status: 'LIVE' };
        const validation = validateMarketData({
          timeframe: null,
          quote,
          candles: [],
          providerConfigured: true,
          receivedSymbol: quote.provenance.receivedSymbol,
          expectedSymbol: spec.symbol,
          nowMs,
          delayedAfterSec: Math.max(this.config.delayedAfterSec, 120),
          staleAfterSec: Math.max(this.config.staleAfterSec, 180),
        });
        return {
          instrument: spec.symbol,
          status: 'LIVE',
          displayState: 'LIVE',
          message: `Cotation temps réel ${spec.twelveDataSymbol} reçue via WebSocket Twelve Data.`,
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
        expectedSymbol: spec.symbol,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });
      return {
        instrument: spec.symbol,
        status: 'DATA FEED NOT CONFIGURED',
        displayState: 'OFFLINE',
        message:
          'DATA FEED NOT CONFIGURED — TWELVEDATA_API_KEY absente côté serveur.',
        quote: null,
        validation,
      };
    }

    const cachedEntry = this.quoteCacheBySymbol.get(spec.symbol);
    if (!forceRefresh && cachedEntry && cachedEntry.expiresAt > nowMs) {
      const cached = cachedEntry.quote;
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
        receivedSymbol: cachedEntry.receivedSymbol,
        expectedSymbol: spec.symbol,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });
      return {
        instrument: spec.symbol,
        status: validation.status,
        displayState: mapFeedStatusToDisplayState(validation.status),
        message: `Cotation en cache servie depuis ${quote.provenance.providerName}.`,
        quote,
        validation,
      };
    }

    const existingInFlight = this.quoteInFlightBySymbol.get(spec.symbol);
    if (!forceRefresh && existingInFlight) {
      return existingInFlight;
    }

    const fetchPromise = this.fetchAndCacheQuote(activeProvider, spec.symbol, nowMs).finally(() => {
      if (this.quoteInFlightBySymbol.get(spec.symbol) === fetchPromise) {
        this.quoteInFlightBySymbol.delete(spec.symbol);
      }
    });
    if (!forceRefresh) this.quoteInFlightBySymbol.set(spec.symbol, fetchPromise);
    return fetchPromise;
  }

  private async fetchAndCacheQuote(
    activeProvider: MarketDataProvider,
    symbol: SupportedSymbol,
    nowMs: number,
  ): Promise<ApiPriceResponse> {
    const spec = getInstrumentSpec(symbol);
    try {
      const result =
        activeProvider instanceof TwelveDataProvider
          ? await activeProvider.fetchQuote(symbol)
          : await activeProvider.fetchQuote();

      this.quoteCacheBySymbol.set(symbol, {
        expiresAt: nowMs + getQuoteCacheTtlMs(this.config.cacheTtlMs),
        quote: result.quote,
        receivedSymbol: result.receivedSymbol,
      });
      this.availabilityBySymbol.set(symbol, {
        available: true,
        price: result.quote.price,
        checkedAtUtc: result.quote.provenance.fetchedAtUtc,
        error: null,
      });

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
        expectedSymbol: symbol,
        nowMs,
        delayedAfterSec: quoteDelayedSec,
        staleAfterSec: quoteStaleSec,
      });

      logger.info(
        'market',
        `Fetched ${symbol} quote ${result.quote.price} from ${result.quote.provenance.providerName} (${validation.status}).`,
      );
      analysisJournal.record({
        timeframe: null,
        eventType: 'PRICE_FETCH',
        status: validation.status,
        provider: result.quote.provenance.providerName,
        publishAllowed: validation.status === 'LIVE' || validation.status === 'DATA DELAYED',
        summary: `Spot ${symbol} quote verified from ${result.quote.provenance.providerName}.`,
        details: `Price: ${result.quote.price.toFixed(spec.decimals)} | Status: ${validation.status}`,
      });

      return {
        instrument: symbol,
        status: validation.status,
        displayState: mapFeedStatusToDisplayState(validation.status),
        message:
          validation.status === 'DATA DELAYED'
            ? `DATA DELAYED — Cotation ${spec.twelveDataSymbol} hors fenêtre temps réel.`
            : `Cotation ${spec.twelveDataSymbol} en direct (${result.quote.provenance.providerName}).`,
        quote: result.quote,
        validation,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown provider error.';
      const desc = activeProvider.describe();
      logger.error('market', `${desc.name} ${symbol} quote failure: ${msg}`);
      this.availabilityBySymbol.set(symbol, {
        available: this.quoteCacheBySymbol.has(symbol) ? true : false,
        price: this.quoteCacheBySymbol.get(symbol)?.quote.price ?? null,
        checkedAtUtc: formatDualTimestamp(nowMs).utc,
        error: msg,
      });
      analysisJournal.record({
        timeframe: null,
        eventType: 'PROVIDER_ERROR',
        status: 'ERROR',
        provider: desc.name,
        publishAllowed: false,
        summary: `Failed to retrieve ${symbol} quote from ${desc.name}.`,
        details: msg,
      });

      const lastWsQuote = this.lastWsQuoteBySymbol.get(symbol);
      const lastWsReceivedAtMs = this.lastWsReceivedAtBySymbol.get(symbol);
      const cached = this.quoteCacheBySymbol.get(symbol);
      const recentFallback =
        lastWsQuote && lastWsReceivedAtMs !== undefined && nowMs - lastWsReceivedAtMs <= 5 * 60_000
          ? lastWsQuote
          : cached && nowMs - cached.quote.timestampMs <= 5 * 60_000
            ? cached.quote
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
          expectedSymbol: symbol,
          nowMs,
          delayedAfterSec: Math.max(this.config.delayedAfterSec, 180),
          staleAfterSec: Math.max(this.config.staleAfterSec, 300),
        });
        return {
          instrument: symbol,
          status: fallbackStatus,
          displayState: mapFeedStatusToDisplayState(fallbackStatus),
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
        expectedSymbol: symbol,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });

      return {
        instrument: symbol,
        status: 'ERROR',
        displayState: 'OFFLINE',
        message: `Erreur fournisseur (${desc.name} / ${spec.twelveDataSymbol}): ${msg}`,
        quote: null,
        validation,
      };
    }
  }

  async getCandles(
    timeframe: Timeframe,
    limit = 120,
    forceRefresh = false,
    symbol: SupportedSymbol = DEFAULT_INSTRUMENT_SYMBOL,
  ): Promise<ApiCandlesResponse> {
    const spec = getInstrumentSpec(symbol);
    const nowMs = Date.now();
    const dual = formatDualTimestamp(nowMs);
    const cacheKey = `${spec.symbol}:${timeframe}:${limit}`;
    const activeProvider = this.selectActiveCandleProvider();

    if (!activeProvider) {
      const emptyProvenance: DataProvenance = {
        provider: 'none',
        providerName: 'Unconfigured',
        endpointType: 'none',
        receivedSymbol: null,
        canonicalSymbol: spec.symbol,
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
        expectedSymbol: spec.symbol,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });
      return {
        instrument: spec.symbol,
        timeframe,
        status: 'DATA FEED NOT CONFIGURED',
        displayState: 'OFFLINE',
        message: 'DATA FEED NOT CONFIGURED — TWELVEDATA_API_KEY absente côté serveur.',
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
      for (const [key, entry] of this.candlesCache.entries()) {
        if (
          entry.expiresAt > nowMs &&
          key.startsWith(`${spec.symbol}:${timeframe}:`) &&
          entry.response.candles.length >= limit
        ) {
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
    const fetchPromise = this.fetchAndCacheCandles(
      activeProvider,
      desc,
      spec.symbol,
      timeframe,
      limit,
      cacheKey,
      nowMs,
      dual,
    ).finally(() => {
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
    symbol: SupportedSymbol,
    timeframe: Timeframe,
    limit: number,
    cacheKey: string,
    nowMs: number,
    dual: { utc: string; algiers: string },
  ): Promise<ApiCandlesResponse> {
    const spec = getInstrumentSpec(symbol);
    try {
      const result =
        activeProvider instanceof TwelveDataProvider
          ? await activeProvider.fetchCandles(timeframe, limit, symbol)
          : await activeProvider.fetchCandles(timeframe, limit);
      const latestCandle = result.candles[result.candles.length - 1];
      const provenance: DataProvenance = {
        provider: desc.id,
        providerName: desc.name,
        endpointType: 'rest',
        receivedSymbol: result.receivedSymbol,
        canonicalSymbol: symbol,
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
        expectedSymbol: symbol,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });

      const response: ApiCandlesResponse = {
        instrument: symbol,
        timeframe,
        status: validation.status,
        displayState: mapFeedStatusToDisplayState(validation.status),
        message:
          validation.status === 'DATA DELAYED'
            ? `DATA DELAYED — ${result.candles.length} bougies ${symbol} ${timeframe} validées (${desc.name}).`
            : `${result.candles.length} bougies ${symbol} ${timeframe} validées (${desc.name}).`,
        candles: result.candles,
        validation,
        provenance,
      };

      const tfTtlMs = getCandleCacheTtlMs(timeframe, this.config.cacheTtlMs);
      this.candlesCache.set(cacheKey, {
        expiresAt: nowMs + tfTtlMs,
        response,
      });
      this.availabilityBySymbol.set(symbol, {
        available: result.candles.length > 0,
        price: latestCandle?.close ?? this.availabilityBySymbol.get(symbol)?.price ?? null,
        checkedAtUtc: dual.utc,
        error: null,
      });

      logger.info(
        'candles',
        `Loaded ${result.candles.length} ${symbol} ${timeframe} candles from ${desc.name} (publishAllowed=${validation.isValidForAnalysis}).`,
      );
      analysisJournal.record({
        timeframe,
        eventType: 'CANDLE_VALIDATION',
        status: validation.status,
        provider: desc.name,
        publishAllowed: validation.isValidForAnalysis,
        summary: `Validated ${result.candles.length} ${symbol} ${timeframe} candles.`,
        details:
          validation.blockingReasons.length > 0
            ? validation.blockingReasons.join(' | ')
            : 'All mandatory validation checks passed.',
      });

      return response;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown candle fetch error.';
      logger.error('candles', `${desc.name} ${symbol} ${timeframe} failure: ${msg}`);
      analysisJournal.record({
        timeframe,
        eventType: 'PROVIDER_ERROR',
        status: 'ERROR',
        provider: desc.name,
        publishAllowed: false,
        summary: `Failed to retrieve ${symbol} ${timeframe} OHLC series from ${desc.name}.`,
        details: msg,
      });

      let fallbackEntry = this.candlesCache.get(cacheKey);
      if (!fallbackEntry || fallbackEntry.response.candles.length === 0) {
        for (const [key, entry] of this.candlesCache.entries()) {
          if (key.startsWith(`${symbol}:${timeframe}:`) && entry.response.candles.length > 0) {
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
          displayState: 'DELAYED',
          message: `Cache réel conservé (${slicedCandles.length} bougies ${symbol} ${timeframe}) — ${msg}`,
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
        expectedSymbol: symbol,
        nowMs,
        delayedAfterSec: this.config.delayedAfterSec,
        staleAfterSec: this.config.staleAfterSec,
      });

      return {
        instrument: symbol,
        timeframe,
        status: 'ERROR',
        displayState: 'OFFLINE',
        message: `Erreur fournisseur (${desc.name} / ${spec.twelveDataSymbol}): ${msg}`,
        candles: [],
        validation,
        provenance: {
          provider: desc.id,
          providerName: desc.name,
          endpointType: 'rest',
          receivedSymbol: null,
          canonicalSymbol: symbol,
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
