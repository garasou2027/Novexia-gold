import type { OhlcCandle } from '../../src/xauusd/types.ts';
import {
  BINANCE_CONFIRMATION_TF,
  BINANCE_TIMEFRAMES,
  type BinanceCandleDto,
  type BinanceConnectionState,
  type BinanceMtfSnapshotDto,
  type BinanceSignalDirection,
  type BinanceSignalIndicatorsDto,
  type BinanceSignalResultDto,
  type BinanceSupportResistanceZone,
  type BinanceTimeframe,
} from '../../src/binance/types.ts';
import {
  buildCountertrendLabel,
  classifyFiveLevelTrend,
  detectMomentumDivergence,
  detectTrendExhaustion,
  formatFreshnessAge,
  formatMarketTrendLabel,
  isCountertrendSignal,
  trendLevelToStance,
  validateSignalAgainstLivePrice,
  type DetectedPattern,
  type MarketTrendLevel,
  type SignalExplanation,
} from '../../src/markets/signalConsistency.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';
import {
  computeAtrSeries,
  computeEmaSeries,
  computeMacd,
  computeMacdHistogramSeries,
  computeRoc,
  computeRsiSeries,
  computeVwapAndVolume,
} from '../analysis/indicators.ts';
import { analyzeMarketStructure } from '../analysis/structure.ts';
import { inferCryptoDecimals } from './publicService.ts';

const EDUCATIONAL_DISCLAIMER =
  'Quantitative analysis based on live Binance Spot public data (data-api.binance.vision). Informational only — not financial advice or a guarantee of performance.';

function roundTo(val: number | null | undefined, decimals: number): number | null {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  const f = 10 ** Math.max(0, Math.min(8, decimals));
  return Math.round(val * f) / f;
}

function toOhlc(candles: BinanceCandleDto[]): OhlcCandle[] {
  return candles.map((c) => ({
    timestampMs: c.timeSec * 1000,
    timestampUtc: c.timeUtc,
    timestampAlgiers: formatDualTimestamp(c.timeSec * 1000).algiers,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    closed: c.closed,
  }));
}

function detectSupportResistance(
  candles: BinanceCandleDto[],
  price: number,
  decimals: number,
): BinanceSupportResistanceZone[] {
  if (candles.length < 16 || price <= 0) return [];
  const win = candles.slice(-140);
  const highs: number[] = [];
  const lows: number[] = [];

  for (let i = 2; i < win.length - 2; i++) {
    const cur = win[i];
    if (
      cur.high >= win[i - 1].high &&
      cur.high >= win[i - 2].high &&
      cur.high >= win[i + 1].high &&
      cur.high >= win[i + 2].high
    ) {
      highs.push(cur.high);
    }
    if (
      cur.low <= win[i - 1].low &&
      cur.low <= win[i - 2].low &&
      cur.low <= win[i + 1].low &&
      cur.low <= win[i + 2].low
    ) {
      lows.push(cur.low);
    }
  }

  const tol = price * 0.0045;
  const cluster = (levels: number[], kind: 'SUPPORT' | 'RESISTANCE'): BinanceSupportResistanceZone[] => {
    const sorted = [...levels].sort((a, b) => a - b);
    const groups: number[][] = [];
    for (const lvl of sorted) {
      const last = groups.at(-1);
      if (!last) {
        groups.push([lvl]);
        continue;
      }
      const avg = last.reduce((s, v) => s + v, 0) / last.length;
      if (Math.abs(lvl - avg) <= Math.max(tol, avg * 0.002)) {
        last.push(lvl);
      } else {
        groups.push([lvl]);
      }
    }
    return groups.map((g) => {
      const lo = Math.min(...g);
      const hi = Math.max(...g);
      const mid = (lo + hi) / 2;
      return {
        kind,
        low: roundTo(lo, decimals) ?? lo,
        high: roundTo(hi, decimals) ?? hi,
        midpoint: roundTo(mid, decimals) ?? mid,
        touches: g.length,
        strength: g.length >= 3 ? 'STRONG' : g.length === 2 ? 'MODERATE' : 'LOW',
      };
    });
  };

  const supports = cluster(
    lows.filter((v) => v < price * 1.001),
    'SUPPORT',
  )
    .sort((a, b) => b.midpoint - a.midpoint)
    .slice(0, 3);

  const resistances = cluster(
    highs.filter((v) => v > price * 0.999),
    'RESISTANCE',
  )
    .sort((a, b) => a.midpoint - b.midpoint)
    .slice(0, 3);

  return [...resistances, ...supports];
}

function classifyTrendWithLevel(candles: BinanceCandleDto[]): {
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  level: MarketTrendLevel;
} {
  const closed = candles.filter((c) => c.closed);
  const sample = closed.length >= 50 ? closed : candles.length >= 50 ? candles : [];
  if (sample.length < 50) return { direction: 'NEUTRAL', level: 'NEUTRAL' };

  const closes = sample.map((c) => c.close);
  const ema20 = computeEmaSeries(closes, 20).at(-1);
  const ema50 = computeEmaSeries(closes, 50).at(-1);
  const ema200 = computeEmaSeries(closes, 200).at(-1);
  const last = closes.at(-1);
  if (ema20 === null || ema20 === undefined || ema50 === null || ema50 === undefined || last === undefined) {
    return { direction: 'NEUTRAL', level: 'NEUTRAL' };
  }

  let score = 0;
  const eps = Math.max(1e-9, last * 0.0005);
  if (last > ema20 + eps && ema20 > ema50 + eps) score += 2;
  else if (last < ema20 - eps && ema20 < ema50 - eps) score -= 2;
  else if (ema20 > ema50 + eps) score += 1;
  else if (ema20 < ema50 - eps) score -= 1;

  if (ema200 !== null && ema200 !== undefined) {
    if (last > ema200 + eps) score += 1;
    else if (last < ema200 - eps) score -= 1;
  }

  const level = classifyFiveLevelTrend(score, 3, 2);
  const direction = trendLevelToStance(level);
  return { direction, level };
}

function classifyVolatility(atrPct: number | null): {
  level: BinanceSignalResultDto['volatilityLevel'];
  label: string;
} {
  if (atrPct === null || !Number.isFinite(atrPct)) return { level: 'UNKNOWN', label: 'Unknown' };
  if (atrPct < 0.45) return { level: 'LOW', label: 'Low' };
  if (atrPct < 1.6) return { level: 'MODERATE', label: 'Moderate' };
  if (atrPct < 3.2) return { level: 'HIGH', label: 'High' };
  return { level: 'EXTREME', label: 'Extreme' };
}

function emptyIndicators(): BinanceSignalIndicatorsDto {
  return {
    ema20: null,
    ema50: null,
    ema200: null,
    rsi14: null,
    macdLine: null,
    macdSignal: null,
    macdHistogram: null,
    atr14: null,
    atrPercent: null,
    vwap: null,
    latestVolume: null,
    averageVolume20: null,
    volumeRatio: null,
    roc12: null,
  };
}

export function generateBinanceSignal(input: {
  symbol: string;
  name: string;
  baseAsset: string;
  timeframe: BinanceTimeframe;
  candles: BinanceCandleDto[];
  confirmationCandles?: BinanceCandleDto[];
  confirmationAvailable?: boolean;
  mtfCandles?: Partial<Record<BinanceTimeframe, BinanceCandleDto[]>>;
  marketPriceOverride?: number | null;
  connectionState: BinanceConnectionState;
  stale: boolean;
  delayed: boolean;
  nowMs?: number;
}): BinanceSignalResultDto {
  const nowMs = input.nowMs ?? Date.now();
  const dual = formatDualTimestamp(nowMs);
  const confirmationTf = BINANCE_CONFIRMATION_TF[input.timeframe];
  const candles = input.candles;
  const closedCandles = candles.filter((c) => c.closed);
  const lastCompletedCandle = closedCandles.at(-1) ?? null;
  const lastCompletedCandleUtc = lastCompletedCandle?.timeUtc ?? null;
  const dataAgeSec = lastCompletedCandle
    ? Math.max(0, Math.round(nowMs / 1000 - lastCompletedCandle.timeSec))
    : null;
  const price =
    input.marketPriceOverride && Number.isFinite(input.marketPriceOverride) && input.marketPriceOverride > 0
      ? input.marketPriceOverride
      : candles.at(-1)?.close ?? null;
  const decimals = price ? inferCryptoDecimals(price) : 2;

  const dataQuality: BinanceSignalResultDto['dataQuality'] = input.stale
    ? 'STALE'
    : input.delayed
      ? 'DATA DELAYED'
      : 'LIVE';

  // Require sufficient confirmed CLOSED candles — never silently substitute unclosed bars.
  if (closedCandles.length < 50 || candles.length < 60 || price === null) {
    const reason =
      price === null
        ? `No valid market price available for ${input.symbol}.`
        : closedCandles.length < 50
          ? `Only ${closedCandles.length} confirmed closed Binance candles available (minimum 50 required). Unclosed live bars are excluded from indicator calculations.`
          : `Only ${candles.length} valid Binance candles available — minimum 60 required to evaluate a signal safely.`;
    const freshnessNote = `${dataQuality} · Last closed candle: ${lastCompletedCandleUtc ?? 'unavailable'} (${formatFreshnessAge(dataAgeSec)}) · Analyzed: ${dual.utc}`;
    const signalExplanation: SignalExplanation = {
      summary: reason,
      marketTrend: 'NEUTRAL',
      marketTrendLabel: 'Neutral',
      tradingSignal: 'WAIT',
      isCountertrend: false,
      countertrendLabel: null,
      countertrendReason: null,
      confirmations: [],
      contradictions: [reason],
      invalidationLevel: null,
      invalidationText: null,
      economicEventNote: null,
      dataFreshnessNote: freshnessNote,
      marketDataAgeSec: dataAgeSec,
      lastCompletedCandleUtc,
      analysisTimestampUtc: dual.utc,
      livePriceValidated: false,
      detectedPatterns: [],
    };
    return {
      ok: false,
      symbol: input.symbol,
      name: input.name,
      baseAsset: input.baseAsset,
      category: 'CRYPTO',
      provider: 'binance-public-vision',
      timeframe: input.timeframe,
      confirmationTimeframe: confirmationTf,
      decimals,
      signal: 'WAIT',
      marketPrice: price !== null ? roundTo(price, decimals) : null,
      entryPrice: null,
      stopLoss: null,
      takeProfit1: null,
      takeProfit2: null,
      riskRewardRatio: null,
      riskRewardTp1: null,
      trendDirection: 'NEUTRAL',
      trendLabel: 'INSUFFICIENT DATA',
      marketTrend: 'NEUTRAL',
      marketTrendLabel: 'Neutral',
      isCountertrend: false,
      countertrendLabel: null,
      confirmationTrend: 'NEUTRAL',
      confirmationAvailable: false,
      volumeAvailable: false,
      volumeNote: 'Insufficient closed candles to validate real Binance volume.',
      lastCompletedCandleUtc,
      analysisTimestampUtc: dual.utc,
      dataAgeSec,
      detectedPatterns: [],
      signalExplanation,
      marketStructure: 'Unknown',
      volatilityLevel: 'UNKNOWN',
      volatilityLabel: 'Unknown',
      momentumLabel: 'Insufficient data',
      confidenceScore: 0,
      dataQuality: 'ERROR',
      connectionState: input.connectionState,
      bullishScore: 0,
      bearishScore: 0,
      indicators: emptyIndicators(),
      supportResistance: [],
      explanation: reason,
      evidence: [],
      warnings: ['Signal withheld because confirmed closed candle history is insufficient.'],
      generatedAtUtc: dual.utc,
      generatedAtAlgiers: dual.algiers,
      candleCount: closedCandles.length,
      disclaimer: EDUCATIONAL_DISCLAIMER,
      error: `Insufficient closed candles (${closedCandles.length}/50).`,
    };
  }

  const analysisSet = closedCandles;
  const closes = analysisSet.map((c) => c.close);
  const ohlc = toOhlc(analysisSet);

  const ema20 = computeEmaSeries(closes, 20).at(-1) ?? null;
  const ema50 = computeEmaSeries(closes, 50).at(-1) ?? null;
  const ema200 = computeEmaSeries(closes, 200).at(-1) ?? null;
  const rsiSeries = computeRsiSeries(closes, 14);
  const rsi14 = rsiSeries.at(-1) ?? null;
  const macd = computeMacd(closes, 12, 26, 9);
  const macdHistSeries = computeMacdHistogramSeries(closes, 12, 26, 9);
  const atrSeries = computeAtrSeries(ohlc, 14);
  const atr14 = atrSeries.at(-1) ?? null;
  const validAtrs = atrSeries.filter((v): v is number => v !== null && Number.isFinite(v));
  const historicalAtrMean =
    validAtrs.length >= 5 ? validAtrs.reduce((a, b) => a + b, 0) / validAtrs.length : null;
  const atrRatio =
    atr14 !== null && historicalAtrMean !== null && historicalAtrMean > 0
      ? atr14 / historicalAtrMean
      : null;
  const atrPercent = atr14 !== null && price > 0 ? (atr14 / price) * 100 : null;
  const roc12 = computeRoc(closes, 12);
  const volInfo = computeVwapAndVolume(ohlc.slice(-100), 20);
  const vwap = volInfo.vwap;
  const latestVol = volInfo.volume.latestVolume;
  const avgVol20 = volInfo.volume.averageVolume;
  const volumeAvailable =
    latestVol !== null &&
    avgVol20 !== null &&
    Number.isFinite(latestVol) &&
    Number.isFinite(avgVol20) &&
    latestVol > 0 &&
    avgVol20 > 0;
  const volumeRatio = volumeAvailable ? latestVol! / avgVol20! : null;
  const volumeNote = volumeAvailable
    ? `Real Binance Spot volume confirmed (${volumeRatio!.toFixed(2)}× 20-bar average).`
    : 'Binance volume is missing or zero on latest closed candle — volume confirmation disabled.';

  const structure = analyzeMarketStructure(ohlc.slice(-120), input.timeframe, 2);
  const zones = detectSupportResistance(analysisSet, price, decimals);

  const confirmationCandles =
    input.timeframe === confirmationTf ? analysisSet : (input.confirmationCandles ?? []);
  const confirmationAvailable =
    input.confirmationAvailable !== undefined
      ? input.confirmationAvailable
      : input.timeframe === confirmationTf
        ? true
        : confirmationCandles.length >= 50;
  const confTrendResult = classifyTrendWithLevel(confirmationCandles);
  const confirmationTrend = confTrendResult.direction;

  // Build independent 7-timeframe summary (only marks supplied timeframes as available)
  const mtfSummary: BinanceMtfSnapshotDto[] = BINANCE_TIMEFRAMES.map((tf) => {
    const tfCandles =
      tf === input.timeframe
        ? analysisSet
        : tf === confirmationTf && confirmationCandles.length > 0
          ? confirmationCandles
          : (input.mtfCandles?.[tf] ?? []);
    const closedTf = tfCandles.filter((c) => c.closed);
    const t = classifyTrendWithLevel(closedTf);
    return {
      timeframe: tf,
      trendDirection: t.direction,
      trendLevel: t.level,
      available: closedTf.length >= 50,
      candleCount: closedTf.length,
      lastCompletedCandleUtc: closedTf.at(-1)?.timeUtc ?? null,
    };
  });

  const indicators: BinanceSignalIndicatorsDto = {
    ema20: roundTo(ema20, decimals),
    ema50: roundTo(ema50, decimals),
    ema200: roundTo(ema200, decimals),
    rsi14: roundTo(rsi14, 2),
    macdLine: roundTo(macd.line, Math.max(4, decimals)),
    macdSignal: roundTo(macd.signal, Math.max(4, decimals)),
    macdHistogram: roundTo(macd.histogram, Math.max(4, decimals)),
    atr14: roundTo(atr14, decimals),
    atrPercent: roundTo(atrPercent, 3),
    vwap: roundTo(vwap, decimals),
    latestVolume: roundTo(latestVol, 2),
    averageVolume20: roundTo(avgVol20, 2),
    volumeRatio: roundTo(volumeRatio, 2),
    roc12: roundTo(roc12, 3),
  };

  let bullishScore = 0;
  let bearishScore = 0;
  const evidence: string[] = [];
  const warnings: string[] = [];
  const detectedPatterns: DetectedPattern[] = [];

  const emaEps = Math.max(1e-9, price * 0.0005);

  // 1. EMA Trend Alignment (max 3) — ignores floating-point / flat-range noise (<0.05%)
  if (ema20 !== null && ema50 !== null) {
    if (ema20 > ema50 + emaEps && price > ema20 + emaEps) {
      bullishScore += 2;
      evidence.push(`Bullish EMA alignment: price (${roundTo(price, decimals)}) > EMA20 (${roundTo(ema20, decimals)}) > EMA50 (${roundTo(ema50, decimals)}).`);
    } else if (ema20 < ema50 - emaEps && price < ema20 - emaEps) {
      bearishScore += 2;
      evidence.push(`Bearish EMA alignment: price (${roundTo(price, decimals)}) < EMA20 (${roundTo(ema20, decimals)}) < EMA50 (${roundTo(ema50, decimals)}).`);
    } else if (ema20 > ema50 + emaEps) {
      bullishScore += 1;
    } else if (ema20 < ema50 - emaEps) {
      bearishScore += 1;
    }
  }
  if (ema200 !== null) {
    if (price > ema200 + emaEps) {
      bullishScore += 1;
      evidence.push(`Macro trend supportive: price trading above EMA200 (${roundTo(ema200, decimals)}).`);
    } else if (price < ema200 - emaEps) {
      bearishScore += 1;
      evidence.push(`Macro trend heavy: price trading below EMA200 (${roundTo(ema200, decimals)}).`);
    }
  } else {
    warnings.push(`EMA200 unavailable (${analysisSet.length} closed candles loaded).`);
  }

  // 2. VWAP Positioning (max 1)
  if (vwap !== null) {
    if (price > vwap + emaEps) {
      bullishScore += 1;
      evidence.push(`Price above rolling VWAP (${roundTo(vwap, decimals)}): buyer control.`);
    } else if (price < vwap - emaEps) {
      bearishScore += 1;
      evidence.push(`Price below rolling VWAP (${roundTo(vwap, decimals)}): seller control.`);
    }
  }

  // 3. RSI Momentum (max 1)
  let momentumLabel = 'Neutral';
  if (rsi14 !== null) {
    if (rsi14 >= 52 && rsi14 <= 68) {
      bullishScore += 1;
      momentumLabel = `Bullish (${rsi14.toFixed(1)})`;
      evidence.push(`RSI 14 at ${rsi14.toFixed(1)} shows healthy upside momentum.`);
    } else if (rsi14 <= 48 && rsi14 >= 32) {
      bearishScore += 1;
      momentumLabel = `Bearish (${rsi14.toFixed(1)})`;
      evidence.push(`RSI 14 at ${rsi14.toFixed(1)} shows healthy downside momentum.`);
    } else if (rsi14 > 72) {
      momentumLabel = `Overbought (${rsi14.toFixed(1)})`;
      warnings.push(`RSI 14 is overbought (${rsi14.toFixed(1)}) — chasing longs carries pullback risk.`);
    } else if (rsi14 < 28) {
      momentumLabel = `Oversold (${rsi14.toFixed(1)})`;
      warnings.push(`RSI 14 is oversold (${rsi14.toFixed(1)}) — chasing shorts carries snapback risk.`);
    } else {
      momentumLabel = `Balanced (${rsi14.toFixed(1)})`;
    }
  }

  // 4. MACD Histogram (max 1)
  if (macd.histogram !== null) {
    if (macd.histogram > 0) {
      bullishScore += 1;
      evidence.push(`MACD histogram positive (${macd.histogram}).`);
    } else if (macd.histogram < 0) {
      bearishScore += 1;
      evidence.push(`MACD histogram negative (${macd.histogram}).`);
    }
  }

  // 5. Market Structure (max 2) + pattern extraction
  const recentStructEvents = structure.events.slice(-10);
  const lastBreakEvent = recentStructEvents
    .filter((ev) => ev.type.startsWith('BOS') || ev.type.startsWith('CHOCH') || ev.type.startsWith('MSS'))
    .at(-1);
  for (const ev of recentStructEvents) {
    if (ev.type === 'BOS_BULLISH' || ev.type === 'BOS_BEARISH') {
      detectedPatterns.push({
        kind: ev.type,
        timeframe: input.timeframe,
        detail: `${ev.type === 'BOS_BULLISH' ? 'Bullish' : 'Bearish'} Break of Structure on ${input.timeframe} @ ${ev.priceLevel}`,
        severity: ev.confirmation === 'CONFIRMED' ? 'CONFIRMED' : 'INFO',
      });
    } else if (ev.type === 'CHOCH_BULLISH' || ev.type === 'MSS_BULLISH') {
      detectedPatterns.push({
        kind: 'CHOCH_BULLISH',
        timeframe: input.timeframe,
        detail: `Bullish ${ev.type.replace('_BULLISH', '')} reversal signal on ${input.timeframe} @ ${ev.priceLevel}`,
        severity: ev.confirmation === 'CONFIRMED' ? 'CONFIRMED' : 'WARNING',
      });
    } else if (ev.type === 'CHOCH_BEARISH' || ev.type === 'MSS_BEARISH') {
      detectedPatterns.push({
        kind: 'CHOCH_BEARISH',
        timeframe: input.timeframe,
        detail: `Bearish ${ev.type.replace('_BEARISH', '')} reversal signal on ${input.timeframe} @ ${ev.priceLevel}`,
        severity: ev.confirmation === 'CONFIRMED' ? 'CONFIRMED' : 'WARNING',
      });
    } else if (ev.type === 'LIQUIDITY_SWEEP_HIGH' || ev.type === 'LIQUIDITY_SWEEP_LOW' || ev.type === 'FALSE_BREAKOUT_HIGH' || ev.type === 'FALSE_BREAKOUT_LOW') {
      detectedPatterns.push({
        kind: ev.type,
        timeframe: input.timeframe,
        detail: `${ev.type.replace(/_/g, ' ')} on ${input.timeframe} @ ${ev.priceLevel}`,
        severity: 'WARNING',
      });
    }
  }
  const confirmedBullReversal = recentStructEvents.some(
    (ev) =>
      ev.confirmation === 'CONFIRMED' &&
      (ev.type === 'CHOCH_BULLISH' || ev.type === 'MSS_BULLISH' || ev.type === 'FALSE_BREAKOUT_LOW'),
  );
  const confirmedBearReversal = recentStructEvents.some(
    (ev) =>
      ev.confirmation === 'CONFIRMED' &&
      (ev.type === 'CHOCH_BEARISH' || ev.type === 'MSS_BEARISH' || ev.type === 'FALSE_BREAKOUT_HIGH'),
  );

  const structureLabel =
    structure.bias === 'BULLISH'
      ? `Bullish (${lastBreakEvent?.type ?? 'HH/HL'})`
      : structure.bias === 'BEARISH'
        ? `Bearish (${lastBreakEvent?.type ?? 'LH/LL'})`
        : 'Range / Mixed';
  if (structure.bias === 'BULLISH') {
    bullishScore += 2;
    evidence.push(`Market structure favors buyers (${structureLabel}).`);
  } else if (structure.bias === 'BEARISH') {
    bearishScore += 2;
    evidence.push(`Market structure favors sellers (${structureLabel}).`);
  }

  // Momentum divergences & exhaustion detection
  detectedPatterns.push(...detectMomentumDivergence(analysisSet, rsiSeries, macdHistSeries, input.timeframe));
  const netPre = bullishScore - bearishScore;
  const prelimDir = netPre >= 2 ? 'BULLISH' : netPre <= -2 ? 'BEARISH' : 'NEUTRAL';
  detectedPatterns.push(...detectTrendExhaustion(analysisSet, rsi14, atrRatio, prelimDir, input.timeframe));

  // 6. Multi-Timeframe Confirmation (max 2)
  if (!confirmationAvailable) {
    warnings.push(`Higher timeframe (${confirmationTf}) data unavailable — directional entries blocked until verified.`);
  } else if (confirmationTrend === 'BULLISH') {
    bullishScore += 2;
    evidence.push(`Higher timeframe (${confirmationTf}) trend confirms BULLISH bias.`);
  } else if (confirmationTrend === 'BEARISH') {
    bearishScore += 2;
    evidence.push(`Higher timeframe (${confirmationTf}) trend confirms BEARISH bias.`);
  } else {
    warnings.push(`Higher timeframe (${confirmationTf}) trend is neutral/consolidating.`);
  }

  // 7. Volume Confirmation (real Binance volume check)
  if (!volumeAvailable) {
    warnings.push(volumeNote);
  } else if (volumeRatio !== null && volumeRatio >= 1.15) {
    evidence.push(volumeNote);
    if (bullishScore > bearishScore) bullishScore += 1;
    else if (bearishScore > bullishScore) bearishScore += 1;
  } else if (volumeRatio !== null && volumeRatio < 0.7) {
    warnings.push(`Volume is subdued (${volumeRatio.toFixed(2)}× 20-bar average).`);
  }

  // Detect tight sideways / flat-EMA consolidation so micro-oscillations never trigger BUY/SELL
  const recent20 = analysisSet.slice(-20);
  const range20High = Math.max(...recent20.map((c) => c.high));
  const range20Low = Math.min(...recent20.map((c) => c.low));
  const range20Pct = price > 0 ? (range20High - range20Low) / price : 0;
  const flatEmas = ema20 !== null && ema50 !== null && Math.abs(ema20 - ema50) <= emaEps;
  const isSidewaysRange = range20Pct < 0.0025 && flatEmas;

  // Compute 5-level MARKET TREND anchored to HTF confirmation when available
  const net = bullishScore - bearishScore;
  const marketTrend: MarketTrendLevel = isSidewaysRange
    ? 'NEUTRAL'
    : confirmationAvailable && confTrendResult.direction !== 'NEUTRAL'
      ? confTrendResult.level
      : classifyFiveLevelTrend(net, 5, 2);
  const marketTrendLabel = formatMarketTrendLabel(marketTrend, 'en');
  const trendDirection: BinanceSignalResultDto['trendDirection'] = trendLevelToStance(marketTrend);
  const trendLabel = marketTrendLabel.toUpperCase();

  const vol = classifyVolatility(atrPercent);
  const extremeVolatility = vol.level === 'EXTREME' || (atrRatio !== null && atrRatio >= 2.2);

  if (isSidewaysRange) {
    warnings.push(`Sideways consolidation detected (20-bar range ${(range20Pct * 100).toFixed(2)}% with flat EMA20/EMA50) — WAIT for breakout confirmation.`);
  }
  if (input.stale) {
    warnings.unshift('Market data is stale — signal withheld as WAIT for safety.');
  } else if (input.delayed) {
    warnings.push('Market data is slightly delayed (REST snapshot / reconnect active).');
  }
  if (extremeVolatility) {
    warnings.push(`Extreme volatility detected (${atrPercent?.toFixed(2) ?? '—'}% ATR${atrRatio ? `, ${atrRatio.toFixed(2)}× baseline` : ''}) — WAIT for normalization.`);
  }

  // Check if WebSocket disconnected (remind user WS status ≠ data validity)
  if (input.connectionState !== 'LIVE') {
    warnings.push(`Live stream state is ${input.connectionState}; analysis relies on validated closed OHLCV candles.`);
  }

  // Strict BUY / SELL / WAIT decision — NEVER emit unvalidated countertrend entries!
  const rsiOkForBuy = rsi14 === null || rsi14 <= 72;
  const rsiOkForSell = rsi14 === null || rsi14 >= 28;
  const primaryBearMom = rsi14 !== null && rsi14 <= 48 && macd.histogram !== null && macd.histogram < 0;
  const primaryBullMom = rsi14 !== null && rsi14 >= 52 && macd.histogram !== null && macd.histogram > 0;
  const bearDivergence = detectedPatterns.some((p) => p.kind === 'MOMENTUM_DIVERGENCE_BEARISH');
  const bullDivergence = detectedPatterns.some((p) => p.kind === 'MOMENTUM_DIVERGENCE_BULLISH');

  let signal: BinanceSignalDirection = 'WAIT';
  let entryPrice: number | null = null;
  let stopLoss: number | null = null;
  let takeProfit1: number | null = null;
  let takeProfit2: number | null = null;
  let riskRewardRatio: number | null = null;
  let riskRewardTp1: number | null = null;
  let countertrendReason: string | null = null;

  const dataEligibleForSignal = !input.stale && confirmationAvailable && !extremeVolatility && !isSidewaysRange && atr14 !== null && atr14 > 0;

  if (dataEligibleForSignal) {
    if (net >= 4 && bullishScore >= 6 && rsiOkForBuy) {
      const fightsHtf = trendLevelToStance(marketTrend) === 'BEARISH';
      if (fightsHtf) {
        if (confirmedBullReversal && primaryBullMom && structure.bias === 'BULLISH') {
          signal = 'BUY';
          countertrendReason = `Confirmed bullish reversal on ${input.timeframe} (CHoCH/MSS${bullDivergence ? ' + bullish RSI divergence' : ''}) with bullish momentum against ${marketTrendLabel} ${confirmationTf} trend.`;
        } else {
          warnings.push(`BUY blocked: short-term bullish setup fights ${marketTrendLabel} ${confirmationTf} trend without confirmed reversal.`);
        }
      } else {
        signal = 'BUY';
      }
    } else if (net <= -4 && bearishScore >= 6 && rsiOkForSell) {
      const fightsHtf = trendLevelToStance(marketTrend) === 'BULLISH';
      if (fightsHtf) {
        if (confirmedBearReversal && primaryBearMom && structure.bias === 'BEARISH') {
          signal = 'SELL';
          countertrendReason = `Confirmed bearish reversal on ${input.timeframe} (CHoCH/MSS${bearDivergence ? ' + bearish RSI divergence' : ''}) with bearish momentum against ${marketTrendLabel} ${confirmationTf} trend.`;
        } else {
          warnings.push(`SELL blocked: short-term bearish pullback fights ${marketTrendLabel} ${confirmationTf} trend without confirmed reversal.`);
        }
      } else {
        signal = 'SELL';
      }
    }
  }

  if (signal === 'BUY' && atr14 !== null && atr14 > 0) {
    const candidateEntry = price;
    const nearestSupport = zones
      .filter((z) => z.kind === 'SUPPORT' && z.low < candidateEntry)
      .sort((a, b) => b.high - a.high)[0];
    const slFromAtr = candidateEntry - atr14 * 1.5;
    const slFromStruct = nearestSupport ? nearestSupport.low - atr14 * 0.35 : slFromAtr;
    const candidateSl = Math.min(slFromAtr, Math.max(candidateEntry - atr14 * 2.8, slFromStruct));
    const risk = candidateEntry - candidateSl;
    if (risk > 0) {
      entryPrice = roundTo(candidateEntry, decimals);
      stopLoss = roundTo(candidateSl, decimals);
      takeProfit1 = roundTo(candidateEntry + risk * 1.5, decimals);
      takeProfit2 = roundTo(candidateEntry + risk * 2.5, decimals);
      riskRewardTp1 = 1.5;
      riskRewardRatio = 2.5;
    } else {
      signal = 'WAIT';
    }
  } else if (signal === 'SELL' && atr14 !== null && atr14 > 0) {
    const candidateEntry = price;
    const nearestRes = zones
      .filter((z) => z.kind === 'RESISTANCE' && z.high > candidateEntry)
      .sort((a, b) => a.low - b.low)[0];
    const slFromAtr = candidateEntry + atr14 * 1.5;
    const slFromStruct = nearestRes ? nearestRes.high + atr14 * 0.35 : slFromAtr;
    const candidateSl = Math.max(slFromAtr, Math.min(candidateEntry + atr14 * 2.8, slFromStruct));
    const risk = candidateSl - candidateEntry;
    if (risk > 0) {
      entryPrice = roundTo(candidateEntry, decimals);
      stopLoss = roundTo(candidateSl, decimals);
      takeProfit1 = roundTo(candidateEntry - risk * 1.5, decimals);
      takeProfit2 = roundTo(candidateEntry - risk * 2.5, decimals);
      riskRewardTp1 = 1.5;
      riskRewardRatio = 2.5;
    } else {
      signal = 'WAIT';
    }
  }

  // Validate active signal geometry & live price drift
  const liveCheck = validateSignalAgainstLivePrice({
    signal,
    entryPrice,
    stopLoss,
    takeProfit1,
    currentPrice: price,
    atr: atr14,
  });
  if (!liveCheck.valid) {
    warnings.unshift(liveCheck.reason ?? 'Signal invalidated at current live price.');
    signal = 'WAIT';
    entryPrice = null;
    stopLoss = null;
    takeProfit1 = null;
    takeProfit2 = null;
    riskRewardRatio = null;
    riskRewardTp1 = null;
    countertrendReason = null;
  }

  const countertrendActive = isCountertrendSignal(signal, marketTrend);
  const ctLabel = countertrendActive && signal !== 'WAIT'
    ? buildCountertrendLabel(signal, marketTrend)
    : null;
  if (ctLabel) {
    warnings.unshift(`${ctLabel} — strict risk management required.`);
  }

  // Honest confidence score (alignment + confirmation + data freshness)
  const totalFactors = Math.max(1, bullishScore + bearishScore);
  const alignmentRatio = Math.abs(bullishScore - bearishScore) / totalFactors;
  let confidenceScore = Math.round(alignmentRatio * 60);
  if (signal !== 'WAIT') confidenceScore += 18;
  if (!input.stale && !input.delayed) confidenceScore += 14;
  else if (!input.stale) confidenceScore += 6;
  if (analysisSet.length >= 200) confidenceScore += 8;
  if (countertrendActive) confidenceScore = Math.max(25, confidenceScore - 15);
  confidenceScore = Math.max(0, Math.min(96, confidenceScore));

  const explanation =
    ctLabel
      ? `${ctLabel}. ${countertrendReason ?? ''} Entry ${entryPrice}, SL ${stopLoss}, TP1 ${takeProfit1}, TP2 ${takeProfit2} (R:R 1:2.5).`
      : signal === 'BUY'
        ? `${input.symbol} shows strong bullish confluence (${bullishScore} vs ${bearishScore}) aligned with ${marketTrendLabel} trend (${confirmationTf}: ${confirmationTrend}). Entry ${entryPrice}, SL ${stopLoss}, TP1 ${takeProfit1}, TP2 ${takeProfit2} (R:R 1:2.5).`
        : signal === 'SELL'
          ? `${input.symbol} shows strong bearish confluence (${bearishScore} vs ${bullishScore}) aligned with ${marketTrendLabel} trend (${confirmationTf}: ${confirmationTrend}). Entry ${entryPrice}, SL ${stopLoss}, TP1 ${takeProfit1}, TP2 ${takeProfit2} (R:R 1:2.5).`
          : `WAIT — ${input.symbol} (${input.timeframe}) trend is ${marketTrendLabel}, but directional confirmation is insufficient or blocked (bullish ${bullishScore} vs bearish ${bearishScore}, ${confirmationTf}: ${confirmationAvailable ? confirmationTrend : 'UNAVAILABLE'}). No entry/SL/TP published.`;

  const invalidationText =
    signal === 'BUY'
      ? `BUY invalidated if closed candle settles below Stop Loss ${stopLoss}.`
      : signal === 'SELL'
        ? `SELL invalidated if closed candle settles above Stop Loss ${stopLoss}.`
        : null;

  const dataFreshnessNote = `${dataQuality} · Last closed candle: ${lastCompletedCandleUtc ?? 'unavailable'} (${formatFreshnessAge(dataAgeSec)}) · Analyzed: ${dual.utc}`;

  const signalExplanation: SignalExplanation = {
    summary: explanation,
    marketTrend,
    marketTrendLabel,
    tradingSignal: signal,
    isCountertrend: countertrendActive,
    countertrendLabel: ctLabel,
    countertrendReason,
    confirmations: evidence.slice(0, 8),
    contradictions: warnings.slice(0, 8),
    invalidationLevel: stopLoss,
    invalidationText,
    economicEventNote: null,
    dataFreshnessNote,
    marketDataAgeSec: dataAgeSec,
    lastCompletedCandleUtc,
    analysisTimestampUtc: dual.utc,
    livePriceValidated: liveCheck.valid && !input.stale,
    detectedPatterns: detectedPatterns.slice(0, 12),
  };

  return {
    ok: !input.stale,
    symbol: input.symbol,
    name: input.name,
    baseAsset: input.baseAsset,
    category: 'CRYPTO',
    provider: 'binance-public-vision',
    timeframe: input.timeframe,
    confirmationTimeframe: confirmationTf,
    decimals,
    signal,
    marketPrice: roundTo(price, decimals),
    entryPrice,
    stopLoss,
    takeProfit1,
    takeProfit2,
    riskRewardRatio,
    riskRewardTp1,
    trendDirection,
    trendLabel,
    marketTrend,
    marketTrendLabel,
    isCountertrend: countertrendActive,
    countertrendLabel: ctLabel,
    confirmationTrend,
    confirmationAvailable,
    mtfSummary,
    volumeAvailable,
    volumeNote,
    lastCompletedCandleUtc,
    analysisTimestampUtc: dual.utc,
    dataAgeSec,
    detectedPatterns: detectedPatterns.slice(0, 12),
    signalExplanation,
    marketStructure: structureLabel,
    volatilityLevel: vol.level,
    volatilityLabel: vol.label,
    momentumLabel,
    confidenceScore,
    dataQuality,
    connectionState: input.connectionState,
    bullishScore,
    bearishScore,
    indicators,
    supportResistance: zones,
    explanation,
    evidence: evidence.slice(0, 7),
    warnings: warnings.slice(0, 6),
    generatedAtUtc: dual.utc,
    generatedAtAlgiers: dual.algiers,
    candleCount: analysisSet.length,
    disclaimer: EDUCATIONAL_DISCLAIMER,
    error: null,
  };
}
