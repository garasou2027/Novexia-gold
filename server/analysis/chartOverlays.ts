import { ALLOWED_INSTRUMENT, type FeedStatus, type OhlcCandle, type Timeframe } from '../../src/xauusd/types.ts';
import type {
  ChartOverlaysResponse,
  MarketStructureReport,
  PriceZone,
} from '../../src/xauusd/analysisTypes.ts';
import {
  computeAtrSeries,
  computeEmaSeries,
  computeRsiSeries,
  computeSmaSeries,
} from './indicators.ts';

function roundOrNull(v: number | null | undefined, d = 3): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function computeRollingBollinger(
  closes: number[],
  period = 20,
  stdDevMult = 2,
): { upper: Array<number | null>; middle: Array<number | null>; lower: Array<number | null> } {
  const upper: Array<number | null> = new Array(closes.length).fill(null);
  const middle: Array<number | null> = new Array(closes.length).fill(null);
  const lower: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length < period) return { upper, middle, lower };
  for (let i = period - 1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    const mean = sum / period;
    let varSum = 0;
    for (let j = i - period + 1; j <= i; j++) varSum += (closes[j] - mean) ** 2;
    const sd = Math.sqrt(varSum / period);
    middle[i] = roundOrNull(mean);
    upper[i] = roundOrNull(mean + stdDevMult * sd);
    lower[i] = roundOrNull(mean - stdDevMult * sd);
  }
  return { upper, middle, lower };
}

function computeRollingMacd(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9,
): { line: Array<number | null>; signal: Array<number | null>; histogram: Array<number | null> } {
  const fastEma = computeEmaSeries(closes, fast);
  const slowEma = computeEmaSeries(closes, slow);
  const line: Array<number | null> = new Array(closes.length).fill(null);
  const sigOut: Array<number | null> = new Array(closes.length).fill(null);
  const hist: Array<number | null> = new Array(closes.length).fill(null);

  const validIndices: number[] = [];
  const validValues: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (fastEma[i] !== null && slowEma[i] !== null) {
      const m = (fastEma[i] as number) - (slowEma[i] as number);
      line[i] = roundOrNull(m, 4);
      validIndices.push(i);
      validValues.push(m);
    }
  }
  const sigValues = computeEmaSeries(validValues, signal);
  for (let k = 0; k < validIndices.length; k++) {
    const idx = validIndices[k];
    const s = sigValues[k];
    if (s !== null) {
      sigOut[idx] = roundOrNull(s, 4);
      hist[idx] = roundOrNull(validValues[k] - s, 4);
    }
  }
  return { line, signal: sigOut, histogram: hist };
}

function computeRollingIchimoku(candles: OhlcCandle[]) {
  const n = candles.length;
  const tenkan: Array<number | null> = new Array(n).fill(null);
  const kijun: Array<number | null> = new Array(n).fill(null);
  const spanA: Array<number | null> = new Array(n).fill(null);
  const spanB: Array<number | null> = new Array(n).fill(null);

  const midpointAt = (idx: number, len: number): number | null => {
    if (idx + 1 < len) return null;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = idx - len + 1; j <= idx; j++) {
      if (candles[j].high > hi) hi = candles[j].high;
      if (candles[j].low < lo) lo = candles[j].low;
    }
    return (hi + lo) / 2;
  };

  for (let i = 0; i < n; i++) {
    const t = midpointAt(i, 9);
    const k = midpointAt(i, 26);
    const sb = midpointAt(i, 52);
    tenkan[i] = roundOrNull(t);
    kijun[i] = roundOrNull(k);
    spanA[i] = t !== null && k !== null ? roundOrNull((t + k) / 2) : null;
    spanB[i] = roundOrNull(sb);
  }
  return { tenkan, kijun, spanA, spanB };
}

function computeRollingStochastic(candles: OhlcCandle[], kPeriod = 14, dPeriod = 3) {
  const n = candles.length;
  const kOut: Array<number | null> = new Array(n).fill(null);
  const dOut: Array<number | null> = new Array(n).fill(null);
  if (n < kPeriod) return { k: kOut, d: dOut };

  for (let i = kPeriod - 1; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (candles[j].high > hi) hi = candles[j].high;
      if (candles[j].low < lo) lo = candles[j].low;
    }
    const span = hi - lo;
    kOut[i] = span > 0 ? roundOrNull(((candles[i].close - lo) / span) * 100, 2) : 50;
  }

  for (let i = kPeriod - 1 + dPeriod - 1; i < n; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - dPeriod + 1; j <= i; j++) {
      const v = kOut[j];
      if (v === null) {
        ok = false;
        break;
      }
      sum += v;
    }
    if (ok) dOut[i] = roundOrNull(sum / dPeriod, 2);
  }
  return { k: kOut, d: dOut };
}

function computeRollingAdx(candles: OhlcCandle[], period = 14) {
  const n = candles.length;
  const adx: Array<number | null> = new Array(n).fill(null);
  const plusDi: Array<number | null> = new Array(n).fill(null);
  const minusDi: Array<number | null> = new Array(n).fill(null);
  if (n < period * 2) return { adx, plusDi, minusDi };

  const tr: number[] = new Array(n).fill(0);
  const pdm: number[] = new Array(n).fill(0);
  const ndm: number[] = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    pdm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    ndm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
    tr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close),
    );
  }

  let smoothTr = 0;
  let smoothPdm = 0;
  let smoothNdm = 0;
  for (let i = 1; i <= period; i++) {
    smoothTr += tr[i];
    smoothPdm += pdm[i];
    smoothNdm += ndm[i];
  }

  const dxValues: number[] = [];
  const dxIndices: number[] = [];
  for (let i = period; i < n; i++) {
    if (i > period) {
      smoothTr = smoothTr - smoothTr / period + tr[i];
      smoothPdm = smoothPdm - smoothPdm / period + pdm[i];
      smoothNdm = smoothNdm - smoothNdm / period + ndm[i];
    }
    const pdi = smoothTr > 0 ? (smoothPdm / smoothTr) * 100 : 0;
    const ndi = smoothTr > 0 ? (smoothNdm / smoothTr) * 100 : 0;
    plusDi[i] = roundOrNull(pdi, 2);
    minusDi[i] = roundOrNull(ndi, 2);
    const diSum = pdi + ndi;
    const dx = diSum > 0 ? (Math.abs(pdi - ndi) / diSum) * 100 : 0;
    dxValues.push(dx);
    dxIndices.push(i);
  }

  if (dxValues.length >= period) {
    let smoothAdx = 0;
    for (let k = 0; k < period; k++) smoothAdx += dxValues[k];
    smoothAdx /= period;
    adx[dxIndices[period - 1]] = roundOrNull(smoothAdx, 2);
    for (let k = period; k < dxValues.length; k++) {
      smoothAdx = (smoothAdx * (period - 1) + dxValues[k]) / period;
      adx[dxIndices[k]] = roundOrNull(smoothAdx, 2);
    }
  }
  return { adx, plusDi, minusDi };
}

export function computeChartOverlays(input: {
  candles: OhlcCandle[];
  timeframe: Timeframe;
  dataStatus: FeedStatus;
  supports: PriceZone[];
  resistances: PriceZone[];
  structure: MarketStructureReport | null;
}): ChartOverlaysResponse {
  const { candles, timeframe, dataStatus, supports, resistances, structure } = input;
  const closes = candles.map((c) => c.close);
  const timestamps = candles.map((c) => c.timestampMs);

  const validVolCount = candles.filter((c) => c.volume !== null && Number.isFinite(c.volume) && c.volume >= 0).length;
  const volumeAvailable = candles.length > 0 && validVolCount >= Math.max(5, Math.floor(candles.length * 0.6));

  const vwap: Array<number | null> = new Array(candles.length).fill(null);
  if (volumeAvailable) {
    let cumPV = 0;
    let cumV = 0;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const v = c.volume ?? 0;
      const tp = (c.high + c.low + c.close) / 3;
      cumPV += tp * v;
      cumV += v;
      vwap[i] = cumV > 0 ? roundOrNull(cumPV / cumV) : null;
    }
  }

  const bb = computeRollingBollinger(closes, 20, 2);
  const macd = computeRollingMacd(closes, 12, 26, 9);
  const ichi = computeRollingIchimoku(candles);
  const stoch = computeRollingStochastic(candles, 14, 3);
  const adxRes = computeRollingAdx(candles, 14);

  const zones = structure?.zones ?? [];
  const orderBlocks = zones.filter((z) => z.kind === 'ORDER_BLOCK_BULLISH' || z.kind === 'ORDER_BLOCK_BEARISH');
  const fvgZones = zones.filter((z) => z.kind === 'FVG_BULLISH' || z.kind === 'FVG_BEARISH');
  const liquidityZones = zones.filter((z) => z.kind === 'LIQUIDITY_ZONE_HIGH' || z.kind === 'LIQUIDITY_ZONE_LOW');
  const structureEvents = (structure?.events ?? []).filter(
    (e) =>
      e.type === 'BOS_BULLISH' ||
      e.type === 'BOS_BEARISH' ||
      e.type === 'CHOCH_BULLISH' ||
      e.type === 'CHOCH_BEARISH' ||
      e.type === 'MSS_BULLISH' ||
      e.type === 'MSS_BEARISH',
  );

  return {
    instrument: ALLOWED_INSTRUMENT,
    timeframe,
    dataStatus,
    closedBarsCount: candles.length,
    timestamps,
    series: {
      ema9: computeEmaSeries(closes, 9).map((v) => roundOrNull(v)),
      ema20: computeEmaSeries(closes, 20).map((v) => roundOrNull(v)),
      ema50: computeEmaSeries(closes, 50).map((v) => roundOrNull(v)),
      ema200: computeEmaSeries(closes, 200).map((v) => roundOrNull(v)),
      sma20: computeSmaSeries(closes, 20).map((v) => roundOrNull(v)),
      sma50: computeSmaSeries(closes, 50).map((v) => roundOrNull(v)),
      bbUpper: bb.upper,
      bbMiddle: bb.middle,
      bbLower: bb.lower,
      vwap,
      ichimokuTenkan: ichi.tenkan,
      ichimokuKijun: ichi.kijun,
      ichimokuSpanA: ichi.spanA,
      ichimokuSpanB: ichi.spanB,
      rsi14: computeRsiSeries(closes, 14).map((v) => roundOrNull(v, 2)),
      macdLine: macd.line,
      macdSignal: macd.signal,
      macdHistogram: macd.histogram,
      atr14: computeAtrSeries(candles, 14).map((v) => roundOrNull(v, 4)),
      stochK: stoch.k,
      stochD: stoch.d,
      adx14: adxRes.adx,
      plusDi14: adxRes.plusDi,
      minusDi14: adxRes.minusDi,
    },
    supports,
    resistances,
    orderBlocks,
    fvgZones,
    liquidityZones,
    structureEvents,
    fibonacci: structure?.fibonacci ?? null,
    volumeAvailable,
    volumeNote: volumeAvailable
      ? 'Tick/provider volume only — NOT centralized global gold volume.'
      : 'Volume/VWAP indisponible chez le fournisseur actuel.',
  };
}
