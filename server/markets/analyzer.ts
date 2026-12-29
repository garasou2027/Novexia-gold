import type { OhlcCandle } from '../../src/xauusd/types.ts';
import type {
  MarketAnalysisResultDto,
  MarketCandleDto,
  MarketCategory,
  MarketIndicatorSummaryDto,
  MarketInstrumentDto,
  MarketStance,
  MarketTimeframe,
  MarketVolatilityLevel,
  MarketZoneDto,
} from '../../src/markets/types.ts';
import {
  classifyFiveLevelTrend,
  type MarketTrendLevel,
} from '../../src/markets/signalConsistency.ts';
import {
  computeAtrSeries,
  computeBollingerBands,
  computeEmaSeries,
  computeMacd,
  computeRsiSeries,
  computeSmaSeries,
  computeStochastic,
} from '../analysis/indicators.ts';

const EDUCATIONAL_DISCLAIMER =
  'Analyse purement informative et pédagogique basée sur les données de marché disponibles. Aucune garantie de performance ni conseil financier.';

const MAX_STALE_SEC_BY_TF: Record<MarketTimeframe, number> = {
  M1: 10 * 60,
  M5: 25 * 60,
  M15: 60 * 60,
  H1: 3 * 60 * 60,
  H4: 12 * 60 * 60,
  D1: 6 * 24 * 60 * 60, // accounts for FX/Metals weekend closures
};

const DELAYED_SEC_BY_TF: Record<MarketTimeframe, number> = {
  M1: 3 * 60,
  M5: 10 * 60,
  M15: 25 * 60,
  H1: 75 * 60,
  H4: 5 * 60 * 60,
  D1: 36 * 60 * 60,
};

function roundTo(val: number | null | undefined, decimals: number): number | null {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  const f = 10 ** Math.max(0, Math.min(8, decimals));
  return Math.round(val * f) / f;
}

function emptyIndicators(): MarketIndicatorSummaryDto {
  return {
    ema20: null,
    ema50: null,
    ema200: null,
    sma20: null,
    sma50: null,
    rsi14: null,
    macdLine: null,
    macdSignal: null,
    macdHistogram: null,
    stochK: null,
    stochD: null,
    bollingerUpper: null,
    bollingerMiddle: null,
    bollingerLower: null,
    atr14: null,
    atrPercent: null,
  };
}

export function sanitizeCandles(raw: MarketCandleDto[]): MarketCandleDto[] {
  const valid = raw.filter((c) => {
    if (!Number.isFinite(c.timeSec) || c.timeSec <= 0) return false;
    if (
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      return false;
    }
    if (c.open <= 0 || c.high <= 0 || c.low <= 0 || c.close <= 0) return false;
    if (c.high < Math.max(c.open, c.close, c.low)) return false;
    if (c.low > Math.min(c.open, c.close, c.high)) return false;
    return true;
  });

  // Deduplicate by timestamp and sort ascending
  const byTime = new Map<number, MarketCandleDto>();
  for (const c of valid) {
    byTime.set(Math.floor(c.timeSec), {
      ...c,
      timeSec: Math.floor(c.timeSec),
      volume: Number.isFinite(c.volume) && c.volume >= 0 ? c.volume : 0,
    });
  }
  return Array.from(byTime.values()).sort((a, b) => a.timeSec - b.timeSec);
}

function toOhlcCandles(candles: MarketCandleDto[]): OhlcCandle[] {
  return candles.map((c) => ({
    timestampMs: c.timeSec * 1000,
    timestampUtc: c.timeUtc,
    timestampAlgiers: c.timeUtc,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    closed: true,
  }));
}

function detectZones(
  candles: MarketCandleDto[],
  currentPrice: number,
  decimals: number,
): MarketZoneDto[] {
  if (candles.length < 12) return [];
  const window = candles.slice(-100);
  const swingHighs: number[] = [];
  const swingLows: number[] = [];

  for (let i = 2; i < window.length - 2; i++) {
    const cur = window[i];
    if (
      cur.high >= window[i - 1].high &&
      cur.high >= window[i - 2].high &&
      cur.high >= window[i + 1].high &&
      cur.high >= window[i + 2].high
    ) {
      swingHighs.push(cur.high);
    }
    if (
      cur.low <= window[i - 1].low &&
      cur.low <= window[i - 2].low &&
      cur.low <= window[i + 1].low &&
      cur.low <= window[i + 2].low
    ) {
      swingLows.push(cur.low);
    }
  }

  const tol = currentPrice * 0.004;
  const clusterLevels = (levels: number[], kind: 'SUPPORT' | 'RESISTANCE'): MarketZoneDto[] => {
    const sorted = [...levels].sort((a, b) => a - b);
    const groups: number[][] = [];
    for (const lvl of sorted) {
      const lastGroup = groups[groups.length - 1];
      if (!lastGroup) {
        groups.push([lvl]);
        continue;
      }
      const avg = lastGroup.reduce((s, v) => s + v, 0) / lastGroup.length;
      if (Math.abs(lvl - avg) <= Math.max(tol, avg * 0.0015)) {
        lastGroup.push(lvl);
      } else {
        groups.push([lvl]);
      }
    }
    return groups.map((g) => {
      const lo = Math.min(...g);
      const hi = Math.max(...g);
      const mid = (lo + hi) / 2;
      const strength: MarketZoneDto['strength'] =
        g.length >= 3 ? 'STRONG' : g.length === 2 ? 'MODERATE' : 'LOW';
      return {
        kind,
        priceLow: roundTo(lo, decimals) ?? lo,
        priceHigh: roundTo(hi, decimals) ?? hi,
        midpoint: roundTo(mid, decimals) ?? mid,
        touches: g.length,
        strength,
      };
    });
  };

  const supports = clusterLevels(
    swingLows.filter((v) => v <= currentPrice * 1.002),
    'SUPPORT',
  )
    .sort((a, b) => b.midpoint - a.midpoint)
    .slice(0, 2);

  const resistances = clusterLevels(
    swingHighs.filter((v) => v >= currentPrice * 0.998),
    'RESISTANCE',
  )
    .sort((a, b) => a.midpoint - b.midpoint)
    .slice(0, 2);

  return [...resistances, ...supports];
}

function classifyVolatility(atrPct: number | null, category: MarketCategory): {
  level: MarketVolatilityLevel;
  label: string;
} {
  if (atrPct === null || !Number.isFinite(atrPct)) {
    return { level: 'UNKNOWN', label: 'Indéterminée' };
  }
  const lowThresh = category === 'CRYPTO' ? 0.6 : category === 'FOREX' ? 0.12 : 0.25;
  const modThresh = category === 'CRYPTO' ? 1.8 : category === 'FOREX' ? 0.35 : 0.7;
  const highThresh = category === 'CRYPTO' ? 3.5 : category === 'FOREX' ? 0.7 : 1.4;

  if (atrPct < lowThresh) return { level: 'LOW', label: 'Faible' };
  if (atrPct < modThresh) return { level: 'MODERATE', label: 'Modérée' };
  if (atrPct < highThresh) return { level: 'HIGH', label: 'Élevée' };
  return { level: 'EXTREME', label: 'Très élevée' };
}

export function evaluateFreshnessForTimeframe(
  lastCandleSec: number | null,
  timeframe: MarketTimeframe,
  nowMs = Date.now(),
): { stale: boolean; delayed: boolean; ageSec: number | null } {
  if (lastCandleSec === null || !Number.isFinite(lastCandleSec)) {
    return { stale: true, delayed: true, ageSec: null };
  }
  const ageSec = Math.max(0, Math.floor(nowMs / 1000) - Math.floor(lastCandleSec));
  return {
    stale: ageSec > MAX_STALE_SEC_BY_TF[timeframe],
    delayed: ageSec > DELAYED_SEC_BY_TF[timeframe],
    ageSec,
  };
}

export function analyzeMarketCandles(input: {
  instrument: Pick<MarketInstrumentDto, 'symbol' | 'displayName' | 'category' | 'provider' | 'decimals'>;
  timeframe: MarketTimeframe;
  candles: MarketCandleDto[];
  changePercent24h?: number | null;
  nowMs?: number;
}): MarketAnalysisResultDto {
  const nowMs = input.nowMs ?? Date.now();
  const analyzedAtUtc = new Date(nowMs).toISOString();
  const cleanRaw = sanitizeCandles(input.candles);
  const tfDurationSec: Record<MarketTimeframe, number> = {
    M1: 60,
    M5: 300,
    M15: 900,
    H1: 3600,
    H4: 14400,
    D1: 86400,
  };
  const nowSec = Math.floor(nowMs / 1000);
  const lastRaw = cleanRaw.at(-1);
  // Exclude still-forming trailing candle so trend matches closed-candle signal engines
  const clean =
    lastRaw && cleanRaw.length > 20 && nowSec - lastRaw.timeSec < tfDurationSec[input.timeframe]
      ? cleanRaw.slice(0, -1)
      : cleanRaw;
  const { symbol, displayName, category, provider, decimals } = input.instrument;

  if (clean.length < 20) {
    const last = clean.at(-1) ?? null;
    return {
      ok: false,
      status: 'INSUFFICIENT_DATA',
      symbol,
      displayName,
      category,
      provider,
      timeframe: input.timeframe,
      decimals,
      currentPrice: last ? roundTo(last.close, decimals) : null,
      changePercent: input.changePercent24h ?? null,
      stance: 'NEUTRAL',
      trendLabel: 'NEUTRE (Données insuffisantes)',
      volatilityLevel: 'UNKNOWN',
      volatilityLabel: 'Indéterminée',
      confidenceScore: clean.length > 0 ? Math.min(25, clean.length) : 0,
      confidenceReason: `Seulement ${clean.length} bougie(s) valide(s) disponible(s) — minimum 20 requis pour des indicateurs fiables.`,
      candleCount: clean.length,
      lastCandleUtc: last?.timeUtc ?? null,
      analyzedAtUtc,
      stale: true,
      delayed: true,
      bullishFactors: 0,
      bearishFactors: 0,
      indicators: emptyIndicators(),
      zones: [],
      observations: [
        'Données historiques insuffisantes pour formuler une lecture technique fiable.',
        'L’état NEUTRE est affiché par mesure de prudence.',
      ],
      recentCandles: clean.slice(-15),
      disclaimer: EDUCATIONAL_DISCLAIMER,
      error: null,
    };
  }

  const last = clean[clean.length - 1];
  const prev = clean[clean.length - 2];
  const freshness = evaluateFreshnessForTimeframe(last.timeSec, input.timeframe, nowMs);

  const closes = clean.map((c) => c.close);
  const ohlc = toOhlcCandles(clean);

  const ema20S = computeEmaSeries(closes, 20);
  const ema50S = computeEmaSeries(closes, 50);
  const ema200S = computeEmaSeries(closes, 200);
  const sma20S = computeSmaSeries(closes, 20);
  const sma50S = computeSmaSeries(closes, 50);
  const rsi14S = computeRsiSeries(closes, 14);
  const macd = computeMacd(closes, 12, 26, 9);
  const stoch = computeStochastic(ohlc, 14, 3);
  const bb = computeBollingerBands(closes, 20, 2);
  const atrS = computeAtrSeries(ohlc, 14);

  const ema20 = ema20S.at(-1) ?? null;
  const ema50 = ema50S.at(-1) ?? null;
  const ema200 = ema200S.at(-1) ?? null;
  const sma20 = sma20S.at(-1) ?? null;
  const sma50 = sma50S.at(-1) ?? null;
  const rsi14 = rsi14S.at(-1) ?? null;
  const atr14 = atrS.at(-1) ?? null;
  const atrPercent = atr14 !== null && last.close > 0 ? (atr14 / last.close) * 100 : null;

  const indicators: MarketIndicatorSummaryDto = {
    ema20: roundTo(ema20, decimals),
    ema50: roundTo(ema50, decimals),
    ema200: roundTo(ema200, decimals),
    sma20: roundTo(sma20, decimals),
    sma50: roundTo(sma50, decimals),
    rsi14: roundTo(rsi14, 2),
    macdLine: roundTo(macd.line, Math.max(4, decimals)),
    macdSignal: roundTo(macd.signal, Math.max(4, decimals)),
    macdHistogram: roundTo(macd.histogram, Math.max(4, decimals)),
    stochK: roundTo(stoch.k, 2),
    stochD: roundTo(stoch.d, 2),
    bollingerUpper: roundTo(bb.upper, decimals),
    bollingerMiddle: roundTo(bb.middle, decimals),
    bollingerLower: roundTo(bb.lower, decimals),
    atr14: roundTo(atr14, decimals),
    atrPercent: roundTo(atrPercent, 3),
  };

  let bullishFactors = 0;
  let bearishFactors = 0;
  const observations: string[] = [];

  if (ema20 !== null && ema50 !== null) {
    if (ema20 > ema50) {
      bullishFactors += 2;
      observations.push(`EMA 20 au-dessus de l’EMA 50 : structure de tendance orientée à la hausse.`);
    } else if (ema20 < ema50) {
      bearishFactors += 2;
      observations.push(`EMA 20 sous l’EMA 50 : structure de tendance orientée à la baisse.`);
    }
  }

  if (ema20 !== null) {
    if (last.close > ema20) {
      bullishFactors += 1;
      observations.push(`Prix actuel au-dessus de la moyenne mobile EMA 20.`);
    } else if (last.close < ema20) {
      bearishFactors += 1;
      observations.push(`Prix actuel sous la moyenne mobile EMA 20.`);
    }
  }

  if (ema200 !== null) {
    if (last.close > ema200) {
      bullishFactors += 1;
      observations.push(`Biais de fond haussier : prix situé au-dessus de l’EMA 200.`);
    } else if (last.close < ema200) {
      bearishFactors += 1;
      observations.push(`Biais de fond baissier : prix situé sous l’EMA 200.`);
    }
  }

  if (rsi14 !== null) {
    if (rsi14 >= 55 && rsi14 <= 72) {
      bullishFactors += 1;
      observations.push(`RSI (14) à ${rsi14.toFixed(1)} : momentum acheteur modéré.`);
    } else if (rsi14 <= 45 && rsi14 >= 28) {
      bearishFactors += 1;
      observations.push(`RSI (14) à ${rsi14.toFixed(1)} : momentum vendeur modéré.`);
    } else if (rsi14 > 72) {
      observations.push(`RSI (14) en zone élevée (${rsi14.toFixed(1)}) : risque de consolidation.`);
    } else if (rsi14 < 28) {
      observations.push(`RSI (14) en zone basse (${rsi14.toFixed(1)}) : risque de rebond technique.`);
    } else {
      observations.push(`RSI (14) équilibré (${rsi14.toFixed(1)}) : absence de dominance marquée.`);
    }
  }

  if (macd.histogram !== null) {
    if (macd.histogram > 0) {
      bullishFactors += 1;
      observations.push(`Histogramme MACD positif : pression acheteuse active.`);
    } else if (macd.histogram < 0) {
      bearishFactors += 1;
      observations.push(`Histogramme MACD négatif : pression vendeuse active.`);
    }
  }

  if (stoch.k !== null && stoch.d !== null) {
    if (stoch.k > stoch.d && stoch.k < 80) {
      bullishFactors += 1;
    } else if (stoch.k < stoch.d && stoch.k > 20) {
      bearishFactors += 1;
    }
  }

  const net = bullishFactors - bearishFactors;
  let stance: MarketStance = 'NEUTRAL';
  let marketTrend: MarketTrendLevel = 'NEUTRAL';
  let trendLabel = 'NEUTRE';

  if (freshness.stale) {
    stance = 'NEUTRAL';
    marketTrend = 'NEUTRAL';
    trendLabel = 'NEUTRE (Données périmées)';
    observations.unshift('Attention : la dernière bougie reçue est trop ancienne pour confirmer la direction en temps réel.');
  } else {
    marketTrend = classifyFiveLevelTrend(net, 4, 2);
    if (marketTrend === 'STRONG_BULLISH') {
      stance = 'BULLISH';
      trendLabel = 'HAUSSIER FORT';
    } else if (marketTrend === 'BULLISH') {
      stance = 'BULLISH';
      trendLabel = 'HAUSSIER';
    } else if (marketTrend === 'STRONG_BEARISH') {
      stance = 'BEARISH';
      trendLabel = 'BAISSIER FORT';
    } else if (marketTrend === 'BEARISH') {
      stance = 'BEARISH';
      trendLabel = 'BAISSIER';
    } else {
      stance = 'NEUTRAL';
      trendLabel = 'NEUTRE / CONSOLIDATION';
      observations.push('Signaux techniques partagés : aucune dominance claire entre acheteurs et vendeurs.');
    }
  }

  const vol = classifyVolatility(atrPercent, category);
  const zones = detectZones(clean, last.close, decimals);

  // Data confidence score (0-100) reflecting ONLY data quality, freshness & sample depth — NEVER win probability
  let confidenceScore = 0;
  if (clean.length >= 200) confidenceScore += 40;
  else if (clean.length >= 100) confidenceScore += 32;
  else if (clean.length >= 50) confidenceScore += 24;
  else confidenceScore += 14;

  if (!freshness.stale && !freshness.delayed) confidenceScore += 40;
  else if (!freshness.stale && freshness.delayed) confidenceScore += 24;
  else confidenceScore += 5;

  if (ema200 !== null) confidenceScore += 10;
  if (zones.length > 0) confidenceScore += 10;
  confidenceScore = Math.max(0, Math.min(100, confidenceScore));

  const confidenceReason = freshness.stale
    ? 'Données périmées : actualisez ou vérifiez la disponibilité du fournisseur.'
    : freshness.delayed
      ? `${clean.length} bougies analysées (flux légèrement différé).`
      : `${clean.length} bougies récentes validées (qualité de flux optimale).`;

  const computedChange =
    input.changePercent24h !== undefined && input.changePercent24h !== null
      ? input.changePercent24h
      : prev.close > 0
        ? ((last.close - prev.close) / prev.close) * 100
        : null;

  return {
    ok: !freshness.stale,
    status: freshness.stale ? 'STALE_DATA' : 'OK',
    symbol,
    displayName,
    category,
    provider,
    timeframe: input.timeframe,
    decimals,
    currentPrice: roundTo(last.close, decimals),
    changePercent: computedChange !== null ? Math.round(computedChange * 100) / 100 : null,
    stance,
    marketTrend,
    trendLabel,
    volatilityLevel: vol.level,
    volatilityLabel: vol.label,
    confidenceScore,
    confidenceReason,
    candleCount: clean.length,
    lastCandleUtc: last.timeUtc,
    analyzedAtUtc,
    stale: freshness.stale,
    delayed: freshness.delayed,
    bullishFactors,
    bearishFactors,
    indicators,
    zones,
    observations: observations.slice(0, 6),
    recentCandles: clean.slice(-20),
    disclaimer: EDUCATIONAL_DISCLAIMER,
    error: null,
  };
}
