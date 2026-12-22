import {
  ALLOWED_INSTRUMENT,
  type FeedStatus,
  type ProviderDescriptor,
  type Timeframe,
} from '../../../src/xauusd/types.ts';
import { formatDualTimestamp } from '../../../src/xauusd/timeframes.ts';
import { evaluateFreshness, validateXauusdSymbol } from '../validator.ts';
import type {
  MarketDataProvider,
  ProviderCandlesResult,
  ProviderQuoteResult,
} from './base.ts';

interface GoldApiResponse {
  timestamp?: number;
  metal?: string;
  currency?: string;
  price?: number;
  bid?: number;
  ask?: number;
  ch?: number;
  chp?: number;
  open_price?: number;
  high_price?: number;
  low_price?: number;
  prev_close_price?: number;
  error?: string;
}

export class GoldApiProvider implements MarketDataProvider {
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
      id: 'goldapi',
      name: 'GoldAPI.io',
      configured: this.isConfigured(),
      envKey: 'GOLDAPI_API_KEY',
      docsUrl: 'https://www.goldapi.io/',
      supportsSpot: true,
      supportsBidAsk: true,
      supportsCandles: false,
      supportedTimeframes: ['D1'],
      supportsWebSocket: false,
      rateLimitSummary: 'Free tier: 100 requests/month. Paid plans unlock higher quotas.',
      latencyProfile: 'Spot REST quote with real Bid/Ask and Spread.',
      limitations: 'Does not provide intraday M1-H4 historical OHLC series. Pair with Twelve Data for charting.',
      status: this.isConfigured() ? this.lastStatus : 'DATA FEED NOT CONFIGURED',
      lastError: this.lastError,
      lastCheckedUtc: this.lastCheckedUtc,
    };
  }

  async fetchQuote(): Promise<ProviderQuoteResult> {
    if (!this.isConfigured()) {
      throw new Error('GOLDAPI_API_KEY is not configured.');
    }

    const response = await fetch('https://www.goldapi.io/api/XAU/USD', {
      method: 'GET',
      headers: {
        'x-access-token': this.apiKey,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
    });

    const nowMs = Date.now();
    const fetchedDual = formatDualTimestamp(nowMs);
    this.lastCheckedUtc = fetchedDual.utc;

    if (!response.ok) {
      this.lastStatus = 'ERROR';
      this.lastError = `HTTP ${response.status} from GoldAPI.io.`;
      throw new Error(this.lastError);
    }

    const data = (await response.json()) as GoldApiResponse;
    if (data.error) {
      this.lastStatus = 'ERROR';
      this.lastError = data.error;
      throw new Error(this.lastError);
    }

    const receivedSymbol = `${data.metal ?? ''}${data.currency ?? ''}`;
    const symCheck = validateXauusdSymbol(receivedSymbol);
    if (!symCheck.valid) {
      this.lastStatus = 'ERROR';
      this.lastError = symCheck.reason;
      throw new Error(symCheck.reason);
    }

    if (!Number.isFinite(data.price) || (data.price ?? 0) <= 0) {
      this.lastStatus = 'ERROR';
      this.lastError = 'GoldAPI.io returned an invalid spot price.';
      throw new Error(this.lastError);
    }

    const timestampMs = data.timestamp ? data.timestamp * 1000 : nowMs;
    const sourceDual = formatDualTimestamp(timestampMs);
    const freshness = evaluateFreshness(
      timestampMs,
      nowMs,
      this.delayedAfterSec,
      this.staleAfterSec,
    );

    const bid = Number.isFinite(data.bid) ? (data.bid as number) : null;
    const ask = Number.isFinite(data.ask) ? (data.ask as number) : null;
    const spread = bid !== null && ask !== null ? Number((ask - bid).toFixed(4)) : null;

    this.lastStatus = freshness.status;
    this.lastError = null;

    return {
      receivedSymbol,
      quote: {
        symbol: ALLOWED_INSTRUMENT,
        price: data.price as number,
        bid,
        ask,
        spread,
        volume: null,
        change: Number.isFinite(data.ch) ? (data.ch as number) : null,
        changePercent: Number.isFinite(data.chp) ? (data.chp as number) : null,
        timestampMs,
        timestampUtc: sourceDual.utc,
        timestampAlgiers: sourceDual.algiers,
        ageSeconds: freshness.ageSeconds ?? 0,
        status: freshness.status,
        provenance: {
          provider: 'goldapi',
          providerName: 'GoldAPI.io',
          endpointType: 'rest',
          receivedSymbol,
          canonicalSymbol: ALLOWED_INSTRUMENT,
          fetchedAtUtc: fetchedDual.utc,
          fetchedAtAlgiers: fetchedDual.algiers,
          sourceTimestampUtc: sourceDual.utc,
          sourceTimestampAlgiers: sourceDual.algiers,
          cacheHit: false,
          rateLimitNote: 'Free tier: 100 req/month. Bid/Ask included.',
        },
      },
    };
  }

  async fetchCandles(timeframe: Timeframe): Promise<ProviderCandlesResult> {
    throw new Error(
      `GoldAPI.io adapter does not support historical ${timeframe} OHLC series. Configure TWELVEDATA_API_KEY for M1-D1 candles.`,
    );
  }
}
