import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  NetworkRequestError,
  apiUrl,
  classifyFetchFailure,
  fetchWithRetry,
  isConnectivityError,
  isHtmlAuthGateResponse,
  isPreviewProxyUrl,
  normalizeApiBaseUrl,
  parseJsonResponseSafely,
  resolveApiBaseUrl,
} from './apiConfig.ts';

describe('Centralized API config & network resilience', () => {
  it('normalizes production HTTPS URLs and rejects insecure or malformed ones', () => {
    assert.equal(normalizeApiBaseUrl(''), '');
    assert.equal(normalizeApiBaseUrl('https://api.novexia-gold.example///'), 'https://api.novexia-gold.example');
    assert.equal(normalizeApiBaseUrl('https://api.novexia-gold.example/v1/?foo=bar#x'), 'https://api.novexia-gold.example/v1');
    assert.equal(normalizeApiBaseUrl('http://localhost:3000/'), 'http://localhost:3000');
    assert.equal(normalizeApiBaseUrl('http://api.novexia-gold.example'), '');
    assert.equal(normalizeApiBaseUrl('not-a-url'), '');
  });

  it('builds canonical API URLs for both same-origin and dedicated backend deployments', () => {
    assert.equal(apiUrl('/api/health', ''), '/api/health');
    assert.equal(apiUrl('api/health', ''), '/api/health');
    assert.equal(apiUrl('/api/saas/overview', 'https://api.novexia-gold.example'), 'https://api.novexia-gold.example/api/saas/overview');
    assert.equal(apiUrl('https://other.example/x', 'https://api.novexia-gold.example'), 'https://other.example/x');
  });

  it('flags AI Studio ephemeral preview URLs that cause Android cookie/DNS failures', () => {
    assert.equal(isPreviewProxyUrl('https://ais-pre-wztshrietvungzznsxywzf-21674051607.europe-west2.run.app/'), true);
    assert.equal(isPreviewProxyUrl('https://ais-dev-wztshrietvungzznsxywzf-21674051607.europe-west2.run.app'), true);
    assert.equal(isPreviewProxyUrl('https://novexia-gold.web.app'), false);
    assert.equal(isPreviewProxyUrl('https://novexia-api-xyz.europe-west2.run.app'), false);
    assert.equal(resolveApiBaseUrl('https://ais-pre-wztshrietvungzznsxywzf-21674051607.europe-west2.run.app'), '');
    assert.equal(resolveApiBaseUrl('https://ais-dev-wztshrietvungzznsxywzf-21674051607.europe-west2.run.app'), '');
    assert.equal(resolveApiBaseUrl('https://api.novexia-gold.example/'), 'https://api.novexia-gold.example');
  });

  it('classifies offline, timeout, and DNS/network failures cleanly', () => {
    const offline = classifyFetchFailure(new TypeError('Failed to fetch'), true);
    assert.equal(offline.kind, 'OFFLINE');
    assert.equal(isConnectivityError(offline), true);

    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    const timeout = classifyFetchFailure(abortErr, false);
    assert.equal(timeout.kind, 'TIMEOUT');
    assert.equal(isConnectivityError(timeout), true);

    const dns = classifyFetchFailure(new TypeError('Failed to fetch'), false);
    assert.equal(dns.kind, 'NETWORK_UNREACHABLE');
    assert.equal(dns.retryable, true);
  });

  it('detects AI Studio HTML cookie-check redirects and throws structured AUTH_GATE error', async () => {
    const html = '<html><head><title>302 Found</title><script src="/_aistudio-iframe.js"></script></head></html>';
    const res = new Response(html, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    assert.equal(isHtmlAuthGateResponse(res, html), true);
    await assert.rejects(
      () => parseJsonResponseSafely(res),
      (err: unknown) => err instanceof NetworkRequestError && err.kind === 'AUTH_GATE',
    );
  });

  it('retries transient GET failures with backoff but never retries POST mutations', async () => {
    let getAttempts = 0;
    const okRes = await fetchWithRetry(
      'https://api.novexia-gold.example/api/health',
      { method: 'GET' },
      {
        retries: 2,
        baseDelayMs: 5,
        fetchImpl: async () => {
          getAttempts += 1;
          if (getAttempts < 3) {
            return new Response('Bad Gateway', { status: 502 });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      },
    );
    assert.equal(getAttempts, 3);
    assert.equal(okRes.status, 200);

    let postAttempts = 0;
    await assert.rejects(
      () =>
        fetchWithRetry(
          'https://api.novexia-gold.example/api/saas/auth/login',
          { method: 'POST', body: '{}' },
          {
            retries: 3,
            baseDelayMs: 5,
            fetchImpl: async () => {
              postAttempts += 1;
              throw new TypeError('Failed to fetch');
            },
          },
        ),
      (err: unknown) => err instanceof NetworkRequestError && err.kind === 'NETWORK_UNREACHABLE',
    );
    assert.equal(postAttempts, 1);
  });
});
