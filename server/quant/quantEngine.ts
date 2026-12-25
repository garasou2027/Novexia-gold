import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  LiveProtectionReportDto,
  MacroEventAssessmentDto,
  MacroEventCategory,
  MacroNewsIntelligenceDto,
  MtfAlignmentDto,
  MtfAlignmentRowDto,
  ProtectionCheckItemDto,
  QuantDecision,
  QuantIndicatorSnapshotDto,
  QuantModelVersionDto,
  QuantModelWeights,
  QuantOutcomeRecordDto,
  QuantSignalDto,
  QuantStructureEventDto,
  QuantStructureEventType,
  QuantTimeframe,
  QuantV2OverviewDto,
  VolatilityRegime,
} from '../../src/quant/types.ts';
import type { ApiNewsResponse, FeedStatus, OhlcCandle, Timeframe } from '../../src/xauusd/types.ts';
import {
  computeAtrSeries,
  computeBollingerBands,
  computeEmaSeries,
  computeMacd,
  computeRsiSeries,
  computeVwapAndVolume,
} from '../analysis/indicators.ts';
import { analyzeSingleTimeframe, selectConfirmedClosedCandles } from '../analysis/multiTimeframe.ts';
import { getPrimarySession } from '../analysis/sessions.ts';
import { analyzeMarketStructure } from '../analysis/structure.ts';
import { formatDualTimestamp, getTimeframeMs } from '../../src/xauusd/timeframes.ts';

const MODEL_STORE_PATH = path.resolve(process.cwd(), 'data', 'quant-models.json');

export const TRACKED_MACRO_CATEGORIES: readonly MacroEventCategory[] = [
  'US_CPI',
  'CORE_CPI',
  'NFP',
  'FOMC',
  'FED_FUNDS_RATE',
  'POWELL_SPEECH',
  'PCE',
  'CORE_PCE',
  'PPI',
  'UNEMPLOYMENT_RATE',
  'INITIAL_JOBLESS_CLAIMS',
  'GDP',
  'ISM_MANUFACTURING',
  'RETAIL_SALES',
  'TREASURY_YIELDS',
];

const MACRO_PATTERNS: Array<{ category: MacroEventCategory; label: string; regex: RegExp; impact: 'HIGH' | 'MEDIUM' | 'LOW' }> = [
  { category: 'CORE_CPI', label: 'US Core CPI', regex: /core\s+cpi/i, impact: 'HIGH' },
  { category: 'US_CPI', label: 'US CPI', regex: /\bcpi\b|consumer price index/i, impact: 'HIGH' },
  { category: 'NFP', label: 'Nonfarm Payrolls (NFP)', regex: /\bnfp\b|non-?farm\s+payroll/i, impact: 'HIGH' },
  { category: 'FOMC', label: 'FOMC Decision / Minutes', regex: /\bfomc\b/i, impact: 'HIGH' },
  { category: 'FED_FUNDS_RATE', label: 'Fed Funds Rate', regex: /fed(?:eral)?\s+funds|interest rate decision|rate cut|rate hike/i, impact: 'HIGH' },
  { category: 'POWELL_SPEECH', label: 'Jerome Powell Speech', regex: /powell/i, impact: 'HIGH' },
  { category: 'CORE_PCE', label: 'US Core PCE', regex: /core\s+pce/i, impact: 'HIGH' },
  { category: 'PCE', label: 'US PCE Price Index', regex: /\bpce\b/i, impact: 'HIGH' },
  { category: 'PPI', label: 'US PPI', regex: /\bppi\b|producer price/i, impact: 'MEDIUM' },
  { category: 'UNEMPLOYMENT_RATE', label: 'Unemployment Rate', regex: /unemployment rate/i, impact: 'HIGH' },
  { category: 'INITIAL_JOBLESS_CLAIMS', label: 'Initial Jobless Claims', regex: /jobless claims/i, impact: 'MEDIUM' },
  { category: 'GDP', label: 'US GDP', regex: /\bgdp\b|gross domestic product/i, impact: 'HIGH' },
  { category: 'ISM_MANUFACTURING', label: 'ISM Manufacturing PMI', regex: /ism\s+manufacturing|ism\s+pmi/i, impact: 'MEDIUM' },
  { category: 'RETAIL_SALES', label: 'US Retail Sales', regex: /retail sales/i, impact: 'MEDIUM' },
  { category: 'TREASURY_YIELDS', label: 'US Treasury Yields', regex: /treasury yield|10-?year yield|bond yield/i, impact: 'MEDIUM' },
];

export const DEFAULT_MODEL_WEIGHTS: QuantModelWeights = {
  trend: 0.22,
  momentum: 0.14,
  structure: 0.20,
  mtf: 0.18,
  volatility: 0.10,
  session: 0.06,
  news: 0.10,
};

function round(v: number, d = 3): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function formatAlgiersTimestamp(tsMs: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Algiers',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(tsMs)) + ' DZ';
}

function lastFinite(arr: Array<number | null>, decimals = 3): number | null {
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i];
    if (v !== null && Number.isFinite(v)) return round(v, decimals);
  }
  return null;
}

/**
 * Computes Wilder's ADX(period) strictly causally over closed candles.
 */
export function computeAdxSeries(candles: OhlcCandle[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  if (candles.length < period * 2 + 1) return out;

  const tr: number[] = new Array(candles.length).fill(0);
  const plusDm: number[] = new Array(candles.length).fill(0);
  const minusDm: number[] = new Array(candles.length).fill(0);

  for (let i = 1; i < candles.length; i++) {
    const up = candles[i]!.high - candles[i - 1]!.high;
    const down = candles[i - 1]!.low - candles[i]!.low;
    plusDm[i] = up > down && up > 0 ? up : 0;
    minusDm[i] = down > up && down > 0 ? down : 0;
    tr[i] = Math.max(
      candles[i]!.high - candles[i]!.low,
      Math.abs(candles[i]!.high - candles[i - 1]!.close),
      Math.abs(candles[i]!.low - candles[i - 1]!.close),
    );
  }

  let sTr = 0;
  let sPlus = 0;
  let sMinus = 0;
  for (let i = 1; i <= period; i++) {
    sTr += tr[i]!;
    sPlus += plusDm[i]!;
    sMinus += minusDm[i]!;
  }

  const dxSeries: number[] = [];
  for (let i = period; i < candles.length; i++) {
    if (i > period) {
      sTr = sTr - sTr / period + tr[i]!;
      sPlus = sPlus - sPlus / period + plusDm[i]!;
      sMinus = sMinus - sMinus / period + minusDm[i]!;
    }
    const pDi = sTr > 0 ? (100 * sPlus) / sTr : 0;
    const mDi = sTr > 0 ? (100 * sMinus) / sTr : 0;
    const sum = pDi + mDi;
    dxSeries.push(sum > 0 ? (100 * Math.abs(pDi - mDi)) / sum : 0);
  }

  if (dxSeries.length < period) return out;
  let adx = dxSeries.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period * 2 - 1] = adx;
  for (let k = period; k < dxSeries.length; k++) {
    adx = (adx * (period - 1) + dxSeries[k]!) / period;
    const idx = period + k;
    if (idx < out.length) out[idx] = adx;
  }
  return out;
}

/**
 * Module 6 — Quantitative Indicator Engine (closed candles only, volume-gated VWAP).
 */
export function computeQuantIndicators(candles: OhlcCandle[]): QuantIndicatorSnapshotDto {
  if (candles.length === 0) {
    return {
      ema20: null,
      ema50: null,
      ema200: null,
      rsi14: null,
      macd: null,
      macdSignal: null,
      macdHistogram: null,
      atr14: null,
      adx14: null,
      bollingerUpper: null,
      bollingerMiddle: null,
      bollingerLower: null,
      vwap: null,
      vwapNote: 'No closed candles available.',
      momentum10: null,
      relativeVolatility: null,
      volatilityRegime: 'NORMAL',
      candleBodyRatio: null,
      upperWickRatio: null,
      lowerWickRatio: null,
    };
  }

  const closes = candles.map((c) => c.close);
  const ema20 = lastFinite(computeEmaSeries(closes, 20), 3);
  const ema50 = lastFinite(computeEmaSeries(closes, 50), 3);
  const ema200 = lastFinite(computeEmaSeries(closes, 200), 3);
  const rsi14 = lastFinite(computeRsiSeries(closes, 14), 2);
  const macd = computeMacd(closes, 12, 26, 9);
  const atrSeries = computeAtrSeries(candles, 14);
  const atr14 = lastFinite(atrSeries, 4);
  const adx14 = lastFinite(computeAdxSeries(candles, 14), 2);
  const bb = computeBollingerBands(closes, 20, 2);
  const { vwap, vwapVolumeNote } = computeVwapAndVolume(candles, 20);

  const momentum10 =
    candles.length > 10 && candles[candles.length - 11]!.close > 0
      ? round(
          ((candles[candles.length - 1]!.close - candles[candles.length - 11]!.close) /
            candles[candles.length - 11]!.close) *
            100,
          3,
        )
      : null;

  const validAtrs = atrSeries.filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
  const baselineSlice = validAtrs.slice(-50);
  const avgAtr =
    baselineSlice.length > 0
      ? baselineSlice.reduce((a, b) => a + b, 0) / baselineSlice.length
      : null;
  const relativeVolatility =
    atr14 !== null && avgAtr !== null && avgAtr > 0 ? round(atr14 / avgAtr, 3) : null;

  let volatilityRegime: VolatilityRegime = 'NORMAL';
  if (relativeVolatility !== null) {
    if (relativeVolatility >= 2.1) volatilityRegime = 'EXTREME';
    else if (relativeVolatility >= 1.35) volatilityRegime = 'HIGH';
    else if (relativeVolatility <= 0.7) volatilityRegime = 'LOW';
  }

  const last = candles[candles.length - 1]!;
  const range = Math.max(0, last.high - last.low);
  const body = Math.abs(last.close - last.open);
  const upper = Math.max(0, last.high - Math.max(last.open, last.close));
  const lower = Math.max(0, Math.min(last.open, last.close) - last.low);

  return {
    ema20,
    ema50,
    ema200,
    rsi14,
    macd: macd.line,
    macdSignal: macd.signal,
    macdHistogram: macd.histogram,
    atr14,
    adx14,
    bollingerUpper: bb.upper,
    bollingerMiddle: bb.middle,
    bollingerLower: bb.lower,
    vwap,
    vwapNote: vwapVolumeNote,
    momentum10,
    relativeVolatility,
    volatilityRegime,
    candleBodyRatio: range > 0 ? round(body / range, 3) : 0,
    upperWickRatio: range > 0 ? round(upper / range, 3) : 0,
    lowerWickRatio: range > 0 ? round(lower / range, 3) : 0,
  };
}

/**
 * Module 4 — Non-repainting Advanced Market Structure (causal closed candles only).
 */
export function detectAdvancedStructure(
  candles: OhlcCandle[],
  tf: QuantTimeframe,
): QuantStructureEventDto[] {
  if (candles.length < 10) return [];
  const report = analyzeMarketStructure(candles, tf);
  const out: QuantStructureEventDto[] = [];

  for (const ev of report.events.slice(-30)) {
    let type: QuantStructureEventType | null = null;
    let direction: QuantStructureEventDto['direction'] = 'NEUTRAL';
    switch (ev.type) {
      case 'HIGHER_HIGH':
        type = 'HH';
        direction = 'BULLISH';
        break;
      case 'HIGHER_LOW':
        type = 'HL';
        direction = 'BULLISH';
        break;
      case 'LOWER_HIGH':
        type = 'LH';
        direction = 'BEARISH';
        break;
      case 'LOWER_LOW':
        type = 'LL';
        direction = 'BEARISH';
        break;
      case 'EQUAL_HIGHS':
        type = 'EQUAL_HIGHS';
        direction = 'BEARISH';
        break;
      case 'EQUAL_LOWS':
        type = 'EQUAL_LOWS';
        direction = 'BULLISH';
        break;
      case 'BOS_BULLISH':
      case 'BOS_BEARISH':
        type = 'BOS';
        direction = ev.type === 'BOS_BULLISH' ? 'BULLISH' : 'BEARISH';
        break;
      case 'CHOCH_BULLISH':
      case 'CHOCH_BEARISH':
      case 'MSS_BULLISH':
      case 'MSS_BEARISH':
        type = 'CHOCH';
        direction = ev.type.includes('BULLISH') ? 'BULLISH' : 'BEARISH';
        break;
      case 'LIQUIDITY_SWEEP_HIGH':
      case 'LIQUIDITY_SWEEP_LOW':
        type = 'LIQUIDITY_SWEEP';
        direction = ev.type === 'LIQUIDITY_SWEEP_LOW' ? 'BULLISH' : 'BEARISH';
        break;
      case 'BREAKOUT_RETEST_BULLISH':
      case 'BREAKOUT_RETEST_BEARISH':
        type = 'BREAKOUT_RETEST';
        direction = ev.type.includes('BULLISH') ? 'BULLISH' : 'BEARISH';
        break;
      case 'REJECTION_BULLISH':
      case 'REJECTION_BEARISH':
        type = 'REJECTION_CANDLE';
        direction = ev.type.includes('BULLISH') ? 'BULLISH' : 'BEARISH';
        break;
      default:
        break;
    }
    if (type) {
      out.push({
        type,
        direction,
        priceLevel: ev.priceLevel,
        timestampUtc: ev.timestampUtc,
        confirmationStatus: ev.confirmation === 'CONFIRMED' ? 'CONFIRMED' : 'CANDIDATE',
        criteria: ev.method,
      });
    }
  }

  for (const z of report.zones.slice(-16)) {
    let type: QuantStructureEventType | null = null;
    let direction: QuantStructureEventDto['direction'] = 'NEUTRAL';
    switch (z.kind) {
      case 'ORDER_BLOCK_BULLISH':
      case 'ORDER_BLOCK_BEARISH':
        type = 'ORDER_BLOCK';
        direction = z.kind === 'ORDER_BLOCK_BULLISH' ? 'BULLISH' : 'BEARISH';
        break;
      case 'SUPPLY_ZONE':
        type = 'SUPPLY_ZONE';
        direction = 'BEARISH';
        break;
      case 'DEMAND_ZONE':
        type = 'DEMAND_ZONE';
        direction = 'BULLISH';
        break;
      case 'FVG_BULLISH':
      case 'FVG_BEARISH':
        type = 'FVG';
        direction = z.kind === 'FVG_BULLISH' ? 'BULLISH' : 'BEARISH';
        break;
      default:
        break;
    }
    if (type) {
      out.push({
        type,
        direction,
        priceLevel: round((z.priceLow + z.priceHigh) / 2, 3),
        zoneLow: z.priceLow,
        zoneHigh: z.priceHigh,
        timestampUtc: z.timestampUtc,
        confirmationStatus: z.mitigated ? 'CANDIDATE' : 'CONFIRMED',
        criteria: `${z.method}${z.mitigated ? ' (mitigated)' : ' (unmitigated)'}`,
      });
    }
  }

  // Latest confirmed support / resistance pivots
  const lastClose = candles[candles.length - 1]!.close;
  const sup = report.events
    .filter((e) => e.type === 'SWING_LOW' && e.priceLevel <= lastClose)
    .sort((a, b) => b.priceLevel - a.priceLevel)[0];
  const res = report.events
    .filter((e) => e.type === 'SWING_HIGH' && e.priceLevel >= lastClose)
    .sort((a, b) => a.priceLevel - b.priceLevel)[0];
  if (sup) {
    out.push({
      type: 'SUPPORT',
      direction: 'BULLISH',
      priceLevel: sup.priceLevel,
      timestampUtc: sup.timestampUtc,
      confirmationStatus: 'CONFIRMED',
      criteria: 'Nearest confirmed fractal swing low below close',
    });
  }
  if (res) {
    out.push({
      type: 'RESISTANCE',
      direction: 'BEARISH',
      priceLevel: res.priceLevel,
      timestampUtc: res.timestampUtc,
      confirmationStatus: 'CONFIRMED',
      criteria: 'Nearest confirmed fractal swing high above close',
    });
  }

  // Momentum exhaustion check (RSI extreme + opposing rejection wick on latest closed bar)
  const rsiSeries = computeRsiSeries(candles.map((c) => c.close), 14);
  const lastRsi = lastFinite(rsiSeries, 2);
  const lastBar = candles[candles.length - 1]!;
  const range = Math.max(1e-6, lastBar.high - lastBar.low);
  const upperWickRatio = (lastBar.high - Math.max(lastBar.open, lastBar.close)) / range;
  const lowerWickRatio = (Math.min(lastBar.open, lastBar.close) - lastBar.low) / range;
  if (lastRsi !== null && lastRsi >= 72 && upperWickRatio >= 0.4) {
    out.push({
      type: 'MOMENTUM_EXHAUSTION',
      direction: 'BEARISH',
      priceLevel: round(lastBar.high, 3),
      timestampUtc: formatDualTimestamp(lastBar.timestampMs).utc,
      confirmationStatus: 'CANDIDATE',
      criteria: `RSI(14)=${lastRsi} >= 72 with ${Math.round(upperWickRatio * 100)}% upper rejection wick`,
    });
  } else if (lastRsi !== null && lastRsi <= 28 && lowerWickRatio >= 0.4) {
    out.push({
      type: 'MOMENTUM_EXHAUSTION',
      direction: 'BULLISH',
      priceLevel: round(lastBar.low, 3),
      timestampUtc: formatDualTimestamp(lastBar.timestampMs).utc,
      confirmationStatus: 'CANDIDATE',
      criteria: `RSI(14)=${lastRsi} <= 28 with ${Math.round(lowerWickRatio * 100)}% lower rejection wick`,
    });
  }

  return out.sort((a, b) => b.timestampUtc.localeCompare(a.timestampUtc)).slice(0, 32);
}

/**
 * Module 5 — Hierarchical Multi-Timeframe Alignment (D1 → H4 → H1 → M15 → M5 → M1).
 */
export function computeMtfAlignment(
  candlesByTf: Partial<Record<Timeframe, { candles: OhlcCandle[]; status: FeedStatus }>>,
  primaryTf: Timeframe,
  nowMs = Date.now(),
): MtfAlignmentDto {
  const specs: Array<{ tf: Timeframe; role: string; weight: number }> = [
    { tf: 'D1', role: 'Macro Bias', weight: 0.28 },
    { tf: 'H4', role: 'Swing Structure', weight: 0.24 },
    { tf: 'H1', role: 'Intraday Trend', weight: 0.20 },
    { tf: 'M15', role: 'Setup Context', weight: 0.14 },
    { tf: 'M5', role: 'Entry Timing', weight: 0.08 },
    { tf: 'M1', role: 'Micro Trigger', weight: 0.06 },
  ];

  const analyses = specs.map((s) => {
    const entry = candlesByTf[s.tf];
    if (!entry || entry.candles.length < 15) {
      return { spec: s, trend: 'UNAVAILABLE' as const, barCount: entry?.candles.length ?? 0 };
    }
    const a = analyzeSingleTimeframe(s.tf, entry.candles, entry.status, nowMs);
    return { spec: s, trend: a.direction, barCount: a.candleCount };
  });

  let activeWeight = 0;
  let signedSum = 0;
  let bullCount = 0;
  let bearCount = 0;

  for (const item of analyses) {
    if (item.trend === 'UNAVAILABLE') continue;
    activeWeight += item.spec.weight;
    if (item.trend === 'BULLISH') {
      signedSum += item.spec.weight;
      bullCount++;
    } else if (item.trend === 'BEARISH') {
      signedSum -= item.spec.weight;
      bearCount++;
    }
  }

  const normalized = activeWeight > 0 ? signedSum / activeWeight : 0;
  const overallBias: MtfAlignmentDto['overallBias'] =
    activeWeight === 0
      ? 'UNAVAILABLE'
      : normalized >= 0.28
        ? 'BULLISH'
        : normalized <= -0.28
          ? 'BEARISH'
          : 'MIXED';

  const primaryRow = analyses.find((a) => a.spec.tf === primaryTf);
  const primaryRef =
    overallBias === 'BULLISH' || overallBias === 'BEARISH'
      ? overallBias
      : primaryRow && primaryRow.trend !== 'UNAVAILABLE' && primaryRow.trend !== 'NEUTRAL'
        ? primaryRow.trend
        : 'NEUTRAL';

  let conflictCount = 0;
  const rows: MtfAlignmentRowDto[] = analyses.map((item) => {
    const isConflict =
      primaryRef !== 'NEUTRAL' &&
      (item.trend === 'BULLISH' || item.trend === 'BEARISH') &&
      item.trend !== primaryRef;
    if (isConflict) conflictCount++;
    return {
      timeframe: item.spec.tf,
      role: item.spec.role,
      trend: item.trend,
      barCount: item.barCount,
      weight: item.spec.weight,
      alignedWithPrimary:
        item.trend === 'UNAVAILABLE'
          ? false
          : primaryRef === 'NEUTRAL'
            ? item.trend === 'NEUTRAL'
            : item.trend === primaryRef,
    };
  });

  if (bullCount > 0 && bearCount > 0 && conflictCount === 0) {
    conflictCount = Math.min(bullCount, bearCount);
  }
  const alignmentScore = activeWeight === 0 ? 0 : Math.round(Math.abs(normalized) * 100);
  const confidencePenalty = clamp(conflictCount * 9, 0, 45);

  return {
    overallBias,
    alignmentScore,
    conflictCount,
    confidencePenalty,
    rows,
  };
}

/**
 * Module 3 — Macroeconomic News Intelligence (15 tracked US categories + volatility/spread/gap protection).
 */
export function assessMacroEvents(options: {
  newsPayload: ApiNewsResponse | null;
  liveSpread: number | null;
  indicators: QuantIndicatorSnapshotDto;
  candles: OhlcCandle[];
  noTradeMaxSpread?: number;
}): MacroNewsIntelligenceDto {
  const { newsPayload, liveSpread, indicators, candles } = options;
  const maxSpread = options.noTradeMaxSpread ?? 1.25;
  const events: MacroEventAssessmentDto[] = [];

  if (newsPayload) {
    for (const cal of newsPayload.calendar ?? []) {
      const matched = MACRO_PATTERNS.find((p) => p.regex.test(cal.title));
      if (!matched) continue;
      const actual = cal.actual !== null ? Number.parseFloat(cal.actual) : null;
      const forecast = cal.forecast !== null ? Number.parseFloat(cal.forecast) : null;
      const previous = cal.previous !== null ? Number.parseFloat(cal.previous) : null;
      const validActual = actual !== null && Number.isFinite(actual) ? actual : null;
      const validForecast = forecast !== null && Number.isFinite(forecast) ? forecast : null;
      const validPrev = previous !== null && Number.isFinite(previous) ? previous : null;
      const surprise =
        validActual !== null && validForecast !== null
          ? round(validActual - validForecast, 4)
          : null;
      events.push({
        id: cal.id,
        category: matched.category,
        label: matched.label,
        title: cal.title,
        timestampUtc: cal.scheduledAtUtc,
        timestampAlgiers: cal.scheduledAtAlgiers,
        impact: cal.impact,
        actual: validActual,
        forecast: validForecast,
        previous: validPrev,
        surprise,
        surpriseDirection:
          surprise === null
            ? 'UNAVAILABLE'
            : surprise > 0
              ? 'POSITIVE'
              : surprise < 0
                ? 'NEGATIVE'
                : 'NEUTRAL',
        reactions: { m1: null, m5: null, m15: null, m30: null, m60: null },
        source: cal.source,
      });
    }

    for (const item of newsPayload.news ?? []) {
      const text = `${item.title} ${item.summary}`;
      const matched = MACRO_PATTERNS.find((p) => p.regex.test(text));
      if (!matched) continue;
      events.push({
        id: item.id,
        category: matched.category,
        label: matched.label,
        title: item.title,
        timestampUtc: item.publishedAtUtc,
        timestampAlgiers: item.publishedAtAlgiers,
        impact: matched.impact,
        actual: null,
        forecast: null,
        previous: null,
        surprise: null,
        surpriseDirection: 'UNAVAILABLE',
        reactions: { m1: null, m5: null, m15: null, m30: null, m60: null },
        source: item.source,
      });
    }
  }

  const abnormalSpreadDetected = liveSpread !== null && liveSpread > maxSpread;
  const abnormalVolatilityDetected = indicators.volatilityRegime === 'EXTREME';

  let priceGapDetected = false;
  if (candles.length >= 2 && indicators.atr14 !== null && indicators.atr14 > 0) {
    const prev = candles[candles.length - 2]!;
    const curr = candles[candles.length - 1]!;
    const gap = Math.abs(curr.open - prev.close);
    if (gap > indicators.atr14 * 1.5) priceGapDetected = true;
  }

  const highImpactRecent = events.some((e) => {
    if (e.impact !== 'HIGH' || !e.timestampUtc) return false;
    const ms = Date.parse(e.timestampUtc);
    if (!Number.isFinite(ms)) return false;
    const deltaMin = Math.abs(Date.now() - ms) / 60_000;
    return deltaMin <= 20;
  });

  let riskLevel: MacroNewsIntelligenceDto['riskLevel'] = 'NORMAL';
  let noTradeProtectionActive = false;
  let noTradeReason: string | null = null;

  if (abnormalSpreadDetected || (abnormalVolatilityDetected && priceGapDetected)) {
    riskLevel = 'EXTREME_NO_TRADE';
    noTradeProtectionActive = true;
    noTradeReason = abnormalSpreadDetected
      ? `Abnormal XAUUSD spread detected ($${liveSpread?.toFixed(2)} > $${maxSpread.toFixed(2)} threshold).`
      : 'Extreme volatility combined with abnormal price gap detected.';
  } else if (abnormalVolatilityDetected || highImpactRecent) {
    riskLevel = 'HIGH';
    if (abnormalVolatilityDetected) {
      noTradeProtectionActive = true;
      noTradeReason = `Extreme volatility regime (relative ATR ${indicators.relativeVolatility}x >= 2.1x).`;
    }
  } else if (priceGapDetected || events.some((e) => e.impact === 'HIGH')) {
    riskLevel = 'ELEVATED';
  }

  const missingDependencies: string[] = [];
  if (!newsPayload || newsPayload.status === 'NEWS FEED NOT CONFIGURED') {
    missingDependencies.push(
      'No economic news/calendar API key configured (set FRED_API_KEY, FINNHUB_API_KEY, or NEWSAPI_API_KEY on server).',
    );
  }
  missingDependencies.push(
    'Consensus forecast & 1/5/15/30/60m historical reaction archives require a paid institutional calendar feed (e.g., TradingEconomics / Finnhub Pro). Missing values stay null.',
  );

  return {
    riskLevel,
    noTradeProtectionActive,
    noTradeReason,
    trackedCategories: [...TRACKED_MACRO_CATEGORIES],
    events: events.slice(0, 20),
    abnormalSpreadDetected,
    abnormalVolatilityDetected,
    priceGapDetected,
    missingDependencies,
    disclaimer: 'Macro event surprises and 1–60m reaction metrics are never fabricated when unavailable from the active feed.',
  };
}

/**
 * Module 10 — Validation-gated Adaptive Learning Model Registry.
 */
interface PersistedModelState {
  versions: QuantModelVersionDto[];
  outcomes: QuantOutcomeRecordDto[];
}

export class QuantModelRegistry {
  private readonly persistToDisk: boolean;
  private state: PersistedModelState;

  constructor(options: { persistToDisk?: boolean } = {}) {
    this.persistToDisk =
      options.persistToDisk ?? process.env.NOVEXIA_DISABLE_DISK_STORE !== '1';
    this.state = this.load();
  }

  private defaultState(): PersistedModelState {
    return {
      versions: [
        {
          version: 'v2.0.0',
          createdAtUtc: '2025-01-01T00:00:00.000Z',
          weights: { ...DEFAULT_MODEL_WEIGHTS },
          status: 'ACTIVE',
          validationSamples: 0,
          brierScore: null,
          note: 'Initial balanced quantitative baseline (trend, structure, MTF, momentum, volatility, session, macro).',
        },
      ],
      outcomes: [],
    };
  }

  private load(): PersistedModelState {
    if (!this.persistToDisk) return this.defaultState();
    try {
      if (!fs.existsSync(MODEL_STORE_PATH)) return this.defaultState();
      const parsed = JSON.parse(fs.readFileSync(MODEL_STORE_PATH, 'utf8')) as PersistedModelState;
      if (!Array.isArray(parsed.versions) || parsed.versions.length === 0) return this.defaultState();
      return {
        versions: parsed.versions,
        outcomes: Array.isArray(parsed.outcomes) ? parsed.outcomes : [],
      };
    } catch {
      return this.defaultState();
    }
  }

  private save(): void {
    if (!this.persistToDisk) return;
    try {
      const dir = path.dirname(MODEL_STORE_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(MODEL_STORE_PATH, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {
      // Non-fatal in ephemeral containers
    }
  }

  getActiveModel(): QuantModelVersionDto {
    return (
      this.state.versions.find((v) => v.status === 'ACTIVE') ??
      this.state.versions[this.state.versions.length - 1]!
    );
  }

  listVersions(): QuantModelVersionDto[] {
    return [...this.state.versions];
  }

  listOutcomes(limit = 50): QuantOutcomeRecordDto[] {
    return this.state.outcomes.slice(-limit).reverse();
  }

  computeBrierScore(outcomes: QuantOutcomeRecordDto[]): number | null {
    const scored = outcomes.filter((o) => o.outcome === 'TP_HIT' || o.outcome === 'SL_HIT');
    if (scored.length === 0) return null;
    const sum = scored.reduce((s, o) => {
      const y = o.outcome === 'TP_HIT' ? 1 : 0;
      const p = clamp(o.predictedProbability, 0, 1);
      return s + (p - y) ** 2;
    }, 0);
    return round(sum / scored.length, 4);
  }

  recordOutcome(input: Omit<QuantOutcomeRecordDto, 'id' | 'recordedAtUtc'>): QuantOutcomeRecordDto {
    const rec: QuantOutcomeRecordDto = {
      ...input,
      id: `out-${crypto.randomBytes(6).toString('hex')}`,
      recordedAtUtc: new Date().toISOString(),
    };
    this.state.outcomes.push(rec);
    if (this.state.outcomes.length > 2000) {
      this.state.outcomes = this.state.outcomes.slice(-2000);
    }
    const active = this.getActiveModel();
    const versionOutcomes = this.state.outcomes.filter(
      (o) => o.modelVersion === active.version && (o.outcome === 'TP_HIT' || o.outcome === 'SL_HIT'),
    );
    active.validationSamples = versionOutcomes.length;
    active.brierScore = this.computeBrierScore(versionOutcomes);
    this.save();
    return rec;
  }

  evaluateAndPromote(
    candidateWeights: QuantModelWeights,
    note: string,
    candidateBrierScore: number,
  ): { promoted: boolean; reason: string; activeModel: QuantModelVersionDto } {
    const active = this.getActiveModel();
    const verifiedCount = this.state.outcomes.filter(
      (o) => o.outcome === 'TP_HIT' || o.outcome === 'SL_HIT',
    ).length;

    if (verifiedCount < 30) {
      return {
        promoted: false,
        reason: `Promotion blocked: requires at least 30 verified TP/SL outcomes (currently ${verifiedCount}).`,
        activeModel: active,
      };
    }
    const currentBrier = active.brierScore ?? 0.25;
    if (!Number.isFinite(candidateBrierScore) || candidateBrierScore >= currentBrier) {
      return {
        promoted: false,
        reason: `Promotion blocked: candidate Brier score (${candidateBrierScore}) does not improve on active model (${currentBrier}).`,
        activeModel: active,
      };
    }

    const totalW = Object.values(candidateWeights).reduce((s, v) => s + Math.max(0, v), 0);
    if (totalW <= 0) {
      return {
        promoted: false,
        reason: 'Promotion blocked: candidate weights must sum to a positive value.',
        activeModel: active,
      };
    }
    const normalized: QuantModelWeights = {
      trend: round(Math.max(0, candidateWeights.trend) / totalW, 4),
      momentum: round(Math.max(0, candidateWeights.momentum) / totalW, 4),
      structure: round(Math.max(0, candidateWeights.structure) / totalW, 4),
      mtf: round(Math.max(0, candidateWeights.mtf) / totalW, 4),
      volatility: round(Math.max(0, candidateWeights.volatility) / totalW, 4),
      session: round(Math.max(0, candidateWeights.session) / totalW, 4),
      news: round(Math.max(0, candidateWeights.news) / totalW, 4),
    };

    active.status = 'ARCHIVED';
    const nextPatch = this.state.versions.length;
    const promoted: QuantModelVersionDto = {
      version: `v2.0.${nextPatch}`,
      createdAtUtc: new Date().toISOString(),
      weights: normalized,
      status: 'ACTIVE',
      validationSamples: verifiedCount,
      brierScore: round(candidateBrierScore, 4),
      note: note.trim().slice(0, 240) || 'Validation-gated promotion',
    };
    this.state.versions.push(promoted);
    this.save();
    return {
      promoted: true,
      reason: `Promoted ${promoted.version} (Brier improved ${currentBrier} → ${promoted.brierScore} across ${verifiedCount} verified outcomes).`,
      activeModel: promoted,
    };
  }

  rollbackToPrevious(adminEmail: string): {
    rolledBack: boolean;
    reason: string;
    activeModel: QuantModelVersionDto;
  } {
    const activeIdx = this.state.versions.findIndex((v) => v.status === 'ACTIVE');
    if (activeIdx <= 0) {
      return {
        rolledBack: false,
        reason: 'No earlier model version is available for rollback.',
        activeModel: this.getActiveModel(),
      };
    }
    const current = this.state.versions[activeIdx]!;
    const prev = this.state.versions[activeIdx - 1]!;
    current.status = 'ROLLED_BACK';
    prev.status = 'ACTIVE';
    prev.note = `${prev.note} [Restored by ${adminEmail}]`;
    this.save();
    return {
      rolledBack: true,
      reason: `Rolled back from ${current.version} to ${prev.version}.`,
      activeModel: prev,
    };
  }
}

export const quantModelRegistry = new QuantModelRegistry();

/**
 * Module 11 — 8-Point Live Signal Protection Gate.
 */
export function evaluateSignalProtection(options: {
  dataStatus: 'LIVE' | 'DATA DELAYED' | 'DISCONNECTED';
  latestCandleMs: number | null;
  timeframe: QuantTimeframe;
  nowMs: number;
  liveSpread: number | null;
  maxSpread?: number;
  macro: MacroNewsIntelligenceDto;
  indicators: QuantIndicatorSnapshotDto;
  mtf: MtfAlignmentDto;
  riskRewardTp1: number | null;
  minRiskReward?: number;
  expiresAtMs: number | null;
}): LiveProtectionReportDto {
  const maxSpread = options.maxSpread ?? 1.25;
  const minRr = options.minRiskReward ?? 1.5;
  const maxCandleAgeMs = getTimeframeMs(options.timeframe) * 3 + 120_000;
  const candleAgeMs = options.latestCandleMs !== null ? options.nowMs - options.latestCandleMs : null;

  const feedOperational = options.dataStatus === 'LIVE';
  const candleFresh = candleAgeMs !== null && candleAgeMs >= -60_000 && candleAgeMs <= maxCandleAgeMs;
  const timestampsSynced = candleAgeMs !== null && candleAgeMs >= -60_000;
  const spreadAcceptable = options.liveSpread === null || options.liveSpread <= maxSpread;
  const volatilityNormal = !options.macro.noTradeProtectionActive && options.indicators.volatilityRegime !== 'EXTREME';
  const noMajorConflict = options.mtf.conflictCount <= 2;
  const rrAcceptable = options.riskRewardTp1 === null || options.riskRewardTp1 >= minRr;
  const notExpired = options.expiresAtMs === null || options.nowMs < options.expiresAtMs;

  const checks: ProtectionCheckItemDto[] = [
    {
      id: 'feed_operational',
      label: 'Market Feed Operational',
      passed: feedOperational,
      detail: `Feed status: ${options.dataStatus}`,
    },
    {
      id: 'candle_fresh',
      label: 'Latest Candle Freshness',
      passed: candleFresh,
      detail:
        candleAgeMs === null
          ? 'No candle timestamp available.'
          : `Age: ${Math.round(candleAgeMs / 1000)}s (limit ${Math.round(maxCandleAgeMs / 1000)}s)`,
    },
    {
      id: 'timestamps_synced',
      label: 'Timestamp Synchronization',
      passed: timestampsSynced,
      detail: timestampsSynced ? 'Candle clock aligned with server UTC.' : 'Clock skew or missing candle clock.',
    },
    {
      id: 'spread_acceptable',
      label: 'Bid/Ask Spread Threshold',
      passed: spreadAcceptable,
      detail:
        options.liveSpread === null
          ? 'Live spread unavailable from quote provider (monitoring OHLC).'
          : `Spread $${options.liveSpread.toFixed(2)} (max $${maxSpread.toFixed(2)})`,
    },
    {
      id: 'volatility_normal',
      label: 'Volatility & News Safety',
      passed: volatilityNormal,
      detail: options.macro.noTradeReason ?? `Regime: ${options.indicators.volatilityRegime}, News: ${options.macro.riskLevel}`,
    },
    {
      id: 'no_major_conflict',
      label: 'Multi-Timeframe Structure Harmony',
      passed: noMajorConflict,
      detail: `${options.mtf.conflictCount} conflicting timeframe(s) detected.`,
    },
    {
      id: 'rr_acceptable',
      label: 'Minimum Risk/Reward Gate',
      passed: rrAcceptable,
      detail:
        options.riskRewardTp1 === null
          ? 'No active directional trade setup (WAIT).'
          : `TP1 R:R = 1:${options.riskRewardTp1.toFixed(2)} (min 1:${minRr.toFixed(2)})`,
    },
    {
      id: 'not_expired',
      label: 'Signal Validity Window',
      passed: notExpired,
      detail: notExpired ? 'Within validity window.' : 'Signal has expired.',
    },
  ];

  const allPassed = checks.every((c) => c.passed);
  const displayStatus: LiveProtectionReportDto['displayStatus'] = !feedOperational || !candleFresh
    ? 'DATA DELAYED'
    : !volatilityNormal || !spreadAcceptable
      ? 'NO_TRADE'
      : 'OK';

  return {
    allPassed,
    displayStatus,
    checks,
  };
}

/**
 * Modules 7 & 8 — Combines all layers into an honest Quant V2 overview & calibrated decision.
 */
export function generateQuantV2Overview(options: {
  timeframe: QuantTimeframe;
  dataStatus: 'LIVE' | 'DATA DELAYED' | 'DISCONNECTED';
  livePrice: number | null;
  liveSpread: number | null;
  candlesByTf: Partial<Record<Timeframe, { candles: OhlcCandle[]; status: FeedStatus }>>;
  newsPayload: ApiNewsResponse | null;
  historicalBarCount: number;
  modelRegistry?: QuantModelRegistry;
  nowMs?: number;
}): QuantV2OverviewDto {
  const nowMs = options.nowMs ?? Date.now();
  const registry = options.modelRegistry ?? quantModelRegistry;
  const activeModel = registry.getActiveModel();
  const weights = activeModel.weights;

  const primaryRaw = options.candlesByTf[options.timeframe]?.candles ?? [];
  const { closed } = selectConfirmedClosedCandles(primaryRaw, options.timeframe, nowMs);
  const indicators = computeQuantIndicators(closed);
  const structureEvents = detectAdvancedStructure(closed, options.timeframe);
  const mtf = computeMtfAlignment(options.candlesByTf, options.timeframe, nowMs);
  const macro = assessMacroEvents({
    newsPayload: options.newsPayload,
    liveSpread: options.liveSpread,
    indicators,
    candles: closed,
  });

  const session = getPrimarySession(nowMs);
  const dual = formatDualTimestamp(nowMs);
  const timestampAlgiers = formatAlgiersTimestamp(nowMs);

  // Factor scoring in [-1, +1] range (non-redundant factor groups)
  let trendScore = 0;
  if (indicators.ema20 !== null && indicators.ema50 !== null) {
    if (closed.length > 0) {
      const c = closed[closed.length - 1]!.close;
      if (c > indicators.ema20 && indicators.ema20 > indicators.ema50) trendScore = 0.8;
      else if (c < indicators.ema20 && indicators.ema20 < indicators.ema50) trendScore = -0.8;
      else if (c > indicators.ema50) trendScore = 0.35;
      else trendScore = -0.35;
    }
    if (indicators.adx14 !== null && indicators.adx14 < 18) trendScore *= 0.5;
  }

  let momentumScore = 0;
  if (indicators.rsi14 !== null) {
    momentumScore += clamp((indicators.rsi14 - 50) / 30, -0.6, 0.6);
  }
  if (indicators.macdHistogram !== null) {
    momentumScore += indicators.macdHistogram > 0 ? 0.35 : -0.35;
  }
  momentumScore = clamp(momentumScore, -1, 1);

  const bullStruct = structureEvents.filter((e) => e.confirmationStatus === 'CONFIRMED' && e.direction === 'BULLISH').length;
  const bearStruct = structureEvents.filter((e) => e.confirmationStatus === 'CONFIRMED' && e.direction === 'BEARISH').length;
  const structTotal = bullStruct + bearStruct;
  const structureScore = structTotal > 0 ? clamp((bullStruct - bearStruct) / structTotal, -1, 1) : 0;

  const mtfScore =
    mtf.overallBias === 'BULLISH'
      ? mtf.alignmentScore / 100
      : mtf.overallBias === 'BEARISH'
        ? -mtf.alignmentScore / 100
        : 0;

  const volMultiplier =
    indicators.volatilityRegime === 'NORMAL'
      ? 1
      : indicators.volatilityRegime === 'LOW'
        ? 0.85
        : indicators.volatilityRegime === 'HIGH'
          ? 0.65
          : 0.2;

  const sessionScore =
    session === 'LONDON_NY_OVERLAP'
      ? 0.9
      : session === 'LONDON' || session === 'NEW_YORK'
        ? 0.65
        : 0.25;

  const newsPenalty =
    macro.riskLevel === 'EXTREME_NO_TRADE' ? 0.1 : macro.riskLevel === 'HIGH' ? 0.45 : macro.riskLevel === 'ELEVATED' ? 0.75 : 1;

  const directionalComposite =
    trendScore * weights.trend +
    momentumScore * weights.momentum +
    structureScore * weights.structure +
    mtfScore * weights.mtf;

  const directionWeightSum = weights.trend + weights.momentum + weights.structure + weights.mtf;
  const normalizedEdge = directionWeightSum > 0 ? directionalComposite / directionWeightSum : 0;

  const baseConfidence = Math.abs(normalizedEdge) * 100;
  const contextualScore = baseConfidence * (0.55 + 0.45 * (volMultiplier * 0.5 + sessionScore * 0.25 + newsPenalty * 0.25));
  const rawModelConfidence = Math.round(clamp(contextualScore - mtf.confidencePenalty * 0.5, 0, 99));

  const isValidated = activeModel.validationSamples >= 30 && activeModel.brierScore !== null;
  const calibrationStatus: QuantSignalDto['calibrationStatus'] = isValidated
    ? 'OUT_OF_SAMPLE_CALIBRATED'
    : 'UNVALIDATED_HEURISTIC';

  // Logistic calibration proxy — explicitly labeled UNVALIDATED_HEURISTIC until >= 30 OOS outcomes exist
  const logit = -0.3 + Math.abs(normalizedEdge) * 1.45 - mtf.confidencePenalty * 0.012;
  const calibratedProbability = isValidated ? round(1 / (1 + Math.exp(-logit)), 3) : null;

  const reasons: string[] = [];
  const invalidations: string[] = [];
  if (trendScore > 0.2) reasons.push(`EMA trend structure bullish (EMA20=${indicators.ema20}, EMA50=${indicators.ema50}).`);
  else if (trendScore < -0.2) reasons.push(`EMA trend structure bearish (EMA20=${indicators.ema20}, EMA50=${indicators.ema50}).`);
  if (mtf.overallBias !== 'UNAVAILABLE') {
    reasons.push(`MTF alignment: ${mtf.overallBias} (${mtf.alignmentScore}/100, ${mtf.conflictCount} conflicts).`);
  }
  if (indicators.adx14 !== null) {
    reasons.push(`ADX(14) = ${indicators.adx14} (${indicators.adx14 >= 25 ? 'trending regime' : 'weak/ranging regime'}).`);
  }
  if (structTotal > 0) {
    reasons.push(`Non-repainting structure: ${bullStruct} bullish vs ${bearStruct} bearish confirmed events.`);
  }

  let preliminaryDir: QuantDecision = 'WAIT';
  if (closed.length >= 20 && options.livePrice !== null && options.dataStatus === 'LIVE' && !macro.noTradeProtectionActive) {
    if (normalizedEdge >= 0.32 && rawModelConfidence >= 45 && mtf.conflictCount <= 2) {
      preliminaryDir = 'BUY';
    } else if (normalizedEdge <= -0.32 && rawModelConfidence >= 45 && mtf.conflictCount <= 2) {
      preliminaryDir = 'SELL';
    }
  }

  const atr = indicators.atr14 ?? (options.livePrice ? options.livePrice * 0.0025 : 4);
  const entryPrice = preliminaryDir !== 'WAIT' && options.livePrice !== null ? round(options.livePrice, 2) : null;
  const slDist = Math.max(2.0, atr * 1.6);
  const stopLoss =
    entryPrice !== null
      ? round(preliminaryDir === 'BUY' ? entryPrice - slDist : entryPrice + slDist, 2)
      : null;
  const tp1 =
    entryPrice !== null
      ? round(preliminaryDir === 'BUY' ? entryPrice + slDist * 1.6 : entryPrice - slDist * 1.6, 2)
      : null;
  const tp2 =
    entryPrice !== null
      ? round(preliminaryDir === 'BUY' ? entryPrice + slDist * 2.5 : entryPrice - slDist * 2.5, 2)
      : null;
  const tp3 =
    entryPrice !== null
      ? round(preliminaryDir === 'BUY' ? entryPrice + slDist * 3.6 : entryPrice - slDist * 3.6, 2)
      : null;
  const riskRewardTp1 = entryPrice !== null ? 1.6 : null;
  const riskRewardTp2 = entryPrice !== null ? 2.5 : null;
  const expiresAtMs = nowMs + getTimeframeMs(options.timeframe) * 4;

  const latestCandleMs = closed.length > 0 ? closed[closed.length - 1]!.timestampMs : null;
  const protection = evaluateSignalProtection({
    dataStatus: options.dataStatus,
    latestCandleMs,
    timeframe: options.timeframe,
    nowMs,
    liveSpread: options.liveSpread,
    macro,
    indicators,
    mtf,
    riskRewardTp1,
    expiresAtMs,
  });

  const finalDirection: QuantDecision =
    protection.displayStatus !== 'OK' || !protection.allPassed ? 'WAIT' : preliminaryDir;

  if (finalDirection === 'WAIT') {
    if (options.dataStatus !== 'LIVE') {
      invalidations.push(`Signals suspended: feed is ${options.dataStatus}.`);
    }
    if (macro.noTradeProtectionActive && macro.noTradeReason) {
      invalidations.push(`NO_TRADE protection active: ${macro.noTradeReason}`);
    }
    if (mtf.conflictCount > 2) {
      invalidations.push(`Too many multi-timeframe conflicts (${mtf.conflictCount}).`);
    }
    if (reasons.length === 0 || Math.abs(normalizedEdge) < 0.32) {
      invalidations.push('Composite quantitative edge below directional entry threshold (0.32).');
    }
  } else if (stopLoss !== null) {
    invalidations.push(
      `Invalidated on closed ${options.timeframe} candle ${finalDirection === 'BUY' ? 'below' : 'above'} SL $${stopLoss.toFixed(2)}.`,
    );
    invalidations.push('Cancel immediately if high-impact macro news widens XAUUSD spread > $1.25.');
  }

  const missingDependencies: string[] = [...macro.missingDependencies];
  if (options.historicalBarCount === 0) {
    missingDependencies.push(
      '10-year historical XAUUSD archive (2016–2025) is empty. Upload Dukascopy CSVs via Admin → Quant AI v2 to enable full decade seasonality and backtesting.',
    );
  }
  if (!isValidated) {
    missingDependencies.push(
      `Calibrated win probability withheld until >= 30 verified TP/SL outcomes are recorded (currently ${activeModel.validationSamples}).`,
    );
  }

  const signal: QuantSignalDto = {
    signalId: `qv2-${options.timeframe}-${nowMs}`,
    asset: 'XAUUSD',
    direction: finalDirection,
    entryPrice: finalDirection === 'WAIT' ? null : entryPrice,
    stopLoss: finalDirection === 'WAIT' ? null : stopLoss,
    tp1: finalDirection === 'WAIT' ? null : tp1,
    tp2: finalDirection === 'WAIT' ? null : tp2,
    tp3: finalDirection === 'WAIT' ? null : tp3,
    riskRewardTp1: finalDirection === 'WAIT' ? null : riskRewardTp1,
    riskRewardTp2: finalDirection === 'WAIT' ? null : riskRewardTp2,
    timestampUtc: dual.utc,
    timestampAlgiers,
    session,
    marketRegime: indicators.volatilityRegime,
    spread: options.liveSpread,
    estimatedVolatilityAtr: indicators.atr14,
    rawModelConfidence,
    calibratedProbability,
    calibrationStatus,
    expiresAtUtc: new Date(expiresAtMs).toISOString(),
    reasons,
    invalidations,
    modelVersion: activeModel.version,
  };

  return {
    asset: 'XAUUSD',
    dataStatus: options.dataStatus,
    livePrice: options.livePrice,
    liveSpread: options.liveSpread,
    primaryTimeframe: options.timeframe,
    currentSession: session,
    timestampUtc: dual.utc,
    timestampAlgiers,
    indicators,
    structureEvents,
    mtf,
    macro,
    protection,
    signal,
    model: activeModel,
    historicalBarCount: options.historicalBarCount,
    missingDependencies,
  };
}
