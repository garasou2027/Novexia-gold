import type { FeedStatus, OhlcCandle, Timeframe } from '../../src/xauusd/types.ts';
import type { TimeframeAnalysis, TrendBias } from '../../src/xauusd/analysisTypes.ts';
import {
  classifyFiveLevelTrend,
  detectMomentumDivergence,
  detectTrendExhaustion,
  type DetectedPattern,
  type MarketTrendLevel,
} from '../../src/markets/signalConsistency.ts';
import { getTimeframeMs } from '../../src/xauusd/timeframes.ts';
import {
  computeAllIndicators,
  computeMacdHistogramSeries,
  computeRsiSeries,
} from './indicators.ts';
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
  ema200: number | null,
  close: number,
  structureBias: TrendBias,
): { direction: TrendBias; trendLevel: MarketTrendLevel; strength: number } {
  let score = 0;
  if (ema20 !== null && ema50 !== null) {
    if (close > ema20 && ema20 > ema50) score += 2;
    else if (close < ema20 && ema20 < ema50) score -= 2;
    else if (close > ema50) score += 1;
    else if (close < ema50) score -= 1;
  }
  if (ema200 !== null) {
    if (close > ema200) score += 1;
    else if (close < ema200) score -= 1;
  }
  if (structureBias === 'BULLISH') score += 2;
  else if (structureBias === 'BEARISH') score -= 2;

  const strength = Math.min(100, Math.abs(score) * 20);
  const trendLevel = classifyFiveLevelTrend(score, 4, 2);
  const direction: TrendBias = score >= 2 ? 'BULLISH' : score <= -2 ? 'BEARISH' : 'NEUTRAL';
  return { direction, trendLevel, strength };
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

function collectTfPatterns(
  timeframe: Timeframe,
  closed: OhlcCandle[],
  direction: TrendBias,
  structure: NonNullable<TimeframeAnalysis['structure']>,
  indicators: NonNullable<TimeframeAnalysis['indicators']>,
  nearestSupport: number | null,
  nearestResistance: number | null,
): DetectedPattern[] {
  const patterns: DetectedPattern[] = [];
  const closes = closed.map((c) => c.close);
  const lastClose = closes[closes.length - 1];
  const rsiSeries = computeRsiSeries(closes, indicators.config.rsiPeriod);
  const macdHistSeries = computeMacdHistogramSeries(
    closes,
    indicators.config.macdFast,
    indicators.config.macdSlow,
    indicators.config.macdSignal,
  );

  // Recent structural events (last 10 bars/events)
  for (const ev of structure.events.slice(-10)) {
    if (ev.type === 'BOS_BULLISH') {
      patterns.push({
        kind: 'BOS_BULLISH',
        timeframe,
        detail: `Bullish Break of Structure on ${timeframe} @ ${ev.priceLevel}`,
        severity: ev.confirmation === 'CONFIRMED' ? 'CONFIRMED' : 'INFO',
      });
    } else if (ev.type === 'BOS_BEARISH') {
      patterns.push({
        kind: 'BOS_BEARISH',
        timeframe,
        detail: `Bearish Break of Structure on ${timeframe} @ ${ev.priceLevel}`,
        severity: ev.confirmation === 'CONFIRMED' ? 'CONFIRMED' : 'INFO',
      });
    } else if (ev.type === 'CHOCH_BULLISH' || ev.type === 'MSS_BULLISH') {
      patterns.push({
        kind: 'CHOCH_BULLISH',
        timeframe,
        detail: `Bullish ${ev.type.replace('_BULLISH', '')} reversal signal on ${timeframe} @ ${ev.priceLevel}`,
        severity: ev.confirmation === 'CONFIRMED' ? 'CONFIRMED' : 'WARNING',
      });
    } else if (ev.type === 'CHOCH_BEARISH' || ev.type === 'MSS_BEARISH') {
      patterns.push({
        kind: 'CHOCH_BEARISH',
        timeframe,
        detail: `Bearish ${ev.type.replace('_BEARISH', '')} reversal signal on ${timeframe} @ ${ev.priceLevel}`,
        severity: ev.confirmation === 'CONFIRMED' ? 'CONFIRMED' : 'WARNING',
      });
    } else if (ev.type === 'LIQUIDITY_SWEEP_HIGH') {
      patterns.push({
        kind: 'LIQUIDITY_SWEEP_HIGH',
        timeframe,
        detail: `Buy-side liquidity sweep above ${ev.priceLevel} on ${timeframe}`,
        severity: 'WARNING',
      });
    } else if (ev.type === 'LIQUIDITY_SWEEP_LOW') {
      patterns.push({
        kind: 'LIQUIDITY_SWEEP_LOW',
        timeframe,
        detail: `Sell-side liquidity sweep below ${ev.priceLevel} on ${timeframe}`,
        severity: 'WARNING',
      });
    } else if (ev.type === 'FALSE_BREAKOUT_HIGH') {
      patterns.push({
        kind: 'FALSE_BREAKOUT_HIGH',
        timeframe,
        detail: `False bullish breakout rejected above ${ev.priceLevel} on ${timeframe}`,
        severity: 'WARNING',
      });
    } else if (ev.type === 'FALSE_BREAKOUT_LOW') {
      patterns.push({
        kind: 'FALSE_BREAKOUT_LOW',
        timeframe,
        detail: `False bearish breakout rejected below ${ev.priceLevel} on ${timeframe}`,
        severity: 'WARNING',
      });
    }
  }

  // Momentum divergences (RSI + MACD)
  patterns.push(...detectMomentumDivergence(closed, rsiSeries, macdHistSeries, timeframe));

  // Trend exhaustion
  patterns.push(
    ...detectTrendExhaustion(
      closed,
      indicators.momentum.rsi14,
      indicators.volatility.atrRatio,
      direction,
      timeframe,
    ),
  );

  // Trend continuation when structure + EMA direction match without recent opposite CHoCH
  const hasOppositeChoch = patterns.some((p) =>
    direction === 'BULLISH' ? p.kind === 'CHOCH_BEARISH' : p.kind === 'CHOCH_BULLISH',
  );
  if (direction !== 'NEUTRAL' && structure.bias === direction && !hasOppositeChoch) {
    patterns.push({
      kind: 'TREND_CONTINUATION',
      timeframe,
      detail: `${timeframe} structure and moving averages align for ${direction.toLowerCase()} continuation.`,
      severity: 'INFO',
    });
  }

  // Support/Resistance proximity reaction
  const atr = indicators.volatility.atr14;
  if (atr !== null && atr > 0) {
    if (nearestSupport !== null && Math.abs(lastClose - nearestSupport) <= atr * 0.8) {
      patterns.push({
        kind: 'SR_REACTION_SUPPORT',
        timeframe,
        detail: `${timeframe} price testing swing support near ${nearestSupport}.`,
        severity: 'INFO',
      });
    }
    if (nearestResistance !== null && Math.abs(lastClose - nearestResistance) <= atr * 0.8) {
      patterns.push({
        kind: 'SR_REACTION_RESISTANCE',
        timeframe,
        detail: `${timeframe} price testing swing resistance near ${nearestResistance}.`,
        severity: 'INFO',
      });
    }
  }

  return patterns.slice(-12);
}

export function analyzeSingleTimeframe(
  timeframe: Timeframe,
  rawCandles: OhlcCandle[],
  dataStatus: FeedStatus,
  nowMs = Date.now(),
): TimeframeAnalysis {
  const { closed, excludedLiveBar } = selectConfirmedClosedCandles(rawCandles, timeframe, nowMs);
  const lastCompletedCandleUtc = closed.length > 0 ? closed[closed.length - 1].timestampUtc : null;

  if (closed.length < 15) {
    return {
      timeframe,
      role: MTF_ROLES[timeframe],
      dataStatus,
      candleCount: closed.length,
      closedCandleExcludedLiveBar: excludedLiveBar,
      direction: 'NEUTRAL',
      trendLevel: 'NEUTRAL',
      trendStrength: 0,
      momentum: 'NEUTRAL',
      volatility: 'UNAVAILABLE',
      structureBias: 'NEUTRAL',
      nearestSupport: null,
      nearestResistance: null,
      lastReversal: null,
      lastCompletedCandleUtc,
      detectedPatterns: [],
      indicators: null,
      structure: null,
    };
  }

  const indicators = computeAllIndicators(closed);
  const structure = analyzeMarketStructure(closed, timeframe);
  const lastClose = closed[closed.length - 1].close;

  const { direction, trendLevel, strength } = deriveTrendDirection(
    indicators.trend.ema20,
    indicators.trend.ema50,
    indicators.trend.ema200,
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

  const nearestSupport = swingsLow[0]?.priceLevel ?? null;
  const nearestResistance = swingsHigh[0]?.priceLevel ?? null;
  const detectedPatterns = collectTfPatterns(
    timeframe,
    closed,
    direction,
    structure,
    indicators,
    nearestSupport,
    nearestResistance,
  );

  return {
    timeframe,
    role: MTF_ROLES[timeframe],
    dataStatus,
    candleCount: closed.length,
    closedCandleExcludedLiveBar: excludedLiveBar,
    direction,
    trendLevel,
    trendStrength: strength,
    momentum,
    volatility,
    structureBias: structure.bias,
    nearestSupport,
    nearestResistance,
    lastReversal: lastRevEvent ? `${lastRevEvent.type} @ ${lastRevEvent.priceLevel} (${lastRevEvent.timestampUtc})` : null,
    lastCompletedCandleUtc,
    detectedPatterns,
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
  dominantTrendLevel: MarketTrendLevel;
  map: Record<Timeframe, TrendBias>;
  patterns: DetectedPattern[];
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

  // Weighted structural direction (D1/H4/H1 dominate — never naive color counting across 7 TFs)
  const weights: Partial<Record<Timeframe, number>> = { D1: 3, H4: 3, H1: 2, M30: 1 };
  let score = 0;
  let bullHtf = 0;
  let bearHtf = 0;
  for (const d of details) {
    const w = weights[d.timeframe] ?? 0;
    if (d.direction === 'BULLISH') {
      score += w;
      if (w >= 2) bullHtf += 1;
    } else if (d.direction === 'BEARISH') {
      score -= w;
      if (w >= 2) bearHtf += 1;
    }
  }

  // Conflicting HTF (e.g., D1 bullish while H4/H1 bearish) dampens dominant bias toward neutral
  const htfConflict = bullHtf > 0 && bearHtf > 0;
  const effectiveScore = htfConflict && Math.abs(score) <= 3 ? 0 : score;
  const dominantTrendLevel: MarketTrendLevel = classifyFiveLevelTrend(effectiveScore, 7, 3);
  const dominant: TrendBias =
    dominantTrendLevel === 'STRONG_BULLISH' || dominantTrendLevel === 'BULLISH'
      ? 'BULLISH'
      : dominantTrendLevel === 'STRONG_BEARISH' || dominantTrendLevel === 'BEARISH'
        ? 'BEARISH'
        : 'NEUTRAL';

  const patterns = details.flatMap((d) => d.detectedPatterns ?? []);
  return { details, dominant, dominantTrendLevel, map, patterns };
}
