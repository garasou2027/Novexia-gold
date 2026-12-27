import { AddressAnalyzer } from './AddressAnalyzer.ts';
import { BlockchainAPIService } from './BlockchainAPIService.ts';
import { BTCScanHistory, escapeHtml } from './BTCScanHistory.ts';
import { DormancyAnalyzer } from './DormancyAnalyzer.ts';
import { GeminiBlockchainAssistant } from './GeminiBlockchainAssistant.ts';
import { TransactionAnalyzer } from './TransactionAnalyzer.ts';
import type {
  BtcPublicStatusDto,
  BtcScanResult,
  BtcScanStepLog,
  DormancyPeriodYears,
} from './types.ts';
import { UTXOAnalyzer } from './UTXOAnalyzer.ts';
import { WalletRecoveryAssistant } from './WalletRecoveryAssistant.ts';

type LabTab = 'scanner' | 'recovery' | 'gemini' | 'history';

const RADIAL_INDICATORS: readonly { key: string; label: string; angleDeg: number }[] = [
  { key: 'connect', label: 'Connexion blockchain', angleDeg: -90 },
  { key: 'txs', label: 'Analyse des transactions', angleDeg: -30 },
  { key: 'balance', label: 'Vérification des soldes', angleDeg: 30 },
  { key: 'utxo', label: 'Analyse des UTXO', angleDeg: 90 },
  { key: 'dormancy', label: 'Détection de dernière activité', angleDeg: 150 },
  { key: 'crosscheck', label: 'Vérification croisée des données', angleDeg: 210 },
];

export class BTCScannerDashboard {
  private readonly root: HTMLElement;
  private isOpen = false;
  private isMinimized = false;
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
  private publicStatus: BtcPublicStatusDto | null = null;
  private matrixRafId: number | null = null;
  private matrixCanvas: HTMLCanvasElement | null = null;
  private readonly onConfigChanged = () => void this.refreshStatus();

  constructor(hostParent: HTMLElement = document.body) {
    this.root = document.createElement('div');
    this.root.id = 'novexia-btc-recovery-root';
    hostParent.appendChild(this.root);
    try {
      this.reducedAnimations = localStorage.getItem('novexia_btc_reduced_fx') === '1';
    } catch {
      this.reducedAnimations = false;
    }
    window.addEventListener('novexia:btc-config-changed', this.onConfigChanged);
    void this.refreshStatus();
    this.render();
  }

  private async refreshStatus(): Promise<void> {
    try {
      this.publicStatus = await BlockchainAPIService.getStatus();
    } catch {
      this.publicStatus = null;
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
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const chars = '010101ABCDEF0123456789BTC#';
    const fontSize = 11;
    let width = (canvas.width = canvas.clientWidth || 480);
    let height = (canvas.height = canvas.clientHeight || 600);
    let cols = Math.max(10, Math.floor(width / fontSize));
    let drops = Array.from({ length: cols }, () => Math.floor(Math.random() * -40));
    let lastDraw = 0;

    const tick = (now: number) => {
      if (!this.isOpen || this.isMinimized || this.reducedAnimations || this.matrixCanvas !== canvas) {
        this.stopMatrix();
        return;
      }
      if (now - lastDraw >= 65) {
        lastDraw = now;
        if (canvas.clientWidth && Math.abs(canvas.clientWidth - width) > 8) {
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
          const x = i * fontSize;
          const y = drops[i] * fontSize;
          ctx.fillStyle = i % 7 === 0 ? 'rgba(134, 239, 172, 0.45)' : 'rgba(16, 185, 129, 0.24)';
          ctx.fillText(ch, x, y);
          if (y > height && Math.random() > 0.975) {
            drops[i] = 0;
          }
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
        message: 'Initialisation du flux SSE réel vers CRYPTOSCAN BTC Engine…',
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
          this.root.querySelector('[data-role="btc-result-card"]')?.scrollIntoView({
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
    const strokeClass = this.scanning ? 'text-emerald-300' : this.currentResult ? 'text-emerald-400' : 'text-emerald-500/70';
    return `
      <div class="relative mx-auto my-2 flex h-[230px] w-full max-w-[360px] items-center justify-center select-none">
        <!-- Ambient glow -->
        <div class="pointer-events-none absolute h-40 w-40 rounded-full bg-emerald-500/15 blur-2xl"></div>

        <!-- Outer rings -->
        <div class="pointer-events-none absolute h-[142px] w-[142px] rounded-full border border-emerald-400/35 ${this.reducedAnimations ? '' : 'btc-ring-spin'}"></div>
        <div class="pointer-events-none absolute h-[120px] w-[120px] rounded-full border border-dashed border-emerald-300/50 ${this.reducedAnimations ? '' : 'btc-ring-spin-reverse'}"></div>
        <div class="pointer-events-none absolute h-[96px] w-[96px] rounded-full border-2 border-emerald-400/65 ${this.scanning && !this.reducedAnimations ? 'btc-pulse-glow' : ''}"></div>

        ${
          this.scanning && !this.reducedAnimations
            ? `<div class="pointer-events-none absolute h-[142px] w-[142px] rounded-full btc-radar-sweep"></div>`
            : ''
        }

        <!-- Center core -->
        <div class="relative z-10 flex h-[78px] w-[78px] flex-col items-center justify-center rounded-full border border-emerald-300/80 bg-[#01140b]/95 text-center shadow-[0_0_24px_rgba(16,185,129,0.45)]">
          <div class="text-[9px] font-black tracking-[0.14em] ${strokeClass} leading-tight">BTC<br/>SCANNER<br/>AI</div>
          <div class="mt-0.5 text-[10px] font-mono font-bold text-emerald-200">${this.progress}%</div>
        </div>

        <!-- 6 Surrounding indicators -->
        ${RADIAL_INDICATORS.map((ind) => {
          const st = this.stageStatus[ind.key] ?? 'idle';
          const rad = (ind.angleDeg * Math.PI) / 180;
          const rx = 122;
          const ry = 90;
          const x = Math.round(Math.cos(rad) * rx);
          const y = Math.round(Math.sin(rad) * ry);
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
            <div class="absolute z-10 flex items-center gap-1 rounded border border-emerald-500/40 bg-black/90 px-1.5 py-0.5 text-[8.5px] leading-tight font-mono text-emerald-100/90 max-w-[132px]" style="transform: translate(${x}px, ${y}px);">
              <span class="h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}"></span>
              <span>${escapeHtml(ind.label)}</span>
            </div>
          `;
        }).join('')}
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
      <div data-role="btc-result-card" class="rounded-lg border border-emerald-400/70 bg-[#02120a]/95 p-3 space-y-2.5 ${this.flashResult ? 'btc-flash-valid' : ''}">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/25 pb-2">
          <div class="text-[11px] font-black tracking-[0.16em] text-emerald-300 uppercase">RÉSULTAT BLOCKCHAIN VÉRIFIÉ</div>
          <span class="rounded border px-2 py-0.5 text-[9px] font-bold ${verifyClass}">DATA VERIFICATION : ${escapeHtml(cc.verification.toUpperCase())}</span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px] font-mono">
          <div class="sm:col-span-2 rounded border border-emerald-500/25 bg-black/60 p-2">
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
          <div class="rounded border border-emerald-500/25 bg-black/60 p-2">
            <div class="text-[9px] uppercase text-emerald-300/70">LAST ACTIVITY</div>
            <div class="mt-0.5 text-emerald-100">${escapeHtml(TransactionAnalyzer.formatDate(a.lastActivityUtc))}</div>
          </div>
          <div class="rounded border border-emerald-500/25 bg-black/60 p-2">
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
            ? `<div class="space-y-2 border-t border-emerald-500/25 pt-2 text-[10px] font-mono">
                <div class="text-emerald-300 font-bold">Cross-check : Blockstream #${cc.blockstreamHeight ?? '—'} vs Mempool #${cc.mempoolHeight ?? '—'} · Balance match: ${cc.balanceMatch === null ? 'N/A' : cc.balanceMatch ? 'OUI' : 'NON'}</div>
                <div class="max-h-40 overflow-y-auto space-y-1">
                  ${res.transactions
                    .slice(0, 15)
                    .map((tx) => {
                      const d = TransactionAnalyzer.directionBadge(tx.direction);
                      return `<div class="flex items-center justify-between gap-2 rounded bg-black/65 px-2 py-1 border border-emerald-500/15">
                        <span class="rounded border px-1 py-0.5 text-[8px] font-bold ${d.className}">${d.label}</span>
                        <a href="${escapeHtml(tx.explorerUrl)}" target="_blank" rel="noopener noreferrer" class="text-emerald-300 hover:underline truncate">${escapeHtml(TransactionAnalyzer.shortTxid(tx.txid))}</a>
                        <span class="shrink-0 text-emerald-100">${escapeHtml(tx.netChangeBtc)} BTC</span>
                      </div>`;
                    })
                    .join('')}
                </div>
                ${
                  res.utxos.length > 0
                    ? `<div class="text-emerald-300 font-bold pt-1">UTXOs non dépensés (top 10)</div>
                       <div class="max-h-32 overflow-y-auto space-y-1">
                         ${res.utxos
                           .slice(0, 10)
                           .map(
                             (u) => `<div class="flex items-center justify-between gap-2 rounded bg-black/65 px-2 py-1 border border-emerald-500/15">
                               <span class="text-emerald-200/80 truncate">${escapeHtml(UTXOAnalyzer.formatOutpoint(u))}</span>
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
    const disabledByAdmin =
      this.publicStatus !== null &&
      (!this.publicStatus.moduleEnabled || !this.publicStatus.scannerEnabled || !this.publicStatus.clientAccessEnabled);

    return `
      <div class="space-y-3">
        <div class="text-center">
          <div class="text-xs sm:text-sm font-black tracking-[0.2em] text-emerald-300 drop-shadow-[0_0_8px_rgba(16,185,129,0.7)]">
            CRYPTOSCAN BTC BLOCKCHAIN SCANNER
          </div>
          <div class="text-[10px] tracking-[0.12em] text-emerald-100/60">
            Advanced Bitcoin Intelligence &amp; Recovery Laboratory
          </div>
        </div>

        ${this.renderRadarHtml()}

        ${
          disabledByAdmin
            ? `<div class="rounded border border-amber-400/60 bg-amber-950/40 p-2.5 text-[11px] text-amber-200 text-center">Le scanner est temporairement désactivé par l’administrateur dans BTC RECOVERY CONTROL CENTER.</div>`
            : ''
        }

        <div class="space-y-2">
          <label class="block text-[10px] font-bold tracking-wider text-emerald-300 uppercase">Adresse Bitcoin publique (Mainnet)</label>
          <input type="text" data-role="btc-address" value="${escapeHtml(this.addressInput)}" placeholder="bc1q... · 1... · 3... · bc1p..." class="w-full rounded-md border border-emerald-400/50 bg-black/90 px-3 py-2 font-mono text-xs text-emerald-100 placeholder:text-emerald-200/35 focus:outline-none focus:border-emerald-300 focus:shadow-[0_0_12px_rgba(16,185,129,0.4)]" />
          ${
            fmt
              ? `<div class="text-[10px] font-mono ${fmt.valid ? 'text-emerald-300/80' : 'text-amber-300'}">${escapeHtml(fmt.hint)}</div>`
              : ''
          }
        </div>

        <!-- Dormancy Reference Period -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-[10px] font-bold uppercase tracking-wider text-emerald-200/75">Seuil de dormance :</span>
          <div class="flex gap-1.5">
            ${DormancyAnalyzer.PERIOD_OPTIONS.map(
              (opt) => `<button type="button" data-years="${opt.years}" class="px-2 py-1 rounded border text-[10px] font-bold cursor-pointer transition ${
                this.referenceYears === opt.years
                  ? 'border-emerald-300 bg-emerald-500/25 text-emerald-100 shadow-[0_0_8px_rgba(16,185,129,0.4)]'
                  : 'border-emerald-500/30 bg-black/70 text-emerald-200/65 hover:border-emerald-400/60'
              }">${opt.label}</button>`,
            ).join('')}
          </div>
        </div>

        <button type="button" data-action="start-scan" ${this.scanning || disabledByAdmin ? 'disabled' : ''} class="w-full rounded-md border-2 border-emerald-300 bg-emerald-500/25 py-2.5 text-xs font-black tracking-[0.22em] text-emerald-50 shadow-[0_0_20px_rgba(16,185,129,0.4)] hover:bg-emerald-500/40 transition disabled:opacity-50 cursor-pointer">
          ${this.scanning ? 'ANALYSE BLOCKCHAIN EN COURS…' : 'START BTC ANALYSIS'}
        </button>

        <!-- Real Progress Bar -->
        <div class="space-y-1">
          <div class="flex items-center justify-between text-[10px] font-mono text-emerald-200/80">
            <span>PROGRESSION RÉELLE</span>
            <span class="font-bold text-emerald-300">${this.progress}%</span>
          </div>
          <div class="h-2 w-full overflow-hidden rounded-full border border-emerald-500/40 bg-black/90">
            <div class="h-full bg-gradient-to-r from-emerald-600 via-emerald-400 to-cyan-300 transition-all duration-300" style="width: ${this.progress}%;"></div>
          </div>
        </div>

        ${
          this.scanError
            ? `<div class="rounded border border-rose-400/60 bg-rose-950/45 p-2.5 font-mono text-[11px] text-rose-200">
                <div class="font-bold">API CONNECTION ERROR / ERREUR</div>
                <div class="mt-0.5">${escapeHtml(this.scanError)}</div>
              </div>`
            : ''
        }

        ${this.currentResult ? this.renderResultCard(this.currentResult) : ''}

        <!-- Diagnostic Console [01]-[08] -->
        <div class="rounded-md border border-emerald-500/35 bg-black/90 p-2.5 space-y-1">
          <div class="flex items-center justify-between text-[10px] font-bold tracking-wider text-emerald-300 uppercase">
            <span>Console de diagnostic</span>
            <span class="font-mono text-[9px] text-emerald-200/50">Blockstream + Mempool.space</span>
          </div>
          <div class="max-h-36 overflow-y-auto space-y-0.5 font-mono text-[10px]">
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
    `;
  }

  private render(): void {
    // If admin completely disabled module, hide floating trigger gracefully
    if (this.publicStatus && !this.publicStatus.moduleEnabled && !this.isOpen) {
      this.stopMatrix();
      this.root.innerHTML = '';
      return;
    }

    const triggerHtml = `
      <button type="button" data-action="open-lab" class="fixed top-[106px] right-3 sm:top-[76px] sm:right-4 z-[85] flex items-center gap-2 rounded-lg border border-emerald-300/85 bg-[#01140b]/95 px-3 py-2 text-[11px] font-black tracking-[0.14em] text-emerald-300 shadow-[0_0_20px_rgba(16,185,129,0.55)] hover:bg-[#022414] hover:text-emerald-100 transition cursor-pointer ${this.reducedAnimations ? '' : 'btc-btn-neon'}" aria-label="Ouvrir CRYPTOSCAN BTC RECOVERY AI">
        <span class="h-2 w-2 rounded-full bg-emerald-300 ${this.reducedAnimations ? '' : 'animate-pulse'} shadow-[0_0_8px_#34d399]"></span>
        <span>BTC AI SCANNER</span>
      </button>
    `;

    if (!this.isOpen) {
      this.stopMatrix();
      this.root.innerHTML = triggerHtml;
      this.root.querySelector('[data-action="open-lab"]')?.addEventListener('click', () => {
        this.isOpen = true;
        this.isMinimized = false;
        this.render();
      });
      return;
    }

    if (this.isMinimized) {
      this.stopMatrix();
      this.root.innerHTML = `
        <div class="fixed top-[106px] right-3 sm:top-[76px] sm:right-4 z-[90] flex items-center gap-2 rounded-lg border border-emerald-300 bg-[#01120a]/95 px-3 py-2 shadow-[0_0_20px_rgba(16,185,129,0.5)]">
          <span class="h-2 w-2 rounded-full bg-emerald-300 ${this.scanning ? 'animate-pulse' : ''}"></span>
          <button type="button" data-action="restore" class="text-[11px] font-black tracking-[0.14em] text-emerald-200 cursor-pointer">
            BTC AI SCANNER ${this.scanning ? `(${this.progress}%)` : ''}
          </button>
          <button type="button" data-action="close" class="ml-1 rounded border border-rose-400/50 px-1.5 py-0.5 text-[9px] font-bold text-rose-200 hover:bg-rose-500/20 cursor-pointer">✕</button>
        </div>
      `;
      this.root.querySelector('[data-action="restore"]')?.addEventListener('click', () => {
        this.isMinimized = false;
        this.render();
      });
      this.root.querySelector('[data-action="close"]')?.addEventListener('click', () => {
        this.cancelScan?.();
        this.isOpen = false;
        this.render();
      });
      return;
    }

    this.root.innerHTML = `
      <div class="fixed inset-0 sm:inset-auto sm:top-3 sm:right-3 z-[95] flex h-[100dvh] sm:h-[min(86vh,760px)] w-full sm:w-[490px] sm:max-w-[calc(100vw-24px)] flex-col overflow-hidden sm:rounded-xl border-2 border-emerald-400/75 bg-[#010905]/98 text-emerald-50 shadow-[0_0_45px_rgba(16,185,129,0.4)] btc-lab-shell">
        <!-- Matrix rain background -->
        <canvas data-role="matrix" class="pointer-events-none absolute inset-0 h-full w-full opacity-55"></canvas>
        <!-- Scanline sweep -->
        ${this.reducedAnimations ? '' : '<div class="pointer-events-none absolute inset-0 btc-scanlines"></div>'}

        <!-- Header -->
        <div class="relative z-10 flex items-center justify-between gap-2 border-b border-emerald-400/40 bg-[#01160c]/95 px-3 py-2.5">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="h-2 w-2 rounded-full bg-emerald-300 shadow-[0_0_8px_#34d399]"></span>
              <span class="truncate text-[11px] font-black tracking-[0.16em] text-emerald-300">CRYPTOSCAN BTC RECOVERY AI</span>
            </div>
            <div class="text-[9px] font-mono text-emerald-200/55">Cybersecurity &amp; Public Blockchain Lab</div>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <button type="button" data-action="toggle-fx" class="rounded border border-emerald-500/40 bg-black/60 px-2 py-1 text-[9px] font-bold text-emerald-200 hover:border-emerald-300 cursor-pointer" title="Réduire les animations">
              ${this.reducedAnimations ? 'FX OFF' : 'FX ON'}
            </button>
            <button type="button" data-action="minimize" class="rounded border border-emerald-400/50 bg-emerald-500/15 px-2 py-1 text-[9px] font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer">MINIMISER</button>
            <button type="button" data-action="close" class="rounded border border-rose-400/60 bg-rose-500/15 px-2 py-1 text-[9px] font-bold text-rose-200 hover:bg-rose-500/30 cursor-pointer">FERMER</button>
          </div>
        </div>

        <!-- Tabs -->
        <div class="relative z-10 grid grid-cols-4 gap-1 border-b border-emerald-500/30 bg-black/85 p-1.5">
          ${(
            [
              { id: 'scanner', label: 'SCANNER' },
              { id: 'recovery', label: 'RECOVERY AI' },
              { id: 'gemini', label: 'GEMINI AI' },
              { id: 'history', label: 'HISTORY' },
            ] as const
          )
            .map(
              (t) => `<button type="button" data-tab="${t.id}" class="rounded py-1.5 text-[9px] sm:text-[10px] font-black tracking-wider border cursor-pointer transition ${
                this.activeTab === t.id
                  ? 'border-emerald-300 bg-emerald-500/25 text-emerald-100 shadow-[0_0_10px_rgba(16,185,129,0.35)]'
                  : 'border-emerald-500/20 bg-black/50 text-emerald-200/60 hover:text-emerald-100 hover:border-emerald-400/40'
              }">${t.label}</button>`,
            )
            .join('')}
        </div>

        <!-- Body -->
        <div data-role="tab-body" class="relative z-10 flex-1 overflow-y-auto p-3">
          ${this.activeTab === 'scanner' ? this.renderScannerTabHtml() : ''}
        </div>
      </div>
    `;

    // Wire Matrix canvas
    const canvas = this.root.querySelector('[data-role="matrix"]') as HTMLCanvasElement | null;
    if (canvas) this.startMatrix(canvas);

    // Header actions
    this.root.querySelector('[data-action="toggle-fx"]')?.addEventListener('click', () => {
      this.reducedAnimations = !this.reducedAnimations;
      try {
        localStorage.setItem('novexia_btc_reduced_fx', this.reducedAnimations ? '1' : '0');
      } catch {
        // Ignore
      }
      this.render();
    });
    this.root.querySelector('[data-action="minimize"]')?.addEventListener('click', () => {
      this.isMinimized = true;
      this.render();
    });
    this.root.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.cancelScan?.();
      this.scanning = false;
      this.isOpen = false;
      this.render();
    });

    // Tab switches
    this.root.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = (btn as HTMLElement).dataset.tab as LabTab;
        this.render();
      });
    });

    const body = this.root.querySelector('[data-role="tab-body"]') as HTMLElement | null;
    if (!body) return;

    if (this.activeTab === 'scanner') {
      const addrInput = body.querySelector('[data-role="btc-address"]') as HTMLInputElement | null;
      addrInput?.addEventListener('input', (e) => {
        this.addressInput = (e.target as HTMLInputElement).value;
      });
      addrInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !this.scanning) {
          this.startScan();
        }
      });
      body.querySelectorAll('[data-years]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.referenceYears = Number((btn as HTMLElement).dataset.years) as DormancyPeriodYears;
          this.render();
        });
      });
      body.querySelector('[data-action="start-scan"]')?.addEventListener('click', () => {
        this.startScan();
      });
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
    window.removeEventListener('novexia:btc-config-changed', this.onConfigChanged);
    this.root.remove();
  }
}
