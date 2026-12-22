import type { FeedStatus, OhlcCandle, Timeframe } from '../../src/xauusd/types.ts';
import type { TimeframeAnalysis, TrendBias } from '../../src/xauusd/analysisTypes.ts';
import { getTimeframeMs } from '../../src/xauusd/timeframes.ts';
import { computeAllIndicators } from './indicators.ts';
import { analyzeMarketStructure } from './structure.ts';

export const MTF_ORDER: readonly Timeframe[] = ['D1', 'H4', 'H1', 'M30', 'M15', 'M5', 'M1'];

const MTF_ROLES: Record<Timeframe, string> = {
  D1: 'Macro context & dominant trend',
  H4: 'Primary direction & major zones',
  H1: 'Trend confirmation & structure',
  M30: 'Intermediate context',
  M15: 'Scenario preparation',
  M5: 'Entry point confirmation (closed bars only)',
  M1: 'Optional micro precision',
};

/**
 * Excludes a still-forming candle if its bucket has not elapsed yet at `nowMs`.
 * Guarantees an in-progress M5 bar is NEVER used as definitive confirmation.
 */
export function selectConfirmedClosedCandles(
  candles: OhlcCandle[],
  timeframe: Timeframe,
  nowMs = Date.now(),
): { closed: OhlcCandle[]; excludedLiveBar: boolean } {
  if (candles.length === 0) return { closed: [], excludedLiveBar: false };
  const last = candles[candles.length - 1];
  const bucketMs = getTimeframeMs(timeframe);
  if (nowMs - last.timestampMs < bucketMs) {
    return { closed: candles.slice(0, -1), excludedLiveBar: true };
  }
  return { closed: candles, excludedLiveBar: false };
}

function deriveTrendDirection(
  ema20: number | null,
  ema50: number | null,
  close: number,
  structureBias: TrendBias,
): { direction: TrendBias; strength: number } {
  let score = 0;
  if (ema20 !== null && ema50 !== null) {
    if (close > ema20 && ema20 > ema50) score += 2;
    else if (close < ema20 && ema20 < ema50) score -= 2;
    else if (close > ema50) score += 1;
    else if (close < ema50) score -= 1;
  }
  if (structureBias === 'BULLISH') score += 2;
  else if (structureBias === 'BEARISH') score -= 2;

  const strength = Math.min(100, Math.abs(score) * 25);
  const direction: TrendBias = score >= 2 ? 'BULLISH' : score <= -2 ? 'BEARISH' : 'NEUTRAL';
  return { direction, strength };
}

function deriveMomentum(rsi: number | null, macdHist: number | null, roc: number | null): TrendBias {
  let score = 0;
  if (rsi !== null) {
    if (rsi >= 55) score += 1;
    else if (rsi <= 45) score -= 1;
  }
  if (macdHist !== null) {
    if (macdHist > 0) score += 1;
    else if (macdHist < 0) score -= 1;
  }
  if (roc !== null) {
    if (roc > 0.05) score += 1;
    else if (roc < -0.05) score -= 1;
  }
  if (score >= 2) return 'BULLISH';
  if (score <= -2) return 'BEARISH';
  return 'NEUTRAL';
}

export function analyzeSingleTimeframe(
  timeframe: Timeframe,
  rawCandles: OhlcCandle[],
  dataStatus: FeedStatus,
  nowMs = Date.now(),
): TimeframeAnalysis {
  const { closed, excludedLiveBar } = selectConfirmedClosedCandles(rawCandles, timeframe, nowMs);

  if (closed.length < 15) {
    return {
      timeframe,
      role: MTF_ROLES[timeframe],
      dataStatus,
      candleCount: closed.length,
      closedCandleExcludedLiveBar: excludedLiveBar,
      direction: 'NEUTRAL',
      trendStrength: 0,
      momentum: 'NEUTRAL',
      volatility: 'UNAVAILABLE',
      structureBias: 'NEUTRAL',
      nearestSupport: null,
      nearestResistance: null,
      lastReversal: null,
      indicators: null,
      structure: null,
    };
  }

  const indicators = computeAllIndicators(closed);
  const structure = analyzeMarketStructure(closed, timeframe);
  const lastClose = closed[closed.length - 1].close;

  const { direction, strength } = deriveTrendDirection(
    indicators.trend.ema20,
    indicators.trend.ema50,
    lastClose,
    structure.bias,
  );
  const momentum = deriveMomentum(
    indicators.momentum.rsi14,
    indicators.momentum.macd.histogram,
    indicators.momentum.roc,
  );

  let volatility: TimeframeAnalysis['volatility'] = 'NORMAL';
  if (indicators.volatility.volatilityCompression === true) volatility = 'COMPRESSED';
  else if (indicators.volatility.atrRatio !== null && indicators.volatility.atrRatio > 1.35) {
    volatility = 'ELEVATED';
  } else if (indicators.volatility.atr14 === null) {
    volatility = 'UNAVAILABLE';
  }

  const swingsHigh = structure.events
    .filter((e) => e.type === 'SWING_HIGH' && e.priceLevel >= lastClose)
    .sort((a, b) => a.priceLevel - b.priceLevel);
  const swingsLow = structure.events
    .filter((e) => e.type === 'SWING_LOW' && e.priceLevel <= lastClose)
    .sort((a, b) => b.priceLevel - a.priceLevel);

  const lastRevEvent = [...structure.events]
    .reverse()
    .find((e) => e.type.startsWith('CHOCH') || e.type.startsWith('MSS') || e.type.startsWith('FALSE_BREAKOUT'));

  return {
    timeframe,
    role: MTF_ROLES[timeframe],
    dataStatus,
    candleCount: closed.length,
    closedCandleExcludedLiveBar: excludedLiveBar,
    direction,
    trendStrength: strength,
    momentum,
    volatility,
    structureBias: structure.bias,
    nearestSupport: swingsLow[0]?.priceLevel ?? null,
    nearestResistance: swingsHigh[0]?.priceLevel ?? null,
    lastReversal: lastRevEvent ? `${lastRevEvent.type} @ ${lastRevEvent.priceLevel} (${lastRevEvent.timestampUtc})` : null,
    indicators,
    structure,
  };
}

export function analyzeMultiTimeframe(
  candlesByTf: Partial<Record<Timeframe, { candles: OhlcCandle[]; status: FeedStatus }>>,
  nowMs = Date.now(),
): {
  details: TimeframeAnalysis[];
  dominant: TrendBias;
  map: Record<Timeframe, TrendBias>;
} {
  const details: TimeframeAnalysis[] = MTF_ORDER.map((tf) => {
    const entry = candlesByTf[tf];
    if (!entry) {
      return analyzeSingleTimeframe(tf, [], 'DATA FEED NOT CONFIGURED', nowMs);
    }
    return analyzeSingleTimeframe(tf, entry.candles, entry.status, nowMs);
  });

  const map = {} as Record<Timeframe, TrendBias>;
  for (const d of details) map[d.timeframe] = d.direction;

  // Dominant direction weighted strongly toward D1, H4, H1
  const weights: Partial<Record<Timeframe, number>> = { D1: 3, H4: 3, H1: 2, M30: 1 };
  let score = 0;
  for (const d of details) {
    const w = weights[d.timeframe] ?? 0;
    if (d.direction === 'BULLISH') score += w;
    else if (d.direction === 'BEARISH') score -= w;
  }

  const dominant: TrendBias = score >= 3 ? 'BULLISH' : score <= -3 ? 'BEARISH' : 'NEUTRAL';
  return { details, dominant, map };
}
