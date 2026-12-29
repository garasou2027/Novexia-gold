import {
  formatMarketTrendLabel,
  type SignalExplanation,
} from '../markets/signalConsistency.ts';
import { getLanguage } from '../i18n/index.ts';
import { el } from './dom.ts';

function trendColors(level: SignalExplanation['marketTrend']): string {
  switch (level) {
    case 'STRONG_BULLISH':
      return 'bg-[#10B981]/20 border-[#34D399]/60 text-[#34D399]';
    case 'BULLISH':
      return 'bg-[#10B981]/12 border-[#10B981]/40 text-[#6EE7B7]';
    case 'STRONG_BEARISH':
      return 'bg-[#EF4444]/20 border-[#F87171]/60 text-[#F87171]';
    case 'BEARISH':
      return 'bg-[#EF4444]/12 border-[#EF4444]/40 text-[#FCA5A5]';
    case 'NEUTRAL':
    default:
      return 'bg-[#D4AF37]/12 border-[#D4AF37]/40 text-[#F0D98A]';
  }
}

function signalColors(signal: SignalExplanation['tradingSignal']): string {
  switch (signal) {
    case 'BUY':
      return 'bg-[#10B981]/20 border-[#34D399]/60 text-[#34D399]';
    case 'SELL':
      return 'bg-[#EF4444]/20 border-[#F87171]/60 text-[#F87171]';
    case 'WAIT':
    default:
      return 'bg-[#F59E0B]/15 border-[#F59E0B]/50 text-[#FCD34D]';
  }
}

/**
 * Shared structured explanation card rendered directly below every BUY / SELL / WAIT
 * signal in BOTH XAUUSD (Twelve Data) and Cryptocurrency (Binance) modules.
 */
export function renderSignalExplanationCard(
  exp: SignalExplanation,
  options?: { symbol?: string; timeframe?: string; priceDecimals?: number },
): HTMLElement {
  const isFr = getLanguage() === 'fr';
  const wrap = el(
    'section',
    'rounded-2xl border border-[#D4AF37]/25 bg-[#0A0D14]/95 p-4 sm:p-5 space-y-4',
  );
  wrap.setAttribute('data-testid', 'signal-explanation-card');

  // Separated MARKET TREND vs TRADING SIGNAL header strip
  const header = el('div', 'flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/[0.08]');
  const badges = el('div', 'flex flex-wrap items-center gap-2');

  const trendLabel = isFr
    ? formatMarketTrendLabel(exp.marketTrend, 'fr')
    : formatMarketTrendLabel(exp.marketTrend, 'en');

  const trendPill = el(
    'div',
    `px-3 py-1 rounded-lg border text-[11px] font-mono font-bold tracking-wide ${trendColors(exp.marketTrend)}`,
  );
  trendPill.setAttribute('data-testid', 'separated-market-trend');
  trendPill.textContent = `${isFr ? 'TENDANCE' : 'MARKET TREND'}: ${trendLabel.toUpperCase()}`;

  const sigPill = el(
    'div',
    `px-3 py-1 rounded-lg border text-[11px] font-mono font-extrabold tracking-widest ${signalColors(exp.tradingSignal)}`,
  );
  sigPill.setAttribute('data-testid', 'separated-trading-signal');
  sigPill.textContent = `${isFr ? 'SIGNAL' : 'TRADING SIGNAL'}: ${exp.tradingSignal}`;

  badges.append(trendPill, sigPill);
  header.append(
    el(
      'div',
      'text-[11px] font-mono uppercase tracking-[0.16em] text-[#F0D98A] font-semibold',
      isFr ? 'Explication & Validation du Signal' : 'Signal Consistency & Explanation',
    ),
    badges,
  );
  wrap.append(header);

  // Prominent Countertrend Warning Banner when active
  if (exp.isCountertrend && exp.countertrendLabel) {
    const ctBanner = el(
      'div',
      'rounded-xl border border-[#F59E0B]/60 bg-[#F59E0B]/12 px-4 py-3 space-y-1',
    );
    ctBanner.setAttribute('data-testid', 'countertrend-banner');
    ctBanner.append(
      el('div', 'text-xs font-mono font-extrabold tracking-wide text-[#FCD34D]', `⚠ ${exp.countertrendLabel}`),
      el(
        'p',
        'text-xs text-[#FDE68A]/90 leading-relaxed',
        exp.countertrendReason ??
          'Validated short-term countertrend setup detected against the prevailing higher-timeframe trend.',
      ),
    );
    wrap.append(ctBanner);
  }

  // Main Summary (Why BUY / SELL / WAIT)
  const summaryBox = el('div', 'rounded-xl border border-white/[0.08] bg-[#11161F]/70 p-3.5');
  summaryBox.append(
    el(
      'div',
      'text-[10px] font-mono uppercase tracking-wider text-[#94A3B8] mb-1',
      isFr
        ? `Pourquoi ${exp.tradingSignal} (${options?.symbol ?? ''}${options?.timeframe ? ` · ${options.timeframe}` : ''})`
        : `Why ${exp.tradingSignal} (${options?.symbol ?? ''}${options?.timeframe ? ` · ${options.timeframe}` : ''})`,
    ),
    el('p', 'text-xs sm:text-sm text-[#E2E8F0] leading-relaxed', exp.summary),
  );
  wrap.append(summaryBox);

  // Confirmations vs Contradictions 2-column grid
  const cols = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-3 text-xs');

  const confBox = el('div', 'rounded-xl border border-[#10B981]/25 bg-[#071612]/60 p-3.5 space-y-1.5');
  confBox.append(
    el(
      'div',
      'text-[10px] font-mono uppercase tracking-wider font-semibold text-[#34D399]',
      isFr ? 'Éléments qui confirment' : 'Confirming factors',
    ),
  );
  if (exp.confirmations.length === 0) {
    confBox.append(el('p', 'text-[#94A3B8] text-[11px]', isFr ? 'Aucune confirmation suffisante.' : 'No sufficient confirmations yet.'));
  } else {
    const ul = el('ul', 'space-y-1 text-[#CBD5E1] text-[11px] leading-snug');
    for (const c of exp.confirmations) ul.append(el('li', '', `✓ ${c}`));
    confBox.append(ul);
  }

  const contraBox = el('div', 'rounded-xl border border-[#F59E0B]/25 bg-[#17120A]/60 p-3.5 space-y-1.5');
  contraBox.append(
    el(
      'div',
      'text-[10px] font-mono uppercase tracking-wider font-semibold text-[#FCD34D]',
      isFr ? 'Contradictions & risques' : 'Contradicting factors & risks',
    ),
  );
  if (exp.contradictions.length === 0) {
    contraBox.append(el('p', 'text-[#94A3B8] text-[11px]', isFr ? 'Aucune contradiction majeure détectée.' : 'No major contradictions detected.'));
  } else {
    const ul = el('ul', 'space-y-1 text-[#FDE68A]/90 text-[11px] leading-snug');
    for (const c of exp.contradictions) ul.append(el('li', '', `⚠ ${c}`));
    contraBox.append(ul);
  }

  cols.append(confBox, contraBox);
  wrap.append(cols);

  // Invalidation + Economic Event + Freshness metadata strip
  const metaGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px]');
  const makeMeta = (title: string, body: string, colorCls: string) => {
    const b = el('div', 'rounded-xl border border-white/[0.08] bg-[#11161F]/60 p-3');
    b.append(
      el('div', `text-[10px] font-mono uppercase tracking-wider font-semibold mb-1 ${colorCls}`, title),
      el('div', 'text-[#CBD5E1] leading-snug break-words', body),
    );
    return b;
  };

  const dec = options?.priceDecimals ?? 2;
  const invValue =
    exp.invalidationLevel !== null && Number.isFinite(exp.invalidationLevel)
      ? `${exp.invalidationLevel.toFixed(dec)}${exp.invalidationText ? ` — ${exp.invalidationText}` : ''}`
      : (exp.invalidationText ?? (isFr ? 'Aucun niveau d’ordre actif (WAIT).' : 'No active trade invalidation level (WAIT).'));

  metaGrid.append(
    makeMeta(
      isFr ? 'Niveau d’invalidation' : 'Invalidation level',
      invValue,
      'text-[#F87171]',
    ),
    makeMeta(
      isFr ? 'Événement économique' : 'Economic news risk',
      exp.economicEventNote ?? (isFr ? 'Non applicable (marché Spot Crypto 24/7).' : 'Not applicable (24/7 Crypto Spot market).'),
      'text-[#7DD3FC]',
    ),
    makeMeta(
      isFr ? 'Fraîcheur des données' : 'Market data freshness',
      `${exp.dataFreshnessNote}${exp.livePriceValidated ? ' · Live price OK' : ' · Unverified live price'}`,
      exp.livePriceValidated ? 'text-[#34D399]' : 'text-[#FCD34D]',
    ),
  );
  wrap.append(metaGrid);

  // Detected MTF patterns (BOS, CHoCH, Divergence, Exhaustion, Sweep, False Breakout, S/R)
  if (exp.detectedPatterns.length > 0) {
    const patWrap = el('div', 'pt-2 border-t border-white/[0.06] space-y-1.5');
    patWrap.append(
      el(
        'div',
        'text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]',
        isFr ? 'Signaux structurels & divergences détectés' : 'Detected structure & momentum patterns',
      ),
    );
    const chips = el('div', 'flex flex-wrap gap-1.5');
    for (const p of exp.detectedPatterns.slice(0, 8)) {
      const cls =
        p.severity === 'CONFIRMED'
          ? 'border-[#34D399]/40 bg-[#10B981]/10 text-[#6EE7B7]'
          : p.severity === 'WARNING'
            ? 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]'
            : 'border-white/[0.12] bg-white/[0.04] text-[#CBD5E1]';
      const chip = el('span', `px-2 py-0.5 rounded border text-[10px] font-mono ${cls}`, `${p.timeframe}: ${p.kind.replace(/_/g, ' ')}`);
      chip.title = p.detail;
      chips.append(chip);
    }
    patWrap.append(chips);
    wrap.append(patWrap);
  }

  return wrap;
}
