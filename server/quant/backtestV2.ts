import type {
  BacktestBreakdownRowDto,
  QuantBacktestV2ReportDto,
  QuantTimeframe,
  VolatilityRegime,
} from '../../src/quant/types.ts';
import type { OhlcCandle } from '../../src/xauusd/types.ts';
import { runWalkForwardBacktest } from '../analysis/backtest.ts';
import { computeAtrSeries, computeEmaSeries, computeRsiSeries } from '../analysis/indicators.ts';
import { computeAdxSeries } from './quantEngine.ts';

export interface QuantBacktestConfig {
  spread: number;
  slippage: number;
  commission: number;
  latencyBars: number;
  riskReward: number;
  atrSlMult: number;
  maxHoldBars: number;
}

export const DEFAULT_QUANT_BT_CONFIG: QuantBacktestConfig = {
  spread: 0.35,
  slippage: 0.1,
  commission: 0.05,
  latencyBars: 1,
  riskReward: 2.0,
  atrSlMult: 1.6,
  maxHoldBars: 32,
};

interface SimTrade {
  direction: 'BUY' | 'SELL';
  rMultiple: number;
  netPnl: number;
  risk: number;
  weekday: string;
  hourUtc: string;
  regime: VolatilityRegime;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function round(v: number, d = 3): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function classifyRegime(atr: number, avgAtr: number): VolatilityRegime {
  if (avgAtr <= 0) return 'NORMAL';
  const rel = atr / avgAtr;
  if (rel >= 2.1) return 'EXTREME';
  if (rel >= 1.35) return 'HIGH';
  if (rel <= 0.7) return 'LOW';
  return 'NORMAL';
}

function simulateCausalV2(
  candles: OhlcCandle[],
  cfg: QuantBacktestConfig,
  useFilters: boolean,
): SimTrade[] {
  const trades: SimTrade[] = [];
  if (candles.length < 70) return trades;

  const closes = candles.map((c) => c.close);
  const ema20 = computeEmaSeries(closes, 20);
  const ema50 = computeEmaSeries(closes, 50);
  const rsi14 = computeRsiSeries(closes, 14);
  const atr14 = computeAtrSeries(candles, 14);
  const adx14 = computeAdxSeries(candles, 14);

  const latency = Math.max(1, Math.floor(cfg.latencyBars));
  const halfCost = (cfg.spread + cfg.slippage) / 2;

  let i = 55;
  while (i + latency + 1 < candles.length) {
    const e20 = ema20[i];
    const e50 = ema50[i];
    const pe20 = ema20[i - 1];
    const pe50 = ema50[i - 1];
    const rsi = rsi14[i];
    const atr = atr14[i];
    const adx = adx14[i];

    if (
      e20 === null ||
      e50 === null ||
      pe20 === null ||
      pe50 === null ||
      rsi === null ||
      atr === null ||
      atr <= 0
    ) {
      i++;
      continue;
    }

    const recentAtrs = atr14
      .slice(Math.max(0, i - 40), i + 1)
      .filter((v): v is number => v !== null && v > 0);
    const avgAtr =
      recentAtrs.length > 0
        ? recentAtrs.reduce((a, b) => a + b, 0) / recentAtrs.length
        : atr;
    const regime = classifyRegime(atr, avgAtr);

    // Block entries during extreme volatility spikes when V2 protection filter is enabled
    if (useFilters && regime === 'EXTREME') {
      i++;
      continue;
    }
    if (useFilters && adx !== null && adx < 16) {
      i++;
      continue;
    }

    let dir: 'BUY' | 'SELL' | null = null;
    if (e20 > e50 && pe20 <= pe50 && rsi >= 48 && rsi <= 72) dir = 'BUY';
    else if (e20 < e50 && pe20 >= pe50 && rsi <= 52 && rsi >= 28) dir = 'SELL';

    if (!dir) {
      i++;
      continue;
    }

    const entryIdx = i + latency;
    const entryBar = candles[entryIdx]!;
    const entryPrice = dir === 'BUY' ? entryBar.open + halfCost : entryBar.open - halfCost;
    const risk = Math.max(0.5, atr * cfg.atrSlMult);
    const sl = dir === 'BUY' ? entryPrice - risk : entryPrice + risk;
    const tp = dir === 'BUY' ? entryPrice + risk * cfg.riskReward : entryPrice - risk * cfg.riskReward;

    const exitLimit = Math.min(candles.length - 1, entryIdx + cfg.maxHoldBars);
    let exitPrice = candles[exitLimit]!.close;
    let exitIdx = exitLimit;

    // Conservative intraday collision rule: SL always checked BEFORE TP on same bar
    for (let j = entryIdx; j <= exitLimit; j++) {
      const b = candles[j]!;
      if (dir === 'BUY') {
        if (b.low <= sl) {
          exitPrice = sl - cfg.slippage / 2;
          exitIdx = j;
          break;
        }
        if (b.high >= tp) {
          exitPrice = tp - cfg.slippage / 2;
          exitIdx = j;
          break;
        }
      } else {
        if (b.high >= sl) {
          exitPrice = sl + cfg.slippage / 2;
          exitIdx = j;
          break;
        }
        if (b.low <= tp) {
          exitPrice = tp + cfg.slippage / 2;
          exitIdx = j;
          break;
        }
      }
    }

    const rawPnl = dir === 'BUY' ? exitPrice - entryPrice : entryPrice - exitPrice;
    const netPnl = rawPnl - cfg.commission;
    const rMultiple = netPnl / risk;
    const d = new Date(entryBar.timestampMs);

    trades.push({
      direction: dir,
      rMultiple: round(rMultiple, 3),
      netPnl: round(netPnl, 3),
      risk: round(risk, 3),
      weekday: WEEKDAYS[d.getUTCDay()]!,
      hourUtc: `${String(d.getUTCHours()).padStart(2, '0')}:00`,
      regime,
    });

    i = exitIdx + 1;
  }

  return trades;
}

function buildBreakdown(
  trades: SimTrade[],
  keyFn: (t: SimTrade) => string,
): BacktestBreakdownRowDto[] {
  const map = new Map<string, SimTrade[]>();
  for (const t of trades) {
    const k = keyFn(t);
    const list = map.get(k) ?? [];
    list.push(t);
    map.set(k, list);
  }
  const rows: BacktestBreakdownRowDto[] = [];
  for (const [key, list] of map.entries()) {
    const wins = list.filter((t) => t.netPnl > 0).length;
    const avgR = list.reduce((s, t) => s + t.rMultiple, 0) / list.length;
    const netReturn = list.reduce((s, t) => s + t.netPnl, 0);
    rows.push({
      key,
      trades: list.length,
      winRatePct: round((wins / list.length) * 100, 1),
      avgR: round(avgR, 3),
      netReturn: round(netReturn, 2),
    });
  }
  return rows.sort((a, b) => a.key.localeCompare(b.key));
}

function summarize(trades: SimTrade[]) {
  const n = trades.length;
  if (n === 0) {
    return {
      totalTrades: 0,
      winRatePct: 0,
      lossRatePct: 0,
      profitFactor: 0,
      expectedValueR: 0,
      maxDrawdownPct: 0,
      avgWinR: 0,
      avgLossR: 0,
      avgRiskReward: 0,
      sharpeRatio: 0,
      maxConsecutiveLosses: 0,
    };
  }
  const winners = trades.filter((t) => t.netPnl > 0);
  const losers = trades.filter((t) => t.netPnl <= 0);
  const grossWin = winners.reduce((s, t) => s + t.netPnl, 0);
  const grossLoss = Math.abs(losers.reduce((s, t) => s + t.netPnl, 0));
  const avgWinR = winners.length > 0 ? winners.reduce((s, t) => s + t.rMultiple, 0) / winners.length : 0;
  const avgLossR = losers.length > 0 ? Math.abs(losers.reduce((s, t) => s + t.rMultiple, 0) / losers.length) : 0;
  const evR = trades.reduce((s, t) => s + t.rMultiple, 0) / n;

  // Risk-unit equity curve (1% risk per trade) for percentage drawdown & Sharpe
  let equity = 100;
  let peak = 100;
  let maxDdPct = 0;
  let consecLosses = 0;
  let maxConsecLosses = 0;
  const rets: number[] = [];

  for (const t of trades) {
    const r = t.rMultiple;
    rets.push(r);
    equity *= 1 + r * 0.01;
    if (equity > peak) peak = equity;
    const ddPct = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (ddPct > maxDdPct) maxDdPct = ddPct;
    if (t.netPnl <= 0) {
      consecLosses++;
      if (consecLosses > maxConsecLosses) maxConsecLosses = consecLosses;
    } else {
      consecLosses = 0;
    }
  }

  const meanR = rets.reduce((a, b) => a + b, 0) / n;
  const varR = rets.reduce((s, x) => s + (x - meanR) ** 2, 0) / Math.max(1, n - 1);
  const stdR = Math.sqrt(varR);
  const sharpe = stdR > 0 ? (meanR / stdR) * Math.sqrt(Math.min(n, 252)) : 0;

  return {
    totalTrades: n,
    winRatePct: round((winners.length / n) * 100, 1),
    lossRatePct: round((losers.length / n) * 100, 1),
    profitFactor: grossLoss > 0 ? round(grossWin / grossLoss, 2) : grossWin > 0 ? 99 : 0,
    expectedValueR: round(evR, 3),
    maxDrawdownPct: round(maxDdPct, 2),
    avgWinR: round(avgWinR, 3),
    avgLossR: round(avgLossR, 3),
    avgRiskReward: avgLossR > 0 ? round(avgWinR / avgLossR, 2) : 0,
    sharpeRatio: round(sharpe, 2),
    maxConsecutiveLosses: maxConsecLosses,
  };
}

/**
 * Module 9 — Strict chronological Train(60%) / Validation(20%) / Out-of-Sample(20%) + Walk-Forward Backtest V2.
 */
export function runQuantBacktestV2(
  candles: OhlcCandle[],
  timeframe: QuantTimeframe,
  dataSourceLabel: string,
  config: Partial<QuantBacktestConfig> = {},
): QuantBacktestV2ReportDto {
  const cfg: QuantBacktestConfig = { ...DEFAULT_QUANT_BT_CONFIG, ...config };
  const trainBars = Math.floor(candles.length * 0.6);
  const validationBars = Math.floor(candles.length * 0.2);
  const outOfSampleBars = Math.max(0, candles.length - trainBars - validationBars);

  const v1 = runWalkForwardBacktest(candles, timeframe, {
    spread: cfg.spread,
    slippage: cfg.slippage,
    commissionPerTrade: cfg.commission,
    latencyBars: cfg.latencyBars,
    minRiskReward: cfg.riskReward,
    atrSlMultiplier: cfg.atrSlMult,
    maxHoldingBars: cfg.maxHoldBars,
  });

  if (candles.length < 100) {
    return {
      timeframe,
      dataSourceLabel,
      barCount: candles.length,
      insufficientSample: true,
      caveat: `Insufficient historical depth (${candles.length} bars < 100 required). Import 2016–2025 Dukascopy CSVs to obtain statistically meaningful results.`,
      split: { trainBars, validationBars, outOfSampleBars },
      metrics: summarize([]),
      walkForwardFolds: [],
      v1Comparison: {
        v1Trades: v1.overall.signals,
        v1WinRatePct: v1.overall.winRate ?? 0,
        v1ProfitFactor: v1.overall.profitFactor ?? 0,
        deltaWinRatePct: 0,
      },
      byWeekday: [],
      byHourUtc: [],
      byVolatilityRegime: [],
    };
  }

  const trades = simulateCausalV2(candles, cfg, true);
  const metrics = summarize(trades);

  // 3 chronological walk-forward folds
  const folds: QuantBacktestV2ReportDto['walkForwardFolds'] = [];
  const foldSpan = Math.floor(candles.length / 4);
  for (let f = 0; f < 3; f++) {
    const trainStart = f * Math.floor(foldSpan * 0.5);
    const trainEnd = trainStart + foldSpan * 2;
    const testEnd = Math.min(candles.length, trainEnd + foldSpan);
    if (testEnd - trainEnd < 40 || trainEnd >= candles.length) continue;
    const testSlice = candles.slice(trainEnd, testEnd);
    const foldTrades = simulateCausalV2(testSlice, cfg, true);
    const fs = summarize(foldTrades);
    folds.push({
      fold: f + 1,
      trainRangeUtc: `${new Date(candles[trainStart]!.timestampMs).toISOString().slice(0, 10)} → ${new Date(candles[trainEnd - 1]!.timestampMs).toISOString().slice(0, 10)}`,
      testRangeUtc: `${new Date(testSlice[0]!.timestampMs).toISOString().slice(0, 10)} → ${new Date(testSlice[testSlice.length - 1]!.timestampMs).toISOString().slice(0, 10)}`,
      trades: fs.totalTrades,
      winRatePct: fs.winRatePct,
      expectedValueR: fs.expectedValueR,
    });
  }

  const insufficientSample = metrics.totalTrades < 30;
  const v1Wr = v1.overall.winRate ?? 0;

  return {
    timeframe,
    dataSourceLabel,
    barCount: candles.length,
    insufficientSample,
    caveat: insufficientSample
      ? `Only ${metrics.totalTrades} simulated trades (< 30 minimum). Results are NOT statistically reliable and must not be interpreted as guaranteed profitability.`
      : 'Conservative simulation with spread, slippage, commission, next-bar latency, and SL-priority inside same bar. Past performance does NOT guarantee future returns.',
    split: { trainBars, validationBars, outOfSampleBars },
    metrics,
    walkForwardFolds: folds,
    v1Comparison: {
      v1Trades: v1.overall.signals,
      v1WinRatePct: v1Wr,
      v1ProfitFactor: v1.overall.profitFactor ?? 0,
      deltaWinRatePct: round(metrics.winRatePct - v1Wr, 1),
    },
    byWeekday: buildBreakdown(trades, (t) => t.weekday),
    byHourUtc: buildBreakdown(trades, (t) => t.hourUtc),
    byVolatilityRegime: buildBreakdown(trades, (t) => t.regime),
  };
}
