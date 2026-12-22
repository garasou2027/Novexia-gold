import type {
  BacktestReport,
  XauusdAnalysisResult,
} from '../xauusd/analysisTypes.ts';
import { el, formatNumber, statusColorClass, statusSymbol } from './dom.ts';

function biasClass(bias: string): string {
  if (bias === 'BULLISH' || bias === 'BUY') return 'text-[#10B981]';
  if (bias === 'BEARISH' || bias === 'SELL') return 'text-[#EF4444]';
  return 'text-[#98A2B3]';
}

function formatUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  return `${sign}$${formatNumber(Math.abs(value), 2)}`;
}

export function renderAnalysisView(
  host: HTMLElement,
  analysis: XauusdAnalysisResult | null,
  options: {
    aiLoading: boolean;
    onRunAnalysis: () => void;
    onRequestAi: () => void;
    onGoProviders: () => void;
  },
): void {
  const header = el('div', 'mb-5 flex flex-wrap items-end justify-between gap-4');
  const titleWrap = el('div');
  titleWrap.append(
    el('h1', 'font-[Manrope] text-2xl font-semibold text-[#E6E9EF]', 'Quantitative Analysis & Decision Engine'),
    el(
      'p',
      'text-sm text-[#98A2B3] mt-1',
      'Deterministic multi-timeframe engine grounded exclusively in validated XAUUSD data. Confluence is a coherence index — never a win probability.',
    ),
  );

  const actions = el('div', 'flex flex-wrap items-center gap-2');
  const runBtn = el(
    'button',
    'px-3.5 py-2 text-xs font-semibold bg-[#D4AF37] text-[#0B0E14] rounded-md hover:bg-[#E5C65C] cursor-pointer whitespace-nowrap',
    'Run Analysis',
  );
  runBtn.type = 'button';
  runBtn.addEventListener('click', options.onRunAnalysis);

  const aiBtn = el(
    'button',
    'px-3.5 py-2 text-xs font-medium text-[#E6E9EF] border border-white/[0.14] rounded-md hover:bg-white/[0.05] cursor-pointer whitespace-nowrap',
    options.aiLoading ? 'Analyzing…' : 'Generate AI Explanation',
  );
  aiBtn.type = 'button';
  aiBtn.disabled = options.aiLoading;
  aiBtn.addEventListener('click', options.onRequestAi);

  actions.append(runBtn, aiBtn);
  header.append(titleWrap, actions);
  host.appendChild(header);

  if (!analysis) {
    const empty = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-8 text-center');
    empty.append(
      el('p', 'text-sm text-[#98A2B3]', 'Loading quantitative engine snapshot…'),
    );
    host.appendChild(empty);
    return;
  }

  // Primary Decision Summary Strip
  const decisionCard = el(
    'section',
    'bg-[#11161F] border border-white/[0.08] rounded-lg p-5 mb-5',
  );
  const topRow = el('div', 'flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/[0.08]');
  const verdictBlock = el('div');
  verdictBlock.append(
    el('div', 'text-xs text-[#98A2B3] mb-1', `Decision · ${analysis.market_symbol} (${analysis.timeframe})`),
    el(
      'div',
      `font-[Manrope] text-3xl font-bold tracking-tight ${biasClass(analysis.direction)}`,
      analysis.direction,
    ),
    el('div', 'text-xs font-mono text-[#98A2B3] mt-1', `${analysis.setup_type} · ${analysis.data_status}`),
  );

  const confBlock = el('div', 'text-left sm:text-right');
  confBlock.append(
    el('div', 'text-xs text-[#98A2B3]', 'Confluence Coherence Index (NOT win probability)'),
    el(
      'div',
      'font-mono tabular-nums text-2xl font-semibold text-[#F0D98A]',
      `${analysis.confluence_score.total} / 100`,
    ),
    el(
      'div',
      `text-[11px] font-mono ${analysis.coherence_check.passed ? 'text-[#10B981]' : 'text-[#EF4444]'}`,
      `Coherence check: ${analysis.coherence_check.passed ? 'PASS' : 'FAIL'}`,
    ),
  );
  topRow.append(verdictBlock, confBlock);

  // Entry / SL / TP structured grid (null strictly rendered as "—")
  const tradeGrid = el('div', 'grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4 pt-4 font-mono tabular-nums');
  const kv = (label: string, val: string) => {
    const cell = el('div');
    cell.append(
      el('div', 'font-sans text-[11px] text-[#98A2B3]', label),
      el('div', 'text-sm font-semibold text-[#E6E9EF] mt-0.5', val),
    );
    return cell;
  };
  tradeGrid.append(
    kv('Market Price', analysis.market_price !== null ? `$${formatNumber(analysis.market_price, 2)}` : '—'),
    kv(
      'Entry Zone',
      analysis.entry_zone ? `${analysis.entry_zone.low.toFixed(2)}–${analysis.entry_zone.high.toFixed(2)}` : '—',
    ),
    kv('Stop Loss', analysis.stop_loss !== null ? `$${formatNumber(analysis.stop_loss, 2)}` : '—'),
    kv('TP1 / TP2 / TP3', analysis.take_profit_1 !== null ? `${analysis.take_profit_1} / ${analysis.take_profit_2} / ${analysis.take_profit_3}` : '—'),
    kv('Risk / Reward (TP2)', analysis.risk_reward?.tp2 !== null && analysis.risk_reward?.tp2 !== undefined ? `${analysis.risk_reward.tp2}R` : '—'),
    kv('ATR(14) / Spread', `${analysis.atr !== null ? analysis.atr.toFixed(2) : '—'} / ${analysis.spread !== null ? analysis.spread.toFixed(2) : '—'}`),
  );
  decisionCard.append(topRow, tradeGrid);

  if (analysis.direction === 'NO TRADE' && analysis.data_status === 'DATA FEED NOT CONFIGURED') {
    const ctaRow = el('div', 'mt-4 pt-4 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-3');
    ctaRow.append(
      el('p', 'text-xs text-[#98A2B3]', 'All scenario price fields remain strictly null until a verified XAUUSD data provider is configured.'),
    );
    const goBtn = el(
      'button',
      'px-3 py-1.5 text-xs font-medium text-[#F0D98A] border border-[#D4AF37]/40 rounded hover:bg-[#D4AF37]/10 cursor-pointer',
      'Configure Data Provider',
    );
    goBtn.type = 'button';
    goBtn.addEventListener('click', options.onGoProviders);
    ctaRow.appendChild(goBtn);
    decisionCard.appendChild(ctaRow);
  }
  host.appendChild(decisionCard);

  // Confluence Breakdown + News Risk + Evidence/Contradictions
  const midGrid = el('div', 'grid grid-cols-1 lg:grid-cols-3 gap-4 mb-5');

  const confCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
  confCard.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF] mb-3', 'Confluence Breakdown'));
  const cList = el('dl', 'space-y-2 text-xs font-mono tabular-nums');
  const addC = (label: string, val: string) => {
    const r = el('div', 'flex justify-between border-b border-white/[0.05] pb-1.5');
    r.append(el('dt', 'font-sans text-[#98A2B3]', label), el('dd', 'text-[#E6E9EF]', val));
    cList.appendChild(r);
  };
  addC('Trend (D1/H4/H1)', `${analysis.confluence_score.trend} / 20`);
  addC('Structure (BOS/CHoCH/M5)', `${analysis.confluence_score.structure} / 20`);
  addC('Indicators (EMA/MACD/RSI)', `${analysis.confluence_score.indicators} / 20`);
  addC('Levels (S/R proximity)', `${analysis.confluence_score.levels} / 15`);
  addC('Volatility Regime', `${analysis.confluence_score.volatility} / 15`);
  addC('Macro News Risk Penalty', String(analysis.confluence_score.fundamentalRiskPenalty));
  confCard.append(cList, el('p', 'mt-3 text-[11px] text-[#6E788A]', analysis.confluence_score.disclaimer));

  const reasonsCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
  reasonsCard.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF] mb-2', 'Evidence & Contradictions'));
  const contList = el('ul', 'space-y-1.5 text-xs text-[#C9D1DF] list-disc pl-4');
  for (const e of analysis.evidence.slice(0, 4)) contList.appendChild(el('li', 'text-[#10B981]', e));
  for (const c of analysis.contradictions.slice(0, 5)) contList.appendChild(el('li', 'text-[#F59E0B]', c));
  if (contList.childElementCount === 0) {
    contList.appendChild(el('li', 'text-[#98A2B3]', 'No confirmed evidence available.'));
  }
  reasonsCard.appendChild(contList);

  const newsCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
  newsCard.append(
    el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF] mb-2', 'Fundamental & News Filter'),
    el(
      'div',
      `text-xs font-mono font-semibold mb-2 ${statusColorClass(analysis.news_risk.level === 'BLACKOUT' ? 'FAIL' : analysis.news_risk.level === 'LOW' ? 'PASS' : 'WARN')}`,
      `${statusSymbol(analysis.news_risk.level)} ${analysis.news_risk.level} · Blackout: ${analysis.news_risk.blockNewSetups ? 'ACTIVE' : 'OFF'}`,
    ),
    el('p', 'text-xs text-[#98A2B3] leading-relaxed', analysis.news_risk.potentialRisks[0] ?? analysis.news_risk.disclaimer),
  );
  midGrid.append(confCard, reasonsCard, newsCard);
  host.appendChild(midGrid);

  // Multi-Timeframe Alignment Table (D1 -> M1)
  const mtfWrap = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg overflow-x-auto mb-5');
  const mtfHead = el('div', 'px-4 py-3 border-b border-white/[0.08] flex items-center justify-between');
  mtfHead.append(
    el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF]', 'Top-Down Multi-Timeframe Alignment (Closed Bars Only)'),
    el('span', `text-xs font-mono ${biasClass(analysis.trend_analysis.dominant)}`, `Dominant: ${analysis.trend_analysis.dominant}`),
  );
  const mtfTable = el('table', 'w-full text-left border-collapse text-xs');
  const tHead = el('thead', 'border-b border-white/[0.08] text-[#98A2B3]');
  const hRow = el('tr');
  for (const col of ['TF', 'Role', 'Direction', 'Strength', 'Momentum', 'Volatility', 'Structure', 'S / R', 'Bars']) {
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

  // Market Sessions (DST-aware)
  const sessWrap = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4 mb-5');
  sessWrap.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF] mb-3', 'DST-Aware Trading Sessions'));
  const sGrid = el('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3');
  for (const s of analysis.trend_analysis.sessions) {
    const box = el('div', 'border border-white/[0.06] rounded p-3 bg-[#0E131B]');
    box.append(
      el('div', 'flex items-center justify-between gap-2 text-xs font-medium text-[#E6E9EF] mb-1', undefined),
    );
    (box.firstElementChild as HTMLElement).append(
      el('span', '', s.label),
      el('span', `font-mono text-[10px] ${s.active ? 'text-[#10B981]' : 'text-[#6E788A]'}`, s.active ? 'OPEN' : 'CLOSED'),
    );
    box.append(
      el('div', 'font-mono text-[11px] text-[#98A2B3]', `O: ${s.openPrice ?? '—'} · H: ${s.highPrice ?? '—'} · L: ${s.lowPrice ?? '—'}`),
      el('div', 'font-mono text-[11px] text-[#6E788A] mt-0.5', `Vol: ${s.volatilityLabel} · Break: ${s.rangeBreakout}`),
    );
    sGrid.appendChild(box);
  }
  sessWrap.appendChild(sGrid);
  host.appendChild(sessWrap);

  // AI Explanation Card (Sections A–M)
  const aiCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
  const aiHead = el('div', 'flex flex-wrap items-center justify-between gap-2 mb-2');
  aiHead.append(
    el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF]', 'AI Explanation Layer (Read-Only Over Engine)'),
    el(
      'span',
      `font-mono text-xs ${statusColorClass(analysis.ai_explanation.status)}`,
      `${analysis.ai_explanation.status}${analysis.ai_explanation.model ? ` · ${analysis.ai_explanation.model}` : ''}`,
    ),
  );
  aiCard.appendChild(aiHead);
  if (!analysis.ai_explanation.sections) {
    aiCard.append(el('p', 'text-xs text-[#98A2B3]', analysis.ai_explanation.message));
  } else {
    const secEntries = Object.entries(analysis.ai_explanation.sections);
    const list = el('dl', 'divide-y divide-white/[0.06] text-xs mt-2');
    for (const [k, v] of secEntries) {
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

export function renderBacktestView(
  host: HTMLElement,
  report: BacktestReport | null,
  params: { spread: number; slippage: number; commission: number; latencyBars: number },
  onRun: (next: { spread: number; slippage: number; commission: number; latencyBars: number }) => void,
): void {
  const header = el('div', 'mb-5 flex flex-wrap items-end justify-between gap-4');
  const titleWrap = el('div');
  titleWrap.append(
    el('h1', 'font-[Manrope] text-2xl font-semibold text-[#E6E9EF]', 'Realistic Walk-Forward Backtest'),
    el(
      'p',
      'text-sm text-[#98A2B3] mt-1',
      'Zero look-ahead simulation with 60/20/20 chronological split (Development / Validation / Out-of-Sample Test) including spread, slippage, commission, and latency.',
    ),
  );
  header.appendChild(titleWrap);
  host.appendChild(header);

  // Cost Controls Form
  const form = el('form', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4 mb-5 grid grid-cols-2 md:grid-cols-5 gap-3 items-end');
  const makeInput = (label: string, name: string, value: number, step: string) => {
    const wrap = el('label', 'flex flex-col gap-1 text-xs text-[#98A2B3]');
    wrap.appendChild(document.createTextNode(label));
    const input = document.createElement('input');
    input.type = 'number';
    input.name = name;
    input.step = step;
    input.min = '0';
    input.value = String(value);
    input.className = 'bg-[#0B0E14] border border-white/[0.12] rounded px-2.5 py-1.5 text-xs font-mono text-[#E6E9EF]';
    wrap.appendChild(input);
    return { wrap, input };
  };
  const spreadIn = makeInput('Spread ($)', 'spread', params.spread, '0.05');
  const slipIn = makeInput('Slippage ($)', 'slippage', params.slippage, '0.05');
  const commIn = makeInput('Commission ($)', 'commission', params.commission, '0.05');
  const latIn = makeInput('Latency (bars)', 'latencyBars', params.latencyBars, '1');
  const submitBtn = el(
    'button',
    'px-4 py-2 text-xs font-semibold bg-[#D4AF37] text-[#0B0E14] rounded-md hover:bg-[#E5C65C] cursor-pointer whitespace-nowrap',
    'Run Backtest',
  );
  submitBtn.type = 'submit';
  form.append(spreadIn.wrap, slipIn.wrap, commIn.wrap, latIn.wrap, submitBtn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    onRun({
      spread: Number.parseFloat(spreadIn.input.value) || 0,
      slippage: Number.parseFloat(slipIn.input.value) || 0,
      commission: Number.parseFloat(commIn.input.value) || 0,
      latencyBars: Math.max(1, Number.parseInt(latIn.input.value, 10) || 1),
    });
  });
  host.appendChild(form);

  if (!report) {
    host.appendChild(el('p', 'text-sm text-[#98A2B3]', 'Click Run Backtest to evaluate historical XAUUSD candles.'));
    return;
  }

  const statusCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4 mb-5');
  statusCard.append(
    el('div', `font-mono text-xs font-semibold mb-1 ${statusColorClass(report.status === 'COMPLETED' ? 'PASS' : 'WARN')}`, `${statusSymbol(report.status === 'COMPLETED' ? 'PASS' : 'WARN')} ${report.status}`),
    el('p', 'text-sm text-[#C9D1DF]', report.message),
    el('p', 'text-xs text-[#6E788A] mt-2', report.disclaimer),
  );
  host.appendChild(statusCard);

  const tableWrap = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg overflow-x-auto');
  const table = el('table', 'w-full text-left border-collapse text-xs font-mono tabular-nums');
  const thead = el('thead', 'border-b border-white/[0.08] text-[#98A2B3]');
  const hRow = el('tr');
  for (const col of ['Split', 'Bars', 'Signals', 'Win Rate', 'Profit Factor', 'Expectancy', 'Max DD', 'BUY / SELL']) {
    hRow.appendChild(el('th', 'px-4 py-3 font-medium whitespace-nowrap', col));
  }
  thead.appendChild(hRow);
  const tbody = el('tbody', 'divide-y divide-white/[0.06]');
  const rows = [
    ['Development (60%)', report.splits.development.bars, report.splits.development.metrics],
    ['Validation (20%)', report.splits.validation.bars, report.splits.validation.metrics],
    ['Out-of-Sample Test (20%)', report.splits.outOfSampleTest.bars, report.splits.outOfSampleTest.metrics],
    ['Overall', report.totalBars, report.overall],
  ] as const;
  for (const [label, bars, m] of rows) {
    const tr = el('tr', 'hover:bg-white/[0.02]');
    tr.append(
      el('td', 'px-4 py-3 font-sans font-medium text-[#E6E9EF]', label),
      el('td', 'px-4 py-3 text-[#98A2B3]', String(bars)),
      el('td', 'px-4 py-3 text-[#E6E9EF]', String(m.signals)),
      el('td', 'px-4 py-3 text-[#E6E9EF]', m.winRate !== null ? `${m.winRate}%` : '—'),
      el('td', 'px-4 py-3 text-[#E6E9EF]', m.profitFactor !== null ? String(m.profitFactor) : '—'),
      el('td', 'px-4 py-3 text-[#E6E9EF]', formatUsd(m.expectancy)),
      el('td', 'px-4 py-3 text-[#E6E9EF]', formatUsd(m.maxDrawdown)),
      el('td', 'px-4 py-3 text-[#98A2B3]', `${m.buyStats.signals} / ${m.sellStats.signals}`),
    );
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  tableWrap.appendChild(table);
  host.appendChild(tableWrap);
}
