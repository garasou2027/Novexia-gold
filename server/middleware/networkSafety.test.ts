import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  apiNotFoundHandler,
  createCorsMiddleware,
  createHealthHandler,
  parseAllowedOrigins,
} from './networkSafety.ts';

function mockRes() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let body: unknown = null;
  let ended = false;
  return {
    headers,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    get ended() {
      return ended;
    },
    setHeader(k: string, v: string) {
      headers.set(k.toLowerCase(), v);
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      ended = true;
      return this;
    },
    end() {
      ended = true;
      return this;
    },
  };
}

describe('Backend network safety middleware', () => {
  it('parses strict CORS allowlist and never accepts wildcard *', () => {
    const allowed = parseAllowedOrigins('*, https://novexia-gold.web.app/, capacitor://localhost, invalid');
    assert.equal(allowed.has('https://novexia-gold.web.app'), true);
    assert.equal(allowed.has('capacitor://localhost'), true);
    assert.equal(allowed.has('*'), false);
    assert.equal(allowed.size, 2);
  });

  it('grants CORS headers only for explicitly allowlisted origins and answers OPTIONS preflight', () => {
    const mw = createCorsMiddleware('https://novexia-gold.web.app');
    const okRes = mockRes();
    let nextCalled = false;
    mw({ headers: { origin: 'https://novexia-gold.web.app' }, method: 'GET' } as never, okRes as never, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(okRes.headers.get('access-control-allow-origin'), 'https://novexia-gold.web.app');
    assert.equal(okRes.headers.get('access-control-allow-credentials'), 'true');

    const blockedRes = mockRes();
    mw({ headers: { origin: 'https://evil.example' }, method: 'GET' } as never, blockedRes as never, () => {});
    assert.equal(blockedRes.headers.get('access-control-allow-origin'), undefined);

    const optRes = mockRes();
    mw({ headers: { origin: 'https://novexia-gold.web.app' }, method: 'OPTIONS' } as never, optRes as never, () => {});
    assert.equal(optRes.statusCode, 204);
    assert.equal(optRes.ended, true);
  });

  it('returns secret-free JSON on /api/health and JSON 404 on unknown API routes', () => {
    const healthRes = mockRes();
    createHealthHandler(Date.now() - 5000)({} as never, healthRes as never);
    assert.equal(healthRes.statusCode, 200);
    const payload = healthRes.body as Record<string, unknown>;
    assert.equal(payload.ok, true);
    assert.equal(payload.status, 'ok');
    assert.equal('GEMINI_API_KEY' in payload, false);

    const nfRes = mockRes();
    apiNotFoundHandler({} as never, nfRes as never);
    assert.equal(nfRes.statusCode, 404);
    assert.equal((nfRes.body as Record<string, unknown>).error, 'API_NOT_FOUND');
  });
});
