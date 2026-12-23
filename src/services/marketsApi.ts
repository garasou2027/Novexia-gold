import { apiUrl, fetchWithRetry, parseJsonResponseSafely } from '../config/apiConfig.ts';
import type {
  MarketAnalysisResultDto,
  MarketCandlesResponseDto,
  MarketCatalogResponseDto,
  MarketProviderHealthDto,
  MarketTimeframe,
} from '../markets/types.ts';

async function marketsGet<T>(path: string, allowRetry = true): Promise<T> {
  const url = apiUrl(path);
  const res = allowRetry
    ? await fetchWithRetry(url, { method: 'GET', headers: { Accept: 'application/json' } })
    : await fetch(url, { method: 'GET', headers: { Accept: 'application/json' } });

  const body = await parseJsonResponseSafely<T & { message?: string; error?: string }>(res);
  if (!res.ok) {
    throw new Error(body?.message || body?.error || `HTTP ${res.status}`);
  }
  if (!body) {
    throw new Error('Réponse serveur vide ou invalide.');
  }
  return body;
}

export const marketsApi = {
  getCatalog(force = false): Promise<MarketCatalogResponseDto> {
    return marketsGet<MarketCatalogResponseDto>(`/api/markets/catalog${force ? '?force=1' : ''}`);
  },

  getHealth(force = false): Promise<{
    updatedAtUtc: string;
    totalAvailable: number;
    providers: MarketProviderHealthDto[];
  }> {
    return marketsGet(`/api/markets/health${force ? '?force=1' : ''}`);
  },

  getCandles(symbol: string, timeframe: MarketTimeframe): Promise<MarketCandlesResponseDto> {
    const q = new URLSearchParams({ symbol, tf: timeframe });
    return marketsGet<MarketCandlesResponseDto>(`/api/markets/candles?${q.toString()}`);
  },

  analyze(symbol: string, timeframe: MarketTimeframe): Promise<MarketAnalysisResultDto> {
    const q = new URLSearchParams({ symbol, tf: timeframe });
    return marketsGet<MarketAnalysisResultDto>(`/api/markets/analyze?${q.toString()}`, false);
  },
};
