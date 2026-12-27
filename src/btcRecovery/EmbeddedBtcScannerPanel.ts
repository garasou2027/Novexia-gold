import { AddressAnalyzer } from '../btcRecovery/AddressAnalyzer.ts';
import { BlockchainAPIService } from '../btcRecovery/BlockchainAPIService.ts';
import { BTCScanHistory, escapeHtml } from '../btcRecovery/BTCScanHistory.ts';
import { DormancyAnalyzer } from '../btcRecovery/DormancyAnalyzer.ts';
import { GeminiBlockchainAssistant } from '../btcRecovery/GeminiBlockchainAssistant.ts';
import { TransactionAnalyzer } from '../btcRecovery/TransactionAnalyzer.ts';
import type {
  BtcPublicStatusDto,
  BtcScanResult,
  BtcScanStepLog,
  DormancyPeriodYears,
} from '../btcRecovery/types.ts';
import { UTXOAnalyzer } from '../btcRecovery/UTXOAnalyzer.ts';
import { WalletRecoveryAssistant } from '../btcRecovery/WalletRecoveryAssistant.ts';

type LabTab = 'scanner' | 'recovery' | 'gemini' | 'history';

const RADIAL_INDICATORS: readonly { key: string; label: string; angleDeg: number }[] = [
  { key: 'connect', label: 'Connexion blockchain', angleDeg: -90 },
  { key: 'txs', label: 'Analyse des transactions', angleDeg: -30 },
  { key: 'balance', label: 'Vérification des soldes', angleDeg: 30 },
  { key: 'utxo', label: 'Analyse des UTXO', angleDeg: 90 },
  { key: 'dormancy', label: 'Détection de dernière activité', angleDeg: 150 },
  { key: 'crosscheck', label: 'Vérification croisée des données', angleDeg: 210 },
];

/**
 * Fully responsive, container-scoped BTC AI SCANNER dashboard.
 * Uses relative layout inside the private authenticated workspace (zero position:fixed),
 * box-sizing: border-box, max-width: 100%, and zero horizontal overflow on Android/iOS/desktop.
 */
export class EmbeddedBtcScannerPanel {
  private readonly host: HTMLElement;
  private readonly onClose?: () => void;
  private activeTab: LabTab = 'scanner';
  private reducedAnimations = false;
  private scanning = false;
  private cancelScan: (() => void) | null = null;
  private addressInput = '';
  private referenceYears: DormancyPeriodYears = 5;
  private progress = 0;
  private logs: BtcScanStepLog[] = [];
  private scanError: string | null = null;
  private currentResult: BtcScanResult | null = null;
  private flashResult = false;
  private showDetails = false;
  private stageStatus: Record<string, 'idle' | 'running' | 'ok' | 'warn' | 'error'> = {};
  private statusInfo: (BtcPublicStatusDto & { allowed?: boolean; isAdmin?: boolean }) | null = null;
  private matrixRafId: number | null = null;
  private matrixCanvas: HTMLCanvasElement | null = null;

  constructor(host: HTMLElement, options: { onClose?: () => void } = {}) {
    this.host = host;
    this.onClose = options.onClose;
    try {
      this.reducedAnimations = localStorage.getItem('novexia_btc_reduced_fx') === '1';
    } catch {
      this.reducedAnimations = false;
    }
    void this.refreshStatus();
    this.render();
  }

  private async refreshStatus(): Promise<void> {
    try {
      this.statusInfo = await BlockchainAPIService.getStatus();
    } catch {
      this.statusInfo = null;
    }
    this.render();
  }

  private stopMatrix(): void {
    if (this.matrixRafId !== null) {
      cancelAnimationFrame(this.matrixRafId);
      this.matrixRafId = null;
    }
  }

  private startMatrix(canvas: HTMLCanvasElement): void {
    this.stopMatrix();
    this.matrixCanvas = canvas;
    if (this.reducedAnimations) {
      canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const chars = '010101ABCDEF0123456789BTC#';
    const fontSize = 11;
    let width = (canvas.width = canvas.clientWidth || 480);
    let height = (canvas.height = canvas.clientHeight || 520);
    let cols = Math.max(10, Math.floor(width / fontSize));
    let drops = Array.from({ length: cols }, () => Math.floor(Math.random() * -40));
    let lastDraw = 0;

    const tick = (now: number) => {
      if (this.reducedAnimations || this.matrixCanvas !== canvas || !canvas.isConnected) {
        this.stopMatrix();
        return;
      }
      if (now - lastDraw >= 75) {
        lastDraw = now;
        if (canvas.clientWidth && Math.abs(canvas.clientWidth - width) > 12) {
          width = canvas.width = canvas.clientWidth;
          height = canvas.height = canvas.clientHeight || height;
          cols = Math.max(10, Math.floor(width / fontSize));
          drops = Array.from({ length: cols }, () => Math.floor(Math.random() * -20));
        }
        ctx.fillStyle = 'rgba(0, 8, 4, 0.16)';
        ctx.fillRect(0, 0, width, height);
        ctx.font = `${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        for (let i = 0; i < drops.length; i += 1) {
          const ch = chars[Math.floor(Math.random() * chars.length)] ?? '0';
          ctx.fillStyle = i % 7 === 0 ? 'rgba(134, 239, 172, 0.35)' : 'rgba(16, 185, 129, 0.18)';
          ctx.fillText(ch, i * fontSize, drops[i] * fontSize);
          if (drops[i] * fontSize > height && Math.random() > 0.975) drops[i] = 0;
          drops[i] += 1;
        }
      }
      this.matrixRafId = requestAnimationFrame(tick);
    };
    this.matrixRafId = requestAnimationFrame(tick);
  }

  private startScan(overrideAddr?: string): void {
    if (overrideAddr !== undefined) {
      this.addressInput = overrideAddr.trim();
      this.activeTab = 'scanner';
    }
    const addr = this.addressInput.trim();
    const fmt = AddressAnalyzer.quickValidateFormat(addr);
    if (!fmt.valid) {
      this.scanError = fmt.hint;
      this.render();
      return;
    }

    this.cancelScan?.();
    this.scanning = true;
    this.scanError = null;
    this.currentResult = null;
    this.flashResult = false;
    this.showDetails = false;
    this.progress = 4;
    this.logs = [
      {
        step: '[00]',
        stage: 'init',
        message: 'Initialisation du flux SSE réel vers le moteur BTC…',
        progress: 4,
        status: 'running',
        timestampUtc: new Date().toISOString(),
      },
    ];
    this.stageStatus = {
      connect: 'running',
      txs: 'idle',
      balance: 'idle',
      utxo: 'idle',
      dormancy: 'idle',
      crosscheck: 'idle',
    };
    this.render();

    this.cancelScan = BlockchainAPIService.scanAddressStream({
      address: addr,
      years: this.referenceYears,
      onStep: (step) => {
        this.progress = Math.max(this.progress, step.progress);
        this.logs = [...this.logs, step].slice(-18);
        if (step.stage in this.stageStatus) {
          this.stageStatus[step.stage] = step.status;
        }
        this.render();
      },
      onResult: (result) => {
        this.scanning = false;
        this.cancelScan = null;
        this.progress = 100;
        this.currentResult = result;
        this.flashResult = true;
        BTCScanHistory.addFromScan(result);
        this.render();
        setTimeout(() => {
          this.host.querySelector('[data-role="btc-result-card"]')?.scrollIntoView({
            behavior: this.reducedAnimations ? 'auto' : 'smooth',
            block: 'nearest',
          });
        }, 60);
        setTimeout(() => {
          this.flashResult = false;
        }, 1200);
      },
      onError: (message) => {
        this.scanning = false;
        this.cancelScan = null;
        this.scanError = message;
        this.logs = [
          ...this.logs,
          {
            step: '[ER]',
            stage: 'error',
            message,
            progress: this.progress,
            status: 'error',
            timestampUtc: new Date().toISOString(),
          },
        ];
        Object.keys(this.stageStatus).forEach((k) => {
          if (this.stageStatus[k] === 'running') this.stageStatus[k] = 'error';
        });
        this.render();
      },
    });
  }

  private renderRadarHtml(): string {
    const coreColor = this.scanning ? 'text-emerald-300' : this.currentResult ? 'text-emerald-400' : 'text-emerald-500/80';
    return `
      <div class="w-full max-w-full box-border flex flex-col items-center gap-3 py-2">
        <!-- Responsive circular radar -->
        <div class="relative flex h-[156px] w-[156px] items-center justify-center select-none shrink-0">
          <div class="pointer-events-none absolute inset-0 rounded-full bg-emerald-500/12 blur-2xl"></div>
          <div class="pointer-events-none absolute inset-1 rounded-full border border-emerald-400/35 ${this.reducedAnimations ? '' : 'btc-ring-spin'}"></div>
          <div class="pointer-events-none absolute inset-4 rounded-full border border-dashed border-emerald-300/50 ${this.reducedAnimations ? '' : 'btc-ring-spin-reverse'}"></div>
          <div class="pointer-events-none absolute inset-7 rounded-full border-2 border-emerald-400/65 ${this.scanning && !this.reducedAnimations ? 'btc-pulse-glow' : ''}"></div>
          ${this.scanning && !this.reducedAnimations ? `<div class="pointer-events-none absolute inset-1 rounded-full btc-radar-sweep"></div>` : ''}
          <div class="relative z-10 flex h-[80px] w-[80px] flex-col items-center justify-center rounded-full border border-emerald-300/80 bg-[#01140b]/95 text-center shadow-[0_0_24px_rgba(16,185,129,0.4)]">
            <div class="text-[9px] font-black tracking-[0.12em] ${coreColor} leading-tight">BTC<br/>SCANNER<br/>AI</div>
            <div class="mt-0.5 text-[10px] font-mono font-bold text-emerald-200">${this.progress}%</div>
          </div>
        </div>

        <!-- 6 responsive indicator pills (never overflow on narrow Android screens!) -->
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 w-full max-w-3xl box-border">
          ${RADIAL_INDICATORS.map((ind) => {
            const st = this.stageStatus[ind.key] ?? 'idle';
            const dotColor =
              st === 'ok'
                ? 'bg-emerald-300 shadow-[0_0_8px_#34d399]'
                : st === 'running'
                  ? 'bg-cyan-300 animate-pulse shadow-[0_0_8px_#67e8f9]'
                  : st === 'warn'
                    ? 'bg-amber-300'
                    : st === 'error'
                      ? 'bg-rose-400'
                      : 'bg-emerald-700/70';
            return `
              <div class="flex items-center gap-2 rounded-md border border-emerald-500/35 bg-black/80 px-2.5 py-1.5 text-[10px] font-mono text-emerald-100/90 box-border min-w-0">
                <span class="h-2 w-2 shrink-0 rounded-full ${dotColor}"></span>
                <span class="leading-tight break-words">${escapeHtml(ind.label)}</span>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  private renderResultCard(res: BtcScanResult): string {
    const a = res.analysis;
    const cc = res.crossCheck;
    const badgeClass = AddressAnalyzer.statusColorClass(a.classification);
    const verifyClass =
      cc.verification === 'Verified'
        ? 'border-emerald-300 bg-emerald-500/20 text-emerald-200'
        : cc.verification === 'Partial'
          ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
          : 'border-rose-400/60 bg-rose-500/15 text-rose-200';

    return `
      <div data-role="btc-result-card" class="w-full max-w-full box-border rounded-lg border border-emerald-400/70 bg-[#02120a]/95 p-3 sm:p-4 space-y-3 ${this.flashResult ? 'btc-flash-valid' : ''}">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/25 pb-2">
          <div class="text-[11px] font-black tracking-[0.16em] text-emerald-300 uppercase">RÉSULTAT BLOCKCHAIN VÉRIFIÉ</div>
          <span class="rounded border px-2 py-0.5 text-[9px] font-bold ${verifyClass}">DATA VERIFICATION : ${escapeHtml(cc.verification.toUpperCase())}</span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[10px] font-mono">
          <div class="sm:col-span-2 lg:col-span-4 rounded border border-emerald-500/25 bg-black/60 p-2 min-w-0">
            <div class="text-[9px] uppercase text-emerald-300/70">BITCOIN ADDRESS (${escapeHtml(a.addressType)})</div>
            <div class="mt-0.5 text-emerald-100 break-all">${escapeHtml(a.address)}</div>
          </div>
          <div class="rounded border border-emerald-500/25 bg-black/60 p-2">
            <div class="text-[9px] uppercase text-emerald-300/70">CURRENT BALANCE</div>
            <div class="mt-0.5 text-sm font-black text-emerald-300">${escapeHtml(a.confirmedBalanceBtc)} BTC</div>
          </div>
          <div class="rounded border border-emerald-500/25 bg-black/60 p-2">
            <div class="text-[9px] uppercase text-emerald-300/70">USD VALUE</div>
            <div class="mt-0.5 text-sm font-black text-cyan-200">${escapeHtml(AddressAnalyzer.formatUsd(a.usdValue))}</div>
          </div>
          <div class="rounded border border-emerald-500/25 bg-black/60 p-2">
            <div class="text-[9px] uppercase text-emerald-300/70">TOTAL TRANSACTIONS</div>
            <div class="mt-0.5 text-emerald-100 font-bold">${a.txCount}${a.mempoolTxCount > 0 ? ` (+${a.mempoolTxCount} mempool)` : ''}</div>
          </div>
          <div class="rounded border border-emerald-500/25 bg-black/60 p-2">
            <div class="text-[9px] uppercase text-emerald-300/70">UNSPENT UTXO</div>
            <div class="mt-0.5 text-emerald-100 font-bold">${a.unspentUtxoCount}${a.dustUtxoCount > 0 ? ` (${a.dustUtxoCount} dust)` : ''}</div>
          </div>
          <div class="sm:col-span-2 rounded border border-emerald-500/25 bg-black/60 p-2">
            <div class="text-[9px] uppercase text-emerald-300/70">LAST ACTIVITY</div>
            <div class="mt-0.5 text-emerald-100 break-words">${escapeHtml(TransactionAnalyzer.formatDate(a.lastActivityUtc))}</div>
          </div>
          <div class="sm:col-span-2 rounded border border-emerald-500/25 bg-black/60 p-2">
            <div class="text-[9px] uppercase text-emerald-300/70">DORMANCY PERIOD</div>
            <div class="mt-0.5 text-emerald-100">${escapeHtml(a.dormancyLabel)}</div>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="rounded border px-2 py-0.5 text-[10px] font-bold tracking-wider ${badgeClass}">${escapeHtml(a.classification)}</span>
          <span class="text-[9px] font-mono text-emerald-200/60">Sources : ${escapeHtml(cc.sourcesUsed.join(' + ') || 'Aucune')}</span>
        </div>
        <div class="text-[10px] text-emerald-100/70">${escapeHtml(a.classificationReason)}</div>

        <div class="flex flex-wrap gap-2 pt-1">
          <a href="${escapeHtml(res.explorerAddressUrl)}" target="_blank" rel="noopener noreferrer" class="rounded border border-emerald-300/70 bg-emerald-500/20 px-3 py-1.5 text-[10px] font-bold tracking-wider text-emerald-100 hover:bg-emerald-500/30">VIEW BLOCKCHAIN DETAILS ↗</a>
          <a href="${escapeHtml(res.explorerSecondaryUrl)}" target="_blank" rel="noopener noreferrer" class="rounded border border-cyan-400/50 bg-cyan-500/15 px-3 py-1.5 text-[10px] font-bold tracking-wider text-cyan-200 hover:bg-cyan-500/25">MEMPOOL.SPACE ↗</a>
          <button type="button" data-action="toggle-details" class="rounded border border-emerald-500/40 bg-black/70 px-3 py-1.5 text-[10px] font-bold tracking-wider text-emerald-200 hover:border-emerald-300 cursor-pointer">
            ${this.showDetails ? 'MASQUER TX & UTXO' : `VOIR TX (${res.transactions.length}) & UTXO (${res.utxos.length})`}
          </button>
        </div>

        ${
          this.showDetails
            ? `<div class="space-y-2 border-t border-emerald-500/25 pt-2 text-[10px] font-mono overflow-x-hidden">
                <div class="text-emerald-300 font-bold break-words">Cross-check : Blockstream #${cc.blockstreamHeight ?? '—'} vs Mempool #${cc.mempoolHeight ?? '—'} · Balance match: ${cc.balanceMatch === null ? 'N/A' : cc.balanceMatch ? 'OUI' : 'NON'}</div>
                <div class="max-h-48 overflow-y-auto space-y-1">
                  ${res.transactions
                    .slice(0, 15)
                    .map((tx) => {
                      const d = TransactionAnalyzer.directionBadge(tx.direction);
                      return `<div class="flex items-center justify-between gap-2 rounded bg-black/65 px-2 py-1 border border-emerald-500/15 min-w-0">
                        <span class="rounded border px-1 py-0.5 text-[8px] font-bold shrink-0 ${d.className}">${d.label}</span>
                        <a href="${escapeHtml(tx.explorerUrl)}" target="_blank" rel="noopener noreferrer" class="text-emerald-300 hover:underline truncate min-w-0">${escapeHtml(TransactionAnalyzer.shortTxid(tx.txid))}</a>
                        <span class="shrink-0 text-emerald-100">${escapeHtml(tx.netChangeBtc)} BTC</span>
                      </div>`;
                    })
                    .join('')}
                </div>
                ${
                  res.utxos.length > 0
                    ? `<div class="text-emerald-300 font-bold pt-1">UTXOs non dépensés (top 10)</div>
                       <div class="max-h-36 overflow-y-auto space-y-1">
                         ${res.utxos
                           .slice(0, 10)
                           .map(
                             (u) => `<div class="flex items-center justify-between gap-2 rounded bg-black/65 px-2 py-1 border border-emerald-500/15 min-w-0">
                               <span class="text-emerald-200/80 truncate min-w-0">${escapeHtml(UTXOAnalyzer.formatOutpoint(u))}</span>
                               <span class="text-emerald-300 shrink-0">${escapeHtml(u.valueBtc)} BTC ${UTXOAnalyzer.isDust(u) ? '(DUST)' : ''}</span>
                             </div>`,
                           )
                           .join('')}
                       </div>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>
    `;
  }

  private renderScannerTabHtml(): string {
    const fmt = this.addressInput ? AddressAnalyzer.quickValidateFormat(this.addressInput) : null;
    const accessDenied = this.statusInfo !== null && this.statusInfo.allowed === false;

    return `
      <div class="space-y-3 w-full max-w-full box-border">
        <div class="text-center">
          <div class="text-xs sm:text-base font-black tracking-[0.18em] text-emerald-300 drop-shadow-[0_0_8px_rgba(16,185,129,0.7)]">
            CRYPTOSCAN BTC BLOCKCHAIN SCANNER
          </div>
          <div class="text-[10px] sm:text-xs tracking-[0.1em] text-emerald-100/60">
            Advanced Bitcoin Intelligence &amp; Recovery Laboratory
          </div>
        </div>

        ${this.renderRadarHtml()}

        ${
          accessDenied
            ? `<div class="rounded-lg border border-amber-400/60 bg-amber-950/40 p-3 text-xs text-amber-200 text-center">Accès au BTC AI SCANNER actuellement restreint côté serveur (vérifiez votre abonnement Premium ou les paramètres administrateur).</div>`
            : ''
        }

        <div class="space-y-2 max-w-3xl mx-auto w-full box-border">
          <label class="block text-[10px] font-bold tracking-wider text-emerald-300 uppercase">Adresse Bitcoin publique (Mainnet)</label>
          <input type="text" data-role="btc-address" value="${escapeHtml(this.addressInput)}" placeholder="bc1q... · 1... · 3... · bc1p..." class="w-full max-w-full box-border rounded-md border border-emerald-400/50 bg-black/90 px-3 py-2 font-mono text-xs text-emerald-100 placeholder:text-emerald-200/35 focus:outline-none focus:border-emerald-300" />
          ${fmt ? `<div class="text-[10px] font-mono ${fmt.valid ? 'text-emerald-300/80' : 'text-amber-300'}">${escapeHtml(fmt.hint)}</div>` : ''}

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span class="text-[10px] font-bold uppercase tracking-wider text-emerald-200/75">Seuil de dormance :</span>
            <div class="flex flex-wrap gap-1.5">
              ${DormancyAnalyzer.PERIOD_OPTIONS.map(
                (opt) => `<button type="button" data-years="${opt.years}" class="px-2.5 py-1 rounded border text-[10px] font-bold cursor-pointer transition ${
                  this.referenceYears === opt.years
                    ? 'border-emerald-300 bg-emerald-500/25 text-emerald-100 shadow-[0_0_8px_rgba(16,185,129,0.4)]'
                    : 'border-emerald-500/30 bg-black/70 text-emerald-200/65 hover:border-emerald-400/60'
                }">${opt.label}</button>`,
              ).join('')}
            </div>
          </div>

          <button type="button" data-action="start-scan" ${this.scanning || accessDenied ? 'disabled' : ''} class="w-full box-border rounded-md border-2 border-emerald-300 bg-emerald-500/25 py-2.5 text-xs font-black tracking-[0.2em] text-emerald-50 shadow-[0_0_18px_rgba(16,185,129,0.35)] hover:bg-emerald-500/40 transition disabled:opacity-50 cursor-pointer">
            ${this.scanning ? 'ANALYSE BLOCKCHAIN EN COURS…' : 'START BTC ANALYSIS'}
          </button>

          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] font-mono text-emerald-200/80">
              <span>PROGRESSION RÉELLE</span>
              <span class="font-bold text-emerald-300">${this.progress}%</span>
            </div>
            <div class="h-2 w-full overflow-hidden rounded-full border border-emerald-500/40 bg-black/90">
              <div class="h-full bg-gradient-to-r from-emerald-600 via-emerald-400 to-cyan-300 transition-all duration-300" style="width: ${this.progress}%;"></div>
            </div>
          </div>
        </div>

        ${
          this.scanError
            ? `<div class="max-w-3xl mx-auto w-full box-border rounded border border-rose-400/60 bg-rose-950/45 p-2.5 font-mono text-[11px] text-rose-200 break-words">
                <div class="font-bold">API CONNECTION ERROR / ERREUR</div>
                <div class="mt-0.5">${escapeHtml(this.scanError)}</div>
              </div>`
            : ''
        }

        <div class="max-w-4xl mx-auto w-full box-border space-y-3">
          ${this.currentResult ? this.renderResultCard(this.currentResult) : ''}

          <div class="rounded-md border border-emerald-500/35 bg-black/90 p-2.5 space-y-1 w-full box-border">
            <div class="flex flex-wrap items-center justify-between gap-2 text-[10px] font-bold tracking-wider text-emerald-300 uppercase">
              <span>Console de diagnostic</span>
              <span class="font-mono text-[9px] text-emerald-200/50">Blockstream + Mempool.space</span>
            </div>
            <div class="max-h-40 overflow-y-auto space-y-0.5 font-mono text-[10px] break-words">
              ${
                this.logs.length === 0
                  ? `<div class="text-emerald-200/40">[--] En attente d’une adresse Bitcoin réelle (aucune donnée simulée).</div>`
                  : this.logs
                      .map((l) => {
                        const color =
                          l.status === 'ok'
                            ? 'text-emerald-300'
                            : l.status === 'warn'
                              ? 'text-amber-300'
                              : l.status === 'error'
                                ? 'text-rose-300'
                                : 'text-cyan-200';
                        return `<div class="${color}"><span class="font-bold">${escapeHtml(l.step)}</span> ${escapeHtml(l.message)}</div>`;
                      })
                      .join('')
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private render(): void {
    this.host.innerHTML = `
      <div class="w-full max-w-6xl mx-auto box-border p-3 sm:p-5 overflow-x-hidden">
        <div class="relative w-full max-w-full box-border rounded-xl border-2 border-emerald-400/70 bg-[#010905]/98 text-emerald-50 shadow-[0_0_35px_rgba(16,185,129,0.28)] overflow-hidden">
          <canvas data-role="matrix" class="pointer-events-none absolute inset-0 h-full w-full opacity-50"></canvas>
          ${this.reducedAnimations ? '' : '<div class="pointer-events-none absolute inset-0 btc-scanlines"></div>'}

          <div class="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b border-emerald-400/40 bg-[#01160c]/95 px-3 sm:px-4 py-2.5">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="h-2 w-2 rounded-full bg-emerald-300 shadow-[0_0_8px_#34d399]"></span>
                <span class="text-xs font-black tracking-[0.15em] text-emerald-300">BTC AI SCANNER</span>
              </div>
              <div class="text-[9px] font-mono text-emerald-200/55">CRYPTOSCAN · Cybersecurity &amp; Public Blockchain Lab</div>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              <button type="button" data-action="toggle-fx" class="rounded border border-emerald-500/40 bg-black/60 px-2 py-1 text-[9px] font-bold text-emerald-200 hover:border-emerald-300 cursor-pointer">
                ${this.reducedAnimations ? 'FX OFF' : 'FX ON'}
              </button>
              ${
                this.onClose
                  ? `<button type="button" data-action="close-panel" class="rounded border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-2.5 py-1 text-[9px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer">← GOLD AI SIGNALS</button>`
                  : ''
              }
            </div>
          </div>

          <div class="relative z-10 grid grid-cols-2 sm:grid-cols-4 gap-1.5 border-b border-emerald-500/30 bg-black/85 p-2 box-border">
            ${(
              [
                { id: 'scanner', label: 'SCANNER' },
                { id: 'recovery', label: 'RECOVERY AI' },
                { id: 'gemini', label: 'GEMINI AI' },
                { id: 'history', label: 'HISTORY' },
              ] as const
            )
              .map(
                (t) => `<button type="button" data-tab="${t.id}" class="rounded py-1.5 px-2 text-[10px] font-black tracking-wider border cursor-pointer transition text-center ${
                  this.activeTab === t.id
                    ? 'border-emerald-300 bg-emerald-500/25 text-emerald-100 shadow-[0_0_10px_rgba(16,185,129,0.3)]'
                    : 'border-emerald-500/20 bg-black/50 text-emerald-200/60 hover:text-emerald-100 hover:border-emerald-400/40'
                }">${t.label}</button>`,
              )
              .join('')}
          </div>

          <div data-role="tab-body" class="relative z-10 p-3 sm:p-5 w-full max-w-full box-border overflow-x-hidden">
            ${this.activeTab === 'scanner' ? this.renderScannerTabHtml() : ''}
          </div>
        </div>
      </div>
    `;

    const canvas = this.host.querySelector('[data-role="matrix"]') as HTMLCanvasElement | null;
    if (canvas) this.startMatrix(canvas);

    this.host.querySelector('[data-action="toggle-fx"]')?.addEventListener('click', () => {
      this.reducedAnimations = !this.reducedAnimations;
      try {
        localStorage.setItem('novexia_btc_reduced_fx', this.reducedAnimations ? '1' : '0');
      } catch {
        // Ignore
      }
      this.render();
    });
    this.host.querySelector('[data-action="close-panel"]')?.addEventListener('click', () => {
      this.onClose?.();
    });

    this.host.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = (btn as HTMLElement).dataset.tab as LabTab;
        this.render();
      });
    });

    const body = this.host.querySelector('[data-role="tab-body"]') as HTMLElement | null;
    if (!body) return;

    if (this.activeTab === 'scanner') {
      const addrInput = body.querySelector('[data-role="btc-address"]') as HTMLInputElement | null;
      addrInput?.addEventListener('input', (e) => {
        this.addressInput = (e.target as HTMLInputElement).value;
      });
      addrInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !this.scanning) this.startScan();
      });
      body.querySelectorAll('[data-years]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.referenceYears = Number((btn as HTMLElement).dataset.years) as DormancyPeriodYears;
          this.render();
        });
      });
      body.querySelector('[data-action="start-scan"]')?.addEventListener('click', () => this.startScan());
      body.querySelector('[data-action="toggle-details"]')?.addEventListener('click', () => {
        this.showDetails = !this.showDetails;
        this.render();
      });
    } else if (this.activeTab === 'recovery') {
      WalletRecoveryAssistant.mountPanel(body);
    } else if (this.activeTab === 'gemini') {
      GeminiBlockchainAssistant.mountPanel(body, () => this.currentResult);
    } else if (this.activeTab === 'history') {
      BTCScanHistory.mountPanel(body, (addr) => this.startScan(addr));
    }
  }

  dispose(): void {
    this.cancelScan?.();
    this.stopMatrix();
    this.host.innerHTML = '';
  }
}
