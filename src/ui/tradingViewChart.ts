import {
  AreaSeries,
  BarSeries,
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
  type SeriesType,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { OhlcCandle } from '../xauusd/types.ts';
import type { ChartOverlaysResponse, XauusdAnalysisResult } from '../xauusd/analysisTypes.ts';
import type { ChartPreferences } from './chartSettingsStore.ts';

export interface ActiveSignalOverlay {
  analysis: XauusdAnalysisResult | null;
  expired: boolean;
}

export interface HoverCandlePayload {
  candle: OhlcCandle | null;
}

function toUtcSec(ms: number): UTCTimestamp {
  return Math.floor(ms / 1000) as UTCTimestamp;
}

/**
 * TradingView Lightweight Charts v5 powered XAUUSD chart.
 * Supports true zero-flicker live tick updates (`updateLatestCandle`),
 * 4 styles, custom themes, multi-pane backend indicators (EMA/SMA/BB/VWAP/
 * Ichimoku/RSI/MACD/Stochastic/ADX/ATR/Volume), and synchronized Signal overlays.
 */
export class TradingViewXauusdChart {
  private readonly container: HTMLElement;
  private chart: IChartApi | null = null;
  private mainSeries: ISeriesApi<SeriesType> | null = null;
  private mainStyle: ChartPreferences['style'] = 'candles';
  private priceLines: IPriceLine[] = [];
  private indicatorSeries: Array<ISeriesApi<SeriesType>> = [];
  private candles: OhlcCandle[] = [];
  private candleMap = new Map<number, OhlcCandle>();
  private overlays: ChartOverlaysResponse | null = null;
  private prefs: ChartPreferences;
  private signalOverlay: ActiveSignalOverlay = { analysis: null, expired: false };
  private cachedBannerEl: HTMLElement | null = null;
  private resizeObserver: ResizeObserver;
  private resizeRaf: number | null = null;
  private lastWidth = 0;
  private lastHeight = 0;
  private onHover?: (payload: HoverCandlePayload) => void;

  constructor(
    container: HTMLElement,
    prefs: ChartPreferences,
    onHover?: (payload: HoverCandlePayload) => void,
  ) {
    this.container = container;
    this.prefs = structuredClone(prefs);
    this.onHover = onHover;

    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeRaf !== null) return;
      this.resizeRaf = window.requestAnimationFrame(() => {
        this.resizeRaf = null;
        if (!this.chart || !this.container.isConnected) return;
        const w = Math.max(240, Math.floor(this.container.clientWidth));
        const h = Math.max(260, Math.floor(this.container.clientHeight));
        if (w === this.lastWidth && h === this.lastHeight) return;
        this.lastWidth = w;
        this.lastHeight = h;
        this.chart.applyOptions({ width: w, height: h });
      });
    });
    this.resizeObserver.observe(container);
    this.initChart();
  }

  private initChart(): void {
    this.destroyChartOnly();
    const width = Math.max(240, Math.floor(this.container.clientWidth || 720));
    const height = Math.max(260, Math.floor(this.container.clientHeight || 480));
    this.lastWidth = width;
    this.lastHeight = height;

    const chart = createChart(this.container, {
      width,
      height,
      layout: {
        background: { type: ColorType.Solid, color: this.prefs.colors.background },
        textColor: this.prefs.colors.text,
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: this.prefs.options.compactMode ? 10 : 11,
        panes: {
          separatorColor: 'rgba(255,255,255,0.08)',
          separatorHoverColor: 'rgba(212,175,55,0.35)',
          enableResize: true,
        },
      },
      grid: {
        vertLines: {
          visible: this.prefs.options.gridVisible,
          color: this.prefs.colors.grid,
          style: LineStyle.Solid,
        },
        horzLines: {
          visible: this.prefs.options.gridVisible,
          color: this.prefs.colors.grid,
          style: LineStyle.Solid,
        },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: 'rgba(212,175,55,0.45)',
          labelBackgroundColor: '#151B26',
        },
        horzLine: {
          color: 'rgba(212,175,55,0.45)',
          labelBackgroundColor: '#D4AF37',
        },
      },
      rightPriceScale: {
        borderColor: 'rgba(255,255,255,0.1)',
        autoScale: this.prefs.options.autoScale,
      },
      timeScale: {
        borderColor: 'rgba(255,255,255,0.1)',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
        shiftVisibleRangeOnNewBar: this.prefs.options.autoScroll,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true,
      },
    });

    this.chart = chart;
    this.mainStyle = this.prefs.style;
    this.mainSeries = this.createMainSeries(chart, this.prefs);

    chart.subscribeCrosshairMove((param) => {
      if (!this.onHover) return;
      if (!param.time) {
        this.onHover({ candle: null });
        return;
      }
      const key = typeof param.time === 'number' ? param.time : null;
      this.onHover({ candle: key !== null ? (this.candleMap.get(key) ?? null) : null });
    });

    this.populateMainSeries();
    this.rebuildIndicatorSeries();
    this.rebuildPriceLines();
    if (this.candles.length > 0 && this.prefs.options.autoScroll) {
      chart.timeScale().scrollToRealTime();
    }
  }

  private createMainSeries(chart: IChartApi, prefs: ChartPreferences): ISeriesApi<SeriesType> {
    const common = {
      priceLineVisible: prefs.options.showCurrentPriceLine,
      lastValueVisible: true,
      priceFormat: { type: 'price' as const, precision: 2, minMove: 0.01 },
    };
    if (prefs.style === 'ohlc') {
      return chart.addSeries(BarSeries, {
        ...common,
        upColor: prefs.colors.bullish,
        downColor: prefs.colors.bearish,
      });
    }
    if (prefs.style === 'line') {
      return chart.addSeries(LineSeries, {
        ...common,
        color: '#D4AF37',
        lineWidth: 2,
      });
    }
    if (prefs.style === 'area') {
      return chart.addSeries(AreaSeries, {
        ...common,
        lineColor: '#D4AF37',
        topColor: 'rgba(212,175,55,0.28)',
        bottomColor: 'rgba(212,175,55,0.01)',
        lineWidth: 2,
      });
    }
    return chart.addSeries(CandlestickSeries, {
      ...common,
      upColor: prefs.colors.bullish,
      downColor: prefs.colors.bearish,
      borderUpColor: prefs.colors.bullish,
      borderDownColor: prefs.colors.bearish,
      wickUpColor: prefs.colors.bullish,
      wickDownColor: prefs.colors.bearish,
    });
  }

  private populateMainSeries(): void {
    if (!this.mainSeries) return;
    this.candleMap.clear();
    const seen = new Set<number>();
    const ordered: OhlcCandle[] = [];
    for (const c of this.candles) {
      const sec = toUtcSec(c.timestampMs);
      if (seen.has(sec)) continue;
      seen.add(sec);
      this.candleMap.set(sec, c);
      ordered.push(c);
    }
    ordered.sort((a, b) => a.timestampMs - b.timestampMs);

    if (this.mainStyle === 'line' || this.mainStyle === 'area') {
      this.mainSeries.setData(ordered.map((c) => ({ time: toUtcSec(c.timestampMs), value: c.close })));
    } else {
      this.mainSeries.setData(
        ordered.map((c) => ({
          time: toUtcSec(c.timestampMs),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        })),
      );
    }
  }

  setData(
    candles: OhlcCandle[],
    overlays: ChartOverlaysResponse | null,
    cachedBanner: string | null = null,
  ): void {
    this.candles = candles;
    this.overlays = overlays;
    this.updateCachedBanner(cachedBanner);
    if (!this.chart || !this.mainSeries) {
      this.initChart();
      return;
    }
    this.populateMainSeries();
    this.rebuildIndicatorSeries();
    this.rebuildPriceLines();
    if (this.prefs.options.autoScroll) {
      this.chart.timeScale().scrollToRealTime();
    }
  }

  setOverlays(overlays: ChartOverlaysResponse | null): void {
    this.overlays = overlays;
    this.rebuildIndicatorSeries();
    this.rebuildPriceLines();
  }

  setSignalOverlay(overlay: ActiveSignalOverlay): void {
    this.signalOverlay = overlay;
    this.rebuildPriceLines();
  }

  /**
   * True real-time update for the forming candlestick (or new bar on timeframe boundary)
   * WITHOUT recreating the chart or disturbing zoom/pan state!
   */
  updateLatestCandle(candle: OhlcCandle, openedNewBar: boolean): void {
    if (!this.mainSeries) return;
    const sec = toUtcSec(candle.timestampMs);
    this.candleMap.set(sec, candle);
    if (openedNewBar) {
      this.candles = [...this.candles, candle];
    } else if (this.candles.length > 0) {
      this.candles[this.candles.length - 1] = candle;
    } else {
      this.candles = [candle];
    }
    try {
      if (this.mainStyle === 'line' || this.mainStyle === 'area') {
        this.mainSeries.update({ time: sec, value: candle.close });
      } else {
        this.mainSeries.update({
          time: sec,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
        });
      }
      if (openedNewBar && this.prefs.options.autoScroll && this.chart) {
        this.chart.timeScale().scrollToRealTime();
      }
    } catch {
      // Fall back to full setData if timestamp order shifted across provider refresh
      this.populateMainSeries();
    }
  }

  applyPreferences(next: ChartPreferences): void {
    const styleChanged = next.style !== this.mainStyle;
    this.prefs = structuredClone(next);
    if (styleChanged || !this.chart) {
      this.initChart();
      return;
    }
    this.chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: next.colors.background },
        textColor: next.colors.text,
        fontSize: next.options.compactMode ? 10 : 11,
      },
      grid: {
        vertLines: { visible: next.options.gridVisible, color: next.colors.grid },
        horzLines: { visible: next.options.gridVisible, color: next.colors.grid },
      },
      rightPriceScale: { autoScale: next.options.autoScale },
      timeScale: { shiftVisibleRangeOnNewBar: next.options.autoScroll },
    });
    if (this.mainSeries) {
      if (next.style === 'candles') {
        this.mainSeries.applyOptions({
          priceLineVisible: next.options.showCurrentPriceLine,
          upColor: next.colors.bullish,
          downColor: next.colors.bearish,
          borderUpColor: next.colors.bullish,
          borderDownColor: next.colors.bearish,
          wickUpColor: next.colors.bullish,
          wickDownColor: next.colors.bearish,
        });
      } else if (next.style === 'ohlc') {
        this.mainSeries.applyOptions({
          priceLineVisible: next.options.showCurrentPriceLine,
          upColor: next.colors.bullish,
          downColor: next.colors.bearish,
        });
      } else {
        this.mainSeries.applyOptions({
          priceLineVisible: next.options.showCurrentPriceLine,
        });
      }
    }
    this.rebuildIndicatorSeries();
    this.rebuildPriceLines();
  }

  zoomIn(): void {
    if (!this.chart) return;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const center = (range.from + range.to) / 2;
    const half = Math.max(8, (range.to - range.from) * 0.35);
    this.chart.timeScale().setVisibleLogicalRange({ from: center - half, to: center + half });
  }

  zoomOut(): void {
    if (!this.chart) return;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const center = (range.from + range.to) / 2;
    const half = Math.min(400, (range.to - range.from) * 0.72);
    this.chart.timeScale().setVisibleLogicalRange({ from: center - half, to: center + half });
  }

  resetView(): void {
    if (!this.chart) return;
    this.chart.priceScale('right').applyOptions({ autoScale: true });
    this.chart.timeScale().fitContent();
  }

  scrollToLatest(): void {
    this.chart?.timeScale().scrollToRealTime();
  }

  private clearIndicatorSeries(): void {
    if (!this.chart) return;
    for (const s of this.indicatorSeries) {
      try {
        this.chart.removeSeries(s);
      } catch {
        // Ignore already removed series
      }
    }
    this.indicatorSeries = [];
  }

  private rebuildIndicatorSeries(): void {
    this.clearIndicatorSeries();
    if (!this.chart || !this.overlays || this.overlays.timestamps.length === 0) return;

    const chart = this.chart;
    const ts = this.overlays.timestamps;
    const ser = this.overlays.series;
    const ind = this.prefs.indicators;

    const linePoints = (values: Array<number | null>) => {
      const out: Array<{ time: UTCTimestamp; value: number }> = [];
      const seen = new Set<number>();
      for (let i = 0; i < Math.min(ts.length, values.length); i++) {
        const v = values[i];
        const sec = toUtcSec(ts[i]);
        if (v !== null && Number.isFinite(v) && !seen.has(sec)) {
          seen.add(sec);
          out.push({ time: sec, value: v });
        }
      }
      out.sort((a, b) => a.time - b.time);
      return out;
    };

    const addOverlayLine = (
      values: Array<number | null>,
      color: string,
      title: string,
      lineWidth: 1 | 2 | 3 | 4 = 1,
      lineStyle = LineStyle.Solid,
      paneIndex = 0,
    ) => {
      const pts = linePoints(values);
      if (pts.length === 0) return;
      const s = chart.addSeries(
        LineSeries,
        {
          color,
          lineWidth,
          lineStyle,
          title,
          lastValueVisible: paneIndex > 0,
          priceLineVisible: false,
        },
        paneIndex,
      );
      s.setData(pts);
      this.indicatorSeries.push(s);
    };

    if (ind.ema) {
      addOverlayLine(ser.ema20, '#F0D98A', 'EMA20', 1);
      addOverlayLine(ser.ema50, '#38BDF8', 'EMA50', 1);
      addOverlayLine(ser.ema200, '#A78BFA', 'EMA200', 2);
    }
    if (ind.sma) {
      addOverlayLine(ser.sma20, '#FB923C', 'SMA20', 1, LineStyle.Dashed);
      addOverlayLine(ser.sma50, '#F472B6', 'SMA50', 1, LineStyle.Dashed);
    }
    if (ind.bb) {
      addOverlayLine(ser.bbUpper, 'rgba(96,165,250,0.75)', 'BB+', 1, LineStyle.Dotted);
      addOverlayLine(ser.bbMiddle, 'rgba(148,163,184,0.65)', 'BB Mid', 1, LineStyle.Dotted);
      addOverlayLine(ser.bbLower, 'rgba(96,165,250,0.75)', 'BB-', 1, LineStyle.Dotted);
    }
    if (ind.vwap && this.overlays.volumeAvailable) {
      addOverlayLine(ser.vwap, '#2DD4BF', 'VWAP', 2);
    }
    if (ind.ichimoku) {
      addOverlayLine(ser.ichimokuTenkan, '#EF4444', 'Tenkan', 1);
      addOverlayLine(ser.ichimokuKijun, '#3B82F6', 'Kijun', 1);
      addOverlayLine(ser.ichimokuSpanA, 'rgba(16,185,129,0.55)', 'SpanA', 1, LineStyle.Dashed);
      addOverlayLine(ser.ichimokuSpanB, 'rgba(239,68,68,0.55)', 'SpanB', 1, LineStyle.Dashed);
    }

    // Sub-pane index allocation (pane 0 is main price)
    let nextPane = 1;

    if (ind.volume && this.overlays.volumeAvailable) {
      const volPts: Array<{ time: UTCTimestamp; value: number; color: string }> = [];
      const seen = new Set<number>();
      for (const c of this.candles) {
        const sec = toUtcSec(c.timestampMs);
        if (c.volume !== null && Number.isFinite(c.volume) && !seen.has(sec)) {
          seen.add(sec);
          volPts.push({
            time: sec,
            value: c.volume,
            color: c.close >= c.open ? 'rgba(16,185,129,0.45)' : 'rgba(239,68,68,0.45)',
          });
        }
      }
      if (volPts.length > 0) {
        const vs = chart.addSeries(
          HistogramSeries,
          { priceFormat: { type: 'volume' }, title: 'Vol (tick)' },
          nextPane++,
        );
        vs.setData(volPts);
        this.indicatorSeries.push(vs);
      }
    }

    if (ind.rsi) {
      const p = nextPane++;
      addOverlayLine(ser.rsi14, '#F0D98A', 'RSI(14)', 2, LineStyle.Solid, p);
    }
    if (ind.macd) {
      const p = nextPane++;
      const histPts: Array<{ time: UTCTimestamp; value: number; color: string }> = [];
      const seen = new Set<number>();
      for (let i = 0; i < Math.min(ts.length, ser.macdHistogram.length); i++) {
        const h = ser.macdHistogram[i];
        const sec = toUtcSec(ts[i]);
        if (h !== null && Number.isFinite(h) && !seen.has(sec)) {
          seen.add(sec);
          histPts.push({
            time: sec,
            value: h,
            color: h >= 0 ? 'rgba(16,185,129,0.55)' : 'rgba(239,68,68,0.55)',
          });
        }
      }
      if (histPts.length > 0) {
        const hs = chart.addSeries(HistogramSeries, { title: 'MACD Hist' }, p);
        hs.setData(histPts);
        this.indicatorSeries.push(hs);
      }
      addOverlayLine(ser.macdLine, '#38BDF8', 'MACD', 1, LineStyle.Solid, p);
      addOverlayLine(ser.macdSignal, '#FB923C', 'Signal', 1, LineStyle.Solid, p);
    }
    if (ind.stochastic) {
      const p = nextPane++;
      addOverlayLine(ser.stochK, '#38BDF8', '%K(14)', 2, LineStyle.Solid, p);
      addOverlayLine(ser.stochD, '#FB923C', '%D(3)', 1, LineStyle.Solid, p);
    }
    if (ind.adx) {
      const p = nextPane++;
      addOverlayLine(ser.adx14, '#D4AF37', 'ADX(14)', 2, LineStyle.Solid, p);
      addOverlayLine(ser.plusDi14, '#10B981', '+DI', 1, LineStyle.Solid, p);
      addOverlayLine(ser.minusDi14, '#EF4444', '-DI', 1, LineStyle.Solid, p);
    }
    if (ind.atr) {
      const p = nextPane++;
      addOverlayLine(ser.atr14, '#C084FC', 'ATR(14)', 2, LineStyle.Solid, p);
    }
  }

  private clearPriceLines(): void {
    if (!this.mainSeries) return;
    for (const pl of this.priceLines) {
      try {
        this.mainSeries.removePriceLine(pl);
      } catch {
        // Ignore stale price line handle
      }
    }
    this.priceLines = [];
  }

  private rebuildPriceLines(): void {
    this.clearPriceLines();
    if (!this.mainSeries) return;

    const pushLine = (
      price: number | null | undefined,
      title: string,
      color: string,
      lineStyle = LineStyle.Solid,
      lineWidth: 1 | 2 | 3 | 4 = 1,
    ) => {
      if (price === null || price === undefined || !Number.isFinite(price)) return;
      if (!this.mainSeries) return;
      this.priceLines.push(
        this.mainSeries.createPriceLine({
          price,
          color,
          lineWidth,
          lineStyle,
          axisLabelVisible: true,
          title,
        }),
      );
    };

    const disp = this.prefs.display;

    if (this.overlays) {
      if (disp.supportsResistances) {
        for (const s of this.overlays.supports.slice(0, 3)) {
          pushLine(s.midpoint, `SUP`, 'rgba(16,185,129,0.7)', LineStyle.Dashed, 1);
        }
        for (const r of this.overlays.resistances.slice(0, 3)) {
          pushLine(r.midpoint, `RES`, 'rgba(239,68,68,0.7)', LineStyle.Dashed, 1);
        }
      }
      if (disp.orderBlocks) {
        for (const ob of this.overlays.orderBlocks.slice(-3)) {
          const mid = (ob.priceLow + ob.priceHigh) / 2;
          pushLine(
            mid,
            ob.kind === 'ORDER_BLOCK_BULLISH' ? 'OB+' : 'OB-',
            ob.kind === 'ORDER_BLOCK_BULLISH' ? 'rgba(16,185,129,0.5)' : 'rgba(239,68,68,0.5)',
            LineStyle.Dotted,
            1,
          );
        }
      }
      if (disp.fvg) {
        for (const fvg of this.overlays.fvgZones.slice(-3)) {
          const mid = (fvg.priceLow + fvg.priceHigh) / 2;
          pushLine(mid, fvg.kind === 'FVG_BULLISH' ? 'FVG+' : 'FVG-', 'rgba(56,189,248,0.6)', LineStyle.Dotted, 1);
        }
      }
      if (disp.liquidity) {
        for (const lz of this.overlays.liquidityZones.slice(-3)) {
          const mid = (lz.priceLow + lz.priceHigh) / 2;
          pushLine(mid, 'LIQ', 'rgba(212,175,55,0.65)', LineStyle.Dashed, 1);
        }
      }
      if (disp.fibonacci && this.overlays.fibonacci) {
        const fib = this.overlays.fibonacci;
        pushLine(fib.retracements['0.382'], 'Fib 0.382', 'rgba(212,175,55,0.5)', LineStyle.Dotted, 1);
        pushLine(fib.retracements['0.500'], 'Fib 0.500', 'rgba(212,175,55,0.7)', LineStyle.Dotted, 1);
        pushLine(fib.retracements['0.618'], 'Fib 0.618', 'rgba(212,175,55,0.9)', LineStyle.Dashed, 1);
      }
    }

    // Active / Expired Signal Synchronization (Part H)
    const sig = this.signalOverlay.analysis;
    if (sig) {
      const dim = this.signalOverlay.expired;
      const suffix = dim ? ' (EXPIRÉ)' : '';
      if (sig.direction === 'BUY' || sig.direction === 'SELL') {
        if (disp.entry && sig.entry_price_indicative !== null) {
          pushLine(
            sig.entry_price_indicative,
            `${sig.direction} ENTRY${suffix}`,
            dim ? 'rgba(148,163,184,0.65)' : '#D4AF37',
            dim ? LineStyle.Dotted : LineStyle.Solid,
            2,
          );
        }
        if (disp.stopLoss && sig.stop_loss !== null) {
          pushLine(
            sig.stop_loss,
            `SL${suffix}`,
            dim ? 'rgba(239,68,68,0.45)' : '#EF4444',
            LineStyle.Dashed,
            2,
          );
        }
        if (disp.takeProfits) {
          pushLine(sig.take_profit_1, `TP1${suffix}`, dim ? 'rgba(16,185,129,0.4)' : '#10B981', LineStyle.Dashed, 1);
          pushLine(sig.take_profit_2, `TP2${suffix}`, dim ? 'rgba(16,185,129,0.4)' : '#10B981', LineStyle.Solid, 2);
          pushLine(sig.take_profit_3, `TP3${suffix}`, dim ? 'rgba(16,185,129,0.35)' : '#34D399', LineStyle.Dotted, 1);
        }
      } else if (sig.wait_plan?.watchPrice !== null && sig.wait_plan?.watchPrice !== undefined) {
        pushLine(
          sig.wait_plan.watchPrice,
          `À SURVEILLER${suffix}`,
          dim ? 'rgba(245,158,11,0.4)' : '#F59E0B',
          LineStyle.Dashed,
          2,
        );
        if (sig.wait_plan.watchZone) {
          pushLine(sig.wait_plan.watchZone.low, 'ZONE LOW', 'rgba(245,158,11,0.45)', LineStyle.Dotted, 1);
          pushLine(sig.wait_plan.watchZone.high, 'ZONE HIGH', 'rgba(245,158,11,0.45)', LineStyle.Dotted, 1);
        }
      }
    }
  }

  private updateCachedBanner(text: string | null): void {
    if (!text) {
      this.cachedBannerEl?.remove();
      this.cachedBannerEl = null;
      return;
    }
    if (!this.cachedBannerEl) {
      const b = document.createElement('div');
      b.className =
        'absolute top-2 left-3 z-20 px-2.5 py-1 rounded bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-[11px] font-mono text-[#FCD34D] pointer-events-none';
      this.container.appendChild(b);
      this.cachedBannerEl = b;
    }
    this.cachedBannerEl.textContent = text;
  }

  private destroyChartOnly(): void {
    this.clearPriceLines();
    this.clearIndicatorSeries();
    if (this.chart) {
      this.chart.remove();
      this.chart = null;
    }
    this.mainSeries = null;
  }

  dispose(): void {
    if (this.resizeRaf !== null) {
      window.cancelAnimationFrame(this.resizeRaf);
      this.resizeRaf = null;
    }
    this.resizeObserver.disconnect();
    this.cachedBannerEl?.remove();
    this.cachedBannerEl = null;
    this.destroyChartOnly();
  }
}
