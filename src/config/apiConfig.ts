/**
 * Centralized API & backend URL configuration for NOVEXIA GOLD IA.
 *
 * Single source of truth for all frontend REST and SSE requests.
 * - On the same-origin web deployment, VITE_API_BASE_URL is empty and requests
 *   resolve relative to the current origin (`/api/...`).
 * - For Android WebView / Capacitor builds targeting a dedicated production
 *   Cloud Run / custom HTTPS backend, set VITE_API_BASE_URL at build time
 *   (never hardcode ais-dev- / ais-pre- preview URLs for production clients).
 */

export type NetworkErrorKind =
  | 'OFFLINE'
  | 'TIMEOUT'
  | 'AUTH_GATE'
  | 'NETWORK_UNREACHABLE'
  | 'SERVER_ERROR'
  | 'CLIENT_ERROR';

export class NetworkRequestError extends Error {
  readonly kind: NetworkErrorKind;
  readonly status: number | null;
  readonly code: string;
  readonly retryable: boolean;
  readonly userFriendly: boolean;

  constructor(options: {
    kind: NetworkErrorKind;
    message: string;
    status?: number | null;
    code?: string;
    retryable?: boolean;
  }) {
    super(options.message);
    this.name = 'NetworkRequestError';
    this.kind = options.kind;
    this.status = options.status ?? null;
    this.code = options.code ?? options.kind;
    this.retryable =
      options.retryable ??
      (options.kind === 'TIMEOUT' ||
        options.kind === 'NETWORK_UNREACHABLE' ||
        options.kind === 'SERVER_ERROR');
    this.userFriendly = true;
  }
}

const PREVIEW_HOST_PATTERNS: readonly RegExp[] = [
  /^ais-dev-[a-z0-9-]+\.[a-z0-9.-]+\.run\.app$/i,
  /^ais-pre-[a-z0-9-]+\.[a-z0-9.-]+\.run\.app$/i,
];

function isLocalhostHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

/**
 * Returns true if the URL points to an AI Studio ephemeral preview/dev proxy
 * (`ais-pre-...` / `ais-dev-...`) which enforces a cookie-check redirect and is
 * NOT suitable as a standalone public backend for Android clients.
 */
export function isPreviewProxyUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return PREVIEW_HOST_PATTERNS.some((re) => re.test(parsed.hostname));
  } catch {
    return false;
  }
}

/**
 * Normalizes a configured API base URL (strips trailing slashes, validates scheme).
 * Rejects insecure `http://` for non-localhost hosts and strips query/hash fragments.
 */
export function normalizeApiBaseUrl(raw: string | undefined | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalhostHost(parsed.hostname))) {
      return '';
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

export function resolveApiBaseUrl(raw: string | undefined | null): string {
  const normalized = normalizeApiBaseUrl(raw);
  // Ephemeral AI Studio proxy URLs (ais-dev- / ais-pre-) enforce cookie-check redirects
  // that break CORS preflight and prevent the app from booting when cross-origin.
  if (!normalized || isPreviewProxyUrl(normalized)) {
    return '';
  }
  return normalized;
}

function readConfiguredBaseUrl(): string {
  try {
    // Works safely in Vite browser builds and Node test runners
    const metaEnv = (import.meta as unknown as { env?: Record<string, unknown> })?.env;
    const raw = typeof metaEnv?.VITE_API_BASE_URL === 'string' ? metaEnv.VITE_API_BASE_URL : '';
    return resolveApiBaseUrl(raw);
  } catch {
    return '';
  }
}

export const API_BASE_URL: string = readConfiguredBaseUrl();

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

export function isCrossOriginApi(baseUrl: string = API_BASE_URL): boolean {
  if (!baseUrl) return false;
  if (typeof window === 'undefined' || !window.location?.origin) return true;
  try {
    return new URL(baseUrl).origin !== window.location.origin;
  } catch {
    return false;
  }
}

export function getFetchCredentials(baseUrl: string = API_BASE_URL): RequestCredentials {
  return isCrossOriginApi(baseUrl) ? 'include' : 'same-origin';
}

/**
 * Builds the canonical URL for any backend API or SSE endpoint.
 */
export function apiUrl(path: string, baseUrl: string = API_BASE_URL): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return baseUrl ? `${baseUrl}${normalizedPath}` : normalizedPath;
}

export const API_ENDPOINTS = {
  health: '/api/health',
  overview: '/api/saas/overview',
  adminBackup: '/api/saas/admin/backup',
  xauusdStream: '/api/xauusd/stream',
  xauusdAnalyzeStream: '/api/xauusd/analyze-stream',
} as const;

export function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Detects AI Studio's nginx `/__cookie_check.html` redirect or generic HTML
 * proxy responses where a JSON API response was expected.
 */
export function isHtmlAuthGateResponse(response: Response, bodyText: string): boolean {
  const ct = (response.headers.get('content-type') ?? '').toLowerCase();
  const finalUrl = (response.url ?? '').toLowerCase();
  if (finalUrl.includes('__cookie_check.html')) return true;
  if (ct.includes('text/html')) {
    const sample = bodyText.slice(0, 600).toLowerCase();
    if (
      sample.includes('_aistudio-iframe') ||
      sample.includes('__cookie_check') ||
      sample.includes('<html') ||
      sample.includes('<!doctype html')
    ) {
      return true;
    }
  }
  return false;
}

export function classifyFetchFailure(error: unknown, offlineNow = isBrowserOffline()): NetworkRequestError {
  if (error instanceof NetworkRequestError) return error;
  if (offlineNow) {
    return new NetworkRequestError({
      kind: 'OFFLINE',
      code: 'OFFLINE',
      message: 'Aucune connexion Internet détectée.',
      retryable: true,
    });
  }
  const name = error instanceof Error ? error.name : '';
  if (name === 'AbortError' || name === 'TimeoutError') {
    return new NetworkRequestError({
      kind: 'TIMEOUT',
      code: 'TIMEOUT',
      message: 'Le serveur met trop de temps à répondre.',
      retryable: true,
    });
  }
  return new NetworkRequestError({
    kind: 'NETWORK_UNREACHABLE',
    code: 'NETWORK_UNREACHABLE',
    message: 'Impossible de joindre le serveur NOVEXIA pour le moment.',
    retryable: true,
  });
}

export function isConnectivityError(error: unknown): error is NetworkRequestError {
  if (!(error instanceof NetworkRequestError)) return false;
  return (
    error.kind === 'OFFLINE' ||
    error.kind === 'TIMEOUT' ||
    error.kind === 'AUTH_GATE' ||
    error.kind === 'NETWORK_UNREACHABLE' ||
    error.kind === 'SERVER_ERROR'
  );
}

export interface RetryFetchOptions {
  timeoutMs?: number;
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  fetchImpl?: typeof fetch;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isIdempotentMethod(method: string | undefined): boolean {
  const m = (method ?? 'GET').toUpperCase();
  return m === 'GET' || m === 'HEAD';
}

/**
 * Resilient fetch wrapper with per-request timeout and bounded exponential
 * backoff ONLY for idempotent requests (GET/HEAD) and transient failures.
 * Mutations (POST/PUT/DELETE/PATCH) are never auto-retried to avoid duplicate
 * account/payment side effects.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: RetryFetchOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRetries = isIdempotentMethod(init.method) ? (options.retries ?? 2) : 0;
  const baseDelayMs = options.baseDelayMs ?? 600;
  const maxDelayMs = options.maxDelayMs ?? 4_000;

  let lastError: NetworkRequestError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (isBrowserOffline()) {
      throw new NetworkRequestError({
        kind: 'OFFLINE',
        code: 'OFFLINE',
        message: 'Aucune connexion Internet détectée.',
        retryable: true,
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const parentSignal = init.signal;
    const onParentAbort = () => controller.abort();
    if (parentSignal) {
      if (parentSignal.aborted) {
        clearTimeout(timer);
        throw new NetworkRequestError({
          kind: 'TIMEOUT',
          code: 'ABORTED',
          message: 'Requête annulée.',
          retryable: false,
        });
      }
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }

    try {
      const response = await fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);

      // Retry transient 502/503/504 gateway errors on GET/HEAD only
      if (
        attempt < maxRetries &&
        (response.status === 502 || response.status === 503 || response.status === 504)
      ) {
        const delay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
        await sleep(delay);
        continue;
      }

      return response;
    } catch (err) {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
      lastError = classifyFetchFailure(err);
      if (attempt < maxRetries && lastError.retryable && lastError.kind !== 'OFFLINE') {
        const delay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
        await sleep(delay);
        continue;
      }
      throw lastError;
    }
  }

  throw (
    lastError ??
    new NetworkRequestError({
      kind: 'NETWORK_UNREACHABLE',
      code: 'NETWORK_UNREACHABLE',
      message: 'Impossible de joindre le serveur NOVEXIA pour le moment.',
      retryable: true,
    })
  );
}

/**
 * Safely parses a JSON response body, converting AI Studio HTML cookie gates
 * and upstream 5xx HTML pages into structured NetworkRequestError instances.
 */
export async function parseJsonResponseSafely<T>(response: Response): Promise<T> {
  const rawText = await response.text().catch(() => '');
  if (!rawText) {
    if (response.status >= 500) {
      throw new NetworkRequestError({
        kind: 'SERVER_ERROR',
        status: response.status,
        code: `HTTP_${response.status}`,
        message: 'Le serveur rencontre une erreur temporaire.',
        retryable: true,
      });
    }
    return {} as T;
  }

  if (isHtmlAuthGateResponse(response, rawText)) {
    throw new NetworkRequestError({
      kind: response.status >= 500 ? 'SERVER_ERROR' : 'AUTH_GATE',
      status: response.status,
      code: response.status >= 500 ? `HTTP_${response.status}` : 'PREVIEW_AUTH_GATE',
      message:
        response.status >= 500
          ? 'Le serveur est temporairement indisponible.'
          : 'Cette adresse de serveur nécessite une passerelle navigateur (URL de préproduction).',
      retryable: response.status >= 500,
    });
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    if (response.status >= 500) {
      throw new NetworkRequestError({
        kind: 'SERVER_ERROR',
        status: response.status,
        code: `HTTP_${response.status}`,
        message: 'Le serveur rencontre une erreur temporaire.',
        retryable: true,
      });
    }
    throw new NetworkRequestError({
      kind: 'SERVER_ERROR',
      status: response.status,
      code: 'INVALID_JSON',
      message: 'Réponse serveur inattendue.',
      retryable: false,
    });
  }
}

export interface BackendHealthResult {
  ok: boolean;
  latencyMs: number;
  errorKind: NetworkErrorKind | null;
  status: string;
}

/**
 * Lightweight backend probe used by auto-reconnection and diagnostics.
 */
export async function checkBackendHealth(timeoutMs = 6_000): Promise<BackendHealthResult> {
  const startedAt = Date.now();
  try {
    const response = await fetchWithRetry(
      apiUrl(API_ENDPOINTS.health),
      {
        method: 'GET',
        credentials: getFetchCredentials(),
        headers: { Accept: 'application/json' },
      },
      { timeoutMs, retries: 0 },
    );
    const data = await parseJsonResponseSafely<{ ok?: boolean; status?: string }>(response);
    const latencyMs = Date.now() - startedAt;
    if (!response.ok || !data.ok) {
      return {
        ok: false,
        latencyMs,
        errorKind: response.status >= 500 ? 'SERVER_ERROR' : 'CLIENT_ERROR',
        status: `HTTP_${response.status}`,
      };
    }
    return {
      ok: true,
      latencyMs,
      errorKind: null,
      status: data.status ?? 'ok',
    };
  } catch (err) {
    const netErr = classifyFetchFailure(err);
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      errorKind: netErr.kind,
      status: netErr.code,
    };
  }
}
