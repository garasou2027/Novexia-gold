import assert from 'node:assert/strict';
import test from 'node:test';
import { applyLiveTickToCandles, evaluateWatchLevel } from './liveSync.ts';
import type { OhlcCandle } from './types.ts';
import type { WaitWatchPlan } from './analysisTypes.ts';

function makeCandle(timestampMs: number, o: number, h: number, l: number, c: number): OhlcCandle {
  return {
    timestampMs,
    timestampUtc: new Date(timestampMs).toISOString(),
    timestampAlgiers: new Date(timestampMs).toISOString(),
    open: o,
    high: h,
    low: l,
    close: c,
    volume: null,
  };
}

function makePlan(overrides: Partial<WaitWatchPlan> = {}): WaitWatchPlan {
  return {
    currentPrice: 3650,
    watchPrice: 3655,
    watchZone: { low: 3653, high: 3655 },
    confirmationDirection: 'BULLISH',
    exactCondition: 'Attendre une clôture M5 confirmée au-dessus de 3655.00.',
    watchTimeframe: 'M5',
    waitReason: 'Confluence insuffisante',
    nextReanalysisCondition: 'Relancer après clôture M5 > 3655.00.',
    generatedAtUtc: '21/12/2026 08:00:00 UTC',
    generatedAtAlgiers: '21/12/2026 09:00:00 DZ',
    status: 'ACTIVE',
    ...overrides,
  };
}

const BASE_M5 = Date.UTC(2026, 11, 21, 8, 0, 0); // aligned to 5m boundary
const FIVE_MIN = 5 * 60 * 1000;

test('applyLiveTickToCandles updates forming bar in place without mutating historical candles', () => {
  const initial = [
    makeCandle(BASE_M5 - FIVE_MIN, 3648, 3651, 3647, 3650),
    makeCandle(BASE_M5, 3650, 3652, 3649, 3651),
  ];

  const resHigh = applyLiveTickToCandles(initial, 3654.25, BASE_M5 + 60_000, 'M5');
  assert.ok(resHigh);
  assert.equal(resHigh.openedNewBar, false);
  assert.equal(resHigh.candles.length, 2);
  assert.equal(resHigh.updatedCandle.open, 3650);
  assert.equal(resHigh.updatedCandle.high, 3654.25);
  assert.equal(resHigh.updatedCandle.low, 3649);
  assert.equal(resHigh.updatedCandle.close, 3654.25);
  // Original array untouched
  assert.equal(initial[1].high, 3652);

  const resLow = applyLiveTickToCandles(resHigh.candles, 3648.5, BASE_M5 + 120_000, 'M5');
  assert.ok(resLow);
  assert.equal(resLow.updatedCandle.high, 3654.25);
  assert.equal(resLow.updatedCandle.low, 3648.5);
  assert.equal(resLow.updatedCandle.close, 3648.5);
});

test('applyLiveTickToCandles opens a new candle on timeframe rollover', () => {
  const initial = [makeCandle(BASE_M5, 3650, 3652, 3649, 3651)];
  const res = applyLiveTickToCandles(initial, 3653.1, BASE_M5 + FIVE_MIN + 15_000, 'M5');
  assert.ok(res);
  assert.equal(res.openedNewBar, true);
  assert.equal(res.candles.length, 2);
  assert.equal(res.updatedCandle.timestampMs, BASE_M5 + FIVE_MIN);
  assert.equal(res.updatedCandle.open, 3653.1);
  assert.equal(res.updatedCandle.high, 3653.1);
  assert.equal(res.updatedCandle.low, 3653.1);
  assert.equal(res.updatedCandle.close, 3653.1);
  assert.equal(res.updatedCandle.volume, null);
});

test('applyLiveTickToCandles rejects stale out-of-order and invalid ticks', () => {
  const initial = [makeCandle(BASE_M5, 3650, 3652, 3649, 3651)];
  assert.equal(applyLiveTickToCandles(initial, 3649, BASE_M5 - 10_000, 'M5'), null);
  assert.equal(applyLiveTickToCandles(initial, 0, BASE_M5 + 5_000, 'M5'), null);
  assert.equal(applyLiveTickToCandles(initial, -100, BASE_M5 + 5_000, 'M5'), null);
  assert.equal(applyLiveTickToCandles(initial, Number.NaN, BASE_M5 + 5_000, 'M5'), null);
  assert.equal(applyLiveTickToCandles([], 3650, BASE_M5, 'M5'), null);
});

test('evaluateWatchLevel reports MONITORING, APPROACHING, TOUCHED without auto-triggering', () => {
  const plan = makePlan();
  const closed = [makeCandle(BASE_M5 - FIVE_MIN, 3648, 3651, 3647, 3650)];

  const mon = evaluateWatchLevel(plan, 3646, closed, 'M5', BASE_M5 + 10_000);
  assert.equal(mon.state, 'MONITORING');
  assert.equal(mon.shouldNotifyReanalyze, false);

  const app = evaluateWatchLevel(plan, 3653.8, closed, 'M5', BASE_M5 + 10_000);
  assert.equal(app.state, 'APPROACHING');
  assert.equal(app.shouldNotifyReanalyze, false);

  const touched = evaluateWatchLevel(plan, 3654.9, closed, 'M5', BASE_M5 + 10_000);
  assert.equal(touched.state, 'TOUCHED');
  assert.equal(touched.shouldNotifyReanalyze, false);
});

test('evaluateWatchLevel distinguishes forming break from confirmed closed break', () => {
  const plan = makePlan();
  // Forming candle broke above 3655, but latest CLOSED candle closed at 3654.2
  const candles = [
    makeCandle(BASE_M5 - FIVE_MIN, 3651, 3654.5, 3650, 3654.2),
    makeCandle(BASE_M5, 3654.2, 3656.8, 3654.0, 3656.5),
  ];
  const waitClose = evaluateWatchLevel(plan, 3656.5, candles, 'M5', BASE_M5 + 60_000);
  assert.equal(waitClose.state, 'CROSSED_WAIT_CLOSE');
  assert.equal(waitClose.shouldNotifyReanalyze, false);
  assert.equal(waitClose.crossedDirection, 'ABOVE');

  // Once the candle closes above 3655, advise reanalysis (still never auto-trigger BUY/SELL)
  const confirmed = evaluateWatchLevel(plan, 3656.5, candles, 'M5', BASE_M5 + FIVE_MIN + 5_000);
  assert.equal(confirmed.state, 'CLOSED_BEYOND_REANALYZE_READY');
  assert.equal(confirmed.shouldNotifyReanalyze, true);
  assert.equal(confirmed.crossedDirection, 'ABOVE');
});

test('evaluateWatchLevel handles EXPIRED and BEARISH breakdown plans', () => {
  const expired = evaluateWatchLevel(makePlan({ status: 'EXPIRED' }), 3656, [], 'M5');
  assert.equal(expired.state, 'EXPIRED');
  assert.equal(expired.shouldNotifyReanalyze, false);

  const bearPlan = makePlan({
    watchPrice: 3645,
    watchZone: { low: 3645, high: 3647 },
    confirmationDirection: 'BEARISH',
  });
  const bearCandles = [makeCandle(BASE_M5 - FIVE_MIN, 3648, 3649, 3643, 3643.5)];
  const bearRes = evaluateWatchLevel(bearPlan, 3643.2, bearCandles, 'M5', BASE_M5 + 10_000);
  assert.equal(bearRes.state, 'CLOSED_BEYOND_REANALYZE_READY');
  assert.equal(bearRes.shouldNotifyReanalyze, true);
  assert.equal(bearRes.crossedDirection, 'BELOW');
});
