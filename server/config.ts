import type { ProviderId } from '../src/xauusd/types.ts';

export interface ServerConfig {
  port: number;
  marketDataMode: 'twelvedata' | 'legacy';
  preferredProvider: 'auto' | Exclude<ProviderId, 'none'>;
  twelveDataApiKey: string;
  goldApiKey: string;
  alphaVantageApiKey: string;
  fredApiKey: string;
  finnhubApiKey: string;
  newsApiKey: string;
  internalApiToken: string;
  cacheTtlMs: number;
  delayedAfterSec: number;
  staleAfterSec: number;
  enableWs: boolean;
  wsMaxSymbols: number;
}

function readString(key: string): string {
  const raw = process.env[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function readPositiveInt(key: string, fallback: number): number {
  const raw = Number.parseInt(readString(key), 10);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export function loadServerConfig(): ServerConfig {
  const modeRaw = readString('MARKET_DATA_MODE').toLowerCase();
  const marketDataMode: ServerConfig['marketDataMode'] =
    modeRaw === 'legacy' ? 'legacy' : 'twelvedata';
  const pref = readString('XAUUSD_PROVIDER').toLowerCase();
  const preferredProvider: ServerConfig['preferredProvider'] =
    marketDataMode === 'twelvedata'
      ? 'twelvedata'
      : pref === 'twelvedata' || pref === 'goldapi' || pref === 'alphavantage'
        ? pref
        : 'auto';

  return {
    port: readPositiveInt('PORT', 3000),
    marketDataMode,
    preferredProvider,
    twelveDataApiKey: readString('TWELVEDATA_API_KEY'),
    goldApiKey: readString('GOLDAPI_API_KEY'),
    alphaVantageApiKey: readString('ALPHAVANTAGE_API_KEY'),
    fredApiKey: readString('FRED_API_KEY'),
    finnhubApiKey: readString('FINNHUB_API_KEY'),
    newsApiKey: readString('NEWSAPI_API_KEY'),
    internalApiToken: readString('XAUUSD_INTERNAL_API_TOKEN'),
    cacheTtlMs: readPositiveInt('XAUUSD_CACHE_TTL_MS', 15_000),
    delayedAfterSec: readPositiveInt('XAUUSD_DELAYED_AFTER_SEC', 120),
    staleAfterSec: readPositiveInt('XAUUSD_STALE_AFTER_SEC', 600),
    enableWs: readString('XAUUSD_ENABLE_WS').toLowerCase() === 'true',
    wsMaxSymbols: Math.min(13, readPositiveInt('TWELVEDATA_WS_MAX_SYMBOLS', 1)),
  };
}
