import test from 'node:test';
import assert from 'node:assert/strict';
import type { OhlcCandle } from '../../src/xauusd/types.ts';
import { validateMarketData } from '../market/validator.ts';
import { analyzeMultiTimeframe, selectConfirmedClosedCandles } from './multiTimeframe.ts';
import { evaluateXauusdDecision, runCoherenceCheck } from './decision.ts';
import { assessNewsRisk } from './newsRisk.ts';
import { buildSupportResistanceZones } from './supportResistance.ts';
import { analyzeMarketSessions } from './sessions.ts';

function trendSeries(count: number, step: number, tfMs: number, endMs: number): OhlcCandle[] {
  const start = endMs - count * tfMs;
  const list: OhlcCandle[] = [];
  let p = 2620;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.5) * 0.6;
    const open = p;
    const close = p + step + wave;
    const high = Math.max(open, close) + 1.1;
    const low = Math.min(open, close) - 1.1;
    const ts = start + i * tfMs;
    list.push({
      timestampMs: ts,
      timestampUtc: new Date(ts).toISOString(),
      timestampAlgiers: new Date(ts).toISOString(),
      open,
      high,
      low,
      close,
      volume: 120,
    });
    p = close;
  }
  return list;
}

test('selectConfirmedClosedCandles excludes still-forming M5 bar', () => {
  const now = Date.UTC(2026, 11, 20, 12, 2, 0);
  const candles: OhlcCandle[] = [
    { timestampMs: now - 10 * 60_000, timestampUtc: '', timestampAlgiers: '', open: 1, high: 2, low: 1, close: 1.5, volume: 10 },
    { timestampMs: now - 2 * 60_000, timestampUtc: '', timestampAlgiers: '', open: 1.5, high: 2, low: 1, close: 1.8, volume: 10 },
  ];
  const res = selectConfirmedClosedCandles(candles, 'M5', now);
  assert.equal(res.excludedLiveBar, true);
  assert.equal(res.closed.length, 1);
});

test('decision engine outputs NO TRADE with strictly null prices when unconfigured', () => {
  const validation = validateMarketData({
    timeframe: 'M15',
    quote: null,
    candles: [],
    providerConfigured: false,
  });
  const result = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'DATA FEED NOT CONFIGURED',
    marketPrice: null,
    marketTimestampUtc: null,
    marketTimestampAlgiers: null,
    spread: null,
    validation,
    mtfDetails: [],
    dominantTrend: 'NEUTRAL',
    sessions: [],
    supports: [],
    resistances: [],
    newsRisk: assessNewsRisk(null),
  });
  assert.equal(result.direction, 'NO TRADE');
  assert.equal(result.entry_zone, null);
  assert.equal(result.stop_loss, null);
  assert.equal(result.take_profit_1, null);
  assert.equal(result.take_profit_2, null);
  assert.equal(result.take_profit_3, null);
  assert.equal(result.coherence_check.passed, true);
  assert.match(result.confluence_score.disclaimer, /NOT a probability of winning/i);
});

test('anti-error rule: bullish H4/H1 blocks premature SELL on momentary bearish M5 bars', () => {
  const now = Date.UTC(2026, 11, 18, 16, 0, 0);
  const d1 = trendSeries(70, 1.5, 86_400_000, now - 86_400_000);
  const h4 = trendSeries(70, 0.9, 4 * 3_600_000, now - 4 * 3_600_000);
  const h1 = trendSeries(70, 0.6, 3_600_000, now - 3_600_000);
  const m15 = trendSeries(70, -0.35, 15 * 60_000, now - 15 * 60_000);
  const m5 = trendSeries(70, -0.25, 5 * 60_000, now - 5 * 60_000);

  const mtf = analyzeMultiTimeframe(
    {
      D1: { candles: d1, status: 'LIVE' },
      H4: { candles: h4, status: 'LIVE' },
      H1: { candles: h1, status: 'LIVE' },
      M15: { candles: m15, status: 'LIVE' },
      M5: { candles: m5, status: 'LIVE' },
    },
    now,
  );
  const price = m15[m15.length - 1].close;
  const validation = validateMarketData({
    timeframe: 'M15',
    quote: null,
    candles: m15,
    providerConfigured: true,
    receivedSymbol: 'XAU/USD',
    nowMs: now,
  });

  const decision = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: price,
    marketTimestampUtc: new Date(now).toISOString(),
    marketTimestampAlgiers: new Date(now).toISOString(),
    spread: 0.3,
    validation,
    mtfDetails: mtf.details,
    dominantTrend: mtf.dominant,
    sessions: analyzeMarketSessions(m15, 2, now),
    supports: [],
    resistances: [],
    newsRisk: assessNewsRisk(null),
    nowMs: now,
  });

  assert.notEqual(decision.direction, 'SELL');
});

test('high-impact news blackout blocks new setups', () => {
  const now = Date.UTC(2026, 11, 18, 13, 20, 0);
  const candles = trendSeries(80, 0.8, 15 * 60_000, now - 15 * 60_000);
  const mtf = analyzeMultiTimeframe({ D1: { candles, status: 'LIVE' }, H4: { candles, status: 'LIVE' }, H1: { candles, status: 'LIVE' }, M15: { candles, status: 'LIVE' } }, now);
  const validation = validateMarketData({ timeframe: 'M15', quote: null, candles, providerConfigured: true, receivedSymbol: 'XAU/USD', nowMs: now });
  const newsRisk = assessNewsRisk(
    {
      status: 'AVAILABLE',
      message: 'ok',
      fetchedAtUtc: new Date(now).toISOString(),
      fetchedAtAlgiers: new Date(now).toISOString(),
      providers: [],
      macroIndicators: [],
      news: [],
      calendar: [
        {
          id: 'fomc-1',
          title: 'FOMC Rate Decision',
          country: 'US',
          currency: 'USD',
          impact: 'HIGH',
          category: 'FOMC',
          scheduledAtUtc: '2026-12-18T13:30:00Z',
          scheduledAtAlgiers: '2026-12-18T14:30:00 DZ',
          actual: null,
          forecast: '4.50%',
          previous: '4.50%',
          source: 'Calendar',
        },
      ],
      trackedTopics: ['FOMC'],
    },
    30,
    now,
  );
  assert.equal(newsRisk.blockNewSetups, true);

  const decision = evaluateXauusdDecision({
    timeframe: 'M15',
    dataStatus: 'LIVE',
    marketPrice: candles[candles.length - 1].close,
    marketTimestampUtc: new Date(now).toISOString(),
    marketTimestampAlgiers: new Date(now).toISOString(),
    spread: 0.3,
    validation,
    mtfDetails: mtf.details,
    dominantTrend: mtf.dominant,
    sessions: [],
    supports: buildSupportResistanceZones([], null).supports,
    resistances: [],
    newsRisk,
    nowMs: now,
  });

  assert.equal(decision.direction, 'NO TRADE');
  assert.equal(decision.setup_type, 'NEWS_BLACKOUT_BLOCKED');
  assert.equal(runCoherenceCheck(decision).passed, true);
});
