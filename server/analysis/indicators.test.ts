import test from 'node:test';
import assert from 'node:assert/strict';
import type { OhlcCandle } from '../../src/xauusd/types.ts';
import {
  computeAllIndicators,
  computeAtrSeries,
  computeBollingerBands,
  computeCci,
  computeEmaSeries,
  computeMacd,
  computeRoc,
  computeRsiSeries,
  computeSmaSeries,
  computeStochastic,
  computeWilliamsR,
} from './indicators.ts';

function makeCandles(closes: number[], withVolume = true): OhlcCandle[] {
  const start = Date.UTC(2026, 5, 1, 8, 0, 0);
  return closes.map((close, idx) => {
    const open = idx === 0 ? close - 0.5 : closes[idx - 1];
    const high = Math.max(open, close) + 0.8;
    const low = Math.min(open, close) - 0.8;
    const ts = start + idx * 15 * 60_000;
    return {
      timestampMs: ts,
      timestampUtc: new Date(ts).toISOString(),
      timestampAlgiers: new Date(ts).toISOString(),
      open,
      high,
      low,
      close,
      volume: withVolume ? 100 + (idx % 10) * 15 : null,
    };
  });
}

test('SMA and EMA match exact textbook arithmetic', () => {
  const vals = [10, 11, 12, 13, 14, 15];
  const sma3 = computeSmaSeries(vals, 3);
  assert.equal(sma3[0], null);
  assert.equal(sma3[1], null);
  assert.equal(sma3[2], 11);
  assert.equal(sma3[5], 14);

  const ema3 = computeEmaSeries(vals, 3);
  // Seed at idx 2 = 11, k = 0.5 -> idx 3 = 12, idx 4 = 13, idx 5 = 14
  assert.equal(ema3[2], 11);
  assert.equal(ema3[3], 12);
  assert.equal(ema3[5], 14);
});

test('RSI handles pure uptrend and pure downtrend bounds', () => {
  const up = makeCandles(Array.from({ length: 30 }, (_, i) => 2600 + i * 2)).map((c) => c.close);
  const rsiUp = computeRsiSeries(up, 14);
  assert.equal(rsiUp[rsiUp.length - 1], 100);

  const down = makeCandles(Array.from({ length: 30 }, (_, i) => 2700 - i * 2)).map((c) => c.close);
  const rsiDown = computeRsiSeries(down, 14);
  assert.equal(rsiDown[rsiDown.length - 1], 0);
});

test('MACD, Stochastic, CCI, Williams %R, ROC, ATR, and Bollinger Bands compute valid ranges', () => {
  const closes = Array.from({ length: 80 }, (_, i) => 2650 + Math.sin(i * 0.25) * 8 + i * 0.3);
  const candles = makeCandles(closes);

  const macd = computeMacd(closes, 12, 26, 9);
  assert.ok(macd.line !== null && macd.signal !== null && macd.histogram !== null);

  const stoch = computeStochastic(candles, 14, 3);
  assert.ok(stoch.k !== null && stoch.k >= 0 && stoch.k <= 100);
  assert.ok(stoch.d !== null && stoch.d >= 0 && stoch.d <= 100);

  const cci = computeCci(candles, 20);
  assert.ok(cci !== null && Number.isFinite(cci));

  const wr = computeWilliamsR(candles, 14);
  assert.ok(wr !== null && wr >= -100 && wr <= 0);

  const roc = computeRoc(closes, 12);
  assert.ok(roc !== null && Number.isFinite(roc));

  const atr = computeAtrSeries(candles, 14);
  const lastAtr = atr[atr.length - 1];
  assert.ok(lastAtr !== null && lastAtr > 0);

  const bb = computeBollingerBands(closes, 20, 2);
  assert.ok(bb.upper !== null && bb.middle !== null && bb.lower !== null);
  assert.ok(bb.upper > bb.middle && bb.middle > bb.lower);
});

test('computeAllIndicators enforces null gating on insufficient history and flags tick-volume disclaimer', () => {
  const short = makeCandles(Array.from({ length: 40 }, (_, i) => 2650 + i * 0.5), false);
  const snap = computeAllIndicators(short);

  assert.equal(snap.trend.ema200, null);
  assert.equal(snap.trend.sma200, null);
  assert.equal(snap.trend.ema100, null);
  assert.equal(snap.trend.ichimoku.senkouSpanB, null);
  assert.equal(snap.volume.available, false);
  assert.equal(snap.trend.vwap, null);
  assert.equal(snap.volume.volumeProfile.available, false);
  assert.ok(snap.unavailableNotes.length >= 2);

  const withVol = makeCandles(Array.from({ length: 220 }, (_, i) => 2600 + i * 0.25 + Math.sin(i * 0.2) * 3), true);
  const full = computeAllIndicators(withVol);
  assert.ok(full.trend.ema200 !== null && full.trend.sma200 !== null);
  assert.ok(full.trend.ichimoku.senkouSpanB !== null);
  assert.equal(full.volume.available, true);
  assert.equal(full.volume.volumeType, 'TICK_OR_PROVIDER_VOLUME');
  assert.match(full.volume.disclaimer, /NOT|never centralized/i);
});
