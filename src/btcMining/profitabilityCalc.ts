export type ProfitabilityCurrency = 'USD' | 'EUR' | 'GBP' | 'DZD';

export interface AsicProfitabilityInput {
  hashrateThs: string;
  efficiencyJth: string;
  powerWatts: string;
  kwhPrice: string;
  currency: ProfitabilityCurrency;
  customFxPerUsd?: string;
  poolFeePct: string;
  poolBtcPerThDay: string;
  btcPriceUsd: number | null;
  btcPriceEur: number | null;
  btcPriceGbp: number | null;
  btcPriceStatus: 'LIVE' | 'DATA_DELAYED' | 'DATA_UNAVAILABLE';
}

export interface AsicProfitabilityResult {
  validPower: boolean;
  validRevenue: boolean;
  validationErrors: string[];
  validationWarnings: string[];
  autoDerivedNote: string | null;
  effectiveHashrateThs: number | null;
  effectiveEfficiencyJth: number | null;
  effectiveWatts: number | null;
  effectiveBtcPrice: number | null;
  priceCurrencyAvailable: boolean;
  dailyKwh: number | null;
  monthlyKwh: number | null;
  dailyPowerCost: number | null;
  monthlyPowerCost: number | null;
  grossBtcDay: number | null;
  feeBtcDay: number | null;
  netBtcDay: number | null;
  grossFiatDay: number | null;
  feeFiatDay: number | null;
  netFiatDay: number | null;
  netFiat30d: number | null;
  revenueUnavailableReason: string | null;
}

function parseOptionalPositive(raw: string): { present: boolean; value: number | null; invalid: boolean } {
  const s = (raw ?? '').trim().replace(',', '.');
  if (!s) return { present: false, value: null, invalid: false };
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return { present: true, value: null, invalid: true };
  return { present: true, value: n, invalid: false };
}

export function resolveBtcPriceForCurrency(input: {
  currency: ProfitabilityCurrency;
  btcPriceUsd: number | null;
  btcPriceEur: number | null;
  btcPriceGbp: number | null;
  btcPriceStatus: 'LIVE' | 'DATA_DELAYED' | 'DATA_UNAVAILABLE';
  customFxPerUsd?: string;
}): { price: number | null; available: boolean; reason: string | null } {
  if (input.btcPriceStatus === 'DATA_UNAVAILABLE') {
    return { price: null, available: false, reason: 'Prix BTC indisponible (DATA UNAVAILABLE).' };
  }
  if (input.currency === 'USD') {
    return input.btcPriceUsd && input.btcPriceUsd > 0
      ? { price: input.btcPriceUsd, available: true, reason: null }
      : { price: null, available: false, reason: 'Cours BTC/USD indisponible.' };
  }
  if (input.currency === 'EUR') {
    return input.btcPriceEur && input.btcPriceEur > 0
      ? { price: input.btcPriceEur, available: true, reason: null }
      : { price: null, available: false, reason: 'Cours BTC/EUR indisponible.' };
  }
  if (input.currency === 'GBP') {
    return input.btcPriceGbp && input.btcPriceGbp > 0
      ? { price: input.btcPriceGbp, available: true, reason: null }
      : { price: null, available: false, reason: 'Cours BTC/GBP indisponible.' };
  }
  // DZD: never invent a hardcoded exchange rate; require explicit user-entered FX rate per 1 USD
  const fx = parseOptionalPositive(input.customFxPerUsd ?? '');
  if (!fx.present || fx.invalid || !fx.value || fx.value <= 0) {
    return {
      price: null,
      available: false,
      reason: 'Saisissez le taux de change réel (DZD pour 1 USD) pour convertir en DZD.',
    };
  }
  if (!input.btcPriceUsd || input.btcPriceUsd <= 0) {
    return { price: null, available: false, reason: 'Cours BTC/USD de base indisponible.' };
  }
  return { price: input.btcPriceUsd * fx.value, available: true, reason: null };
}

export function computeAsicProfitability(input: AsicProfitabilityInput): AsicProfitabilityResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let autoDerivedNote: string | null = null;

  const ths = parseOptionalPositive(input.hashrateThs);
  const eff = parseOptionalPositive(input.efficiencyJth);
  const watts = parseOptionalPositive(input.powerWatts);
  const kwh = parseOptionalPositive(input.kwhPrice);
  const fee = parseOptionalPositive(input.poolFeePct);
  const yld = parseOptionalPositive(input.poolBtcPerThDay);

  if (ths.invalid) errors.push('Hashrate (TH/s) invalide : saisissez un nombre positif.');
  if (eff.invalid) errors.push('Efficacité (J/TH) invalide : saisissez un nombre positif.');
  if (watts.invalid) errors.push('Puissance (Watts) invalide : saisissez un nombre positif.');
  if (kwh.invalid) errors.push('Prix du kWh invalide : saisissez un nombre positif ou 0.');
  if (fee.invalid || (fee.value !== null && fee.value > 25)) {
    errors.push('Frais pool (%) invalides : plage autorisée 0% à 25%.');
  }
  if (yld.invalid) errors.push('Rendement pool (BTC/TH/j) invalide : saisissez un nombre positif.');

  const effectiveHashrateThs = ths.value && ths.value > 0 ? ths.value : null;
  let effectiveWatts: number | null = watts.value && watts.value > 0 ? watts.value : null;
  let effectiveEfficiencyJth: number | null = eff.value && eff.value > 0 ? eff.value : null;

  // Auto-derive missing power / efficiency units cleanly
  if (effectiveWatts === null && effectiveHashrateThs !== null && effectiveEfficiencyJth !== null) {
    effectiveWatts = effectiveHashrateThs * effectiveEfficiencyJth;
    autoDerivedNote = `Puissance calculée automatiquement : ${effectiveWatts.toFixed(0)} W (${effectiveHashrateThs} TH/s × ${effectiveEfficiencyJth} J/TH).`;
  } else if (effectiveEfficiencyJth === null && effectiveWatts !== null && effectiveHashrateThs !== null) {
    effectiveEfficiencyJth = effectiveWatts / effectiveHashrateThs;
    autoDerivedNote = `Efficacité calculée automatiquement : ${effectiveEfficiencyJth.toFixed(2)} J/TH (${effectiveWatts} W ÷ ${effectiveHashrateThs} TH/s).`;
  } else if (
    effectiveWatts !== null &&
    effectiveHashrateThs !== null &&
    effectiveEfficiencyJth !== null
  ) {
    const impliedWatts = effectiveHashrateThs * effectiveEfficiencyJth;
    const diffRatio = Math.abs(effectiveWatts - impliedWatts) / Math.max(effectiveWatts, impliedWatts);
    if (diffRatio > 0.15) {
      warnings.push(
        `Incohérence d’unités : ${effectiveWatts.toFixed(0)} W saisis vs ${impliedWatts.toFixed(0)} W théoriques (${effectiveHashrateThs} TH/s × ${effectiveEfficiencyJth} J/TH). Le calcul utilise la puissance mesurée (${effectiveWatts.toFixed(0)} W).`,
      );
    }
  }

  if (effectiveEfficiencyJth !== null && (effectiveEfficiencyJth < 10 || effectiveEfficiencyJth > 150)) {
    warnings.push(
      `Vérifiez l’unité J/TH (${effectiveEfficiencyJth.toFixed(1)} J/TH semble hors plage typique d’un ASIC moderne : ~15–100 J/TH).`,
    );
  }

  const priceResolved = resolveBtcPriceForCurrency({
    currency: input.currency,
    btcPriceUsd: input.btcPriceUsd,
    btcPriceEur: input.btcPriceEur,
    btcPriceGbp: input.btcPriceGbp,
    btcPriceStatus: input.btcPriceStatus,
    customFxPerUsd: input.customFxPerUsd,
  });

  const validPower = errors.length === 0 && effectiveWatts !== null && kwh.value !== null;
  const dailyKwh = effectiveWatts !== null ? (effectiveWatts * 24) / 1000 : null;
  const monthlyKwh = dailyKwh !== null ? dailyKwh * 30 : null;
  const dailyPowerCost = validPower && dailyKwh !== null && kwh.value !== null ? dailyKwh * kwh.value : null;
  const monthlyPowerCost = dailyPowerCost !== null ? dailyPowerCost * 30 : null;

  let revenueUnavailableReason: string | null = null;
  if (effectiveHashrateThs === null) {
    revenueUnavailableReason = 'Saisissez le hashrate réel de votre ASIC (TH/s).';
  } else if (yld.value === null || yld.value <= 0) {
    revenueUnavailableReason = 'Rendement réel du pool (BTC/TH/j) manquant — revenus non calculés.';
  } else if (!priceResolved.available || priceResolved.price === null) {
    revenueUnavailableReason = priceResolved.reason ?? 'Prix BTC indisponible.';
  }

  const validRevenue =
    errors.length === 0 &&
    effectiveHashrateThs !== null &&
    yld.value !== null &&
    yld.value > 0 &&
    priceResolved.available &&
    priceResolved.price !== null;

  const poolFeePct = fee.value !== null ? Math.min(25, Math.max(0, fee.value)) : 0;
  const grossBtcDay = validRevenue && effectiveHashrateThs !== null && yld.value !== null ? effectiveHashrateThs * yld.value : null;
  const feeBtcDay = grossBtcDay !== null ? grossBtcDay * (poolFeePct / 100) : null;
  const netBtcDay = grossBtcDay !== null && feeBtcDay !== null ? Math.max(0, grossBtcDay - feeBtcDay) : null;

  const grossFiatDay =
    grossBtcDay !== null && priceResolved.price !== null ? grossBtcDay * priceResolved.price : null;
  const feeFiatDay =
    feeBtcDay !== null && priceResolved.price !== null ? feeBtcDay * priceResolved.price : null;
  const netFiatDay =
    grossFiatDay !== null && feeFiatDay !== null
      ? grossFiatDay - feeFiatDay - (dailyPowerCost ?? 0)
      : null;
  const netFiat30d = netFiatDay !== null ? netFiatDay * 30 : null;

  return {
    validPower,
    validRevenue,
    validationErrors: errors,
    validationWarnings: warnings,
    autoDerivedNote,
    effectiveHashrateThs,
    effectiveEfficiencyJth,
    effectiveWatts,
    effectiveBtcPrice: priceResolved.price,
    priceCurrencyAvailable: priceResolved.available,
    dailyKwh,
    monthlyKwh,
    dailyPowerCost,
    monthlyPowerCost,
    grossBtcDay,
    feeBtcDay,
    netBtcDay,
    grossFiatDay,
    feeFiatDay,
    netFiatDay,
    netFiat30d,
    revenueUnavailableReason,
  };
}
