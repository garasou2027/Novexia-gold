import type { Timeframe } from '../../src/xauusd/types.ts';
import type {
  NewsRiskAssessment,
  PriceZone,
  TrendBias,
  WaitWatchPlan,
} from '../../src/xauusd/analysisTypes.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Builds an explicit, actionable PATIENTER watch plan strictly grounded in real
 * validated S/R zones, ATR, dominant trend, and news blackout state.
 * Never fabricates levels when marketPrice or ATR are unavailable.
 */
export function buildWaitWatchPlan(input: {
  marketPrice: number | null;
  atr: number | null;
  timeframe: Timeframe;
  dominantTrend: TrendBias;
  supports: PriceZone[];
  resistances: PriceZone[];
  contradictions: string[];
  newsRisk: NewsRiskAssessment;
  nowMs?: number;
}): WaitWatchPlan {
  const dual = formatDualTimestamp(input.nowMs ?? Date.now());
  const watchTf: Timeframe = input.timeframe === 'M1' ? 'M5' : input.timeframe === 'M5' ? 'M5' : 'M5';

  if (input.marketPrice === null || !Number.isFinite(input.marketPrice)) {
    return {
      currentPrice: null,
      watchPrice: null,
      watchZone: null,
      confirmationDirection: 'NONE',
      exactCondition: 'Attendre le rétablissement d’un flux XAUUSD réel, validé et à jour.',
      watchTimeframe: input.timeframe,
      waitReason:
        input.contradictions[0] ?? 'Données de marché indisponibles, périmées ou rejetées.',
      nextReanalysisCondition:
        'Relancer l’analyse dès que le statut du flux repasse à LIVE ou DELAYED exploitable.',
      generatedAtUtc: dual.utc,
      generatedAtAlgiers: dual.algiers,
      status: 'ACTIVE',
    };
  }

  const price = round2(input.marketPrice);
  const safeAtr = input.atr !== null && Number.isFinite(input.atr) && input.atr > 0 ? input.atr : null;

  const aboveRes = input.resistances
    .filter((r) => r.priceHigh > price)
    .sort((a, b) => a.midpoint - b.midpoint);
  const belowSup = input.supports
    .filter((s) => s.priceLow < price)
    .sort((a, b) => b.midpoint - a.midpoint);

  const nearestRes = aboveRes[0] ?? null;
  const nearestSup = belowSup[0] ?? null;

  const distToRes = nearestRes ? nearestRes.priceHigh - price : Infinity;
  const distToSup = nearestSup ? price - nearestSup.priceLow : Infinity;

  let watchPrice: number | null = null;
  let watchZone: { low: number; high: number } | null = null;
  let confirmationDirection: WaitWatchPlan['confirmationDirection'] = 'EITHER';
  let exactCondition = '';

  if (input.newsRisk.blockNewSetups) {
    confirmationDirection = 'NONE';
    watchPrice = nearestRes ? round2(nearestRes.priceHigh) : null;
    watchZone =
      nearestSup && nearestRes
        ? { low: round2(nearestSup.priceLow), high: round2(nearestRes.priceHigh) }
        : null;
    exactCondition =
      'Rester hors marché durant la fenêtre de blackout macroéconomique (FOMC/CPI/PCE/NFP) et attendre la stabilisation de la volatilité.';
  } else if (input.dominantTrend === 'BULLISH' && nearestRes) {
    watchPrice = round2(nearestRes.priceHigh);
    watchZone = { low: round2(nearestRes.priceLow), high: round2(nearestRes.priceHigh) };
    confirmationDirection = 'BULLISH';
    exactCondition = `Attendre une clôture ${watchTf} confirmée au-dessus de ${watchPrice.toFixed(2)} avec momentum haussier aligné (sans simple mèche).`;
  } else if (input.dominantTrend === 'BEARISH' && nearestSup) {
    watchPrice = round2(nearestSup.priceLow);
    watchZone = { low: round2(nearestSup.priceLow), high: round2(nearestSup.priceHigh) };
    confirmationDirection = 'BEARISH';
    exactCondition = `Attendre une clôture ${watchTf} confirmée sous ${watchPrice.toFixed(2)} avec cassure structurelle (BOS/CHoCH) et momentum baissier.`;
  } else if (nearestRes && nearestSup) {
    const pickBull = distToRes <= distToSup;
    watchPrice = round2(pickBull ? nearestRes.priceHigh : nearestSup.priceLow);
    watchZone = { low: round2(nearestSup.priceLow), high: round2(nearestRes.priceHigh) };
    confirmationDirection = 'EITHER';
    exactCondition = `Attendre une sortie franche de la zone ${watchZone.low.toFixed(2)}–${watchZone.high.toFixed(2)} : clôture ${watchTf} confirmée au-dessus de ${watchZone.high.toFixed(2)} (biais haussier) ou sous ${watchZone.low.toFixed(2)} (biais baissier).`;
  } else if (nearestRes) {
    watchPrice = round2(nearestRes.priceHigh);
    watchZone = { low: round2(nearestRes.priceLow), high: round2(nearestRes.priceHigh) };
    confirmationDirection = 'BULLISH';
    exactCondition = `Attendre une clôture ${watchTf} confirmée au-dessus de ${watchPrice.toFixed(2)} avec validation du momentum.`;
  } else if (nearestSup) {
    watchPrice = round2(nearestSup.priceLow);
    watchZone = { low: round2(nearestSup.priceLow), high: round2(nearestSup.priceHigh) };
    confirmationDirection = 'BEARISH';
    exactCondition = `Attendre une clôture ${watchTf} confirmée sous ${watchPrice.toFixed(2)} avec validation du momentum.`;
  } else if (safeAtr !== null) {
    const low = round2(price - safeAtr * 0.8);
    const high = round2(price + safeAtr * 0.8);
    watchPrice = high;
    watchZone = { low, high };
    confirmationDirection = 'EITHER';
    exactCondition = `Attendre une clôture ${watchTf} confirmée hors de la plage ATR ${low.toFixed(2)}–${high.toFixed(2)} avec alignement de structure.`;
  } else {
    confirmationDirection = 'NONE';
    exactCondition = `Attendre des niveaux structurels plus nets sur ${input.timeframe}/${watchTf} avant toute entrée.`;
  }

  const waitReason =
    input.contradictions.length > 0
      ? input.contradictions[0]
      : 'Confluence insuffisante ou absence de confirmation de clôture sur bougie fermée.';

  const nextReanalysisCondition = input.newsRisk.blockNewSetups
    ? 'Relancer l’analyse après la clôture de la fenêtre de publication économique majeure.'
    : watchPrice !== null
      ? `Relancer l’analyse après une clôture ${watchTf} franchissant ${watchPrice.toFixed(2)} ou en cas de changement net de structure. Un simple contact ne déclenche jamais un BUY/SELL.`
      : `Relancer l’analyse après la prochaine clôture ${watchTf} confirmée.`;

  return {
    currentPrice: price,
    watchPrice,
    watchZone,
    confirmationDirection,
    exactCondition,
    watchTimeframe: watchTf,
    waitReason,
    nextReanalysisCondition,
    generatedAtUtc: dual.utc,
    generatedAtAlgiers: dual.algiers,
    status: 'ACTIVE',
  };
}
