import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkEntryOvershoot,
  evaluateXauusdDecision,
} from './decision.ts';
import type {
  IndicatorSnapshot,
  MarketStructureReport,
  NewsRiskAssessment,
  TimeframeAnalysis,
  TrendBias,
} from '../../src/xauusd/analysisTypes.ts';
import type { FeedStatus, Timeframe, ValidationReport } from '../../src/xauusd/types.ts';
import { DEFAULT_INDICATOR_CONFIG } from '../../src/xauusd/analysisTypes.ts';

function makeValidValidation(status: FeedStatus = 'LIVE'): ValidationReport {
  return {
    checkedAtUtc: '2026-12-20T12:00:00Z',
    checkedAtAlgiers: '2026-12-20 13:00:00 DZ',
    status,
    isValidForAnalysis: status === 'LIVE' || status === 'DATA DELAYED',
    blockingReasons: status === 'LIVE' || status === 'DATA DELAYED' ? [] : [`Feed status is ${status}.`],
    checks: [],
    stats: {
      candleCount: 120,
      gapCount: 0,
      duplicateCount: 0,
      outlierCount: 0,
      ohlcErrorCount: 0,
      dataAgeSeconds: status === 'STALE' ? 1200 : 10,
    },
  };
}

function makeIndicators(opts: {
  bullish: boolean;
  rsi?: number;
  macdHist?: number;
  atr?: number;
}): IndicatorSnapshot {
  const atr = opts.atr ?? 4.5;
  return {
    config: DEFAULT_INDICATOR_CONFIG,
    candleCount: 120,
    closedCandleCount: 120,
    trend: {
      ema9: opts.bullish ? 2660 : 2640,
      ema20: opts.bullish ? 2655 : 2645,
      ema50: opts.bullish ? 2645 : 2655,
      ema100: opts.bullish ? 2635 : 2665,
      ema200: opts.bullish ? 2620 : 2680,
      sma20: opts.bullish ? 2654 : 2646,
      sma50: opts.bullish ? 2644 : 2656,
      sma100: null,
      sma200: null,
      vwap: 2650,
      vwapVolumeNote: 'tick',
      ichimoku: { tenkanSen: 2652, kijunSen: 2648, senkouSpanA: 2650, senkouSpanB: 2645, chikouSpan: 2655, cloudBias: opts.bullish ? 'BULLISH' : 'BEARISH' },
      parabolicSar: { value: opts.bullish ? 2640 : 2660, trend: opts.bullish ? 'BULLISH' : 'BEARISH' },
    },
    momentum: {
      rsi14: opts.rsi ?? (opts.bullish ? 58 : 42),
      macd: { line: opts.bullish ? 1.2 : -1.2, signal: opts.bullish ? 0.6 : -0.6, histogram: opts.macdHist ?? (opts.bullish ? 0.6 : -0.6) },
      stochastic: { k: 50, d: 50 },
      cci: opts.bullish ? 80 : -80,
      williamsR: -50,
      roc: opts.bullish ? 0.3 : -0.3,
    },
    volatility: {
      atr14: atr,
      historicalAtrMean: atr,
      atrRatio: 1.0,
      bollingerBands: { upper: 2662, middle: 2650, lower: 2638, widthPercent: 0.9 },
      keltnerChannels: { upper: 2664, middle: 2650, lower: 2636 },
      volatilityCompression: false,
      compressionReason: 'Normal volatility.',
    },
    volume: {
      available: false,
      volumeType: 'UNAVAILABLE',
      disclaimer: 'OTC',
      latestVolume: null,
      averageVolume: null,
      volumeChangePercent: null,
      obv: null,
      volumeProfile: { available: false, pocPrice: null, valueAreaHigh: null, valueAreaLow: null, note: 'unavailable' },
    },
    unavailableNotes: [],
  };
}

function makeTf(
  timeframe: Timeframe,
  direction: TrendBias,
  structureBias: TrendBias = direction,
  events: MarketStructureReport['events'] = [],
  momentum: TrendBias = direction,
): TimeframeAnalysis {
  return {
    timeframe,
    role: timeframe,
    dataStatus: 'LIVE',
    candleCount: 120,
    closedCandleExcludedLiveBar: false,
    direction,
    trendStrength: direction === 'NEUTRAL' ? 0 : 80,
    momentum,
    volatility: 'NORMAL',
    structureBias,
    nearestSupport: 2642,
    nearestResistance: 2668,
    lastReversal: null,
    indicators: makeIndicators({ bullish: direction !== 'BEARISH' }),
    structure: {
      timeframe,
      nonRepainting: true,
      closedBarsAnalyzed: 120,
      bias: structureBias,
      events,
      zones: [],
      fibonacci: null,
    },
  };
}

const lowNews: NewsRiskAssessment = {
  level: 'LOW',
  blockNewSetups: false,
  activeEvents: [],
  factsPublished: [],
  forecasts: [],
  interpretations: [],
  potentialRisks: [],
  disclaimer: 'Low risk.',
};

test('CAS A: strongly bullish H4/H1 + temporary bearish M5 red candles never triggers SELL', () => {
  const result = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: 2655,
    marketTimestampUtc: '2026-12-20T12:00:00Z',
    marketTimestampAlgiers: '2026-12-20 13:00:00 DZ',
    spread: 0.3,
    validation: makeValidValidation('LIVE'),
    mtfDetails: [
      makeTf('D1', 'BULLISH'),
      makeTf('H4', 'BULLISH'),
      makeTf('H1', 'BULLISH'),
      makeTf('M15', 'BULLISH'),
      makeTf('M5', 'BEARISH'),
    ],
    dominantTrend: 'BULLISH',
    sessions: [],
    supports: [{ id: 's1', kind: 'SUPPORT', priceLow: 2648, priceHigh: 2652, midpoint: 2650, retests: 2, reactions: 2, strengthScore: 80, timeframes: ['H1'], broken: false, roleReversed: false, reasons: ['swing'] }],
    resistances: [{ id: 'r1', kind: 'RESISTANCE', priceLow: 2678, priceHigh: 2682, midpoint: 2680, retests: 2, reactions: 2, strengthScore: 70, timeframes: ['H4'], broken: false, roleReversed: false, reasons: ['swing'] }],
    newsRisk: lowNews,
  });
  assert.notEqual(result.direction, 'SELL');
  assert.ok(result.contradictions.some((c) => c.toLowerCase().includes('m5') || c.toLowerCase().includes('blocked')));
});

test('CAS B: bullish HTF + bearish structural break waits for closed M5 confirmation before SELL', () => {
  const bearBreakEvent: MarketStructureReport['events'][number] = {
    id: 'e1',
    type: 'CHOCH_BEARISH',
    priceLevel: 2649,
    timeframe: 'M15',
    timestampMs: Date.now() - 60_000,
    timestampUtc: '2026-12-20T11:59:00Z',
    timestampAlgiers: '2026-12-20 12:59:00 DZ',
    method: 'closed pivot break',
    confirmation: 'CONFIRMED',
  };
  const waitingResult = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: 2648,
    marketTimestampUtc: '2026-12-20T12:00:00Z',
    marketTimestampAlgiers: '2026-12-20 13:00:00 DZ',
    spread: 0.3,
    validation: makeValidValidation('LIVE'),
    mtfDetails: [
      makeTf('D1', 'BULLISH'),
      makeTf('H4', 'BULLISH'),
      makeTf('H1', 'BULLISH'),
      makeTf('M15', 'BULLISH', 'BEARISH', [bearBreakEvent], 'BEARISH'),
      makeTf('M5', 'NEUTRAL', 'BULLISH'), // Not confirmed yet on M5
    ],
    dominantTrend: 'BULLISH',
    sessions: [],
    supports: [],
    resistances: [],
    newsRisk: lowNews,
  });
  assert.equal(waitingResult.direction, 'NO TRADE');
  assert.ok(waitingResult.contradictions.some((c) => c.toLowerCase().includes('waiting')));
});

test('CAS C: strongly bearish H4/H1 + temporary bullish M5 green candles never triggers BUY', () => {
  const result = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: 2645,
    marketTimestampUtc: '2026-12-20T12:00:00Z',
    marketTimestampAlgiers: '2026-12-20 13:00:00 DZ',
    spread: 0.3,
    validation: makeValidValidation('LIVE'),
    mtfDetails: [
      makeTf('D1', 'BEARISH'),
      makeTf('H4', 'BEARISH'),
      makeTf('H1', 'BEARISH'),
      makeTf('M15', 'BEARISH'),
      makeTf('M5', 'BULLISH'),
    ],
    dominantTrend: 'BEARISH',
    sessions: [],
    supports: [],
    resistances: [{ id: 'r1', kind: 'RESISTANCE', priceLow: 2646, priceHigh: 2650, midpoint: 2648, retests: 2, reactions: 2, strengthScore: 80, timeframes: ['H1'], broken: false, roleReversed: false, reasons: ['swing'] }],
    newsRisk: lowNews,
  });
  assert.notEqual(result.direction, 'BUY');
  assert.ok(result.contradictions.some((c) => c.toLowerCase().includes('buy blocked') || c.toLowerCase().includes('bounce')));
});

test('CAS D: directionless ranging market defaults to NO TRADE with null prices and neutral scenario', () => {
  const result = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: 2650,
    marketTimestampUtc: '2026-12-20T12:00:00Z',
    marketTimestampAlgiers: '2026-12-20 13:00:00 DZ',
    spread: 0.3,
    validation: makeValidValidation('LIVE'),
    mtfDetails: [
      makeTf('D1', 'NEUTRAL'),
      makeTf('H4', 'NEUTRAL'),
      makeTf('H1', 'NEUTRAL'),
      makeTf('M15', 'NEUTRAL'),
      makeTf('M5', 'NEUTRAL'),
    ],
    dominantTrend: 'NEUTRAL',
    sessions: [],
    supports: [],
    resistances: [],
    newsRisk: lowNews,
  });
  assert.equal(result.direction, 'NO TRADE');
  assert.equal(result.entry_zone, null);
  assert.equal(result.stop_loss, null);
  assert.ok(result.alternative_scenarios?.neutral.reasonsNoSignal.length);
});

test('CAS E: approaching high-impact macro announcement triggers blackout risk filter', () => {
  const blackout: NewsRiskAssessment = {
    level: 'BLACKOUT',
    blockNewSetups: true,
    activeEvents: [{ title: 'FOMC Rate Decision', impact: 'HIGH', category: 'FOMC', scheduledAtUtc: '2026-12-20T12:15:00Z', scheduledAtAlgiers: '2026-12-20 13:15:00 DZ', actual: null, forecast: null, previous: null }],
    factsPublished: [],
    forecasts: [],
    interpretations: [],
    potentialRisks: ['FOMC within 15 minutes'],
    disclaimer: 'Blackout active.',
  };
  const result = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: 2650,
    marketTimestampUtc: '2026-12-20T12:00:00Z',
    marketTimestampAlgiers: '2026-12-20 13:00:00 DZ',
    spread: 0.2,
    validation: makeValidValidation('LIVE'),
    mtfDetails: [makeTf('D1', 'BULLISH'), makeTf('H4', 'BULLISH'), makeTf('H1', 'BULLISH'), makeTf('M15', 'BULLISH'), makeTf('M5', 'BULLISH')],
    dominantTrend: 'BULLISH',
    sessions: [],
    supports: [],
    resistances: [],
    newsRisk: blackout,
  });
  assert.equal(result.direction, 'NO TRADE');
  assert.equal(result.setup_type, 'NEWS_BLACKOUT_BLOCKED');
});

test('CAS F: stopped or stale price feed strictly blocks current analysis', () => {
  const result = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'STALE',
    marketPrice: 2650,
    marketTimestampUtc: '2026-12-19T12:00:00Z',
    marketTimestampAlgiers: '2026-12-19 13:00:00 DZ',
    spread: 0.3,
    validation: makeValidValidation('STALE'),
    mtfDetails: [makeTf('H4', 'BULLISH'), makeTf('H1', 'BULLISH'), makeTf('M15', 'BULLISH')],
    dominantTrend: 'BULLISH',
    sessions: [],
    supports: [],
    resistances: [],
    newsRisk: lowNews,
  });
  assert.equal(result.direction, 'NO TRADE');
  assert.equal(result.setup_type, 'DATA_GATE_BLOCKED');
  assert.equal(result.entry_zone, null);
});

test('CAS G: price already traversed entry zone detects overshoot invalidation', () => {
  assert.equal(checkEntryOvershoot('BUY', 2656.5, { low: 2648, high: 2652 }, 4), true);
  assert.equal(checkEntryOvershoot('BUY', 2651, { low: 2648, high: 2652 }, 4), false);
  assert.equal(checkEntryOvershoot('SELL', 2643.5, { low: 2648, high: 2652 }, 4), true);
  assert.equal(checkEntryOvershoot('SELL', 2649, { low: 2648, high: 2652 }, 4), false);
});

test('CAS H: contradictory timeframes emit contradictions and lower confluence score', () => {
  const aligned = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: 2650,
    marketTimestampUtc: '2026-12-20T12:00:00Z',
    marketTimestampAlgiers: '2026-12-20 13:00:00 DZ',
    spread: 0.2,
    validation: makeValidValidation('LIVE'),
    mtfDetails: [makeTf('D1', 'BULLISH'), makeTf('H4', 'BULLISH'), makeTf('H1', 'BULLISH'), makeTf('M15', 'BULLISH'), makeTf('M5', 'BULLISH')],
    dominantTrend: 'BULLISH',
    sessions: [],
    supports: [],
    resistances: [],
    newsRisk: lowNews,
  });

  const conflicting = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: 2650,
    marketTimestampUtc: '2026-12-20T12:00:00Z',
    marketTimestampAlgiers: '2026-12-20 13:00:00 DZ',
    spread: 0.2,
    validation: makeValidValidation('LIVE'),
    mtfDetails: [makeTf('D1', 'BEARISH'), makeTf('H4', 'BULLISH'), makeTf('H1', 'BEARISH'), makeTf('M15', 'BULLISH'), makeTf('M5', 'BULLISH')],
    dominantTrend: 'NEUTRAL',
    sessions: [],
    supports: [],
    resistances: [],
    newsRisk: lowNews,
  });

  assert.ok(conflicting.confluence_score.total < aligned.confluence_score.total);
  assert.ok(conflicting.contradictions.some((c) => c.toLowerCase().includes('contradict')));
});
