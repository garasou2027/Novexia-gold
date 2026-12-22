import test from 'node:test';
import assert from 'node:assert/strict';
import type { OhlcCandle } from '../../src/xauusd/types.ts';
import { analyzeMarketStructure } from './structure.ts';
import { buildSupportResistanceZones } from './supportResistance.ts';
import { analyzeMarketSessions, isInSession } from './sessions.ts';

function buildWaveCandles(): OhlcCandle[] {
  const start = Date.UTC(2026, 6, 15, 7, 0, 0); // Summer BST/EDT
  const bars: OhlcCandle[] = [];
  let price = 2640;
  const pattern = [
    1, 1.5, 2, 1, -1.2, -1.5, -1, 0.8, 1.8, 2.5, 3, -1.5, -2, -1.2, 1, 2.2, 3.2, 2.8,
    -1, -1.4, -0.8, 1.5, 2.8, 4.0, 2.0, -0.9, -1.3, 1.4, 2.5, 3.6, 1.2, -0.5,
  ];
  for (let i = 0; i < pattern.length; i++) {
    const delta = pattern[i];
    const open = price;
    const close = price + delta;
    const high = Math.max(open, close) + 0.9;
    const low = Math.min(open, close) - 0.9;
    const ts = start + i * 15 * 60_000;
    bars.push({
      timestampMs: ts,
      timestampUtc: new Date(ts).toISOString(),
      timestampAlgiers: new Date(ts).toISOString(),
      open,
      high,
      low,
      close,
      volume: 150,
    });
    price = close;
  }
  return bars;
}

test('analyzeMarketStructure detects swings, BOS/HH/HL, zones, and Fibonacci levels without repainting', () => {
  const candles = buildWaveCandles();
  const report = analyzeMarketStructure(candles, 'M15');
  assert.equal(report.nonRepainting, true);
  assert.equal(report.closedBarsAnalyzed, candles.length);
  assert.ok(report.events.some((e) => e.type === 'SWING_HIGH'));
  assert.ok(report.events.some((e) => e.type === 'SWING_LOW'));
  assert.ok(report.fibonacci !== null);
  assert.ok(report.fibonacci.retracements['0.618'] < report.fibonacci.swingHigh);
  for (const ev of report.events) {
    assert.ok(ev.method.length > 0);
    assert.equal(ev.timeframe, 'M15');
    assert.ok(ev.timestampUtc.endsWith('UTC'));
  }
});

test('buildSupportResistanceZones clusters nearby levels into S/R zones', () => {
  const candles = buildWaveCandles();
  const structure = analyzeMarketStructure(candles, 'M15');
  const currentPrice = candles[candles.length - 1].close;
  const { supports, resistances } = buildSupportResistanceZones(
    [{ timeframe: 'M15', candles, structure }],
    currentPrice,
  );
  assert.ok(supports.length + resistances.length > 0);
  for (const s of supports) assert.ok(s.midpoint <= currentPrice);
  for (const r of resistances) assert.ok(r.midpoint >= currentPrice);
});

test('sessions handle London/NY DST correctly (summer vs winter)', () => {
  // July 15 13:30 UTC: London 14:30 BST (open), NY 09:30 EDT (open) => OVERLAP
  const summer = Date.UTC(2026, 6, 15, 13, 30, 0);
  assert.equal(isInSession(summer, 'LONDON'), true);
  assert.equal(isInSession(summer, 'NEW_YORK'), true);
  assert.equal(isInSession(summer, 'LONDON_NY_OVERLAP'), true);

  // Jan 15 12:30 UTC: London 12:30 GMT (open), NY 07:30 EST (closed) => NOT overlap
  const winter = Date.UTC(2026, 0, 15, 12, 30, 0);
  assert.equal(isInSession(winter, 'LONDON'), true);
  assert.equal(isInSession(winter, 'NEW_YORK'), false);
  assert.equal(isInSession(winter, 'LONDON_NY_OVERLAP'), false);

  const summaries = analyzeMarketSessions(buildWaveCandles(), 2.5, summer);
  assert.equal(summaries.length, 4);
});
