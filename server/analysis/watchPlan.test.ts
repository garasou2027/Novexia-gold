import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWaitWatchPlan } from './watchPlan.ts';
import { computeChartOverlays } from './chartOverlays.ts';
import type { NewsRiskAssessment, PriceZone } from '../../src/xauusd/analysisTypes.ts';
import type { OhlcCandle } from '../../src/xauusd/types.ts';

function makeNewsRisk(block = false): NewsRiskAssessment {
  return {
    level: block ? 'HIGH' : 'LOW',
    scorePenalty: block ? 100 : 0,
    blockNewSetups: block,
    activeEvents: [],
    upcomingHighImpact: [],
    explanation: block ? 'Blackout macro' : 'Aucune news critique',
  };
}

function makeZone(kind: PriceZone['kind'], low: number, high: number): PriceZone {
  return {
    id: `${kind}-${low}-${high}`,
    kind,
    priceLow: low,
    priceHigh: high,
    midpoint: (low + high) / 2,
    timeframe: 'M15',
    strength: 75,
    touches: 3,
    label: kind,
    detectedAtUtc: '21/12/2026 08:00:00 UTC',
  };
}

test('buildWaitWatchPlan refuses to fabricate prices when marketPrice is null', () => {
  const plan = buildWaitWatchPlan({
    marketPrice: null,
    atr: null,
    timeframe: 'M15',
    dominantTrend: 'NEUTRAL',
    supports: [],
    resistances: [],
    contradictions: ['Flux déconnecté'],
    newsRisk: makeNewsRisk(false),
  });
  assert.equal(plan.currentPrice, null);
  assert.equal(plan.watchPrice, null);
  assert.equal(plan.watchZone, null);
  assert.equal(plan.confirmationDirection, 'NONE');
  assert.equal(plan.status, 'ACTIVE');
});

test('buildWaitWatchPlan anchors bullish and bearish watch zones on real S/R', () => {
  const res = makeZone('RESISTANCE', 3674, 3677);
  const sup = makeZone('SUPPORT', 3662, 3665);

  const bullPlan = buildWaitWatchPlan({
    marketPrice: 3670,
    atr: 2.5,
    timeframe: 'M15',
    dominantTrend: 'BULLISH',
    supports: [sup],
    resistances: [res],
    contradictions: ['En attente de clôture M5'],
    newsRisk: makeNewsRisk(false),
  });
  assert.equal(bullPlan.confirmationDirection, 'BULLISH');
  assert.equal(bullPlan.watchPrice, 3677);
  assert.deepEqual(bullPlan.watchZone, { low: 3674, high: 3677 });
  assert.equal(bullPlan.watchTimeframe, 'M5');

  const bearPlan = buildWaitWatchPlan({
    marketPrice: 3670,
    atr: 2.5,
    timeframe: 'M15',
    dominantTrend: 'BEARISH',
    supports: [sup],
    resistances: [res],
    contradictions: ['Divergence H1'],
    newsRisk: makeNewsRisk(false),
  });
  assert.equal(bearPlan.confirmationDirection, 'BEARISH');
  assert.equal(bearPlan.watchPrice, 3662);
  assert.deepEqual(bearPlan.watchZone, { low: 3662, high: 3665 });
});

test('buildWaitWatchPlan sets NONE direction during news blackout', () => {
  const plan = buildWaitWatchPlan({
    marketPrice: 3670,
    atr: 3.1,
    timeframe: 'M15',
    dominantTrend: 'BULLISH',
    supports: [makeZone('SUPPORT', 3662, 3665)],
    resistances: [makeZone('RESISTANCE', 3675, 3678)],
    contradictions: ['Publication CPI imminente'],
    newsRisk: makeNewsRisk(true),
  });
  assert.equal(plan.confirmationDirection, 'NONE');
  assert.match(plan.exactCondition, /blackout|macroéconomique/i);
});

test('computeChartOverlays outputs bounded Stochastic and ADX series', () => {
  const candles: OhlcCandle[] = [];
  const start = Date.UTC(2026, 11, 20, 0, 0, 0);
  for (let i = 0; i < 80; i++) {
    const base = 3650 + i * 0.4 + Math.sin(i / 4) * 3;
    const high = base + 2.2;
    const low = base - 1.9;
    candles.push({
      timestampMs: start + i * 15 * 60 * 1000,
      timestampUtc: new Date(start + i * 15 * 60 * 1000).toISOString(),
      timestampAlgiers: new Date(start + i * 15 * 60 * 1000).toISOString(),
      open: base - 0.3,
      high,
      low,
      close: base + 0.5,
      volume: null,
    });
  }

  const overlays = computeChartOverlays({
    candles,
    timeframe: 'M15',
    dataStatus: 'LIVE',
    supports: [],
    resistances: [],
    structure: null,
  });

  assert.equal(overlays.volumeAvailable, false);
  assert.equal(overlays.series.stochK.length, 80);
  assert.equal(overlays.series.stochD.length, 80);
  assert.equal(overlays.series.adx14.length, 80);
  assert.equal(overlays.series.plusDi14.length, 80);
  assert.equal(overlays.series.minusDi14.length, 80);

  const validK = overlays.series.stochK.filter((v): v is number => v !== null);
  const validD = overlays.series.stochD.filter((v): v is number => v !== null);
  const validAdx = overlays.series.adx14.filter((v): v is number => v !== null);
  assert.ok(validK.length > 50, 'expected stochastic %K values');
  assert.ok(validD.length > 45, 'expected stochastic %D values');
  assert.ok(validAdx.length > 35, 'expected ADX14 values');

  for (const v of [...validK, ...validD, ...validAdx]) {
    assert.ok(v >= 0 && v <= 100, `oscillator value out of [0,100]: ${v}`);
  }
});
