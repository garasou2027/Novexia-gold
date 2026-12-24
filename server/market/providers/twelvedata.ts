import {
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
import {
  DEFAULT_INSTRUMENT_SYMBOL,
  getInstrumentSpec,
  type SupportedSymbol,
} from '../../../src/xauusd/instruments.ts';
import { evaluateFreshness, validateSupportedSymbol } from '../validator.ts';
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

export interface TwelveDataApiUsage {
  ok: boolean;
  planName: string | null;
  currentUsage: number | null;
  planLimit: number | null;
  timestampUtc: string;
  error: string | null;
}

export interface TwelveDataBatchQuoteItem {
  symbol: SupportedSymbol;
  twelveDataSymbol: string;
  available: boolean;
  price: number | null;
  timestampUtc: string | null;
  error: string | null;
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
      rateLimitSummary: 'Fournisseur unique — quotas gérés côté serveur (HTTP 429 + cooldown automatique).',
      latencyProfile: 'REST cache intelligent + flux WebSocket unique géré par abonnement actif.',
      limitations: 'Spread Bid/Ask non fourni dans le payload spot /quote standard (retourne le prix indicatif).',
      status: this.isConfigured() ? this.lastStatus : 'DATA FEED NOT CONFIGURED',
      lastError: this.lastError,
      lastCheckedUtc: this.lastCheckedUtc,
    };
  }

  async fetchApiUsage(): Promise<TwelveDataApiUsage> {
    const ts = formatDualTimestamp(Date.now()).utc;
    if (!this.isConfigured()) {
      return {
        ok: false,
        planName: null,
        currentUsage: null,
        planLimit: null,
        timestampUtc: ts,
        error: 'TWELVEDATA_API_KEY non configurée.',
      };
    }
    try {
      const url = new URL('https://api.twelvedata.com/api_usage');
      url.searchParams.set('apikey', this.apiKey);
      const res = await fetch(url.toString(), {
        method: 'GET',
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) {
        return {
          ok: false,
          planName: null,
          currentUsage: null,
          planLimit: null,
          timestampUtc: ts,
          error: `HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as {
        current_usage?: number;
        plan_limit?: number;
        plan_category?: string;
        status?: string;
        message?: string;
      };
      if (data.status === 'error') {
        return {
          ok: false,
          planName: null,
          currentUsage: null,
          planLimit: null,
          timestampUtc: ts,
          error: data.message ?? 'Erreur api_usage Twelve Data.',
        };
      }
      return {
        ok: true,
        planName: typeof data.plan_category === 'string' ? data.plan_category : null,
        currentUsage: typeof data.current_usage === 'number' ? data.current_usage : null,
        planLimit: typeof data.plan_limit === 'number' ? data.plan_limit : null,
        timestampUtc: ts,
        error: null,
      };
    } catch (err) {
      return {
        ok: false,
        planName: null,
        currentUsage: null,
        planLimit: null,
        timestampUtc: ts,
        error: err instanceof Error ? err.message : 'Erreur réseau api_usage.',
      };
    }
  }

  async fetchQuote(symbol: SupportedSymbol = DEFAULT_INSTRUMENT_SYMBOL): Promise<ProviderQuoteResult> {
    if (!this.isConfigured()) {
      throw new Error('TWELVEDATA_API_KEY is not configured.');
    }
    const spec = getInstrumentSpec(symbol);
    const permit = twelveDataQuota.acquire(1);
    if (!permit.allowed) {
      this.lastStatus = 'ERROR';
      this.lastError = permit.reason ?? 'Quota Twelve Data atteint.';
      throw new TwelveDataQuotaError(this.lastError, permit.retryAfterSec);
    }

    const url = new URL('https://api.twelvedata.com/quote');
    url.searchParams.set('symbol', spec.twelveDataSymbol);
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
      this.lastError = `HTTP 429 Twelve Data sur quote (${spec.twelveDataSymbol}) — pause de ${waitSec}s pour préserver le quota.`;
      throw new TwelveDataQuotaError(this.lastError, waitSec);
    }

    if (!response.ok) {
      this.lastStatus = 'ERROR';
      this.lastError = `HTTP ${response.status} from Twelve Data quote endpoint (${spec.twelveDataSymbol}).`;
      throw new Error(this.lastError);
    }

    const data = (await response.json()) as TwelveDataQuoteResponse;
    if (data.status === 'error' || data.code) {
      if (twelveDataQuota.isRateLimitPayload(data.message, data.code)) {
        const waitSec = twelveDataQuota.recordRateLimit(null, nowMs);
        this.lastStatus = 'ERROR';
        this.lastError = `Quota Twelve Data épuisé (quote ${spec.twelveDataSymbol}) — pause de ${waitSec}s.`;
        throw new TwelveDataQuotaError(this.lastError, waitSec);
      }
      this.lastStatus = 'ERROR';
      this.lastError = data.message || `Twelve Data error code ${data.code ?? 'unknown'}.`;
      throw new Error(this.lastError);
    }

    const receivedSymbol = data.symbol ?? '';
    const symCheck = validateSupportedSymbol(receivedSymbol, spec.symbol);
    if (!symCheck.valid) {
      this.lastStatus = 'ERROR';
      this.lastError = symCheck.reason;
      throw new Error(symCheck.reason);
    }

    const price = Number.parseFloat(data.close ?? data.price ?? '');
    if (!Number.isFinite(price) || price <= 0) {
      this.lastStatus = 'ERROR';
      this.lastError = `Twelve Data returned an invalid ${spec.symbol} price.`;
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
        symbol: spec.symbol,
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
          canonicalSymbol: spec.symbol,
          fetchedAtUtc: fetchedDual.utc,
          fetchedAtAlgiers: fetchedDual.algiers,
          sourceTimestampUtc: sourceDual.utc,
          sourceTimestampAlgiers: sourceDual.algiers,
          cacheHit: false,
          rateLimitNote: 'Twelve Data REST /quote (1 crédit).',
        },
      },
    };
  }

  async probeBatchPrices(symbols: SupportedSymbol[]): Promise<TwelveDataBatchQuoteItem[]> {
    if (!this.isConfigured() || symbols.length === 0) {
      return symbols.map((s) => ({
        symbol: s,
        twelveDataSymbol: getInstrumentSpec(s).twelveDataSymbol,
        available: false,
        price: null,
        timestampUtc: null,
        error: 'TWELVEDATA_API_KEY non configurée.',
      }));
    }
    const permit = twelveDataQuota.acquire(symbols.length);
    if (!permit.allowed) {
      throw new TwelveDataQuotaError(
        permit.reason ?? 'Quota Twelve Data atteint pour la sonde groupée.',
        permit.retryAfterSec,
      );
    }

    const tdSymbols = symbols.map((s) => getInstrumentSpec(s).twelveDataSymbol);
    const url = new URL('https://api.twelvedata.com/price');
    url.searchParams.set('symbol', tdSymbols.join(','));
    url.searchParams.set('apikey', this.apiKey);

    const res = await fetch(url.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(10_000),
    });
    const nowMs = Date.now();
    const tsUtc = formatDualTimestamp(nowMs).utc;

    if (res.status === 429) {
      const waitSec = twelveDataQuota.recordRateLimit(res.headers.get('retry-after'), nowMs);
      throw new TwelveDataQuotaError(`HTTP 429 Twelve Data — pause de ${waitSec}s.`, waitSec);
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from Twelve Data /price.`);
    }

    const raw = (await res.json()) as Record<
      string,
      { price?: string; status?: string; message?: string; code?: number }
    > & { price?: string; status?: string; message?: string; code?: number };

    if (raw.status === 'error' && !raw[tdSymbols[0]]) {
      if (twelveDataQuota.isRateLimitPayload(raw.message, raw.code)) {
        const waitSec = twelveDataQuota.recordRateLimit(null, nowMs);
        throw new TwelveDataQuotaError(`Quota Twelve Data épuisé — pause de ${waitSec}s.`, waitSec);
      }
      throw new Error(raw.message || `Twelve Data batch error ${raw.code ?? ''}`);
    }

    return symbols.map((sym) => {
      const spec = getInstrumentSpec(sym);
      const entry = symbols.length === 1 && typeof raw.price === 'string' ? raw : raw[spec.twelveDataSymbol];
      const parsed = entry?.price ? Number.parseFloat(entry.price) : Number.NaN;
      if (Number.isFinite(parsed) && parsed > 0) {
        return {
          symbol: sym,
          twelveDataSymbol: spec.twelveDataSymbol,
          available: true,
          price: parsed,
          timestampUtc: tsUtc,
          error: null,
        };
      }
      return {
        symbol: sym,
        twelveDataSymbol: spec.twelveDataSymbol,
        available: false,
        price: null,
        timestampUtc: null,
        error: entry?.message ?? 'Symbole inaccessible ou réponse invalide.',
      };
    });
  }

  async fetchCandles(
    timeframe: Timeframe,
    limit: number,
    symbol: SupportedSymbol = DEFAULT_INSTRUMENT_SYMBOL,
  ): Promise<ProviderCandlesResult> {
    if (!this.isConfigured()) {
      throw new Error('TWELVEDATA_API_KEY is not configured.');
    }
    const spec = getInstrumentSpec(symbol);
    const permit = twelveDataQuota.acquire(1);
    if (!permit.allowed) {
      this.lastStatus = 'ERROR';
      this.lastError = permit.reason ?? 'Quota Twelve Data atteint.';
      throw new TwelveDataQuotaError(this.lastError, permit.retryAfterSec);
    }

    const safeLimit = Math.max(10, Math.min(limit, 500));
    const url = new URL('https://api.twelvedata.com/time_series');
    url.searchParams.set('symbol', spec.twelveDataSymbol);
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
      this.lastError = `HTTP 429 Twelve Data sur time_series (${spec.twelveDataSymbol} ${timeframe}) — pause de ${waitSec}s.`;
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
        this.lastError = `Quota Twelve Data épuisé sur time_series (${spec.twelveDataSymbol} ${timeframe}) — pause de ${waitSec}s.`;
        throw new TwelveDataQuotaError(this.lastError, waitSec);
      }
      this.lastStatus = 'ERROR';
      this.lastError = data.message || `Twelve Data series error ${data.code ?? 'unknown'}.`;
      throw new Error(this.lastError);
    }

    const receivedSymbol = data.meta?.symbol ?? '';
    const symCheck = validateSupportedSymbol(receivedSymbol, spec.symbol);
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
      .filter((c) => Number.isFinite(c.timestampMs) && Number.isFinite(c.close) && c.close > 0)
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
      rateLimitNote: `Twelve Data REST time_series (${spec.twelveDataSymbol} ${timeframe}, 1 crédit).`,
    };
  }
}
