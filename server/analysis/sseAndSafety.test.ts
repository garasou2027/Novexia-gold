import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';
import { evaluateXauusdDecision } from './decision.ts';
import type { IndicatorSnapshot, MarketStructureReport, NewsRiskAssessment, TimeframeAnalysis } from '../../src/xauusd/analysisTypes.ts';
import { DEFAULT_INDICATOR_CONFIG } from '../../src/xauusd/analysisTypes.ts';
import type { FeedStatus, ValidationReport } from '../../src/xauusd/types.ts';

function makeValidation(status: FeedStatus, valid = true): ValidationReport {
  return {
    instrument: 'XAUUSD',
    timeframe: 'M15',
    isValidForAnalysis: valid,
    status,
    checkedAtUtc: '23/12/2026 18:00:00 UTC',
    checkedAtAlgiers: '23/12/2026 19:00:00 DZ (UTC+1)',
    totalCandles: 120,
    missingGapCount: 0,
    duplicateCount: 0,
    incoherentCount: 0,
    outlierCount: 0,
    missingFieldCount: 0,
    outOfOrderCount: 0,
    blockingReasons: [],
    checks: [],
  };
}

function makeFakeIndicators(candleCount: number): IndicatorSnapshot {
  return {
    config: DEFAULT_INDICATOR_CONFIG,
    candleCount,
    closedCandleCount: candleCount,
    trend: {
      ema9: 3600, ema20: 3598, ema50: 3590, ema100: 3580, ema200: 3570,
      sma20: 3597, sma50: 3589, sma100: null, sma200: null,
      vwap: 3595, vwapVolumeNote: 'tick',
      ichimoku: { tenkanSen: 3599, kijunSen: 3595, senkouSpanA: 3596, senkouSpanB: 3590, chikouSpan: 3602, cloudBias: 'BULLISH' },
      parabolicSar: { value: 3590, trend: 'BULLISH' },
    },
    momentum: {
      rsi14: 58,
      macd: { line: 1.5, signal: 1.0, histogram: 0.5 },
      stochastic: { k: 60, d: 55 },
      cci20: 45,
      williamsR: -35,
      roc12: 0.4,
      adx: { adx: 28, plusDi: 26, minusDi: 14 },
    },
    volatility: {
      atr14: 4.2,
      atrRatio: 1.0,
      bollinger: { upper: 3610, middle: 3598, lower: 3586, width: 24, squeeze: false },
      donchian: { upper: 3612, lower: 3584, middle: 3598 },
      keltner: { upper: 3608, middle: 3598, lower: 3588 },
      volatilityCompression: false,
    },
  };
}

const emptyNews: NewsRiskAssessment = {
  level: 'LOW',
  blockNewSetups: false,
  potentialRisks: [],
  factsPublished: [],
  summary: 'OK',
  upcomingEvents: [],
};

const bullStruct: MarketStructureReport = {
  timeframe: 'M15',
  bias: 'BULLISH',
  events: [],
  zones: [],
  swings: [],
  lastReversal: null,
};

test('formatDualTimestamp converts UTC to Africa/Algiers UTC+1 exactly', () => {
  const ts = Date.UTC(2026, 11, 23, 18, 49, 43);
  const dual = formatDualTimestamp(ts);
  assert.equal(dual.utc, '23/12/2026 18:49:43 UTC');
  assert.equal(dual.algiers, '23/12/2026 19:49:43 DZ (UTC+1)');
});

test('evaluateXauusdDecision strictly forbids BUY/SELL on STALE, ERROR, or incomplete (<30 candles) data', () => {
  const makeTf = (candleCount: number): TimeframeAnalysis => ({
    timeframe: 'M15',
    direction: 'BULLISH',
    momentum: 'BULLISH',
    structureBias: 'BULLISH',
    closedCandleExcludedLiveBar: false,
    candleCount,
    indicators: makeFakeIndicators(candleCount),
    structure: bullStruct,
    summary: 'bull',
  });

  for (const status of ['STALE', 'ERROR', 'DATA FEED NOT CONFIGURED'] as FeedStatus[]) {
    const res = evaluateXauusdDecision({
      timeframe: 'M15',
      dataStatus: status,
      marketPrice: 3605.42,
      marketTimestampUtc: '23/12/2026 18:00:00 UTC',
      marketTimestampAlgiers: '23/12/2026 19:00:00 DZ (UTC+1)',
      spread: null,
      validation: makeValidation(status, true), // even if caller wrongly sets valid=true
      mtfDetails: [makeTf(120)],
      dominantTrend: 'BULLISH',
      sessions: [],
      supports: [],
      resistances: [],
      newsRisk: emptyNews,
    });
    assert.equal(res.direction, 'NO TRADE', `Expected NO TRADE for ${status}`);
    assert.equal(res.setup_type, 'DATA_GATE_BLOCKED');
    assert.equal(res.entry_zone, null);
    assert.equal(res.stop_loss, null);
    assert.ok(res.contradictions.some((c) => /PATIENTER|indisponibles|obsolètes/i.test(c)));
  }

  const incompleteRes = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: 3605.42,
    marketTimestampUtc: '23/12/2026 18:00:00 UTC',
    marketTimestampAlgiers: '23/12/2026 19:00:00 DZ (UTC+1)',
    spread: null,
    validation: makeValidation('LIVE', true),
    mtfDetails: [makeTf(12)],
    dominantTrend: 'BULLISH',
    sessions: [],
    supports: [],
    resistances: [],
    newsRisk: emptyNews,
  });
  assert.equal(incompleteRes.direction, 'NO TRADE');
  assert.equal(incompleteRes.setup_type, 'DATA_GATE_BLOCKED');
  assert.ok(incompleteRes.contradictions.some((c) => /incomplet|12\/30/i.test(c)));
});
