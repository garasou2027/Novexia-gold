/**
 * Shared pure signal consistency contract & deterministic detectors used across
 * BOTH XAUUSD (Twelve Data) and Cryptocurrency (Binance) engines and UI.
 *
 * Zero DOM, zero network, zero AI side-effects.
 */

export type MarketTrendLevel =
  | 'STRONG_BULLISH'
  | 'BULLISH'
  | 'NEUTRAL'
  | 'BEARISH'
  | 'STRONG_BEARISH';

export type TradingSignalAction = 'BUY' | 'SELL' | 'WAIT';

export type TrendDirectionSimple = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export type DetectedPatternKind =
  | 'TREND_CONTINUATION'
  | 'TREND_EXHAUSTION'
  | 'BULLISH_REVERSAL'
  | 'BEARISH_REVERSAL'
  | 'LIQUIDITY_SWEEP_HIGH'
  | 'LIQUIDITY_SWEEP_LOW'
  | 'BOS_BULLISH'
  | 'BOS_BEARISH'
  | 'CHOCH_BULLISH'
  | 'CHOCH_BEARISH'
  | 'MOMENTUM_DIVERGENCE_BULLISH'
  | 'MOMENTUM_DIVERGENCE_BEARISH'
  | 'FALSE_BREAKOUT_HIGH'
  | 'FALSE_BREAKOUT_LOW'
  | 'SR_REACTION_SUPPORT'
  | 'SR_REACTION_RESISTANCE';

export interface DetectedPattern {
  kind: DetectedPatternKind;
  timeframe: string;
  detail: string;
  severity: 'INFO' | 'WARNING' | 'CONFIRMED';
}

export interface SignalExplanation {
  summary: string;
  marketTrend: MarketTrendLevel;
  marketTrendLabel: string;
  tradingSignal: TradingSignalAction;
  isCountertrend: boolean;
  countertrendLabel: string | null;
  countertrendReason: string | null;
  confirmations: string[];
  contradictions: string[];
  invalidationLevel: number | null;
  invalidationText: string | null;
  economicEventNote: string | null;
  dataFreshnessNote: string;
  marketDataAgeSec: number | null;
  lastCompletedCandleUtc: string | null;
  analysisTimestampUtc: string;
  livePriceValidated: boolean;
  detectedPatterns: DetectedPattern[];
}

export interface MinimalOhlcCandle {
  high: number;
  low: number;
  close: number;
  open?: number;
}

export function classifyFiveLevelTrend(
  score: number,
  strongThreshold = 5,
  trendThreshold = 2,
): MarketTrendLevel {
  if (score >= strongThreshold) return 'STRONG_BULLISH';
  if (score >= trendThreshold) return 'BULLISH';
  if (score <= -strongThreshold) return 'STRONG_BEARISH';
  if (score <= -trendThreshold) return 'BEARISH';
  return 'NEUTRAL';
}

export function trendLevelToStance(level: MarketTrendLevel): TrendDirectionSimple {
  if (level === 'STRONG_BULLISH' || level === 'BULLISH') return 'BULLISH';
  if (level === 'STRONG_BEARISH' || level === 'BEARISH') return 'BEARISH';
  return 'NEUTRAL';
}

export function formatMarketTrendLabel(
  level: MarketTrendLevel,
  lang: 'en' | 'fr' = 'en',
): string {
  if (lang === 'fr') {
    switch (level) {
      case 'STRONG_BULLISH':
        return 'HAUSSIER FORT';
      case 'BULLISH':
        return 'HAUSSIER';
      case 'BEARISH':
        return 'BAISSIER';
      case 'STRONG_BEARISH':
        return 'BAISSIER FORT';
      case 'NEUTRAL':
      default:
        return 'NEUTRE';
    }
  }
  switch (level) {
    case 'STRONG_BULLISH':
      return 'Strong bullish';
    case 'BULLISH':
      return 'Bullish';
    case 'BEARISH':
      return 'Bearish';
    case 'STRONG_BEARISH':
      return 'Strong bearish';
    case 'NEUTRAL':
    default:
      return 'Neutral';
  }
}

export function buildCountertrendLabel(
  signal: 'BUY' | 'SELL',
  htfTrend: MarketTrendLevel,
): string {
  const htfWord =
    htfTrend === 'STRONG_BULLISH'
      ? 'STRONG BULLISH'
      : htfTrend === 'BULLISH'
        ? 'BULLISH'
        : htfTrend === 'STRONG_BEARISH'
          ? 'STRONG BEARISH'
          : htfTrend === 'BEARISH'
            ? 'BEARISH'
            : 'NEUTRAL';
  return `COUNTERTREND ${signal} – HIGHER-TIMEFRAME TREND ${htfWord}`;
}

export function isCountertrendSignal(
  signal: TradingSignalAction,
  htfTrend: MarketTrendLevel,
): boolean {
  const stance = trendLevelToStance(htfTrend);
  if (signal === 'SELL' && stance === 'BULLISH') return true;
  if (signal === 'BUY' && stance === 'BEARISH') return true;
  return false;
}

/**
 * Detects classic regular RSI & MACD histogram price divergences using real pivot swings
 * over closed candles only. Returns an empty array when insufficient clean bars exist.
 */
export function detectMomentumDivergence(
  candles: MinimalOhlcCandle[],
  rsiSeries: Array<number | null>,
  macdHistSeries: Array<number | null>,
  timeframe: string,
  lookback = 36,
): DetectedPattern[] {
  const out: DetectedPattern[] = [];
  const n = candles.length;
  if (n < 16 || rsiSeries.length !== n) return out;

  const start = Math.max(2, n - lookback);
  const swingHighs: number[] = [];
  const swingLows: number[] = [];

  for (let i = start; i < n - 1; i++) {
    const c = candles[i];
    if (c.high > candles[i - 1].high && c.high >= candles[i + 1].high && c.high > candles[i - 2].high) {
      swingHighs.push(i);
    }
    if (c.low < candles[i - 1].low && c.low <= candles[i + 1].low && c.low < candles[i - 2].low) {
      swingLows.push(i);
    }
  }

  // Bearish divergence: higher price high, lower RSI high (and optionally weakening MACD hist)
  if (swingHighs.length >= 2) {
    const i2 = swingHighs[swingHighs.length - 1];
    const i1 = swingHighs[swingHighs.length - 2];
    const rsi1 = rsiSeries[i1];
    const rsi2 = rsiSeries[i2];
    if (
      i2 - i1 >= 4 &&
      rsi1 !== null &&
      rsi2 !== null &&
      candles[i2].high > candles[i1].high &&
      rsi2 < rsi1 - 3 &&
      rsi1 >= 55
    ) {
      const macd1 = macdHistSeries[i1];
      const macd2 = macdHistSeries[i2];
      const macdConfirms =
        macd1 !== null && macd2 !== null && macd2 < macd1;
      out.push({
        kind: 'MOMENTUM_DIVERGENCE_BEARISH',
        timeframe,
        detail: `Bearish RSI divergence on ${timeframe}: higher high (${candles[i2].high.toFixed(2)} > ${candles[i1].high.toFixed(2)}) with lower RSI (${rsi2.toFixed(1)} < ${rsi1.toFixed(1)})${macdConfirms ? ' & weakening MACD' : ''}.`,
        severity: macdConfirms ? 'CONFIRMED' : 'WARNING',
      });
    }
  }

  // Bullish divergence: lower price low, higher RSI low
  if (swingLows.length >= 2) {
    const i2 = swingLows[swingLows.length - 1];
    const i1 = swingLows[swingLows.length - 2];
    const rsi1 = rsiSeries[i1];
    const rsi2 = rsiSeries[i2];
    if (
      i2 - i1 >= 4 &&
      rsi1 !== null &&
      rsi2 !== null &&
      candles[i2].low < candles[i1].low &&
      rsi2 > rsi1 + 3 &&
      rsi1 <= 45
    ) {
      const macd1 = macdHistSeries[i1];
      const macd2 = macdHistSeries[i2];
      const macdConfirms =
        macd1 !== null && macd2 !== null && macd2 > macd1;
      out.push({
        kind: 'MOMENTUM_DIVERGENCE_BULLISH',
        timeframe,
        detail: `Bullish RSI divergence on ${timeframe}: lower low (${candles[i2].low.toFixed(2)} < ${candles[i1].low.toFixed(2)}) with higher RSI (${rsi2.toFixed(1)} > ${rsi1.toFixed(1)})${macdConfirms ? ' & improving MACD' : ''}.`,
        severity: macdConfirms ? 'CONFIRMED' : 'WARNING',
      });
    }
  }

  return out;
}

/**
 * Detects trend exhaustion based on stretched RSI, shrinking directional bodies,
 * or extreme volatility spikes. Never fires on insufficient history.
 */
export function detectTrendExhaustion(
  candles: MinimalOhlcCandle[],
  rsi14: number | null,
  atrRatio: number | null,
  direction: TrendDirectionSimple,
  timeframe: string,
): DetectedPattern[] {
  const out: DetectedPattern[] = [];
  if (candles.length < 6) return out;

  const last = candles[candles.length - 1];
  const prev3 = candles.slice(-4, -1);
  const body = Math.abs((last.open ?? prev3[prev3.length - 1].close) - last.close);
  const range = Math.max(0, last.high - last.low);
  const upperWick = range > 0 ? last.high - Math.max(last.open ?? last.close, last.close) : 0;
  const lowerWick = range > 0 ? Math.min(last.open ?? last.close, last.close) - last.low : 0;

  if (direction === 'BULLISH' && rsi14 !== null && rsi14 >= 72) {
    const wickWarn = range > 0 && upperWick > body * 1.3;
    out.push({
      kind: 'TREND_EXHAUSTION',
      timeframe,
      detail: `Bullish momentum stretched on ${timeframe} (RSI ${rsi14.toFixed(1)}${wickWarn ? ' with upper rejection wick' : ''}).`,
      severity: wickWarn ? 'CONFIRMED' : 'WARNING',
    });
  } else if (direction === 'BEARISH' && rsi14 !== null && rsi14 <= 28) {
    const wickWarn = range > 0 && lowerWick > body * 1.3;
    out.push({
      kind: 'TREND_EXHAUSTION',
      timeframe,
      detail: `Bearish momentum stretched on ${timeframe} (RSI ${rsi14.toFixed(1)}${wickWarn ? ' with lower rejection wick' : ''}).`,
      severity: wickWarn ? 'CONFIRMED' : 'WARNING',
    });
  } else if (atrRatio !== null && atrRatio >= 2.2) {
    out.push({
      kind: 'TREND_EXHAUSTION',
      timeframe,
      detail: `Extreme volatility expansion on ${timeframe} (ATR ratio ${atrRatio.toFixed(2)}× baseline) — elevated whipsaw/exhaustion risk.`,
      severity: 'WARNING',
    });
  }

  return out;
}

/**
 * Verifies a directional trade signal remains mathematically valid at the CURRENT live price.
 * Rejects stale/overshot entries or signals where live price has already breached SL or TP1.
 */
export function validateSignalAgainstLivePrice(input: {
  signal: TradingSignalAction;
  entryPrice: number | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  currentPrice: number | null;
  atr: number | null;
  maxEntryDriftAtr?: number;
}): { valid: boolean; reason: string | null } {
  if (input.signal === 'WAIT') return { valid: true, reason: null };
  const { entryPrice, stopLoss, takeProfit1, currentPrice, atr } = input;
  const maxDrift = input.maxEntryDriftAtr ?? 0.75;

  if (
    entryPrice === null ||
    stopLoss === null ||
    takeProfit1 === null ||
    currentPrice === null ||
    !Number.isFinite(currentPrice) ||
    currentPrice <= 0
  ) {
    return { valid: false, reason: 'Live price or trade geometry unavailable for validation.' };
  }

  if (input.signal === 'BUY') {
    if (stopLoss >= entryPrice || takeProfit1 <= entryPrice) {
      return { valid: false, reason: 'Invalid BUY geometry (expected SL < Entry < TP1).' };
    }
    if (currentPrice <= stopLoss) {
      return { valid: false, reason: `Live price (${currentPrice}) has already breached BUY invalidation (${stopLoss}).` };
    }
    if (currentPrice >= takeProfit1) {
      return { valid: false, reason: `Live price (${currentPrice}) already reached TP1 (${takeProfit1}) — chasing blocked.` };
    }
    if (atr !== null && atr > 0 && currentPrice - entryPrice > atr * maxDrift) {
      return { valid: false, reason: `Live price drifted too far above BUY entry (>${maxDrift}× ATR).` };
    }
    return { valid: true, reason: null };
  }

  // SELL
  if (stopLoss <= entryPrice || takeProfit1 >= entryPrice) {
    return { valid: false, reason: 'Invalid SELL geometry (expected SL > Entry > TP1).' };
  }
  if (currentPrice >= stopLoss) {
    return { valid: false, reason: `Live price (${currentPrice}) has already breached SELL invalidation (${stopLoss}).` };
  }
  if (currentPrice <= takeProfit1) {
    return { valid: false, reason: `Live price (${currentPrice}) already reached TP1 (${takeProfit1}) — chasing blocked.` };
  }
  if (atr !== null && atr > 0 && entryPrice - currentPrice > atr * maxDrift) {
    return { valid: false, reason: `Live price drifted too far below SELL entry (>${maxDrift}× ATR).` };
  }
  return { valid: true, reason: null };
}

/**
 * Ensures the UI NEVER displays a stale signal snapshot from another asset or timeframe
 * alongside a newly selected chart or live price feed.
 */
export function isSnapshotMatchingContext(input: {
  snapshotSymbol?: string | null;
  activeSymbol?: string | null;
  snapshotTimeframe?: string | null;
  activeTimeframe?: string | null;
}): boolean {
  if (!input.snapshotTimeframe || !input.activeTimeframe) return false;
  if (input.snapshotTimeframe !== input.activeTimeframe) return false;
  if (input.snapshotSymbol && input.activeSymbol && input.snapshotSymbol !== input.activeSymbol) {
    return false;
  }
  return true;
}

export function formatFreshnessAge(ageSec: number | null): string {
  if (ageSec === null || !Number.isFinite(ageSec) || ageSec < 0) return 'Unknown age';
  if (ageSec < 60) return `${Math.round(ageSec)}s ago`;
  if (ageSec < 3600) return `${Math.floor(ageSec / 60)}m ${Math.round(ageSec % 60)}s ago`;
  return `${Math.floor(ageSec / 3600)}h ${Math.floor((ageSec % 3600) / 60)}m ago`;
}
