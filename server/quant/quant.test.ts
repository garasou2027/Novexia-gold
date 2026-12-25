import assert from 'node:assert/strict';
import test from 'node:test';
import type { OhlcCandle } from '../../src/xauusd/types.ts';
import {
  QuantHistoricalStore,
  computeSeasonalityReport,
  parseHistoricalCsv,
} from './historicalStore.ts';
import {
  DEFAULT_MODEL_WEIGHTS,
  QuantModelRegistry,
  assessMacroEvents,
  computeAdxSeries,
  computeMtfAlignment,
  computeQuantIndicators,
  detectAdvancedStructure,
  evaluateSignalProtection,
  generateQuantV2Overview,
} from './quantEngine.ts';
import { runQuantBacktestV2 } from './backtestV2.ts';

function makeSyntheticSeries(count: number, startMs = Date.UTC(2024, 0, 2, 8, 0, 0), stepMs = 900_000): OhlcCandle[] {
  const out: OhlcCandle[] = [];
  let price = 2050;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 8) * 3.5 + (i > count / 2 ? 0.25 : -0.1);
    const open = price;
    const close = Number((open + wave).toFixed(2));
    const high = Number((Math.max(open, close) + 2.2).toFixed(2));
    const low = Number((Math.min(open, close) - 1.9).toFixed(2));
    const ts = startMs + i * stepMs;
    out.push({
      timestampMs: ts,
      timestampUtc: new Date(ts).toISOString(),
      timestampAlgiers: '09:00',
      open,
      high,
      low,
      close,
      volume: null,
    });
    price = close;
  }
  return out;
}

test('parseHistoricalCsv handles Dukascopy Bid/Ask format, rejects invalid rows, and deduplicates', () => {
  const csv = [
    'Gmt time,BidOpen,BidHigh,BidLow,BidClose,AskClose,Volume',
    '01.01.2016 00:00:00.000 GMT+0000,1060.10,1062.40,1059.50,1061.20,1061.60,120',
    '01.01.2016 00:00:00.000 GMT+0000,1060.10,1063.00,1059.50,1061.50,1061.90,150', // duplicate ts
    '01.01.2016 01:00:00.000 GMT+0000,bad,1062.00,1059.00,1061.00,1061.40,10', // NaN
    '01.01.2016 02:00:00.000 GMT+0000,1061.00,1058.00,1065.00,1060.00,1060.40,10', // inverted HL
    '01.01.2016 03:00:00.000 GMT+0000,-10,10,5,8,9,5', // negative
  ].join('\n');

  const bars = parseHistoricalCsv(csv, 'Dukascopy Test');
  assert.equal(bars.length, 1);
  assert.equal(bars[0]!.close, 1061.5);
  assert.equal(bars[0]!.bidClose, 1061.5);
  assert.equal(bars[0]!.askClose, 1061.9);
  assert.equal(bars[0]!.spread, 0.4);
  assert.equal(bars[0]!.volume, 150);
});

test('QuantHistoricalStore reports honest 0% missing coverage and partial gaps', () => {
  const store = new QuantHistoricalStore({ persistToDisk: false });
  const empty = store.getCoverageReport();
  assert.equal(empty.overallCompletenessPct, 0);
  assert.equal(empty.timeframes[0]!.status, 'MISSING');
  assert.equal(empty.timeframes[0]!.missingPeriods.length, 1);

  store.ingestBars('D1', [
    { timestampMs: Date.UTC(2020, 0, 2), open: 1520, high: 1530, low: 1515, close: 1528, volume: null, source: 'test' },
    { timestampMs: Date.UTC(2020, 5, 1), open: 1730, high: 1745, low: 1720, close: 1740, volume: null, source: 'test' },
  ]);
  const d1 = store.getTimeframeCoverage('D1');
  assert.equal(d1.status, 'PARTIAL');
  assert.equal(d1.coveredMonths, 2);
  assert.ok(d1.missingPeriods.length >= 2);
});

test('computeSeasonalityReport handles empty and populated bars with UTC + Africa/Algiers', () => {
  const empty = computeSeasonalityReport('H1', []);
  assert.equal(empty.hasData, false);
  assert.equal(empty.byWeekday.length, 0);

  const candles = makeSyntheticSeries(60, Date.UTC(2024, 6, 1, 8, 0, 0), 3_600_000);
  const rep = computeSeasonalityReport('H1', candles);
  assert.equal(rep.hasData, true);
  assert.equal(rep.timezoneCanonical, 'UTC');
  assert.equal(rep.localDisplayTimezone, 'Africa/Algiers');
  assert.ok(rep.byWeekday.length >= 1);
  assert.ok(rep.byHourUtcAndAlgiers.some((b) => b.label.includes('DZ')));
  assert.ok(rep.bySession.length >= 1);
});

test('Indicators compute ADX(14) and strictly withhold VWAP when feed has no volume', () => {
  const candles = makeSyntheticSeries(80);
  const adx = computeAdxSeries(candles, 14);
  const lastAdx = adx.filter((v) => v !== null).pop();
  assert.ok(lastAdx !== undefined && lastAdx >= 0 && lastAdx <= 100);

  const snap = computeQuantIndicators(candles);
  assert.equal(snap.vwap, null);
  assert.ok(snap.vwapNote.toLowerCase().includes('volume'));
  assert.ok(snap.candleBodyRatio !== null && snap.candleBodyRatio >= 0 && snap.candleBodyRatio <= 1);
});

test('Non-repainting structure and MTF alignment detect events and penalize conflicts', () => {
  const up = makeSyntheticSeries(120);
  const events = detectAdvancedStructure(up, 'M15');
  assert.ok(Array.isArray(events));
  for (const e of events) {
    assert.ok(e.timestampUtc.length > 0);
    assert.ok(e.criteria.length > 0);
    assert.ok(e.confirmationStatus === 'CONFIRMED' || e.confirmationStatus === 'CANDIDATE');
  }

  const down = makeSyntheticSeries(120).map((c) => ({
    ...c,
    open: 4500 - c.open,
    close: 4500 - c.close,
    high: 4500 - c.low,
    low: 4500 - c.high,
  }));

  const mtf = computeMtfAlignment(
    {
      D1: { candles: up, status: 'LIVE' },
      H4: { candles: up, status: 'LIVE' },
      H1: { candles: down, status: 'LIVE' },
      M15: { candles: down, status: 'LIVE' },
    },
    'M15',
    up[up.length - 1]!.timestampMs + 10_000_000,
  );
  assert.ok(mtf.conflictCount >= 1);
  assert.ok(mtf.confidencePenalty > 0);
});

test('8-point live protection returns DATA DELAYED on stale feed and NO_TRADE on extreme spread', () => {
  const candles = makeSyntheticSeries(60);
  const indicators = computeQuantIndicators(candles);
  const mtf = computeMtfAlignment({}, 'M15');
  const macroNormal = assessMacroEvents({ newsPayload: null, liveSpread: 0.3, indicators, candles });

  const stale = evaluateSignalProtection({
    dataStatus: 'DATA DELAYED',
    latestCandleMs: Date.now() - 10 * 3_600_000,
    timeframe: 'M15',
    nowMs: Date.now(),
    liveSpread: 0.3,
    macro: macroNormal,
    indicators,
    mtf,
    riskRewardTp1: 1.8,
    expiresAtMs: Date.now() + 60_000,
  });
  assert.equal(stale.displayStatus, 'DATA DELAYED');
  assert.equal(stale.allPassed, false);

  const macroWide = assessMacroEvents({ newsPayload: null, liveSpread: 3.5, indicators, candles });
  assert.equal(macroWide.noTradeProtectionActive, true);
  assert.equal(macroWide.abnormalSpreadDetected, true);

  const wide = evaluateSignalProtection({
    dataStatus: 'LIVE',
    latestCandleMs: Date.now() - 60_000,
    timeframe: 'M15',
    nowMs: Date.now(),
    liveSpread: 3.5,
    macro: macroWide,
    indicators,
    mtf,
    riskRewardTp1: 1.8,
    expiresAtMs: Date.now() + 60_000,
  });
  assert.equal(wide.displayStatus, 'NO_TRADE');
  assert.equal(wide.allPassed, false);
});

test('QuantModelRegistry enforces >=30 verified outcomes & Brier improvement gate and supports rollback', () => {
  const reg = new QuantModelRegistry({ persistToDisk: false });
  const blockedFew = reg.evaluateAndPromote(DEFAULT_MODEL_WEIGHTS, 'too early', 0.1);
  assert.equal(blockedFew.promoted, false);

  for (let i = 0; i < 32; i++) {
    reg.recordOutcome({
      signalId: `s-${i}`,
      modelVersion: 'v2.0.0',
      direction: i % 2 === 0 ? 'BUY' : 'SELL',
      entryPrice: 2050,
      stopLoss: 2040,
      tp1: 2066,
      predictedProbability: 0.55,
      outcome: i % 3 === 0 ? 'SL_HIT' : 'TP_HIT',
      realizedR: i % 3 === 0 ? -1 : 1.6,
      marketRegime: 'NORMAL',
      newsRisk: 'NORMAL',
    });
  }

  const worse = reg.evaluateAndPromote(DEFAULT_MODEL_WEIGHTS, 'worse brier', 0.9);
  assert.equal(worse.promoted, false);

  const better = reg.evaluateAndPromote(
    { ...DEFAULT_MODEL_WEIGHTS, trend: 0.30, structure: 0.25 },
    'validated improvement',
    0.15,
  );
  assert.equal(better.promoted, true);
  assert.equal(better.activeModel.version, 'v2.0.1');

  const rb = reg.rollbackToPrevious('admin@novexia.test');
  assert.equal(rb.rolledBack, true);
  assert.equal(rb.activeModel.version, 'v2.0.0');
});

test('generateQuantV2Overview suppresses directional signals when feed is delayed', () => {
  const candles = makeSyntheticSeries(100);
  const ov = generateQuantV2Overview({
    timeframe: 'M15',
    dataStatus: 'DATA DELAYED',
    livePrice: 2060,
    liveSpread: 0.35,
    candlesByTf: { M15: { candles, status: 'DELAYED' } },
    newsPayload: null,
    historicalBarCount: 0,
    modelRegistry: new QuantModelRegistry({ persistToDisk: false }),
    nowMs: candles[candles.length - 1]!.timestampMs + 60_000,
  });
  assert.equal(ov.signal.direction, 'WAIT');
  assert.equal(ov.signal.calibratedProbability, null);
  assert.equal(ov.signal.calibrationStatus, 'UNVALIDATED_HEURISTIC');
  assert.ok(ov.missingDependencies.length >= 2);
});

test('runQuantBacktestV2 flags insufficient sample honestly and splits chronologically', () => {
  const short = makeSyntheticSeries(40);
  const shortRep = runQuantBacktestV2(short, 'M15', 'Unit Test');
  assert.equal(shortRep.insufficientSample, true);
  assert.equal(shortRep.metrics.totalTrades, 0);

  const full = makeSyntheticSeries(300);
  const fullRep = runQuantBacktestV2(full, 'M15', 'Unit Test');
  assert.equal(fullRep.split.trainBars, 180);
  assert.equal(fullRep.split.validationBars, 60);
  assert.equal(fullRep.split.outOfSampleBars, 60);
  assert.ok(typeof fullRep.v1Comparison.deltaWinRatePct === 'number');
});
