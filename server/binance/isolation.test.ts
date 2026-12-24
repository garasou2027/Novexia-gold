import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeHonestCryptoState,
  computeHonestGoldState,
  CryptoMarketStore,
  GoldMarketStore,
} from '../../src/services/marketStores.ts';

test('computeHonestGoldState never displays LIVE from stale or old cached data', () => {
  const now = 1_750_000_000_000;

  assert.equal(
    computeHonestGoldState({
      feedStatus: 'LIVE',
      wsState: 'connected',
      wsSubscribed: true,
      sseState: 'connected',
      lastTickReceivedAtMs: now - 5_000,
      hasError: false,
      nowMs: now,
    }),
    'LIVE',
  );

  // Old tick (60s ago) MUST NOT report LIVE
  assert.equal(
    computeHonestGoldState({
      feedStatus: 'LIVE',
      wsState: 'connected',
      wsSubscribed: true,
      sseState: 'connected',
      lastTickReceivedAtMs: now - 60_000,
      hasError: false,
      nowMs: now,
    }),
    'DATA DELAYED',
  );

  // Disconnected SSE + very old tick -> RECONNECTING while retrying, CONNECTION ERROR when down
  assert.equal(
    computeHonestGoldState({
      feedStatus: 'LIVE',
      wsState: 'connected',
      wsSubscribed: true,
      sseState: 'reconnecting',
      lastTickReceivedAtMs: now - 5_000,
      hasError: false,
      nowMs: now,
    }),
    'RECONNECTING',
  );

  assert.equal(
    computeHonestGoldState({
      feedStatus: 'LIVE',
      wsState: 'connected',
      wsSubscribed: true,
      sseState: 'disconnected',
      lastTickReceivedAtMs: now - 150_000,
      hasError: false,
      nowMs: now,
    }),
    'CONNECTION ERROR',
  );

  assert.equal(
    computeHonestGoldState({
      feedStatus: 'DATA FEED NOT CONFIGURED',
      wsState: 'inactive',
      wsSubscribed: false,
      sseState: 'disconnected',
      lastTickReceivedAtMs: null,
      hasError: true,
      nowMs: now,
    }),
    'CONNECTION ERROR',
  );
});

test('computeHonestCryptoState strictly distinguishes LIVE, RECONNECTING, DATA DELAYED, and CONNECTION ERROR', () => {
  const now = 1_750_000_000_000;

  assert.equal(
    computeHonestCryptoState({
      wsState: 'LIVE',
      lastDataReceivedAtMs: now - 3_000,
      hasError: false,
      nowMs: now,
    }),
    'LIVE',
  );
  // Stale cached timestamp must downgrade LIVE to DATA DELAYED / CONNECTION ERROR
  assert.equal(
    computeHonestCryptoState({
      wsState: 'LIVE',
      lastDataReceivedAtMs: now - 65_000,
      hasError: false,
      nowMs: now,
    }),
    'DATA DELAYED',
  );
  assert.equal(
    computeHonestCryptoState({
      wsState: 'LIVE',
      lastDataReceivedAtMs: now - 180_000,
      hasError: false,
      nowMs: now,
    }),
    'CONNECTION ERROR',
  );
  assert.equal(
    computeHonestCryptoState({
      wsState: 'RECONNECTING',
      lastDataReceivedAtMs: now - 5_000,
      hasError: false,
      nowMs: now,
    }),
    'RECONNECTING',
  );
  assert.equal(
    computeHonestCryptoState({
      wsState: 'DISCONNECTED',
      lastDataReceivedAtMs: now - 5_000,
      hasError: false,
      nowMs: now,
    }),
    'CONNECTION ERROR',
  );
});

test('GoldMarketStore and CryptoMarketStore remain completely isolated across errors and disconnects', () => {
  const gold = new GoldMarketStore();
  const crypto = new CryptoMarketStore();

  gold.statusData = {
    status: 'LIVE',
    wsState: 'connected',
    wsDiagnostics: { subscribed: true },
  } as unknown as typeof gold.statusData;
  gold.sseState = 'connected';
  gold.lastTickReceivedAtMs = Date.now();

  crypto.recordFreshData(49500, 'LIVE');

  assert.equal(gold.getDisplayState(), 'LIVE');
  assert.equal(crypto.getDisplayState(), 'LIVE');

  // Simulate Binance disconnect & error — Gold MUST stay completely unaffected
  crypto.wsState = 'DISCONNECTED';
  crypto.lastError = 'WebSocket closed';
  assert.equal(crypto.getDisplayState(), 'CONNECTION ERROR');
  assert.equal(gold.getDisplayState(), 'LIVE');

  // Simulate Binance reconnect — Gold MUST stay LIVE
  crypto.wsState = 'RECONNECTING';
  assert.equal(crypto.getDisplayState(), 'RECONNECTING');
  assert.equal(gold.getDisplayState(), 'LIVE');

  // Simulate Binance recovery with completely separate price
  crypto.recordFreshData(49620, 'LIVE');
  assert.equal(crypto.livePrice, 49620);
  assert.equal(crypto.getDisplayState(), 'LIVE');
  assert.equal(gold.asset, 'XAUUSD');
  assert.equal(gold.provider, 'twelvedata');
  assert.equal(crypto.provider, 'binance-public-vision');
});
