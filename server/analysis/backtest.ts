import { ALLOWED_INSTRUMENT, type OhlcCandle, type Timeframe } from '../../src/xauusd/types.ts';
import type { BacktestConfig, BacktestMetrics, BacktestReport } from '../../src/xauusd/analysisTypes.ts';
import { computeAtrSeries, computeEmaSeries, computeRsiSeries } from './indicators.ts';
import { getPrimarySession } from './sessions.ts';

export const DEFAULT_BACKTEST_CONFIG: BacktestConfig = {
  spread: 0.35,
  commissionPerTrade: 0.05,
  slippage: 0.1,
  latencyBars: 1,
  minRiskReward: 1.8,
  atrSlMultiplier: 1.5,
  maxHoldingBars: 24,
};

interface SimulatedTrade {
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  exitPrice: number;
  netPnl: number;
  session: string;
}

function round(v: number, d = 3): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function summarizeTrades(trades: SimulatedTrade[]): BacktestMetrics {
  const signals = trades.length;
  const wins = trades.filter((t) => t.netPnl > 0).length;
  const losses = trades.filter((t) => t.netPnl <= 0).length;
  const grossWin = trades.filter((t) => t.netPnl > 0).reduce((s, t) => s + t.netPnl, 0);
  const grossLoss = Math.abs(trades.filter((t) => t.netPnl < 0).reduce((s, t) => s + t.netPnl, 0));
  const netResultPriceUnits = round(trades.reduce((s, t) => s + t.netPnl, 0), 3);

  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of trades) {
    equity += t.netPnl;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;
  }

  const buyTrades = trades.filter((t) => t.direction === 'BUY');
  const sellTrades = trades.filter((t) => t.direction === 'SELL');
  const bySession: BacktestMetrics['bySession'] = {};
  for (const t of trades) {
    if (!bySession[t.session]) bySession[t.session] = { signals: 0, wins: 0, net: 0 };
    bySession[t.session].signals++;
    if (t.netPnl > 0) bySession[t.session].wins++;
    bySession[t.session].net = round(bySession[t.session].net + t.netPnl, 3);
  }

  return {
    signals,
    wins,
    losses,
    winRate: signals > 0 ? round((wins / signals) * 100, 2) : null,
    profitFactor: grossLoss > 0 ? round(grossWin / grossLoss, 2) : null,
    expectancy: signals > 0 ? round(netResultPriceUnits / signals, 3) : null,
    maxDrawdown: signals > 0 ? round(maxDd, 3) : null,
    netResultPriceUnits,
    buyStats: {
      signals: buyTrades.length,
      wins: buyTrades.filter((t) => t.netPnl > 0).length,
      net: round(buyTrades.reduce((s, t) => s + t.netPnl, 0), 3),
    },
    sellStats: {
      signals: sellTrades.length,
      wins: sellTrades.filter((t) => t.netPnl > 0).length,
      net: round(sellTrades.reduce((s, t) => s + t.netPnl, 0), 3),
    },
    bySession,
  };
}

/**
 * Strictly chronological, zero-look-ahead backtest runner.
 * Signal is decided at bar[i] close using ONLY bars[0..i].
 * Execution occurs at bar[i + latencyBars] open plus realistic spread, slippage, and commission.
 */
function simulateSegment(
  candles: OhlcCandle[],
  cfg: BacktestConfig,
): SimulatedTrade[] {
  const trades: SimulatedTrade[] = [];
  if (candles.length < 60) return trades;

  const closes = candles.map((c) => c.close);
  const ema20 = computeEmaSeries(closes, 20);
  const ema50 = computeEmaSeries(closes, 50);
  const rsi14 = computeRsiSeries(closes, 14);
  const atr14 = computeAtrSeries(candles, 14);

  const latency = Math.max(1, Math.floor(cfg.latencyBars));
  const halfCost = (cfg.spread + cfg.slippage) / 2;

  let i = 51;
  while (i + latency + 1 < candles.length) {
    const e20 = ema20[i];
    const e50 = ema50[i];
    const prevE20 = ema20[i - 1];
    const prevE50 = ema50[i - 1];
    const rsi = rsi14[i];
    const atr = atr14[i];

    if (e20 === null || e50 === null || prevE20 === null || prevE50 === null || rsi === null || atr === null || atr <= 0) {
      i++;
      continue;
    }

    let direction: 'BUY' | 'SELL' | null = null;
    if (e20 > e50 && prevE20 <= prevE50 && rsi >= 48 && rsi <= 72) {
      direction = 'BUY';
    } else if (e20 < e50 && prevE20 >= prevE50 && rsi <= 52 && rsi >= 28) {
      direction = 'SELL';
    }

    if (!direction) {
      i++;
      continue;
    }

    const entryIdx = i + latency;
    const entryBar = candles[entryIdx];
    const rawEntry = entryBar.open;
    const entryPrice = direction === 'BUY' ? rawEntry + halfCost : rawEntry - halfCost;
    const risk = atr * cfg.atrSlMultiplier;
    const sl = direction === 'BUY' ? entryPrice - risk : entryPrice + risk;
    const tp = direction === 'BUY' ? entryPrice + risk * cfg.minRiskReward : entryPrice - risk * cfg.minRiskReward;

    const exitLimit = Math.min(candles.length - 1, entryIdx + cfg.maxHoldingBars);
    let exitPrice = candles[exitLimit].close;
    let exitIdx = exitLimit;

    // Evaluate SL/TP bar by bar from entryIdx onward (conservative: SL checked first if both hit same bar)
    for (let j = entryIdx; j <= exitLimit; j++) {
      const b = candles[j];
      if (direction === 'BUY') {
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

    const rawPnl = direction === 'BUY' ? exitPrice - entryPrice : entryPrice - exitPrice;
    const netPnl = round(rawPnl - cfg.commissionPerTrade, 3);

    trades.push({
      direction,
      entryPrice: round(entryPrice, 3),
      exitPrice: round(exitPrice, 3),
      netPnl,
      session: getPrimarySession(entryBar.timestampMs),
    });

    // No overlapping simultaneous trades
    i = exitIdx + 1;
  }

  return trades;
}

/**
 * Splits history chronologically into Development (60%), Validation (20%), and Out-of-Sample Test (20%).
 */
export function runWalkForwardBacktest(
  candles: OhlcCandle[],
  timeframe: Timeframe,
  config: Partial<BacktestConfig> = {},
): BacktestReport {
  const cfg: BacktestConfig = { ...DEFAULT_BACKTEST_CONFIG, ...config };

  if (candles.length < 180) {
    const empty = summarizeTrades([]);
    return {
      status: 'INSUFFICIENT_DATA',
      message: `INSUFFICIENT_DATA — Walk-forward backtest requires >= 180 real validated ${timeframe} candles to split cleanly into Development/Validation/Test (have ${candles.length}).`,
      instrument: ALLOWED_INSTRUMENT,
      timeframe,
      config: cfg,
      noLookAheadGuarantee: true,
      totalBars: candles.length,
      splits: {
        development: { bars: 0, metrics: empty },
        validation: { bars: 0, metrics: empty },
        outOfSampleTest: { bars: 0, metrics: empty },
      },
      overall: empty,
      disclaimer:
        'Historical simulation with costs does NOT guarantee future performance. Zero profitability claims are made without reproducible out-of-sample evidence.',
    };
  }

  const devEnd = Math.floor(candles.length * 0.6);
  const valEnd = Math.floor(candles.length * 0.8);

  const devCandles = candles.slice(0, devEnd);
  const valCandles = candles.slice(devEnd, valEnd);
  const testCandles = candles.slice(valEnd);

  const devTrades = simulateSegment(devCandles, cfg);
  const valTrades = simulateSegment(valCandles, cfg);
  const testTrades = simulateSegment(testCandles, cfg);
  const allTrades = [...devTrades, ...valTrades, ...testTrades];

  return {
    status: 'COMPLETED',
    message: `Walk-forward simulation completed across ${candles.length} closed ${timeframe} candles (60/20/20 chronological split).`,
    instrument: ALLOWED_INSTRUMENT,
    timeframe,
    config: cfg,
    noLookAheadGuarantee: true,
    totalBars: candles.length,
    splits: {
      development: { bars: devCandles.length, metrics: summarizeTrades(devTrades) },
      validation: { bars: valCandles.length, metrics: summarizeTrades(valTrades) },
      outOfSampleTest: { bars: testCandles.length, metrics: summarizeTrades(testTrades) },
    },
    overall: summarizeTrades(allTrades),
    disclaimer:
      'Simulated results include spread, slippage, commission, and bar latency. Past out-of-sample results do not guarantee future returns.',
  };
}
