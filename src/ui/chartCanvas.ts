import type { FeedStatus, OhlcCandle, Timeframe } from '../xauusd/types.ts';
import type { ChartOverlaysResponse } from '../xauusd/analysisTypes.ts';
import { formatChartAxisTime } from '../xauusd/timeframes.ts';

export type ChartMode = 'candles' | 'line';

export interface ChartIndicatorToggles {
  ema20: boolean;
  ema50: boolean;
  ema200: boolean;
  sma20: boolean;
  sma50: boolean;
  bb: boolean;
  vwap: boolean;
  ichimoku: boolean;
  fibonacci: boolean;
  supports: boolean;
  resistances: boolean;
  orderBlocks: boolean;
  fvg: boolean;
  bosChoch: boolean;
  liquidity: boolean;
  volume: boolean;
  rsi: boolean;
  macd: boolean;
  atr: boolean;
}

export const DEFAULT_CHART_TOGGLES: ChartIndicatorToggles = {
  ema20: true,
  ema50: true,
  ema200: false,
  sma20: false,
  sma50: false,
  bb: false,
  vwap: false,
  ichimoku: false,
  fibonacci: false,
  supports: true,
  resistances: true,
  orderBlocks: false,
  fvg: false,
  bosChoch: true,
  liquidity: false,
  volume: true,
  rsi: false,
  macd: false,
  atr: false,
};

export interface ChartHoverState {
  candle: OhlcCandle | null;
}

/**
 * TradingView-inspired multi-pane high-DPI HTML5 Canvas chart for XAUUSD.
 * Every indicator line, zone, and event annotation comes directly from backend
 * calculations — zero fabricated candles or frontend indicator re-invention.
 */
export class XauusdChartCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private candles: OhlcCandle[] = [];
  private overlays: ChartOverlaysResponse | null = null;
  private toggles: ChartIndicatorToggles = { ...DEFAULT_CHART_TOGGLES };
  private timeframe: Timeframe = 'M15';
  private mode: ChartMode = 'candles';
  private status: FeedStatus = 'DATA FEED NOT CONFIGURED';
  private cachedBanner: string | null = null;
  private visibleCount = 80;
  private panOffset = 0;
  private hoverX: number | null = null;
  private hoverY: number | null = null;
  private isDragging = false;
  private dragStartX = 0;
  private dragStartOffset = 0;
  private resizeObserver: ResizeObserver;
  private resizeRaf: number | null = null;
  private onHover?: (state: ChartHoverState) => void;

  constructor(canvas: HTMLCanvasElement, onHover?: (state: ChartHoverState) => void) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not acquire 2D canvas context.');
    this.ctx = context;
    this.onHover = onHover;

    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeRaf !== null) return;
      this.resizeRaf = window.requestAnimationFrame(() => {
        this.resizeRaf = null;
        if (!this.canvas.isConnected) return;
        this.render();
      });
    });
    this.resizeObserver.observe(canvas.parentElement ?? canvas);
    this.bindEvents();
    this.render();
  }

  setData(
    candles: OhlcCandle[],
    timeframe: Timeframe,
    status: FeedStatus,
    overlays: ChartOverlaysResponse | null = null,
    cachedBanner: string | null = null,
  ): void {
    this.candles = candles;
    this.timeframe = timeframe;
    this.status = status;
    this.overlays = overlays;
    this.cachedBanner = cachedBanner;
    this.panOffset = 0;
    this.visibleCount = Math.min(Math.max(40, candles.length), 120);
    this.render();
  }

  setOverlays(overlays: ChartOverlaysResponse | null): void {
    this.overlays = overlays;
    this.render();
  }

  setToggles(toggles: ChartIndicatorToggles): void {
    this.toggles = { ...toggles };
    this.render();
  }

  setMode(mode: ChartMode): void {
    this.mode = mode;
    this.render();
  }

  zoomIn(): void {
    if (this.candles.length === 0) return;
    this.visibleCount = Math.max(15, this.visibleCount - 16);
    const maxPan = Math.max(0, this.candles.length - this.visibleCount);
    this.panOffset = Math.min(this.panOffset, maxPan);
    this.render();
  }

  zoomOut(): void {
    if (this.candles.length === 0) return;
    this.visibleCount = Math.min(this.candles.length, this.visibleCount + 16);
    const maxPan = Math.max(0, this.candles.length - this.visibleCount);
    this.panOffset = Math.min(this.panOffset, maxPan);
    this.render();
  }

  resetView(): void {
    this.panOffset = 0;
    this.visibleCount = Math.min(Math.max(40, this.candles.length), 120);
    this.render();
  }

  dispose(): void {
    if (this.resizeRaf !== null) {
      window.cancelAnimationFrame(this.resizeRaf);
      this.resizeRaf = null;
    }
    this.resizeObserver.disconnect();
  }

  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.candles.length === 0) return;
      this.isDragging = true;
      this.dragStartX = e.clientX;
      this.dragStartOffset = this.panOffset;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.hoverX = e.clientX - rect.left;
      this.hoverY = e.clientY - rect.top;

      if (this.isDragging && this.candles.length > 0) {
        const dx = e.clientX - this.dragStartX;
        const plotWidth = Math.max(100, rect.width - 80);
        const step = plotWidth / Math.max(10, this.visibleCount);
        const shift = Math.round(dx / Math.max(1, step));
        const maxPan = Math.max(0, this.candles.length - this.visibleCount);
        this.panOffset = Math.max(0, Math.min(maxPan, this.dragStartOffset + shift));
      }
      this.render();
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (this.isDragging) {
        this.isDragging = false;
        this.canvas.releasePointerCapture(e.pointerId);
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.hoverX = null;
      this.hoverY = null;
      this.onHover?.({ candle: null });
      this.render();
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.candles.length === 0) return;
        e.preventDefault();
        const delta = e.deltaY > 0 ? 8 : -8;
        this.visibleCount = Math.max(15, Math.min(this.candles.length, this.visibleCount + delta));
        const maxPan = Math.max(0, this.candles.length - this.visibleCount);
        this.panOffset = Math.min(this.panOffset, maxPan);
        this.render();
      },
      { passive: false },
    );
  }

  private drawLineSeries(
    ctx: CanvasRenderingContext2D,
    values: Array<number | null> | undefined,
    startIdx: number,
    endIdx: number,
    stepX: number,
    priceToY: (p: number) => number,
    color: string,
    lineWidth = 1.4,
    dashed = false,
  ): void {
    if (!values || values.length === 0) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    let started = false;
    for (let i = startIdx; i < endIdx; i++) {
      const v = values[i];
      if (v === null || v === undefined || !Number.isFinite(v)) {
        started = false;
        continue;
      }
      const x = (i - startIdx) * stepX + stepX / 2;
      const y = priceToY(v);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  render(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const width = Math.max(300, parent.clientWidth);
    const height = Math.max(340, parent.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (this.canvas.width !== Math.floor(width * dpr) || this.canvas.height !== Math.floor(height * dpr)) {
      this.canvas.width = Math.floor(width * dpr);
      this.canvas.height = Math.floor(height * dpr);
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#0B0E14';
    ctx.fillRect(0, 0, width, height);

    const padRight = 80;
    const padBottom = 28;
    const padTop = 18;
    const plotW = width - padRight;
    const totalInnerH = height - padTop - padBottom;

    // Partition active oscillator sub-panes dynamically
    const ov = this.overlays;
    const hasAlignedOv = Boolean(ov && ov.timestamps.length === this.candles.length);
    const activeOscillators: Array<'rsi' | 'macd' | 'atr'> = [];
    if (hasAlignedOv && this.toggles.rsi) activeOscillators.push('rsi');
    if (hasAlignedOv && this.toggles.macd) activeOscillators.push('macd');
    if (hasAlignedOv && this.toggles.atr) activeOscillators.push('atr');

    const oscPaneH = activeOscillators.length > 0 ? Math.min(82, Math.floor((totalInnerH * 0.42) / activeOscillators.length)) : 0;
    const mainH = totalInnerH - oscPaneH * activeOscillators.length;

    // Grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.lineWidth = 1;
    const hRows = 6;
    for (let i = 0; i <= hRows; i++) {
      const y = Math.round(padTop + (mainH / hRows) * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
    }
    const vCols = 8;
    for (let i = 0; i <= vCols; i++) {
      const x = Math.round((plotW / vCols) * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + totalInnerH);
      ctx.stroke();
    }

    // Axis dividers
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.beginPath();
    ctx.moveTo(plotW + 0.5, 0);
    ctx.lineTo(plotW + 0.5, height);
    ctx.moveTo(0, padTop + totalInnerH + 0.5);
    ctx.lineTo(width, padTop + totalInnerH + 0.5);
    ctx.stroke();

    if (this.candles.length === 0) {
      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(152, 162, 179, 0.55)';
      ctx.textAlign = 'left';
      for (let i = 0; i <= hRows; i++) {
        ctx.fillText('—.—', plotW + 10, padTop + (mainH / hRows) * i + 4);
      }
      ctx.textAlign = 'center';
      ctx.fillText(this.timeframe, plotW / 2, padTop + totalInnerH + 18);
      return;
    }

    const total = this.candles.length;
    const endIdx = Math.max(1, total - this.panOffset);
    const startIdx = Math.max(0, endIdx - this.visibleCount);
    const visible = this.candles.slice(startIdx, endIdx);

    let minPrice = Infinity;
    let maxPrice = -Infinity;
    let maxVol = 0;
    for (const c of visible) {
      if (c.low < minPrice) minPrice = c.low;
      if (c.high > maxPrice) maxPrice = c.high;
      if (c.volume !== null && c.volume > maxVol) maxVol = c.volume;
    }

    const includePriceInScale = (v: number | null | undefined) => {
      if (v === null || v === undefined || !Number.isFinite(v)) return;
      if (v < minPrice) minPrice = v;
      if (v > maxPrice) maxPrice = v;
    };
    if (hasAlignedOv && ov) {
      if (this.toggles.bb) {
        for (let i = startIdx; i < endIdx; i++) {
          includePriceInScale(ov.series.bbUpper[i]);
          includePriceInScale(ov.series.bbLower[i]);
        }
      }
      if (this.toggles.ichimoku) {
        for (let i = startIdx; i < endIdx; i++) {
          includePriceInScale(ov.series.ichimokuSpanA[i]);
          includePriceInScale(ov.series.ichimokuSpanB[i]);
        }
      }
    }

    const pricePad = Math.max(0.5, (maxPrice - minPrice) * 0.08);
    minPrice -= pricePad;
    maxPrice += pricePad;
    const priceSpan = Math.max(0.01, maxPrice - minPrice);

    const volumeZoneH = this.toggles.volume && maxVol > 0 ? mainH * 0.16 : 0;
    const candleZoneH = mainH - volumeZoneH;
    const priceToY = (p: number) => padTop + ((maxPrice - p) / priceSpan) * candleZoneH;
    const stepX = plotW / visible.length;
    const bodyW = Math.max(2, Math.min(14, stepX * 0.68));

    // Price scale ticks
    ctx.font = '500 11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#98A2B3';
    ctx.textAlign = 'left';
    for (let i = 0; i <= hRows; i++) {
      const ratio = i / hRows;
      const p = maxPrice - ratio * priceSpan;
      const y = padTop + ratio * candleZoneH + 4;
      if (y < padTop + mainH - 6) ctx.fillText(p.toFixed(2), plotW + 8, y);
    }

    // Clip to main price pane
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, padTop, plotW, mainH);
    ctx.clip();

    // Backend Institutional Zones (Supports, Resistances, OB, FVG, Liquidity)
    if (ov) {
      const drawBand = (low: number, high: number, fill: string, stroke: string, label?: string) => {
        const yTop = priceToY(high);
        const yBot = priceToY(low);
        const h = Math.max(2, yBot - yTop);
        ctx.fillStyle = fill;
        ctx.fillRect(0, yTop, plotW, h);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(0, yTop, plotW, h);
        if (label) {
          ctx.fillStyle = stroke;
          ctx.font = '600 9px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillText(label, 6, Math.max(padTop + 10, yTop + 10));
        }
      };

      if (this.toggles.supports) {
        for (const s of ov.supports.slice(0, 4)) {
          drawBand(s.priceLow, s.priceHigh, 'rgba(16, 185, 129, 0.08)', 'rgba(16, 185, 129, 0.45)', `S ${s.midpoint.toFixed(1)}`);
        }
      }
      if (this.toggles.resistances) {
        for (const r of ov.resistances.slice(0, 4)) {
          drawBand(r.priceLow, r.priceHigh, 'rgba(239, 68, 68, 0.08)', 'rgba(239, 68, 68, 0.45)', `R ${r.midpoint.toFixed(1)}`);
        }
      }
      if (this.toggles.orderBlocks) {
        for (const ob of ov.orderBlocks.slice(-4)) {
          const bull = ob.kind === 'ORDER_BLOCK_BULLISH';
          drawBand(
            ob.priceLow,
            ob.priceHigh,
            bull ? 'rgba(56, 189, 248, 0.10)' : 'rgba(245, 158, 11, 0.10)',
            bull ? 'rgba(56, 189, 248, 0.5)' : 'rgba(245, 158, 11, 0.5)',
            bull ? 'OB+' : 'OB-',
          );
        }
      }
      if (this.toggles.fvg) {
        for (const f of ov.fvgZones.slice(-4)) {
          const bull = f.kind === 'FVG_BULLISH';
          drawBand(
            f.priceLow,
            f.priceHigh,
            bull ? 'rgba(168, 85, 247, 0.09)' : 'rgba(244, 63, 94, 0.09)',
            bull ? 'rgba(168, 85, 247, 0.45)' : 'rgba(244, 63, 94, 0.45)',
            bull ? 'FVG+' : 'FVG-',
          );
        }
      }
      if (this.toggles.liquidity) {
        for (const lq of ov.liquidityZones.slice(-4)) {
          drawBand(lq.priceLow, lq.priceHigh, 'rgba(212, 175, 55, 0.07)', 'rgba(212, 175, 55, 0.5)', 'LIQ');
        }
      }
      if (this.toggles.fibonacci && ov.fibonacci) {
        ctx.save();
        ctx.setLineDash([3, 4]);
        ctx.font = '500 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'right';
        for (const [ratio, level] of Object.entries(ov.fibonacci.retracements)) {
          const y = priceToY(level);
          ctx.strokeStyle = 'rgba(240, 217, 138, 0.4)';
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(plotW, y);
          ctx.stroke();
          ctx.fillStyle = '#F0D98A';
          ctx.fillText(`Fib ${ratio} (${level.toFixed(1)})`, plotW - 6, y - 3);
        }
        ctx.restore();
      }
    }

    // Ichimoku Cloud fill
    if (hasAlignedOv && ov && this.toggles.ichimoku) {
      for (let i = startIdx + 1; i < endIdx; i++) {
        const a0 = ov.series.ichimokuSpanA[i - 1];
        const b0 = ov.series.ichimokuSpanB[i - 1];
        const a1 = ov.series.ichimokuSpanA[i];
        const b1 = ov.series.ichimokuSpanB[i];
        if (a0 === null || b0 === null || a1 === null || b1 === null) continue;
        const x0 = (i - 1 - startIdx) * stepX + stepX / 2;
        const x1 = (i - startIdx) * stepX + stepX / 2;
        ctx.fillStyle = a1 >= b1 ? 'rgba(16, 185, 129, 0.10)' : 'rgba(239, 68, 68, 0.10)';
        ctx.beginPath();
        ctx.moveTo(x0, priceToY(a0));
        ctx.lineTo(x1, priceToY(a1));
        ctx.lineTo(x1, priceToY(b1));
        ctx.lineTo(x0, priceToY(b0));
        ctx.closePath();
        ctx.fill();
      }
      this.drawLineSeries(ctx, ov.series.ichimokuTenkan, startIdx, endIdx, stepX, priceToY, '#38BDF8', 1.1);
      this.drawLineSeries(ctx, ov.series.ichimokuKijun, startIdx, endIdx, stepX, priceToY, '#F59E0B', 1.1);
    }

    // Volume histogram
    if (this.toggles.volume && maxVol > 0) {
      for (let i = 0; i < visible.length; i++) {
        const c = visible[i];
        if (c.volume === null) continue;
        const barH = (c.volume / maxVol) * (volumeZoneH - 6);
        const cx = i * stepX + stepX / 2;
        ctx.fillStyle = c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(239, 68, 68, 0.25)';
        ctx.fillRect(cx - bodyW / 2, padTop + mainH - barH, bodyW, barH);
      }
    }

    // Candles / Line
    if (this.mode === 'line') {
      ctx.beginPath();
      ctx.strokeStyle = '#D4AF37';
      ctx.lineWidth = 2;
      for (let i = 0; i < visible.length; i++) {
        const cx = i * stepX + stepX / 2;
        const cy = priceToY(visible[i].close);
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    } else {
      for (let i = 0; i < visible.length; i++) {
        const c = visible[i];
        const bullish = c.close >= c.open;
        const color = bullish ? '#10B981' : '#EF4444';
        const cx = Math.round(i * stepX + stepX / 2) + 0.5;
        const yHigh = priceToY(c.high);
        const yLow = priceToY(c.low);
        const yOpen = priceToY(c.open);
        const yClose = priceToY(c.close);

        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx, yHigh);
        ctx.lineTo(cx, yLow);
        ctx.stroke();

        const top = Math.min(yOpen, yClose);
        const h = Math.max(1.5, Math.abs(yClose - yOpen));
        ctx.fillStyle = color;
        ctx.fillRect(cx - bodyW / 2, top, bodyW, h);
      }
    }

    // Indicator Line Overlays
    if (hasAlignedOv && ov) {
      if (this.toggles.ema20) this.drawLineSeries(ctx, ov.series.ema20, startIdx, endIdx, stepX, priceToY, '#F0D98A', 1.4);
      if (this.toggles.ema50) this.drawLineSeries(ctx, ov.series.ema50, startIdx, endIdx, stepX, priceToY, '#38BDF8', 1.4);
      if (this.toggles.ema200) this.drawLineSeries(ctx, ov.series.ema200, startIdx, endIdx, stepX, priceToY, '#A78BFA', 1.7);
      if (this.toggles.sma20) this.drawLineSeries(ctx, ov.series.sma20, startIdx, endIdx, stepX, priceToY, '#FB923C', 1.2, true);
      if (this.toggles.sma50) this.drawLineSeries(ctx, ov.series.sma50, startIdx, endIdx, stepX, priceToY, '#94A3B8', 1.2, true);
      if (this.toggles.vwap) this.drawLineSeries(ctx, ov.series.vwap, startIdx, endIdx, stepX, priceToY, '#E879F9', 1.4, true);
      if (this.toggles.bb) {
        this.drawLineSeries(ctx, ov.series.bbUpper, startIdx, endIdx, stepX, priceToY, 'rgba(96, 165, 250, 0.75)', 1.1);
        this.drawLineSeries(ctx, ov.series.bbMiddle, startIdx, endIdx, stepX, priceToY, 'rgba(96, 165, 250, 0.4)', 1, true);
        this.drawLineSeries(ctx, ov.series.bbLower, startIdx, endIdx, stepX, priceToY, 'rgba(96, 165, 250, 0.75)', 1.1);
      }
    }

    // BOS / CHoCH / MSS markers
    if (ov && this.toggles.bosChoch) {
      for (const ev of ov.structureEvents) {
        const idx = visible.findIndex((c) => c.timestampMs === ev.timestampMs);
        if (idx < 0) continue;
        const x = idx * stepX + stepX / 2;
        const y = priceToY(ev.priceLevel);
        const bull = ev.type.includes('BULLISH');
        const label = ev.type.startsWith('BOS') ? 'BOS' : ev.type.startsWith('CHOCH') ? 'CHoCH' : 'MSS';
        ctx.fillStyle = bull ? '#10B981' : '#EF4444';
        ctx.font = '700 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(label, x, bull ? y + 12 : y - 6);
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Last price dashed line
    const last = visible[visible.length - 1];
    const lastY = priceToY(last.close);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = this.cachedBanner ? '#F59E0B' : '#D4AF37';
    ctx.beginPath();
    ctx.moveTo(0, lastY);
    ctx.lineTo(plotW, lastY);
    ctx.stroke();
    ctx.restore();

    // Cached-history warning watermark inside canvas
    if (this.cachedBanner) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.fillRect(10, padTop + 8, Math.min(plotW - 20, 440), 22);
      ctx.fillStyle = '#FCD34D';
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(this.cachedBanner, 18, padTop + 23);
    }

    ctx.restore(); // end main pane clip

    // Right price tag for last close
    ctx.fillStyle = this.cachedBanner ? '#F59E0B' : '#D4AF37';
    ctx.fillRect(plotW + 1, Math.max(padTop, Math.min(padTop + mainH - 18, lastY - 9)), padRight - 2, 18);
    ctx.fillStyle = '#0B0E14';
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(last.close.toFixed(2), plotW + 7, Math.max(padTop + 13, Math.min(padTop + mainH - 5, lastY + 4)));

    // Render optional oscillator sub-panes (RSI / MACD / ATR)
    activeOscillators.forEach((kind, pIdx) => {
      if (!ov) return;
      const topY = padTop + mainH + pIdx * oscPaneH;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.beginPath();
      ctx.moveTo(0, topY + 0.5);
      ctx.lineTo(width, topY + 0.5);
      ctx.stroke();

      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.fillStyle = '#98A2B3';
      ctx.textAlign = 'left';

      if (kind === 'rsi') {
        const yMap = (v: number) => topY + 10 + ((100 - v) / 100) * (oscPaneH - 16);
        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.35)';
        ctx.beginPath();
        ctx.moveTo(0, yMap(70));
        ctx.lineTo(plotW, yMap(70));
        ctx.stroke();
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.35)';
        ctx.beginPath();
        ctx.moveTo(0, yMap(30));
        ctx.lineTo(plotW, yMap(30));
        ctx.stroke();
        ctx.restore();
        this.drawLineSeries(ctx, ov.series.rsi14, startIdx, endIdx, stepX, yMap, '#F0D98A', 1.3);
        const lastRsi = ov.series.rsi14[endIdx - 1];
        ctx.fillText(`RSI(14) ${lastRsi !== null ? lastRsi.toFixed(1) : '—'}`, 6, topY + 12);
        ctx.fillText('70', plotW + 8, yMap(70) + 3);
        ctx.fillText('30', plotW + 8, yMap(30) + 3);
      } else if (kind === 'macd') {
        const vals: number[] = [];
        for (let i = startIdx; i < endIdx; i++) {
          const l = ov.series.macdLine[i];
          const s = ov.series.macdSignal[i];
          const h = ov.series.macdHistogram[i];
          if (l !== null) vals.push(l);
          if (s !== null) vals.push(s);
          if (h !== null) vals.push(h);
        }
        const absMax = Math.max(0.01, ...vals.map(Math.abs));
        const yMap = (v: number) => topY + oscPaneH / 2 - (v / absMax) * (oscPaneH * 0.36);
        for (let i = startIdx; i < endIdx; i++) {
          const h = ov.series.macdHistogram[i];
          if (h === null) continue;
          const x = (i - startIdx) * stepX + stepX / 2;
          const y0 = yMap(0);
          const y1 = yMap(h);
          ctx.fillStyle = h >= 0 ? 'rgba(16, 185, 129, 0.45)' : 'rgba(239, 68, 68, 0.45)';
          ctx.fillRect(x - Math.max(1, bodyW * 0.38), Math.min(y0, y1), Math.max(2, bodyW * 0.76), Math.max(1, Math.abs(y1 - y0)));
        }
        this.drawLineSeries(ctx, ov.series.macdLine, startIdx, endIdx, stepX, yMap, '#38BDF8', 1.1);
        this.drawLineSeries(ctx, ov.series.macdSignal, startIdx, endIdx, stepX, yMap, '#F59E0B', 1.1);
        ctx.fillText('MACD(12,26,9)', 6, topY + 12);
      } else if (kind === 'atr') {
        const vals: number[] = [];
        for (let i = startIdx; i < endIdx; i++) {
          const a = ov.series.atr14[i];
          if (a !== null) vals.push(a);
        }
        const minA = vals.length > 0 ? Math.min(...vals) : 0;
        const maxA = vals.length > 0 ? Math.max(...vals) : 1;
        const spanA = Math.max(0.001, maxA - minA);
        const yMap = (v: number) => topY + oscPaneH - 8 - ((v - minA) / spanA) * (oscPaneH - 22);
        this.drawLineSeries(ctx, ov.series.atr14, startIdx, endIdx, stepX, yMap, '#A78BFA', 1.3);
        const lastAtr = ov.series.atr14[endIdx - 1];
        ctx.fillText(`ATR(14) ${lastAtr !== null ? lastAtr.toFixed(2) : '—'}`, 6, topY + 12);
        ctx.fillText(maxA.toFixed(2), plotW + 8, topY + 16);
      }
    });

    // Time axis labels
    ctx.fillStyle = '#98A2B3';
    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const labelStep = Math.max(1, Math.floor(visible.length / 6));
    for (let i = 0; i < visible.length; i += labelStep) {
      const cx = i * stepX + stepX / 2;
      ctx.fillText(formatChartAxisTime(visible[i].timestampMs, this.timeframe), cx, padTop + totalInnerH + 18);
    }

    // Crosshair hover inspection
    if (
      this.hoverX !== null &&
      this.hoverY !== null &&
      this.hoverX < plotW &&
      this.hoverY > padTop &&
      this.hoverY < padTop + totalInnerH
    ) {
      const idx = Math.max(0, Math.min(visible.length - 1, Math.floor(this.hoverX / stepX)));
      const hovered = visible[idx];
      this.onHover?.({ candle: hovered });

      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(230, 233, 239, 0.35)';
      const snapX = idx * stepX + stepX / 2;
      ctx.beginPath();
      ctx.moveTo(snapX, padTop);
      ctx.lineTo(snapX, padTop + totalInnerH);
      ctx.moveTo(0, this.hoverY);
      ctx.lineTo(plotW, this.hoverY);
      ctx.stroke();
      ctx.restore();

      if (this.hoverY <= padTop + mainH) {
        const hoveredPrice = maxPrice - ((this.hoverY - padTop) / candleZoneH) * priceSpan;
        if (Number.isFinite(hoveredPrice)) {
          ctx.fillStyle = '#242C3D';
          ctx.fillRect(plotW + 1, this.hoverY - 9, padRight - 2, 18);
          ctx.fillStyle = '#E6E9EF';
          ctx.textAlign = 'left';
          ctx.fillText(hoveredPrice.toFixed(2), plotW + 7, this.hoverY + 4);
        }
      }
    }
  }
}
