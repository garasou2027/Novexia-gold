import {
  CandlestickSeries,
  ColorType,
  createChart,
  type IChartApi,
  type Time,
} from 'lightweight-charts';
import {
  MARKET_TIMEFRAMES,
  type MarketAnalysisResultDto,
  type MarketCandleDto,
  type MarketCatalogResponseDto,
  type MarketCategory,
  type MarketInstrumentDto,
  type MarketProviderHealthDto,
  type MarketTimeframe,
} from '../markets/types.ts';
import { marketsApi } from '../services/marketsApi.ts';
import { el } from './dom.ts';
import { createTriIndicatorOrb } from './signalOrb.ts';

type CategoryFilter = 'ALL' | MarketCategory;

function formatPrice(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(decimals, 6),
    maximumFractionDigits: Math.min(decimals, 6),
  });
}

function formatPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

function providerDotCls(status: MarketProviderHealthDto['status']): string {
  if (status === 'ONLINE') return 'bg-[#10B981]';
  if (status === 'DEGRADED') return 'bg-[#F59E0B]';
  if (status === 'UNCONFIGURED') return 'bg-[#64748B]';
  return 'bg-[#EF4444]';
}

function categoryLabel(cat: CategoryFilter): string {
  if (cat === 'ALL') return 'Tous';
  if (cat === 'CRYPTO') return 'Crypto · Binance';
  if (cat === 'FOREX') return 'Forex · MT5';
  if (cat === 'METALS') return 'Métaux précieux';
  return 'Autres instruments';
}

export class MarketsViewController {
  private host: HTMLElement | null = null;
  private catalog: MarketCatalogResponseDto | null = null;
  private category: CategoryFilter = 'ALL';
  private search = '';
  private selectedSymbol: string | null = null;
  private timeframe: MarketTimeframe = 'H1';
  private candles: MarketCandleDto[] = [];
  private analysis: MarketAnalysisResultDto | null = null;
  private loadingCatalog = false;
  private loadingAsset = false;
  private justCompleted = false;
  private completeTimer: number | null = null;
  private catalogError: string | null = null;
  private assetError: string | null = null;
  private chartApi: IChartApi | null = null;
  private chartResizeObserver: ResizeObserver | null = null;
  private disposed = false;

  async mount(host: HTMLElement): Promise<void> {
    this.disposed = false;
    this.host = host;
    this.render();
    await this.loadCatalog(false);
  }

  dispose(): void {
    this.disposed = true;
    this.destroyChart();
    if (this.completeTimer !== null) {
      window.clearTimeout(this.completeTimer);
      this.completeTimer = null;
    }
    this.host = null;
  }

  private destroyChart(): void {
    this.chartResizeObserver?.disconnect();
    this.chartResizeObserver = null;
    this.chartApi?.remove();
    this.chartApi = null;
  }

  private getFilteredInstruments(): MarketInstrumentDto[] {
    if (!this.catalog) return [];
    const q = this.search.trim().toUpperCase();
    return this.catalog.instruments.filter((inst) => {
      if (!inst.available) return false;
      if (this.category !== 'ALL' && inst.category !== this.category) return false;
      if (q) {
        return (
          inst.symbol.toUpperCase().includes(q) ||
          inst.displayName.toUpperCase().includes(q) ||
          inst.baseAsset.toUpperCase().includes(q)
        );
      }
      return true;
    });
  }

  private getSelectedInstrument(): MarketInstrumentDto | null {
    if (!this.catalog || !this.selectedSymbol) return null;
    return this.catalog.instruments.find((i) => i.symbol === this.selectedSymbol && i.available) ?? null;
  }

  async loadCatalog(force: boolean): Promise<void> {
    this.loadingCatalog = true;
    this.catalogError = null;
    this.render();
    try {
      const cat = await marketsApi.getCatalog(force);
      if (this.disposed) return;
      this.catalog = cat;
      if (!this.selectedSymbol || !cat.instruments.some((i) => i.symbol === this.selectedSymbol && i.available)) {
        const preferred =
          cat.instruments.find((i) => i.symbol === 'XAUUSD' && i.available) ??
          cat.instruments.find((i) => i.symbol === 'BTCUSDT' && i.available) ??
          cat.instruments.find((i) => i.available) ??
          null;
        this.selectedSymbol = preferred?.symbol ?? null;
        if (preferred && !preferred.supportedTimeframes.includes(this.timeframe)) {
          this.timeframe = preferred.supportedTimeframes[0] ?? 'D1';
        }
      }
      this.loadingCatalog = false;
      this.render();
      if (this.selectedSymbol) {
        await this.loadSelectedAssetData();
      }
    } catch (err) {
      if (this.disposed) return;
      this.loadingCatalog = false;
      this.catalogError =
        err instanceof Error ? err.message : 'Impossible de contacter les fournisseurs de données.';
      this.render();
    }
  }

  private async loadSelectedAssetData(): Promise<void> {
    const inst = this.getSelectedInstrument();
    if (!inst) return;
    if (!inst.supportedTimeframes.includes(this.timeframe)) {
      this.timeframe = inst.supportedTimeframes[0] ?? 'D1';
    }
    const targetSymbol = inst.symbol;
    const targetTf = this.timeframe;
    this.loadingAsset = true;
    this.assetError = null;
    this.justCompleted = false;
    this.render();

    try {
      const [candlesRes, analysisRes] = await Promise.all([
        marketsApi.getCandles(targetSymbol, targetTf),
        marketsApi.analyze(targetSymbol, targetTf),
      ]);
      if (this.disposed || this.selectedSymbol !== targetSymbol || this.timeframe !== targetTf) return;
      this.candles = candlesRes.candles;
      this.analysis = analysisRes;
      this.loadingAsset = false;
      this.justCompleted = true;
      if (this.completeTimer !== null) window.clearTimeout(this.completeTimer);
      this.completeTimer = window.setTimeout(() => {
        this.justCompleted = false;
      }, 1000);
      this.render();
    } catch (err) {
      if (this.disposed || this.selectedSymbol !== targetSymbol || this.timeframe !== targetTf) return;
      this.candles = [];
      this.analysis = null;
      this.loadingAsset = false;
      this.assetError = err instanceof Error ? err.message : 'Données temporairement inaccessibles.';
      this.render();
    }
  }

  private mountChart(container: HTMLElement, candles: MarketCandleDto[], decimals: number): void {
    this.destroyChart();
    if (candles.length === 0) return;
    const chart = createChart(container, {
      height: 300,
      width: container.clientWidth || 640,
      layout: {
        background: { type: ColorType.Solid, color: '#0A0D14' },
        textColor: '#94A3B8',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.05)' },
        horzLines: { color: 'rgba(255,255,255,0.05)' },
      },
      rightPriceScale: { borderColor: 'rgba(255,255,255,0.08)' },
      timeScale: { borderColor: 'rgba(255,255,255,0.08)', timeVisible: true, secondsVisible: false },
      crosshair: { mode: 1 },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#10B981',
      downColor: '#EF4444',
      borderVisible: false,
      wickUpColor: '#34D399',
      wickDownColor: '#F87171',
      priceFormat: {
        type: 'price',
        precision: Math.min(Math.max(decimals, 2), 6),
        minMove: 10 ** -Math.min(Math.max(decimals, 2), 6),
      },
    });
    series.setData(
      candles.map((c) => ({
        time: c.timeSec as Time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );
    chart.timeScale().fitContent();
    this.chartApi = chart;
    if (typeof ResizeObserver !== 'undefined') {
      this.chartResizeObserver = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width;
        if (w && w > 0) chart.applyOptions({ width: Math.floor(w) });
      });
      this.chartResizeObserver.observe(container);
    }
  }

  private render(): void {
    if (!this.host || this.disposed) return;
    this.destroyChart();
    this.host.replaceChildren();

    const wrap = el('div', 'space-y-5');

    // ── Header + Independent Provider Status ──────────────────────────
    const topCard = el(
      'section',
      'rounded-2xl border border-[#D4AF37]/25 bg-[#11161F] p-4 sm:p-5 space-y-4',
    );
    const headRow = el('div', 'flex flex-wrap items-start justify-between gap-3');
    const titleBox = el('div', 'space-y-1');
    titleBox.append(
      el('p', 'text-[10px] font-mono uppercase tracking-[0.18em] text-[#F0D98A]', 'Analyse Multi-Actifs · Données Réelles'),
      el('h1', 'font-[Manrope] text-xl sm:text-2xl font-extrabold text-white', 'CRYPTOSCAN IA SIGNAL TRADING MULTI-MARCHÉS'),
      el(
        'p',
        'text-xs text-[#94A3B8]',
        'Seuls les instruments vérifiés en direct auprès des fournisseurs actifs sont affichés. Aucun prix fictif.',
      ),
    );
    const refreshBtn = el(
      'button',
      'px-4 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold hover:bg-[#E5C65C] active:scale-[0.98] transition cursor-pointer disabled:opacity-50',
      this.loadingCatalog ? 'Actualisation…' : 'Actualiser / Réessayer',
    );
    refreshBtn.type = 'button';
    refreshBtn.disabled = this.loadingCatalog;
    refreshBtn.addEventListener('click', () => {
      void this.loadCatalog(true);
    });
    headRow.append(titleBox, refreshBtn);
    topCard.appendChild(headRow);

    if (this.catalog) {
      const provRow = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-2.5');
      for (const p of this.catalog.providers) {
        const pill = el(
          'div',
          'rounded-xl border border-white/[0.08] bg-[#0A0D14]/85 px-3 py-2.5 flex flex-col gap-1',
        );
        const top = el('div', 'flex items-center justify-between gap-2 text-xs');
        const left = el('div', 'flex items-center gap-2 min-w-0');
        left.append(
          el('span', `w-2 h-2 rounded-full shrink-0 ${providerDotCls(p.status)}`),
          el('span', 'font-semibold text-[#E6E9EF] truncate', p.name),
        );
        top.append(
          left,
          el(
            'span',
            `text-[10px] font-mono shrink-0 ${
              p.status === 'ONLINE'
                ? 'text-[#34D399]'
                : p.status === 'DEGRADED'
                  ? 'text-[#F59E0B]'
                  : 'text-[#FCA5A5]'
            }`,
            `${p.status}${p.latencyMs !== null ? ` · ${p.latencyMs}ms` : ''}`,
          ),
        );
        pill.append(
          top,
          el('p', 'text-[10px] text-[#94A3B8] leading-snug', `${p.availableCount} actif(s) · ${p.note}`),
        );
        if (p.error) {
          pill.append(el('p', 'text-[10px] font-mono text-[#FCA5A5]', p.error));
        }
        provRow.appendChild(pill);
      }
      topCard.appendChild(provRow);
    }

    if (this.catalogError) {
      const errBox = el(
        'div',
        'rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[#FCA5A5]',
      );
      errBox.append(el('span', '', `Erreur de connexion : ${this.catalogError}`));
      const retry = el('button', 'px-3 py-1.5 rounded-lg bg-[#EF4444] text-white font-bold cursor-pointer', 'Réessayer');
      retry.type = 'button';
      retry.addEventListener('click', () => void this.loadCatalog(true));
      errBox.appendChild(retry);
      topCard.appendChild(errBox);
    }

    wrap.appendChild(topCard);

    if (this.loadingCatalog && !this.catalog) {
      const loadingCard = el('div', 'rounded-2xl border border-white/[0.08] bg-[#11161F] p-10 flex flex-col items-center gap-4');
      loadingCard.append(
        createTriIndicatorOrb({ stance: 'NEUTRAL', symbol: 'SYNC', loading: true, centerLabel: '…' }),
        el('p', 'text-xs text-[#94A3B8]', 'Vérification en direct des fournisseurs (Binance, Twelve Data, ECB)…'),
      );
      wrap.appendChild(loadingCard);
      this.host.appendChild(wrap);
      return;
    }

    const layout = el('div', 'grid grid-cols-1 xl:grid-cols-12 gap-5 items-start');

    // ── Left: Dynamic Instrument Catalog ──────────────────────────────
    const listCard = el('aside', 'xl:col-span-4 rounded-2xl border border-white/[0.08] bg-[#11161F] p-4 space-y-3');
    const searchIn = document.createElement('input');
    searchIn.type = 'search';
    searchIn.placeholder = 'Rechercher un actif (BTC, EURUSD, XAU…)';
    searchIn.value = this.search;
    searchIn.className =
      'w-full px-3 py-2 rounded-lg bg-[#0A0D14] border border-white/[0.12] text-xs text-white focus:border-[#D4AF37] focus:outline-none';
    searchIn.addEventListener('input', () => {
      this.search = searchIn.value;
      this.renderInstrumentList(listBody);
    });
    listCard.appendChild(searchIn);

    const catRow = el('div', 'flex flex-wrap gap-1.5');
    const cats: CategoryFilter[] = ['ALL', 'CRYPTO', 'FOREX', 'METALS', 'OTHER'];
    for (const c of cats) {
      const count =
        c === 'ALL'
          ? this.catalog?.totalAvailable ?? 0
          : this.catalog?.countsByCategory[c] ?? 0;
      const btn = el(
        'button',
        c === this.category
          ? 'px-2.5 py-1 rounded-md bg-[#D4AF37] text-[#06080D] text-[11px] font-bold cursor-pointer'
          : 'px-2.5 py-1 rounded-md bg-[#0A0D14] border border-white/[0.1] text-[#CBD5E1] text-[11px] hover:border-[#D4AF37]/50 cursor-pointer',
        `${categoryLabel(c)} (${count})`,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.category = c;
        this.render();
      });
      catRow.appendChild(btn);
    }
    listCard.appendChild(catRow);

    const listBody = el('div', 'max-h-[520px] overflow-y-auto space-y-1.5 pe-1');
    this.renderInstrumentList(listBody);
    listCard.appendChild(listBody);
    layout.appendChild(listCard);

    // ── Right: Central Orb + Chart + Informative Analysis ────────────
    const mainCol = el('div', 'xl:col-span-8 space-y-4');
    const inst = this.getSelectedInstrument();

    if (!inst) {
      mainCol.appendChild(
        el(
          'div',
          'rounded-2xl border border-white/[0.08] bg-[#11161F] p-8 text-center text-sm text-[#94A3B8]',
          'Sélectionnez un instrument disponible dans le catalogue.',
        ),
      );
    } else {
      const a =
        this.analysis &&
        this.analysis.symbol === inst.symbol &&
        this.analysis.timeframe === this.timeframe
          ? this.analysis
          : null;
      const orbCard = el(
        'section',
        'relative overflow-hidden rounded-2xl border border-[#D4AF37]/25 bg-[#11161F] p-5 space-y-5',
      );
      const headerLine = el('div', 'flex flex-wrap items-center justify-between gap-3');
      const titleLeft = el('div', '');
      titleLeft.append(
        el('div', 'flex items-center gap-2', undefined),
        el('h2', 'font-[Manrope] text-lg sm:text-xl font-extrabold text-white', `${inst.symbol} — ${inst.displayName}`),
        el(
          'p',
          'text-[11px] font-mono text-[#94A3B8]',
          `Catégorie : ${inst.category} · Source : ${inst.provider.toUpperCase()}${a?.delayed ? ' · DIFFÉRÉ' : ''}`,
        ),
      );
      const tfBar = el('div', 'flex flex-wrap items-center gap-1.5');
      for (const tf of MARKET_TIMEFRAMES) {
        const supported = inst.supportedTimeframes.includes(tf);
        const btn = el(
          'button',
          tf === this.timeframe
            ? 'px-2.5 py-1.5 rounded-md bg-[#D4AF37] text-[#06080D] text-xs font-mono font-bold cursor-pointer'
            : supported
              ? 'px-2.5 py-1.5 rounded-md bg-[#0A0D14] border border-white/[0.12] text-[#CBD5E1] text-xs font-mono hover:border-[#D4AF37]/60 cursor-pointer'
              : 'px-2.5 py-1.5 rounded-md bg-[#0A0D14]/40 border border-white/[0.06] text-[#475569] text-xs font-mono cursor-not-allowed',
          tf,
        );
        btn.type = 'button';
        btn.disabled = !supported;
        if (supported) {
          btn.addEventListener('click', () => {
            this.timeframe = tf;
            this.analysis = null;
            void this.loadSelectedAssetData();
          });
        }
        tfBar.appendChild(btn);
      }
      headerLine.append(titleLeft, tfBar);
      orbCard.appendChild(headerLine);

      // New Tri-Indicator Central Orb: HAUSSIER (green) — AI ENGINE (gold/neutral) — BAISSIER (red)
      const orbStance = this.assetError || !a ? 'NEUTRAL' : a.stance;
      const orbNode = createTriIndicatorOrb({
        stance: orbStance,
        symbol: inst.symbol,
        priceText: formatPrice(a?.currentPrice ?? inst.price, inst.decimals),
        timeframe: this.timeframe,
        loading: this.loadingAsset,
        justCompleted: this.justCompleted,
        bullishCount: a?.bullishFactors ?? 0,
        bearishCount: a?.bearishFactors ?? 0,
      });
      orbCard.appendChild(orbNode);

      if (this.assetError) {
        const err = el(
          'div',
          'rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#FCA5A5]',
        );
        err.append(el('span', '', `Données indisponibles : ${this.assetError}`));
        const retryBtn = el('button', 'px-3 py-1.5 rounded-lg bg-[#EF4444] text-white font-bold cursor-pointer', 'Réessayer');
        retryBtn.type = 'button';
        retryBtn.addEventListener('click', () => void this.loadSelectedAssetData());
        err.appendChild(retryBtn);
        orbCard.appendChild(err);
      }

      // KPI Grid
      const kpiGrid = el('div', 'grid grid-cols-2 sm:grid-cols-4 gap-2.5');
      const mkKpi = (label: string, value: string, valCls = 'text-white') => {
        const box = el('div', 'rounded-xl border border-white/[0.08] bg-[#0A0D14]/85 p-3');
        box.append(
          el('div', 'text-[10px] font-mono uppercase text-[#64748B]', label),
          el('div', `font-mono text-sm font-bold tabular-nums mt-1 ${valCls}`, value),
        );
        return box;
      };
      const chg = a?.changePercent ?? inst.changePercent24h;
      const chgCls = chg === null || chg === undefined ? 'text-[#CBD5E1]' : chg >= 0 ? 'text-[#34D399]' : 'text-[#F87171]';
      const trendCls =
        a?.stance === 'BULLISH' ? 'text-[#34D399]' : a?.stance === 'BEARISH' ? 'text-[#F87171]' : 'text-[#F0D98A]';
      kpiGrid.append(
        mkKpi('Prix actuel', formatPrice(a?.currentPrice ?? inst.price, inst.decimals)),
        mkKpi('Variation', formatPct(chg), chgCls),
        mkKpi('Tendance générale', a?.trendLabel ?? 'NEUTRE', trendCls),
        mkKpi('Volatilité (ATR)', a ? `${a.volatilityLabel}${a.indicators.atrPercent !== null ? ` (${a.indicators.atrPercent.toFixed(2)}%)` : ''}` : '—'),
      );
      orbCard.appendChild(kpiGrid);

      // Data Confidence Meter
      if (a) {
        const confWrap = el('div', 'rounded-xl border border-white/[0.08] bg-[#0A0D14]/75 p-3 space-y-1.5');
        const cTop = el('div', 'flex items-center justify-between text-[11px] font-mono');
        cTop.append(
          el('span', 'text-[#94A3B8]', 'Confiance des données disponibles'),
          el(
            'span',
            a.confidenceScore >= 75 ? 'text-[#34D399] font-bold' : a.confidenceScore >= 45 ? 'text-[#F59E0B] font-bold' : 'text-[#FCA5A5] font-bold',
            `${a.confidenceScore}/100 · ${a.candleCount} bougies`,
          ),
        );
        const track = el('div', 'h-2 rounded-full bg-white/[0.06] overflow-hidden');
        const fill = el(
          'div',
          `h-full rounded-full transition-all duration-500 ${
            a.confidenceScore >= 75 ? 'bg-[#10B981]' : a.confidenceScore >= 45 ? 'bg-[#F59E0B]' : 'bg-[#EF4444]'
          }`,
        );
        fill.style.width = `${a.confidenceScore}%`;
        track.appendChild(fill);
        confWrap.append(cTop, track, el('p', 'text-[10px] text-[#64748B]', a.confidenceReason));
        orbCard.appendChild(confWrap);
      }

      mainCol.appendChild(orbCard);

      // Live Chart Container
      const chartCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#11161F] p-4 space-y-2');
      const chartHead = el('div', 'flex items-center justify-between text-xs');
      chartHead.append(
        el('span', 'font-[Manrope] font-bold text-white', `Graphique ${inst.symbol} · ${this.timeframe}`),
        el('span', 'text-[10px] font-mono text-[#64748B]', `${this.candles.length} bougies réelles`),
      );
      const chartBox = el('div', 'w-full h-[300px] rounded-xl overflow-hidden bg-[#0A0D14] border border-white/[0.06]');
      chartCard.append(chartHead, chartBox);
      mainCol.appendChild(chartCard);

      if (this.candles.length > 0) {
        queueMicrotask(() => {
          if (!this.disposed && chartBox.isConnected) {
            this.mountChart(chartBox, this.candles, inst.decimals);
          }
        });
      }

      // Indicators, Zones, Observations & Educational Disclaimer
      if (a) {
        const detGrid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-4');
        const indCard = el('div', 'rounded-2xl border border-white/[0.08] bg-[#11161F] p-4 space-y-2.5');
        indCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Indicateurs techniques'));
        const indList = el('div', 'grid grid-cols-2 gap-2 text-xs font-mono');
        const row = (k: string, v: string) => {
          const r = el('div', 'flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#0A0D14] border border-white/[0.05]');
          r.append(el('span', 'text-[#64748B]', k), el('span', 'text-[#E6E9EF] tabular-nums', v));
          return r;
        };
        const ind = a.indicators;
        indList.append(
          row('EMA 20', formatPrice(ind.ema20, inst.decimals)),
          row('EMA 50', formatPrice(ind.ema50, inst.decimals)),
          row('EMA 200', formatPrice(ind.ema200, inst.decimals)),
          row('SMA 20', formatPrice(ind.sma20, inst.decimals)),
          row('RSI 14', ind.rsi14 !== null ? ind.rsi14.toFixed(1) : '—'),
          row('MACD Hist', ind.macdHistogram !== null ? ind.macdHistogram.toFixed(Math.min(5, inst.decimals + 1)) : '—'),
          row('Stoch %K', ind.stochK !== null ? ind.stochK.toFixed(1) : '—'),
          row('ATR 14', formatPrice(ind.atr14, inst.decimals)),
          row('BB Sup', formatPrice(ind.bollingerUpper, inst.decimals)),
          row('BB Inf', formatPrice(ind.bollingerLower, inst.decimals)),
        );
        indCard.appendChild(indList);

        const zoneCard = el('div', 'rounded-2xl border border-white/[0.08] bg-[#11161F] p-4 space-y-2.5');
        zoneCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Zones d’analyse & lecture'));
        if (a.zones.length === 0) {
          zoneCard.appendChild(el('p', 'text-xs text-[#64748B]', 'Aucune zone majeure détectée sur cette fenêtre.'));
        } else {
          for (const z of a.zones) {
            const zRow = el(
              'div',
              `flex items-center justify-between px-2.5 py-1.5 rounded border text-xs font-mono ${
                z.kind === 'RESISTANCE'
                  ? 'border-[#EF4444]/30 bg-[#EF4444]/8 text-[#FCA5A5]'
                  : 'border-[#10B981]/30 bg-[#10B981]/8 text-[#6EE7B7]'
              }`,
            );
            zRow.append(
              el('span', '', z.kind === 'RESISTANCE' ? 'Résistance' : 'Support'),
              el('span', 'tabular-nums', `${formatPrice(z.priceLow, inst.decimals)} – ${formatPrice(z.priceHigh, inst.decimals)} (${z.touches}x)`),
            );
            zoneCard.appendChild(zRow);
          }
        }
        const obsList = el('ul', 'space-y-1.5 pt-2 border-t border-white/[0.06] text-xs text-[#CBD5E1]');
        for (const obs of a.observations) {
          obsList.appendChild(el('li', 'leading-relaxed', `• ${obs}`));
        }
        zoneCard.appendChild(obsList);
        detGrid.append(indCard, zoneCard);
        mainCol.appendChild(detGrid);

        // Recent Historical Data Table
        if (a.recentCandles.length > 0) {
          const histCard = el('div', 'rounded-2xl border border-white/[0.08] bg-[#11161F] p-4 space-y-2');
          histCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Historique récent des données'));
          const tableWrap = el('div', 'overflow-x-auto');
          const tbl = el('table', 'w-full text-[11px] font-mono tabular-nums');
          const thead = el('thead', 'text-[#64748B] border-b border-white/[0.08]');
          thead.appendChild(
            el('tr', '', undefined),
          );
          const trH = thead.firstChild as HTMLElement;
          for (const h of ['Date (UTC)', 'Open', 'High', 'Low', 'Close']) {
            trH.appendChild(el('th', 'py-1.5 px-2 text-start font-medium', h));
          }
          const tbody = el('tbody', 'divide-y divide-white/[0.05]');
          for (const c of [...a.recentCandles].reverse().slice(0, 8)) {
            const tr = el('tr', '');
            tr.append(
              el('td', 'py-1.5 px-2 text-[#94A3B8] whitespace-nowrap', c.timeUtc.slice(0, 16).replace('T', ' ')),
              el('td', 'py-1.5 px-2 text-[#E6E9EF]', formatPrice(c.open, inst.decimals)),
              el('td', 'py-1.5 px-2 text-[#34D399]', formatPrice(c.high, inst.decimals)),
              el('td', 'py-1.5 px-2 text-[#F87171]', formatPrice(c.low, inst.decimals)),
              el('td', 'py-1.5 px-2 text-white font-semibold', formatPrice(c.close, inst.decimals)),
            );
            tbody.appendChild(tr);
          }
          tbl.append(thead, tbody);
          tableWrap.appendChild(tbl);
          histCard.appendChild(tableWrap);
          mainCol.appendChild(histCard);
        }

        mainCol.appendChild(
          el(
            'div',
            'rounded-xl border border-[#D4AF37]/20 bg-[#D4AF37]/[0.05] px-4 py-3 text-[11px] text-[#CBD5E1] leading-relaxed',
            `ℹ ${a.disclaimer}`,
          ),
        );
      }
    }

    layout.appendChild(mainCol);
    wrap.appendChild(layout);
    this.host.appendChild(wrap);
  }

  private renderInstrumentList(container: HTMLElement): void {
    container.replaceChildren();
    const list = this.getFilteredInstruments();
    if (list.length === 0) {
      container.appendChild(
        el(
          'p',
          'text-xs text-[#64748B] py-6 text-center',
          'Aucun instrument disponible pour ce filtre (vérifiez la connexion ou les clés fournisseur).',
        ),
      );
      return;
    }
    for (const inst of list) {
      const active = inst.symbol === this.selectedSymbol;
      const btn = el(
        'button',
        `w-full text-start px-3 py-2.5 rounded-xl border transition cursor-pointer flex items-center justify-between gap-2 ${
          active
            ? 'border-[#D4AF37]/70 bg-[#D4AF37]/12 text-white'
            : 'border-white/[0.06] bg-[#0A0D14]/75 hover:border-[#D4AF37]/35 text-[#CBD5E1]'
        }`,
      );
      btn.type = 'button';
      const left = el('div', 'min-w-0');
      left.append(
        el('div', 'font-mono text-xs font-bold text-white truncate', inst.symbol),
        el('div', 'text-[10px] text-[#94A3B8] truncate', `${inst.displayName} · ${inst.provider}`),
      );
      const right = el('div', 'text-end shrink-0 font-mono tabular-nums');
      right.append(el('div', 'text-xs font-semibold text-[#E6E9EF]', formatPrice(inst.price, inst.decimals)));
      if (inst.changePercent24h !== null) {
        right.append(
          el(
            'div',
            `text-[10px] ${inst.changePercent24h >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'}`,
            formatPct(inst.changePercent24h),
          ),
        );
      } else {
        right.append(el('div', 'text-[9px] text-[#64748B]', inst.supportedTimeframes.join('/')));
      }
      btn.append(left, right);
      btn.addEventListener('click', () => {
        this.selectedSymbol = inst.symbol;
        void this.loadSelectedAssetData();
      });
      container.appendChild(btn);
    }
  }
}
