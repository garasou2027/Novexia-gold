import type { OhlcCandle, Timeframe } from '../../src/xauusd/types.ts';
import type { MarketStructureReport, PriceZone } from '../../src/xauusd/analysisTypes.ts';
import { computeAtrSeries } from './indicators.ts';

interface RawLevel {
  price: number;
  timeframe: Timeframe;
  source: string;
}

function round(v: number, d = 3): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

const TF_WEIGHT: Record<Timeframe, number> = {
  D1: 25,
  H4: 20,
  H1: 15,
  M30: 12,
  M15: 10,
  M5: 6,
  M1: 3,
};

/**
 * Automatically clusters nearby pivots, swings, and liquidity levels into S/R zones using ATR tolerance.
 * Broken levels are re-evaluated for support/resistance role reversal.
 */
export function buildSupportResistanceZones(
  inputs: Array<{
    timeframe: Timeframe;
    candles: OhlcCandle[];
    structure: MarketStructureReport;
  }>,
  currentPrice: number | null,
): { supports: PriceZone[]; resistances: PriceZone[] } {
  if (inputs.length === 0 || currentPrice === null || !Number.isFinite(currentPrice)) {
    return { supports: [], resistances: [] };
  }

  const rawLevels: RawLevel[] = [];
  const tfAtrs: number[] = [];

  for (const inp of inputs) {
    if (inp.candles.length === 0) continue;
    const atrs = computeAtrSeries(inp.candles, 14).filter((v): v is number => v !== null && v > 0);
    if (atrs.length > 0) tfAtrs.push(atrs[atrs.length - 1]);

    // Classic daily/session pivot from penultimate bar
    const prev = inp.candles[Math.max(0, inp.candles.length - 2)];
    const pivot = (prev.high + prev.low + prev.close) / 3;
    rawLevels.push({ price: pivot, timeframe: inp.timeframe, source: `${inp.timeframe} pivot` });

    // Confirmed swing points
    for (const ev of inp.structure.events) {
      if (
        ev.type === 'SWING_HIGH' ||
        ev.type === 'SWING_LOW' ||
        ev.type === 'EQUAL_HIGHS' ||
        ev.type === 'EQUAL_LOWS'
      ) {
        rawLevels.push({ price: ev.priceLevel, timeframe: inp.timeframe, source: ev.type });
      }
    }

    // Unmitigated liquidity / OB zones
    for (const z of inp.structure.zones) {
      if (!z.mitigated) {
        rawLevels.push({
          price: (z.priceLow + z.priceHigh) / 2,
          timeframe: inp.timeframe,
          source: z.kind,
        });
      }
    }
  }

  if (rawLevels.length === 0) return { supports: [], resistances: [] };

  // Prefer execution-scale ATR (median/lower TF) rather than D1 ATR so zones stay tight and actionable.
  const sortedAtrs = [...tfAtrs].sort((a, b) => a - b);
  const referenceAtr =
    sortedAtrs.length > 0 ? sortedAtrs[Math.floor((sortedAtrs.length - 1) / 3)] : currentPrice * 0.002;
  const maxZoneWidth = Math.max(1.5, Math.min(currentPrice * 0.006, referenceAtr * 1.1));
  const clusterTol = Math.max(0.8, Math.min(maxZoneWidth, referenceAtr * 0.65));
  rawLevels.sort((a, b) => a.price - b.price);

  const clusters: RawLevel[][] = [];
  for (const lvl of rawLevels) {
    const last = clusters[clusters.length - 1];
    // Anchor to cluster start (last[0]) to prevent single-linkage chaining across huge price spans.
    if (last && lvl.price - last[0].price <= clusterTol) {
      last.push(lvl);
    } else {
      clusters.push([lvl]);
    }
  }

  const primaryCandles = inputs[0].candles;
  const zones: PriceZone[] = clusters.map((cluster, idx) => {
    const prices = cluster.map((l) => l.price);
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    const midpoint = (low + high) / 2;
    const tfs = [...new Set(cluster.map((l) => l.timeframe))];
    const reactions = cluster.length;

    // Count historical retests (price touches zone then moves away)
    let retests = 0;
    for (const c of primaryCandles) {
      if (c.high >= low - clusterTol * 0.2 && c.low <= high + clusterTol * 0.2) retests++;
    }

    // Detect if historically broken and role-reversed
    const wasAbove = primaryCandles.slice(0, Math.max(1, Math.floor(primaryCandles.length * 0.7))).some((c) => c.close > high);
    const wasBelow = primaryCandles.slice(0, Math.max(1, Math.floor(primaryCandles.length * 0.7))).some((c) => c.close < low);
    const currentIsAbove = currentPrice >= midpoint;
    const broken = (currentIsAbove && wasBelow) || (!currentIsAbove && wasAbove);
    const roleReversed = broken && retests >= 2;

    const tfScore = tfs.reduce((sum, tf) => sum + TF_WEIGHT[tf], 0);
    const retestScore = Math.min(35, retests * 5);
    const reactScore = Math.min(25, reactions * 6);
    const distanceRatio = Math.abs(currentPrice - midpoint) / Math.max(1, referenceAtr || 10);
    const proximityBonus = Math.max(0, 15 - distanceRatio * 1.5);
    const strengthScore = Math.min(100, Math.round(tfScore + retestScore + reactScore + proximityBonus));

    const reasons: string[] = [
      `${reactions} clustered reaction(s) across ${tfs.join(', ')}`,
      `${retests} candle touch/retest(s) observed`,
    ];
    if (roleReversed) {
      reasons.push(
        currentIsAbove
          ? 'Broken prior resistance re-evaluated as Support'
          : 'Broken prior support re-evaluated as Resistance',
      );
    }

    return {
      id: `ZONE-${idx}-${round(midpoint, 1)}`,
      kind: currentIsAbove ? 'SUPPORT' : 'RESISTANCE',
      priceLow: round(low),
      priceHigh: round(high),
      midpoint: round(midpoint),
      retests,
      reactions,
      strengthScore,
      timeframes: tfs,
      broken,
      roleReversed,
      reasons,
    };
  });

  const supports = zones
    .filter((z) => z.kind === 'SUPPORT')
    .sort((a, b) => b.midpoint - a.midpoint)
    .slice(0, 5);

  const resistances = zones
    .filter((z) => z.kind === 'RESISTANCE')
    .sort((a, b) => a.midpoint - b.midpoint)
    .slice(0, 5);

  return { supports, resistances };
}
