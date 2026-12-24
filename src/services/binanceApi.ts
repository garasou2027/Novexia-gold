import { getAuthHeaders, notifySubscriptionBlocked } from './saasApi.ts';
import {
  apiUrl,
  classifyFetchFailure,
  fetchWithRetry,
  getFetchCredentials,
  NetworkRequestError,
  parseJsonResponseSafely,
} from '../config/apiConfig.ts';
import type {
  BinanceCatalogResponseDto,
  BinanceHealthDto,
  BinanceKlinesResponseDto,
  BinanceLiveKlineEvent,
  BinanceLiveStatusEvent,
  BinanceLiveTickEvent,
  BinanceSignalResultDto,
  BinanceTimeframe,
} from '../binance/types.ts';

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 18_000): Promise<T> {
  const fullUrl = apiUrl(url);
  let response: Response;
  try {
    response = await fetchWithRetry(
      fullUrl,
      {
        ...init,
        credentials: getFetchCredentials(),
        headers: {
          Accept: 'application/json',
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...getAuthHeaders(),
          ...(init?.headers ?? {}),
        },
      },
      { timeoutMs, retries: init?.method === 'POST' ? 0 : 1 },
    );
  } catch (err) {
    throw classifyFetchFailure(err);
  }

  const data = await parseJsonResponseSafely<
    T & {
      error?: string;
      message?: string;
      retryAfterSec?: number;
      subscriptionStatus?: string;
    }
  >(response);

  if (!response.ok) {
    if (response.status === 401) {
      throw new NetworkRequestError({
        kind: 'CLIENT_ERROR',
        status: 401,
        code: 'AUTH_REQUIRED',
        message:
          data.message ||
          'Connexion requise : veuillez vous connecter pour générer un signal multi-actifs.',
        retryable: false,
      });
    }
    if (response.status === 402) {
      notifySubscriptionBlocked(
        data.subscriptionStatus ?? 'EXPIRED',
        data.message ?? 'Tentatives quotidiennes épuisées.',
      );
      throw new NetworkRequestError({
        kind: 'CLIENT_ERROR',
        status: 402,
        code: 'NO_SIGNAL_CREDITS',
        message: data.message || 'Solde de tentatives quotidiennes épuisé.',
        retryable: false,
      });
    }
    if (response.status === 429) {
      throw new NetworkRequestError({
        kind: 'SERVER_ERROR',
        status: 429,
        code: data.error || 'RATE_LIMITED',
        message:
          data.message ||
          'Limite de requêtes atteinte — veuillez patienter quelques secondes.',
        retryable: false,
      });
    }
    throw new Error(data.message || data.error || `Erreur serveur (HTTP ${response.status}).`);
  }

  return data;
}

export interface BinanceStreamHandlers {
  onTick?: (ev: BinanceLiveTickEvent) => void;
  onKline?: (ev: BinanceLiveKlineEvent) => void;
  onStatus?: (ev: BinanceLiveStatusEvent) => void;
  onError?: () => void;
}

export const binanceApi = {
  getHealth(): Promise<BinanceHealthDto> {
    return fetchJson<BinanceHealthDto>('/api/binance/health', undefined, 10_000);
  },

  getCatalog(opts: {
    search?: string;
    showAll?: boolean;
    force?: boolean;
    limit?: number;
  } = {}): Promise<BinanceCatalogResponseDto> {
    const params = new URLSearchParams();
    if (opts.search && opts.search.trim()) params.set('search', opts.search.trim());
    if (opts.showAll) params.set('all', '1');
    if (opts.force) params.set('force', '1');
    if (opts.limit && opts.limit > 0) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return fetchJson<BinanceCatalogResponseDto>(
      `/api/binance/catalog${qs ? `?${qs}` : ''}`,
      undefined,
      20_000,
    );
  },

  getKlines(
    symbol: string,
    tf: BinanceTimeframe,
    limit = 250,
    force = false,
  ): Promise<BinanceKlinesResponseDto> {
    const params = new URLSearchParams({
      symbol,
      tf,
      limit: String(limit),
    });
    if (force) params.set('force', '1');
    return fetchJson<BinanceKlinesResponseDto>(
      `/api/binance/klines?${params.toString()}`,
      undefined,
      18_000,
    );
  },

  generateSignal(symbol: string, tf: BinanceTimeframe): Promise<BinanceSignalResultDto> {
    return fetchJson<BinanceSignalResultDto>(
      '/api/binance/signal',
      {
        method: 'POST',
        body: JSON.stringify({ symbol, tf }),
      },
      25_000,
    );
  },

  subscribeStream(
    symbol: string,
    tf: BinanceTimeframe,
    handlers: BinanceStreamHandlers,
  ): () => void {
    const params = new URLSearchParams({ symbol, tf });
    const url = apiUrl(`/api/binance/stream?${params.toString()}`);
    const source = new EventSource(url, { withCredentials: getFetchCredentials() === 'include' });

    const parseAndDispatch = <T>(raw: MessageEvent<string>, cb?: (ev: T) => void) => {
      if (!cb) return;
      try {
        cb(JSON.parse(raw.data) as T);
      } catch {
        // Ignore malformed SSE frame
      }
    };

    source.addEventListener('tick', (e) => {
      parseAndDispatch<BinanceLiveTickEvent>(e as MessageEvent<string>, handlers.onTick);
    });
    source.addEventListener('kline', (e) => {
      parseAndDispatch<BinanceLiveKlineEvent>(e as MessageEvent<string>, handlers.onKline);
    });
    source.addEventListener('status', (e) => {
      parseAndDispatch<BinanceLiveStatusEvent>(e as MessageEvent<string>, handlers.onStatus);
    });
    source.onerror = () => {
      handlers.onError?.();
    };

    return () => {
      source.close();
    };
  },
};
