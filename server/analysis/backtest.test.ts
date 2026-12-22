import test from 'node:test';
import assert from 'node:assert/strict';
import type { OhlcCandle } from '../../src/xauusd/types.ts';
import { runWalkForwardBacktest } from './backtest.ts';

function makeLongSeries(count: number): OhlcCandle[] {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  const bars: OhlcCandle[] = [];
  let p = 2500;
  for (let i = 0; i < count; i++) {
    const delta = Math.sin(i * 0.12) * 3.5 + (i % 40 < 20 ? 0.6 : -0.5);
    const open = p;
    const close = p + delta;
    const high = Math.max(open, close) + 1.5;
    const low = Math.min(open, close) - 1.5;
    const ts = start + i * 15 * 60_000;
    bars.push({
      timestampMs: ts,
      timestampUtc: new Date(ts).toISOString(),
      timestampAlgiers: new Date(ts).toISOString(),
      open,
      high,
      low,
      close,
      volume: 200,
    });
    p = close;
  }
  return bars;
}

test('backtest refuses insufficient candle count honestly', () => {
  const report = runWalkForwardBacktest(makeLongSeries(50), 'M15');
  assert.equal(report.status, 'INSUFFICIENT_DATA');
  assert.equal(report.overall.signals, 0);
  assert.equal(report.noLookAheadGuarantee, true);
});

test('backtest executes 60/20/20 walk-forward split with costs and latency', () => {
  const candles = makeLongSeries(400);
  const report = runWalkForwardBacktest(candles, 'M15', {
    spread: 0.4,
    slippage: 0.1,
    commissionPerTrade: 0.05,
    latencyBars: 1,
  });
  assert.equal(report.status, 'COMPLETED');
  assert.equal(report.splits.development.bars, 240);
  assert.equal(report.splits.validation.bars, 80);
  assert.equal(report.splits.outOfSampleTest.bars, 80);
  assert.equal(report.noLookAheadGuarantee, true);
  assert.equal(
    report.overall.signals,
    report.overall.buyStats.signals + report.overall.sellStats.signals,
  );
  assert.match(report.disclaimer, /does not guarantee|do not guarantee/i);
});
