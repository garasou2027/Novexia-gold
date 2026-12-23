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
    if (response.status === 401) {
      throw new NetworkRequestError({
        kind: 'CLIENT_ERROR',
        status: 401,
        code: 'AUTH_REQUIRED',
        message:
          data.message ||
          'Connexion requise : veuillez vous connecter ou vous reconnecter pour accéder aux données XAUUSD.',
        retryable: false,
      });
    }
    if (response.status === 402) {
      notifySubscriptionBlocked(
        data.subscriptionStatus ?? 'EXPIRED',
        data.message ?? 'Tentatives quotidiennes épuisées.',
      );
    }
    if (response.status === 429) {
      throw new NetworkRequestError({
        kind: 'SERVER_ERROR',
        status: 429,
        code: 'RATE_LIMITED',
        message:
          data.message ||
          data.error ||
          'Limite de requêtes atteinte — nouvelle tentative automatique dans quelques secondes.',
        retryable: false,
      });
    }
    throw new Error(data.message || data.error || `Erreur serveur (HTTP ${response.status}).`);
  }
  return data;
}

export interface ParsedSseEvent {
  event: string;
  data: string;
}

/**
 * Pure SSE frame parser handling LF/CRLF, comment keep-alives (`: keepalive`),
 * split network chunks, and multi-line `data:` payloads.
 */
export function parseSseBlocks(buffer: string): {
  events: ParsedSseEvent[];
  rest: string;
} {
  const normalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: ParsedSseEvent[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const rawLine of block.split('\n')) {
      if (rawLine.startsWith(':')) continue; // keep-alive comment
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim() || 'message';
      } else if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      events.push({ event: eventName, data: dataLines.join('\n') });
    }
  }

  return { events, rest };
}

let activeAnalysisStreamCount = 0;

function streamAnalysisFetch(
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
  if (activeAnalysisStreamCount > 0) {
    callbacks.onError('Une analyse XAUUSD est déjà en cours. Veuillez patienter avant de relancer.');
    return () => {};
  }

  const params = new URLSearchParams({
    timeframe: options.timeframe,
    includeAi: options.includeAi ? '1' : '0',
    minConfluence: String(options.minConfluence),
    minRiskReward: String(options.minRiskReward),
    newsBlackoutMin: String(options.newsBlackoutMin),
  });
  const url = apiUrl(`/api/xauusd/analyze-stream?${params.toString()}`);

  const controller = new AbortController();
  let cancelled = false;
  let finished = false;
  let receivedProgress = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  activeAnalysisStreamCount += 1;

  const releaseSlot = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (!finished) {
      finished = true;
      activeAnalysisStreamCount = Math.max(0, activeAnalysisStreamCount - 1);
    }
  };

  const resetIdleWatchdog = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!finished && !cancelled) {
        controller.abort();
      }
    }, 45_000);
  };

  const runAttempt = async (attempt: number): Promise<void> => {
    if (cancelled || finished) return;
    resetIdleWatchdog();
    try {
      const response = await fetch(url, {
        method: 'GET',
        credentials: getFetchCredentials(),
        signal: controller.signal,
        headers: {
          Accept: 'text/event-stream',
          ...getAuthHeaders(),
        },
      });

      if (!response.ok) {
        const body = await parseJsonResponseSafely<{
          error?: string;
          message?: string;
          subscriptionStatus?: string;
        }>(response);
        releaseSlot();
        if (response.status === 401) {
          callbacks.onError(
            body.message || 'Connexion requise : veuillez vous reconnecter pour lancer une analyse.',
          );
          return;
        }
        if (response.status === 402) {
          notifySubscriptionBlocked(
            body.subscriptionStatus ?? 'EXPIRED',
            body.message ?? 'Solde de tentatives épuisé.',
          );
          callbacks.onError(body.message || 'Solde de tentatives épuisé.');
          return;
        }
        if (response.status === 409) {
          callbacks.onError(
            body.message || 'Une génération de signal est déjà en cours pour votre compte.',
          );
          return;
        }
        if (response.status === 429) {
          callbacks.onError(
            body.message || body.error || 'Quota temporairement atteint — réessayez dans quelques secondes.',
          );
          return;
        }
        callbacks.onError(body.message || body.error || `Erreur serveur (HTTP ${response.status}).`);
        return;
      }

      if (!response.body) {
        throw new Error('Flux SSE vide reçu depuis le serveur.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!cancelled && !finished) {
        const { value, done } = await reader.read();
        if (done) break;
        resetIdleWatchdog();
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSseBlocks(buffer);
        buffer = parsed.rest;

        for (const ev of parsed.events) {
          if (ev.event === 'step') {
            receivedProgress = true;
            try {
              callbacks.onStep(JSON.parse(ev.data) as AnalysisProgressStep);
            } catch {
              // Ignore malformed progress chunk
            }
          } else if (ev.event === 'result') {
            try {
              const result = JSON.parse(ev.data) as XauusdAnalysisResult;
              releaseSlot();
              callbacks.onResult(result);
            } catch {
              releaseSlot();
              callbacks.onError('Réponse d’analyse invalide reçue du serveur.');
            }
            return;
          } else if (ev.event === 'error') {
            let errMsg = 'Erreur interne du pipeline d’analyse XAUUSD.';
            try {
              const errData = JSON.parse(ev.data) as { message?: string };
              if (errData.message) errMsg = errData.message;
            } catch {
              // Keep fallback message
            }
            releaseSlot();
            callbacks.onError(errMsg);
            return;
          }
        }
      }

      if (!cancelled && !finished) {
        throw new Error('Connexion SSE interrompue avant la fin de l’analyse.');
      }
    } catch (err) {
      if (cancelled || finished) return;
      // Controlled single retry ONLY if failure happened before step 1 started (prevents double credit usage!)
      if (attempt === 0 && !receivedProgress) {
        await new Promise((r) => setTimeout(r, 1_500));
        if (!cancelled && !finished) {
          await runAttempt(1);
          return;
        }
      }
      releaseSlot();
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Délai d’attente SSE dépassé (45s) — veuillez réessayer.'
          : err instanceof Error
            ? err.message
            : 'Connexion SSE interrompue pendant l’analyse.';
      callbacks.onError(msg);
    }
  };

  void runAttempt(0);

  return () => {
    cancelled = true;
    releaseSlot();
    try {
      controller.abort();
    } catch {
      // Ignore abort errors
    }
  };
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

  streamAnalysis: streamAnalysisFetch,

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
