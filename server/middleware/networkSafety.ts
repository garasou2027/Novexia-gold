import type { NextFunction, Request, Response } from 'express';

const DEFAULT_ALLOWED_HEADERS = 'Authorization, Content-Type, Accept, X-Requested-With, X-Apk-Filename, X-Apk-Version, X-Apk-Updated-At, X-Apk-Changelog, X-Apk-Enabled';
const DEFAULT_ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';

export function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'capacitor:') {
        set.add(`${parsed.protocol}//${parsed.host}`.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entries
    }
  }
  return set;
}

/**
 * Strict CORS middleware for optional cross-origin Android WebView / Capacitor
 * deployments pointing at a dedicated Cloud Run HTTPS API domain.
 * Never combines wildcard `*` with `Access-Control-Allow-Credentials: true`.
 */
export function createCorsMiddleware(allowedOriginsEnv = process.env.ALLOWED_ORIGINS) {
  const allowed = parseAllowedOrigins(allowedOriginsEnv);

  return (req: Request, res: Response, next: NextFunction): void => {
    const originHeader = req.headers.origin;
    if (typeof originHeader === 'string' && originHeader.trim()) {
      const normalizedOrigin = originHeader.trim().replace(/\/+$/, '').toLowerCase();
      if (allowed.has(normalizedOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', originHeader.trim());
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', DEFAULT_ALLOWED_HEADERS);
        res.setHeader('Access-Control-Allow-Methods', DEFAULT_ALLOWED_METHODS);
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}

/**
 * Lightweight, secret-free health endpoint for Cloud Run readiness probes,
 * Android WebView connectivity checks, and automatic client reconnection.
 */
export function createHealthHandler(startedAtMs = Date.now()) {
  return (_req: Request, res: Response): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).json({
      ok: true,
      service: 'novexia-gold-ia',
      status: 'ok',
      timestampUtc: new Date().toISOString(),
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      capabilities: {
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
        smtpConfigured: Boolean(process.env.SMTP_HOST?.trim()),
        marketDataConfigured: Boolean(
          process.env.TWELVEDATA_API_KEY?.trim() ||
            process.env.GOLDAPI_API_KEY?.trim() ||
            process.env.ALPHAVANTAGE_API_KEY?.trim(),
        ),
      },
    });
  };
}

/**
 * Returns structured JSON 404 for unknown `/api/*` paths instead of falling
 * through to the SPA `index.html`.
 */
export function apiNotFoundHandler(_req: Request, res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).json({
    error: 'API_NOT_FOUND',
    message: 'Route API introuvable.',
  });
}

/**
 * Express JSON error middleware so unexpected server exceptions never leak
 * raw HTML stack traces to Android WebView clients.
 */
export function apiErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (req.path.startsWith('/api')) {
    console.error('[api-error]', err instanceof Error ? err.message : String(err));
    res.setHeader('Cache-Control', 'no-store');
    res.status(500).json({
      error: 'INTERNAL_SERVER_ERROR',
      message: 'Le serveur a rencontré une erreur temporaire. Veuillez réessayer.',
    });
    return;
  }
  next(err);
}
