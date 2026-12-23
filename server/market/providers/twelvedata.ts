import {
  ALLOWED_INSTRUMENT,
  TIMEFRAMES,
  type FeedStatus,
  type OhlcCandle,
  type ProviderDescriptor,
  type Timeframe,
} from '../../../src/xauusd/types.ts';
import {
  TWELVEDATA_INTERVAL_MAP,
  formatDualTimestamp,
} from '../../../src/xauusd/timeframes.ts';
import { evaluateFreshness, validateXauusdSymbol } from '../validator.ts';
import { TwelveDataQuotaError, twelveDataQuota } from '../twelveDataQuota.ts';
import type {
  MarketDataProvider,
  ProviderCandlesResult,
  ProviderQuoteResult,
} from './base.ts';

interface TwelveDataQuoteResponse {
  symbol?: string;
  close?: string;
  price?: string;
  change?: string;
  percent_change?: string;
  volume?: string;
  timestamp?: number;
  datetime?: string;
  status?: string;
  message?: string;
  code?: number;
}

interface TwelveDataSeriesResponse {
  meta?: { symbol?: string; interval?: string; currency_base?: string; currency_quote?: string };
  values?: Array<{
    datetime: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume?: string;
  }>;
  status?: string;
  message?: string;
  code?: number;
}

export class TwelveDataProvider implements MarketDataProvider {
  private readonly apiKey: string;
  private readonly delayedAfterSec: number;
  private readonly staleAfterSec: number;
  private lastError: string | null = null;
  private lastCheckedUtc: string | null = null;
  private lastStatus: FeedStatus = 'DATA FEED NOT CONFIGURED';

  constructor(apiKey: string, delayedAfterSec: number, staleAfterSec: number) {
    this.apiKey = apiKey;
    this.delayedAfterSec = delayedAfterSec;
    this.staleAfterSec = staleAfterSec;
    this.lastStatus = this.isConfigured() ? 'DATA DELAYED' : 'DATA FEED NOT CONFIGURED';
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  describe(): ProviderDescriptor {
    return {
      id: 'twelvedata',
      name: 'Twelve Data',
      configured: this.isConfigured(),
      envKey: 'TWELVEDATA_API_KEY',
      docsUrl: 'https://twelvedata.com/docs',
      supportsSpot: true,
      supportsBidAsk: false,
      supportsCandles: true,
      supportedTimeframes: [...TIMEFRAMES],
      supportsWebSocket: true,
      rateLimitSummary: 'Free tier: ~8 credits/min, 800/day. Higher throughput requires paid plan.',
      latencyProfile: 'REST delayed/near-live on free tier; WebSocket streaming on Grow/Pro plans.',
      limitations: 'Bid/Ask spread is not included in standard spot /quote payload; returns indicative mid/close.',
      status: this.isConfigured() ? this.lastStatus : 'DATA FEED NOT CONFIGURED',
      lastError: this.lastError,
      lastCheckedUtc: this.lastCheckedUtc,
    };
  }

  async fetchQuote(): Promise<ProviderQuoteResult> {
    if (!this.isConfigured()) {
      throw new Error('TWELVEDATA_API_KEY is not configured.');
    }
    const permit = twelveDataQuota.acquire(1);
    if (!permit.allowed) {
      this.lastStatus = 'ERROR';
      this.lastError = permit.reason ?? 'Quota Twelve Data atteint.';
      throw new TwelveDataQuotaError(this.lastError, permit.retryAfterSec);
    }

    const url = new URL('https://api.twelvedata.com/quote');
    url.searchParams.set('symbol', 'XAU/USD');
    url.searchParams.set('apikey', this.apiKey);

    const response = await fetch(url.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
    });

    const nowMs = Date.now();
    const fetchedDual = formatDualTimestamp(nowMs);
    this.lastCheckedUtc = fetchedDual.utc;

    if (response.status === 429) {
      const waitSec = twelveDataQuota.recordRateLimit(response.headers.get('retry-after'), nowMs);
      this.lastStatus = 'ERROR';
      this.lastError = `HTTP 429 Twelve Data sur quote — pause de ${waitSec}s pour préserver le quota.`;
      throw new TwelveDataQuotaError(this.lastError, waitSec);
    }

    if (!response.ok) {
      this.lastStatus = 'ERROR';
      this.lastError = `HTTP ${response.status} from Twelve Data quote endpoint.`;
      throw new Error(this.lastError);
    }

    const data = (await response.json()) as TwelveDataQuoteResponse;
    if (data.status === 'error' || data.code) {
      if (twelveDataQuota.isRateLimitPayload(data.message, data.code)) {
        const waitSec = twelveDataQuota.recordRateLimit(null, nowMs);
        this.lastStatus = 'ERROR';
        this.lastError = `Quota Twelve Data épuisé (quote) — pause de ${waitSec}s.`;
        throw new TwelveDataQuotaError(this.lastError, waitSec);
      }
      this.lastStatus = 'ERROR';
      this.lastError = data.message || `Twelve Data error code ${data.code ?? 'unknown'}.`;
      throw new Error(this.lastError);
    }

    const receivedSymbol = data.symbol ?? '';
    const symCheck = validateXauusdSymbol(receivedSymbol);
    if (!symCheck.valid) {
      this.lastStatus = 'ERROR';
      this.lastError = symCheck.reason;
      throw new Error(symCheck.reason);
    }

    const price = Number.parseFloat(data.close ?? data.price ?? '');
    if (!Number.isFinite(price) || price <= 0) {
      this.lastStatus = 'ERROR';
      this.lastError = 'Twelve Data returned an invalid XAUUSD price.';
      throw new Error(this.lastError);
    }

    const timestampMs = data.timestamp
      ? data.timestamp * 1000
      : data.datetime
        ? Date.parse(`${data.datetime.replace(' ', 'T')}Z`)
        : nowMs;
    const sourceDual = formatDualTimestamp(timestampMs);
    const freshness = evaluateFreshness(
      timestampMs,
      nowMs,
      this.delayedAfterSec,
      this.staleAfterSec,
    );

    this.lastStatus = freshness.status;
    this.lastError = null;

    const change = data.change !== undefined ? Number.parseFloat(data.change) : null;
    const changePercent =
      data.percent_change !== undefined ? Number.parseFloat(data.percent_change) : null;
    const volume = data.volume !== undefined ? Number.parseFloat(data.volume) : null;

    return {
      receivedSymbol,
      quote: {
        symbol: ALLOWED_INSTRUMENT,
        price,
        bid: null,
        ask: null,
        spread: null,
        volume: Number.isFinite(volume ?? NaN) ? volume : null,
        change: Number.isFinite(change ?? NaN) ? change : null,
        changePercent: Number.isFinite(changePercent ?? NaN) ? changePercent : null,
        timestampMs,
        timestampUtc: sourceDual.utc,
        timestampAlgiers: sourceDual.algiers,
        ageSeconds: freshness.ageSeconds ?? 0,
        status: freshness.status,
        provenance: {
          provider: 'twelvedata',
          providerName: 'Twelve Data',
          endpointType: 'rest',
          receivedSymbol,
          canonicalSymbol: ALLOWED_INSTRUMENT,
          fetchedAtUtc: fetchedDual.utc,
          fetchedAtAlgiers: fetchedDual.algiers,
          sourceTimestampUtc: sourceDual.utc,
          sourceTimestampAlgiers: sourceDual.algiers,
          cacheHit: false,
          rateLimitNote: 'Free tier: ~8 credits/min, 800/day.',
        },
      },
    };
  }

  async fetchCandles(timeframe: Timeframe, limit: number): Promise<ProviderCandlesResult> {
    if (!this.isConfigured()) {
      throw new Error('TWELVEDATA_API_KEY is not configured.');
    }
    const permit = twelveDataQuota.acquire(1);
    if (!permit.allowed) {
      this.lastStatus = 'ERROR';
      this.lastError = permit.reason ?? 'Quota Twelve Data atteint.';
      throw new TwelveDataQuotaError(this.lastError, permit.retryAfterSec);
    }

    const safeLimit = Math.max(10, Math.min(limit, 500));
    const url = new URL('https://api.twelvedata.com/time_series');
    url.searchParams.set('symbol', 'XAU/USD');
    url.searchParams.set('interval', TWELVEDATA_INTERVAL_MAP[timeframe]);
    url.searchParams.set('outputsize', String(safeLimit));
    url.searchParams.set('timezone', 'UTC');
    url.searchParams.set('apikey', this.apiKey);

    const response = await fetch(url.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(12_000),
    });

    const nowMs = Date.now();
    this.lastCheckedUtc = formatDualTimestamp(nowMs).utc;

    if (response.status === 429) {
      const waitSec = twelveDataQuota.recordRateLimit(response.headers.get('retry-after'), nowMs);
      this.lastStatus = 'ERROR';
      this.lastError = `HTTP 429 Twelve Data sur time_series (${timeframe}) — pause de ${waitSec}s.`;
      throw new TwelveDataQuotaError(this.lastError, waitSec);
    }

    if (!response.ok) {
      this.lastStatus = 'ERROR';
      this.lastError = `HTTP ${response.status} from Twelve Data time_series endpoint.`;
      throw new Error(this.lastError);
    }

    const data = (await response.json()) as TwelveDataSeriesResponse;
    if (data.status === 'error' || data.code) {
      if (twelveDataQuota.isRateLimitPayload(data.message, data.code)) {
        const waitSec = twelveDataQuota.recordRateLimit(null, nowMs);
        this.lastStatus = 'ERROR';
        this.lastError = `Quota Twelve Data épuisé sur time_series (${timeframe}) — pause de ${waitSec}s.`;
        throw new TwelveDataQuotaError(this.lastError, waitSec);
      }
      this.lastStatus = 'ERROR';
      this.lastError = data.message || `Twelve Data series error ${data.code ?? 'unknown'}.`;
      throw new Error(this.lastError);
    }

    const receivedSymbol = data.meta?.symbol ?? '';
    const symCheck = validateXauusdSymbol(receivedSymbol);
    if (!symCheck.valid) {
      this.lastStatus = 'ERROR';
      this.lastError = symCheck.reason;
      throw new Error(symCheck.reason);
    }

    const rawValues = Array.isArray(data.values) ? data.values : [];
    const candles: OhlcCandle[] = rawValues
      .map((row) => {
        const iso = row.datetime.includes('T')
          ? row.datetime.endsWith('Z')
            ? row.datetime
            : `${row.datetime}Z`
          : `${row.datetime.replace(' ', 'T')}${row.datetime.length === 10 ? 'T00:00:00Z' : 'Z'}`;
        const timestampMs = Date.parse(iso);
        const dual = formatDualTimestamp(timestampMs);
        const parsedVolume = row.volume !== undefined ? Number.parseFloat(row.volume) : null;
        return {
          timestampMs,
          timestampUtc: dual.utc,
          timestampAlgiers: dual.algiers,
          open: Number.parseFloat(row.open),
          high: Number.parseFloat(row.high),
          low: Number.parseFloat(row.low),
          close: Number.parseFloat(row.close),
          volume: parsedVolume !== null && Number.isFinite(parsedVolume) ? parsedVolume : null,
        };
      })
      .sort((a, b) => a.timestampMs - b.timestampMs);

    this.lastError = null;
    if (candles.length > 0) {
      const freshness = evaluateFreshness(
        candles[candles.length - 1].timestampMs,
        Date.now(),
        this.delayedAfterSec,
        this.staleAfterSec,
      );
      this.lastStatus = freshness.status;
    }

    return {
      candles,
      receivedSymbol,
      rateLimitNote: 'Twelve Data REST time_series (1 credit per request).',
    };
  }
}
