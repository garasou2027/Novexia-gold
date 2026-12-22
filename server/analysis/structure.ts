import type { OhlcCandle, Timeframe } from '../../src/xauusd/types.ts';
import type {
  FibonacciLevels,
  InstitutionalZone,
  MarketStructureReport,
  StructureDetection,
  TrendBias,
} from '../../src/xauusd/analysisTypes.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';
import { computeAtrSeries } from './indicators.ts';

interface SwingPoint {
  index: number;
  kind: 'HIGH' | 'LOW';
  price: number;
  candle: OhlcCandle;
}

function round(v: number, decimals = 3): number {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

function detectSwings(candles: OhlcCandle[], lookback = 2): SwingPoint[] {
  const swings: SwingPoint[] = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= lookback; j++) {
      if (candles[i].high <= candles[i - j].high || candles[i].high < candles[i + j].high) {
        isHigh = false;
      }
      if (candles[i].low >= candles[i - j].low || candles[i].low > candles[i + j].low) {
        isLow = false;
      }
    }
    if (isHigh) swings.push({ index: i, kind: 'HIGH', price: candles[i].high, candle: candles[i] });
    if (isLow) swings.push({ index: i, kind: 'LOW', price: candles[i].low, candle: candles[i] });
  }
  return swings;
}

function pushEvent(
  list: StructureDetection[],
  idSuffix: string,
  type: StructureDetection['type'],
  priceLevel: number,
  timeframe: Timeframe,
  candle: OhlcCandle,
  method: string,
  confirmation: StructureDetection['confirmation'],
  notes?: string,
): void {
  const dual = formatDualTimestamp(candle.timestampMs);
  list.push({
    id: `${timeframe}-${type}-${candle.timestampMs}-${idSuffix}`,
    type,
    priceLevel: round(priceLevel),
    timeframe,
    timestampMs: candle.timestampMs,
    timestampUtc: dual.utc,
    timestampAlgiers: dual.algiers,
    method,
    confirmation,
    notes,
  });
}

/**
 * Non-repainting Price Action & Institutional Structure engine.
 * Strictly processes confirmed closed candles (`candles` passed in must exclude live open bar).
 */
export function analyzeMarketStructure(
  candles: OhlcCandle[],
  timeframe: Timeframe,
  pivotLookback = 2,
): MarketStructureReport {
  const events: StructureDetection[] = [];
  const zones: InstitutionalZone[] = [];

  if (candles.length < 10) {
    return {
      timeframe,
      nonRepainting: true,
      closedBarsAnalyzed: candles.length,
      bias: 'NEUTRAL',
      events,
      zones,
      fibonacci: null,
    };
  }

  const atrSeries = computeAtrSeries(candles, 14);
  const currentAtr = atrSeries.filter((x): x is number => x !== null).pop() ?? Math.max(0.5, candles[candles.length - 1].high - candles[candles.length - 1].low);
  const eqTolerance = currentAtr * 0.25;

  const swings = detectSwings(candles, pivotLookback);
  const swingHighs = swings.filter((s) => s.kind === 'HIGH');
  const swingLows = swings.filter((s) => s.kind === 'LOW');

  // Record Swing Highs/Lows + HH/HL/LH/LL + Equal Highs/Lows
  for (let i = 0; i < swingHighs.length; i++) {
    const sh = swingHighs[i];
    pushEvent(events, `sh${i}`, 'SWING_HIGH', sh.price, timeframe, sh.candle, `${pivotLookback}-bar fractal pivot`, 'CONFIRMED');
    if (i > 0) {
      const prev = swingHighs[i - 1];
      if (Math.abs(sh.price - prev.price) <= eqTolerance) {
        pushEvent(events, `eqh${i}`, 'EQUAL_HIGHS', (sh.price + prev.price) / 2, timeframe, sh.candle, 'ATR tolerance equal highs', 'CONFIRMED', 'Buy-side liquidity cluster');
        const dual = formatDualTimestamp(sh.candle.timestampMs);
        zones.push({
          id: `${timeframe}-LIQH-${sh.candle.timestampMs}`,
          kind: 'LIQUIDITY_ZONE_HIGH',
          priceLow: round(Math.min(sh.price, prev.price)),
          priceHigh: round(Math.max(sh.price, prev.price)),
          timeframe,
          timestampUtc: dual.utc,
          timestampAlgiers: dual.algiers,
          method: 'Equal Highs cluster (<= 0.25 ATR)',
          confirmation: 'CONFIRMED',
          mitigated: candles.slice(sh.index + 1).some((c) => c.high > Math.max(sh.price, prev.price)),
        });
      } else if (sh.price > prev.price) {
        pushEvent(events, `hh${i}`, 'HIGHER_HIGH', sh.price, timeframe, sh.candle, 'Confirmed swing comparison', 'CONFIRMED');
      } else {
        pushEvent(events, `lh${i}`, 'LOWER_HIGH', sh.price, timeframe, sh.candle, 'Confirmed swing comparison', 'CONFIRMED');
      }
    }
  }

  for (let i = 0; i < swingLows.length; i++) {
    const sl = swingLows[i];
    pushEvent(events, `sl${i}`, 'SWING_LOW', sl.price, timeframe, sl.candle, `${pivotLookback}-bar fractal pivot`, 'CONFIRMED');
    if (i > 0) {
      const prev = swingLows[i - 1];
      if (Math.abs(sl.price - prev.price) <= eqTolerance) {
        pushEvent(events, `eql${i}`, 'EQUAL_LOWS', (sl.price + prev.price) / 2, timeframe, sl.candle, 'ATR tolerance equal lows', 'CONFIRMED', 'Sell-side liquidity cluster');
        const dual = formatDualTimestamp(sl.candle.timestampMs);
        zones.push({
          id: `${timeframe}-LIQL-${sl.candle.timestampMs}`,
          kind: 'LIQUIDITY_ZONE_LOW',
          priceLow: round(Math.min(sl.price, prev.price)),
          priceHigh: round(Math.max(sl.price, prev.price)),
          timeframe,
          timestampUtc: dual.utc,
          timestampAlgiers: dual.algiers,
          method: 'Equal Lows cluster (<= 0.25 ATR)',
          confirmation: 'CONFIRMED',
          mitigated: candles.slice(sl.index + 1).some((c) => c.low < Math.min(sl.price, prev.price)),
        });
      } else if (sl.price > prev.price) {
        pushEvent(events, `hl${i}`, 'HIGHER_LOW', sl.price, timeframe, sl.candle, 'Confirmed swing comparison', 'CONFIRMED');
      } else {
        pushEvent(events, `ll${i}`, 'LOWER_LOW', sl.price, timeframe, sl.candle, 'Confirmed swing comparison', 'CONFIRMED');
      }
    }
  }

  // Determine structural bias from latest confirmed HH/HL vs LH/LL
  let bias: TrendBias = 'NEUTRAL';
  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const hUp = swingHighs[swingHighs.length - 1].price > swingHighs[swingHighs.length - 2].price;
    const lUp = swingLows[swingLows.length - 1].price > swingLows[swingLows.length - 2].price;
    if (hUp && lUp) bias = 'BULLISH';
    else if (!hUp && !lUp) bias = 'BEARISH';
  }

  // BOS / CHoCH / MSS / Liquidity Sweep / False Breakout / Rejection / Breakout & Retest
  let lastSwingHigh: SwingPoint | null = null;
  let lastSwingLow: SwingPoint | null = null;
  let activeTrend: TrendBias = 'NEUTRAL';
  let swingPtr = 0;

  for (let i = pivotLookback + 1; i < candles.length; i++) {
    while (swingPtr < swings.length && swings[swingPtr].index <= i - pivotLookback) {
      const s = swings[swingPtr];
      if (s.kind === 'HIGH') lastSwingHigh = s;
      else lastSwingLow = s;
      swingPtr++;
    }
    const c = candles[i];
    const range = c.high - c.low;
    const body = Math.abs(c.close - c.open);
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;

    // Wick rejection candle
    if (range > currentAtr * 0.6) {
      if (lowerWick > body * 2 && lowerWick > upperWick * 1.5) {
        pushEvent(events, `rejB${i}`, 'REJECTION_BULLISH', c.low, timeframe, c, 'Lower wick >= 2x body', 'MODERATE');
      } else if (upperWick > body * 2 && upperWick > lowerWick * 1.5) {
        pushEvent(events, `rejS${i}`, 'REJECTION_BEARISH', c.high, timeframe, c, 'Upper wick >= 2x body', 'MODERATE');
      }
    }

    if (lastSwingHigh && i > lastSwingHigh.index) {
      if (c.high > lastSwingHigh.price && c.close < lastSwingHigh.price) {
        pushEvent(events, `swpH${i}`, 'LIQUIDITY_SWEEP_HIGH', lastSwingHigh.price, timeframe, c, 'Wick pierced swing high, closed back below', 'CONFIRMED');
        pushEvent(events, `fbH${i}`, 'FALSE_BREAKOUT_HIGH', lastSwingHigh.price, timeframe, c, 'Close rejected below broken swing high', 'CONFIRMED');
      } else if (c.close > lastSwingHigh.price && candles[i - 1].close <= lastSwingHigh.price) {
        if (activeTrend === 'BEARISH') {
          pushEvent(events, `chochB${i}`, 'CHOCH_BULLISH', lastSwingHigh.price, timeframe, c, 'Closed above prior LH in bearish structure', 'CONFIRMED');
          pushEvent(events, `mssB${i}`, 'MSS_BULLISH', lastSwingHigh.price, timeframe, c, 'Displacement close broke bearish structure', 'CONFIRMED');
        } else {
          pushEvent(events, `bosB${i}`, 'BOS_BULLISH', lastSwingHigh.price, timeframe, c, 'Closed above prior confirmed swing high', 'CONFIRMED');
        }
        activeTrend = 'BULLISH';
        // Check retest within next 5 closed bars
        for (let r = i + 1; r < Math.min(candles.length, i + 6); r++) {
          if (candles[r].low <= lastSwingHigh.price + eqTolerance && candles[r].close > lastSwingHigh.price) {
            pushEvent(events, `brB${r}`, 'BREAKOUT_RETEST_BULLISH', lastSwingHigh.price, timeframe, candles[r], 'Retest held above broken swing high', 'CONFIRMED');
            break;
          }
        }
      }
    }

    if (lastSwingLow && i > lastSwingLow.index) {
      if (c.low < lastSwingLow.price && c.close > lastSwingLow.price) {
        pushEvent(events, `swpL${i}`, 'LIQUIDITY_SWEEP_LOW', lastSwingLow.price, timeframe, c, 'Wick pierced swing low, closed back above', 'CONFIRMED');
        pushEvent(events, `fbL${i}`, 'FALSE_BREAKOUT_LOW', lastSwingLow.price, timeframe, c, 'Close rejected above broken swing low', 'CONFIRMED');
      } else if (c.close < lastSwingLow.price && candles[i - 1].close >= lastSwingLow.price) {
        if (activeTrend === 'BULLISH') {
          pushEvent(events, `chochS${i}`, 'CHOCH_BEARISH', lastSwingLow.price, timeframe, c, 'Closed below prior HL in bullish structure', 'CONFIRMED');
          pushEvent(events, `mssS${i}`, 'MSS_BEARISH', lastSwingLow.price, timeframe, c, 'Displacement close broke bullish structure', 'CONFIRMED');
        } else {
          pushEvent(events, `bosS${i}`, 'BOS_BEARISH', lastSwingLow.price, timeframe, c, 'Closed below prior confirmed swing low', 'CONFIRMED');
        }
        activeTrend = 'BEARISH';
        for (let r = i + 1; r < Math.min(candles.length, i + 6); r++) {
          if (candles[r].high >= lastSwingLow.price - eqTolerance && candles[r].close < lastSwingLow.price) {
            pushEvent(events, `brS${r}`, 'BREAKOUT_RETEST_BEARISH', lastSwingLow.price, timeframe, candles[r], 'Retest held below broken swing low', 'CONFIRMED');
            break;
          }
        }
      }
    }
  }

  // Consolidation detection on most recent 12 closed bars
  const recent12 = candles.slice(-12);
  const recentRange = Math.max(...recent12.map((c) => c.high)) - Math.min(...recent12.map((c) => c.low));
  if (recentRange > 0 && recentRange < currentAtr * 2.2) {
    const lastC = recent12[recent12.length - 1];
    pushEvent(
      events,
      'cons',
      'CONSOLIDATION',
      lastC.close,
      timeframe,
      lastC,
      '12-bar range < 2.2 × ATR',
      'MODERATE',
      `Range ${round(recentRange)} vs ATR ${round(currentAtr)}`,
    );
  }

  // Order Blocks, Fair Value Gaps, Supply & Demand Zones
  for (let i = 2; i < candles.length; i++) {
    const c0 = candles[i - 2];
    const c1 = candles[i - 1];
    const c2 = candles[i];
    const dual = formatDualTimestamp(c2.timestampMs);

    // Bullish FVG: c2.low > c0.high
    if (c2.low > c0.high + currentAtr * 0.1) {
      const mitigated = candles.slice(i + 1).some((b) => b.low <= c0.high);
      zones.push({
        id: `${timeframe}-FVGB-${c2.timestampMs}`,
        kind: 'FVG_BULLISH',
        priceLow: round(c0.high),
        priceHigh: round(c2.low),
        timeframe,
        timestampUtc: dual.utc,
        timestampAlgiers: dual.algiers,
        method: '3-candle imbalance (bar[i].low > bar[i-2].high)',
        confirmation: 'CONFIRMED',
        mitigated,
      });
    }
    // Bearish FVG: c2.high < c0.low
    if (c2.high < c0.low - currentAtr * 0.1) {
      const mitigated = candles.slice(i + 1).some((b) => b.high >= c0.low);
      zones.push({
        id: `${timeframe}-FVGS-${c2.timestampMs}`,
        kind: 'FVG_BEARISH',
        priceLow: round(c2.high),
        priceHigh: round(c0.low),
        timeframe,
        timestampUtc: dual.utc,
        timestampAlgiers: dual.algiers,
        method: '3-candle imbalance (bar[i].high < bar[i-2].low)',
        confirmation: 'CONFIRMED',
        mitigated,
      });
    }

    // Bullish Order Block / Demand: last bearish candle before displacement up
    const body1 = Math.abs(c1.close - c1.open);
    if (c0.close < c0.open && c1.close > c1.open && body1 > currentAtr * 1.1 && c2.close > c1.high) {
      const mitigated = candles.slice(i + 1).some((b) => b.low <= c0.high);
      const obDual = formatDualTimestamp(c0.timestampMs);
      zones.push({
        id: `${timeframe}-OBB-${c0.timestampMs}`,
        kind: 'ORDER_BLOCK_BULLISH',
        priceLow: round(c0.low),
        priceHigh: round(c0.high),
        timeframe,
        timestampUtc: obDual.utc,
        timestampAlgiers: obDual.algiers,
        method: 'Last bearish bar before >1.1 ATR bullish impulse',
        confirmation: 'CONFIRMED',
        mitigated,
      });
      zones.push({
        id: `${timeframe}-DEM-${c0.timestampMs}`,
        kind: 'DEMAND_ZONE',
        priceLow: round(c0.low),
        priceHigh: round(Math.max(c0.open, c0.close)),
        timeframe,
        timestampUtc: obDual.utc,
        timestampAlgiers: obDual.algiers,
        method: 'Demand origin of displacement leg',
        confirmation: 'MODERATE',
        mitigated,
      });
    }
    // Bearish Order Block / Supply
    if (c0.close > c0.open && c1.close < c1.open && body1 > currentAtr * 1.1 && c2.close < c1.low) {
      const mitigated = candles.slice(i + 1).some((b) => b.high >= c0.low);
      const obDual = formatDualTimestamp(c0.timestampMs);
      zones.push({
        id: `${timeframe}-OBS-${c0.timestampMs}`,
        kind: 'ORDER_BLOCK_BEARISH',
        priceLow: round(c0.low),
        priceHigh: round(c0.high),
        timeframe,
        timestampUtc: obDual.utc,
        timestampAlgiers: obDual.algiers,
        method: 'Last bullish bar before >1.1 ATR bearish impulse',
        confirmation: 'CONFIRMED',
        mitigated,
      });
      zones.push({
        id: `${timeframe}-SUP-${c0.timestampMs}`,
        kind: 'SUPPLY_ZONE',
        priceLow: round(Math.min(c0.open, c0.close)),
        priceHigh: round(c0.high),
        timeframe,
        timestampUtc: obDual.utc,
        timestampAlgiers: obDual.algiers,
        method: 'Supply origin of displacement leg',
        confirmation: 'MODERATE',
        mitigated,
      });
    }
  }

  // Fibonacci retracement, extension & Premium/Discount from latest major swing pair
  let fibonacci: FibonacciLevels | null = null;
  if (swingHighs.length > 0 && swingLows.length > 0) {
    const hi = swingHighs[swingHighs.length - 1];
    const lo = swingLows[swingLows.length - 1];
    const swingHigh = Math.max(hi.price, lo.price);
    const swingLow = Math.min(hi.price, lo.price);
    const diff = swingHigh - swingLow;
    if (diff > 0) {
      const direction: FibonacciLevels['direction'] = hi.index > lo.index ? 'UP_SWING' : 'DOWN_SWING';
      const currentPrice = candles[candles.length - 1].close;
      const equilibrium = (swingHigh + swingLow) / 2;
      const currentZone: FibonacciLevels['premiumDiscount']['currentZone'] =
        Math.abs(currentPrice - equilibrium) <= diff * 0.05
          ? 'EQUILIBRIUM'
          : currentPrice > equilibrium
            ? 'PREMIUM'
            : 'DISCOUNT';

      fibonacci = {
        direction,
        swingHigh: round(swingHigh),
        swingLow: round(swingLow),
        retracements:
          direction === 'UP_SWING'
            ? {
                '0.236': round(swingHigh - diff * 0.236),
                '0.382': round(swingHigh - diff * 0.382),
                '0.500': round(equilibrium),
                '0.618': round(swingHigh - diff * 0.618),
                '0.786': round(swingHigh - diff * 0.786),
              }
            : {
                '0.236': round(swingLow + diff * 0.236),
                '0.382': round(swingLow + diff * 0.382),
                '0.500': round(equilibrium),
                '0.618': round(swingLow + diff * 0.618),
                '0.786': round(swingLow + diff * 0.786),
              },
        extensions:
          direction === 'UP_SWING'
            ? {
                '1.272': round(swingLow + diff * 1.272),
                '1.618': round(swingLow + diff * 1.618),
                '2.000': round(swingLow + diff * 2.0),
              }
            : {
                '1.272': round(swingHigh - diff * 1.272),
                '1.618': round(swingHigh - diff * 1.618),
                '2.000': round(swingHigh - diff * 2.0),
              },
        premiumDiscount: {
          equilibrium: round(equilibrium),
          currentZone,
        },
      };
    }
  }

  events.sort((a, b) => a.timestampMs - b.timestampMs);

  return {
    timeframe,
    nonRepainting: true,
    closedBarsAnalyzed: candles.length,
    bias: activeTrend !== 'NEUTRAL' ? activeTrend : bias,
    events: events.slice(-60),
    zones: zones.slice(-24),
    fibonacci,
  };
}
