import type {
  AlternativeScenarios,
  NewsRiskAssessment,
  PriceZone,
  SignalDirection,
  TrendBias,
} from '../../src/xauusd/analysisTypes.ts';

function round(v: number, d = 2): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

export function buildAlternativeScenarios(input: {
  marketPrice: number | null;
  atr: number | null;
  direction: SignalDirection;
  dominantTrend: TrendBias;
  supports: PriceZone[];
  resistances: PriceZone[];
  contradictions: string[];
  newsRisk: NewsRiskAssessment;
}): AlternativeScenarios {
  const { marketPrice, atr, direction, dominantTrend, supports, resistances, contradictions, newsRisk } = input;

  if (marketPrice === null || atr === null || !Number.isFinite(atr) || atr <= 0) {
    return {
      bullish: {
        confirmationConditions: [
          'Données XAUUSD réelles et validées requises avant d’évaluer un scénario haussier.',
          'Cassure et clôture M15/M5 confirmée au-dessus d’une résistance majeure.',
        ],
        triggerLevel: null,
        triggerDescription: 'Indisponible — flux de prix non validé.',
        targets: [null, null],
        invalidation: 'Aucune invalidation chiffrée tant que le flux XAUUSD n’est pas disponible.',
      },
      bearish: {
        confirmationConditions: [
          'Données XAUUSD réelles et validées requises avant d’évaluer un scénario baissier.',
          'Rupture structurelle (BOS/CHoCH) confirmée sur bougies clôturées M15/M5.',
        ],
        triggerLevel: null,
        triggerDescription: 'Indisponible — flux de prix non validé.',
        targets: [null, null],
        invalidation: 'Aucune invalidation chiffrée tant que le flux XAUUSD n’est pas disponible.',
      },
      neutral: {
        marketConditions: ['Flux XAUUSD indisponible, périmé ou limité par le fournisseur.'],
        reasonsNoSignal:
          contradictions.length > 0
            ? contradictions
            : ['Aucun scénario ne peut être publié sans données réelles et validées.'],
      },
    };
  }

  const aboveRes = resistances
    .filter((r) => r.priceHigh > marketPrice)
    .sort((a, b) => a.midpoint - b.midpoint);
  const belowSup = supports
    .filter((s) => s.priceLow < marketPrice)
    .sort((a, b) => b.midpoint - a.midpoint);

  const nearestSup = belowSup[0];
  const nearestRes = aboveRes[0];

  const bullTrigger = round(nearestRes ? nearestRes.priceHigh + atr * 0.15 : marketPrice + atr * 0.8, 2);
  const nextResAboveTrigger = aboveRes.find((r) => r.midpoint > bullTrigger + atr * 0.6);
  const rawBullTp1 = nextResAboveTrigger ? nextResAboveTrigger.midpoint : bullTrigger + atr * 1.8;
  const bullTp1 = round(Math.max(bullTrigger + atr * 0.6, rawBullTp1), 2);
  const bullTp2 = round(Math.max(bullTp1 + atr * 1.0, bullTrigger + atr * 3.0), 2);
  const bullInv = round(
    nearestSup ? Math.min(marketPrice - atr * 0.5, nearestSup.priceLow - atr * 0.3) : marketPrice - atr * 1.4,
    2,
  );

  const bearTrigger = round(nearestSup ? nearestSup.priceLow - atr * 0.15 : marketPrice - atr * 0.8, 2);
  const nextSupBelowTrigger = belowSup.find((s) => s.midpoint < bearTrigger - atr * 0.6);
  const rawBearTp1 = nextSupBelowTrigger ? nextSupBelowTrigger.midpoint : bearTrigger - atr * 1.8;
  const bearTp1 = round(Math.min(bearTrigger - atr * 0.6, rawBearTp1), 2);
  const bearTp2 = round(Math.min(bearTp1 - atr * 1.0, bearTrigger - atr * 3.0), 2);
  const bearInv = round(
    nearestRes ? Math.max(marketPrice + atr * 0.5, nearestRes.priceHigh + atr * 0.3) : marketPrice + atr * 1.4,
    2,
  );

  const neutralReasons =
    direction === 'NO TRADE'
      ? contradictions.length > 0
        ? contradictions
        : ['Confluence insuffisante ou structure contradictoire entre timeframes.']
      : [
          `Rester neutre si le prix oscille entre ${bullInv} et ${bearInv} sans clôture de confirmation M5.`,
          'Éviter toute entrée anticipée avant le déclencheur validé.',
        ];

  if (newsRisk.blockNewSetups) {
    neutralReasons.unshift('Fenêtre de risque macroéconomique majeure active (blackout).');
  }

  return {
    bullish: {
      confirmationConditions: [
        `Clôture confirmée M15/M5 au-dessus de ${bullTrigger} avec maintien de la structure haussière.`,
        'Alignement du momentum (MACD positif et RSI(14) contrôlé hors surachat extrême).',
        'Absence d’annonce économique à fort impact dans la fenêtre de blackout.',
      ],
      triggerLevel: bullTrigger,
      triggerDescription: `Breakout + retest ou rejet haussier clôturé au-dessus de ${bullTrigger}.`,
      targets: [bullTp1, bullTp2],
      invalidation: `Clôture confirmée sous ${bullInv}.`,
    },
    bearish: {
      confirmationConditions: [
        `Clôture confirmée M15/M5 sous ${bearTrigger} avec confirmation BOS/CHoCH baissière.`,
        'Alignement du momentum (MACD négatif et structure M5 cohérente).',
        'Absence d’annonce économique à fort impact dans la fenêtre de blackout.',
      ],
      triggerLevel: bearTrigger,
      triggerDescription: `Cassure franche + retest rejeté sous ${bearTrigger}.`,
      targets: [bearTp1, bearTp2],
      invalidation: `Clôture confirmée au-dessus de ${bearInv}.`,
    },
    neutral: {
      marketConditions: [
        `Tendance dominante actuelle : ${dominantTrend}.`,
        `Plage de surveillance ATR(14) = ${round(atr, 2)} autour de ${round(marketPrice, 2)}.`,
        nearestSup && nearestRes
          ? `Compression entre support ${nearestSup.priceLow}–${nearestSup.priceHigh} et résistance ${nearestRes.priceLow}–${nearestRes.priceHigh}.`
          : 'Attente de niveaux structurels multi-timeframes plus nets.',
      ],
      reasonsNoSignal: neutralReasons.slice(0, 6),
    },
  };
}
