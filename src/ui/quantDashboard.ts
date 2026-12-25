import {
  QUANT_TIMEFRAMES,
  type HistoricalCoverageReportDto,
  type QuantBacktestV2ReportDto,
  type QuantTimeframe,
  type QuantV2OverviewDto,
  type SeasonalityReportDto,
} from '../quant/types.ts';
import { quantApi, type ModelsRegistrySnapshot } from '../services/quantApi.ts';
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
  private btSpread = 0.35;
  private btSlippage = 0.1;

  constructor(host: HTMLElement) {
    this.host = host;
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
    titleBox.appendChild(el('h1', 'text-xl sm:text-2xl font-bold text-[#F6F0DC] tracking-tight', 'NOVEXIA Quant Intelligence V2.0'));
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
    hdr.appendChild(el('span', 'text-xs font-bold text-[#F3D574]', `Overall: ${cov.overallCompletenessPct}%`));
    card.appendChild(hdr);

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
    }
    wrap.appendChild(card);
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
