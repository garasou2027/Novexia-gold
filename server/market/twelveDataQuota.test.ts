import assert from 'node:assert/strict';
import test from 'node:test';
import { TwelveDataQuotaGuard } from './twelveDataQuota.ts';

test('TwelveDataQuotaGuard enforces sliding-window credit cap and frees credits after window', () => {
  const guard = new TwelveDataQuotaGuard({ maxCreditsPerMinute: 3, windowMs: 60_000, defaultCooldownMs: 62_000 });
  const t0 = 1_000_000;

  assert.equal(guard.acquire(1, t0).allowed, true);
  assert.equal(guard.acquire(1, t0 + 1_000).allowed, true);
  assert.equal(guard.acquire(1, t0 + 2_000).allowed, true);

  const blocked = guard.acquire(1, t0 + 3_000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 57);
  assert.match(blocked.reason ?? '', /3\/3/);

  const snap = guard.getSnapshot(t0 + 3_000);
  assert.equal(snap.creditsUsedInWindow, 3);
  assert.equal(snap.maxCreditsPerMinute, 3);
  assert.equal(snap.cooldownActive, false);

  // After oldest credit expires, one slot reopens
  assert.equal(guard.acquire(1, t0 + 60_001).allowed, true);
});

test('TwelveDataQuotaGuard honors HTTP 429 Retry-After header and blocks calls during cooldown', () => {
  const guard = new TwelveDataQuotaGuard({ maxCreditsPerMinute: 8, windowMs: 60_000, defaultCooldownMs: 62_000 });
  const t0 = 2_000_000;

  const waitSec = guard.recordRateLimit('45', t0);
  assert.equal(waitSec, 45);

  const during = guard.check(1, t0 + 10_000);
  assert.equal(during.allowed, false);
  assert.equal(during.retryAfterSec, 35);
  assert.match(during.reason ?? '', /HTTP 429/);

  const snap = guard.getSnapshot(t0 + 10_000);
  assert.equal(snap.cooldownActive, true);
  assert.equal(snap.totalRateLimitHits, 1);
  assert.ok(snap.last429AtUtc);

  const after = guard.check(1, t0 + 46_000);
  assert.equal(after.allowed, true);
});

test('TwelveDataQuotaGuard clamps absurd Retry-After values and uses default cooldown when missing', () => {
  const guard = new TwelveDataQuotaGuard({ maxCreditsPerMinute: 6, windowMs: 60_000, defaultCooldownMs: 62_000 });
  const t0 = 3_000_000;

  assert.equal(guard.recordRateLimit(null, t0), 62);
  assert.equal(guard.recordRateLimit('9999', t0 + 100), 300);
  assert.equal(guard.recordRateLimit('2', t0 + 200), 300); // never shrinks active cooldown
});

test('TwelveDataQuotaGuard detects Twelve Data JSON rate-limit payloads', () => {
  const guard = new TwelveDataQuotaGuard();
  assert.equal(guard.isRateLimitPayload(undefined, 429), true);
  assert.equal(guard.isRateLimitPayload('You have run out of API credits for the current minute.', 400), true);
  assert.equal(guard.isRateLimitPayload('Too many requests', undefined), true);
  assert.equal(guard.isRateLimitPayload('Symbol not found', 404), false);
});
