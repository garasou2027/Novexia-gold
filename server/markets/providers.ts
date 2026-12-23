import {
  MARKET_TIMEFRAMES,
  type MarketCandleDto,
  type MarketCategory,
  type MarketInstrumentDto,
  type MarketProviderHealthDto,
  type MarketTimeframe,
} from '../../src/markets/types.ts';
import { twelveDataQuota } from '../market/twelveDataQuota.ts';

const BINANCE_BASES = ['https://api.binance.com', 'https://data-api.binance.vision'] as const;

const BINANCE_INTERVAL_MAP: Record<MarketTimeframe, string> = {
  M1: '1m',
  M5: '5m',
  M15: '15m',
  H1: '1h',
  H4: '4h',
  D1: '1d',
};

const TWELVEDATA_INTERVAL_MAP: Record<MarketTimeframe, string> = {
  M1: '1min',
  M5: '5min',
  M15: '15min',
  H1: '1h',
  H4: '4h',
  D1: '1day',
};

// Curated MT5-standard catalog candidates; each is verified via provider metadata/probe before marking available
const FOREX_MT5_CANDIDATES: Array<{ symbol: string; td: string; base: string; quote: string; name: string; dec: number }> = [
  { symbol: 'EURUSD', td: 'EUR/USD', base: 'EUR', quote: 'USD', name: 'Euro / US Dollar', dec: 5 },
  { symbol: 'GBPUSD', td: 'GBP/USD', base: 'GBP', quote: 'USD', name: 'British Pound / US Dollar', dec: 5 },
  { symbol: 'USDJPY', td: 'USD/JPY', base: 'USD', quote: 'JPY', name: 'US Dollar / Japanese Yen', dec: 3 },
  { symbol: 'USDCHF', td: 'USD/CHF', base: 'USD', quote: 'CHF', name: 'US Dollar / Swiss Franc', dec: 5 },
  { symbol: 'AUDUSD', td: 'AUD/USD', base: 'AUD', quote: 'USD', name: 'Australian Dollar / US Dollar', dec: 5 },
  { symbol: 'USDCAD', td: 'USD/CAD', base: 'USD', quote: 'CAD', name: 'US Dollar / Canadian Dollar', dec: 5 },
  { symbol: 'NZDUSD', td: 'NZD/USD', base: 'NZD', quote: 'USD', name: 'New Zealand Dollar / US Dollar', dec: 5 },
  { symbol: 'EURJPY', td: 'EUR/JPY', base: 'EUR', quote: 'JPY', name: 'Euro / Japanese Yen', dec: 3 },
  { symbol: 'GBPJPY', td: 'GBP/JPY', base: 'GBP', quote: 'JPY', name: 'British Pound / Japanese Yen', dec: 3 },
  { symbol: 'EURGBP', td: 'EUR/GBP', base: 'EUR', quote: 'GBP', name: 'Euro / British Pound', dec: 5 },
  { symbol: 'AUDJPY', td: 'AUD/JPY', base: 'AUD', quote: 'JPY', name: 'Australian Dollar / Japanese Yen', dec: 3 },
  { symbol: 'CADJPY', td: 'CAD/JPY', base: 'CAD', quote: 'JPY', name: 'Canadian Dollar / Japanese Yen', dec: 3 },
];

const METALS_CANDIDATES: Array<{ symbol: string; td: string; base: string; quote: string; name: string; dec: number }> = [
  { symbol: 'XAUUSD', td: 'XAU/USD', base: 'XAU', quote: 'USD', name: 'Or Spot (Gold)', dec: 2 },
  { symbol: 'XAGUSD', td: 'XAG/USD', base: 'XAG', quote: 'USD', name: 'Argent Spot (Silver)', dec: 3 },
  { symbol: 'XPTUSD', td: 'XPT/USD', base: 'XPT', quote: 'USD', name: 'Platine Spot (Platinum)', dec: 2 },
  { symbol: 'XPDUSD', td: 'XPD/USD', base: 'XPD', quote: 'USD', name: 'Palladium Spot (Palladium)', dec: 2 },
];

const OTHER_CANDIDATES: Array<{ symbol: string; td: string; base: string; quote: string; name: string; dec: number }> = [
  { symbol: 'WTI', td: 'WTI/USD', base: 'WTI', quote: 'USD', name: 'Pétrole Brut WTI', dec: 2 },
  { symbol: 'BRENT', td: 'XBR/USD', base: 'BRENT', quote: 'USD', name: 'Pétrole Brent', dec: 2 },
  { symbol: 'NATGAS', td: 'NG/USD', base: 'NG', quote: 'USD', name: 'Gaz Naturel', dec: 3 },
  { symbol: 'SPX', td: 'SPX', base: 'SPX', quote: 'USD', name: 'S&P 500 Index', dec: 2 },
  { symbol: 'NDX', td: 'NDX', base: 'NDX', quote: 'USD', name: 'Nasdaq 100 Index', dec: 2 },
  { symbol: 'DJI', td: 'DJI', base: 'DJI', quote: 'USD', name: 'Dow Jones Industrial', dec: 2 },
];

const PRIORITY_CRYPTO_BASES = new Set([
  'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'ADA', 'DOGE', 'AVAX', 'DOT', 'LINK',
  'MATIC', 'POL', 'TRX', 'LTC', 'UNI', 'ATOM', 'NEAR', 'APT', 'ARB', 'OP',
  'SUI', 'INJ', 'FIL', 'ETC', 'XLM', 'SHIB', 'PEPE', 'TON', 'AAVE', 'BCH',
]);

function inferDecimalsFromPrice(price: number | null): number {
  if (price === null || !Number.isFinite(price) || price <= 0) return 2;
  if (price >= 1000) return 2;
  if (price >= 10) return 3;
  if (price >= 1) return 4;
  if (price >= 0.01) return 5;
  return 6;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 8000): Promise<T> {
  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

async function fetchBinanceJson<T>(pathAndQuery: string, timeoutMs = 8000): Promise<T> {
  let lastErr: unknown = null;
  for (const base of BINANCE_BASES) {
    try {
      return await fetchJsonWithTimeout<T>(`${base}${pathAndQuery}`, timeoutMs);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Binance API unreachable');
}

interface BinanceExchangeInfo {
  symbols?: Array<{
    symbol: string;
    status: string;
    baseAsset: string;
    quoteAsset: string;
    isSpotTradingAllowed?: boolean;
  }>;
}

interface BinanceTicker24h {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
}

export async function loadBinanceCatalog(
  limit = 60,
): Promise<{ instruments: MarketInstrumentDto[]; health: MarketProviderHealthDto }> {
  const startedMs = Date.now();
  const checkedUtc = new Date(startedMs).toISOString();
  try {
    const [info, tickers] = await Promise.all([
      fetchBinanceJson<BinanceExchangeInfo>('/api/v3/exchangeInfo?permissions=SPOT', 10_000),
      fetchBinanceJson<BinanceTicker24h[]>('/api/v3/ticker/24hr', 10_000),
    ]);

    const tickerMap = new Map<string, BinanceTicker24h>();
    for (const t of Array.isArray(tickers) ? tickers : []) {
      tickerMap.set(t.symbol, t);
    }

    const active = (info.symbols ?? []).filter(
      (s) => s.status === 'TRADING' && s.quoteAsset === 'USDT' && tickerMap.has(s.symbol),
    );

    // Sort by priority flag first, then real 24h quote volume descending
    active.sort((a, b) => {
      const pa = PRIORITY_CRYPTO_BASES.has(a.baseAsset) ? 1 : 0;
      const pb = PRIORITY_CRYPTO_BASES.has(b.baseAsset) ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const va = Number.parseFloat(tickerMap.get(a.symbol)?.quoteVolume ?? '0');
      const vb = Number.parseFloat(tickerMap.get(b.symbol)?.quoteVolume ?? '0');
      return (Number.isFinite(vb) ? vb : 0) - (Number.isFinite(va) ? va : 0);
    });

    const instruments: MarketInstrumentDto[] = active.slice(0, limit).map((s) => {
      const tk = tickerMap.get(s.symbol)!;
      const price = Number.parseFloat(tk.lastPrice);
      const changePct = Number.parseFloat(tk.priceChangePercent);
      const vol = Number.parseFloat(tk.quoteVolume);
      const validPrice = Number.isFinite(price) && price > 0 ? price : null;
      return {
        symbol: s.symbol,
        providerSymbol: s.symbol,
        displayName: `${s.baseAsset} / ${s.quoteAsset}`,
        category: 'CRYPTO',
        provider: 'binance',
        baseAsset: s.baseAsset,
        quoteAsset: s.quoteAsset,
        decimals: inferDecimalsFromPrice(validPrice),
        available: validPrice !== null,
        price: validPrice,
        changePercent24h: Number.isFinite(changePct) ? Math.round(changePct * 100) / 100 : null,
        volume24h: Number.isFinite(vol) ? Math.round(vol) : null,
        supportedTimeframes: [...MARKET_TIMEFRAMES],
        dataTimestampUtc: checkedUtc,
        delayed: false,
      };
    }).filter((i) => i.available);

    return {
      instruments,
      health: {
        id: 'binance',
        name: 'Binance Spot Public API',
        categories: ['CRYPTO'],
        status: instruments.length > 0 ? 'ONLINE' : 'DEGRADED',
        availableCount: instruments.length,
        latencyMs: Date.now() - startedMs,
        lastCheckedUtc: checkedUtc,
        supportedTimeframes: [...MARKET_TIMEFRAMES],
        note: `${active.length} paires USDT actives détectées (top ${instruments.length} par liquidité affichées).`,
        error: null,
      },
    };
  } catch (err) {
    return {
      instruments: [],
      health: {
        id: 'binance',
        name: 'Binance Spot Public API',
        categories: ['CRYPTO'],
        status: 'OFFLINE',
        availableCount: 0,
        latencyMs: Date.now() - startedMs,
        lastCheckedUtc: checkedUtc,
        supportedTimeframes: [...MARKET_TIMEFRAMES],
        note: 'Flux crypto temporairement inaccessible.',
        error: err instanceof Error ? err.message : 'Erreur réseau Binance.',
      },
    };
  }
}

export async function fetchBinanceCandles(
  providerSymbol: string,
  timeframe: MarketTimeframe,
  limit = 220,
): Promise<MarketCandleDto[]> {
  const interval = BINANCE_INTERVAL_MAP[timeframe];
  const rows = await fetchBinanceJson<Array<[number, string, string, string, string, string]>>(
    `/api/v3/klines?symbol=${encodeURIComponent(providerSymbol)}&interval=${interval}&limit=${limit}`,
    10_000,
  );
  if (!Array.isArray(rows)) {
    throw new Error('Réponse klines Binance invalide.');
  }
  return rows.map((r) => ({
    timeSec: Math.floor(r[0] / 1000),
    timeUtc: new Date(r[0]).toISOString(),
    open: Number.parseFloat(r[1]),
    high: Number.parseFloat(r[2]),
    low: Number.parseFloat(r[3]),
    close: Number.parseFloat(r[4]),
    volume: Number.parseFloat(r[5]),
  }));
}

interface TwelveDataPriceBatchItem {
  symbol?: string;
  price?: string;
  close?: string;
  percent_change?: string;
  status?: string;
  code?: number;
  message?: string;
}

export async function loadTwelveDataCatalog(
  apiKey: string,
): Promise<{ instruments: MarketInstrumentDto[]; health: MarketProviderHealthDto }> {
  const startedMs = Date.now();
  const checkedUtc = new Date(startedMs).toISOString();
  if (!apiKey) {
    return {
      instruments: [],
      health: {
        id: 'twelvedata',
        name: 'Twelve Data (Forex MT5, Métaux, Indices)',
        categories: ['FOREX', 'METALS', 'OTHER'],
        status: 'UNCONFIGURED',
        availableCount: 0,
        latencyMs: null,
        lastCheckedUtc: checkedUtc,
        supportedTimeframes: [...MARKET_TIMEFRAMES],
        note: 'Clé serveur TWELVEDATA_API_KEY requise pour les paires intraday Forex, Métaux & Indices.',
        error: null,
      },
    };
  }

  try {
    // Share the global Twelve Data quota guard so Multi-Markets never drains XAUUSD credits.
    const probeSymbols = ['XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY'];
    const permit = twelveDataQuota.check(probeSymbols.length);
    if (!permit.allowed) {
      return {
        instruments: [],
        health: {
          id: 'twelvedata',
          name: 'Twelve Data (Forex MT5, Métaux, Indices)',
          categories: ['FOREX', 'METALS', 'OTHER'],
          status: 'DEGRADED',
          availableCount: 0,
          latencyMs: Date.now() - startedMs,
          lastCheckedUtc: checkedUtc,
          supportedTimeframes: [...MARKET_TIMEFRAMES],
          note: permit.reason ?? 'Quota Twelve Data préservé pour le générateur XAUUSD.',
          error: null,
        },
      };
    }
    twelveDataQuota.acquire(probeSymbols.length);

    const allCandidates: Array<{
      symbol: string;
      td: string;
      base: string;
      quote: string;
      name: string;
      dec: number;
      category: MarketCategory;
    }> = [
      ...METALS_CANDIDATES.map((c) => ({ ...c, category: 'METALS' as const })),
      ...FOREX_MT5_CANDIDATES.map((c) => ({ ...c, category: 'FOREX' as const })),
      ...OTHER_CANDIDATES.map((c) => ({ ...c, category: 'OTHER' as const })),
    ];

    const url = new URL('https://api.twelvedata.com/price');
    url.searchParams.set('symbol', probeSymbols.join(','));
    url.searchParams.set('apikey', apiKey);

    const probe = await fetchJsonWithTimeout<Record<string, TwelveDataPriceBatchItem> & TwelveDataPriceBatchItem>(
      url.toString(),
      10_000,
    );

    if (probe && typeof probe === 'object' && probe.status === 'error') {
      if (twelveDataQuota.isRateLimitPayload(probe.message, probe.code)) {
        twelveDataQuota.recordRateLimit(null);
      }
      throw new Error(probe.message || `Twelve Data error ${probe.code ?? ''}`);
    }

    const probedPrices = new Map<string, number>();
    for (const c of allCandidates) {
      const entry = probe[c.td];
      const priceStr = entry?.price ?? entry?.close;
      const num = priceStr ? Number.parseFloat(priceStr) : Number.NaN;
      if (Number.isFinite(num) && num > 0) {
        probedPrices.set(c.td, num);
      }
    }

    if (probedPrices.size === 0) {
      throw new Error('Aucun prix valide retourné par Twelve Data lors de la vérification.');
    }

    const instruments: MarketInstrumentDto[] = allCandidates
      .filter((c) => probedPrices.has(c.td))
      .map((c) => ({
        symbol: c.symbol,
        providerSymbol: c.td,
        displayName: c.name,
        category: c.category,
        provider: 'twelvedata' as const,
        baseAsset: c.base,
        quoteAsset: c.quote,
        decimals: c.dec,
        available: true,
        price: probedPrices.get(c.td) ?? null,
        changePercent24h: null,
        volume24h: null,
        supportedTimeframes: [...MARKET_TIMEFRAMES],
        dataTimestampUtc: checkedUtc,
        delayed: false,
      }));

    return {
      instruments,
      health: {
        id: 'twelvedata',
        name: 'Twelve Data (Forex MT5, Métaux, Indices)',
        categories: ['FOREX', 'METALS', 'OTHER'],
        status: instruments.length > 0 ? 'ONLINE' : 'DEGRADED',
        availableCount: instruments.length,
        latencyMs: Date.now() - startedMs,
        lastCheckedUtc: checkedUtc,
        supportedTimeframes: [...MARKET_TIMEFRAMES],
        note: `${instruments.length}/${allCandidates.length} instruments vérifiés en direct avec prix réel (les paires inaccessibles sont masquées).`,
        error: null,
      },
    };
  } catch (err) {
    return {
      instruments: [],
      health: {
        id: 'twelvedata',
        name: 'Twelve Data (Forex MT5, Métaux, Indices)',
        categories: ['FOREX', 'METALS', 'OTHER'],
        status: 'OFFLINE',
        availableCount: 0,
        latencyMs: Date.now() - startedMs,
        lastCheckedUtc: checkedUtc,
        supportedTimeframes: [...MARKET_TIMEFRAMES],
        note: 'Impossible de joindre Twelve Data — instruments masqués par sécurité.',
        error: err instanceof Error ? err.message : 'Erreur Twelve Data.',
      },
    };
  }
}

interface TwelveDataSeriesJson {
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

export async function fetchTwelveDataCandles(
  providerSymbol: string,
  timeframe: MarketTimeframe,
  apiKey: string,
  outputsize = 180,
): Promise<MarketCandleDto[]> {
  if (!apiKey) {
    throw new Error('TWELVEDATA_API_KEY non configurée.');
  }
  const permit = twelveDataQuota.acquire(1);
  if (!permit.allowed) {
    throw new Error(permit.reason ?? 'Quota Twelve Data atteint — réessayez dans quelques secondes.');
  }
  const url = new URL('https://api.twelvedata.com/time_series');
  url.searchParams.set('symbol', providerSymbol);
  url.searchParams.set('interval', TWELVEDATA_INTERVAL_MAP[timeframe]);
  url.searchParams.set('outputsize', String(outputsize));
  url.searchParams.set('timezone', 'UTC');
  url.searchParams.set('apikey', apiKey);

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  });
  if (res.status === 429) {
    const waitSec = twelveDataQuota.recordRateLimit(res.headers.get('retry-after'));
    throw new Error(`HTTP 429 Twelve Data — pause de ${waitSec}s.`);
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = (await res.json()) as TwelveDataSeriesJson;
  if (data.status === 'error' || !Array.isArray(data.values)) {
    if (twelveDataQuota.isRateLimitPayload(data.message, data.code)) {
      const waitSec = twelveDataQuota.recordRateLimit(null);
      throw new Error(`Quota Twelve Data épuisé — pause de ${waitSec}s.`);
    }
    throw new Error(data.message || `Erreur Twelve Data (${data.code ?? 'no values'}).`);
  }

  return data.values
    .map((v) => {
      const iso = v.datetime.includes('T') ? v.datetime : v.datetime.replace(' ', 'T');
      const ms = Date.parse(iso.endsWith('Z') ? iso : `${iso}Z`);
      return {
        timeSec: Math.floor(ms / 1000),
        timeUtc: Number.isFinite(ms) ? new Date(ms).toISOString() : v.datetime,
        open: Number.parseFloat(v.open),
        high: Number.parseFloat(v.high),
        low: Number.parseFloat(v.low),
        close: Number.parseFloat(v.close),
        volume: v.volume ? Number.parseFloat(v.volume) : 0,
      };
    })
    .filter((c) => Number.isFinite(c.timeSec) && c.timeSec > 0)
    .reverse();
}

interface FrankfurterLatestJson {
  base?: string;
  date?: string;
  rates?: Record<string, number>;
}

const FRANKFURTER_FX_PAIRS: Array<{ symbol: string; base: string; quote: string; name: string; dec: number }> = [
  { symbol: 'EURUSD', base: 'EUR', quote: 'USD', name: 'Euro / US Dollar (ECB D1)', dec: 5 },
  { symbol: 'EURGBP', base: 'EUR', quote: 'GBP', name: 'Euro / British Pound (ECB D1)', dec: 5 },
  { symbol: 'EURJPY', base: 'EUR', quote: 'JPY', name: 'Euro / Japanese Yen (ECB D1)', dec: 3 },
  { symbol: 'EURCHF', base: 'EUR', quote: 'CHF', name: 'Euro / Swiss Franc (ECB D1)', dec: 5 },
  { symbol: 'EURAUD', base: 'EUR', quote: 'AUD', name: 'Euro / Australian Dollar (ECB D1)', dec: 5 },
  { symbol: 'EURCAD', base: 'EUR', quote: 'CAD', name: 'Euro / Canadian Dollar (ECB D1)', dec: 5 },
];

export async function loadFrankfurterFallbackCatalog(): Promise<{
  instruments: MarketInstrumentDto[];
  health: MarketProviderHealthDto;
}> {
  const startedMs = Date.now();
  const checkedUtc = new Date(startedMs).toISOString();
  try {
    const data = await fetchJsonWithTimeout<FrankfurterLatestJson>(
      'https://api.frankfurter.app/latest?from=EUR&to=USD,GBP,JPY,CHF,AUD,CAD',
      8000,
    );
    const rates = data.rates ?? {};
    const instruments: MarketInstrumentDto[] = FRANKFURTER_FX_PAIRS.filter(
      (p) => typeof rates[p.quote] === 'number' && Number.isFinite(rates[p.quote]) && rates[p.quote] > 0,
    ).map((p) => ({
      symbol: p.symbol,
      providerSymbol: `${p.base}-${p.quote}`,
      displayName: p.name,
      category: 'FOREX',
      provider: 'frankfurter',
      baseAsset: p.base,
      quoteAsset: p.quote,
      decimals: p.dec,
      available: true,
      price: rates[p.quote],
      changePercent24h: null,
      volume24h: null,
      supportedTimeframes: ['D1'],
      dataTimestampUtc: data.date ? `${data.date}T16:00:00.000Z` : checkedUtc,
      delayed: true,
    }));

    return {
      instruments,
      health: {
        id: 'frankfurter',
        name: 'Frankfurter ECB FX (D1 uniquement)',
        categories: ['FOREX'],
        status: instruments.length > 0 ? 'DEGRADED' : 'OFFLINE',
        availableCount: instruments.length,
        latencyMs: Date.now() - startedMs,
        lastCheckedUtc: checkedUtc,
        supportedTimeframes: ['D1'],
        note: 'Taux de référence quotidiens BCE (pas d’intraday M1–H4 sans clé Twelve Data).',
        error: null,
      },
    };
  } catch (err) {
    return {
      instruments: [],
      health: {
        id: 'frankfurter',
        name: 'Frankfurter ECB FX (D1 uniquement)',
        categories: ['FOREX'],
        status: 'OFFLINE',
        availableCount: 0,
        latencyMs: Date.now() - startedMs,
        lastCheckedUtc: checkedUtc,
        supportedTimeframes: ['D1'],
        note: 'Fallback BCE inaccessible.',
        error: err instanceof Error ? err.message : 'Erreur Frankfurter.',
      },
    };
  }
}

export async function fetchFrankfurterDailyCandles(
  providerSymbol: string,
): Promise<MarketCandleDto[]> {
  const [base, quote] = providerSymbol.split('-');
  if (!base || !quote) throw new Error('Paire Frankfurter invalide.');
  const end = new Date();
  const start = new Date(end.getTime() - 180 * 24 * 60 * 60 * 1000);
  const startStr = start.toISOString().slice(0, 10);
  const endStr = end.toISOString().slice(0, 10);
  const url = `https://api.frankfurter.app/${startStr}..${endStr}?from=${encodeURIComponent(base)}&to=${encodeURIComponent(quote)}`;
  const data = await fetchJsonWithTimeout<{ rates?: Record<string, Record<string, number>> }>(url, 10_000);
  const entries = Object.entries(data.rates ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const candles: MarketCandleDto[] = [];
  let prevClose: number | null = null;
  for (const [dateStr, map] of entries) {
    const close = map[quote];
    if (!Number.isFinite(close) || close <= 0) continue;
    const open = prevClose ?? close;
    const high = Math.max(open, close);
    const low = Math.min(open, close);
    const ms = Date.parse(`${dateStr}T16:00:00.000Z`);
    candles.push({
      timeSec: Math.floor(ms / 1000),
      timeUtc: new Date(ms).toISOString(),
      open,
      high,
      low,
      close,
      volume: 0,
    });
    prevClose = close;
  }
  return candles;
}
