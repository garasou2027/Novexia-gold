import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  BINANCE_CONFIRMATION_TF,
  type BinanceCandleDto,
  type BinanceConnectionState,
  type BinanceKlinesResponseDto,
  type BinancePairDto,
  type BinanceSignalResultDto,
  type BinanceTimeframe,
} from '../binance/types.ts';
import { binanceApi } from '../services/binanceApi.ts';
import { CryptoMarketStore, type HonestLiveState } from '../services/marketStores.ts';
import { NetworkRequestError } from '../config/apiConfig.ts';
import { formatCryptoPrice, formatQuoteVolume } from './assetSelector.ts';
import { el } from './dom.ts';
import { renderSignalExplanationCard } from './signalExplanationCard.ts';
import { createTriIndicatorOrb } from './signalOrb.ts';
import {
  formatMarketTrendLabel,
  isSnapshotMatchingContext,
  trendLevelToStance,
  type MarketTrendLevel,
} from '../markets/signalConsistency.ts';

function computeEmaPoints(candles: BinanceCandleDto[], period: number): Array<{ time: UTCTimestamp; value: number }> {
  if (candles.length < period) return [];
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += candles[i].close;
  let ema = sum / period;
  const out: Array<{ time: UTCTimestamp; value: number }> = [
    { time: candles[period - 1].timeSec as UTCTimestamp, value: ema },
  ];
  for (let i = period; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
    out.push({ time: candles[i].timeSec as UTCTimestamp, value: ema });
  }
  return out;
}

function computeVwapPoints(candles: BinanceCandleDto[]): Array<{ time: UTCTimestamp; value: number }> {
  let cumPV = 0;
  let cumVol = 0;
  const out: Array<{ time: UTCTimestamp; value: number }> = [];
  for (const c of candles) {
    const tp = (c.high + c.low + c.close) / 3;
    cumPV += tp * c.volume;
    cumVol += c.volume;
    if (cumVol > 0) {
      out.push({ time: c.timeSec as UTCTimestamp, value: cumPV / cumVol });
    }
  }
  return out;
}

function badgeClassesForHonestState(state: HonestLiveState): string {
  switch (state) {
    case 'LIVE':
      return 'bg-[#22C55E]/15 border-[#22C55E]/40 text-[#4ADE80]';
    case 'DATA DELAYED':
      return 'bg-[#F59E0B]/15 border-[#F59E0B]/40 text-[#FCD34D]';
    case 'CONNECTION ERROR':
      return 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#FCA5A5]';
    case 'RECONNECTING':
    default:
      return 'bg-[#38BDF8]/15 border-[#38BDF8]/40 text-[#7DD3FC]';
  }
}

export class CryptoSignalPanelController {
  private readonly store: CryptoMarketStore;
  private host: HTMLElement | null = null;
  private pair: BinancePairDto | null = null;
  private symbol = 'BTCUSDT';
  private timeframe: BinanceTimeframe = 'M15';
  private klines: BinanceKlinesResponseDto | null = null;
  private candles: BinanceCandleDto[] = [];
  private livePrice: number | null = null;
  private connectionState: BinanceConnectionState = 'CONNECTING';
  private lastError: string | null = null;
  private signal: BinanceSignalResultDto | null = null;
  private signalError: string | null = null;
  private generating = false;
  private loadingChart = false;
  private cooldownUntilMs = 0;
  private cooldownTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private unsubscribeStream: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;

  constructor(store?: CryptoMarketStore) {
    this.store = store ?? new CryptoMarketStore();
  }

  // Chart refs
  private chartEl: HTMLElement | null = null;
  private chart: IChartApi | null = null;
  private candleSeries: ISeriesApi<'Candlestick'> | null = null;
  private volumeSeries: ISeriesApi<'Histogram'> | null = null;
  private ema20Series: ISeriesApi<'Line'> | null = null;
  private ema50Series: ISeriesApi<'Line'> | null = null;
  private ema200Series: ISeriesApi<'Line'> | null = null;
  private vwapSeries: ISeriesApi<'Line'> | null = null;
  private activeLines: IPriceLine[] = [];

  // Dynamic DOM refs updated on WS ticks without full re-render
  private priceEl: HTMLElement | null = null;
  private stateBadgeEl: HTMLElement | null = null;
  private orbHostEl: HTMLElement | null = null;
  private genBtnEl: HTMLButtonElement | null = null;
  private signalHostEl: HTMLElement | null = null;

  async mount(host: HTMLElement, pair: BinancePairDto, tf: BinanceTimeframe): Promise<void> {
    this.disposed = false;
    this.host = host;
    this.pair = pair;
    this.symbol = pair.symbol;
    this.timeframe = tf;
    this.livePrice = pair.price;
    this.signal = null;
    this.signalError = null;
    this.store.resetPairState(pair);
    this.store.timeframe = tf;
    this.startWatchdog();
    this.renderShell();
    await this.loadKlinesAndSubscribe();
  }

  async setPair(pair: BinancePairDto): Promise<void> {
    if (this.symbol === pair.symbol && this.host) return;
    this.pair = pair;
    this.symbol = pair.symbol;
    this.livePrice = pair.price;
    this.signal = null;
    this.signalError = null;
    this.lastError = null;
    this.connectionState = 'CONNECTING';
    this.store.resetPairState(pair);
    this.renderShell();
    await this.loadKlinesAndSubscribe();
  }

  async setTimeframe(tf: BinanceTimeframe): Promise<void> {
    if (this.timeframe === tf) return;
    this.timeframe = tf;
    this.store.timeframe = tf;
    this.signal = null;
    this.signalError = null;
    this.connectionState = 'CONNECTING';
    this.store.wsState = 'CONNECTING';
    this.renderShell();
    await this.loadKlinesAndSubscribe();
  }

  disconnectStream(): void {
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    this.connectionState = 'DISCONNECTED';
    this.store.wsState = 'DISCONNECTED';
    this.updateStateBadge();
  }

  reconnectStream(): void {
    if (this.disposed) return;
    this.connectionState = 'RECONNECTING';
    this.store.wsState = 'RECONNECTING';
    this.updateStateBadge();
    void this.loadKlinesAndSubscribe();
  }

  private startWatchdog(): void {
    if (this.watchdogTimer !== null) clearInterval(this.watchdogTimer);
    this.watchdogTimer = window.setInterval(() => {
      if (!this.disposed) this.updateStateBadge();
    }, 10_000);
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.cooldownTimer !== null) {
      clearInterval(this.cooldownTimer);
      this.cooldownTimer = null;
    }
    this.destroyChart();
    this.host = null;
  }

  private destroyChart(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.activeLines = [];
    if (this.chart) {
      try {
        this.chart.remove();
      } catch {
        // ignore
      }
      this.chart = null;
    }
    this.candleSeries = null;
    this.volumeSeries = null;
    this.ema20Series = null;
    this.ema50Series = null;
    this.ema200Series = null;
    this.vwapSeries = null;
  }

  private getCooldownSec(): number {
    return Math.max(0, Math.ceil((this.cooldownUntilMs - Date.now()) / 1000));
  }

  private startCooldown(seconds: number): void {
    this.cooldownUntilMs = Date.now() + Math.max(1, seconds) * 1000;
    if (this.cooldownTimer !== null) clearInterval(this.cooldownTimer);
    this.syncGenerateButton();
    this.cooldownTimer = window.setInterval(() => {
      if (this.getCooldownSec() <= 0) {
        if (this.cooldownTimer !== null) {
          clearInterval(this.cooldownTimer);
          this.cooldownTimer = null;
        }
      }
      this.syncGenerateButton();
    }, 500);
  }

  private async loadKlinesAndSubscribe(): Promise<void> {
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    this.loadingChart = true;
    this.lastError = null;
    this.updateStateBadge();

    try {
      const res = await binanceApi.getKlines(this.symbol, this.timeframe, 250, false);
      if (this.disposed) return;
      this.klines = res;
      this.candles = [...res.candles];
      this.livePrice = res.ticker?.price ?? res.candles.at(-1)?.close ?? this.livePrice;
      this.connectionState = res.connectionState;
      this.store.klines = res;
      this.store.candles = this.candles;
      this.store.wsState = res.connectionState;
      if (res.connectionState === 'LIVE' && !res.stale && !res.delayed) {
        this.store.recordFreshData(this.livePrice, res.connectionState);
      } else {
        this.store.livePrice = this.livePrice;
        this.store.lastDataReceivedAtMs = res.stale ? null : Date.now();
      }
      this.loadingChart = false;
      this.updateHeaderValues();
      this.updateStateBadge();
      this.populateChart();
    } catch (err) {
      if (this.disposed) return;
      this.loadingChart = false;
      this.lastError = err instanceof Error ? err.message : 'Unable to fetch Binance OHLCV candles.';
      this.connectionState = 'DISCONNECTED';
      this.store.wsState = 'DISCONNECTED';
      this.store.lastError = this.lastError;
      this.updateStateBadge();
      this.renderSignalCard();
      return;
    }

    // Attach live SSE/WebSocket stream for this symbol & timeframe
    this.unsubscribeStream = binanceApi.subscribeStream(this.symbol, this.timeframe, {
      onTick: (ev) => {
        if (this.disposed || ev.symbol !== this.symbol) return;
        this.livePrice = ev.price;
        this.connectionState = ev.connectionState;
        this.store.recordFreshData(ev.price, ev.connectionState);
        this.updateHeaderValues();
        this.updateStateBadge();
        // Smoothly update live candle close if candle exists
        if (this.candles.length > 0 && this.candleSeries) {
          const last = this.candles[this.candles.length - 1];
          const updated: BinanceCandleDto = {
            ...last,
            close: ev.price,
            high: Math.max(last.high, ev.price),
            low: Math.min(last.low, ev.price),
          };
          this.candles[this.candles.length - 1] = updated;
          this.candleSeries.update({
            time: updated.timeSec as UTCTimestamp,
            open: updated.open,
            high: updated.high,
            low: updated.low,
            close: updated.close,
          });
        }
      },
      onKline: (ev) => {
        if (this.disposed || ev.symbol !== this.symbol || ev.timeframe !== this.timeframe) return;
        this.connectionState = ev.connectionState;
        this.livePrice = ev.candle.close;
        this.store.recordFreshData(ev.candle.close, ev.connectionState);
        this.upsertCandle(ev.candle);
        this.updateHeaderValues();
        this.updateStateBadge();
      },
      onStatus: (ev) => {
        if (this.disposed) return;
        this.connectionState = ev.connectionState;
        this.store.wsState = ev.connectionState;
        if (ev.lastError) {
          this.lastError = ev.lastError;
          this.store.lastError = ev.lastError;
        }
        this.updateStateBadge();
      },
      onError: () => {
        if (this.disposed) return;
        this.connectionState = 'RECONNECTING';
        this.store.wsState = 'RECONNECTING';
        this.updateStateBadge();
      },
    });
  }

  private upsertCandle(next: BinanceCandleDto): void {
    const idx = this.candles.findIndex((c) => c.timeSec === next.timeSec);
    if (idx >= 0) {
      this.candles[idx] = next;
    } else if (this.candles.length === 0 || next.timeSec > this.candles[this.candles.length - 1].timeSec) {
      this.candles.push(next);
      if (this.candles.length > 300) this.candles.shift();
    } else {
      return;
    }

    if (this.candleSeries) {
      this.candleSeries.update({
        time: next.timeSec as UTCTimestamp,
        open: next.open,
        high: next.high,
        low: next.low,
        close: next.close,
      });
    }
    if (this.volumeSeries) {
      this.volumeSeries.update({
        time: next.timeSec as UTCTimestamp,
        value: next.volume,
        color: next.close >= next.open ? 'rgba(34,197,94,0.38)' : 'rgba(239,68,68,0.38)',
      });
    }
  }

  private renderShell(): void {
    if (!this.host) return;
    this.destroyChart();
    this.host.replaceChildren();

    const wrap = el('div', 'space-y-4');
    wrap.setAttribute('data-testid', 'crypto-signal-panel');

    // Header Card: Selected Pair + Live Price + 24h % + Volume + Connection Status
    const header = el(
      'div',
      'rounded-2xl border border-[#D4AF37]/25 bg-gradient-to-br from-[#0F1219] to-[#080A0F] p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4 shadow-xl',
    );
    const left = el('div', 'min-w-0');
    const titleRow = el('div', 'flex flex-wrap items-center gap-2.5');
    titleRow.append(
      el('h2', 'text-lg sm:text-xl font-bold text-white tracking-tight', this.pair?.name ?? this.symbol),
      el(
        'span',
        'text-xs font-mono px-2 py-0.5 rounded-md bg-[#D4AF37]/15 border border-[#D4AF37]/35 text-[#F3D98B]',
        `${this.symbol} · ${this.timeframe}`,
      ),
    );
    const badge = el('span', 'text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded-full border');
    badge.setAttribute('data-testid', 'crypto-connection-badge');
    this.stateBadgeEl = badge;
    titleRow.append(badge);
    left.append(
      titleRow,
      el(
        'div',
        'text-[11px] text-[#94A3B8] mt-1 font-mono',
        `Binance Public Spot · Confirm TF: ${BINANCE_CONFIRMATION_TF[this.timeframe]} · Zero API keys`,
      ),
    );

    const right = el('div', 'flex flex-wrap items-center gap-5 shrink-0');
    const priceBlock = el('div', 'text-left md:text-right');
    const priceVal = el(
      'div',
      'text-2xl sm:text-3xl font-bold font-mono text-[#F3D98B] tracking-tight',
      `$${formatCryptoPrice(this.livePrice, this.pair?.decimals)}`,
    );
    priceVal.setAttribute('data-testid', 'crypto-live-price');
    this.priceEl = priceVal;
    const chg = this.pair?.changePercent24h ?? 0;
    const up = chg >= 0;
    priceBlock.append(
      priceVal,
      el(
        'div',
        `text-xs font-mono font-semibold ${up ? 'text-[#22C55E]' : 'text-[#EF4444]'}`,
        `24h: ${up ? '+' : ''}${chg.toFixed(2)}% · Vol: ${formatQuoteVolume(this.pair?.quoteVolume24h)}`,
      ),
    );
    right.append(priceBlock);
    header.append(left, right);
    wrap.append(header);

    // Main 2-column Grid: Live Chart (left) + AI Orb & Action Engine (right)
    const grid = el('div', 'grid grid-cols-1 xl:grid-cols-12 gap-4');

    // Chart Card
    const chartCard = el(
      'div',
      'xl:col-span-8 rounded-2xl border border-white/10 bg-[#080A0F] overflow-hidden shadow-xl flex flex-col min-w-0',
    );
    const chartBar = el(
      'div',
      'px-3.5 py-2 border-b border-white/10 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[#94A3B8]',
    );
    chartBar.append(
      el('span', 'text-white font-semibold', `${this.symbol} · ${this.timeframe} Live Chart`),
      el('span', '', 'EMA 20 (Cyan) · EMA 50 (Amber) · EMA 200 (Violet) · VWAP (Gold)'),
    );
    const chartEl = el('div', 'w-full h-[340px] sm:h-[400px] min-w-0');
    this.chartEl = chartEl;
    chartCard.append(chartBar, chartEl);

    // AI Signal Generator Action Card with Orb
    const orbCard = el(
      'div',
      'xl:col-span-4 rounded-2xl border border-[#D4AF37]/25 bg-gradient-to-b from-[#0E1117] to-[#07090D] p-4 flex flex-col items-center justify-between gap-4 shadow-xl min-w-0',
    );
    const orbHost = el('div', 'w-full flex items-center justify-center py-2');
    this.orbHostEl = orbHost;

    const actionWrap = el('div', 'w-full space-y-2.5');
    const genBtn = el(
      'button',
      'w-full py-3.5 px-5 rounded-xl text-sm font-bold tracking-wider uppercase transition cursor-pointer bg-gradient-to-r from-[#D4AF37] via-[#E5C158] to-[#B8860B] text-[#050608] shadow-[0_0_24px_rgba(212,175,55,0.28)] hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed',
      'GENERATE AI SIGNAL',
    );
    genBtn.type = 'button';
    genBtn.setAttribute('data-testid', 'crypto-generate-signal-btn');
    genBtn.addEventListener('click', () => void this.handleGenerateSignal());
    this.genBtnEl = genBtn;

    actionWrap.append(
      genBtn,
      el(
        'p',
        'text-[10px] text-center text-[#94A3B8] leading-snug',
        'Consumes 1 daily attempt (10 free/day · Africa/Algiers reset) only when analysis completes successfully.',
      ),
    );

    orbCard.append(
      el('div', 'text-[10px] uppercase tracking-[0.2em] text-[#D4AF37] font-semibold', 'CRYPTOSCAN IA SIGNAL TRADING MULTI-ASSET'),
      orbHost,
      actionWrap,
    );

    grid.append(chartCard, orbCard);
    wrap.append(grid);

    // Signal Result & Technical Matrix Host
    const signalHost = el('div', 'space-y-4');
    this.signalHostEl = signalHost;
    wrap.append(signalHost);

    this.host.append(wrap);
    this.updateStateBadge();
    this.renderOrb();
    this.syncGenerateButton();
    this.renderSignalCard();
  }

  private updateHeaderValues(): void {
    if (this.priceEl) {
      this.priceEl.textContent = `$${formatCryptoPrice(this.livePrice, this.klines?.decimals ?? this.pair?.decimals)}`;
    }
  }

  private updateStateBadge(): void {
    if (!this.stateBadgeEl) return;
    const honestState: HonestLiveState = this.loadingChart
      ? 'RECONNECTING'
      : this.store.getDisplayState();
    this.stateBadgeEl.className = `text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded-full border ${badgeClassesForHonestState(honestState)}`;
    this.stateBadgeEl.textContent = this.loadingChart ? 'RECONNECTING…' : honestState;
    this.stateBadgeEl.setAttribute('data-live-state', honestState);
  }

  private syncGenerateButton(): void {
    if (!this.genBtnEl) return;
    const cd = this.getCooldownSec();
    if (this.generating) {
      this.genBtnEl.disabled = true;
      this.genBtnEl.textContent = 'ANALYZING LIVE DATA…';
    } else if (cd > 0) {
      this.genBtnEl.disabled = true;
      this.genBtnEl.textContent = `WAIT ${cd}s…`;
    } else {
      this.genBtnEl.disabled = false;
      this.genBtnEl.textContent = `GENERATE ${this.symbol} SIGNAL`;
    }
  }

  private getMatchingSignal(): BinanceSignalResultDto | null {
    if (!this.signal) return null;
    return isSnapshotMatchingContext({
      snapshotSymbol: this.signal.symbol,
      activeSymbol: this.symbol,
      snapshotTimeframe: this.signal.timeframe,
      activeTimeframe: this.timeframe,
    })
      ? this.signal
      : null;
  }

  private renderOrb(): void {
    if (!this.orbHostEl) return;
    this.orbHostEl.replaceChildren();
    const s = this.getMatchingSignal();
    const trendLevel: MarketTrendLevel =
      s?.marketTrend ??
      (s?.trendDirection === 'BULLISH'
        ? 'BULLISH'
        : s?.trendDirection === 'BEARISH'
          ? 'BEARISH'
          : 'NEUTRAL');
    const stance = trendLevelToStance(trendLevel);
    this.orbHostEl.append(
      createTriIndicatorOrb({
        stance,
        trendHeaderLabel: formatMarketTrendLabel(trendLevel, 'en'),
        symbol: this.pair?.baseAsset ?? this.symbol,
        priceText: this.livePrice ? `$${formatCryptoPrice(this.livePrice, this.klines?.decimals ?? this.pair?.decimals)}` : '—',
        timeframe: this.timeframe,
        loading: this.generating,
        bullishCount: s?.bullishScore,
        bearishCount: s?.bearishScore,
        centerLabel: s ? s.signal : 'READY',
        compact: true,
      }),
    );
  }

  private populateChart(): void {
    if (!this.chartEl || this.candles.length === 0) return;
    this.destroyChart();

    const dec = this.klines?.decimals ?? this.pair?.decimals ?? 2;
    const chart = createChart(this.chartEl, {
      layout: {
        background: { type: ColorType.Solid, color: '#080A0F' },
        textColor: '#94A3B8',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.04)' },
        horzLines: { color: 'rgba(255,255,255,0.04)' },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: {
        borderColor: 'rgba(255,255,255,0.08)',
        autoScale: true,
      },
      timeScale: {
        borderColor: 'rgba(255,255,255,0.08)',
        timeVisible: true,
        secondsVisible: this.timeframe === 'M1',
      },
      width: this.chartEl.clientWidth || 640,
      height: this.chartEl.clientHeight || 360,
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#22C55E',
      downColor: '#EF4444',
      borderVisible: false,
      wickUpColor: '#22C55E',
      wickDownColor: '#EF4444',
      priceFormat: { type: 'price', precision: dec, minMove: 10 ** -dec },
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 },
    });

    const ema20Series = chart.addSeries(LineSeries, {
      color: '#38BDF8',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const ema50Series = chart.addSeries(LineSeries, {
      color: '#F59E0B',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const ema200Series = chart.addSeries(LineSeries, {
      color: '#A78BFA',
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const vwapSeries = chart.addSeries(LineSeries, {
      color: '#D4AF37',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    candleSeries.setData(
      this.candles.map((c) => ({
        time: c.timeSec as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );
    volumeSeries.setData(
      this.candles.map((c) => ({
        time: c.timeSec as UTCTimestamp,
        value: c.volume,
        color: c.close >= c.open ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)',
      })),
    );
    ema20Series.setData(computeEmaPoints(this.candles, 20));
    ema50Series.setData(computeEmaPoints(this.candles, 50));
    ema200Series.setData(computeEmaPoints(this.candles, 200));
    vwapSeries.setData(computeVwapPoints(this.candles));

    chart.timeScale().fitContent();

    this.chart = chart;
    this.candleSeries = candleSeries;
    this.volumeSeries = volumeSeries;
    this.ema20Series = ema20Series;
    this.ema50Series = ema50Series;
    this.ema200Series = ema200Series;
    this.vwapSeries = vwapSeries;

    this.resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0 && this.chart) {
        this.chart.applyOptions({ width: Math.floor(rect.width), height: Math.floor(rect.height) });
      }
    });
    this.resizeObserver.observe(this.chartEl);

    this.drawSignalLines();
  }

  private drawSignalLines(): void {
    if (!this.candleSeries) return;
    for (const line of this.activeLines) {
      try {
        this.candleSeries.removePriceLine(line);
      } catch {
        // ignore
      }
    }
    this.activeLines = [];
    if (!this.signal) return;

    const addLine = (price: number | null, title: string, color: string, style = LineStyle.Solid) => {
      if (price === null || !Number.isFinite(price) || !this.candleSeries) return;
      this.activeLines.push(
        this.candleSeries.createPriceLine({
          price,
          color,
          lineWidth: 2,
          lineStyle: style,
          axisLabelVisible: true,
          title,
        }),
      );
    };

    // Draw Support / Resistance
    for (const z of this.signal.supportResistance.slice(0, 4)) {
      addLine(
        z.midpoint,
        z.kind === 'SUPPORT' ? 'SUP' : 'RES',
        z.kind === 'SUPPORT' ? 'rgba(34,197,94,0.45)' : 'rgba(239,68,68,0.45)',
        LineStyle.Dotted,
      );
    }

    // Draw active trade plan lines when BUY or SELL
    if (this.signal.signal !== 'WAIT') {
      addLine(this.signal.entryPrice, 'ENTRY', '#F3D98B', LineStyle.Solid);
      addLine(this.signal.stopLoss, 'SL', '#EF4444', LineStyle.Dashed);
      addLine(this.signal.takeProfit1, 'TP1', '#22C55E', LineStyle.Dashed);
      addLine(this.signal.takeProfit2, 'TP2', '#10B981', LineStyle.Solid);
    }
  }

  private async handleGenerateSignal(): Promise<void> {
    if (this.generating || this.getCooldownSec() > 0) return;
    this.generating = true;
    this.signalError = null;
    this.syncGenerateButton();
    this.renderOrb();

    try {
      const result = await binanceApi.generateSignal(this.symbol, this.timeframe);
      if (this.disposed) return;
      this.signal = result;
      this.startCooldown(10);
      this.drawSignalLines();
      this.renderSignalCard();
    } catch (err) {
      if (this.disposed) return;
      if (err instanceof NetworkRequestError && err.code === 'SIGNAL_COOLDOWN') {
        this.startCooldown(10);
      }
      this.signalError =
        err instanceof Error ? err.message : 'Unable to generate multi-asset signal.';
      this.renderSignalCard();
    } finally {
      this.generating = false;
      this.syncGenerateButton();
      this.renderOrb();
      window.dispatchEvent(new CustomEvent('novexia:quota-changed'));
    }
  }

  private renderSignalCard(): void {
    if (!this.signalHostEl) return;
    this.signalHostEl.replaceChildren();

    if (this.signalError || this.lastError) {
      const box = el(
        'div',
        'rounded-xl border border-[#EF4444]/35 bg-[#EF4444]/10 px-4 py-3 text-xs text-[#FCA5A5]',
        this.signalError ?? this.lastError ?? 'Data error',
      );
      this.signalHostEl.append(box);
    }

    const s = this.getMatchingSignal();
    if (!s) {
      const empty = el(
        'div',
        'rounded-2xl border border-white/10 bg-[#0B0D12] p-6 text-center space-y-1.5',
      );
      empty.append(
        el('div', 'text-sm font-semibold text-white', `Ready to analyze ${this.symbol} (${this.timeframe})`),
        el(
          'p',
          'text-xs text-[#94A3B8] max-w-xl mx-auto',
          'Click GENERATE SIGNAL to run real multi-indicator confluence (EMA 20/50/200, RSI 14, MACD, ATR, VWAP, Volume, S/R, Market Structure, and Multi-Timeframe confirmation) directly on live Binance Spot OHLCV data.',
        ),
      );
      this.signalHostEl.append(empty);
      return;
    }

    const tone =
      s.signal === 'BUY'
        ? {
            border: 'border-[#22C55E]/45',
            bg: 'from-[#07190F] to-[#0B0D12]',
            pill: 'bg-[#22C55E]/20 text-[#4ADE80] border-[#22C55E]/50',
          }
        : s.signal === 'SELL'
          ? {
              border: 'border-[#EF4444]/45',
              bg: 'from-[#1D090A] to-[#0B0D12]',
              pill: 'bg-[#EF4444]/20 text-[#FCA5A5] border-[#EF4444]/50',
            }
          : {
              border: 'border-[#D4AF37]/35',
              bg: 'from-[#14110A] to-[#0B0D12]',
              pill: 'bg-[#D4AF37]/15 text-[#F3D98B] border-[#D4AF37]/45',
            };

    const card = el('div', `rounded-2xl border ${tone.border} bg-gradient-to-br ${tone.bg} p-4 sm:p-5 space-y-4 shadow-xl`);
    card.setAttribute('data-testid', 'crypto-signal-result');

    // Top summary row — separated signal & market trend
    const top = el('div', 'flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3');
    const leftTop = el('div', 'flex flex-wrap items-center gap-3');
    const signalBadgeText = s.isCountertrend && s.countertrendLabel ? s.countertrendLabel : s.signal;
    leftTop.append(
      el(
        'span',
        `px-4 py-1.5 rounded-xl border text-sm sm:text-base font-extrabold tracking-wide ${
          s.isCountertrend ? 'bg-[#F59E0B]/20 text-[#FCD34D] border-[#F59E0B]/50' : tone.pill
        }`,
        signalBadgeText,
      ),
      el('div', 'text-xs text-[#CBD5E1] font-mono', `${s.symbol} · ${s.timeframe} → Confirm ${s.confirmationTimeframe}`),
    );
    const rightTop = el('div', 'flex flex-wrap items-center gap-2 text-xs font-mono');
    rightTop.append(
      el('span', 'px-2.5 py-1 rounded-lg bg-white/5 text-[#CBD5E1]', `Confidence: ${s.confidenceScore}/100`),
      el('span', 'px-2.5 py-1 rounded-lg bg-white/5 text-[#94A3B8]', s.dataQuality),
    );
    top.append(leftTop, rightTop);
    card.append(top);

    // Price Levels Grid
    const lvls = el('div', 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5');
    const makeLvl = (label: string, val: string, color = 'text-white') => {
      const cell = el('div', 'rounded-xl bg-[#07090D]/80 border border-white/10 p-2.5');
      cell.append(
        el('div', 'text-[10px] uppercase tracking-wider text-[#64748B]', label),
        el('div', `text-sm font-mono font-bold mt-0.5 ${color}`, val),
      );
      return cell;
    };
    lvls.append(
      makeLvl('Market Price', s.marketPrice !== null ? `$${formatCryptoPrice(s.marketPrice, s.decimals)}` : '—', 'text-[#F3D98B]'),
      makeLvl('Entry', s.entryPrice !== null ? `$${formatCryptoPrice(s.entryPrice, s.decimals)}` : 'WAIT'),
      makeLvl('Stop Loss', s.stopLoss !== null ? `$${formatCryptoPrice(s.stopLoss, s.decimals)}` : '—', 'text-[#FCA5A5]'),
      makeLvl('Take Profit 1', s.takeProfit1 !== null ? `$${formatCryptoPrice(s.takeProfit1, s.decimals)}` : '—', 'text-[#4ADE80]'),
      makeLvl('Take Profit 2', s.takeProfit2 !== null ? `$${formatCryptoPrice(s.takeProfit2, s.decimals)}` : '—', 'text-[#34D399]'),
      makeLvl('Risk / Reward', s.riskRewardRatio !== null ? `1:${s.riskRewardRatio.toFixed(2)}` : '—', 'text-[#7DD3FC]'),
    );
    card.append(lvls);

    // Context row (explicitly labeled MARKET TREND separate from signal)
    const meta = el('div', 'grid grid-cols-2 md:grid-cols-4 gap-2.5 text-xs');
    meta.append(
      makeLvl('Market Trend', s.marketTrendLabel ?? s.trendLabel, s.trendDirection === 'BULLISH' ? 'text-[#4ADE80]' : s.trendDirection === 'BEARISH' ? 'text-[#FCA5A5]' : 'text-[#F3D98B]'),
      makeLvl('Structure', s.marketStructure),
      makeLvl('Volatility', s.volatilityLabel),
      makeLvl('Momentum', s.momentumLabel),
    );
    card.append(meta);

    // Multi-Timeframe Matrix (M1..D1) when supplied
    if (s.mtfSummary && s.mtfSummary.length > 0) {
      const mtfRow = el('div', 'flex flex-wrap items-center gap-1.5');
      mtfRow.append(el('span', 'text-[10px] font-mono uppercase tracking-wider text-[#64748B] mr-1', 'MTF:'));
      for (const m of s.mtfSummary) {
        const cls = !m.available
          ? 'border-white/10 bg-white/[0.02] text-[#64748B]'
          : m.trendDirection === 'BULLISH'
            ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#4ADE80]'
            : m.trendDirection === 'BEARISH'
              ? 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]'
              : 'border-[#D4AF37]/30 bg-[#D4AF37]/10 text-[#F3D98B]';
        const pill = el(
          'span',
          `px-2 py-0.5 rounded border text-[10px] font-mono ${cls}`,
          `${m.timeframe}: ${m.available ? m.trendLevel.replace('_', ' ') : 'N/A'}`,
        );
        mtfRow.append(pill);
      }
      card.append(mtfRow);
    }

    // Technical Explanation & Volume validation note
    if (s.volumeNote) {
      card.append(
        el(
          'div',
          `text-[11px] font-mono px-3 py-1.5 rounded-lg border ${
            s.volumeAvailable
              ? 'border-[#22C55E]/25 bg-[#22C55E]/5 text-[#6EE7B7]'
              : 'border-[#F59E0B]/30 bg-[#F59E0B]/10 text-[#FCD34D]'
          }`,
          s.volumeNote,
        ),
      );
    }

    // Indicator Matrix
    const ind = s.indicators;
    const indGrid = el('div', 'grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs');
    indGrid.append(
      makeLvl('EMA 20', ind.ema20 !== null ? formatCryptoPrice(ind.ema20, s.decimals) : '—', 'text-[#38BDF8]'),
      makeLvl('EMA 50', ind.ema50 !== null ? formatCryptoPrice(ind.ema50, s.decimals) : '—', 'text-[#F59E0B]'),
      makeLvl('EMA 200', ind.ema200 !== null ? formatCryptoPrice(ind.ema200, s.decimals) : '—', 'text-[#A78BFA]'),
      makeLvl('VWAP', ind.vwap !== null ? formatCryptoPrice(ind.vwap, s.decimals) : '—', 'text-[#F3D98B]'),
      makeLvl('RSI 14', ind.rsi14 !== null ? ind.rsi14.toFixed(1) : '—'),
      makeLvl('MACD Hist', ind.macdHistogram !== null ? ind.macdHistogram.toFixed(Math.min(6, s.decimals + 1)) : '—'),
      makeLvl('ATR 14', ind.atr14 !== null ? `${formatCryptoPrice(ind.atr14, s.decimals)} (${ind.atrPercent?.toFixed(2) ?? '—'}%)` : '—'),
      makeLvl('Volume Ratio', ind.volumeRatio !== null ? `${ind.volumeRatio.toFixed(2)}× avg20` : 'Unavailable'),
    );
    card.append(indGrid);

    // Support / Resistance zones table
    if (s.supportResistance.length > 0) {
      const srWrap = el('div', 'rounded-xl border border-white/10 bg-[#07090D]/70 p-3 overflow-x-auto');
      srWrap.append(el('div', 'text-[10px] uppercase tracking-widest text-[#94A3B8] mb-2 font-semibold', 'Key Support & Resistance Zones'));
      const tbl = document.createElement('table');
      tbl.className = 'w-full text-[11px] font-mono text-left';
      tbl.innerHTML = `<thead class="text-[#64748B] border-b border-white/10"><tr><th class="py-1 pr-3">Zone</th><th class="py-1 pr-3">Range</th><th class="py-1 pr-3">Touches</th><th class="py-1">Strength</th></tr></thead>`;
      const tbody = document.createElement('tbody');
      for (const z of s.supportResistance) {
        const tr = document.createElement('tr');
        tr.className = 'border-b border-white/5';
        const td1 = el('td', `py-1.5 pr-3 font-semibold ${z.kind === 'SUPPORT' ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'}`, z.kind);
        const td2 = el('td', 'py-1.5 pr-3 text-[#E2E8F0]', `$${formatCryptoPrice(z.low, s.decimals)} – $${formatCryptoPrice(z.high, s.decimals)}`);
        const td3 = el('td', 'py-1.5 pr-3 text-[#94A3B8]', String(z.touches));
        const td4 = el('td', 'py-1.5 text-[#F3D98B]', z.strength);
        tr.append(td1, td2, td3, td4);
        tbody.append(tr);
      }
      tbl.append(tbody);
      srWrap.append(tbl);
      card.append(srWrap);
    }

    // Dual timestamp + Educational Disclaimer
    const foot = el('div', 'pt-2 border-t border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[10px] text-[#64748B] font-mono');
    foot.append(
      el('span', '', `Last closed candle: ${s.lastCompletedCandleUtc ?? '—'} · Analyzed: ${s.analysisTimestampUtc ?? s.generatedAtUtc}`),
      el('span', '', `${s.candleCount} closed candles · Binance Spot`),
    );
    card.append(foot, el('p', 'text-[10px] text-[#64748B] italic', s.disclaimer));

    this.signalHostEl.append(card);

    // Structured explanation directly below every crypto signal
    if (s.signalExplanation) {
      this.signalHostEl.append(
        renderSignalExplanationCard(s.signalExplanation, {
          symbol: s.symbol,
          timeframe: s.timeframe,
          priceDecimals: s.decimals,
        }),
      );
    }
  }
}
