import type { FeedStatus, Timeframe } from '../xauusd/types.ts';
import type { AnalysisProgressStep, XauusdAnalysisResult } from '../xauusd/analysisTypes.ts';
import type { WatchEvaluation } from '../xauusd/liveSync.ts';
import {
  formatMarketTrendLabel,
  isSnapshotMatchingContext,
  trendLevelToStance,
  type MarketTrendLevel,
} from '../markets/signalConsistency.ts';
import { el } from './dom.ts';
import { renderSignalExplanationCard } from './signalExplanationCard.ts';
import { createTriIndicatorOrb } from './signalOrb.ts';

function fmt(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const FIFTEEN_ANALYSIS_STEPS: readonly AnalysisProgressStep[] = [
  { step: 1, id: 'MARKET_CONNECT', label: 'Connexion aux données du marché', status: 'pending', detail: 'En attente de lancement.' },
  { step: 2, id: 'PRICE_CHECK', label: 'Vérification du prix XAUUSD', status: 'pending', detail: 'En attente de lancement.' },
  { step: 3, id: 'TREND_D1', label: 'Analyse de la tendance D1', status: 'pending', detail: 'En attente de lancement.' },
  { step: 4, id: 'TREND_H4', label: 'Analyse de la tendance H4', status: 'pending', detail: 'En attente de lancement.' },
  { step: 5, id: 'ANALYSIS_H1', label: 'Analyse H1', status: 'pending', detail: 'En attente de lancement.' },
  { step: 6, id: 'ANALYSIS_M15', label: 'Analyse M15', status: 'pending', detail: 'En attente de lancement.' },
  { step: 7, id: 'ANALYSIS_M5', label: 'Analyse M5', status: 'pending', detail: 'En attente de lancement.' },
  { step: 8, id: 'INDICATORS', label: 'Calcul des indicateurs', status: 'pending', detail: 'En attente de lancement.' },
  { step: 9, id: 'SUPPORT_RESISTANCE', label: 'Détection des supports et résistances', status: 'pending', detail: 'En attente de lancement.' },
  { step: 10, id: 'MARKET_STRUCTURE', label: 'Analyse de la structure du marché', status: 'pending', detail: 'En attente de lancement.' },
  { step: 11, id: 'LIQUIDITY_ZONES', label: 'Détection des zones de liquidité', status: 'pending', detail: 'En attente de lancement.' },
  { step: 12, id: 'NEWS', label: 'Analyse des actualités économiques', status: 'pending', detail: 'En attente de lancement.' },
  { step: 13, id: 'RISK_CALC', label: 'Calcul du risque', status: 'pending', detail: 'En attente de lancement.' },
  { step: 14, id: 'CONTRADICTIONS', label: 'Vérification des contradictions', status: 'pending', detail: 'En attente de lancement.' },
  { step: 15, id: 'AI_VALIDATION', label: 'Validation finale par l’IA', status: 'pending', detail: 'En attente de lancement.' },
];

export function renderSignalGeneratorView(options: {
  timeframe: Timeframe;
  feedStatus: FeedStatus;
  livePrice: number | null;
  lastTickSourceUtc: string | null;
  lastTickReceivedUtc: string | null;
  wsState: 'inactive' | 'connecting' | 'connected' | 'error';
  wsLastError?: string | null;
  quotaCooldownSec?: number;
  quotaUsed?: number;
  quotaMax?: number;
  candlesCount?: number;
  dataDiagnosticMessage?: string | null;
  cooldownSec?: number;
  analyzing: boolean;
  steps: AnalysisProgressStep[];
  analysis: XauusdAnalysisResult | null;
  watchEval: WatchEvaluation | null;
  includeAi: boolean;
  signalExpired: boolean;
  onToggleAi: (checked: boolean) => void;
  onGenerate: () => void;
  onRetry?: () => void;
  onOpenChart: () => void;
  onChangeTimeframe: (tf: Timeframe) => void;
}): HTMLElement {
  const wrap = el('div', 'space-y-6');
  const feedUnconfigured = options.feedStatus === 'DATA FEED NOT CONFIGURED';
  const feedBlocked =
    options.feedStatus === 'STALE' ||
    options.feedStatus === 'ERROR' ||
    feedUnconfigured;
  const cooldownSec = Math.max(0, Math.ceil(options.cooldownSec ?? 0));

  const completedSteps = options.steps.filter((s) => s.status === 'done' || s.status === 'blocked' || s.status === 'error').length;
  const pct = options.analyzing
    ? Math.max(4, Math.round((completedSteps / 15) * 100))
    : options.analysis
      ? 100
      : 0;

  // ── Giant Animated Centerpiece: CRYPTOSCAN IA SIGNAL TRADING GENERATOR ────────
  const hero = el(
    'section',
    'relative overflow-hidden rounded-2xl bg-[#11161F] border border-[#D4AF37]/25 novexia-glow-gold p-5 sm:p-8',
  );
  // Subtle corner radial aura
  const aura = el(
    'div',
    'pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[520px] h-[260px] rounded-full bg-[#D4AF37]/[0.07] blur-3xl',
  );
  hero.appendChild(aura);

  const heroInner = el('div', 'relative z-10 flex flex-col items-center text-center max-w-4xl mx-auto');

  const eyebrow = el(
    'div',
    'inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.2em] text-[#F0D98A] mb-3',
  );
  const eyebrowText =
    options.wsState === 'connecting'
      ? `XAUUSD · RECONNECTING · WS CONNECTING`
      : options.feedStatus === 'LIVE'
        ? `XAUUSD · LIVE · WS ${options.wsState.toUpperCase()}`
        : options.feedStatus === 'DATA DELAYED'
          ? `XAUUSD · DATA DELAYED · WS ${options.wsState.toUpperCase()}`
          : `XAUUSD · CONNECTION ERROR · WS ${options.wsState.toUpperCase()}`;
  const liveDotColor =
    options.wsState === 'connecting'
      ? 'bg-[#38BDF8]'
      : options.feedStatus === 'LIVE'
        ? 'bg-[#10B981]'
        : options.feedStatus === 'DATA DELAYED'
          ? 'bg-[#F59E0B]'
          : 'bg-[#EF4444]';
  const dotEl = el('span', `w-2 h-2 rounded-full ${liveDotColor} ${options.feedStatus === 'LIVE' && options.wsState === 'connected' ? 'animate-pulse' : ''}`);
  dotEl.setAttribute('data-gold-live-dot', '1');
  const labelEl = el('span', '', eyebrowText);
  labelEl.setAttribute('data-gold-live-label', '1');
  eyebrow.append(dotEl, labelEl);

  heroInner.append(
    eyebrow,
    el(
      'h1',
      'font-[Manrope] text-2xl sm:text-4xl font-extrabold tracking-tight text-[#E6E9EF]',
      'CRYPTOSCAN IA SIGNAL TRADING GENERATOR',
    ),
    el(
      'p',
      'mt-2 text-xs sm:text-sm text-[#98A2B3] max-w-2xl',
      'Pipeline quantitatif déterministe en 15 étapes réelles. Exclusivement 3 états : BUY, SELL ou PATIENTER. Analyse uniquement — exécution manuelle sur votre courtier.',
    ),
  );

  // Luminous Rotating Orbital AI Radar Scanner
  const radarWrap = el('div', 'relative my-7 w-48 h-48 sm:w-56 sm:h-56 flex items-center justify-center');
  radarWrap.appendChild(
    el(
      'div',
      `absolute inset-[-12px] rounded-full blur-2xl pointer-events-none ${
        options.analyzing
          ? 'bg-[#D4AF37]/30'
          : options.analysis?.direction === 'BUY'
            ? 'bg-[#10B981]/25'
            : options.analysis?.direction === 'SELL'
              ? 'bg-[#EF4444]/25'
              : 'bg-[#D4AF37]/15'
      }`,
    ),
  );
  if (options.analyzing) {
    radarWrap.append(
      el('div', 'absolute inset-0 rounded-full border-2 border-[#F0D98A]/55 novexia-pulse-ring'),
      el('div', 'absolute inset-0 rounded-full border border-[#38BDF8]/45 novexia-pulse-ring-delayed'),
    );
  }
  const orbitRing = el('div', 'absolute inset-2 rounded-full border border-dashed border-[#D4AF37]/45 novexia-orbit-reverse');
  orbitRing.append(
    el('span', 'absolute -top-1 left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-[#F0D98A] shadow-[0_0_12px_#F0D98A]'),
    el('span', 'absolute -bottom-1 left-1/2 -translate-x-1/2 w-2 h-2 rounded-full bg-[#38BDF8] shadow-[0_0_10px_#38BDF8]'),
  );
  radarWrap.append(
    el('div', 'absolute inset-0 rounded-full border border-[#D4AF37]/25'),
    orbitRing,
    el('div', 'absolute inset-5 rounded-full border border-[#D4AF37]/35'),
    el('div', 'absolute inset-10 rounded-full border border-white/[0.12]'),
    el(
      'div',
      `absolute inset-1 rounded-full ${options.analyzing ? 'novexia-radar-sweep' : 'novexia-radar-sweep-idle'}`,
    ),
  );

  // Center luminous numeric core — strictly synced to matching timeframe snapshot
  const matchingAnalysis =
    options.analysis &&
    isSnapshotMatchingContext({
      snapshotTimeframe: options.analysis.timeframe,
      activeTimeframe: options.timeframe,
    })
      ? options.analysis
      : null;

  const core = el(
    'div',
    `relative z-10 w-28 h-28 sm:w-32 sm:h-32 rounded-full bg-gradient-to-b from-[#131926] to-[#080B12] border flex flex-col items-center justify-center novexia-core-luminous ${
      matchingAnalysis?.direction === 'BUY'
        ? 'border-[#34D399]/75'
        : matchingAnalysis?.direction === 'SELL'
          ? 'border-[#F87171]/75'
          : 'border-[#F0D98A]/65'
    }`,
  );
  const verdict = matchingAnalysis?.direction;
  const coreLabel = options.analyzing
    ? `${pct}%`
    : verdict === 'BUY'
      ? 'BUY'
      : verdict === 'SELL'
        ? 'SELL'
        : verdict === 'NO TRADE'
          ? 'WAIT'
          : 'READY';
  const coreColor = options.analyzing
    ? 'text-[#F0D98A]'
    : verdict === 'BUY'
      ? 'text-[#10B981]'
      : verdict === 'SELL'
        ? 'text-[#EF4444]'
        : verdict === 'NO TRADE'
          ? 'text-[#F59E0B]'
          : 'text-[#E6E9EF]';
  const corePriceEl = el(
    'span',
    'font-mono text-xs tabular-nums text-[#E6E9EF] mt-0.5',
    options.livePrice !== null ? fmt(options.livePrice) : '—',
  );
  corePriceEl.setAttribute('data-gold-live-price', '1');
  core.append(
    el('span', `font-[Manrope] text-lg sm:text-xl font-extrabold tracking-tight ${coreColor}`, coreLabel),
    corePriceEl,
    el('span', 'text-[10px] font-mono text-[#6E788A] mt-0.5', options.timeframe),
  );
  radarWrap.appendChild(core);
  // Orb wings reflect MARKET TREND (NOT trade signal!) to eliminate contradictory green/red confusion.
  const trendLevel: MarketTrendLevel =
    matchingAnalysis?.market_trend ??
    (matchingAnalysis?.trend_analysis.dominant === 'BULLISH'
      ? 'BULLISH'
      : matchingAnalysis?.trend_analysis.dominant === 'BEARISH'
        ? 'BEARISH'
        : 'NEUTRAL');
  const orbStance = trendLevelToStance(trendLevel);
  heroInner.appendChild(
    createTriIndicatorOrb({
      stance: orbStance,
      trendHeaderLabel: formatMarketTrendLabel(trendLevel, 'en'),
      symbol: 'XAUUSD',
      loading: options.analyzing,
      existingCore: radarWrap,
    }),
  );

  // Timeframe selector pill row inside Generator (clearly labeled vs confirmation TF)
  const tfRow = el('div', 'flex flex-wrap items-center justify-center gap-1.5 mb-5');
  tfRow.appendChild(el('span', 'text-[11px] text-[#6E788A] mr-1', 'TF analysé :'));
  const tfs: Timeframe[] = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
  for (const tf of tfs) {
    const b = el(
      'button',
      tf === options.timeframe
        ? 'px-2.5 py-1 text-xs font-mono font-semibold rounded bg-[#D4AF37] text-[#0B0E14] cursor-pointer'
        : 'px-2.5 py-1 text-xs font-mono rounded bg-[#0B0E14] border border-white/[0.1] text-[#98A2B3] hover:text-[#E6E9EF] cursor-pointer',
      tf,
    );
    b.type = 'button';
    b.addEventListener('click', () => options.onChangeTimeframe(tf));
    tfRow.appendChild(b);
  }
  heroInner.appendChild(tfRow);

  // Primary Action Row
  const actionRow = el('div', 'flex flex-wrap items-center justify-center gap-3 w-full');

  const aiLbl = el('label', 'flex items-center gap-2 text-xs text-[#98A2B3] cursor-pointer px-2');
  const aiCb = document.createElement('input');
  aiCb.type = 'checkbox';
  aiCb.checked = options.includeAi;
  aiCb.className = 'accent-[#D4AF37]';
  aiCb.addEventListener('change', () => options.onToggleAi(aiCb.checked));
  aiLbl.append(aiCb, el('span', '', 'Validation IA Gemini'));

  const genBtnLabel = options.analyzing
    ? 'ANALYSE EN COURS…'
    : cooldownSec > 0
      ? `PATIENTEZ ${cooldownSec}s…`
      : 'GÉNÉRER UN SIGNAL';
  const genBtn = el(
    'button',
    'px-7 py-3.5 text-sm sm:text-base font-extrabold tracking-wide rounded-xl bg-[#D4AF37] text-[#0B0E14] hover:bg-[#E5C65C] active:scale-[0.98] transition disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shadow-lg shadow-[#D4AF37]/20',
    genBtnLabel,
  );
  genBtn.type = 'button';
  genBtn.setAttribute('data-generate-btn', 'primary');
  // Allow clicking even during brief WS reconnects (server validates real OHLC/quote safely)
  genBtn.disabled = options.analyzing || feedUnconfigured || cooldownSec > 0;
  genBtn.addEventListener('click', options.onGenerate);

  const chartBtn = el(
    'button',
    'px-4 py-3 text-xs sm:text-sm font-semibold rounded-xl border border-white/[0.14] text-[#E6E9EF] hover:border-[#D4AF37]/50 hover:text-[#F0D98A] transition cursor-pointer',
    'Graphique LIVE →',
  );
  chartBtn.type = 'button';
  chartBtn.addEventListener('click', options.onOpenChart);

  actionRow.append(aiLbl, genBtn, chartBtn);
  heroInner.appendChild(actionRow);

  const analysisDataFailed =
    options.analysis?.data_status === 'ERROR' ||
    options.analysis?.data_status === 'DATA FEED NOT CONFIGURED';

  if (feedBlocked || analysisDataFailed) {
    const diagBanner = el(
      'div',
      'mt-4 w-full max-w-2xl px-4 py-3.5 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/40 text-left space-y-2',
    );
    const diagHead = el('div', 'flex flex-wrap items-center justify-between gap-3');
    diagHead.appendChild(
      el(
        'div',
        'font-[Manrope] text-sm font-extrabold tracking-wide text-[#FCA5A5]',
        'DONNÉES INDISPONIBLES — RÉESSAYER',
      ),
    );
    if (options.onRetry) {
      const retryBtn = el(
        'button',
        'px-3.5 py-1.5 text-xs font-bold rounded-lg bg-[#EF4444]/20 border border-[#EF4444]/50 text-[#FEE2E2] hover:bg-[#EF4444]/35 transition cursor-pointer',
        'Réessayer',
      );
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', options.onRetry);
      diagHead.appendChild(retryBtn);
    }
    diagBanner.appendChild(diagHead);

    const detailParts: string[] = [`Flux: ${options.feedStatus}`, `WS: ${options.wsState.toUpperCase()}`];
    if (typeof options.candlesCount === 'number') {
      detailParts.push(`Bougies ${options.timeframe}: ${options.candlesCount}`);
    }
    if (options.quotaCooldownSec && options.quotaCooldownSec > 0) {
      detailParts.push(`Pause quota Twelve Data: ${options.quotaCooldownSec}s`);
    } else if (typeof options.quotaUsed === 'number' && typeof options.quotaMax === 'number') {
      detailParts.push(`Quota: ${options.quotaUsed}/${options.quotaMax} crédits/min`);
    }
    const reasonText =
      options.dataDiagnosticMessage ||
      options.wsLastError ||
      'Aucune donnée réelle valide reçue. Aucun signal ne sera inventé.';
    diagBanner.append(
      el('div', 'text-xs text-[#FCA5A5]/90 leading-snug', reasonText),
      el('div', 'text-[11px] font-mono text-[#FCA5A5]/75', detailParts.join(' · ')),
    );
    heroInner.appendChild(diagBanner);
  }

  // Live Progress Bar
  const progWrap = el('div', 'w-full mt-6 space-y-1.5');
  const progMeta = el('div', 'flex items-center justify-between text-[11px] font-mono text-[#98A2B3]');
  progMeta.append(
    el('span', '', options.analyzing ? `Analyse en cours… (${completedSteps}/15 étapes)` : `Progression du pipeline (${completedSteps}/15)`),
    el('span', 'text-[#F0D98A] tabular-nums', `${pct}%`),
  );
  const progTrack = el('div', 'w-full h-2.5 rounded-full bg-[#0B0E14] overflow-hidden border border-[#D4AF37]/25 shadow-inner');
  const progFill = el(
    'div',
    `h-full rounded-full transition-all duration-300 ${
      options.analyzing || pct > 0
        ? 'novexia-shimmer-bar shadow-[0_0_16px_rgba(240,217,138,0.65)]'
        : 'bg-[#D4AF37]/40'
    }`,
  );
  progFill.style.width = `${pct}%`;
  progTrack.appendChild(progFill);
  progWrap.append(progMeta, progTrack);
  heroInner.appendChild(progWrap);

  hero.appendChild(heroInner);
  wrap.appendChild(hero);

  // ── Part C: Three Exclusive Result Cards (BUY / SELL / WAIT) + Full Explanation ──
  if (matchingAnalysis) {
    const a = matchingAnalysis;
    if (a.direction === 'BUY' || a.direction === 'SELL') {
      wrap.appendChild(renderDirectionalCard(a, options.signalExpired, options.onOpenChart));
    } else {
      wrap.appendChild(
        renderWaitCard(
          a,
          options.watchEval,
          options.analyzing,
          feedUnconfigured,
          cooldownSec,
          options.onGenerate,
          options.onRetry,
          options.onOpenChart,
        ),
      );
    }
    if (a.signal_explanation) {
      wrap.appendChild(
        renderSignalExplanationCard(a.signal_explanation, {
          symbol: a.market_symbol || 'XAUUSD',
          timeframe: a.timeframe,
          priceDecimals: 2,
        }),
      );
    }
  } else if (options.analysis && options.analysis.timeframe !== options.timeframe) {
    const notice = el(
      'div',
      'rounded-xl border border-[#F59E0B]/40 bg-[#17120A]/80 px-4 py-3 text-xs text-[#FCD34D] font-mono',
      `Snapshot précédent ignoré : l’analyse affichée concernait ${options.analysis.timeframe} et non ${options.timeframe}. Lancez une nouvelle analyse pour ${options.timeframe}.`,
    );
    wrap.appendChild(notice);
  }

  // ── Part B: 15 Real Animated Backend Analysis Steps ────────────────
  const stepsCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-xl p-5');
  const stepsHead = el('div', 'flex flex-wrap items-center justify-between gap-2 mb-4');
  stepsHead.append(
    el('h2', 'font-[Manrope] text-sm font-bold text-[#E6E9EF]', 'Étapes réelles d’analyse (15 vérifications backend)'),
    el(
      'span',
      'text-[11px] font-mono text-[#6E788A]',
      options.lastTickReceivedUtc ? `Dernier tick reçu : ${options.lastTickReceivedUtc}` : 'En attente de tick live',
    ),
  );
  stepsCard.appendChild(stepsHead);

  const stepsList = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-2.5');
  const stepSource = options.steps.length === 15 ? options.steps : FIFTEEN_ANALYSIS_STEPS;
  for (const s of stepSource) {
    const cls =
      s.status === 'done'
        ? 'border-[#10B981]/35 bg-[#10B981]/[0.06]'
        : s.status === 'running'
          ? 'border-[#D4AF37]/60 bg-[#D4AF37]/[0.09] animate-pulse'
          : s.status === 'error'
            ? 'border-[#EF4444]/50 bg-[#EF4444]/[0.1]'
            : s.status === 'blocked'
              ? 'border-[#F59E0B]/40 bg-[#F59E0B]/[0.08]'
              : 'border-white/[0.07] bg-[#0B0E14]';
    const icon =
      s.status === 'done'
        ? '✓'
        : s.status === 'running'
          ? '◉'
          : s.status === 'error'
            ? '✕'
            : s.status === 'blocked'
              ? '!'
              : '○';
    const badgeCls =
      s.status === 'done'
        ? 'text-[#10B981]'
        : s.status === 'running'
          ? 'text-[#F0D98A]'
          : s.status === 'error'
            ? 'text-[#EF4444]'
            : s.status === 'blocked'
              ? 'text-[#F59E0B]'
              : 'text-[#6E788A]';

    const row = el('div', `rounded-lg border p-3 transition-all ${cls}`);
    const top = el('div', 'flex items-center justify-between gap-2 text-[11px] font-mono');
    top.append(
      el('span', badgeCls, `${s.step}. ${icon}`),
      el('span', `uppercase font-semibold ${badgeCls}`, s.status),
    );
    row.append(
      top,
      el('div', 'text-xs font-semibold text-[#E6E9EF] mt-1 leading-snug', s.label),
      el('div', 'text-[11px] text-[#98A2B3] mt-0.5 leading-snug break-words', s.detail),
    );
    stepsList.appendChild(row);
  }
  stepsCard.appendChild(stepsList);
  wrap.appendChild(stepsCard);

  return wrap;
}

function renderDirectionalCard(
  a: XauusdAnalysisResult,
  expired: boolean,
  onOpenChart: () => void,
): HTMLElement {
  const isBuy = a.direction === 'BUY';
  const accent = isBuy ? '#10B981' : '#EF4444';
  const card = el(
    'section',
    `novexia-confirm-card rounded-2xl p-6 border ${
      isBuy
        ? 'bg-[#0B1915] border-[#10B981]/45 novexia-glow-buy'
        : 'bg-[#1A0D10] border-[#EF4444]/45 novexia-glow-sell'
    }`,
  );

  const head = el('div', 'flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-white/[0.1]');
  const titleBox = el('div', '');
  const titleText =
    a.is_countertrend && a.countertrend_label
      ? a.countertrend_label
      : isBuy
        ? 'BUY — SIGNAL HAUSSIER'
        : 'SELL — SIGNAL BAISSIER';
  titleBox.append(
    el(
      'div',
      'text-[11px] font-mono uppercase tracking-widest text-[#98A2B3]',
      `${expired ? 'SIGNAL EXPIRÉ' : 'SIGNAL ACTIF'} · XAUUSD · ${a.setup_type}${a.market_trend_label ? ` · TREND: ${a.market_trend_label.toUpperCase()}` : ''}`,
    ),
    el(
      'h2',
      `font-[Manrope] text-2xl sm:text-3xl font-extrabold mt-1 ${
        a.is_countertrend ? 'text-[#FCD34D]' : isBuy ? 'text-[#34D399]' : 'text-[#F87171]'
      }`,
      titleText,
    ),
    el(
      'div',
      'text-xs font-mono text-[#98A2B3] mt-1',
      `Last closed candle: ${a.last_completed_candle_utc ?? a.market_timestamp ?? '—'} · Analyzed: ${a.analysis_timestamp_utc ?? a.market_timestamp_algiers ?? '—'} · Validité : ${a.expiry ?? '—'}`,
    ),
  );

  const scoreBox = el('div', 'text-right');
  scoreBox.append(
    el('div', 'text-[11px] text-[#98A2B3]', 'Score de confluence (cohérence)'),
    el('div', 'font-mono text-3xl font-extrabold text-[#F0D98A] tabular-nums', `${a.confluence_score.total}/100`),
    el('div', 'text-[11px] font-mono text-[#98A2B3]', `TF confirmation : ${a.timeframe}`),
  );
  head.append(titleBox, scoreBox);
  card.appendChild(head);

  const grid = el('div', 'grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 my-5 text-xs');
  const kpis: Array<[string, string, string]> = [
    ['Prix actuel', fmt(a.market_price), 'text-[#F0D98A]'],
    ['Zone d’entrée', a.entry_zone ? `${a.entry_zone.low.toFixed(2)}–${a.entry_zone.high.toFixed(2)}` : '—', 'text-[#E6E9EF]'],
    ['Prix d’entrée', fmt(a.entry_price_indicative), 'text-[#F0D98A]'],
    ['Stop Loss', fmt(a.stop_loss), 'text-[#F87171]'],
    ['Take Profit 1', fmt(a.take_profit_1), 'text-[#34D399]'],
    ['Take Profit 2', fmt(a.take_profit_2), 'text-[#34D399]'],
    ['Take Profit 3', fmt(a.take_profit_3), 'text-[#34D399]'],
    ['Risk / Reward', a.risk_reward?.tp2 !== null && a.risk_reward?.tp2 !== undefined ? `1 : ${a.risk_reward.tp2}` : '—', 'text-[#F0D98A]'],
  ];
  for (const [label, val, color] of kpis) {
    const cell = el('div', 'rounded-lg bg-[#0B0E14]/80 border border-white/[0.08] p-3');
    cell.append(
      el('div', 'text-[10px] uppercase text-[#6E788A]', label),
      el('div', `font-mono text-sm font-bold tabular-nums mt-1 ${color}`, val),
    );
    grid.appendChild(cell);
  }
  card.appendChild(grid);

  const detailGrid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs');
  const left = el('div', 'space-y-3');
  left.append(
    makeInfoBox('Condition de déclenchement', a.entry_trigger ?? '—', accent),
    makeInfoBox('Invalidation du scénario', a.invalidation ?? '—', '#F59E0B'),
  );
  const right = el('div', 'rounded-lg bg-[#0B0E14]/75 border border-white/[0.08] p-4 space-y-2');
  right.appendChild(el('div', 'text-[11px] font-semibold uppercase tracking-wide text-[#E6E9EF]', 'Justification détaillée'));
  const ul = el('ul', 'space-y-1 text-[#CBD5E1]');
  for (const ev of a.evidence) ul.appendChild(el('li', '', `• ${ev}`));
  for (const co of a.contradictions) ul.appendChild(el('li', 'text-[#FCD34D]', `⚠ ${co}`));
  right.appendChild(ul);
  detailGrid.append(left, right);
  card.appendChild(detailGrid);

  const foot = el('div', 'mt-4 pt-3 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#98A2B3]');
  foot.append(el('span', '', 'Scénario conditionnel — indice de cohérence, pas une probabilité de gain. Exécution manuelle uniquement.'));
  const btn = el(
    'button',
    'px-3.5 py-1.5 rounded-md bg-white/[0.08] text-[#F0D98A] font-semibold hover:bg-white/[0.14] cursor-pointer',
    'Voir Entrée / SL / TP sur le graphique →',
  );
  btn.type = 'button';
  btn.addEventListener('click', onOpenChart);
  foot.appendChild(btn);
  card.appendChild(foot);
  return card;
}

function renderWaitCard(
  a: XauusdAnalysisResult,
  watchEval: WatchEvaluation | null,
  analyzing: boolean,
  feedUnconfigured: boolean,
  cooldownSec: number,
  onGenerate: () => void,
  onRetry: (() => void) | undefined,
  onOpenChart: () => void,
): HTMLElement {
  const wp = a.wait_plan;
  const isDataError = a.data_status === 'ERROR' || a.data_status === 'DATA FEED NOT CONFIGURED';
  const card = el(
    'section',
    `novexia-confirm-card rounded-2xl p-6 border ${
      isDataError ? 'border-[#EF4444]/45 bg-[#191013]' : 'border-[#F59E0B]/40 bg-[#17140D]'
    }`,
  );

  const head = el('div', 'flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-white/[0.1]');
  const titleBox = el('div', '');
  titleBox.append(
    el(
      'div',
      `text-[11px] font-mono uppercase tracking-widest ${isDataError ? 'text-[#FCA5A5]' : 'text-[#FCD34D]'}`,
      `XAUUSD · ${isDataError ? a.data_status : a.setup_type}`,
    ),
    el(
      'h2',
      `font-[Manrope] text-2xl sm:text-3xl font-extrabold mt-1 ${isDataError ? 'text-[#F87171]' : 'text-[#F59E0B]'}`,
      isDataError
        ? 'DONNÉES INDISPONIBLES — RÉESSAYER'
        : 'PATIENTER — AUCUNE ENTRÉE POUR LE MOMENT',
    ),
    el(
      'div',
      'text-xs font-mono text-[#98A2B3] mt-1',
      `Analyse : ${wp?.generatedAtAlgiers ?? a.market_timestamp_algiers ?? '—'} · Confluence : ${a.confluence_score.total}/100 (indice de cohérence)`,
    ),
  );
  const watchStatusCls =
    watchEval?.state === 'CLOSED_BEYOND_REANALYZE_READY'
      ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#34D399]'
      : watchEval?.state === 'CROSSED_WAIT_CLOSE' || watchEval?.state === 'TOUCHED'
        ? 'bg-[#F59E0B]/20 border-[#F59E0B]/50 text-[#FCD34D]'
        : 'bg-white/[0.05] border-white/[0.12] text-[#CBD5E1]';
  const watchBadge = el('div', `px-3 py-1.5 rounded-lg border text-xs font-mono font-semibold ${watchStatusCls}`, watchEval?.label ?? 'Surveillance active');
  head.append(titleBox, watchBadge);
  card.appendChild(head);

  // Prominent PROCHAIN NIVEAU À SURVEILLER strip (Part D)
  const kpiGrid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3 my-5');
  const items: Array<[string, string, string]> = [
    ['Prix actuel', fmt(a.market_price), 'text-[#E6E9EF]'],
    ['PROCHAIN NIVEAU À SURVEILLER', fmt(wp?.watchPrice ?? null), 'text-[#F0D98A]'],
    [
      'Zone de surveillance',
      wp?.watchZone ? `${wp.watchZone.low.toFixed(2)} – ${wp.watchZone.high.toFixed(2)}` : '—',
      'text-[#FCD34D]',
    ],
    [
      'Confirmation recherchée',
      wp?.confirmationDirection === 'BULLISH'
        ? `HAUSSIER (${wp.watchTimeframe})`
        : wp?.confirmationDirection === 'BEARISH'
          ? `BAISSIER (${wp.watchTimeframe})`
          : wp?.confirmationDirection === 'EITHER'
            ? `CASSURE (${wp.watchTimeframe})`
            : 'AUCUNE',
      'text-[#38BDF8]',
    ],
  ];
  for (const [label, val, color] of items) {
    const box = el('div', 'rounded-xl bg-[#0B0E14]/85 border border-white/[0.08] p-3.5');
    box.append(
      el('div', 'text-[10px] font-mono uppercase tracking-wider text-[#98A2B3]', label),
      el('div', `font-mono text-base sm:text-lg font-extrabold tabular-nums mt-1 ${color}`, val),
    );
    kpiGrid.appendChild(box);
  }
  card.appendChild(kpiGrid);

  const details = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs');
  details.append(
    makeInfoBox('Condition exacte de validation', wp?.exactCondition ?? '—', '#F59E0B'),
    makeInfoBox('Motif de l’attente', wp?.waitReason ?? a.contradictions[0] ?? '—', '#98A2B3'),
    makeInfoBox('Prochaine condition de réanalyse', wp?.nextReanalysisCondition ?? '—', '#38BDF8'),
    makeInfoBox(
      'Suivi live du niveau',
      watchEval?.detail ?? 'Surveillance active. Aucun niveau ne garantit un mouvement.',
      watchEval?.shouldNotifyReanalyze ? '#10B981' : '#D4AF37',
    ),
  );
  card.appendChild(details);

  const foot = el('div', 'mt-5 pt-4 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-3');
  foot.append(
    el(
      'span',
      'text-[11px] text-[#98A2B3]',
      'Un simple contact avec le niveau ne génère jamais un BUY ou un SELL automatiquement.',
    ),
  );
  const btns = el('div', 'flex flex-wrap gap-2');
  const reBtn = el(
    'button',
    'px-4 py-2 text-xs font-extrabold rounded-lg bg-[#D4AF37] text-[#0B0E14] hover:bg-[#E5C65C] disabled:opacity-45 cursor-pointer',
    analyzing
      ? 'RÉANALYSE…'
      : cooldownSec > 0
        ? `PATIENTEZ ${cooldownSec}s…`
        : isDataError
          ? 'RÉESSAYER LE FLUX'
          : 'RÉANALYSER MAINTENANT',
  );
  reBtn.type = 'button';
  reBtn.setAttribute('data-generate-btn', 'wait');
  reBtn.disabled = analyzing || cooldownSec > 0 || (!isDataError && feedUnconfigured);
  reBtn.addEventListener('click', () => {
    if (isDataError && onRetry) onRetry();
    else onGenerate();
  });

  const chartBtn = el(
    'button',
    'px-4 py-2 text-xs font-semibold rounded-lg border border-white/[0.15] text-[#E6E9EF] hover:border-[#F59E0B]/60 cursor-pointer',
    'Voir le niveau sur le graphique →',
  );
  chartBtn.type = 'button';
  chartBtn.addEventListener('click', onOpenChart);

  btns.append(reBtn, chartBtn);
  foot.appendChild(btns);
  card.appendChild(foot);
  return card;
}

function makeInfoBox(title: string, body: string, accentHex: string): HTMLElement {
  const box = el('div', 'rounded-lg bg-[#0B0E14]/75 border border-white/[0.08] p-3.5');
  const hdr = el('div', 'text-[10px] font-mono uppercase tracking-wider font-semibold mb-1', title);
  hdr.style.color = accentHex;
  box.append(hdr, el('p', 'text-xs text-[#E6E9EF] leading-relaxed', body));
  return box;
}
