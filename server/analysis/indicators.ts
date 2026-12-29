import type { OhlcCandle } from '../../src/xauusd/types.ts';
import {
  DEFAULT_INDICATOR_CONFIG,
  type IndicatorConfig,
  type IndicatorSnapshot,
  type TrendBias,
} from '../../src/xauusd/analysisTypes.ts';

function round(val: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function computeSmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function computeEmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let ema = seed / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function computeRsiSeries(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period || period <= 0) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] =
    avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] =
      avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function computeMacd(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): { line: number | null; signal: number | null; histogram: number | null } {
  const fast = computeEmaSeries(closes, fastPeriod);
  const slow = computeEmaSeries(closes, slowPeriod);
  const macdValues: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (fast[i] !== null && slow[i] !== null) {
      macdValues.push((fast[i] as number) - (slow[i] as number));
    }
  }
  if (macdValues.length === 0) return { line: null, signal: null, histogram: null };
  const signalSeries = computeEmaSeries(macdValues, signalPeriod);
  const lastLine = macdValues[macdValues.length - 1];
  const lastSignal = signalSeries[signalSeries.length - 1];
  return {
    line: round(lastLine, 4),
    signal: lastSignal !== null ? round(lastSignal, 4) : null,
    histogram: lastSignal !== null ? round(lastLine - lastSignal, 4) : null,
  };
}

export function computeMacdHistogramSeries(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  const fast = computeEmaSeries(closes, fastPeriod);
  const slow = computeEmaSeries(closes, slowPeriod);
  const macdIndices: number[] = [];
  const macdValues: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (fast[i] !== null && slow[i] !== null) {
      macdIndices.push(i);
      macdValues.push((fast[i] as number) - (slow[i] as number));
    }
  }
  if (macdValues.length === 0) return out;
  const signalSeries = computeEmaSeries(macdValues, signalPeriod);
  for (let k = 0; k < macdValues.length; k++) {
    const sig = signalSeries[k];
    if (sig !== null) {
      out[macdIndices[k]] = round(macdValues[k] - sig, 4);
    }
  }
  return out;
}

export function computeAtrSeries(candles: OhlcCandle[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  if (candles.length < period + 1 || period <= 0) return out;
  const trs: number[] = new Array(candles.length).fill(0);
  trs[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < candles.length; i++) {
    const prevClose = candles[i - 1].close;
    const h = candles[i].high;
    const l = candles[i].low;
    trs[i] = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
  }
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += trs[i];
  let atr = sum / period;
  out[period] = atr;
  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    out[i] = atr;
  }
  return out;
}

export function computeStochastic(
  candles: OhlcCandle[],
  kPeriod = 14,
  dPeriod = 3,
): { k: number | null; d: number | null } {
  if (candles.length < kPeriod) return { k: null, d: null };
  const kValues: number[] = [];
  for (let i = kPeriod - 1; i < candles.length; i++) {
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (candles[j].high > highest) highest = candles[j].high;
      if (candles[j].low < lowest) lowest = candles[j].low;
    }
    const span = highest - lowest;
    const k = span === 0 ? 50 : ((candles[i].close - lowest) / span) * 100;
    kValues.push(k);
  }
  const dSeries = computeSmaSeries(kValues, dPeriod);
  const lastK = kValues[kValues.length - 1];
  const lastD = dSeries[dSeries.length - 1];
  return {
    k: round(lastK, 2),
    d: lastD !== null ? round(lastD, 2) : null,
  };
}

export function computeCci(candles: OhlcCandle[], period = 20): number | null {
  if (candles.length < period) return null;
  const slice = candles.slice(-period);
  const tps = slice.map((c) => (c.high + c.low + c.close) / 3);
  const sma = tps.reduce((a, b) => a + b, 0) / period;
  const meanDev = tps.reduce((a, b) => a + Math.abs(b - sma), 0) / period;
  if (meanDev === 0) return 0;
  return round((tps[tps.length - 1] - sma) / (0.015 * meanDev), 2);
}

export function computeWilliamsR(candles: OhlcCandle[], period = 14): number | null {
  if (candles.length < period) return null;
  const slice = candles.slice(-period);
  const highest = Math.max(...slice.map((c) => c.high));
  const lowest = Math.min(...slice.map((c) => c.low));
  const span = highest - lowest;
  if (span === 0) return -50;
  const lastClose = slice[slice.length - 1].close;
  return round(((highest - lastClose) / span) * -100, 2);
}

export function computeRoc(closes: number[], period = 12): number | null {
  if (closes.length <= period) return null;
  const prev = closes[closes.length - 1 - period];
  if (!Number.isFinite(prev) || prev === 0) return null;
  return round(((closes[closes.length - 1] - prev) / prev) * 100, 4);
}

export function computeBollingerBands(
  closes: number[],
  period = 20,
  stdDevMult = 2,
): { upper: number | null; middle: number | null; lower: number | null; widthPercent: number | null } {
  if (closes.length < period) {
    return { upper: null, middle: null, lower: null, widthPercent: null };
  }
  const slice = closes.slice(-period);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((sum, v) => sum + (v - mean) ** 2, 0) / period;
  const sd = Math.sqrt(variance);
  const upper = mean + stdDevMult * sd;
  const lower = mean - stdDevMult * sd;
  const widthPercent = mean === 0 ? 0 : ((upper - lower) / mean) * 100;
  return {
    upper: round(upper, 3),
    middle: round(mean, 3),
    lower: round(lower, 3),
    widthPercent: round(widthPercent, 4),
  };
}

export function computeKeltnerChannels(
  candles: OhlcCandle[],
  emaPeriod = 20,
  atrPeriod = 14,
  atrMult = 1.5,
): { upper: number | null; middle: number | null; lower: number | null } {
  const closes = candles.map((c) => c.close);
  const ema = computeEmaSeries(closes, emaPeriod);
  const atr = computeAtrSeries(candles, atrPeriod);
  const lastEma = ema[ema.length - 1];
  const lastAtr = atr[atr.length - 1];
  if (lastEma === null || lastAtr === null) {
    return { upper: null, middle: null, lower: null };
  }
  return {
    upper: round(lastEma + atrMult * lastAtr, 3),
    middle: round(lastEma, 3),
    lower: round(lastEma - atrMult * lastAtr, 3),
  };
}

export function computeIchimoku(candles: OhlcCandle[]): IndicatorSnapshot['trend']['ichimoku'] {
  const midpoint = (arr: OhlcCandle[], len: number): number | null => {
    if (arr.length < len) return null;
    const slice = arr.slice(-len);
    return (Math.max(...slice.map((c) => c.high)) + Math.min(...slice.map((c) => c.low))) / 2;
  };
  const tenkan = midpoint(candles, 9);
  const kijun = midpoint(candles, 26);
  const spanA = tenkan !== null && kijun !== null ? (tenkan + kijun) / 2 : null;
  const spanB = midpoint(candles, 52);
  const lastClose = candles.length > 0 ? candles[candles.length - 1].close : null;
  // Chikou span compares current close against close 26 bars back (when available)
  const chikou = candles.length > 26 ? lastClose : null;

  let cloudBias: TrendBias | null = null;
  if (spanA !== null && spanB !== null && lastClose !== null) {
    const cloudTop = Math.max(spanA, spanB);
    const cloudBottom = Math.min(spanA, spanB);
    if (lastClose > cloudTop) cloudBias = 'BULLISH';
    else if (lastClose < cloudBottom) cloudBias = 'BEARISH';
    else cloudBias = 'NEUTRAL';
  }

  return {
    tenkanSen: tenkan !== null ? round(tenkan, 3) : null,
    kijunSen: kijun !== null ? round(kijun, 3) : null,
    senkouSpanA: spanA !== null ? round(spanA, 3) : null,
    senkouSpanB: spanB !== null ? round(spanB, 3) : null,
    chikouSpan: chikou !== null ? round(chikou, 3) : null,
    cloudBias,
  };
}

export function computeParabolicSar(
  candles: OhlcCandle[],
  step = 0.02,
  maxAf = 0.2,
): { value: number | null; trend: 'BULLISH' | 'BEARISH' | null } {
  if (candles.length < 5) return { value: null, trend: null };
  let isLong = candles[1].close >= candles[0].close;
  let af = step;
  let ep = isLong ? candles[0].high : candles[0].low;
  let sar = isLong ? candles[0].low : candles[0].high;

  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    sar = sar + af * (ep - sar);
    if (isLong) {
      if (i >= 2) sar = Math.min(sar, candles[i - 1].low, candles[i - 2].low);
      if (c.low < sar) {
        isLong = false;
        sar = ep;
        ep = c.low;
        af = step;
      } else if (c.high > ep) {
        ep = c.high;
        af = Math.min(maxAf, af + step);
      }
    } else {
      if (i >= 2) sar = Math.max(sar, candles[i - 1].high, candles[i - 2].high);
      if (c.high > sar) {
        isLong = true;
        sar = ep;
        ep = c.high;
        af = step;
      } else if (c.low < ep) {
        ep = c.low;
        af = Math.min(maxAf, af + step);
      }
    }
  }
  return {
    value: round(sar, 3),
    trend: isLong ? 'BULLISH' : 'BEARISH',
  };
}

export function computeVwapAndVolume(
  candles: OhlcCandle[],
  volumeMaPeriod = 20,
): { vwap: number | null; vwapVolumeNote: string; volume: IndicatorSnapshot['volume'] } {
  const validVolCandles = candles.filter((c) => c.volume !== null && Number.isFinite(c.volume) && c.volume >= 0);
  const hasRealVolume = validVolCandles.length >= Math.max(5, Math.floor(candles.length * 0.6));

  if (!hasRealVolume) {
    return {
      vwap: null,
      vwapVolumeNote: 'Provider does not supply volume/tick volume for XAUUSD; VWAP intentionally withheld.',
      volume: {
        available: false,
        volumeType: 'UNAVAILABLE',
        disclaimer:
          'Spot XAUUSD is decentralized OTC. No provider volume/tick volume is present in this feed.',
        latestVolume: null,
        averageVolume: null,
        volumeChangePercent: null,
        obv: null,
        volumeProfile: {
          available: false,
          pocPrice: null,
          valueAreaHigh: null,
          valueAreaLow: null,
          note: 'Volume Profile requires granular volume data not provided by this feed.',
        },
      },
    };
  }

  let cumPV = 0;
  let cumV = 0;
  let obv = 0;
  const vols: number[] = [];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const v = c.volume ?? 0;
    const tp = (c.high + c.low + c.close) / 3;
    cumPV += tp * v;
    cumV += v;
    vols.push(v);
    if (i > 0) {
      if (c.close > candles[i - 1].close) obv += v;
      else if (c.close < candles[i - 1].close) obv -= v;
    }
  }

  const vwap = cumV > 0 ? round(cumPV / cumV, 3) : null;
  const latestVolume = vols[vols.length - 1];
  const windowVols = vols.slice(-volumeMaPeriod);
  const averageVolume = windowVols.reduce((a, b) => a + b, 0) / windowVols.length;
  const prevVol = vols.length >= 2 ? vols[vols.length - 2] : 0;
  const volumeChangePercent = prevVol > 0 ? round(((latestVolume - prevVol) / prevVol) * 100, 2) : null;

  return {
    vwap,
    vwapVolumeNote: 'Computed from provider/tick volume — NOT centralized global gold futures volume.',
    volume: {
      available: true,
      volumeType: 'TICK_OR_PROVIDER_VOLUME',
      disclaimer:
        'Provider/tick volume reflects activity at the data source only — never centralized global spot XAUUSD turnover.',
      latestVolume: round(latestVolume, 2),
      averageVolume: round(averageVolume, 2),
      volumeChangePercent,
      obv: round(obv, 2),
      volumeProfile: {
        available: false,
        pocPrice: null,
        valueAreaHigh: null,
        valueAreaLow: null,
        note: 'Volume Profile is withheld unless tick-by-price orderflow data is available.',
      },
    },
  };
}

/**
 * Computes all required Part 2/3 indicators over confirmed closed candles only.
 */
export function computeAllIndicators(
  candles: OhlcCandle[],
  config: Partial<IndicatorConfig> = {},
): IndicatorSnapshot {
  const cfg: IndicatorConfig = { ...DEFAULT_INDICATOR_CONFIG, ...config };
  const unavailableNotes: string[] = [];
  const closes = candles.map((c) => c.close);

  const lastVal = (arr: Array<number | null>, decimals = 3): number | null => {
    const v = arr.length > 0 ? arr[arr.length - 1] : null;
    return v !== null && Number.isFinite(v) ? round(v, decimals) : null;
  };

  const ema9 = lastVal(computeEmaSeries(closes, 9));
  const ema20 = lastVal(computeEmaSeries(closes, 20));
  const ema50 = lastVal(computeEmaSeries(closes, 50));
  const ema100 = lastVal(computeEmaSeries(closes, 100));
  const ema200 = lastVal(computeEmaSeries(closes, 200));

  const sma20 = lastVal(computeSmaSeries(closes, 20));
  const sma50 = lastVal(computeSmaSeries(closes, 50));
  const sma100 = lastVal(computeSmaSeries(closes, 100));
  const sma200 = lastVal(computeSmaSeries(closes, 200));

  if (ema200 === null) unavailableNotes.push(`EMA/SMA 200 require >= 200 candles (have ${candles.length}).`);
  if (ema100 === null) unavailableNotes.push(`EMA/SMA 100 require >= 100 candles (have ${candles.length}).`);

  const ichimoku = computeIchimoku(candles);
  if (ichimoku.senkouSpanB === null) {
    unavailableNotes.push(`Ichimoku Senkou Span B requires >= 52 candles (have ${candles.length}).`);
  }

  const parabolicSar = computeParabolicSar(candles, cfg.sarStep, cfg.sarMax);
  const rsi14 = lastVal(computeRsiSeries(closes, cfg.rsiPeriod), 2);
  const macd = computeMacd(closes, cfg.macdFast, cfg.macdSlow, cfg.macdSignal);
  const stochastic = computeStochastic(candles, cfg.stochKPeriod, cfg.stochDPeriod);
  const cci = computeCci(candles, cfg.cciPeriod);
  const williamsR = computeWilliamsR(candles, cfg.williamsPeriod);
  const roc = computeRoc(closes, cfg.rocPeriod);

  const atrSeries = computeAtrSeries(candles, cfg.atrPeriod);
  const validAtrs = atrSeries.filter((v): v is number => v !== null && Number.isFinite(v));
  const atr14 = validAtrs.length > 0 ? round(validAtrs[validAtrs.length - 1], 4) : null;
  const historicalAtrMean =
    validAtrs.length >= 5
      ? round(validAtrs.reduce((a, b) => a + b, 0) / validAtrs.length, 4)
      : null;
  const atrRatio =
    atr14 !== null && historicalAtrMean !== null && historicalAtrMean > 0
      ? round(atr14 / historicalAtrMean, 3)
      : null;

  const bollingerBands = computeBollingerBands(closes, cfg.bbPeriod, cfg.bbStdDev);
  const keltnerChannels = computeKeltnerChannels(
    candles,
    cfg.keltnerEmaPeriod,
    cfg.atrPeriod,
    cfg.keltnerAtrMultiplier,
  );

  let volatilityCompression: boolean | null = null;
  let compressionReason = 'Insufficient bars to evaluate volatility compression.';
  if (
    bollingerBands.upper !== null &&
    bollingerBands.lower !== null &&
    keltnerChannels.upper !== null &&
    keltnerChannels.lower !== null
  ) {
    const bbInsideKc =
      bollingerBands.upper < keltnerChannels.upper &&
      bollingerBands.lower > keltnerChannels.lower;
    const lowAtrRatio = atrRatio !== null && atrRatio <= cfg.compressionRatioThreshold;
    volatilityCompression = bbInsideKc || lowAtrRatio;
    compressionReason = bbInsideKc
      ? 'Bollinger Bands squeezed inside Keltner Channels (volatility compression).'
      : lowAtrRatio
        ? `ATR ratio (${atrRatio}) below compression threshold (${cfg.compressionRatioThreshold}).`
        : 'Volatility is within normal expansion range.';
  }

  const { vwap, vwapVolumeNote, volume } = computeVwapAndVolume(candles, cfg.volumeMaPeriod);

  return {
    config: cfg,
    candleCount: candles.length,
    closedCandleCount: candles.length,
    trend: {
      ema9,
      ema20,
      ema50,
      ema100,
      ema200,
      sma20,
      sma50,
      sma100,
      sma200,
      vwap,
      vwapVolumeNote,
      ichimoku,
      parabolicSar,
    },
    momentum: {
      rsi14,
      macd,
      stochastic,
      cci,
      williamsR,
      roc,
    },
    volatility: {
      atr14,
      historicalAtrMean,
      atrRatio,
      bollingerBands,
      keltnerChannels,
      volatilityCompression,
      compressionReason,
    },
    volume,
    unavailableNotes,
  };
}
