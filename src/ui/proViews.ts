import { TIMEFRAMES, type Timeframe } from '../xauusd/types.ts';
import type {
  AnalysisProgressStep,
  SignalHistoryStats,
  SignalTrackingStatus,
  TrackedSignalRecord,
  XauusdAnalysisResult,
} from '../xauusd/analysisTypes.ts';
import {
  DEFAULT_SETTINGS,
  type DetectionSensitivity,
  type NovexiaSettings,
  type TimezoneMode,
} from './settingsStore.ts';
import { el, formatNumber, statusColorClass, statusSymbol } from './dom.ts';
import { FIFTEEN_ANALYSIS_STEPS } from './signalGenerator.ts';

function biasClass(bias: string): string {
  if (bias === 'BULLISH' || bias === 'BUY') return 'text-[#10B981]';
  if (bias === 'BEARISH' || bias === 'SELL') return 'text-[#EF4444]';
  return 'text-[#98A2B3]';
}

function stepBadgeClass(status: AnalysisProgressStep['status']): string {
  if (status === 'done') return 'text-[#10B981] border-[#10B981]/30 bg-[#10B981]/10';
  if (status === 'running') return 'text-[#F0D98A] border-[#D4AF37]/40 bg-[#D4AF37]/10';
  if (status === 'blocked') return 'text-[#EF4444] border-[#EF4444]/30 bg-[#EF4444]/10';
  return 'text-[#6E788A] border-white/[0.08] bg-[#0B0E14]';
}

export const TRACKING_STATUS_LABELS: Record<SignalTrackingStatus, string> = {
  EN_ATTENTE: 'En attente',
  DECLENCHE: 'Déclenché',
  TP1_ATTEINT: 'TP1 atteint',
  TP2_ATTEINT: 'TP2 atteint',
  TP3_ATTEINT: 'TP3 atteint',
  SL_ATTEINT: 'SL atteint',
  EXPIRE: 'Expiré',
  ANNULE: 'Annulé',
  NON_DECLENCHE: 'Non déclenché',
};

export function renderDeepAnalysisView(
  host: HTMLElement,
  analysis: XauusdAnalysisResult | null,
  options: {
    timeframe: Timeframe;
    steps: AnalysisProgressStep[];
    analyzing: boolean;
    aiLoading: boolean;
    includeAiOnRun: boolean;
    onToggleIncludeAi: (checked: boolean) => void;
    onAnalyzeStream: () => void;
    onRequestAi: () => void;
    onGoProviders: () => void;
  },
): void {
  const header = el('div', 'mb-5 flex flex-wrap items-end justify-between gap-4');
  const titleWrap = el('div');
  titleWrap.append(
    el('h1', 'font-[Manrope] text-2xl font-semibold text-[#E6E9EF]', 'Analyse Profonde XAUUSD'),
    el(
      'p',
      'text-sm text-[#98A2B3] mt-1',
      'Pipeline déterministe multi-timeframes en 10 étapes réelles. Scénario conditionnel — aucune exécution d’ordre automatique.',
    ),
  );

  const controls = el('div', 'flex flex-wrap items-center gap-3');
  const aiToggleLabel = el('label', 'flex items-center gap-2 text-xs text-[#C9D1DF] cursor-pointer select-none');
  const aiCheckbox = document.createElement('input');
  aiCheckbox.type = 'checkbox';
  aiCheckbox.checked = options.includeAiOnRun;
  aiCheckbox.className = 'accent-[#D4AF37]';
  aiCheckbox.addEventListener('change', () => options.onToggleIncludeAi(aiCheckbox.checked));
  aiToggleLabel.append(aiCheckbox, document.createTextNode('Inclure synthèse IA'));

  const analyzeBtn = el(
    'button',
    'px-4 py-2.5 text-xs font-bold tracking-wide bg-[#D4AF37] text-[#0B0E14] rounded-md hover:bg-[#E5C65C] active:scale-[0.98] disabled:opacity-60 cursor-pointer whitespace-nowrap',
    options.analyzing ? 'ANALYSE EN COURS…' : 'ANALYSER XAUUSD',
  );
  analyzeBtn.type = 'button';
  analyzeBtn.disabled = options.analyzing;
  analyzeBtn.addEventListener('click', options.onAnalyzeStream);

  const aiBtn = el(
    'button',
    'px-3.5 py-2.5 text-xs font-medium text-[#E6E9EF] border border-white/[0.14] rounded-md hover:bg-white/[0.05] disabled:opacity-60 cursor-pointer whitespace-nowrap',
    options.aiLoading ? 'Synthèse IA…' : 'Valider par IA',
  );
  aiBtn.type = 'button';
  aiBtn.disabled = options.aiLoading || options.analyzing;
  aiBtn.addEventListener('click', options.onRequestAi);

  controls.append(aiToggleLabel, analyzeBtn, aiBtn);
  header.append(titleWrap, controls);
  host.appendChild(header);

  // Real 10-Step Progress Tracker
  const stepsToRender = options.steps.length === 15 ? options.steps : FIFTEEN_ANALYSIS_STEPS;
  const progCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4 mb-5');
  const progHead = el('div', 'flex flex-wrap items-center justify-between gap-2 mb-3');
  progHead.append(
    el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF]', 'Progression réelle du pipeline (10 étapes)'),
    el('span', 'text-[11px] font-mono text-[#98A2B3]', `Timeframe principal : ${options.timeframe}`),
  );
  const stepGrid = el('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2');
  for (const s of stepsToRender) {
    const item = el('div', `border rounded p-2.5 transition-colors ${stepBadgeClass(s.status)}`);
    const top = el('div', 'flex items-center justify-between gap-1 text-[11px] font-mono font-semibold');
    const icon = s.status === 'done' ? '✓' : s.status === 'blocked' ? '✕' : s.status === 'running' ? '●' : '○';
    top.append(el('span', '', `${s.step}. ${icon}`), el('span', 'uppercase text-[10px]', s.status));
    item.append(
      top,
      el('div', 'text-xs font-medium text-[#E6E9EF] mt-1 leading-snug', s.label),
      el('div', 'text-[10px] text-[#98A2B3] mt-0.5 line-clamp-2', s.detail),
    );
    stepGrid.appendChild(item);
  }
  progCard.append(progHead, stepGrid);
  host.appendChild(progCard);

  if (!analysis) {
    const empty = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-8 text-center');
    empty.append(
      el('p', 'text-sm text-[#98A2B3]', 'Cliquez sur ANALYSER XAUUSD pour exécuter le pipeline complet sur les données réelles validées.'),
    );
    host.appendChild(empty);
    return;
  }

  // CARTE DU SIGNAL
  const card = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-5 mb-5');
  const cardTop = el('div', 'flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-white/[0.08]');
  const verdict = el('div');
  verdict.append(
    el('div', 'text-xs font-mono text-[#98A2B3] mb-1', `CARTE DU SIGNAL · XAUUSD (${analysis.timeframe}) · ${analysis.setup_type}`),
    el(
      'div',
      `font-[Manrope] text-3xl md:text-4xl font-bold tracking-tight ${biasClass(analysis.direction)}`,
      analysis.direction,
    ),
    el(
      'div',
      'text-xs font-mono text-[#98A2B3] mt-1.5 flex flex-wrap gap-x-3 gap-y-1',
      `Qualité : ${analysis.data_status} · Analyse : ${analysis.market_timestamp_algiers ?? '—'} (${analysis.market_timestamp ?? '—'})`,
    ),
  );
  const scoreWrap = el('div', 'text-left sm:text-right');
  scoreWrap.append(
    el('div', 'text-xs text-[#98A2B3]', 'Score de confluence (indice de cohérence — pas une probabilité)'),
    el('div', 'font-mono tabular-nums text-2xl font-bold text-[#F0D98A]', `${analysis.confluence_score.total} / 100`),
    el(
      'div',
      `text-[11px] font-mono ${analysis.coherence_check.passed ? 'text-[#10B981]' : 'text-[#EF4444]'}`,
      `Contrôle cohérence : ${analysis.coherence_check.passed ? 'PASS' : 'FAIL'}`,
    ),
  );
  cardTop.append(verdict, scoreWrap);

  const grid = el('div', 'grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-4 pt-4 font-mono tabular-nums');
  const kv = (label: string, val: string, accentClass = 'text-[#E6E9EF]') => {
    const c = el('div', 'bg-[#0B0E14] border border-white/[0.06] rounded p-3');
    c.append(
      el('div', 'font-sans text-[10px] uppercase tracking-wider text-[#98A2B3]', label),
      el('div', `text-sm font-semibold mt-1 ${accentClass}`, val),
    );
    return c;
  };
  grid.append(
    kv('PRIX ACTUEL', analysis.market_price !== null ? `$${formatNumber(analysis.market_price, 2)}` : '—', 'text-[#F0D98A]'),
    kv(
      'ZONE D’ENTRÉE',
      analysis.entry_zone ? `${analysis.entry_zone.low.toFixed(2)} – ${analysis.entry_zone.high.toFixed(2)}` : '—',
    ),
    kv('STOP LOSS', analysis.stop_loss !== null ? `$${formatNumber(analysis.stop_loss, 2)}` : '—', 'text-[#EF4444]'),
    kv('TAKE PROFIT 1', analysis.take_profit_1 !== null ? `$${formatNumber(analysis.take_profit_1, 2)}` : '—', 'text-[#10B981]'),
    kv('TAKE PROFIT 2', analysis.take_profit_2 !== null ? `$${formatNumber(analysis.take_profit_2, 2)}` : '—', 'text-[#10B981]'),
    kv('TAKE PROFIT 3', analysis.take_profit_3 !== null ? `$${formatNumber(analysis.take_profit_3, 2)}` : '—', 'text-[#10B981]'),
    kv(
      'RISK / REWARD',
      analysis.risk_reward?.tp2 !== null && analysis.risk_reward?.tp2 !== undefined
        ? `${analysis.risk_reward.tp1}R / ${analysis.risk_reward.tp2}R / ${analysis.risk_reward.tp3}R`
        : '—',
    ),
    kv('ATR(14) / SPREAD', `${analysis.atr !== null ? analysis.atr.toFixed(2) : '—'} / ${analysis.spread !== null ? analysis.spread.toFixed(2) : '—'}`),
    kv('DURÉE DE VALIDITÉ', analysis.expiry ?? '—'),
    kv('SCÉNARIO CONDITIONNEL', 'Exécution manuelle MT5', 'text-[#98A2B3]'),
  );

  const metaDetails = el('div', 'mt-4 pt-4 border-t border-white/[0.06] grid grid-cols-1 md:grid-cols-2 gap-4 text-xs');
  const triggerBox = el('div');
  triggerBox.append(
    el('div', 'font-semibold text-[#E6E9EF] mb-1', 'DÉCLENCHEUR D’ENTRÉE'),
    el('p', 'text-[#C9D1DF] leading-relaxed', analysis.entry_trigger ?? 'Aucun déclencheur actif (NO TRADE). Attendez les conditions d’un scénario alternatif confirmé.'),
    el('div', 'font-semibold text-[#E6E9EF] mt-3 mb-1', 'INVALIDATION'),
    el('p', 'text-[#F59E0B] leading-relaxed', analysis.invalidation ?? 'Aucune invalidation active tant qu’aucun scénario directionnel n’est publié.'),
  );
  const justBox = el('div');
  justBox.append(el('div', 'font-semibold text-[#E6E9EF] mb-1', 'JUSTIFICATION & CONTRADICTIONS'));
  const ul = el('ul', 'space-y-1 list-disc pl-4');
  for (const e of analysis.evidence.slice(0, 4)) ul.appendChild(el('li', 'text-[#10B981]', e));
  for (const c of analysis.contradictions.slice(0, 5)) ul.appendChild(el('li', 'text-[#F59E0B]', c));
  if (ul.childElementCount === 0) ul.appendChild(el('li', 'text-[#98A2B3]', 'Aucune confirmation disponible.'));
  justBox.appendChild(ul);
  metaDetails.append(triggerBox, justBox);

  card.append(cardTop, grid, metaDetails);
  if (analysis.data_status === 'DATA FEED NOT CONFIGURED') {
    const cta = el('div', 'mt-4 pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2');
    cta.append(el('span', 'text-xs text-[#98A2B3]', 'Tous les prix restent strictement nuls tant qu’une source XAUUSD réelle n’est pas configurée.'));
    const btn = el('button', 'px-3 py-1.5 text-xs border border-[#D4AF37]/40 text-[#F0D98A] rounded cursor-pointer hover:bg-[#D4AF37]/10', 'Configurer le fournisseur');
    btn.type = 'button';
    btn.addEventListener('click', options.onGoProviders);
    cta.appendChild(btn);
    card.appendChild(cta);
  }
  host.appendChild(card);

  // SCÉNARIOS ALTERNATIFS (Haussier / Baissier / Neutre)
  if (analysis.alternative_scenarios) {
    const sc = analysis.alternative_scenarios;
    const scGrid = el('div', 'grid grid-cols-1 lg:grid-cols-3 gap-4 mb-5');

    const buildPlanCard = (
      title: string,
      accent: string,
      triggerLevel: number | null,
      triggerDesc: string,
      conditions: string[],
      targets: Array<number | null>,
      invalidation: string,
    ) => {
      const box = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
      box.append(
        el('h2', `font-[Manrope] text-sm font-bold tracking-wide mb-2 ${accent}`, title),
        el('div', 'text-xs font-mono text-[#E6E9EF] mb-2', `Déclencheur : ${triggerLevel !== null ? `$${formatNumber(triggerLevel, 2)}` : '—'}`),
        el('p', 'text-xs text-[#C9D1DF] mb-2', triggerDesc),
      );
      const list = el('ul', 'text-xs text-[#98A2B3] space-y-1 list-disc pl-4 mb-3');
      for (const c of conditions) list.appendChild(el('li', '', c));
      box.append(
        list,
        el('div', 'text-xs font-mono text-[#E6E9EF] mb-1', `Objectifs : ${targets.map((t) => (t !== null ? `$${formatNumber(t, 2)}` : '—')).join(' / ')}`),
        el('div', 'text-xs text-[#F59E0B]', `Invalidation : ${invalidation}`),
      );
      return box;
    };

    scGrid.append(
      buildPlanCard(
        'SCÉNARIO HAUSSIER',
        'text-[#10B981]',
        sc.bullish.triggerLevel,
        sc.bullish.triggerDescription,
        sc.bullish.confirmationConditions,
        sc.bullish.targets,
        sc.bullish.invalidation,
      ),
      buildPlanCard(
        'SCÉNARIO BAISSIER',
        'text-[#EF4444]',
        sc.bearish.triggerLevel,
        sc.bearish.triggerDescription,
        sc.bearish.confirmationConditions,
        sc.bearish.targets,
        sc.bearish.invalidation,
      ),
    );

    const neutralCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
    neutralCard.append(el('h2', 'font-[Manrope] text-sm font-bold tracking-wide text-[#98A2B3] mb-2', 'SCÉNARIO NEUTRE (NO TRADE)'));
    const condUl = el('ul', 'text-xs text-[#C9D1DF] space-y-1 list-disc pl-4 mb-3');
    for (const m of sc.neutral.marketConditions) condUl.appendChild(el('li', '', m));
    neutralCard.append(
      el('div', 'text-[11px] font-semibold text-[#98A2B3] mb-1', 'Conditions du marché'),
      condUl,
      el('div', 'text-[11px] font-semibold text-[#98A2B3] mb-1', 'Raisons de l’absence de signal'),
    );
    const reasonUl = el('ul', 'text-xs text-[#F59E0B] space-y-1 list-disc pl-4');
    for (const r of sc.neutral.reasonsNoSignal) reasonUl.appendChild(el('li', '', r));
    neutralCard.appendChild(reasonUl);
    scGrid.appendChild(neutralCard);
    host.appendChild(scGrid);
  }

  // MTF Alignment Table
  const mtfWrap = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg overflow-x-auto mb-5');
  const mtfHead = el('div', 'px-4 py-3 border-b border-white/[0.08] flex items-center justify-between');
  mtfHead.append(
    el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF]', 'Alignement Multi-Timeframes (Bougies clôturées)'),
    el('span', `text-xs font-mono ${biasClass(analysis.trend_analysis.dominant)}`, `Dominante : ${analysis.trend_analysis.dominant}`),
  );
  const mtfTable = el('table', 'w-full text-left border-collapse text-xs');
  const tHead = el('thead', 'border-b border-white/[0.08] text-[#98A2B3]');
  const hRow = el('tr');
  for (const col of ['TF', 'Rôle', 'Direction', 'Force', 'Momentum', 'Volatilité', 'Structure', 'S / R', 'Bougies']) {
    hRow.appendChild(el('th', 'px-3 py-2.5 font-medium whitespace-nowrap', col));
  }
  tHead.appendChild(hRow);
  const tBody = el('tbody', 'divide-y divide-white/[0.06] font-mono tabular-nums');
  for (const tf of analysis.trend_analysis.mtfDetails) {
    const tr = el('tr', 'hover:bg-white/[0.02]');
    tr.append(
      el('td', 'px-3 py-2 font-semibold text-[#F0D98A]', tf.timeframe),
      el('td', 'px-3 py-2 font-sans text-[#C9D1DF] whitespace-nowrap', tf.role),
      el('td', `px-3 py-2 font-semibold ${biasClass(tf.direction)}`, tf.direction),
      el('td', 'px-3 py-2 text-[#E6E9EF]', `${tf.trendStrength}%`),
      el('td', `px-3 py-2 ${biasClass(tf.momentum)}`, tf.momentum),
      el('td', 'px-3 py-2 text-[#98A2B3]', tf.volatility),
      el('td', `px-3 py-2 ${biasClass(tf.structureBias)}`, tf.structureBias),
      el('td', 'px-3 py-2 text-[#98A2B3]', `${tf.nearestSupport ?? '—'} / ${tf.nearestResistance ?? '—'}`),
      el('td', 'px-3 py-2 text-[#98A2B3]', String(tf.candleCount)),
    );
    tBody.appendChild(tr);
  }
  mtfTable.append(tHead, tBody);
  mtfWrap.append(mtfHead, mtfTable);
  host.appendChild(mtfWrap);

  // AI Explanation Card (Sections A–M)
  const aiCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
  const aiHead = el('div', 'flex flex-wrap items-center justify-between gap-2 mb-2');
  aiHead.append(
    el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF]', 'Validation & Synthèse IA (Lecture seule)'),
    el(
      'span',
      `font-mono text-xs ${statusColorClass(analysis.ai_explanation.status)}`,
      `${statusSymbol(analysis.ai_explanation.status)} ${analysis.ai_explanation.status}${analysis.ai_explanation.model ? ` · ${analysis.ai_explanation.model}` : ''}`,
    ),
  );
  aiCard.appendChild(aiHead);
  if (!analysis.ai_explanation.sections) {
    aiCard.append(el('p', 'text-xs text-[#98A2B3]', analysis.ai_explanation.message));
  } else {
    const list = el('dl', 'divide-y divide-white/[0.06] text-xs mt-2');
    for (const [k, v] of Object.entries(analysis.ai_explanation.sections)) {
      const row = el('div', 'py-2');
      row.append(
        el('dt', 'font-mono text-[#F0D98A] mb-0.5', k.replace(/_/g, ' ')),
        el('dd', 'text-[#C9D1DF] leading-relaxed', v),
      );
      list.appendChild(row);
    }
    aiCard.appendChild(list);
  }
  host.appendChild(aiCard);
}

export function renderSignalHistoryView(
  host: HTMLElement,
  data: { records: TrackedSignalRecord[]; stats: SignalHistoryStats } | null,
  onUpdateStatus: (snapshotId: string, nextStatus: SignalTrackingStatus) => void,
): void {
  const header = el('div', 'mb-5');
  header.append(
    el('h1', 'font-[Manrope] text-2xl font-semibold text-[#E6E9EF]', 'Historique des Signaux & Suivi'),
    el(
      'p',
      'text-sm text-[#98A2B3] mt-1',
      'Archives immuables des analyses publiées. Le statut d’observation évolue séparément sans jamais modifier le scénario initial.',
    ),
  );
  host.appendChild(header);

  if (!data) {
    host.appendChild(el('p', 'text-sm text-[#98A2B3]', 'Chargement de l’historique persistant…'));
    return;
  }

  // Transparent Observed Stats
  const stats = data.stats;
  const statsRow = el('section', 'grid grid-cols-2 md:grid-cols-5 gap-3 mb-5');
  const sBox = (label: string, val: string, accent = 'text-[#E6E9EF]') => {
    const b = el('div', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-3.5');
    b.append(
      el('div', 'text-[11px] text-[#98A2B3]', label),
      el('div', `font-mono tabular-nums text-xl font-semibold mt-1 ${accent}`, val),
    );
    return b;
  };
  statsRow.append(
    sBox('Analyses archivées', String(stats.totalAnalyses)),
    sBox('Signaux BUY/SELL', String(stats.actionableSignals), 'text-[#F0D98A]'),
    sBox('NO TRADE', String(stats.noTradeCount)),
    sBox('TP / SL observés', `${stats.observedWins} / ${stats.observedLosses}`, 'text-[#10B981]'),
    sBox('Taux observé', stats.observedWinRatePercent !== null ? `${stats.observedWinRatePercent}%` : '—'),
  );
  host.appendChild(
    statsRow,
  );
  host.appendChild(el('p', 'text-xs text-[#6E788A] mb-4', stats.disclaimer));

  const tableWrap = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg overflow-x-auto');
  const table = el('table', 'w-full text-left border-collapse text-xs');
  const thead = el('thead', 'border-b border-white/[0.08] text-[#98A2B3]');
  const hRow = el('tr');
  for (const col of ['Date (DZ / UTC)', 'TF', 'Prix', 'Direction', 'Entrée / SL / TP', 'Confluence', 'Données', 'Statut observé']) {
    hRow.appendChild(el('th', 'px-3 py-3 font-medium whitespace-nowrap', col));
  }
  thead.appendChild(hRow);
  const tbody = el('tbody', 'divide-y divide-white/[0.06] font-mono tabular-nums');

  if (data.records.length === 0) {
    const emptyRow = el('tr');
    const td = el('td', 'px-4 py-8 text-center text-[#98A2B3] font-sans', 'Aucune analyse archivée pour le moment. Lancez ANALYSER XAUUSD.');
    td.colSpan = 8;
    emptyRow.appendChild(td);
    tbody.appendChild(emptyRow);
  } else {
    for (const rec of data.records) {
      const s = rec.snapshot;
      const tr = el('tr', 'hover:bg-white/[0.02]');
      const entryTxt = s.entry_zone ? `${s.entry_zone.low.toFixed(2)}–${s.entry_zone.high.toFixed(2)}` : '—';
      const select = document.createElement('select');
      select.className = 'bg-[#0B0E14] border border-white/[0.14] rounded px-2 py-1 text-[11px] text-[#E6E9EF] cursor-pointer';
      for (const [k, label] of Object.entries(TRACKING_STATUS_LABELS)) {
        const opt = document.createElement('option');
        opt.value = k;
        opt.textContent = label;
        opt.selected = k === rec.trackingStatus;
        select.appendChild(opt);
      }
      select.addEventListener('change', () => onUpdateStatus(rec.snapshotId, select.value as SignalTrackingStatus));

      const statusTd = el('td', 'px-3 py-2.5');
      statusTd.appendChild(select);

      tr.append(
        el('td', 'px-3 py-2.5 text-[#98A2B3] whitespace-nowrap', s.market_timestamp_algiers ?? rec.statusUpdatedAtAlgiers),
        el('td', 'px-3 py-2.5 text-[#F0D98A]', s.timeframe),
        el('td', 'px-3 py-2.5 text-[#E6E9EF]', s.market_price !== null ? `$${formatNumber(s.market_price, 2)}` : '—'),
        el('td', `px-3 py-2.5 font-semibold ${biasClass(s.direction)}`, s.direction),
        el('td', 'px-3 py-2.5 text-[#C9D1DF] whitespace-nowrap', `${entryTxt} | ${s.stop_loss ?? '—'} | ${s.take_profit_1 ?? '—'}`),
        el('td', 'px-3 py-2.5 text-[#F0D98A]', `${s.confluence_score.total}/100`),
        el('td', 'px-3 py-2.5 text-[#98A2B3] whitespace-nowrap', s.data_status),
        statusTd,
      );
      tbody.appendChild(tr);
    }
  }
  table.append(thead, tbody);
  tableWrap.appendChild(table);
  host.appendChild(tableWrap);
}

export function renderSettingsView(
  host: HTMLElement,
  settings: NovexiaSettings,
  onSave: (next: NovexiaSettings) => void,
): void {
  const header = el('div', 'mb-5');
  header.append(
    el('h1', 'font-[Manrope] text-2xl font-semibold text-[#E6E9EF]', 'Paramètres d’analyse'),
    el('p', 'text-sm text-[#98A2B3] mt-1', 'Tous les paramètres sont explicites et transmis au moteur lors de chaque analyse. Aucun réglage caché.'),
  );
  host.appendChild(header);

  const form = el('form', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-5 max-w-3xl space-y-5');
  const grid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-4');

  const field = (label: string, defaultHint: string, inputEl: HTMLElement) => {
    const wrap = el('label', 'flex flex-col gap-1.5 text-xs text-[#C9D1DF]');
    wrap.append(el('span', 'font-medium', label), inputEl, el('span', 'text-[10px] text-[#6E788A]', defaultHint));
    return wrap;
  };

  const makeSelect = <T extends string>(options: Array<{ value: T; label: string }>, value: T) => {
    const sel = document.createElement('select');
    sel.className = 'bg-[#0B0E14] border border-white/[0.14] rounded px-3 py-2 text-xs text-[#E6E9EF]';
    for (const o of options) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      opt.selected = o.value === value;
      sel.appendChild(opt);
    }
    return sel;
  };

  const makeNum = (value: number, min: number, max: number, step: string) => {
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.min = String(min);
    inp.max = String(max);
    inp.step = step;
    inp.value = String(value);
    inp.className = 'bg-[#0B0E14] border border-white/[0.14] rounded px-3 py-2 text-xs font-mono text-[#E6E9EF]';
    return inp;
  };

  const primaryTfSel = makeSelect(TIMEFRAMES.map((t) => ({ value: t, label: t })), settings.primaryTimeframe);
  const entryTfSel = makeSelect(TIMEFRAMES.map((t) => ({ value: t, label: t })), settings.entryTimeframe);
  const sensSel = makeSelect<DetectionSensitivity>(
    [
      { value: 'low', label: 'Faible (très sélectif)' },
      { value: 'normal', label: 'Normale (recommandée)' },
      { value: 'high', label: 'Élevée (plus réactif)' },
    ],
    settings.detectionSensitivity,
  );
  const confIn = makeNum(settings.minConfluence, 30, 95, '1');
  const rrIn = makeNum(settings.minRiskReward, 1.0, 5.0, '0.1');
  const blackoutIn = makeNum(settings.newsBlackoutMinutes, 0, 120, '5');
  const maxAgeIn = makeNum(settings.maxDataAgeSec, 30, 3600, '30');
  const tzSel = makeSelect<TimezoneMode>(
    [
      { value: 'dual', label: 'Double (UTC + Algérie UTC+1)' },
      { value: 'algiers', label: 'Algérie (Africa/Algiers, UTC+1)' },
      { value: 'utc', label: 'UTC uniquement' },
    ],
    settings.timezoneMode,
  );

  const newsFilterCheck = document.createElement('input');
  newsFilterCheck.type = 'checkbox';
  newsFilterCheck.checked = settings.newsFilterEnabled;
  newsFilterCheck.className = 'accent-[#D4AF37]';
  const newsFilterRow = el('label', 'flex items-center gap-2 text-xs text-[#C9D1DF] cursor-pointer');
  newsFilterRow.append(newsFilterCheck, document.createTextNode('Activer le filtre de blackout actualités majeures'));

  const notifCheck = document.createElement('input');
  notifCheck.type = 'checkbox';
  notifCheck.checked = settings.notificationsEnabled;
  notifCheck.className = 'accent-[#D4AF37]';
  const notifRow = el('label', 'flex items-center gap-2 text-xs text-[#C9D1DF] cursor-pointer');
  notifRow.append(notifCheck, document.createTextNode('Activer les notifications d’analyse (sans exécution d’ordre)'));

  grid.append(
    field('Timeframe principal', `Défaut : ${DEFAULT_SETTINGS.primaryTimeframe}`, primaryTfSel),
    field('Timeframe d’entrée', `Défaut : ${DEFAULT_SETTINGS.entryTimeframe}`, entryTfSel),
    field('Sensibilité des détections', `Défaut : ${DEFAULT_SETTINGS.detectionSensitivity}`, sensSel),
    field('Seuil minimum de confluence (/100)', `Défaut : ${DEFAULT_SETTINGS.minConfluence}`, confIn),
    field('Risk/Reward minimum (TP2)', `Défaut : ${DEFAULT_SETTINGS.minRiskReward}R`, rrIn),
    field('Fenêtre blackout actualités (min)', `Défaut : ${DEFAULT_SETTINGS.newsBlackoutMinutes} min`, blackoutIn),
    field('Fraîcheur maximale tolérée (sec)', `Défaut : ${DEFAULT_SETTINGS.maxDataAgeSec} s`, maxAgeIn),
    field('Fuseau horaire affiché', 'Défaut : Double (UTC + Algérie UTC+1)', tzSel),
  );

  const switches = el('div', 'pt-3 border-t border-white/[0.06] space-y-2.5');
  switches.append(newsFilterRow, notifRow);

  const btnRow = el('div', 'pt-3 flex flex-wrap items-center gap-3');
  const saveBtn = el('button', 'px-4 py-2 text-xs font-semibold bg-[#D4AF37] text-[#0B0E14] rounded-md hover:bg-[#E5C65C] cursor-pointer', 'Enregistrer les paramètres');
  saveBtn.type = 'submit';
  const resetBtn = el('button', 'px-4 py-2 text-xs text-[#C9D1DF] border border-white/[0.14] rounded-md hover:bg-white/[0.05] cursor-pointer', 'Réinitialiser par défaut');
  resetBtn.type = 'button';
  resetBtn.addEventListener('click', () => onSave({ ...DEFAULT_SETTINGS }));
  btnRow.append(saveBtn, resetBtn);

  form.append(grid, switches, btnRow);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    onSave({
      primaryTimeframe: primaryTfSel.value as Timeframe,
      entryTimeframe: entryTfSel.value as Timeframe,
      detectionSensitivity: sensSel.value as DetectionSensitivity,
      minConfluence: Math.max(30, Math.min(95, Number.parseInt(confIn.value, 10) || DEFAULT_SETTINGS.minConfluence)),
      minRiskReward: Math.max(1.0, Math.min(5.0, Number.parseFloat(rrIn.value) || DEFAULT_SETTINGS.minRiskReward)),
      newsFilterEnabled: newsFilterCheck.checked,
      newsBlackoutMinutes: Math.max(0, Math.min(120, Number.parseInt(blackoutIn.value, 10) || 0)),
      maxDataAgeSec: Math.max(30, Math.min(3600, Number.parseInt(maxAgeIn.value, 10) || DEFAULT_SETTINGS.maxDataAgeSec)),
      notificationsEnabled: notifCheck.checked,
      timezoneMode: tzSel.value as TimezoneMode,
    });
  });
  host.appendChild(form);
}
