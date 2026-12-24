import type { OhlcCandle } from '../../src/xauusd/types.ts';
import {
  BINANCE_CONFIRMATION_TF,
  type BinanceCandleDto,
  type BinanceConnectionState,
  type BinanceSignalDirection,
  type BinanceSignalIndicatorsDto,
  type BinanceSignalResultDto,
  type BinanceSupportResistanceZone,
  type BinanceTimeframe,
} from '../../src/binance/types.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';
import {
  computeAtrSeries,
  computeEmaSeries,
  computeMacd,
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

function classifyTrendSimple(candles: BinanceCandleDto[]): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
  if (candles.length < 50) return 'NEUTRAL';
  const closes = candles.map((c) => c.close);
  const ema20 = computeEmaSeries(closes, 20).at(-1);
  const ema50 = computeEmaSeries(closes, 50).at(-1);
  const last = closes.at(-1);
  if (ema20 === null || ema20 === undefined || ema50 === null || ema50 === undefined || last === undefined) {
    return 'NEUTRAL';
  }
  if (last > ema20 && ema20 > ema50) return 'BULLISH';
  if (last < ema20 && ema20 < ema50) return 'BEARISH';
  return 'NEUTRAL';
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
  const price =
    input.marketPriceOverride && Number.isFinite(input.marketPriceOverride) && input.marketPriceOverride > 0
      ? input.marketPriceOverride
      : candles.at(-1)?.close ?? null;
  const decimals = price ? inferCryptoDecimals(price) : 2;

  if (candles.length < 60 || price === null) {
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
      confirmationTrend: 'NEUTRAL',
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
      explanation: `Only ${candles.length} valid Binance candles available — minimum 60 required to evaluate a signal safely.`,
      evidence: [],
      warnings: ['Signal withheld because historical candle depth is insufficient.'],
      generatedAtUtc: dual.utc,
      generatedAtAlgiers: dual.algiers,
      candleCount: candles.length,
      disclaimer: EDUCATIONAL_DISCLAIMER,
      error: `Insufficient candles (${candles.length}/60).`,
    };
  }

  // Use confirmed closed candles for indicators, plus live price for entry evaluation
  const closedCandles = candles.filter((c) => c.closed);
  const analysisSet = closedCandles.length >= 50 ? closedCandles : candles;
  const closes = analysisSet.map((c) => c.close);
  const ohlc = toOhlc(analysisSet);

  const ema20 = computeEmaSeries(closes, 20).at(-1) ?? null;
  const ema50 = computeEmaSeries(closes, 50).at(-1) ?? null;
  const ema200 = computeEmaSeries(closes, 200).at(-1) ?? null;
  const rsi14 = computeRsiSeries(closes, 14).at(-1) ?? null;
  const macd = computeMacd(closes, 12, 26, 9);
  const atr14 = computeAtrSeries(ohlc, 14).at(-1) ?? null;
  const atrPercent = atr14 !== null && price > 0 ? (atr14 / price) * 100 : null;
  const roc12 = computeRoc(closes, 12);
  const volInfo = computeVwapAndVolume(ohlc.slice(-100), 20);
  const vwap = volInfo.vwap;
  const latestVol = volInfo.volume.latestVolume;
  const avgVol20 = volInfo.volume.averageVolume;
  const volumeRatio = latestVol !== null && avgVol20 !== null && avgVol20 > 0 ? latestVol / avgVol20 : null;

  const structure = analyzeMarketStructure(ohlc.slice(-120), input.timeframe, 2);
  const zones = detectSupportResistance(analysisSet, price, decimals);
  const confirmationTrend =
    input.timeframe === confirmationTf
      ? classifyTrendSimple(analysisSet)
      : classifyTrendSimple(input.confirmationCandles ?? []);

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

  // 1. EMA Trend Alignment (max 3)
  if (ema20 !== null && ema50 !== null) {
    if (ema20 > ema50 && price > ema20) {
      bullishScore += 2;
      evidence.push(`Bullish EMA alignment: price (${roundTo(price, decimals)}) > EMA20 (${roundTo(ema20, decimals)}) > EMA50 (${roundTo(ema50, decimals)}).`);
    } else if (ema20 < ema50 && price < ema20) {
      bearishScore += 2;
      evidence.push(`Bearish EMA alignment: price (${roundTo(price, decimals)}) < EMA20 (${roundTo(ema20, decimals)}) < EMA50 (${roundTo(ema50, decimals)}).`);
    } else if (ema20 > ema50) {
      bullishScore += 1;
    } else if (ema20 < ema50) {
      bearishScore += 1;
    }
  }
  if (ema200 !== null) {
    if (price > ema200) {
      bullishScore += 1;
      evidence.push(`Macro trend supportive: price trading above EMA200 (${roundTo(ema200, decimals)}).`);
    } else if (price < ema200) {
      bearishScore += 1;
      evidence.push(`Macro trend heavy: price trading below EMA200 (${roundTo(ema200, decimals)}).`);
    }
  } else {
    warnings.push(`EMA200 unavailable (${analysisSet.length} closed candles loaded).`);
  }

  // 2. VWAP Positioning (max 1)
  if (vwap !== null) {
    if (price > vwap) {
      bullishScore += 1;
      evidence.push(`Price above rolling VWAP (${roundTo(vwap, decimals)}): buyer control.`);
    } else if (price < vwap) {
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

  // 5. Market Structure (max 2)
  const lastBreakEvent = structure.events
    .filter((ev) => ev.type.startsWith('BOS') || ev.type.startsWith('CHOCH'))
    .at(-1);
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

  // 6. Multi-Timeframe Confirmation (max 2)
  if (confirmationTrend === 'BULLISH') {
    bullishScore += 2;
    evidence.push(`Higher timeframe (${confirmationTf}) trend confirms BULLISH bias.`);
  } else if (confirmationTrend === 'BEARISH') {
    bearishScore += 2;
    evidence.push(`Higher timeframe (${confirmationTf}) trend confirms BEARISH bias.`);
  } else {
    warnings.push(`Higher timeframe (${confirmationTf}) trend is neutral/consolidating.`);
  }

  // 7. Volume Confirmation (max 1 bonus when aligned)
  if (volumeRatio !== null && volumeRatio >= 1.15) {
    evidence.push(`Volume expansion detected (${volumeRatio.toFixed(2)}× 20-bar average).`);
    if (bullishScore > bearishScore) bullishScore += 1;
    else if (bearishScore > bullishScore) bearishScore += 1;
  } else if (volumeRatio !== null && volumeRatio < 0.7) {
    warnings.push(`Volume is subdued (${volumeRatio.toFixed(2)}× 20-bar average).`);
  }

  const net = bullishScore - bearishScore;
  const trendDirection: BinanceSignalResultDto['trendDirection'] =
    net >= 2 ? 'BULLISH' : net <= -2 ? 'BEARISH' : 'NEUTRAL';
  const trendLabel =
    net >= 5
      ? 'STRONG BULLISH'
      : net >= 2
        ? 'BULLISH'
        : net <= -5
          ? 'STRONG BEARISH'
          : net <= -2
            ? 'BEARISH'
            : 'NEUTRAL / CONSOLIDATION';

  const vol = classifyVolatility(atrPercent);
  const dataQuality: BinanceSignalResultDto['dataQuality'] = input.stale
    ? 'STALE'
    : input.delayed
      ? 'DATA DELAYED'
      : 'LIVE';

  if (input.stale) {
    warnings.unshift('Market data is stale — signal withheld as WAIT for safety.');
  } else if (input.delayed) {
    warnings.push('Market data is slightly delayed (REST snapshot / reconnect active).');
  }

  // Compute strict BUY / SELL / WAIT decision — never invent entries, SL or TP!
  const rsiOkForBuy = rsi14 === null || rsi14 <= 72;
  const rsiOkForSell = rsi14 === null || rsi14 >= 28;
  const mtfOkForBuy = confirmationTrend !== 'BEARISH';
  const mtfOkForSell = confirmationTrend !== 'BULLISH';

  let signal: BinanceSignalDirection = 'WAIT';
  let entryPrice: number | null = null;
  let stopLoss: number | null = null;
  let takeProfit1: number | null = null;
  let takeProfit2: number | null = null;
  let riskRewardRatio: number | null = null;
  let riskRewardTp1: number | null = null;

  if (!input.stale && atr14 !== null && atr14 > 0) {
    if (net >= 4 && bullishScore >= 6 && rsiOkForBuy && mtfOkForBuy) {
      const candidateEntry = price;
      const nearestSupport = zones
        .filter((z) => z.kind === 'SUPPORT' && z.low < candidateEntry)
        .sort((a, b) => b.high - a.high)[0];
      const slFromAtr = candidateEntry - atr14 * 1.5;
      const slFromStruct = nearestSupport ? nearestSupport.low - atr14 * 0.35 : slFromAtr;
      const candidateSl = Math.min(slFromAtr, Math.max(candidateEntry - atr14 * 2.8, slFromStruct));
      const risk = candidateEntry - candidateSl;
      if (risk > 0) {
        signal = 'BUY';
        entryPrice = roundTo(candidateEntry, decimals);
        stopLoss = roundTo(candidateSl, decimals);
        takeProfit1 = roundTo(candidateEntry + risk * 1.5, decimals);
        takeProfit2 = roundTo(candidateEntry + risk * 2.5, decimals);
        riskRewardTp1 = 1.5;
        riskRewardRatio = 2.5;
      }
    } else if (net <= -4 && bearishScore >= 6 && rsiOkForSell && mtfOkForSell) {
      const candidateEntry = price;
      const nearestRes = zones
        .filter((z) => z.kind === 'RESISTANCE' && z.high > candidateEntry)
        .sort((a, b) => a.low - b.low)[0];
      const slFromAtr = candidateEntry + atr14 * 1.5;
      const slFromStruct = nearestRes ? nearestRes.high + atr14 * 0.35 : slFromAtr;
      const candidateSl = Math.max(slFromAtr, Math.min(candidateEntry + atr14 * 2.8, slFromStruct));
      const risk = candidateSl - candidateEntry;
      if (risk > 0) {
        signal = 'SELL';
        entryPrice = roundTo(candidateEntry, decimals);
        stopLoss = roundTo(candidateSl, decimals);
        takeProfit1 = roundTo(candidateEntry - risk * 1.5, decimals);
        takeProfit2 = roundTo(candidateEntry - risk * 2.5, decimals);
        riskRewardTp1 = 1.5;
        riskRewardRatio = 2.5;
      }
    }
  }

  // Honest confidence score (alignment + confirmation + data freshness)
  const totalFactors = Math.max(1, bullishScore + bearishScore);
  const alignmentRatio = Math.abs(bullishScore - bearishScore) / totalFactors;
  let confidenceScore = Math.round(alignmentRatio * 60);
  if (signal !== 'WAIT') confidenceScore += 18;
  if (!input.stale && !input.delayed) confidenceScore += 14;
  else if (!input.stale) confidenceScore += 6;
  if (analysisSet.length >= 200) confidenceScore += 8;
  confidenceScore = Math.max(0, Math.min(96, confidenceScore));

  const explanation =
    signal === 'BUY'
      ? `${input.symbol} shows strong bullish confluence (${bullishScore} vs ${bearishScore}) across EMA/VWAP, momentum, structure, and ${confirmationTf} bias. Entry ${entryPrice}, SL ${stopLoss}, TP1 ${takeProfit1}, TP2 ${takeProfit2} (R:R 1:2.5).`
      : signal === 'SELL'
        ? `${input.symbol} shows strong bearish confluence (${bearishScore} vs ${bullishScore}) across EMA/VWAP, momentum, structure, and ${confirmationTf} bias. Entry ${entryPrice}, SL ${stopLoss}, TP1 ${takeProfit1}, TP2 ${takeProfit2} (R:R 1:2.5).`
        : `Conditions on ${input.symbol} (${input.timeframe}) are mixed or awaiting clearer confirmation (bullish ${bullishScore} vs bearish ${bearishScore}, ${confirmationTf}: ${confirmationTrend}). Holding WAIT without fabricated entry/SL/TP levels.`;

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
    confirmationTrend,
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
    warnings: warnings.slice(0, 5),
    generatedAtUtc: dual.utc,
    generatedAtAlgiers: dual.algiers,
    candleCount: analysisSet.length,
    disclaimer: EDUCATIONAL_DISCLAIMER,
    error: null,
  };
}
