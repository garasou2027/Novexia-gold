import assert from 'node:assert/strict';
import test from 'node:test';
import { computeReconnectDelayMs, MarketWebSocketManager, WS_STABLE_RESET_MS } from './wsManager.ts';

test('WS_STABLE_RESET_MS enforces stability window before resetting reconnect backoff', () => {
  assert.equal(WS_STABLE_RESET_MS, 20_000);
});

test('computeReconnectDelayMs applies progressive bounded backoff (2s -> 60s)', () => {
  assert.equal(computeReconnectDelayMs(0), 2_000);
  assert.equal(computeReconnectDelayMs(1), 2_000);
  assert.equal(computeReconnectDelayMs(2), 4_000);
  assert.equal(computeReconnectDelayMs(3), 8_000);
  assert.equal(computeReconnectDelayMs(4), 16_000);
  assert.equal(computeReconnectDelayMs(5), 32_000);
  assert.equal(computeReconnectDelayMs(6), 60_000);
  assert.equal(computeReconnectDelayMs(10), 60_000);
});

test('MarketWebSocketManager stays strictly inactive when disabled or missing API key', () => {
  const disabled = new MarketWebSocketManager(false, 'dummy', () => {});
  disabled.start();
  assert.equal(disabled.getState(), 'inactive');
  const dDiag = disabled.getDiagnostics();
  assert.equal(dDiag.enabled, false);
  assert.equal(dDiag.subscribed, false);
  assert.equal(dDiag.ticksReceived, 0);
  assert.equal(dDiag.reconnectAttempts, 0);
  disabled.stop();

  const noKey = new MarketWebSocketManager(true, '', () => {});
  noKey.start();
  assert.equal(noKey.getState(), 'inactive');
  assert.equal(noKey.getDiagnostics().enabled, false);
  noKey.stop();
});

test('MarketWebSocketManager singleton stop cleans state idempotently', () => {
  const mgr = new MarketWebSocketManager(false, '', () => {});
  mgr.stop();
  mgr.stop();
  assert.equal(mgr.getState(), 'inactive');
  assert.equal(mgr.getDiagnostics().nextReconnectInSec, null);
});
