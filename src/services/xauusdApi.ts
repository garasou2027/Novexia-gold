import { getAuthHeaders, notifySubscriptionBlocked } from './saasApi.ts';
import {
  apiUrl,
  classifyFetchFailure,
  fetchWithRetry,
  getFetchCredentials,
  parseJsonResponseSafely,
} from '../config/apiConfig.ts';
import type {
  ApiCandlesResponse,
  ApiHistoryResponse,
  ApiNewsResponse,
  ApiPriceResponse,
  ApiStatusResponse,
  OhlcCandle,
  Timeframe,
} from '../xauusd/types.ts';
import type {
  AiAnalysisExplanation,
  AnalysisProgressStep,
  BacktestReport,
  ChartOverlaysResponse,
  SignalHistoryStats,
  SignalTrackingStatus,
  TrackedSignalRecord,
  XauusdAnalysisResult,
} from '../xauusd/analysisTypes.ts';

export interface ConnectionTestResult {
  testedAtUtc: string;
  testedAtAlgiers: string;
  latencyMs: number;
  status: string;
  quoteCheck: {
    ok: boolean;
    status: string;
    message: string;
  };
  candleCheck: {
    ok: boolean;
    count: number;
    status: string;
    message: string;
  };
}

export interface CachedCandleSnapshot {
  timeframe: Timeframe;
  savedAtUtc: string;
  savedAtAlgiers: string;
  candles: OhlcCandle[];
}

const CANDLE_CACHE_PREFIX = 'novexia_last_valid_candles_';

export function saveLastValidCandles(
  timeframe: Timeframe,
  candles: OhlcCandle[],
  savedAtUtc: string,
  savedAtAlgiers: string,
): void {
  if (candles.length === 0) return;
  try {
    const payload: CachedCandleSnapshot = {
      timeframe,
      savedAtUtc,
      savedAtAlgiers,
      candles: candles.slice(-200),
    };
    localStorage.setItem(`${CANDLE_CACHE_PREFIX}${timeframe}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadLastValidCandles(timeframe: Timeframe): CachedCandleSnapshot | null {
  try {
    const raw = localStorage.getItem(`${CANDLE_CACHE_PREFIX}${timeframe}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedCandleSnapshot;
    if (!Array.isArray(parsed.candles) || parsed.candles.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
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
          ...getAuthHeaders(),
          ...(init?.headers ?? {}),
        },
      },
      { timeoutMs: url.includes('/ai-explain') ? 25_000 : 16_000, retries: 2 },
    );
  } catch (err) {
    throw classifyFetchFailure(err);
  }
  const data = await parseJsonResponseSafely<
    T & {
      error?: string;
      message?: string;
      subscriptionStatus?: string;
    }
  >(response);
  if (!response.ok) {
    if (response.status === 402) {
      notifySubscriptionBlocked(
        data.subscriptionStatus ?? 'EXPIRED',
        data.message ?? 'Tentatives quotidiennes épuisées.',
      );
    }
    throw new Error(data.message || data.error || `Erreur serveur (HTTP ${response.status}).`);
  }
  return data;
}

export const xauusdApi = {
  getStatus(): Promise<ApiStatusResponse> {
    return fetchJson<ApiStatusResponse>('/api/xauusd/status');
  },

  getPrice(forceRefresh = false): Promise<ApiPriceResponse> {
    const query = forceRefresh ? '?refresh=1' : '';
    return fetchJson<ApiPriceResponse>(`/api/xauusd/price${query}`);
  },

  getCandles(timeframe: Timeframe, limit = 120, forceRefresh = false): Promise<ApiCandlesResponse> {
    const params = new URLSearchParams({
      timeframe,
      limit: String(limit),
    });
    if (forceRefresh) params.set('refresh', '1');
    return fetchJson<ApiCandlesResponse>(`/api/xauusd/candles?${params.toString()}`);
  },

  getChartOverlays(timeframe: Timeframe, limit = 120): Promise<ChartOverlaysResponse> {
    const params = new URLSearchParams({ timeframe, limit: String(limit) });
    return fetchJson<ChartOverlaysResponse>(`/api/xauusd/chart-overlays?${params.toString()}`);
  },

  getHistory(limit = 50): Promise<ApiHistoryResponse> {
    return fetchJson<ApiHistoryResponse>(`/api/xauusd/history?limit=${limit}`);
  },

  getNews(forceRefresh = false): Promise<ApiNewsResponse> {
    const query = forceRefresh ? '?refresh=1' : '';
    return fetchJson<ApiNewsResponse>(`/api/xauusd/news${query}`);
  },

  getAnalysis(timeframe: Timeframe, includeAi = false): Promise<XauusdAnalysisResult> {
    const params = new URLSearchParams({
      timeframe,
      includeAi: includeAi ? '1' : '0',
    });
    return fetchJson<XauusdAnalysisResult>(`/api/xauusd/analysis?${params.toString()}`);
  },

  streamAnalysis(
    options: {
      timeframe: Timeframe;
      includeAi: boolean;
      minConfluence: number;
      minRiskReward: number;
      newsBlackoutMin: number;
    },
    callbacks: {
      onStep: (step: AnalysisProgressStep) => void;
      onResult: (result: XauusdAnalysisResult) => void;
      onError: (message: string) => void;
    },
  ): () => void {
    const params = new URLSearchParams({
      timeframe: options.timeframe,
      includeAi: options.includeAi ? '1' : '0',
      minConfluence: String(options.minConfluence),
      minRiskReward: String(options.minRiskReward),
      newsBlackoutMin: String(options.newsBlackoutMin),
    });
    const es = new EventSource(apiUrl(`/api/xauusd/analyze-stream?${params.toString()}`));
    let finished = false;

    es.addEventListener('step', (e) => {
      try {
        callbacks.onStep(JSON.parse((e as MessageEvent).data) as AnalysisProgressStep);
      } catch {
        // Ignore malformed SSE chunk
      }
    });
    es.addEventListener('result', (e) => {
      finished = true;
      try {
        callbacks.onResult(JSON.parse((e as MessageEvent).data) as XauusdAnalysisResult);
      } catch {
        callbacks.onError('Réponse d’analyse invalide.');
      } finally {
        es.close();
      }
    });
    es.addEventListener('error', (e) => {
      if (finished) return;
      finished = true;
      try {
        const msg = (e as MessageEvent).data ? JSON.parse((e as MessageEvent).data).message : undefined;
        callbacks.onError(msg || 'Connexion SSE interrompue pendant l’analyse.');
      } catch {
        callbacks.onError('Connexion SSE interrompue pendant l’analyse.');
      } finally {
        es.close();
      }
    });

    return () => {
      finished = true;
      es.close();
    };
  },

  requestAiExplanation(timeframe: Timeframe): Promise<{
    snapshotId: string;
    direction: string;
    data_status: string;
    ai_explanation: AiAnalysisExplanation;
  }> {
    return fetchJson('/api/xauusd/ai-explain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeframe }),
    });
  },

  getBacktest(
    timeframe: Timeframe,
    params: { spread: number; slippage: number; commission: number; latencyBars: number },
  ): Promise<BacktestReport> {
    const qs = new URLSearchParams({
      timeframe,
      spread: String(params.spread),
      slippage: String(params.slippage),
      commission: String(params.commission),
      latencyBars: String(params.latencyBars),
    });
    return fetchJson<BacktestReport>(`/api/xauusd/backtest?${qs.toString()}`);
  },

  getSignalsHistory(limit = 50): Promise<{
    instrument: string;
    records: TrackedSignalRecord[];
    stats: SignalHistoryStats;
  }> {
    return fetchJson(`/api/xauusd/signals-history?limit=${limit}`);
  },

  updateSignalStatus(
    snapshotId: string,
    status: SignalTrackingStatus,
    note = '',
  ): Promise<TrackedSignalRecord> {
    return fetchJson<TrackedSignalRecord>(`/api/xauusd/signals-history/${encodeURIComponent(snapshotId)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, note }),
    });
  },

  getSnapshots(limit = 20): Promise<{
    instrument: string;
    total: number;
    snapshots: XauusdAnalysisResult[];
  }> {
    return fetchJson(`/api/xauusd/snapshots?limit=${limit}`);
  },

  testConnection(): Promise<ConnectionTestResult> {
    return fetchJson<ConnectionTestResult>('/api/xauusd/test-connection', {
      method: 'POST',
    });
  },

  async verifySymbolRejection(symbol = 'EURUSD'): Promise<{
    httpStatus: number;
    rejected: boolean;
    message: string;
  }> {
    const params = new URLSearchParams({ symbol });
    const response = await fetchWithRetry(
      apiUrl(`/api/xauusd/price?${params.toString()}`),
      {
        credentials: getFetchCredentials(),
        headers: { Accept: 'application/json' },
      },
      { timeoutMs: 10_000, retries: 0 },
    );
    const body = await parseJsonResponseSafely<{ error?: string }>(response);
    return {
      httpStatus: response.status,
      rejected: response.status === 400,
      message: body.error ?? 'Unexpectedly accepted unauthorized symbol.',
    };
  },
};
