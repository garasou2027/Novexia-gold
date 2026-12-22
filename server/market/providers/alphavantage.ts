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

interface AlphaVantageRateResponse {
  'Realtime Currency Exchange Rate'?: {
    '1. From_Currency Code'?: string;
    '3. To_Currency Code'?: string;
    '5. Exchange Rate'?: string;
    '6. Last Refreshed'?: string;
    '8. Bid Price'?: string;
    '9. Ask Price'?: string;
  };
  Note?: string;
  Information?: string;
  'Error Message'?: string;
}

export class AlphaVantageProvider implements MarketDataProvider {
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
      id: 'alphavantage',
      name: 'Alpha Vantage',
      configured: this.isConfigured(),
      envKey: 'ALPHAVANTAGE_API_KEY',
      docsUrl: 'https://www.alphavantage.co/documentation/',
      supportsSpot: true,
      supportsBidAsk: true,
      supportsCandles: false,
      supportedTimeframes: [],
      supportsWebSocket: false,
      rateLimitSummary: 'Free tier: 25 requests/day (strict throttling).',
      latencyProfile: 'REST spot exchange rate fallback (XAU -> USD).',
      limitations: 'Standard free tier excludes intraday XAUUSD OHLC candles.',
      status: this.isConfigured() ? this.lastStatus : 'DATA FEED NOT CONFIGURED',
      lastError: this.lastError,
      lastCheckedUtc: this.lastCheckedUtc,
    };
  }

  async fetchQuote(): Promise<ProviderQuoteResult> {
    if (!this.isConfigured()) {
      throw new Error('ALPHAVANTAGE_API_KEY is not configured.');
    }

    const url = new URL('https://www.alphavantage.co/query');
    url.searchParams.set('function', 'CURRENCY_EXCHANGE_RATE');
    url.searchParams.set('from_currency', 'XAU');
    url.searchParams.set('to_currency', 'USD');
    url.searchParams.set('apikey', this.apiKey);

    const response = await fetch(url.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
    });

    const nowMs = Date.now();
    const fetchedDual = formatDualTimestamp(nowMs);
    this.lastCheckedUtc = fetchedDual.utc;

    if (!response.ok) {
      this.lastStatus = 'ERROR';
      this.lastError = `HTTP ${response.status} from Alpha Vantage.`;
      throw new Error(this.lastError);
    }

    const data = (await response.json()) as AlphaVantageRateResponse;
    if (data['Error Message'] || data.Note || data.Information) {
      this.lastStatus = 'ERROR';
      this.lastError =
        data['Error Message'] || data.Note || data.Information || 'Alpha Vantage rate limited.';
      throw new Error(this.lastError);
    }

    const block = data['Realtime Currency Exchange Rate'];
    if (!block) {
      this.lastStatus = 'ERROR';
      this.lastError = 'Alpha Vantage payload missing exchange rate block.';
      throw new Error(this.lastError);
    }

    const receivedSymbol = `${block['1. From_Currency Code'] ?? ''}${block['3. To_Currency Code'] ?? ''}`;
    const symCheck = validateXauusdSymbol(receivedSymbol);
    if (!symCheck.valid) {
      this.lastStatus = 'ERROR';
      this.lastError = symCheck.reason;
      throw new Error(symCheck.reason);
    }

    const price = Number.parseFloat(block['5. Exchange Rate'] ?? '');
    if (!Number.isFinite(price) || price <= 0) {
      this.lastStatus = 'ERROR';
      this.lastError = 'Alpha Vantage returned invalid exchange rate.';
      throw new Error(this.lastError);
    }

    const refreshed = block['6. Last Refreshed'];
    const timestampMs = refreshed ? Date.parse(`${refreshed.replace(' ', 'T')}Z`) : nowMs;
    const sourceDual = formatDualTimestamp(timestampMs);
    const freshness = evaluateFreshness(
      timestampMs,
      nowMs,
      this.delayedAfterSec,
      this.staleAfterSec,
    );

    const parsedBid = Number.parseFloat(block['8. Bid Price'] ?? '');
    const parsedAsk = Number.parseFloat(block['9. Ask Price'] ?? '');
    const bid = Number.isFinite(parsedBid) && parsedBid > 0 ? parsedBid : null;
    const ask = Number.isFinite(parsedAsk) && parsedAsk > 0 ? parsedAsk : null;
    const spread = bid !== null && ask !== null ? Number((ask - bid).toFixed(4)) : null;

    this.lastStatus = freshness.status;
    this.lastError = null;

    return {
      receivedSymbol,
      quote: {
        symbol: ALLOWED_INSTRUMENT,
        price,
        bid,
        ask,
        spread,
        volume: null,
        change: null,
        changePercent: null,
        timestampMs,
        timestampUtc: sourceDual.utc,
        timestampAlgiers: sourceDual.algiers,
        ageSeconds: freshness.ageSeconds ?? 0,
        status: freshness.status,
        provenance: {
          provider: 'alphavantage',
          providerName: 'Alpha Vantage',
          endpointType: 'rest',
          receivedSymbol,
          canonicalSymbol: ALLOWED_INSTRUMENT,
          fetchedAtUtc: fetchedDual.utc,
          fetchedAtAlgiers: fetchedDual.algiers,
          sourceTimestampUtc: sourceDual.utc,
          sourceTimestampAlgiers: sourceDual.algiers,
          cacheHit: false,
          rateLimitNote: 'Free tier: 25 req/day.',
        },
      },
    };
  }

  async fetchCandles(timeframe: Timeframe): Promise<ProviderCandlesResult> {
    throw new Error(
      `Alpha Vantage adapter does not supply intraday ${timeframe} OHLC series on the free tier. Configure TWELVEDATA_API_KEY for M1-D1 candles.`,
    );
  }
}
