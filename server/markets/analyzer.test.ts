import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeMarketCandles, sanitizeCandles } from './analyzer.ts';
import type { MarketCandleDto, MarketCategory } from '../../src/markets/types.ts';

function buildSeries(opts: {
  count: number;
  startPrice: number;
  step: number;
  endSec: number;
  tfSec: number;
  wiggle?: number;
}): MarketCandleDto[] {
  const out: MarketCandleDto[] = [];
  const wiggle = opts.wiggle ?? Math.abs(opts.step) * 0.4;
  for (let i = 0; i < opts.count; i++) {
    const timeSec = opts.endSec - (opts.count - 1 - i) * opts.tfSec;
    const base = opts.startPrice + i * opts.step;
    const open = Math.max(0.0001, base - opts.step * 0.4);
    const close = Math.max(0.0001, base + (i % 5 === 0 ? -wiggle * 0.2 : wiggle * 0.2));
    const high = Math.max(open, close) + Math.max(0.0001, wiggle);
    const low = Math.max(0.0001, Math.min(open, close) - Math.max(0.0001, wiggle));
    out.push({
      timeSec,
      timeUtc: new Date(timeSec * 1000).toISOString(),
      open,
      high,
      low,
      close,
      volume: 1000 + i * 10,
    });
  }
  return out;
}

const CATEGORIES: Array<{ category: MarketCategory; symbol: string; price: number; step: number; dec: number }> = [
  { category: 'CRYPTO', symbol: 'BTCUSDT', price: 85000, step: 180, dec: 2 },
  { category: 'FOREX', symbol: 'EURUSD', price: 1.07, step: 0.0006, dec: 5 },
  { category: 'METALS', symbol: 'XAUUSD', price: 3200, step: 4.5, dec: 2 },
  { category: 'OTHER', symbol: 'SPX', price: 5800, step: 8, dec: 2 },
];

for (const sample of CATEGORIES) {
  test(`analyzeMarketCandles returns BULLISH trend & educational disclaimer for ${sample.category} (${sample.symbol})`, () => {
    const nowMs = Date.UTC(2026, 11, 23, 18, 0, 0);
    const endSec = Math.floor(nowMs / 1000) - 60;
    const candles = buildSeries({
      count: 220,
      startPrice: sample.price,
      step: sample.step,
      endSec,
      tfSec: 3600,
    });
    const res = analyzeMarketCandles({
      instrument: {
        symbol: sample.symbol,
        displayName: sample.symbol,
        category: sample.category,
        provider: sample.category === 'CRYPTO' ? 'binance' : 'twelvedata',
        decimals: sample.dec,
      },
      timeframe: 'H1',
      candles,
      nowMs,
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, 'OK');
    assert.equal(res.stance, 'BULLISH');
    assert.ok(res.bullishFactors > res.bearishFactors);
    assert.ok(res.confidenceScore >= 70);
    assert.ok(res.indicators.ema20 !== null);
    assert.ok(res.indicators.ema50 !== null);
    assert.ok(res.indicators.ema200 !== null);
    assert.ok(res.indicators.rsi14 !== null);
    assert.match(res.disclaimer, /informative|pédagogique/i);
  });
}

test('analyzeMarketCandles identifies BEARISH downtrend cleanly', () => {
  const nowMs = Date.UTC(2026, 11, 23, 18, 0, 0);
  const endSec = Math.floor(nowMs / 1000) - 60;
  const candles = buildSeries({
    count: 220,
    startPrice: 4000,
    step: -5,
    endSec,
    tfSec: 3600,
    wiggle: 2,
  });
  const res = analyzeMarketCandles({
    instrument: {
      symbol: 'XAGUSD',
      displayName: 'Silver',
      category: 'METALS',
      provider: 'twelvedata',
      decimals: 3,
    },
    timeframe: 'H1',
    candles,
    nowMs,
  });
  assert.equal(res.stance, 'BEARISH');
  assert.ok(res.bearishFactors > res.bullishFactors);
});

test('analyzeMarketCandles enforces NEUTRAL on insufficient data and never invents values', () => {
  const res = analyzeMarketCandles({
    instrument: {
      symbol: 'EURUSD',
      displayName: 'EUR/USD',
      category: 'FOREX',
      provider: 'twelvedata',
      decimals: 5,
    },
    timeframe: 'M15',
    candles: [],
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'INSUFFICIENT_DATA');
  assert.equal(res.stance, 'NEUTRAL');
  assert.equal(res.currentPrice, null);
  assert.equal(res.indicators.ema20, null);
  assert.equal(res.confidenceScore, 0);
});

test('analyzeMarketCandles flags STALE_DATA and forces NEUTRAL when candles are outdated', () => {
  const nowMs = Date.UTC(2026, 11, 23, 18, 0, 0);
  const staleEndSec = Math.floor(nowMs / 1000) - 10 * 3600; // 10h old on M5
  const candles = buildSeries({
    count: 100,
    startPrice: 90000,
    step: 100,
    endSec: staleEndSec,
    tfSec: 300,
  });
  const res = analyzeMarketCandles({
    instrument: {
      symbol: 'BTCUSDT',
      displayName: 'BTC/USDT',
      category: 'CRYPTO',
      provider: 'binance',
      decimals: 2,
    },
    timeframe: 'M5',
    candles,
    nowMs,
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'STALE_DATA');
  assert.equal(res.stale, true);
  assert.equal(res.stance, 'NEUTRAL');
});

test('sanitizeCandles drops invalid OHLC bars and deduplicates timestamps', () => {
  const cleaned = sanitizeCandles([
    { timeSec: 200, timeUtc: '2026-01-01T00:03:20Z', open: 10, high: 12, low: 9, close: 11, volume: 5 },
    { timeSec: 100, timeUtc: '2026-01-01T00:01:40Z', open: 10, high: 5, low: 9, close: 10, volume: 5 }, // impossible high < low
    { timeSec: 150, timeUtc: '2026-01-01T00:02:30Z', open: -1, high: 2, low: -2, close: 1, volume: 5 }, // negative price
    { timeSec: 200, timeUtc: '2026-01-01T00:03:20Z', open: 10, high: 13, low: 9, close: 12, volume: 8 }, // duplicate ts
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].timeSec, 200);
  assert.equal(cleaned[0].close, 12);
});
