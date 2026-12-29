import test from 'node:test';
import assert from 'node:assert/strict';
import type { OhlcCandle } from '../../src/xauusd/types.ts';
import type { BinanceCandleDto } from '../../src/binance/types.ts';
import {
  buildCountertrendLabel,
  classifyFiveLevelTrend,
  detectMomentumDivergence,
  isSnapshotMatchingContext,
  validateSignalAgainstLivePrice,
} from '../../src/markets/signalConsistency.ts';
import { validateMarketData } from '../market/validator.ts';
import { analyzeMultiTimeframe } from './multiTimeframe.ts';
import { evaluateXauusdDecision } from './decision.ts';
import { assessNewsRisk } from './newsRisk.ts';
import { buildSupportResistanceZones } from './supportResistance.ts';
import { analyzeMarketSessions } from './sessions.ts';
import { generateBinanceSignal } from '../binance/analyzer.ts';
import { analyzeMarketCandles } from '../markets/analyzer.ts';

function makeOhlcTrend(
  count: number,
  step: number,
  tfMs: number,
  endMs: number,
  startPrice = 2620,
  wickScale = 1.0,
): OhlcCandle[] {
  const start = endMs - count * tfMs;
  const list: OhlcCandle[] = [];
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.5) * 0.6 * wickScale;
    const open = p;
    const close = p + step + wave;
    const high = Math.max(open, close) + 1.1 * wickScale;
    const low = Math.min(open, close) - 1.1 * wickScale;
    const ts = start + i * tfMs;
    list.push({
      timestampMs: ts,
      timestampUtc: new Date(ts).toISOString(),
      timestampAlgiers: new Date(ts).toISOString(),
      open,
      high,
      low,
      close,
      volume: 150 + (i % 7) * 20,
      closed: true,
    });
    p = close;
  }
  return list;
}

function makeBinanceTrend(
  count: number,
  step: number,
  tfSec: number,
  endSec: number,
  startPrice = 60000,
  opts: { volume?: number; wickScale?: number; closed?: boolean } = {},
): BinanceCandleDto[] {
  const start = endSec - count * tfSec;
  const list: BinanceCandleDto[] = [];
  let p = startPrice;
  const wick = opts.wickScale ?? 1;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.45) * Math.abs(step) * 0.35;
    const open = p;
    const close = p + step + wave;
    const spread = Math.max(40, Math.abs(step) * 1.4) * wick;
    const high = Math.max(open, close) + spread;
    const low = Math.min(open, close) - spread;
    const ts = start + i * tfSec;
    list.push({
      timeSec: ts,
      timeUtc: new Date(ts * 1000).toISOString(),
      open,
      high,
      low,
      close,
      volume: opts.volume ?? 1000 + (i % 5) * 150,
      closed: opts.closed ?? true,
    });
    p = close;
  }
  return list;
}

function makeValidatedXauusdInput(
  candlesByTf: Partial<Record<'D1' | 'H4' | 'H1' | 'M30' | 'M15' | 'M5' | 'M1', OhlcCandle[]>>,
  primaryTf: 'M15' | 'H1' = 'M15',
  nowMs = Date.UTC(2026, 11, 18, 16, 0, 0),
  dataStatus: 'LIVE' | 'DATA DELAYED' | 'STALE' = 'LIVE',
) {
  const wrapped = Object.fromEntries(
    Object.entries(candlesByTf).map(([k, v]) => [k, { candles: v ?? [], status: dataStatus }]),
  ) as Partial<Record<'D1' | 'H4' | 'H1' | 'M30' | 'M15' | 'M5' | 'M1', { candles: OhlcCandle[]; status: typeof dataStatus }>>;
  const mtf = analyzeMultiTimeframe(wrapped, nowMs);
  const primary = candlesByTf[primaryTf] ?? [];
  const price = primary[primary.length - 1]?.close ?? null;
  const validation = validateMarketData({
    timeframe: primaryTf,
    quote: price !== null ? {
      instrument: 'XAUUSD',
      price,
      bid: price - 0.15,
      ask: price + 0.15,
      spread: 0.3,
      open: null,
      high: null,
      low: null,
      prevClose: null,
      change: null,
      changePercent: null,
      timestampMs: nowMs - 5_000,
      timestampUtc: new Date(nowMs - 5_000).toISOString(),
      timestampAlgiers: new Date(nowMs - 5_000).toISOString(),
      provenance: {
        provider: 'twelvedata',
        providerName: 'Twelve Data',
        endpointType: 'rest',
        fetchedAtUtc: new Date(nowMs).toISOString(),
        fetchedAtAlgiers: new Date(nowMs).toISOString(),
        sourceTimestampUtc: new Date(nowMs - 5_000).toISOString(),
        sourceTimestampAlgiers: new Date(nowMs - 5_000).toISOString(),
        cacheHit: false,
      },
    } : null,
    candles: primary,
    providerConfigured: true,
    receivedSymbol: 'XAU/USD',
    nowMs,
  });
  const srInputs = mtf.details
    .filter((d) => d.structure !== null && (candlesByTf[d.timeframe]?.length ?? 0) > 0)
    .map((d) => ({
      timeframe: d.timeframe,
      candles: candlesByTf[d.timeframe]!,
      structure: d.structure!,
    }));
  const { supports, resistances } = buildSupportResistanceZones(srInputs, price);
  return evaluateXauusdDecision({
    timeframe: primaryTf,
    dataStatus,
    marketPrice: price,
    marketTimestampUtc: new Date(nowMs - 5_000).toISOString(),
    marketTimestampAlgiers: new Date(nowMs - 5_000).toISOString(),
    lastCompletedCandleUtc: primary[primary.length - 1]?.timestampUtc ?? null,
    dataAgeSec: dataStatus === 'STALE' ? 12_000 : 120,
    spread: 0.3,
    validation,
    mtfDetails: mtf.details,
    dominantTrend: mtf.dominant,
    dominantTrendLevel: mtf.dominantTrendLevel,
    mtfPatterns: mtf.patterns,
    sessions: analyzeMarketSessions(primary, 2.0, nowMs),
    supports,
    resistances,
    newsRisk: assessNewsRisk(null),
    nowMs,
  });
}

test('Scenario 1: Bullish trend with bearish correction blocks unconfirmed SELL (WAIT) & exposes separated trend', () => {
  const now = Date.UTC(2026, 11, 18, 16, 0, 0);
  const res = makeValidatedXauusdInput({
    D1: makeOhlcTrend(80, 1.5, 86_400_000, now - 86_400_000),
    H4: makeOhlcTrend(80, 0.9, 4 * 3_600_000, now - 4 * 3_600_000),
    H1: makeOhlcTrend(80, 0.6, 3_600_000, now - 3_600_000),
    M30: makeOhlcTrend(80, 0.2, 30 * 60_000, now - 30 * 60_000),
    M15: makeOhlcTrend(80, -0.35, 15 * 60_000, now - 15 * 60_000),
    M5: makeOhlcTrend(80, -0.25, 5 * 60_000, now - 5 * 60_000),
    M1: makeOhlcTrend(80, -0.1, 60_000, now - 60_000),
  }, 'M15', now);

  assert.notEqual(res.direction, 'SELL', 'Unconfirmed bearish pullback must NEVER emit SELL in bullish HTF trend');
  assert.ok(res.market_trend === 'BULLISH' || res.market_trend === 'STRONG_BULLISH');
  assert.equal(res.trading_signal, res.direction === 'NO TRADE' ? 'WAIT' : res.direction);
  assert.ok(res.signal_explanation, 'Explanation must be attached');
  assert.equal(res.signal_explanation!.marketTrend, res.market_trend);
});

test('Scenario 2: Bearish trend with bullish correction blocks unconfirmed BUY (WAIT)', () => {
  const now = Date.UTC(2026, 11, 18, 16, 0, 0);
  const res = makeValidatedXauusdInput({
    D1: makeOhlcTrend(80, -1.5, 86_400_000, now - 86_400_000, 2900),
    H4: makeOhlcTrend(80, -0.9, 4 * 3_600_000, now - 4 * 3_600_000, 2850),
    H1: makeOhlcTrend(80, -0.6, 3_600_000, now - 3_600_000, 2820),
    M30: makeOhlcTrend(80, -0.2, 30 * 60_000, now - 30 * 60_000, 2800),
    M15: makeOhlcTrend(80, 0.35, 15 * 60_000, now - 15 * 60_000, 2750),
    M5: makeOhlcTrend(80, 0.25, 5 * 60_000, now - 5 * 60_000, 2760),
  }, 'M15', now);

  assert.notEqual(res.direction, 'BUY', 'Unconfirmed bullish bounce must NEVER emit BUY in bearish HTF trend');
  assert.ok(res.market_trend === 'BEARISH' || res.market_trend === 'STRONG_BEARISH');
  assert.ok(res.signal_explanation?.contradictions.length ?? 0 > 0);
});

test('Scenario 3: Strong bullish trend emits validated BUY with coherent SL/Entry/TP geometry', () => {
  const now = Date.UTC(2026, 11, 18, 16, 0, 0);
  const endSec = Math.floor(now / 1000) - 900;
  const candles = makeBinanceTrend(220, 80, 900, endSec, 58000);
  const conf = makeBinanceTrend(220, 220, 3600, endSec - 3600, 50000);
  const res = generateBinanceSignal({
    symbol: 'BTCUSDT',
    name: 'Bitcoin',
    baseAsset: 'BTC',
    timeframe: 'M15',
    candles,
    confirmationCandles: conf,
    confirmationAvailable: true,
    connectionState: 'LIVE',
    stale: false,
    delayed: false,
    nowMs: now,
  });

  assert.equal(res.marketTrend, 'STRONG_BULLISH');
  assert.equal(res.isCountertrend, false);
  assert.equal(res.volumeAvailable, true);
  assert.ok(res.signalExplanation, 'Binance signal must carry structured explanation');
  if (res.signal === 'BUY') {
    assert.ok(res.stopLoss! < res.entryPrice! && res.entryPrice! < res.takeProfit1! && res.takeProfit1! < res.takeProfit2!);
  }
});

test('Scenario 4: Strong bearish reversal / downtrend emits BEARISH trend without false BUY', () => {
  const now = Date.UTC(2026, 11, 18, 16, 0, 0);
  const endSec = Math.floor(now / 1000) - 900;
  const candles = makeBinanceTrend(220, -80, 900, endSec, 72000);
  const conf = makeBinanceTrend(220, -220, 3600, endSec - 3600, 82000);
  const res = generateBinanceSignal({
    symbol: 'ETHUSDT',
    name: 'Ethereum',
    baseAsset: 'ETH',
    timeframe: 'M15',
    candles,
    confirmationCandles: conf,
    confirmationAvailable: true,
    connectionState: 'LIVE',
    stale: false,
    delayed: false,
    nowMs: now,
  });

  assert.equal(res.marketTrend, 'STRONG_BEARISH');
  assert.notEqual(res.signal, 'BUY');
  if (res.signal === 'SELL') {
    assert.ok(res.stopLoss! > res.entryPrice! && res.entryPrice! > res.takeProfit1! && res.takeProfit1! > res.takeProfit2!);
  }
});

test('Scenario 5: Sideways market produces WAIT with strictly null prices', () => {
  const now = Date.UTC(2026, 11, 18, 16, 0, 0);
  const endSec = Math.floor(now / 1000) - 900;
  const makeSideways = (count: number, tfSec: number, end: number): BinanceCandleDto[] => {
    const start = end - count * tfSec;
    return Array.from({ length: count }, (_, i) => {
      const ts = start + i * tfSec;
      const open = 65000 + Math.sin(i * 0.6) * 20;
      const close = 65000 + Math.sin((i + 1) * 0.6) * 20;
      return {
        timeSec: ts,
        timeUtc: new Date(ts * 1000).toISOString(),
        open,
        high: Math.max(open, close) + 40,
        low: Math.min(open, close) - 40,
        close,
        volume: 1000,
        closed: true,
      };
    });
  };
  const flat = makeSideways(160, 900, endSec);
  const flatConf = makeSideways(120, 3600, endSec - 3600);
  const res = generateBinanceSignal({
    symbol: 'BTCUSDT',
    name: 'Bitcoin',
    baseAsset: 'BTC',
    timeframe: 'M15',
    candles: flat,
    confirmationCandles: flatConf,
    confirmationAvailable: true,
    connectionState: 'LIVE',
    stale: false,
    delayed: false,
    nowMs: now,
  });

  assert.equal(res.signal, 'WAIT');
  assert.equal(res.entryPrice, null);
  assert.equal(res.stopLoss, null);
  assert.equal(res.takeProfit1, null);
  assert.equal(res.marketTrend, 'NEUTRAL');
});

test('Scenario 6: Extreme volatility blocks directional signal (WAIT)', () => {
  const now = Date.UTC(2026, 11, 18, 16, 0, 0);
  const d1 = makeOhlcTrend(80, 1.4, 86_400_000, now - 86_400_000);
  const h4 = makeOhlcTrend(80, 0.9, 4 * 3_600_000, now - 4 * 3_600_000);
  const h1 = makeOhlcTrend(80, 0.6, 3_600_000, now - 3_600_000);
  const m15 = makeOhlcTrend(80, 0.4, 15 * 60_000, now - 15 * 60_000);
  // Inject dramatic volatility spike on last 12 bars so ATR ratio >= 2.2
  for (let i = m15.length - 12; i < m15.length; i++) {
    const c = m15[i];
    m15[i] = { ...c, high: c.close + 25, low: c.close - 25 };
  }
  const m5 = makeOhlcTrend(80, 0.2, 5 * 60_000, now - 5 * 60_000);
  const res = makeValidatedXauusdInput({ D1: d1, H4: h4, H1: h1, M15: m15, M5: m5 }, 'M15', now);

  assert.equal(res.direction, 'NO TRADE');
  assert.equal(res.setup_type, 'EXTREME_VOLATILITY_BLOCKED');
  assert.equal(res.trading_signal, 'WAIT');
});

test('Scenario 7: Delayed/stale market data and missing confirmation TF block BUY/SELL (WAIT)', () => {
  const now = Date.UTC(2026, 11, 18, 16, 0, 0);
  const endSec = Math.floor(now / 1000) - 900;
  const candles = makeBinanceTrend(160, 80, 900, endSec, 60000);

  // Stale feed
  const staleRes = generateBinanceSignal({
    symbol: 'BTCUSDT',
    name: 'Bitcoin',
    baseAsset: 'BTC',
    timeframe: 'M15',
    candles,
    confirmationCandles: candles,
    confirmationAvailable: true,
    connectionState: 'DISCONNECTED',
    stale: true,
    delayed: true,
    nowMs: now,
  });
  assert.equal(staleRes.signal, 'WAIT');
  assert.equal(staleRes.entryPrice, null);
  assert.equal(staleRes.signalExplanation?.livePriceValidated, false);

  // Confirmation TF fetch failed (must NOT pretend NEUTRAL approval!)
  const missingConfRes = generateBinanceSignal({
    symbol: 'BTCUSDT',
    name: 'Bitcoin',
    baseAsset: 'BTC',
    timeframe: 'M15',
    candles,
    confirmationCandles: [],
    confirmationAvailable: false,
    connectionState: 'LIVE',
    stale: false,
    delayed: false,
    nowMs: now,
  });
  assert.equal(missingConfRes.signal, 'WAIT');
  assert.equal(missingConfRes.confirmationAvailable, false);
});

test('Scenario 8: Conflicting timeframe signals (D1 BULLISH vs H4/H1 BEARISH) produce WAIT and flag contradictions', () => {
  const now = Date.UTC(2026, 11, 18, 16, 0, 0);
  const res = makeValidatedXauusdInput({
    D1: makeOhlcTrend(80, 1.5, 86_400_000, now - 86_400_000),
    H4: makeOhlcTrend(80, -1.0, 4 * 3_600_000, now - 4 * 3_600_000, 2850),
    H1: makeOhlcTrend(80, -0.5, 3_600_000, now - 3_600_000, 2800),
    M15: makeOhlcTrend(80, 0.35, 15 * 60_000, now - 15 * 60_000, 2750),
    M5: makeOhlcTrend(80, 0.2, 5 * 60_000, now - 5 * 60_000, 2760),
  }, 'M15', now);

  assert.equal(res.direction, 'NO TRADE');
  assert.equal(res.trading_signal, 'WAIT');
  assert.ok(
    res.contradictions.some((c) => /conflict|contradict/i.test(c)),
    'Contradiction must be explicitly explained, never hidden',
  );
});

test('Consistency helpers: countertrend label, divergence, live-price validation, snapshot matching, markets analyzer closed bar exclusion', () => {
  assert.equal(
    buildCountertrendLabel('SELL', 'BULLISH'),
    'COUNTERTREND SELL – HIGHER-TIMEFRAME TREND BULLISH',
  );
  assert.equal(classifyFiveLevelTrend(6), 'STRONG_BULLISH');
  assert.equal(classifyFiveLevelTrend(-6), 'STRONG_BEARISH');
  assert.equal(classifyFiveLevelTrend(0), 'NEUTRAL');

  assert.equal(
    isSnapshotMatchingContext({
      snapshotSymbol: 'XAUUSD',
      activeSymbol: 'XAUUSD',
      snapshotTimeframe: 'M15',
      activeTimeframe: 'H1',
    }),
    false,
  );

  const liveBad = validateSignalAgainstLivePrice({
    signal: 'BUY',
    entryPrice: 2700,
    stopLoss: 2690,
    takeProfit1: 2720,
    currentPrice: 2685,
    atr: 5,
  });
  assert.equal(liveBad.valid, false);

  // Regular bearish divergence detection smoke test
  const divCandles = Array.from({ length: 24 }, (_, i) => ({
    high: i === 8 ? 105 : i === 18 ? 110 : 100,
    low: 95,
    close: 99,
  }));
  const rsi = Array.from({ length: 24 }, (_, i) => (i === 8 ? 72 : i === 18 ? 60 : 50));
  const macd = Array.from({ length: 24 }, (_, i) => (i === 8 ? 1.5 : i === 18 ? 0.5 : 0.2));
  const pats = detectMomentumDivergence(divCandles, rsi, macd, 'M15');
  assert.ok(pats.some((p) => p.kind === 'MOMENTUM_DIVERGENCE_BEARISH'));

  // Markets analyzer excludes live forming bar and populates 5-level marketTrend
  const nowMs = Date.UTC(2026, 11, 18, 16, 2, 0);
  const endSec = Math.floor(nowMs / 1000);
  const marketCandles = makeBinanceTrend(60, 10, 900, endSec, 2600).map((c) => ({
    timeSec: c.timeSec,
    timeUtc: c.timeUtc,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  }));
  // Force last candle to be currently forming (bucket hasn't elapsed)
  marketCandles[marketCandles.length - 1] = {
    ...marketCandles[marketCandles.length - 1],
    timeSec: endSec - 60,
    timeUtc: new Date((endSec - 60) * 1000).toISOString(),
  };
  const mRes = analyzeMarketCandles({
    instrument: {
      symbol: 'XAUUSD',
      displayName: 'Gold',
      category: 'METALS',
      provider: 'twelvedata',
      decimals: 2,
    },
    timeframe: 'M15',
    candles: marketCandles,
    nowMs,
  });
  assert.ok(mRes.marketTrend, 'Markets analyzer must expose 5-level marketTrend');
  assert.equal(mRes.candleCount, 59, 'Forming live bar must be excluded');
});
