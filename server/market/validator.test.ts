import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_CANDLES_FOR_ANALYSIS,
  evaluateFreshness,
  validateMarketData,
  validateXauusdSymbol,
} from './validator.ts';
import type { OhlcCandle } from '../../src/xauusd/types.ts';

function buildValidSeries(count: number, stepMs = 15 * 60_000, endMs = Date.UTC(2026, 11, 18, 15, 0, 0)): OhlcCandle[] {
  const startMs = endMs - (count - 1) * stepMs;
  const list: OhlcCandle[] = [];
  for (let i = 0; i < count; i++) {
    const ts = startMs + i * stepMs;
    const open = 2650 + i * 0.2;
    const close = open + 0.15;
    list.push({
      timestampMs: ts,
      timestampUtc: new Date(ts).toISOString(),
      timestampAlgiers: new Date(ts).toISOString(),
      open,
      high: close + 0.4,
      low: open - 0.3,
      close,
      volume: 100 + i,
    });
  }
  return list;
}

test('validateXauusdSymbol accepts XAUUSD aliases and rejects other pairs', () => {
  assert.equal(validateXauusdSymbol('XAUUSD').valid, true);
  assert.equal(validateXauusdSymbol('XAU/USD').valid, true);
  assert.equal(validateXauusdSymbol('xau-usd').valid, true);
  assert.equal(validateXauusdSymbol('XAU_USD').valid, true);

  assert.equal(validateXauusdSymbol('EURUSD').valid, false);
  assert.equal(validateXauusdSymbol('XAGUSD').valid, false);
  assert.equal(validateXauusdSymbol('BTCUSD').valid, false);
  assert.equal(validateXauusdSymbol('').valid, false);
  assert.equal(validateXauusdSymbol(null).valid, false);
});

test('evaluateFreshness classifies LIVE, DELAYED, STALE, and unconfigured states', () => {
  const now = Date.UTC(2026, 11, 20, 12, 0, 0);
  assert.equal(evaluateFreshness(null, now, 120, 600).status, 'DATA FEED NOT CONFIGURED');
  assert.equal(evaluateFreshness(now - 30_000, now, 120, 600).status, 'LIVE');
  assert.equal(evaluateFreshness(now - 240_000, now, 120, 600).status, 'DATA DELAYED');
  assert.equal(evaluateFreshness(now - 900_000, now, 120, 600).status, 'STALE');
  assert.equal(evaluateFreshness(now + 180_000, now, 120, 600).status, 'ERROR');
});

test('validateMarketData blocks publishing when unconfigured', () => {
  const report = validateMarketData({
    timeframe: 'M15',
    quote: null,
    candles: [],
    providerConfigured: false,
  });
  assert.equal(report.status, 'DATA FEED NOT CONFIGURED');
  assert.equal(report.isValidForAnalysis, false);
  assert.ok(report.blockingReasons.length > 0);
  assert.equal(report.checks.length, 11);
});

test('validateMarketData passes a coherent 35-candle XAUUSD series', () => {
  const endMs = Date.UTC(2026, 11, 18, 15, 0, 0);
  const candles = buildValidSeries(35, 15 * 60_000, endMs);
  const report = validateMarketData({
    timeframe: 'M15',
    quote: null,
    candles,
    providerConfigured: true,
    receivedSymbol: 'XAU/USD',
    nowMs: endMs + 20_000,
  });
  assert.equal(report.isValidForAnalysis, true);
  assert.equal(report.incoherentCount, 0);
  assert.equal(report.duplicateCount, 0);
  assert.equal(report.missingGapCount, 0);
  assert.equal(report.outlierCount, 0);
});

test('validateMarketData detects OHLC incoherence, duplicates, gaps, outliers, and short history', () => {
  const endMs = Date.UTC(2026, 11, 18, 15, 0, 0);
  const candles = buildValidSeries(MIN_CANDLES_FOR_ANALYSIS - 5, 15 * 60_000, endMs);

  // Inject incoherent bar (high below open)
  candles[3] = { ...candles[3], high: candles[3].open - 5 };
  // Inject duplicate timestamp
  candles[6] = { ...candles[6], timestampMs: candles[5].timestampMs };
  // Inject outlier spike (>6% move)
  candles[10] = { ...candles[10], high: candles[10].open * 1.12, close: candles[10].open * 1.09 };
  // Inject out-of-order bar & non-weekend gap
  candles[14] = { ...candles[14], timestampMs: candles[12].timestampMs - 60_000 };

  const report = validateMarketData({
    timeframe: 'M15',
    quote: null,
    candles,
    providerConfigured: true,
    receivedSymbol: 'XAU/USD',
    nowMs: endMs + 10_000,
  });

  assert.equal(report.isValidForAnalysis, false);
  assert.ok(report.incoherentCount >= 1);
  assert.ok(report.duplicateCount >= 1);
  assert.ok(report.outlierCount >= 1);
  assert.ok(report.outOfOrderCount >= 1);
  assert.ok(report.missingGapCount >= 1);
  assert.ok(report.blockingReasons.some((r) => r.includes('Insufficient history')));
});
