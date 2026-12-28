import { el } from './dom.ts';
import { autoTraderApi } from '../services/autoTraderApi.ts';
import type {
  AutoTraderAccessMode,
  AutoTraderCandle,
  AutoTraderDecisionSnapshot,
  AutoTraderMarketSnapshot,
  AutoTraderOverviewDto,
} from '../autoTrader/types.ts';

type AutoTraderSectionTab =
  | 'overview'
  | 'market'
  | 'ai'
  | 'positions'
  | 'risk'
  | 'bridge'
  | 'logs';

// Preserve state across voluntary exits & re-entries without ever reloading
const persistedViewState: {
  activeTab: AutoTraderSectionTab;
  overview: AutoTraderOverviewDto | null;
  market: AutoTraderMarketSnapshot | null;
  oneTimeEaToken: string | null;
} = {
  activeTab: 'overview',
  overview: null,
  market: null,
  oneTimeEaToken: null,
};

function fmtPrice(v: number | null | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return v.toFixed(2);
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function createAnimatedLogoSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('class', 'w-12 h-12 shrink-0');
  svg.setAttribute('aria-hidden', 'true');

  const outerRing = document.createElementNS(ns, 'circle');
  outerRing.setAttribute('cx', '32');
  outerRing.setAttribute('cy', '32');
  outerRing.setAttribute('r', '28');
  outerRing.setAttribute('fill', 'rgba(212,175,55,0.06)');
  outerRing.setAttribute('stroke', 'rgba(212,175,55,0.55)');
  outerRing.setAttribute('stroke-width', '1.5');
  outerRing.setAttribute('stroke-dasharray', '10 6');

  const core = document.createElementNS(ns, 'polygon');
  core.setAttribute('points', '32,12 50,24 50,44 32,54 14,44 14,24');
  core.setAttribute('fill', '#0B0E14');
  core.setAttribute('stroke', '#D4AF37');
  core.setAttribute('stroke-width', '2');

  const eyeLeft = document.createElementNS(ns, 'rect');
  eyeLeft.setAttribute('x', '22');
  eyeLeft.setAttribute('y', '28');
  eyeLeft.setAttribute('width', '7');
  eyeLeft.setAttribute('height', '4');
  eyeLeft.setAttribute('rx', '2');
  eyeLeft.setAttribute('fill', '#F0D98A');
  eyeLeft.setAttribute('class', 'nx-at-robot-eye');

  const eyeRight = document.createElementNS(ns, 'rect');
  eyeRight.setAttribute('x', '35');
  eyeRight.setAttribute('y', '28');
  eyeRight.setAttribute('width', '7');
  eyeRight.setAttribute('height', '4');
  eyeRight.setAttribute('rx', '2');
  eyeRight.setAttribute('fill', '#F0D98A');
  eyeRight.setAttribute('class', 'nx-at-robot-eye');

  const visor = document.createElementNS(ns, 'path');
  visor.setAttribute('d', 'M23 40 L29 36 L34 39 L41 34');
  visor.setAttribute('fill', 'none');
  visor.setAttribute('stroke', '#10B981');
  visor.setAttribute('stroke-width', '2.2');
  visor.setAttribute('stroke-linecap', 'round');
  visor.setAttribute('stroke-linejoin', 'round');

  const antenna = document.createElementNS(ns, 'line');
  antenna.setAttribute('x1', '32');
  antenna.setAttribute('y1', '12');
  antenna.setAttribute('x2', '32');
  antenna.setAttribute('y2', '5');
  antenna.setAttribute('stroke', '#F0D98A');
  antenna.setAttribute('stroke-width', '2');

  const tip = document.createElementNS(ns, 'circle');
  tip.setAttribute('cx', '32');
  tip.setAttribute('cy', '5');
  tip.setAttribute('r', '2.5');
  tip.setAttribute('fill', '#10B981');

  svg.append(outerRing, core, antenna, tip, eyeLeft, eyeRight, visor);
  return svg;
}

function drawM5CanvasChart(
  canvas: HTMLCanvasElement,
  candles: AutoTraderCandle[],
  decision: AutoTraderDecisionSnapshot | null,
): void {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(280, Math.floor(rect.width || 720));
  const height = 270;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.height = `${height}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  // Obsidian background
  ctx.fillStyle = '#06080D';
  ctx.fillRect(0, 0, width, height);

  if (candles.length === 0) {
    ctx.strokeStyle = 'rgba(212,175,55,0.12)';
    ctx.lineWidth = 1;
    for (let y = 30; y < height; y += 45) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.fillStyle = '#94A3B8';
    ctx.font = 'bold 12px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('DONNÉES M5 XAUUSD INDISPONIBLES — AUCUNE COTATION INVENTÉE', width / 2, height / 2 - 6);
    ctx.fillStyle = '#64748B';
    ctx.font = '11px "DM Sans", sans-serif';
    ctx.fillText('Cliquez sur « Actualiser le marché » ou lancez une analyse IA lorsque le flux est actif.', width / 2, height / 2 + 16);
    return;
  }

  const padL = 12;
  const padR = 68;
  const padT = 18;
  const padB = 24;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of candles) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }
  if (decision?.stopLoss && decision.stopLoss > 0) {
    minP = Math.min(minP, decision.stopLoss);
    maxP = Math.max(maxP, decision.stopLoss);
  }
  if (decision?.takeProfit1 && decision.takeProfit1 > 0) {
    minP = Math.min(minP, decision.takeProfit1);
    maxP = Math.max(maxP, decision.takeProfit1);
  }
  if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) {
    minP = candles[0].low - 1;
    maxP = candles[0].high + 1;
  }
  const margin = (maxP - minP) * 0.08;
  minP -= margin;
  maxP += margin;

  const yOf = (price: number) => padT + ((maxP - price) / (maxP - minP)) * chartH;

  // Horizontal grid lines + price axis
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.fillStyle = '#94A3B8';
  ctx.textAlign = 'left';
  for (let i = 0; i <= 5; i++) {
    const p = minP + ((maxP - minP) * i) / 5;
    const y = yOf(p);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(width - padR, y);
    ctx.stroke();
    ctx.fillText(p.toFixed(2), width - padR + 6, y + 3);
  }

  // Optional SL / TP / Entry overlays from real decision
  const drawLevel = (price: number | null | undefined, color: string, label: string) => {
    if (!price || !Number.isFinite(price)) return;
    const y = yOf(price);
    if (y < padT || y > height - padB) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(width - padR, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.font = 'bold 9.5px "JetBrains Mono", monospace';
    ctx.fillText(`${label} ${price.toFixed(2)}`, padL + 6, y - 4);
    ctx.restore();
  };

  if (decision) {
    drawLevel(decision.stopLoss, '#EF4444', 'SL');
    drawLevel(decision.takeProfit1, '#10B981', 'TP1');
    drawLevel(decision.entryPrice, '#D4AF37', 'ENT');
  }

  // Candlesticks
  const step = chartW / Math.max(1, candles.length);
  const bodyW = Math.max(2, Math.min(10, step * 0.66));

  candles.forEach((c, idx) => {
    const cx = padL + idx * step + step / 2;
    const bullish = c.close >= c.open;
    const col = bullish ? '#10B981' : '#EF4444';
    const yH = yOf(c.high);
    const yL = yOf(c.low);
    const yO = yOf(c.open);
    const yC = yOf(c.close);

    ctx.strokeStyle = col;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx, yH);
    ctx.lineTo(cx, yL);
    ctx.stroke();

    ctx.fillStyle = col;
    const top = Math.min(yO, yC);
    const h = Math.max(1.5, Math.abs(yC - yO));
    ctx.fillRect(cx - bodyW / 2, top, bodyW, h);
  });

  // Footer label
  const last = candles[candles.length - 1];
  ctx.fillStyle = '#F0D98A';
  ctx.font = 'bold 10px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillText(`XAUUSD · M5 · Dernière bougie : ${last.close.toFixed(2)}`, padL, height - 7);
}

function statusPill(label: string, state: 'ok' | 'warn' | 'off' | 'prep'): HTMLElement {
  const cls =
    state === 'ok'
      ? 'border-emerald-500/45 bg-emerald-500/12 text-emerald-200'
      : state === 'warn'
        ? 'border-amber-500/45 bg-amber-500/12 text-amber-200'
        : state === 'prep'
          ? 'border-[#D4AF37]/45 bg-[#D4AF37]/12 text-[#F0D98A]'
          : 'border-red-500/40 bg-red-500/10 text-red-200';
  const dotCls =
    state === 'ok'
      ? 'bg-emerald-400'
      : state === 'warn'
        ? 'bg-amber-400'
        : state === 'prep'
          ? 'bg-[#D4AF37] animate-pulse'
          : 'bg-red-400';

  const pill = el('div', `inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-[10.5px] font-mono font-bold tracking-wide ${cls}`);
  pill.append(el('span', `w-2 h-2 rounded-full shrink-0 ${dotCls}`), el('span', 'whitespace-nowrap', label));
  return pill;
}

export class AutoTraderPageController {
  private readonly host: HTMLElement;
  private readonly onClose: () => void;
  private notice: { kind: 'ok' | 'err'; text: string } | null = null;
  private busy = false;
  private analyzing = false;
  private refreshingMarket = false;
  private disposed = false;
  private chartCanvas: HTMLCanvasElement | null = null;
  private resizeHandler = () => {
    if (this.chartCanvas && persistedViewState.market) {
      drawM5CanvasChart(
        this.chartCanvas,
        persistedViewState.market.candles,
        persistedViewState.overview?.lastDecision ?? null,
      );
    }
  };

  constructor(host: HTMLElement, onClose: () => void) {
    this.host = host;
    this.onClose = onClose;
    window.addEventListener('resize', this.resizeHandler, { passive: true });
    this.render();
    void this.loadInitial();
  }

  private async loadInitial(): Promise<void> {
    try {
      const ov = await autoTraderApi.getOverview();
      if (this.disposed) return;
      persistedViewState.overview = ov;
      this.render();
    } catch (err) {
      if (this.disposed) return;
      this.notice = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Accès refusé ou serveur indisponible.',
      };
      this.render();
      return;
    }

    // Fetch live/honest M5 market snapshot without blocking the UI
    void this.refreshMarket(false);
  }

  private async refreshMarket(force: boolean): Promise<void> {
    if (this.refreshingMarket) return;
    this.refreshingMarket = true;
    this.render();
    try {
      const snap = await autoTraderApi.getMarket(force);
      if (this.disposed) return;
      persistedViewState.market = snap;
      const ov = await autoTraderApi.getOverview().catch(() => persistedViewState.overview);
      if (ov) persistedViewState.overview = ov;
    } catch (err) {
      if (!this.disposed) {
        this.notice = {
          kind: 'err',
          text: err instanceof Error ? err.message : 'Impossible de récupérer le flux XAUUSD M5.',
        };
      }
    } finally {
      this.refreshingMarket = false;
      if (!this.disposed) this.render();
    }
  }

  private async runAiAnalysis(): Promise<void> {
    if (this.analyzing) return;
    this.analyzing = true;
    this.notice = null;
    this.render();
    try {
      const res = await autoTraderApi.analyze(true);
      if (this.disposed) return;
      persistedViewState.overview = res.overview;
      this.notice = {
        kind: 'ok',
        text: `Analyse XAUUSD M5 terminée : ${res.decision.actionLabel} (cohérence ${res.decision.confidenceScore}/100, statut ${res.decision.dataStatus}).`,
      };
      void this.refreshMarket(false);
    } catch (err) {
      if (!this.disposed) {
        this.notice = {
          kind: 'err',
          text: err instanceof Error ? err.message : 'Analyse IA XAUUSD M5 indisponible.',
        };
      }
    } finally {
      this.analyzing = false;
      if (!this.disposed) this.render();
    }
  }

  private render(): void {
    this.chartCanvas = null;
    this.host.replaceChildren();

    const page = el(
      'div',
      'nx-at-enter min-h-[calc(100vh-4rem)] w-full max-w-full overflow-x-hidden bg-[#05070B] text-[#F8FAFC] relative',
    );
    page.dataset.autoTraderPage = '1';

    // Subtle ambient gold radial glow
    const glow = el(
      'div',
      'pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(212,175,55,0.09),transparent_52%),radial-gradient(ellipse_at_bottom_left,rgba(16,185,129,0.05),transparent_50%)]',
    );
    page.appendChild(glow);

    const container = el('div', 'relative z-10 max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-5');

    // ── Header / Animated Hero Strip ─────────────────────────────────
    const header = el(
      'header',
      'rounded-2xl border border-[#D4AF37]/35 bg-[#0A0E16]/95 backdrop-blur-xl p-4 sm:p-5 relative overflow-hidden nx-at-gold-scan shadow-2xl shadow-black/70',
    );
    const hRow = el('div', 'flex flex-wrap items-center justify-between gap-4');

    const brand = el('div', 'flex items-center gap-3.5 min-w-0');
    const logoWrap = el('div', 'relative nx-at-robot-float shrink-0');
    logoWrap.appendChild(createAnimatedLogoSvg());
    const brandText = el('div', 'min-w-0 space-y-0.5');
    const eyebrow = el('div', 'flex flex-wrap items-center gap-2');
    eyebrow.append(
      el('span', 'text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-[#D4AF37]', 'TERMINAL DÉDIÉ · ADMIN UNIQUEMENT'),
      el('span', 'px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[9.5px] font-mono font-bold', 'OBSERVATION / SIMULATION'),
    );
    brandText.append(
      eyebrow,
      el('h1', 'font-[Manrope] text-lg sm:text-2xl font-extrabold text-white tracking-tight truncate', 'NOVEXIA AUTO TRADER AI'),
      el('p', 'text-[11px] text-[#94A3B8]', 'Pont préparé Exness MetaTrader 5 (XAUUSD · M5) — Trading réel strictement verrouillé jusqu’à l’arrivée du VPS Windows.'),
    );
    brand.append(logoWrap, brandText);

    const hActions = el('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const ov = persistedViewState.overview;

    const emgBtn = el(
      'button',
      `px-3.5 py-2 rounded-xl text-xs font-extrabold cursor-pointer transition border ${
        ov?.emergencyStop
          ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200 hover:bg-emerald-500/30'
          : 'bg-red-600/90 border-red-400 text-white hover:bg-red-500 shadow-lg shadow-red-900/40'
      }`,
      ov?.emergencyStop ? '↺ LEVER ARRÊT D’URGENCE' : '⚠ ARRÊT D’URGENCE',
    );
    emgBtn.type = 'button';
    emgBtn.dataset.atEmergency = '1';
    emgBtn.disabled = this.busy || !ov;
    emgBtn.addEventListener('click', async () => {
      if (!ov) return;
      this.busy = true;
      try {
        persistedViewState.overview = ov.emergencyStop
          ? await autoTraderApi.resetEmergencyStop()
          : await autoTraderApi.emergencyStop('Arrêt d’urgence déclenché depuis le terminal NOVEXIA AUTO TRADER AI.');
        this.notice = {
          kind: 'ok',
          text: ov.emergencyStop
            ? 'Arrêt d’urgence réinitialisé (robot toujours arrêté).'
            : 'ARRÊT D’URGENCE ACTIVÉ — robot immédiatement stoppé.',
        };
      } catch (err) {
        this.notice = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur.' };
      } finally {
        this.busy = false;
        this.render();
      }
    });

    const closeBtn = el(
      'button',
      'px-3.5 py-2 rounded-xl border border-[#D4AF37]/45 bg-[#D4AF37]/12 text-[#F0D98A] text-xs font-bold cursor-pointer hover:bg-[#D4AF37]/22 transition',
      '✕ Fermer / Retour Admin',
    );
    closeBtn.type = 'button';
    closeBtn.dataset.atClose = '1';
    closeBtn.addEventListener('click', () => this.onClose());

    hActions.append(emgBtn, closeBtn);
    hRow.append(brand, hActions);
    header.appendChild(hRow);

    // Honest Connection Status Bar
    const statusStrip = el('div', 'mt-4 pt-3 border-t border-white/[0.08] flex flex-wrap gap-2');
    statusStrip.append(
      statusPill(`EXNESS : ${ov?.statusLabels.exness ?? 'EN ATTENTE DE CONFIGURATION'}`, ov?.statuses.exness === 'CONNECTED' ? 'ok' : 'warn'),
      statusPill(`MT5 : ${ov?.statusLabels.mt5 ?? 'NON CONNECTÉ'}`, ov?.statuses.mt5 === 'CONNECTED' ? 'ok' : 'off'),
      statusPill(`VPS : ${ov?.statusLabels.vps ?? 'EN ATTENTE'}`, ov?.statuses.vps === 'ONLINE' ? 'ok' : 'warn'),
      statusPill(`AUTO TRADING : ${ov?.statusLabels.autoTrading ?? 'DÉSACTIVÉ'}`, ov?.statuses.autoTrading === 'SIMULATION_ONLY' ? 'prep' : 'off'),
      statusPill(`IA NOVEXIA : ${ov?.statusLabels.novexiaAi ?? 'PRÉPARATION DE LA CONNEXION'}`, ov?.statuses.novexiaAi === 'CONNECTED' ? 'ok' : 'prep'),
    );
    header.appendChild(statusStrip);
    container.appendChild(header);

    // Safety notice banner
    if (this.notice) {
      const box = el(
        'div',
        `px-4 py-3 rounded-xl text-xs font-medium border flex items-center justify-between gap-3 ${
          this.notice.kind === 'ok'
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
            : 'border-red-500/40 bg-red-500/10 text-red-200'
        }`,
      );
      box.appendChild(el('span', 'flex-1', this.notice.text));
      const d = el('button', 'text-xs opacity-70 hover:opacity-100 cursor-pointer', '✕');
      d.type = 'button';
      d.addEventListener('click', () => {
        this.notice = null;
        this.render();
      });
      box.appendChild(d);
      container.appendChild(box);
    }

    if (ov?.emergencyStop) {
      const alertBox = el(
        'div',
        'rounded-xl border border-red-500/60 bg-red-950/60 px-4 py-3 text-xs text-red-100 flex flex-wrap items-center justify-between gap-2',
      );
      alertBox.append(
        el('strong', 'font-extrabold tracking-wide', '⛔ ARRÊT D’URGENCE ACTIF'),
        el('span', 'opacity-90', `${ov.emergencyStopReason || 'Arrêt manuel.'} (${fmtDate(ov.emergencyStopAtUtc)})`),
      );
      container.appendChild(alertBox);
    }

    // Navigation Sub-Tabs
    const nav = el('nav', 'flex flex-wrap gap-2 border-b border-white/[0.08] pb-3');
    const tabs: Array<{ id: AutoTraderSectionTab; label: string }> = [
      { id: 'overview', label: 'A. État du Robot' },
      { id: 'market', label: 'B. Marché XAUUSD M5' },
      { id: 'ai', label: 'C. Décisions IA' },
      { id: 'positions', label: 'D. Positions (Sim)' },
      { id: 'risk', label: 'E. Gestion du Risque' },
      { id: 'bridge', label: 'F. Exness MT5 & VPS' },
      { id: 'logs', label: 'Journal' },
    ];
    for (const t of tabs) {
      const active = persistedViewState.activeTab === t.id;
      const btn = el(
        'button',
        `px-3 py-2 rounded-xl text-xs font-bold cursor-pointer transition ${
          active
            ? 'bg-[#D4AF37] text-[#05070B] shadow-md shadow-[#D4AF37]/25'
            : 'bg-[#0C111B] border border-white/[0.08] text-[#CBD5E1] hover:border-[#D4AF37]/45'
        }`,
        t.label,
      );
      btn.type = 'button';
      btn.dataset.atTab = t.id;
      btn.addEventListener('click', () => {
        persistedViewState.activeTab = t.id;
        this.render();
      });
      nav.appendChild(btn);
    }
    container.appendChild(nav);

    if (!ov) {
      const loading = el('div', 'rounded-2xl border border-white/[0.08] bg-[#0A0E16] p-8 text-center space-y-3');
      loading.append(
        el('div', 'w-10 h-10 mx-auto rounded-full border-2 border-[#D4AF37]/25 border-t-[#D4AF37] animate-spin'),
        el('p', 'text-xs text-[#94A3B8]', 'Vérification des droits administrateur et chargement de NOVEXIA AUTO TRADER AI…'),
      );
      container.appendChild(loading);
      page.appendChild(container);
      this.host.appendChild(page);
      return;
    }

    const tab = persistedViewState.activeTab;
    const market = persistedViewState.market;

    if (tab === 'overview') {
      this.renderOverview(container, ov, market);
    } else if (tab === 'market') {
      this.renderMarket(container, market, ov.lastDecision);
    } else if (tab === 'ai') {
      this.renderAiDecisions(container, ov.lastDecision);
    } else if (tab === 'positions') {
      this.renderPositions(container, ov, market);
    } else if (tab === 'risk') {
      this.renderRisk(container, ov);
    } else if (tab === 'bridge') {
      this.renderBridge(container, ov);
    } else if (tab === 'logs') {
      this.renderLogs(container, ov);
    }

    page.appendChild(container);
    this.host.appendChild(page);

    if (this.chartCanvas && market) {
      drawM5CanvasChart(this.chartCanvas, market.candles, ov.lastDecision);
    }
  }

  private renderOverview(
    root: HTMLElement,
    ov: AutoTraderOverviewDto,
    market: AutoTraderMarketSnapshot | null,
  ): void {
    const grid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
    const card = (label: string, value: string, cls = 'text-white', sub = '') => {
      const c = el('div', 'rounded-xl border border-white/[0.08] bg-[#0B1019] p-4 space-y-1');
      c.append(
        el('div', 'text-[10.5px] font-mono uppercase text-[#94A3B8]', label),
        el('div', `font-[Manrope] text-base sm:text-lg font-extrabold tabular-nums ${cls}`, value),
      );
      if (sub) c.appendChild(el('div', 'text-[10.5px] text-[#64748B]', sub));
      return c;
    };

    grid.append(
      card('Mode Robot', ov.botEnabled ? 'OBSERVATION ACTIF' : 'DÉSACTIVÉ', ov.botEnabled ? 'text-[#F0D98A]' : 'text-[#94A3B8]', 'Aucun ordre réel autorisé'),
      card('Serveur NOVEXIA', 'EN LIGNE', 'text-emerald-300', 'RBAC ADMIN_ONLY actif'),
      card('Connexion MT5', ov.statusLabels.mt5, ov.statuses.mt5 === 'CONNECTED' ? 'text-emerald-300' : 'text-red-300', 'Exness via VPS Windows'),
      card('Compte Exness', ov.statusLabels.exness, ov.statuses.exness === 'CONNECTED' ? 'text-emerald-300' : 'text-amber-300', 'Identifiants hors frontend'),
      card('Connexion IA NOVEXIA', ov.statusLabels.novexiaAi, ov.statuses.novexiaAi === 'CONNECTED' ? 'text-emerald-300' : 'text-[#F0D98A]', 'Pipeline M5 15 étapes'),
      card('Dernière synchro', fmtDate(ov.lastSyncUtc), 'text-white', 'Sans rechargement complet'),
      card('Dernière analyse', fmtDate(ov.lastAnalysisUtc), 'text-[#F0D98A]', ov.lastDecision ? `Verdict : ${ov.lastDecision.actionLabel}` : 'En attente d’analyse'),
      card('Positions ouvertes (Sim)', String(ov.openPositions.length), 'text-white', `Historique : ${ov.closedPositions.length} clôturée(s)`),
    );
    root.appendChild(grid);

    // Quick Action Controls
    const ctrlCard = el('section', 'rounded-2xl border border-[#D4AF37]/25 bg-[#0B1019] p-5 flex flex-wrap items-center justify-between gap-4');
    const cLeft = el('div', 'space-y-1');
    cLeft.append(
      el('h3', 'font-[Manrope] text-sm font-extrabold text-[#F0D98A]', 'Pilotage Observation / Simulation'),
      el('p', 'text-xs text-[#94A3B8]', 'Activez ou arrêtez l’observation sans jamais déclencher d’ordre réel vers Exness.'),
    );
    const cRight = el('div', 'flex flex-wrap items-center gap-2');

    const botToggle = el(
      'button',
      `px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer transition border ${
        ov.botEnabled
          ? 'bg-amber-500/20 border-amber-400/50 text-amber-200 hover:bg-amber-500/30'
          : 'bg-[#D4AF37] border-[#D4AF37] text-[#05070B] hover:bg-[#E5C65C]'
      }`,
      ov.botEnabled ? '⏸ Mettre en pause (Observation)' : '▶ Activer l’observation (Sim)',
    );
    botToggle.type = 'button';
    botToggle.disabled = this.busy || ov.emergencyStop;
    botToggle.addEventListener('click', async () => {
      this.busy = true;
      try {
        persistedViewState.overview = await autoTraderApi.updateSettings({ botEnabled: !ov.botEnabled });
        this.notice = {
          kind: 'ok',
          text: !ov.botEnabled ? 'Mode observation activé (trading réel verrouillé).' : 'Robot mis en pause.',
        };
      } catch (err) {
        this.notice = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur.' };
      } finally {
        this.busy = false;
        this.render();
      }
    });

    const analyzeBtn = el(
      'button',
      'px-4 py-2 rounded-xl border border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A] text-xs font-bold cursor-pointer hover:bg-[#D4AF37]/25 transition',
      this.analyzing ? 'Analyse en cours…' : '✦ Lancer une analyse IA M5',
    );
    analyzeBtn.type = 'button';
    analyzeBtn.disabled = this.analyzing;
    analyzeBtn.addEventListener('click', () => {
      persistedViewState.activeTab = 'ai';
      void this.runAiAnalysis();
    });

    cRight.append(botToggle, analyzeBtn);
    ctrlCard.append(cLeft, cRight);
    root.appendChild(ctrlCard);

    // Compact live price preview if available
    const snap = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-5 space-y-3');
    const sHead = el('div', 'flex flex-wrap items-center justify-between gap-2');
    sHead.append(
      el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Aperçu XAUUSD (Timeframe M5)'),
      el(
        'span',
        'text-[11px] font-mono text-[#94A3B8]',
        market ? `${market.dataStatus} · ${market.provider}` : 'Chargement…',
      ),
    );
    const canvas = document.createElement('canvas');
    canvas.className = 'w-full rounded-xl border border-white/[0.06] block';
    this.chartCanvas = canvas;
    snap.append(sHead, canvas);
    root.appendChild(snap);
  }

  private renderMarket(
    root: HTMLElement,
    market: AutoTraderMarketSnapshot | null,
    decision: AutoTraderDecisionSnapshot | null,
  ): void {
    const bar = el('div', 'flex flex-wrap items-center justify-between gap-3');
    bar.append(
      el('h2', 'font-[Manrope] text-base font-extrabold text-white', 'Marché XAUUSD — Timeframe M5 uniquement'),
    );
    const refreshBtn = el(
      'button',
      'px-3.5 py-2 rounded-xl border border-[#D4AF37]/45 bg-[#D4AF37]/12 text-[#F0D98A] text-xs font-bold cursor-pointer hover:bg-[#D4AF37]/22',
      this.refreshingMarket ? 'Actualisation…' : '↻ Actualiser le marché',
    );
    refreshBtn.type = 'button';
    refreshBtn.disabled = this.refreshingMarket;
    refreshBtn.addEventListener('click', () => void this.refreshMarket(true));
    bar.appendChild(refreshBtn);
    root.appendChild(bar);

    const kGrid = el('div', 'grid grid-cols-2 lg:grid-cols-5 gap-3');
    const kpi = (l: string, v: string, cls = 'text-white') => {
      const c = el('div', 'rounded-xl border border-white/[0.08] bg-[#0B1019] p-3.5');
      c.append(el('div', 'text-[10px] font-mono text-[#94A3B8] uppercase', l), el('div', `font-mono text-sm font-bold mt-1 tabular-nums ${cls}`, v));
      return c;
    };
    kGrid.append(
      kpi('Prix XAUUSD', market?.price != null ? fmtPrice(market.price) : 'INDISPONIBLE', market?.price != null ? 'text-[#F0D98A]' : 'text-amber-300'),
      kpi('Spread actuel', market?.spreadPoints != null ? `${market.spreadPoints} pts` : 'INDISPONIBLE'),
      kpi('Volatilité / ATR', market?.volatilityLabel ?? 'UNAVAILABLE'),
      kpi('Tendance M5', market?.trend ?? 'UNAVAILABLE'),
      kpi('Statut flux', market ? market.dataStatus : 'CHARGEMENT', market?.dataStatus === 'LIVE' ? 'text-emerald-300' : 'text-amber-300'),
    );
    root.appendChild(kGrid);

    const chartCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-4 space-y-2');
    const canvas = document.createElement('canvas');
    canvas.className = 'w-full rounded-xl border border-white/[0.06] block';
    this.chartCanvas = canvas;
    chartCard.append(
      canvas,
      el('p', 'text-[11px] text-[#94A3B8]', market?.message || 'Aucune donnée de marché inventée.'),
    );
    root.appendChild(chartCard);

    const subGrid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');

    // Indicators + S/R
    const indCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-5 space-y-3');
    indCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-[#F0D98A]', 'Indicateurs & Supports / Résistances'));
    if (!market?.indicators) {
      indCard.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Lancez une analyse IA M5 pour calculer RSI, EMA, MACD, ATR et les zones S/R réelles.'));
    } else {
      const i = market.indicators;
      const rows = el('div', 'grid grid-cols-2 gap-2 text-xs font-mono');
      rows.append(
        el('div', 'p-2 rounded bg-[#06080D]', `RSI(14) : ${i.rsi14 != null ? i.rsi14.toFixed(1) : '—'}`),
        el('div', 'p-2 rounded bg-[#06080D]', `ATR(14) : ${i.atr14 != null ? i.atr14.toFixed(2) : '—'}`),
        el('div', 'p-2 rounded bg-[#06080D]', `EMA 20 : ${fmtPrice(i.ema20)}`),
        el('div', 'p-2 rounded bg-[#06080D]', `EMA 50 : ${fmtPrice(i.ema50)}`),
        el('div', 'p-2 rounded bg-[#06080D]', `EMA 200 : ${fmtPrice(i.ema200)}`),
        el('div', 'p-2 rounded bg-[#06080D]', `MACD Hist : ${i.macdHistogram != null ? i.macdHistogram.toFixed(3) : '—'}`),
      );
      indCard.appendChild(rows);
    }
    if (market && (market.supportZones.length > 0 || market.resistanceZones.length > 0)) {
      const sr = el('div', 'pt-2 border-t border-white/[0.06] space-y-1 text-[11px] font-mono');
      for (const r of market.resistanceZones.slice(0, 2)) {
        sr.appendChild(el('div', 'text-red-300', `Résistance : ${fmtPrice(r.priceLow)} – ${fmtPrice(r.priceHigh)}`));
      }
      for (const s of market.supportZones.slice(0, 2)) {
        sr.appendChild(el('div', 'text-emerald-300', `Support : ${fmtPrice(s.priceLow)} – ${fmtPrice(s.priceHigh)}`));
      }
      indCard.appendChild(sr);
    }
    subGrid.appendChild(indCard);

    // Economic news
    const newsCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-5 space-y-3');
    newsCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-[#F0D98A]', 'Actualités économiques pertinentes'));
    if (!market || market.news.length === 0) {
      newsCard.appendChild(el('p', 'text-xs text-[#94A3B8]', `Aucune actualité disponible (statut : ${market?.newsStatus ?? 'INCONNU'}). Aucune nouvelle fictive affichée.`));
    } else {
      const list = el('div', 'space-y-2 max-h-56 overflow-y-auto');
      for (const n of market.news) {
        const item = el('div', 'p-2.5 rounded-lg bg-[#06080D] border border-white/[0.06] space-y-0.5');
        item.append(
          el('div', 'text-xs font-semibold text-white leading-snug', n.title),
          el('div', 'text-[10px] font-mono text-[#94A3B8]', `${n.impact} · ${n.source} · ${fmtDate(n.publishedAtUtc)}`),
        );
        list.appendChild(item);
      }
      newsCard.appendChild(list);
    }
    subGrid.appendChild(newsCard);
    root.appendChild(subGrid);
  }

  private renderAiDecisions(root: HTMLElement, d: AutoTraderDecisionSnapshot | null): void {
    const head = el('div', 'flex flex-wrap items-center justify-between gap-3');
    head.append(
      el('div', 'space-y-0.5', ''),
    );
    head.children[0].append(
      el('h2', 'font-[Manrope] text-base font-extrabold text-white', 'Décisions IA — Moteur NOVEXIA existant'),
      el('p', 'text-xs text-[#94A3B8]', 'Réutilisation directe du pipeline déterministe XAUUSD M5 en 15 étapes.'),
    );
    const btn = el(
      'button',
      'px-4 py-2.5 rounded-xl bg-[#D4AF37] text-[#05070B] text-xs font-extrabold cursor-pointer hover:bg-[#E5C65C] disabled:opacity-60',
      this.analyzing ? 'Analyse M5 en cours…' : '✦ Analyser XAUUSD M5 maintenant',
    );
    btn.type = 'button';
    btn.disabled = this.analyzing;
    btn.addEventListener('click', () => void this.runAiAnalysis());
    head.appendChild(btn);
    root.appendChild(head);

    if (!d) {
      root.appendChild(
        el('div', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-6 text-xs text-[#94A3B8]', 'Aucune analyse IA enregistrée pour cette session. Cliquez sur « Analyser XAUUSD M5 maintenant ».'),
      );
      return;
    }

    const badgeCls =
      d.actionLabel === 'BUY'
        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
        : d.actionLabel === 'SELL'
          ? 'border-red-500/50 bg-red-500/15 text-red-200'
          : 'border-[#D4AF37]/45 bg-[#D4AF37]/12 text-[#F0D98A]';

    const card = el('section', 'rounded-2xl border border-white/[0.1] bg-[#0B1019] p-5 space-y-4');
    const top = el('div', 'flex flex-wrap items-center justify-between gap-3');
    const left = el('div', 'flex items-center gap-3');
    left.append(
      el('span', `px-4 py-2 rounded-xl border text-base font-extrabold font-[Manrope] ${badgeCls}`, d.actionLabel),
      el('div', 'space-y-0.5', ''),
    );
    left.children[1].append(
      el('div', 'text-xs font-bold text-white', `Cohérence technique : ${d.confidenceScore} / 100 (${d.confidenceLabel})`),
      el('div', 'text-[11px] font-mono text-[#94A3B8]', `Généré : ${fmtDate(d.generatedAtUtc)} · Expire : ${fmtDate(d.expiresAtUtc)} · Flux : ${d.dataStatus}`),
    );
    top.appendChild(left);
    card.appendChild(top);

    const lvls = el('div', 'grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs font-mono');
    const box = (lbl: string, val: string, c = 'text-white') => {
      const x = el('div', 'rounded-lg bg-[#06080D] border border-white/[0.06] p-3');
      x.append(el('div', 'text-[10px] text-[#94A3B8]', lbl), el('div', `font-bold mt-0.5 tabular-nums ${c}`, val));
      return x;
    };
    lvls.append(
      box('Entrée envisagée', fmtPrice(d.entryPrice), 'text-[#F0D98A]'),
      box('Stop Loss', fmtPrice(d.stopLoss), 'text-red-300'),
      box('Take Profit 1', fmtPrice(d.takeProfit1), 'text-emerald-300'),
      box('Take Profit 2', fmtPrice(d.takeProfit2), 'text-emerald-300'),
      box('R/R TP1', d.riskRewardTp1 != null ? `1 : ${d.riskRewardTp1.toFixed(2)}` : '—'),
    );
    card.appendChild(lvls);

    card.appendChild(
      el('div', 'p-3.5 rounded-xl bg-[#06080D] border border-white/[0.06] text-xs text-[#E2E8F0] leading-relaxed', `Justification technique : ${d.justification}`),
    );

    if (d.newsRisk.blockNewSetups) {
      card.appendChild(
        el('div', 'px-3.5 py-2.5 rounded-xl border border-amber-500/45 bg-amber-500/12 text-xs text-amber-200 font-semibold', '⚠ Filtre actualités : blackout macroéconomique détecté — nouvelles entrées bloquées.'),
      );
    }

    const lists = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-4');
    const evCard = el('div', 'space-y-1.5');
    evCard.appendChild(el('h4', 'text-xs font-bold text-emerald-300', 'Confirmations'));
    if (d.evidence.length === 0) evCard.appendChild(el('p', 'text-[11px] text-[#64748B]', 'Aucune confirmation active.'));
    for (const e of d.evidence) evCard.appendChild(el('div', 'text-[11px] text-[#CBD5E1]', `✓ ${e}`));

    const coCard = el('div', 'space-y-1.5');
    coCard.appendChild(el('h4', 'text-xs font-bold text-amber-300', 'Points de vigilance / Contradictions'));
    if (d.contradictions.length === 0) coCard.appendChild(el('p', 'text-[11px] text-[#64748B]', 'Aucune contradiction majeure.'));
    for (const c of d.contradictions) coCard.appendChild(el('div', 'text-[11px] text-[#CBD5E1]', `• ${c}`));

    lists.append(evCard, coCard);
    card.appendChild(lists);
    root.appendChild(card);
  }

  private renderPositions(
    root: HTMLElement,
    ov: AutoTraderOverviewDto,
    market: AutoTraderMarketSnapshot | null,
  ): void {
    root.appendChild(
      el(
        'div',
        'rounded-xl border border-amber-500/45 bg-amber-500/10 px-4 py-3 text-xs text-amber-100',
        '🔒 VERROU V1 ACTIF : MODE SIMULATION UNIQUEMENT. Aucun ordre réel n’est envoyé à Exness / MT5. Les positions ci-dessous sont exclusivement enregistrées en simulation.',
      ),
    );

    // Open Simulated Position Form
    const formCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-5 space-y-3');
    formCard.append(
      el('h3', 'font-[Manrope] text-sm font-bold text-[#F0D98A]', 'Ouvrir une position de simulation (SL & TP obligatoires)'),
      el(
        'p',
        'text-[11px] text-[#94A3B8]',
        market?.price != null
          ? `Cours réel XAUUSD détecté : ${fmtPrice(market.price)} (aucun prix fictif utilisé).`
          : 'Cours réel XAUUSD indisponible — l’ouverture sera refusée tant qu’aucune cotation réelle n’est reçue.',
      ),
    );

    const form = document.createElement('form');
    form.className = 'grid grid-cols-2 sm:grid-cols-5 gap-2.5 items-end';

    const sideSel = document.createElement('select');
    sideSel.className = 'px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white';
    sideSel.append(new Option('BUY (Sim)', 'BUY'), new Option('SELL (Sim)', 'SELL'));

    const lotInp = document.createElement('input');
    lotInp.type = 'number';
    lotInp.step = '0.01';
    lotInp.min = '0.01';
    lotInp.max = '10';
    lotInp.value = String(ov.risk.fixedLotSize);
    lotInp.className = 'px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white font-mono';

    const slInp = document.createElement('input');
    slInp.type = 'number';
    slInp.step = '0.01';
    slInp.required = true;
    slInp.placeholder = 'Stop Loss';
    slInp.value = ov.lastDecision?.stopLoss != null ? String(ov.lastDecision.stopLoss) : '';
    slInp.className = 'px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white font-mono';

    const tpInp = document.createElement('input');
    tpInp.type = 'number';
    tpInp.step = '0.01';
    tpInp.required = true;
    tpInp.placeholder = 'Take Profit';
    tpInp.value = ov.lastDecision?.takeProfit1 != null ? String(ov.lastDecision.takeProfit1) : '';
    tpInp.className = 'px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white font-mono';

    const subBtn = el(
      'button',
      'px-3 py-2 rounded-lg bg-[#D4AF37] text-[#05070B] text-xs font-extrabold cursor-pointer hover:bg-[#E5C65C] disabled:opacity-50',
      'Simuler ouverture',
    );
    subBtn.type = 'submit';
    subBtn.disabled = this.busy;

    const field = (label: string, control: HTMLElement) => {
      const w = el('div', 'space-y-1');
      w.append(el('label', 'block text-[10px] text-[#94A3B8]', label), control);
      return w;
    };
    form.append(field('Sens', sideSel), field('Lot', lotInp), field('Stop Loss *', slInp), field('Take Profit *', tpInp), subBtn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.busy = true;
      try {
        const res = await autoTraderApi.openSimulatedPosition({
          side: sideSel.value === 'SELL' ? 'SELL' : 'BUY',
          lotSize: Number(lotInp.value),
          stopLoss: Number(slInp.value),
          takeProfit: Number(tpInp.value),
          entryPrice: market?.price ?? undefined,
          signalId: ov.lastDecision?.snapshotId ?? null,
        });
        persistedViewState.overview = res.overview;
        this.notice = { kind: 'ok', text: `Position SIMULÉE ${res.position.ticket} ouverte.` };
      } catch (err) {
        this.notice = { kind: 'err', text: err instanceof Error ? err.message : 'Ouverture refusée.' };
      } finally {
        this.busy = false;
        this.render();
      }
    });
    formCard.appendChild(form);
    root.appendChild(formCard);

    // Open Positions
    const openCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-5 space-y-3');
    openCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', `Positions ouvertes (${ov.openPositions.length})`));
    if (ov.openPositions.length === 0) {
      openCard.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucune position ouverte.'));
    } else {
      for (const p of ov.openPositions) {
        const unreal =
          market?.price != null
            ? (p.side === 'BUY' ? market.price - p.entryPrice : p.entryPrice - market.price) * p.lotSize * 100
            : null;
        const row = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-3 flex flex-wrap items-center justify-between gap-2 text-xs font-mono');
        row.append(
          el('span', p.side === 'BUY' ? 'text-emerald-300 font-bold' : 'text-red-300 font-bold', `${p.ticket} · ${p.side} ${p.lotSize} XAUUSD`),
          el('span', 'text-[#CBD5E1]', `Entrée ${fmtPrice(p.entryPrice)} · SL ${fmtPrice(p.stopLoss)} · TP ${fmtPrice(p.takeProfit)}`),
          el('span', unreal != null && unreal >= 0 ? 'text-emerald-300 font-bold' : 'text-red-300 font-bold', unreal != null ? `${unreal >= 0 ? '+' : ''}${unreal.toFixed(2)} USD (sim)` : 'P&L —'),
        );
        const closeBtn = el('button', 'px-2.5 py-1 rounded bg-red-600/80 text-white text-[11px] font-bold cursor-pointer', 'Fermer (Sim)');
        closeBtn.type = 'button';
        closeBtn.addEventListener('click', async () => {
          this.busy = true;
          try {
            const res = await autoTraderApi.closeSimulatedPosition(p.id, market?.price ?? undefined);
            persistedViewState.overview = res.overview;
            this.notice = { kind: 'ok', text: `Position SIMULÉE ${p.ticket} clôturée.` };
          } catch (err) {
            this.notice = { kind: 'err', text: err instanceof Error ? err.message : 'Clôture refusée.' };
          } finally {
            this.busy = false;
            this.render();
          }
        });
        row.appendChild(closeBtn);
        openCard.appendChild(row);
      }
    }
    root.appendChild(openCard);

    // Closed History
    const histCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-5 space-y-3');
    histCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', `Historique des transactions simulées (${ov.closedPositions.length})`));
    if (ov.closedPositions.length === 0) {
      histCard.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucune transaction simulée clôturée.'));
    } else {
      for (const p of ov.closedPositions) {
        const pnl = p.pnlUsd ?? 0;
        const row = el('div', 'py-2 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono');
        row.append(
          el('span', 'text-[#CBD5E1]', `${p.ticket} · ${p.side} ${p.lotSize} · ${fmtPrice(p.entryPrice)} → ${fmtPrice(p.closePrice)}`),
          el('span', pnl >= 0 ? 'text-emerald-300 font-bold' : 'text-red-300 font-bold', `${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USD`),
        );
        histCard.appendChild(row);
      }
    }
    root.appendChild(histCard);
  }

  private renderRisk(root: HTMLElement, ov: AutoTraderOverviewDto): void {
    const card = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0B1019] p-5 space-y-4');
    card.append(
      el('h2', 'font-[Manrope] text-base font-extrabold text-[#F0D98A]', 'Gestion du Risque & Accès'),
      el('p', 'text-xs text-[#94A3B8]', 'Protections verrouillées : Stop Loss obligatoire, Take Profit obligatoire, arrêt automatique sur perte de connexion, anti-martingale strict et limite de positions simultanées.'),
    );

    const form = document.createElement('form');
    form.className = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4';

    const numInput = (val: number, step: string, min: string, max: string) => {
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.value = String(val);
      inp.step = step;
      inp.min = min;
      inp.max = max;
      inp.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white font-mono';
      return inp;
    };

    const riskPct = numInput(ov.risk.riskPercentPerTrade, '0.1', '0.1', '5');
    const lotMode = document.createElement('select');
    lotMode.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white';
    lotMode.append(new Option('Calcul automatique selon le risque', 'AUTO'), new Option('Taille de lot fixe', 'FIXED'));
    lotMode.value = ov.risk.lotMode;
    const fixedLot = numInput(ov.risk.fixedLotSize, '0.01', '0.01', '10');
    const maxPos = numInput(ov.risk.maxSimultaneousPositions, '1', '1', '10');
    const maxSpread = numInput(ov.risk.maxAllowedSpreadPoints, '1', '5', '200');
    const maxDailyLoss = numInput(ov.risk.maxDailyLossPercent, '0.5', '0.5', '15');
    const maxTrades = numInput(ov.risk.maxTradesPerDay, '1', '1', '20');
    const maxAge = numInput(ov.risk.maxSignalAgeSeconds, '10', '30', '1800');

    const accessSel = document.createElement('select');
    accessSel.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-[#D4AF37]/40 text-xs text-[#F0D98A] font-bold';
    accessSel.append(
      new Option('ADMIN_ONLY (recommandé V1)', 'ADMIN_ONLY'),
      new Option('PREMIUM_ONLY (futur)', 'PREMIUM_ONLY'),
      new Option('FREE_ACCESS (futur)', 'FREE_ACCESS'),
    );
    accessSel.value = ov.accessMode;

    const wrapField = (label: string, control: HTMLElement) => {
      const f = el('div', 'space-y-1');
      f.append(el('label', 'block text-[11px] font-semibold text-[#CBD5E1]', label), control);
      return f;
    };

    form.append(
      wrapField('Risque par position (%)', riskPct),
      wrapField('Mode de taille de lot', lotMode),
      wrapField('Lot fixe', fixedLot),
      wrapField('Positions simultanées max', maxPos),
      wrapField('Spread max autorisé (points)', maxSpread),
      wrapField('Perte journalière max (%)', maxDailyLoss),
      wrapField('Transactions max / jour', maxTrades),
      wrapField('Âge max d’un signal (sec)', maxAge),
      wrapField('Mode d’accès du module', accessSel),
    );

    const lockedGrid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-2 pt-2 border-t border-white/[0.06] text-[10.5px] font-mono');
    for (const label of [
      '✓ Stop Loss obligatoire',
      '✓ Take Profit obligatoire',
      '✓ Anti-martingale verrouillé',
      '✓ Arrêt auto si déconnexion',
    ]) {
      lockedGrid.appendChild(el('div', 'px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/35 text-emerald-200', label));
    }

    const saveBtn = el(
      'button',
      'px-5 py-2.5 rounded-xl bg-[#D4AF37] text-[#05070B] text-xs font-extrabold cursor-pointer hover:bg-[#E5C65C]',
      'Enregistrer les protections',
    );
    saveBtn.type = 'submit';
    saveBtn.disabled = this.busy;

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.busy = true;
      try {
        persistedViewState.overview = await autoTraderApi.updateSettings({
          accessMode: accessSel.value as AutoTraderAccessMode,
          risk: {
            riskPercentPerTrade: Number(riskPct.value),
            lotMode: lotMode.value === 'FIXED' ? 'FIXED' : 'AUTO',
            fixedLotSize: Number(fixedLot.value),
            maxSimultaneousPositions: Number(maxPos.value),
            maxAllowedSpreadPoints: Number(maxSpread.value),
            maxDailyLossPercent: Number(maxDailyLoss.value),
            maxTradesPerDay: Number(maxTrades.value),
            maxSignalAgeSeconds: Number(maxAge.value),
          },
        });
        this.notice = { kind: 'ok', text: 'Paramètres de risque et d’accès sauvegardés.' };
      } catch (err) {
        this.notice = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur.' };
      } finally {
        this.busy = false;
        this.render();
      }
    });

    card.append(form, lockedGrid, saveBtn);
    root.appendChild(card);
  }

  private renderBridge(root: HTMLElement, ov: AutoTraderOverviewDto): void {
    const bCard = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0B1019] p-5 space-y-4');
    bCard.append(
      el('h2', 'font-[Manrope] text-base font-extrabold text-[#F0D98A]', 'Intégration Exness MetaTrader 5 & VPS Windows'),
      el('p', 'text-xs text-[#94A3B8]', 'Architecture : NOVEXIA GOLD IA → HTTPS API → NOVEXIA_AUTO_TRADER.mq5 → MT5 Windows → Exness. Ne saisissez jamais votre mot de passe Exness ici.'),
    );

    // VPS API Base URL placeholder
    const urlForm = document.createElement('form');
    urlForm.className = 'flex flex-wrap gap-2 items-end';
    const urlInp = document.createElement('input');
    urlInp.type = 'url';
    urlInp.value = ov.eaBridge.vpsApiBaseUrl;
    urlInp.placeholder = 'https://votre-domaine-novexia.com (à configurer quand le VPS sera prêt)';
    urlInp.className = 'flex-1 min-w-[220px] px-3.5 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white font-mono';
    const saveUrl = el('button', 'px-4 py-2 rounded-lg bg-[#D4AF37] text-[#05070B] text-xs font-extrabold cursor-pointer', 'Enregistrer URL');
    saveUrl.type = 'submit';
    urlForm.append(urlInp, saveUrl);
    urlForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      this.busy = true;
      try {
        persistedViewState.overview = await autoTraderApi.updateSettings({ vpsApiBaseUrl: urlInp.value.trim() });
        this.notice = { kind: 'ok', text: 'URL API VPS sauvegardée.' };
      } catch (err) {
        this.notice = { kind: 'err', text: err instanceof Error ? err.message : 'URL invalide.' };
      } finally {
        this.busy = false;
        this.render();
      }
    });
    bCard.appendChild(urlForm);

    // EA Token Rotation
    const tokCard = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-4 space-y-2.5');
    tokCard.append(
      el('div', 'text-xs font-bold text-white', 'Jeton d’authentification Expert Advisor (HTTPS Bearer)'),
      el(
        'div',
        'text-[11px] font-mono text-[#94A3B8]',
        ov.eaBridge.tokenConfigured
          ? `Configuré (${ov.eaBridge.tokenHint}) · Rotaté le ${fmtDate(ov.eaBridge.tokenRotatedAtUtc)} — seule l’empreinte SHA-256 est stockée.`
          : 'Aucun jeton généré pour le moment.',
      ),
    );
    if (persistedViewState.oneTimeEaToken) {
      const reveal = el('div', 'p-3 rounded-lg border border-amber-400/50 bg-amber-500/10 space-y-1.5');
      reveal.append(
        el('div', 'text-[10.5px] font-bold text-amber-200', '⚠ Affiché une seule fois — copiez-le dans InpEaBearerToken sur votre MT5 Windows :'),
        el('div', 'font-mono text-xs text-white break-all select-all', persistedViewState.oneTimeEaToken),
      );
      tokCard.appendChild(reveal);
    }
    const rotBtn = el('button', 'px-3.5 py-2 rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A] text-xs font-bold cursor-pointer', ov.eaBridge.tokenConfigured ? 'Régénérer le jeton EA' : 'Générer un jeton EA');
    rotBtn.type = 'button';
    rotBtn.disabled = this.busy;
    rotBtn.addEventListener('click', async () => {
      this.busy = true;
      try {
        const res = await autoTraderApi.rotateEaToken();
        persistedViewState.overview = res.overview;
        persistedViewState.oneTimeEaToken = res.token;
        this.notice = { kind: 'ok', text: 'Jeton EA sécurisé généré.' };
      } catch (err) {
        this.notice = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur.' };
      } finally {
        this.busy = false;
        this.render();
      }
    });
    tokCard.appendChild(rotBtn);
    bCard.appendChild(tokCard);

    // Downloadable Deliverables
    const dlRow = el('div', 'flex flex-wrap gap-2.5');
    const dlLink = (href: string, label: string) => {
      const a = document.createElement('a');
      a.href = href;
      a.download = '';
      a.className = 'px-3.5 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-200 text-xs font-bold hover:bg-emerald-500/20 transition';
      a.textContent = label;
      return a;
    };
    dlRow.append(
      dlLink('/auto-trader/NOVEXIA_AUTO_TRADER.mq5', '↓ NOVEXIA_AUTO_TRADER.mq5'),
      dlLink('/auto-trader/api-contracts.json', '↓ Schémas JSON API'),
      dlLink('/auto-trader/VPS_SETUP_GUIDE.md', '↓ Guide VPS Windows & Exness'),
    );
    bCard.appendChild(dlRow);
    root.appendChild(bCard);

    // Deliverables Report
    const repCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-5 space-y-2.5');
    repCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Rapport d’état réel des livrables'));
    for (const d of ov.deliverables) {
      const row = el('div', 'p-2.5 rounded-lg bg-[#06080D] border border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs');
      row.append(
        el('div', 'font-semibold text-white', d.name),
        el(
          'span',
          `px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
            d.status === 'OPERATIONAL' ? 'bg-emerald-500/20 text-emerald-200' : 'bg-amber-500/20 text-amber-200'
          }`,
          d.status === 'OPERATIONAL' ? 'OPÉRATIONNEL' : 'EN ATTENTE VPS',
        ),
        el('div', 'w-full text-[11px] text-[#94A3B8]', d.note),
      );
      repCard.appendChild(row);
    }
    root.appendChild(repCard);
  }

  private renderLogs(root: HTMLElement, ov: AutoTraderOverviewDto): void {
    const card = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-5 space-y-2');
    card.appendChild(el('h2', 'font-[Manrope] text-sm font-bold text-[#F0D98A]', `Journal des événements (${ov.events.length})`));
    if (ov.events.length === 0) {
      card.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucun événement enregistré.'));
    } else {
      const list = el('div', 'space-y-1.5 max-h-[480px] overflow-y-auto');
      for (const ev of ov.events) {
        const color =
          ev.level === 'ERROR' || ev.level === 'SAFETY'
            ? 'text-red-300'
            : ev.level === 'WARN'
              ? 'text-amber-300'
              : 'text-[#CBD5E1]';
        const row = el('div', 'py-2 border-b border-white/[0.06] text-[11px] font-mono');
        row.append(
          el('div', color, `[${ev.level}] ${fmtDate(ev.timestampUtc)} · ${ev.source} · ${ev.code}`),
          el('div', 'text-[#94A3B8]', ev.message),
        );
        list.appendChild(row);
      }
      card.appendChild(list);
    }
    root.appendChild(card);
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener('resize', this.resizeHandler);
  }
}
