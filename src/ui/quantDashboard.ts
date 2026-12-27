import {
  QUANT_TIMEFRAMES,
  type HistoricalCoverageReportDto,
  type QuantBacktestV2ReportDto,
  type QuantTimeframe,
  type QuantV2OverviewDto,
  type SeasonalityReportDto,
} from '../quant/types.ts';
import { quantApi, type EvImportReportDto, type ModelsRegistrySnapshot } from '../services/quantApi.ts';
import { saasApi } from '../services/saasApi.ts';
import { el, formatNumber } from './dom.ts';

type QuantSubTab = 'overview' | 'structure' | 'history' | 'seasonality' | 'macro' | 'backtest' | 'models';

export class QuantDashboardController {
  private readonly host: HTMLElement;
  private timeframe: QuantTimeframe = 'M15';
  private subTab: QuantSubTab = 'overview';
  private loading = false;
  private error: string | null = null;
  private isAdmin = false;

  private overview: QuantV2OverviewDto | null = null;
  private coverage: HistoricalCoverageReportDto | null = null;
  private seasonality: SeasonalityReportDto | null = null;
  private backtest: QuantBacktestV2ReportDto | null = null;
  private models: ModelsRegistrySnapshot | null = null;
  private backtestErr: string | null = null;
  private adminActionMsg: string | null = null;
  private importTf: QuantTimeframe = 'H1';
  private importSource = 'Dukascopy XAUUSD CSV';
  private evSelectedFile: File | null = null;
  private evExpectedBars = '';
  private evExpectedSizeBytes = '';
  private evExpectedSha256 = '';
  private evBusyMode: 'preview' | 'commit' | null = null;
  private evError: string | null = null;
  private evPreview: EvImportReportDto | null = null;
  private evReport: EvImportReportDto | null = null;
  private evRecentReports: EvImportReportDto[] = [];
  private btSpread = 0.35;
  private btSlippage = 0.1;

  private readonly Q1_2024_PILOT = '2024-01,2024-02,2024-03';
  private readonly MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

  constructor(host: HTMLElement, options?: { initialSubTab?: QuantSubTab }) {
    this.host = host;
    if (options?.initialSubTab) {
      this.subTab = options.initialSubTab;
    }
  }

  async load(): Promise<void> {
    this.loading = true;
    this.error = null;
    this.render();
    try {
      const [meRes, ov, cov, sea, mod] = await Promise.all([
        saasApi.getMe().catch(() => null),
        quantApi.getOverview(this.timeframe),
        quantApi.getCoverage(),
        quantApi.getSeasonality(this.timeframe),
        quantApi.getModels(),
      ]);
      this.isAdmin = meRes?.user?.role === 'ADMIN';
      this.overview = ov;
      this.coverage = cov;
      this.seasonality = sea;
      this.models = mod;
      if (this.isAdmin) {
        const evList = await quantApi.listEvImports().catch(() => null);
        if (evList) this.evRecentReports = evList.reports;
      }
    } catch (err) {
      this.error = err instanceof Error ? err.message : 'Unable to load Quant Intelligence V2.';
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private async runBacktest(): Promise<void> {
    this.backtestErr = null;
    this.render();
    try {
      this.backtest = await quantApi.getBacktest(this.timeframe, {
        spread: this.btSpread,
        slippage: this.btSlippage,
      });
    } catch (err) {
      this.backtestErr = err instanceof Error ? err.message : 'Backtest V2 failed (sign in required).';
    }
    this.render();
  }

  render(): void {
    this.host.replaceChildren();
    const wrap = el('div', 'space-y-4 sm:space-y-5 max-w-[1440px] mx-auto');

    // Header
    const header = el(
      'div',
      'rounded-xl border border-[#D4AF37]/25 bg-gradient-to-br from-[#12151E]/95 to-[#090B10]/95 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-lg',
    );
    const titleBox = el('div', 'space-y-1 min-w-0');
    const badgeRow = el('div', 'flex flex-wrap items-center gap-2');
    badgeRow.appendChild(
      el(
        'span',
        'px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase rounded bg-[#D4AF37]/15 text-[#F3D574] border border-[#D4AF37]/30',
        'XAUUSD Exclusive',
      ),
    );
    if (this.overview) {
      const dsClass =
        this.overview.dataStatus === 'LIVE'
          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
          : 'bg-amber-500/15 text-amber-300 border-amber-500/30';
      badgeRow.appendChild(el('span', `px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase rounded border ${dsClass}`, this.overview.dataStatus));
      const protClass =
        this.overview.protection.displayStatus === 'OK'
          ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
          : 'bg-red-500/15 text-red-300 border-red-500/30';
      badgeRow.appendChild(
        el('span', `px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase rounded border ${protClass}`, `Gate: ${this.overview.protection.displayStatus}`),
      );
    }
    titleBox.appendChild(badgeRow);
    titleBox.appendChild(el('h1', 'text-xl sm:text-2xl font-bold text-[#F6F0DC] tracking-tight', 'CRYPTOSCAN IA SIGNAL TRADING Quant V2.0'));
    titleBox.appendChild(
      el('p', 'text-xs sm:text-sm text-[#9CA6B8]', 'Multi-timeframe quantitative analysis, non-repainting structure, macro risk shield & validated backtesting — zero fabricated data.'),
    );
    header.appendChild(titleBox);

    const controls = el('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const tfSelect = document.createElement('select');
    tfSelect.className = 'px-3 py-2 rounded-lg bg-[#0D1017] border border-white/15 text-xs font-semibold text-[#E8ECF4] focus:outline-none focus:border-[#D4AF37]';
    for (const tf of QUANT_TIMEFRAMES) {
      const opt = document.createElement('option');
      opt.value = tf;
      opt.textContent = tf;
      opt.selected = tf === this.timeframe;
      tfSelect.appendChild(opt);
    }
    tfSelect.addEventListener('change', () => {
      this.timeframe = tfSelect.value as QuantTimeframe;
      void this.load();
    });
    const refreshBtn = el(
      'button',
      'px-3.5 py-2 rounded-lg bg-[#D4AF37] text-[#090B10] text-xs font-bold hover:bg-[#E5C454] transition cursor-pointer',
      this.loading ? 'Refreshing…' : 'Refresh Engine',
    );
    refreshBtn.type = 'button';
    refreshBtn.disabled = this.loading;
    refreshBtn.addEventListener('click', () => void this.load());
    controls.append(tfSelect, refreshBtn);
    header.appendChild(controls);
    wrap.appendChild(header);

    // Sub-tabs
    const nav = el('div', 'flex gap-1.5 overflow-x-auto pb-1');
    const subTabs: Array<{ id: QuantSubTab; label: string }> = [
      { id: 'overview', label: 'Decision & Gates' },
      { id: 'structure', label: 'Structure & MTF' },
      { id: 'macro', label: 'Macro News Shield' },
      { id: 'history', label: '10Y History (2016–2025)' },
      { id: 'seasonality', label: 'Seasonality' },
      { id: 'backtest', label: 'Walk-Forward BT v2' },
      { id: 'models', label: 'Adaptive Models' },
    ];
    for (const t of subTabs) {
      const active = this.subTab === t.id;
      const btn = el(
        'button',
        active
          ? 'px-3 py-2 rounded-lg text-xs font-bold bg-[#D4AF37]/20 text-[#F3D574] border border-[#D4AF37]/40 whitespace-nowrap cursor-pointer'
          : 'px-3 py-2 rounded-lg text-xs font-medium bg-[#10131C] text-[#9CA6B8] border border-white/10 hover:text-white whitespace-nowrap cursor-pointer',
        t.label,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.subTab = t.id;
        this.render();
        if (t.id === 'backtest' && !this.backtest && !this.backtestErr) {
          void this.runBacktest();
        }
      });
      nav.appendChild(btn);
    }
    wrap.appendChild(nav);

    if (this.error) {
      wrap.appendChild(el('div', 'p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-red-200 text-sm', this.error));
      this.host.appendChild(wrap);
      return;
    }

    if (this.loading && !this.overview) {
      wrap.appendChild(el('div', 'p-8 rounded-xl border border-white/10 bg-[#0D1017] text-center text-sm text-[#9CA6B8]', 'Loading Quant Intelligence Engine V2.0…'));
      this.host.appendChild(wrap);
      return;
    }

    switch (this.subTab) {
      case 'overview':
        this.renderOverview(wrap);
        break;
      case 'structure':
        this.renderStructure(wrap);
        break;
      case 'macro':
        this.renderMacro(wrap);
        break;
      case 'history':
        this.renderHistory(wrap);
        break;
      case 'seasonality':
        this.renderSeasonality(wrap);
        break;
      case 'backtest':
        this.renderBacktest(wrap);
        break;
      case 'models':
        this.renderModels(wrap);
        break;
    }

    this.host.appendChild(wrap);
  }

  private renderOverview(wrap: HTMLElement): void {
    const ov = this.overview;
    if (!ov) return;
    const sig = ov.signal;

    // Live telemetry strip
    const strip = el('div', 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5');
    const kpi = (label: string, value: string, sub?: string) => {
      const card = el('div', 'rounded-xl border border-white/10 bg-[#0D1017]/90 p-3 min-w-0');
      card.appendChild(el('div', 'text-[10px] uppercase tracking-wider text-[#8C96A8]', label));
      card.appendChild(el('div', 'text-sm sm:text-base font-bold text-[#F3F6FA] tabular-nums mt-0.5 truncate', value));
      if (sub) card.appendChild(el('div', 'text-[10px] text-[#788296] truncate', sub));
      return card;
    };
    strip.append(
      kpi('XAUUSD Price', ov.livePrice !== null ? `$${formatNumber(ov.livePrice, 2)}` : '—', ov.dataStatus),
      kpi('Live Spread', ov.liveSpread !== null ? `$${formatNumber(ov.liveSpread, 2)}` : 'N/A', 'Quote bid/ask'),
      kpi('Session', ov.currentSession.replace(/_/g, ' '), ov.timestampAlgiers),
      kpi('Volatility', ov.indicators.volatilityRegime, ov.indicators.relativeVolatility !== null ? `${ov.indicators.relativeVolatility}× avg ATR` : '—'),
      kpi('Macro Risk', ov.macro.riskLevel.replace(/_/g, ' '), ov.macro.noTradeProtectionActive ? 'NO_TRADE active' : 'Monitoring'),
      kpi('Model Ver', ov.model.version, `${ov.model.validationSamples} OOS samples`),
    );
    wrap.appendChild(strip);

    // Decision + 8-point protection
    const topGrid = el('div', 'grid grid-cols-1 lg:grid-cols-12 gap-4');

    const sigCard = el('div', 'lg:col-span-7 rounded-xl border border-[#D4AF37]/30 bg-[#0D1017] p-4 sm:p-5 space-y-4');
    const sigTop = el('div', 'flex flex-wrap items-start justify-between gap-3');
    const dirColor =
      sig.direction === 'BUY'
        ? 'text-emerald-300 bg-emerald-500/15 border-emerald-500/35'
        : sig.direction === 'SELL'
          ? 'text-red-300 bg-red-500/15 border-red-500/35'
          : 'text-[#F3D574] bg-[#D4AF37]/15 border-[#D4AF37]/35';
    const leftTitle = el('div', 'space-y-1');
    leftTitle.appendChild(el('div', 'text-xs uppercase tracking-wider text-[#9CA6B8]', `AI Quant Decision · ${ov.primaryTimeframe}`));
    leftTitle.appendChild(el('div', `inline-flex items-center px-3 py-1 rounded-lg border text-lg font-black tracking-wide ${dirColor}`, sig.direction));
    sigTop.appendChild(leftTitle);

    const probBox = el('div', 'text-right space-y-0.5');
    probBox.appendChild(el('div', 'text-[10px] uppercase tracking-wider text-[#8C96A8]', 'Calibrated Win Prob.'));
    probBox.appendChild(
      el(
        'div',
        'text-lg font-bold text-[#F3F6FA] tabular-nums',
        sig.calibratedProbability !== null ? `${Math.round(sig.calibratedProbability * 100)}%` : 'Withheld',
      ),
    );
    probBox.appendChild(
      el(
        'div',
        'text-[10px] text-[#9CA6B8]',
        `Raw score: ${sig.rawModelConfidence}/100 · ${sig.calibrationStatus === 'OUT_OF_SAMPLE_CALIBRATED' ? 'OOS Validated' : 'Unvalidated heuristic'}`,
      ),
    );
    sigTop.appendChild(probBox);
    sigCard.appendChild(sigTop);

    const levels = el('div', 'grid grid-cols-2 sm:grid-cols-5 gap-2');
    const lvl = (label: string, val: number | null, accent = 'text-white') => {
      const box = el('div', 'rounded-lg bg-white/[0.03] border border-white/10 p-2.5');
      box.appendChild(el('div', 'text-[10px] text-[#8C96A8] uppercase', label));
      box.appendChild(el('div', `text-sm font-bold tabular-nums mt-0.5 ${accent}`, val !== null ? `$${formatNumber(val, 2)}` : '—'));
      return box;
    };
    levels.append(
      lvl('Entry', sig.entryPrice, 'text-[#F3D574]'),
      lvl('Stop Loss', sig.stopLoss, 'text-red-300'),
      lvl('TP1', sig.tp1, 'text-emerald-300'),
      lvl('TP2', sig.tp2, 'text-emerald-300'),
      lvl('TP3', sig.tp3, 'text-emerald-300'),
    );
    sigCard.appendChild(levels);

    const metaRow = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs');
    const reasonsCol = el('div', 'space-y-1.5');
    reasonsCol.appendChild(el('div', 'font-bold text-[#E8ECF4]', 'Supporting Reasons'));
    const rList = el('ul', 'space-y-1 text-[#A7B1C2] list-disc pl-4');
    for (const r of sig.reasons) rList.appendChild(el('li', '', r));
    if (sig.reasons.length === 0) rList.appendChild(el('li', '', 'Insufficient confluence signals.'));
    reasonsCol.appendChild(rList);

    const invCol = el('div', 'space-y-1.5');
    invCol.appendChild(el('div', 'font-bold text-[#E8ECF4]', 'Invalidation / Protection Rules'));
    const iList = el('ul', 'space-y-1 text-amber-200/90 list-disc pl-4');
    for (const inv of sig.invalidations) iList.appendChild(el('li', '', inv));
    invCol.appendChild(iList);
    metaRow.append(reasonsCol, invCol);
    sigCard.appendChild(metaRow);
    topGrid.appendChild(sigCard);

    // 8-point protection gate
    const gateCard = el('div', 'lg:col-span-5 rounded-xl border border-white/10 bg-[#0D1017] p-4 sm:p-5 space-y-2.5');
    gateCard.appendChild(el('div', 'text-sm font-bold text-[#F3F6FA]', '8-Point Live Signal Protection'));
    for (const chk of ov.protection.checks) {
      const row = el('div', 'flex items-start gap-2.5 text-xs p-2 rounded-lg bg-white/[0.025] border border-white/[0.06]');
      row.appendChild(el('span', chk.passed ? 'text-emerald-400 font-bold shrink-0' : 'text-red-400 font-bold shrink-0', chk.passed ? '✓' : '✕'));
      const txt = el('div', 'min-w-0');
      txt.appendChild(el('div', 'font-semibold text-[#E8ECF4]', chk.label));
      txt.appendChild(el('div', 'text-[11px] text-[#8C96A8]', chk.detail));
      row.appendChild(txt);
      gateCard.appendChild(row);
    }
    topGrid.appendChild(gateCard);
    wrap.appendChild(topGrid);

    // Indicator snapshot
    const ind = ov.indicators;
    const indCard = el('div', 'rounded-xl border border-white/10 bg-[#0D1017] p-4 sm:p-5 space-y-3');
    indCard.appendChild(el('div', 'text-sm font-bold text-[#F3F6FA]', 'Quantitative Indicator Engine (Closed Candles Only)'));
    const indGrid = el('div', 'grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs');
    const indItem = (l: string, v: string) => {
      const b = el('div', 'rounded-lg bg-white/[0.03] border border-white/[0.07] p-2.5');
      b.appendChild(el('div', 'text-[10px] text-[#8C96A8]', l));
      b.appendChild(el('div', 'font-bold text-[#F3F6FA] tabular-nums mt-0.5', v));
      return b;
    };
    indGrid.append(
      indItem('EMA 20', ind.ema20 !== null ? formatNumber(ind.ema20, 2) : '—'),
      indItem('EMA 50', ind.ema50 !== null ? formatNumber(ind.ema50, 2) : '—'),
      indItem('EMA 200', ind.ema200 !== null ? formatNumber(ind.ema200, 2) : '—'),
      indItem('RSI (14)', ind.rsi14 !== null ? formatNumber(ind.rsi14, 1) : '—'),
      indItem('ADX (14)', ind.adx14 !== null ? formatNumber(ind.adx14, 1) : '—'),
      indItem('ATR (14)', ind.atr14 !== null ? formatNumber(ind.atr14, 2) : '—'),
      indItem('MACD Hist', ind.macdHistogram !== null ? formatNumber(ind.macdHistogram, 3) : '—'),
      indItem('Momentum (10)', ind.momentum10 !== null ? `${formatNumber(ind.momentum10, 2)}%` : '—'),
      indItem('VWAP', ind.vwap !== null ? formatNumber(ind.vwap, 2) : 'Withheld'),
      indItem('Body Ratio', ind.candleBodyRatio !== null ? `${Math.round(ind.candleBodyRatio * 100)}%` : '—'),
      indItem('Upper Wick', ind.upperWickRatio !== null ? `${Math.round(ind.upperWickRatio * 100)}%` : '—'),
      indItem('Lower Wick', ind.lowerWickRatio !== null ? `${Math.round(ind.lowerWickRatio * 100)}%` : '—'),
    );
    indCard.appendChild(indGrid);
    indCard.appendChild(el('div', 'text-[11px] text-[#8C96A8]', `VWAP Note: ${ind.vwapNote}`));
    wrap.appendChild(indCard);

    // Honest missing dependencies notice
    if (ov.missingDependencies.length > 0) {
      const warn = el('div', 'rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-4 space-y-1.5');
      warn.appendChild(el('div', 'text-xs font-bold uppercase tracking-wider text-amber-300', 'Honest Data & Dependency Notes'));
      const ul = el('ul', 'list-disc pl-4 space-y-1 text-xs text-amber-100/85');
      for (const m of ov.missingDependencies) ul.appendChild(el('li', '', m));
      warn.appendChild(ul);
      wrap.appendChild(warn);
    }
  }

  private renderStructure(wrap: HTMLElement): void {
    const ov = this.overview;
    if (!ov) return;

    const mtfCard = el('div', 'rounded-xl border border-white/10 bg-[#0D1017] p-4 sm:p-5 space-y-3');
    mtfCard.appendChild(
      el(
        'div',
        'flex flex-wrap items-center justify-between gap-2',
      ),
    );
    const hdr = mtfCard.firstChild as HTMLElement;
    hdr.appendChild(el('div', 'text-sm font-bold text-[#F3F6FA]', 'Hierarchical Multi-Timeframe Alignment (D1 → M1)'));
    hdr.appendChild(
      el(
        'div',
        'text-xs font-semibold text-[#F3D574]',
        `Bias: ${ov.mtf.overallBias} · Score ${ov.mtf.alignmentScore}/100 · Penalty -${ov.mtf.confidencePenalty}`,
      ),
    );

    const grid = el('div', 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5');
    for (const r of ov.mtf.rows) {
      const cls =
        r.trend === 'BULLISH'
          ? 'border-emerald-500/30 bg-emerald-500/[0.07]'
          : r.trend === 'BEARISH'
            ? 'border-red-500/30 bg-red-500/[0.07]'
            : 'border-white/10 bg-white/[0.025]';
      const c = el('div', `rounded-lg border p-3 ${cls}`);
      c.appendChild(el('div', 'text-xs font-bold text-[#F3F6FA]', `${r.timeframe} (${Math.round(r.weight * 100)}%)`));
      c.appendChild(el('div', 'text-[10px] text-[#9CA6B8]', r.role));
      c.appendChild(el('div', 'text-sm font-extrabold mt-1 text-white', r.trend));
      c.appendChild(el('div', 'text-[10px] text-[#8C96A8]', `${r.barCount} closed bars`));
      grid.appendChild(c);
    }
    mtfCard.appendChild(grid);
    wrap.appendChild(mtfCard);

    const stCard = el('div', 'rounded-xl border border-white/10 bg-[#0D1017] p-4 sm:p-5 space-y-3');
    stCard.appendChild(el('div', 'text-sm font-bold text-[#F3F6FA]', 'Non-Repainting Market Structure Events'));
    const tblWrap = el('div', 'overflow-x-auto');
    const table = el('table', 'w-full text-xs text-left');
    const thead = el('thead', 'text-[10px] uppercase text-[#8C96A8] border-b border-white/10');
    const hr = el('tr');
    for (const h of ['Type', 'Direction', 'Level / Zone', 'Status', 'UTC', 'Criteria']) {
      hr.appendChild(el('th', 'py-2 pr-3', h));
    }
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = el('tbody', 'divide-y divide-white/[0.06]');
    for (const ev of ov.structureEvents) {
      const tr = el('tr');
      tr.appendChild(el('td', 'py-2 pr-3 font-bold text-[#F3D574] whitespace-nowrap', ev.type));
      tr.appendChild(
        el(
          'td',
          `py-2 pr-3 font-semibold ${ev.direction === 'BULLISH' ? 'text-emerald-300' : ev.direction === 'BEARISH' ? 'text-red-300' : 'text-[#9CA6B8]'}`,
          ev.direction,
        ),
      );
      const lvlTxt = ev.zoneLow !== undefined && ev.zoneHigh !== undefined ? `$${formatNumber(ev.zoneLow, 2)}–$${formatNumber(ev.zoneHigh, 2)}` : `$${formatNumber(ev.priceLevel, 2)}`;
      tr.appendChild(el('td', 'py-2 pr-3 tabular-nums text-white whitespace-nowrap', lvlTxt));
      tr.appendChild(el('td', 'py-2 pr-3 text-[#C9D1DF]', ev.confirmationStatus));
      tr.appendChild(el('td', 'py-2 pr-3 text-[#8C96A8] whitespace-nowrap', ev.timestampUtc.slice(0, 19).replace('T', ' ')));
      tr.appendChild(el('td', 'py-2 text-[#9CA6B8]', ev.criteria));
      tbody.appendChild(tr);
    }
    if (ov.structureEvents.length === 0) {
      const tr = el('tr');
      const td = el('td', 'py-4 text-center text-[#8C96A8]', 'No confirmed structure events on current closed bars.');
      td.colSpan = 6;
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    tblWrap.appendChild(table);
    stCard.appendChild(tblWrap);
    wrap.appendChild(stCard);
  }

  private renderMacro(wrap: HTMLElement): void {
    const macro = this.overview?.macro;
    if (!macro) return;

    const card = el('div', 'rounded-xl border border-white/10 bg-[#0D1017] p-4 sm:p-5 space-y-4');
    card.appendChild(el('div', 'text-sm font-bold text-[#F3F6FA]', `Macroeconomic News Intelligence · Risk: ${macro.riskLevel}`));
    const badges = el('div', 'flex flex-wrap gap-1.5');
    for (const c of macro.trackedCategories) {
      badges.appendChild(el('span', 'px-2 py-0.5 text-[10px] rounded border border-white/10 bg-white/[0.04] text-[#C9D1DF]', c.replace(/_/g, ' ')));
    }
    card.appendChild(badges);

    const flags = el('div', 'grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs');
    const flag = (label: string, active: boolean) => {
      const b = el('div', `rounded-lg border p-3 ${active ? 'border-red-500/35 bg-red-500/10 text-red-200' : 'border-emerald-500/20 bg-emerald-500/[0.05] text-emerald-200'}`);
      b.appendChild(el('div', 'font-bold', label));
      b.appendChild(el('div', 'text-[11px] opacity-85 mt-0.5', active ? 'DETECTED — protection triggered' : 'Normal'));
      return b;
    };
    flags.append(
      flag('Abnormal Spread', macro.abnormalSpreadDetected),
      flag('Abnormal Volatility', macro.abnormalVolatilityDetected),
      flag('Price Gap (>1.5× ATR)', macro.priceGapDetected),
    );
    card.appendChild(flags);

    if (macro.events.length === 0) {
      card.appendChild(el('div', 'p-4 rounded-lg border border-white/10 bg-white/[0.02] text-xs text-[#9CA6B8]', 'No live macro release headlines currently returned. Configure FRED_API_KEY, FINNHUB_API_KEY, or NEWSAPI_API_KEY on the server to populate this stream.'));
    } else {
      const list = el('div', 'space-y-2');
      for (const e of macro.events) {
        const row = el('div', 'p-3 rounded-lg border border-white/10 bg-white/[0.02] text-xs space-y-1');
        row.appendChild(el('div', 'font-bold text-[#F3F6FA]', `[${e.impact}] ${e.label} — ${e.title}`));
        row.appendChild(el('div', 'text-[11px] text-[#8C96A8]', `UTC: ${e.timestampUtc ?? '—'} · Algiers: ${e.timestampAlgiers ?? '—'} · Surprise: ${e.surprise ?? 'N/A'} (${e.source})`));
        list.appendChild(row);
      }
      card.appendChild(list);
    }
    card.appendChild(el('div', 'text-[11px] text-amber-200/80', macro.disclaimer));
    wrap.appendChild(card);
  }

  private renderHistory(wrap: HTMLElement): void {
    const cov = this.coverage;
    if (!cov) return;

    const card = el('div', 'rounded-xl border border-white/10 bg-[#0D1017] p-4 sm:p-5 space-y-4');
    const hdr = el('div', 'flex flex-wrap items-center justify-between gap-2');
    hdr.appendChild(el('div', 'text-sm font-bold text-[#F3F6FA]', '10-Year Historical XAUUSD Coverage (2016-01-01 → 2025-12-31)'));
    hdr.appendChild(
      el(
        'span',
        `text-xs font-bold px-2 py-0.5 rounded border ${cov.overallCompletenessPct >= 100 ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300' : 'border-amber-500/35 bg-amber-500/15 text-amber-300'}`,
        cov.overallCompletenessPct >= 100 ? 'Complete: 100%' : `Incomplete: ${cov.overallCompletenessPct}%`,
      ),
    );
    card.appendChild(hdr);

    // Honest completion banner — never claim completeness before real upload & validation
    const m1Cov = cov.timeframes.find((t) => t.timeframe === 'M1');
    const isComplete = cov.overallCompletenessPct >= 100;
    const honestyBanner = el(
      'div',
      isComplete
        ? 'rounded-lg border border-emerald-500/30 bg-emerald-500/[0.07] p-3 text-xs text-emerald-200'
        : 'rounded-lg border border-amber-500/30 bg-amber-500/[0.07] p-3 text-xs text-amber-100/95 space-y-1',
    );
    if (isComplete) {
      honestyBanner.appendChild(el('div', 'font-bold', 'Validated 2016–2025 archive coverage reached 100%.'));
    } else {
      honestyBanner.appendChild(
        el(
          'div',
          'font-bold text-amber-300',
          'Dataset NOT complete — awaiting real uploaded & validated historical files',
        ),
      );
      honestyBanner.appendChild(
        el(
          'div',
          'text-[11px] text-amber-100/85',
          `Current M1 archived bars: ${(m1Cov?.barCount ?? 0).toLocaleString()} (${m1Cov?.coveredMonths ?? 0}/120 months). No synthetic candles, Ask prices, or spreads are ever generated.`,
        ),
      );
    }
    card.appendChild(honestyBanner);

    const grid = el('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5');
    for (const tf of cov.timeframes) {
      const statusCls =
        tf.status === 'COMPLETE'
          ? 'border-emerald-500/35 text-emerald-300'
          : tf.status === 'PARTIAL'
            ? 'border-amber-500/35 text-amber-300'
            : 'border-red-500/30 text-red-300';
      const box = el('div', 'rounded-lg border border-white/10 bg-white/[0.025] p-3 space-y-1.5');
      const top = el('div', 'flex items-center justify-between');
      top.appendChild(el('span', 'text-sm font-bold text-white', tf.timeframe));
      top.appendChild(el('span', `text-[10px] font-bold px-1.5 py-0.5 rounded border ${statusCls}`, tf.status));
      box.appendChild(top);
      box.appendChild(el('div', 'text-xs text-[#C9D1DF] tabular-nums', `${tf.barCount.toLocaleString()} bars · ${tf.completenessPct}%`));
      box.appendChild(el('div', 'text-[10px] text-[#8C96A8]', `${tf.coveredMonths}/120 months · Bid/Ask: ${tf.hasBidAsk ? 'Yes' : 'No'}`));
      box.appendChild(el('div', 'text-[10px] text-[#788296]', `${tf.missingPeriods.length} missing period(s)`));
      grid.appendChild(box);
    }
    card.appendChild(grid);

    const guide = el('ul', 'list-disc pl-4 space-y-1 text-xs text-[#9CA6B8]');
    for (const s of cov.setupInstructions) guide.appendChild(el('li', '', s));
    card.appendChild(guide);

    if (this.isAdmin) {
      const imp = el('div', 'mt-3 pt-4 border-t border-white/10 space-y-3');
      imp.appendChild(el('div', 'text-xs font-bold uppercase tracking-wider text-[#F3D574]', 'Admin Historical CSV Importer (Dukascopy / OHLC Bid-Ask)'));
      const row = el('div', 'flex flex-wrap items-center gap-2');
      const sel = document.createElement('select');
      sel.className = 'px-2.5 py-1.5 rounded bg-[#090B10] border border-white/15 text-xs text-white';
      for (const tf of QUANT_TIMEFRAMES) {
        const o = document.createElement('option');
        o.value = tf;
        o.textContent = tf;
        o.selected = tf === this.importTf;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        this.importTf = sel.value as QuantTimeframe;
      });
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '.csv,.txt';
      fileInput.className = 'text-xs text-[#C9D1DF]';
      const uploadBtn = el('button', 'px-3 py-1.5 rounded bg-[#D4AF37] text-[#090B10] text-xs font-bold cursor-pointer', 'Import CSV');
      uploadBtn.type = 'button';
      uploadBtn.addEventListener('click', () => {
        const file = fileInput.files?.[0];
        if (!file) {
          this.adminActionMsg = 'Select a Dukascopy or OHLC CSV file first.';
          this.render();
          return;
        }
        void (async () => {
          try {
            const text = await file.text();
            const res = await quantApi.importHistoryCsv(this.importTf, text, this.importSource);
            this.adminActionMsg = `Imported ${res.parsedRows} parsed / ${res.addedRows} new bars into ${res.timeframe} (total ${res.totalBars}).`;
            await this.load();
          } catch (err) {
            this.adminActionMsg = `Import error: ${err instanceof Error ? err.message : String(err)}`;
            this.render();
          }
        })();
      });
      row.append(sel, fileInput, uploadBtn);
      imp.appendChild(row);
      if (this.adminActionMsg) {
        imp.appendChild(el('div', 'text-xs text-emerald-300', this.adminActionMsg));
      }
      card.appendChild(imp);

      this.renderEvImporter(card);
    }
    wrap.appendChild(card);
  }

  private renderEvImporter(parent: HTMLElement): void {
    const box = el(
      'div',
      'mt-4 pt-5 border-t border-[#D4AF37]/30 space-y-4',
    );

    const hdr = el('div', 'flex flex-wrap items-start justify-between gap-2');
    const titleGrp = el('div', 'space-y-1 min-w-0');
    titleGrp.appendChild(
      el(
        'div',
        'text-sm font-bold uppercase tracking-wider text-[#F3D574]',
        'EV Trading Labs Manual Importer (.json.gz)',
      ),
    );
    titleGrp.appendChild(
      el(
        'p',
        'text-xs text-[#A7B1C2]',
        'Upload XAUUSD_2024.json.gz directly from your Android phone or computer. Workflow strictly requires preview & validation before committing.',
      ),
    );
    hdr.appendChild(titleGrp);
    hdr.appendChild(
      el(
        'span',
        'px-2.5 py-1 text-[10px] font-bold rounded border border-[#D4AF37]/40 bg-[#D4AF37]/15 text-[#F3D574] whitespace-nowrap',
        'Pilot Locked: Jan–Mar 2024 Only',
      ),
    );
    box.appendChild(hdr);

    // 3-Step progress strip
    const stepStrip = el('div', 'grid grid-cols-3 gap-2 text-[10px] sm:text-xs');
    const stepBadge = (num: string, label: string, state: 'done' | 'active' | 'idle') => {
      const cls =
        state === 'done'
          ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
          : state === 'active'
            ? 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F3D574]'
            : 'border-white/10 bg-white/[0.02] text-[#8C96A8]';
      const s = el('div', `rounded-lg border px-2 py-2 text-center font-semibold leading-tight ${cls}`);
      s.appendChild(el('div', 'font-bold', `${num}. ${label}`));
      return s;
    };
    const s1Done = this.evSelectedFile !== null;
    const s2Done = this.evPreview !== null && this.evPreview.status === 'PREVIEW_READY';
    const s3Done = this.evReport !== null && this.evReport.status === 'COMMITTED';
    stepStrip.append(
      stepBadge('1', 'Select File', s1Done ? 'done' : 'active'),
      stepBadge('2', 'Preview & Validate', s2Done ? 'done' : s1Done ? 'active' : 'idle'),
      stepBadge('3', 'Commit Pilot', s3Done ? 'done' : s2Done ? 'active' : 'idle'),
    );
    box.appendChild(stepStrip);

    // Locked Pilot Months display (cannot accidentally import extra months/years)
    const pilotBar = el(
      'div',
      'rounded-lg border border-white/10 bg-[#090B10] p-3 flex flex-wrap items-center justify-between gap-2 text-xs',
    );
    const chips = el('div', 'flex flex-wrap items-center gap-1.5');
    chips.appendChild(el('span', 'text-[10px] uppercase tracking-wider text-[#8C96A8] mr-1', 'Active Pilot Months (UTC):'));
    for (const m of ['2024-01 (Jan)', '2024-02 (Feb)', '2024-03 (Mar)']) {
      chips.appendChild(
        el(
          'span',
          'px-2 py-0.5 rounded border border-[#D4AF37]/30 bg-[#D4AF37]/10 text-[#F3D574] text-[11px] font-bold',
          m,
        ),
      );
    }
    pilotBar.appendChild(chips);
    pilotBar.appendChild(
      el(
        'span',
        'text-[10px] text-[#9CA6B8]',
        '2024-04 onward & other years are ignored automatically.',
      ),
    );
    box.appendChild(pilotBar);

    // Step 1: Android-compatible touch-friendly file picker
    const uploadZone = el(
      'label',
      'block rounded-xl border-2 border-dashed border-[#D4AF37]/35 bg-[#090B10]/90 hover:border-[#D4AF37]/65 active:border-[#D4AF37] p-4 sm:p-5 cursor-pointer transition',
    );
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    // Android Chrome / WebView / Files app compatibility: include MIME types + wildcard so .json.gz is never greyed out
    fileInput.accept = '.gz,.json,application/gzip,application/x-gzip,application/octet-stream,application/json,*/*';
    fileInput.className = 'sr-only';
    fileInput.addEventListener('change', () => {
      const f = fileInput.files?.[0] ?? null;
      this.evError = null;
      this.evPreview = null;
      if (f && f.size > this.MAX_UPLOAD_BYTES) {
        this.evSelectedFile = null;
        this.evError = `File size (${(f.size / (1024 * 1024)).toFixed(2)} MB) exceeds the 25 MB upload limit. Please upload a compressed .json.gz file.`;
      } else {
        this.evSelectedFile = f;
      }
      this.render();
    });
    uploadZone.appendChild(fileInput);

    const uzBody = el('div', 'text-center space-y-1.5 min-h-[56px] flex flex-col items-center justify-center');
    if (this.evSelectedFile) {
      const sizeMb = this.evSelectedFile.size >= 1024 * 1024
        ? `${(this.evSelectedFile.size / (1024 * 1024)).toFixed(2)} MB`
        : `${Math.max(1, Math.round(this.evSelectedFile.size / 1024))} KB`;
      uzBody.appendChild(el('div', 'text-sm font-bold text-emerald-300 break-all', `Selected: ${this.evSelectedFile.name}`));
      uzBody.appendChild(
        el(
          'div',
          'text-[11px] text-[#9CA6B8]',
          `${sizeMb} · ${this.evSelectedFile.name.toLowerCase().endsWith('.gz') ? 'GZIP archive (.gz)' : 'JSON / raw upload'} · Tap to choose a different file`,
        ),
      );
    } else {
      uzBody.appendChild(el('div', 'text-sm font-bold text-[#F3D574]', 'Tap to Select XAUUSD_2024.json.gz'));
      uzBody.appendChild(
        el(
          'div',
          'text-[11px] text-[#9CA6B8]',
          'Android & desktop supported (up to 25 MB compressed .json.gz). GZIP header & schema are verified strictly on the server.',
        ),
      );
      uzBody.appendChild(
        el(
          'div',
          'text-[10px] text-[#788296]',
          'Android tip: If the file looks greyed out in your picker, choose "All files" or open Downloads via the Files app.',
        ),
      );
    }
    uploadZone.appendChild(uzBody);
    box.appendChild(uploadZone);

    // Optional provider metadata comparison inputs
    const formGrid = el('div', 'grid grid-cols-1 sm:grid-cols-3 gap-2.5');
    const makeField = (label: string, value: string, placeholder: string, onInput: (v: string) => void) => {
      const f = el('label', 'block space-y-1 min-w-0');
      f.appendChild(el('span', 'block text-[10px] uppercase tracking-wider text-[#8C96A8]', label));
      const input = document.createElement('input');
      input.type = 'text';
      input.value = value;
      input.placeholder = placeholder;
      input.className = 'w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#090B10] border border-white/15 text-xs text-white focus:outline-none focus:border-[#D4AF37]';
      input.addEventListener('input', () => onInput(input.value));
      f.appendChild(input);
      return f;
    };
    formGrid.append(
      makeField('Expected Bars (Optional)', this.evExpectedBars, 'e.g. 371000', (v) => {
        this.evExpectedBars = v;
      }),
      makeField('Expected Size Bytes (Opt.)', this.evExpectedSizeBytes, 'e.g. 8451234', (v) => {
        this.evExpectedSizeBytes = v;
      }),
      makeField('Expected SHA-256 (Optional)', this.evExpectedSha256, '64-hex checksum', (v) => {
        this.evExpectedSha256 = v;
      }),
    );
    box.appendChild(formGrid);

    // Action Buttons (touch-friendly 44px height)
    const runUpload = (mode: 'preview' | 'commit') => {
      const file = this.evSelectedFile;
      if (!file) {
        this.evError = 'Select XAUUSD_2024.json.gz first.';
        this.render();
        return;
      }
      this.evBusyMode = mode;
      this.evError = null;
      this.render();
      void (async () => {
        try {
          const expBars = this.evExpectedBars.trim() ? Number(this.evExpectedBars.trim()) : undefined;
          const expSize = this.evExpectedSizeBytes.trim() ? Number(this.evExpectedSizeBytes.trim()) : undefined;
          const { report } = await quantApi.importEvJsonGz(file, {
            mode,
            months: this.Q1_2024_PILOT,
            expectedBars: expBars,
            expectedSizeBytes: expSize,
            expectedSha256: this.evExpectedSha256,
          });
          if (mode === 'preview') {
            this.evPreview = report;
            this.render();
          } else {
            this.evReport = report;
            this.evPreview = null;
            if (report.status === 'COMMITTED') {
              await this.load();
            } else {
              this.render();
            }
          }
        } catch (err) {
          this.evError = err instanceof Error ? err.message : String(err);
          this.render();
        } finally {
          this.evBusyMode = null;
          this.render();
        }
      })();
    };

    const actionRow = el('div', 'flex flex-col sm:flex-row flex-wrap gap-2.5');
    const previewBtn = el(
      'button',
      'min-h-[44px] flex-1 sm:flex-none px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#090B10] text-xs font-extrabold hover:bg-[#E5C454] transition cursor-pointer disabled:opacity-45',
      this.evBusyMode === 'preview' ? 'Inspecting & Validating…' : 'Step 2: Preview & Validate Dataset',
    );
    previewBtn.type = 'button';
    previewBtn.disabled = !this.evSelectedFile || this.evBusyMode !== null;
    previewBtn.addEventListener('click', () => runUpload('preview'));
    actionRow.appendChild(previewBtn);

    if (this.evSelectedFile) {
      const clearBtn = el(
        'button',
        'min-h-[44px] px-4 py-2.5 rounded-lg border border-white/15 bg-white/[0.04] text-xs font-semibold text-[#C9D1DF] hover:text-white cursor-pointer',
        'Clear File',
      );
      clearBtn.type = 'button';
      clearBtn.disabled = this.evBusyMode !== null;
      clearBtn.addEventListener('click', () => {
        this.evSelectedFile = null;
        this.evPreview = null;
        this.evError = null;
        this.render();
      });
      actionRow.appendChild(clearBtn);
    }
    box.appendChild(actionRow);

    if (this.evError) {
      box.appendChild(el('div', 'p-3 rounded-lg border border-red-500/35 bg-red-500/10 text-xs text-red-200', this.evError));
    }

    // Step 2: Pre-commit Dataset Preview Card
    if (this.evPreview) {
      const pvCard = el('div', 'rounded-xl border border-[#D4AF37]/40 bg-[#0D1017] p-3.5 sm:p-4 space-y-3');
      const pvTop = el('div', 'flex flex-wrap items-center justify-between gap-2');
      pvTop.appendChild(
        el(
          'div',
          'text-xs font-bold uppercase tracking-wider text-[#F3D574]',
          'Pre-Commit Dataset Preview (Nothing Committed Yet)',
        ),
      );
      pvTop.appendChild(
        el(
          'span',
          'text-[10px] text-[#9CA6B8]',
          'Inspect schema, monthly counts, sample candles & spread integrity before committing.',
        ),
      );
      pvCard.appendChild(pvTop);
      pvCard.appendChild(this.renderEvReportCard(this.evPreview, true));

      const commitRow = el('div', 'flex flex-col sm:flex-row gap-2.5 pt-2 border-t border-white/10');
      const canCommit = this.evPreview.status === 'PREVIEW_READY' && this.evSelectedFile !== null && this.evBusyMode === null;
      const commitBtn = el(
        'button',
        'min-h-[44px] flex-1 px-4 py-2.5 rounded-lg bg-emerald-500 text-[#06120B] text-xs font-extrabold hover:bg-emerald-400 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
        this.evBusyMode === 'commit'
          ? 'Committing Q1 2024 Pilot…'
          : `Step 3: Confirm & Commit Q1 2024 Pilot (${this.evPreview.previewReadyRecords.toLocaleString()} bars)`,
      );
      commitBtn.type = 'button';
      commitBtn.disabled = !canCommit;
      commitBtn.addEventListener('click', () => runUpload('commit'));

      const cancelBtn = el(
        'button',
        'min-h-[44px] px-4 py-2.5 rounded-lg border border-white/15 text-xs font-semibold text-[#C9D1DF] hover:text-white cursor-pointer',
        'Cancel Preview',
      );
      cancelBtn.type = 'button';
      cancelBtn.disabled = this.evBusyMode !== null;
      cancelBtn.addEventListener('click', () => {
        this.evPreview = null;
        this.render();
      });

      commitRow.append(commitBtn, cancelBtn);
      pvCard.appendChild(commitRow);
      box.appendChild(pvCard);
    }

    // Step 3: Post-Import Complete Audit Report
    if (this.evReport) {
      const wrapRep = el('div', 'space-y-1.5');
      wrapRep.appendChild(
        el(
          'div',
          'text-xs font-bold uppercase tracking-wider text-emerald-300',
          'Complete Post-Import Audit Report',
        ),
      );
      wrapRep.appendChild(this.renderEvReportCard(this.evReport, false));
      box.appendChild(wrapRep);
    } else if (this.evRecentReports.length > 0) {
      const hist = el('div', 'space-y-1.5 pt-1');
      hist.appendChild(el('div', 'text-[10px] uppercase tracking-wider text-[#8C96A8]', 'Most Recent Stored EV Import Audit'));
      hist.appendChild(this.renderEvReportCard(this.evRecentReports[0]!, false));
      box.appendChild(hist);
    }

    parent.appendChild(box);
  }

  private renderEvReportCard(r: EvImportReportDto, isPreview: boolean): HTMLElement {
    const ok = r.status === 'COMMITTED' || r.status === 'PREVIEW_READY';
    const badgeCls =
      r.status === 'COMMITTED'
        ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
        : r.status === 'PREVIEW_READY'
          ? 'border-[#D4AF37]/40 bg-[#D4AF37]/15 text-[#F3D574]'
          : r.status === 'EMPTY_PILOT_SLICE'
            ? 'border-amber-500/35 bg-amber-500/15 text-amber-300'
            : 'border-red-500/35 bg-red-500/15 text-red-300';

    const card = el('div', 'rounded-lg border border-white/10 bg-[#090B10] p-3.5 space-y-3 text-xs');
    const top = el('div', 'flex flex-wrap items-center justify-between gap-2');
    const left = el('div', 'flex flex-wrap items-center gap-2 min-w-0');
    left.appendChild(el('span', `px-2 py-0.5 text-[10px] font-bold rounded border ${badgeCls}`, r.status));
    left.appendChild(el('span', 'font-semibold text-[#F3F6FA] break-all', r.originalFilename));
    top.appendChild(left);
    top.appendChild(el('span', 'text-[10px] text-[#8C96A8] tabular-nums', r.importTimestampUtc.replace('T', ' ').slice(0, 19) + ' UTC'));
    card.appendChild(top);

    if (r.reason) {
      card.appendChild(el('div', 'text-xs text-amber-200/90', r.reason));
    }

    const stats = el('div', 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2');
    const stat = (l: string, v: string) => {
      const s = el('div', 'rounded border border-white/[0.08] bg-white/[0.025] p-2 min-w-0');
      s.appendChild(el('div', 'text-[10px] text-[#8C96A8]', l));
      s.appendChild(el('div', 'font-bold text-[#F3F6FA] tabular-nums truncate mt-0.5', v));
      return s;
    };
    const sp = r.spreadStatistics;
    stats.append(
      stat(isPreview ? 'Pilot Bars Ready' : 'Imported Bars', (isPreview ? r.previewReadyRecords : r.importedRecords).toLocaleString()),
      stat('Missing (Open Min)', r.missingCandlesUnexpectedMinutes.toLocaleString()),
      stat('Duplicates', String(r.duplicateRecords)),
      stat('Bid/Ask Paired', `${r.bidAskConsistency.pairedPct}%`),
      stat('Spread Mean / P50', sp.available ? `$${sp.mean} / $${sp.p50}` : 'Unavailable'),
      stat('Spread P95 / Max', sp.available ? `$${sp.p95} / $${sp.max}` : 'Unavailable'),
    );
    card.appendChild(stats);

    // Monthly Q1 2024 breakdown
    if (r.monthlyBreakdown && r.monthlyBreakdown.length > 0) {
      const mWrap = el('div', 'space-y-1');
      mWrap.appendChild(el('div', 'text-[10px] font-bold uppercase tracking-wider text-[#F3D574]', 'Q1 2024 Pilot Monthly Breakdown'));
      const tw = el('div', 'overflow-x-auto');
      const tbl = el('table', 'w-full text-[11px] text-left');
      const th = el('thead', 'text-[10px] uppercase text-[#8C96A8] border-b border-white/10');
      const hr = el('tr');
      for (const h of ['Month', 'Bars', 'Paired Bid/Ask', 'Missing Open Min', 'First UTC', 'Last UTC']) {
        hr.appendChild(el('th', 'py-1.5 pr-3 whitespace-nowrap', h));
      }
      th.appendChild(hr);
      tbl.appendChild(th);
      const tb = el('tbody', 'divide-y divide-white/[0.06]');
      for (const mb of r.monthlyBreakdown) {
        const tr = el('tr');
        tr.appendChild(el('td', 'py-1.5 pr-3 font-bold text-white whitespace-nowrap', mb.month));
        tr.appendChild(el('td', 'py-1.5 pr-3 tabular-nums text-[#E8ECF4]', mb.barCount.toLocaleString()));
        tr.appendChild(el('td', 'py-1.5 pr-3 tabular-nums text-[#A7B1C2]', mb.pairedBidAskCount.toLocaleString()));
        tr.appendChild(el('td', 'py-1.5 pr-3 tabular-nums text-[#A7B1C2]', mb.unexpectedMissingMinutes.toLocaleString()));
        tr.appendChild(el('td', 'py-1.5 pr-3 text-[#8C96A8] whitespace-nowrap', mb.firstTimestampUtc?.slice(0, 19).replace('T', ' ') ?? '—'));
        tr.appendChild(el('td', 'py-1.5 text-[#8C96A8] whitespace-nowrap', mb.lastTimestampUtc?.slice(0, 19).replace('T', ' ') ?? '—'));
        tb.appendChild(tr);
      }
      tbl.appendChild(tb);
      tw.appendChild(tbl);
      mWrap.appendChild(tw);
      card.appendChild(mWrap);
    }

    // Sample preview candles (first 3 & last 3 real bars)
    if (isPreview && r.samplePreviewRows && (r.samplePreviewRows.first.length > 0 || r.samplePreviewRows.last.length > 0)) {
      const sWrap = el('div', 'space-y-1');
      sWrap.appendChild(el('div', 'text-[10px] font-bold uppercase tracking-wider text-[#F3D574]', 'Sample Candles Preview (First & Last Bars)'));
      const tw = el('div', 'overflow-x-auto');
      const tbl = el('table', 'w-full text-[11px] text-left');
      const th = el('thead', 'text-[10px] uppercase text-[#8C96A8] border-b border-white/10');
      const hr = el('tr');
      for (const h of ['UTC Timestamp', 'Bid O/H/L/C', 'Ask O/H/L/C', 'Spread', 'Vol']) {
        hr.appendChild(el('th', 'py-1.5 pr-3 whitespace-nowrap', h));
      }
      th.appendChild(hr);
      tbl.appendChild(th);
      const tb = el('tbody', 'divide-y divide-white/[0.06]');
      const rowsToShow = [...r.samplePreviewRows.first, ...r.samplePreviewRows.last];
      for (const row of rowsToShow) {
        const tr = el('tr');
        tr.appendChild(el('td', 'py-1.5 pr-3 text-[#C9D1DF] whitespace-nowrap tabular-nums', row.tsUtc.slice(0, 19).replace('T', ' ')));
        tr.appendChild(el('td', 'py-1.5 pr-3 text-white whitespace-nowrap tabular-nums', `${row.bidOpen}/${row.bidHigh}/${row.bidLow}/${row.bidClose}`));
        tr.appendChild(
          el(
            'td',
            'py-1.5 pr-3 text-[#A7B1C2] whitespace-nowrap tabular-nums',
            row.askClose !== null ? `${row.askOpen}/${row.askHigh}/${row.askLow}/${row.askClose}` : 'Unavailable',
          ),
        );
        tr.appendChild(el('td', 'py-1.5 pr-3 text-[#F3D574] whitespace-nowrap tabular-nums', row.spread !== null ? `$${row.spread}` : 'N/A'));
        tr.appendChild(el('td', 'py-1.5 text-[#8C96A8] whitespace-nowrap tabular-nums', row.volume !== null ? String(row.volume) : '—'));
        tb.appendChild(tr);
      }
      tbl.appendChild(tb);
      tw.appendChild(tbl);
      sWrap.appendChild(tw);
      card.appendChild(sWrap);
    }

    const details = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-[#A7B1C2]');
    details.append(
      el('div', '', `Range UTC: ${r.firstTimestampUtc ?? '—'} → ${r.lastTimestampUtc ?? '—'}`),
      el('div', '', `In file: ${r.totalRecordsInFile.toLocaleString()} · Ignored outside Q1 2024: ${r.outOfPilotRecordsIgnored.toLocaleString()} · Remaining years imported: NO`),
      el('div', '', `Bid/Ask integrity: inversions=${r.bidAskConsistency.inversionsDetected} · out-of-order=${r.bidAskConsistency.outOfOrderTimestamps} · invalid OHLC=${r.invalidOhlcRecords} · invalid ts=${r.invalidTimestampRecords}`),
      el('div', '', `Spread P99: ${sp.available && sp.p99 !== null ? `$${sp.p99}` : 'Unavailable'} · File size: ${(r.compressedSizeBytes / (1024 * 1024)).toFixed(2)} MB compressed / ${(r.uncompressedSizeBytes / (1024 * 1024)).toFixed(2)} MB raw`),
      el('div', 'break-all', `SHA-256: ${r.fileSha256}`),
      el('div', '', `Schema (${r.schemaInspection.containerKind}): ${r.schemaInspection.observedKeys.join(', ') || 'none'} (${r.schemaInspection.detectedTsUnits.join(', ') || 'unknown ts'})`),
      el('div', '', `Export status: ${r.parquetExportStatus}`),
      el(
        'div',
        '',
        `Metadata Δ: bars=${r.providerMetadataComparison.barsDelta ?? 'n/a'} · bytes=${r.providerMetadataComparison.sizeDeltaBytes ?? 'n/a'} · shaMatch=${r.providerMetadataComparison.sha256Match ?? 'n/a'}`,
      ),
    );
    card.appendChild(details);

    if (r.duplicateSamplesUtc.length > 0) {
      card.appendChild(
        el(
          'div',
          'text-[11px] text-amber-200/85 break-all',
          `Duplicate timestamp samples (UTC): ${r.duplicateSamplesUtc.slice(0, 5).join(', ')}`,
        ),
      );
    }

    if (r.invalidSamples.length > 0) {
      const errBox = el('div', 'p-2.5 rounded border border-red-500/25 bg-red-500/[0.06] space-y-1');
      errBox.appendChild(el('div', 'text-[10px] font-bold uppercase text-red-300', `Validation Errors (${r.invalidOhlcRecords} OHLC, ${r.invalidTimestampRecords} timestamp)`));
      const sampleTxt = r.invalidSamples.map((s) => `#${s.index}: ${s.reason}`).join(' · ');
      errBox.appendChild(el('div', 'text-[11px] text-red-200/90', sampleTxt));
      card.appendChild(errBox);
    }

    if (!ok && isPreview) {
      card.appendChild(
        el('div', 'text-[11px] text-red-300 font-semibold', 'Commit is blocked until all validation checks pass.'),
      );
    }

    return card;
  }

  private renderSeasonality(wrap: HTMLElement): void {
    const sea = this.seasonality;
    if (!sea) return;
    const card = el('div', 'rounded-xl border border-white/10 bg-[#0D1017] p-4 sm:p-5 space-y-4');
    card.appendChild(el('div', 'text-sm font-bold text-[#F3F6FA]', `Time & Seasonality Intelligence · ${sea.timeframe} (${sea.barCount} bars)`));
    card.appendChild(el('div', 'text-xs text-amber-200/85', sea.disclaimer));

    if (!sea.hasData) {
      card.appendChild(el('div', 'text-xs text-[#9CA6B8]', sea.note));
      wrap.appendChild(card);
      return;
    }

    const renderTable = (title: string, rows: SeasonalityReportDto['byWeekday']) => {
      const sec = el('div', 'space-y-1.5');
      sec.appendChild(el('div', 'text-xs font-bold text-[#F3D574]', title));
      const tw = el('div', 'overflow-x-auto');
      const tbl = el('table', 'w-full text-xs text-left');
      const th = el('thead', 'text-[10px] uppercase text-[#8C96A8] border-b border-white/10');
      const hr = el('tr');
      for (const h of ['Bucket', 'Bars', 'Avg Ret (bps)', 'Bullish %', 'Avg Range', 'Volatility', 'False Break %', 'Reversal %']) {
        hr.appendChild(el('th', 'py-1.5 pr-3 whitespace-nowrap', h));
      }
      th.appendChild(hr);
      tbl.appendChild(th);
      const tb = el('tbody', 'divide-y divide-white/[0.06]');
      for (const r of rows) {
        const tr = el('tr');
        tr.appendChild(el('td', 'py-1.5 pr-3 font-medium text-white whitespace-nowrap', r.label));
        tr.appendChild(el('td', 'py-1.5 pr-3 tabular-nums text-[#9CA6B8]', String(r.sampleBars)));
        tr.appendChild(el('td', `py-1.5 pr-3 tabular-nums ${r.avgReturnBps >= 0 ? 'text-emerald-300' : 'text-red-300'}`, formatNumber(r.avgReturnBps, 2)));
        tr.appendChild(el('td', 'py-1.5 pr-3 tabular-nums text-[#C9D1DF]', `${r.bullishPct}%`));
        tr.appendChild(el('td', 'py-1.5 pr-3 tabular-nums text-[#C9D1DF]', `$${formatNumber(r.avgRange, 2)}`));
        tr.appendChild(el('td', 'py-1.5 pr-3 text-[#F3D574]', r.volatilityLabel));
        tr.appendChild(el('td', 'py-1.5 pr-3 tabular-nums text-[#9CA6B8]', `${r.falseBreakoutRatePct}%`));
        tr.appendChild(el('td', 'py-1.5 tabular-nums text-[#9CA6B8]', `${r.reversalRatePct}%`));
        tb.appendChild(tr);
      }
      tbl.appendChild(tb);
      tw.appendChild(tbl);
      sec.appendChild(tw);
      return sec;
    };

    card.append(
      renderTable('By Session (DST-aware UTC)', sea.bySession),
      renderTable('By Weekday (Mon–Fri)', sea.byWeekday),
      renderTable('By Hour (UTC & Africa/Algiers)', sea.byHourUtcAndAlgiers.slice(0, 24)),
      renderTable('By Month', sea.byMonth),
      renderTable('By Year', sea.byYear),
    );
    wrap.appendChild(card);
  }

  private renderBacktest(wrap: HTMLElement): void {
    const card = el('div', 'rounded-xl border border-white/10 bg-[#0D1017] p-4 sm:p-5 space-y-4');
    const top = el('div', 'flex flex-wrap items-center justify-between gap-2');
    top.appendChild(el('div', 'text-sm font-bold text-[#F3F6FA]', `Walk-Forward Backtest V2 (${this.timeframe})`));
    const runBtn = el('button', 'px-3 py-1.5 rounded bg-[#D4AF37] text-[#090B10] text-xs font-bold cursor-pointer', 'Re-run Backtest V2');
    runBtn.type = 'button';
    runBtn.addEventListener('click', () => void this.runBacktest());
    top.appendChild(runBtn);
    card.appendChild(top);

    if (this.backtestErr) {
      card.appendChild(el('div', 'p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs', this.backtestErr));
      wrap.appendChild(card);
      return;
    }
    const bt = this.backtest;
    if (!bt) {
      card.appendChild(el('div', 'text-xs text-[#9CA6B8]', 'Running chronological Train/Validation/Out-of-Sample simulation…'));
      wrap.appendChild(card);
      return;
    }

    card.appendChild(el('div', 'text-xs text-[#9CA6B8]', `Source: ${bt.dataSourceLabel} · Split: ${bt.split.trainBars} / ${bt.split.validationBars} / ${bt.split.outOfSampleBars} bars`));
    card.appendChild(el('div', `p-3 rounded-lg text-xs border ${bt.insufficientSample ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-white/[0.03] border-white/10 text-[#C9D1DF]'}`, bt.caveat));

    const m = bt.metrics;
    const grid = el('div', 'grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs');
    const cell = (l: string, v: string) => {
      const b = el('div', 'rounded-lg bg-white/[0.03] border border-white/10 p-2.5');
      b.appendChild(el('div', 'text-[10px] text-[#8C96A8]', l));
      b.appendChild(el('div', 'font-bold text-white tabular-nums mt-0.5', v));
      return b;
    };
    grid.append(
      cell('Total Trades', String(m.totalTrades)),
      cell('Win Rate', `${m.winRatePct}%`),
      cell('Profit Factor', String(m.profitFactor)),
      cell('Expected Value', `${m.expectedValueR}R`),
      cell('Max Drawdown', `${m.maxDrawdownPct}%`),
      cell('Sharpe Ratio', String(m.sharpeRatio)),
      cell('Avg Win', `${m.avgWinR}R`),
      cell('Avg Loss', `-${m.avgLossR}R`),
      cell('Avg R:R', `1:${m.avgRiskReward}`),
      cell('Max Consec Loss', String(m.maxConsecutiveLosses)),
      cell('V1 Win Rate', `${bt.v1Comparison.v1WinRatePct}%`),
      cell('V2 vs V1 Δ', `${bt.v1Comparison.deltaWinRatePct >= 0 ? '+' : ''}${bt.v1Comparison.deltaWinRatePct}%`),
    );
    card.appendChild(grid);

    if (bt.walkForwardFolds.length > 0) {
      const folds = el('div', 'space-y-1.5');
      folds.appendChild(el('div', 'text-xs font-bold text-[#F3D574]', 'Walk-Forward Out-of-Sample Folds'));
      for (const f of bt.walkForwardFolds) {
        folds.appendChild(el('div', 'text-xs text-[#C9D1DF] bg-white/[0.025] border border-white/[0.07] rounded px-3 py-2', `Fold ${f.fold}: Test ${f.testRangeUtc} · ${f.trades} trades · WR ${f.winRatePct}% · EV ${f.expectedValueR}R`));
      }
      card.appendChild(folds);
    }
    wrap.appendChild(card);
  }

  private renderModels(wrap: HTMLElement): void {
    const mod = this.models;
    if (!mod) return;
    const card = el('div', 'rounded-xl border border-white/10 bg-[#0D1017] p-4 sm:p-5 space-y-4');
    const hdr = el('div', 'flex flex-wrap items-center justify-between gap-2');
    hdr.appendChild(el('div', 'text-sm font-bold text-[#F3F6FA]', `Adaptive Learning Model Registry · Active: ${mod.activeModel.version}`));
    if (this.isAdmin) {
      const rb = el('button', 'px-3 py-1.5 rounded border border-amber-500/40 text-amber-200 text-xs font-semibold hover:bg-amber-500/10 cursor-pointer', 'Rollback to Previous');
      rb.type = 'button';
      rb.addEventListener('click', () => {
        void (async () => {
          try {
            const res = await quantApi.rollbackModel();
            this.adminActionMsg = res.reason;
            await this.load();
          } catch (err) {
            this.adminActionMsg = err instanceof Error ? err.message : 'Rollback blocked.';
            this.render();
          }
        })();
      });
      hdr.appendChild(rb);
    }
    card.appendChild(hdr);
    if (this.adminActionMsg) {
      card.appendChild(el('div', 'text-xs text-amber-200', this.adminActionMsg));
    }
    card.appendChild(
      el(
        'div',
        'text-xs text-[#9CA6B8]',
        'Promotion Gate: Live model weights NEVER auto-mutate without >= 30 verified TP/SL outcomes and an improved Brier score.',
      ),
    );

    const list = el('div', 'space-y-2');
    for (const v of mod.versions) {
      const b = el('div', 'rounded-lg border border-white/10 bg-white/[0.025] p-3 text-xs space-y-1');
      b.appendChild(el('div', 'font-bold text-[#F3D574]', `${v.version} — ${v.status} · Samples: ${v.validationSamples} · Brier: ${v.brierScore ?? 'N/A'}`));
      b.appendChild(el('div', 'text-[11px] text-[#9CA6B8]', v.note));
      list.appendChild(b);
    }
    card.appendChild(list);
    wrap.appendChild(card);
  }
}
