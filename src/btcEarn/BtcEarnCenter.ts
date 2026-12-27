import { escapeHtml } from '../btcRecovery/BTCScanHistory.ts';

interface EarnSource {
  id: string;
  name: string;
  category: string;
  officialUrl: string;
  documentationUrl: string;
  payoutMethod: string;
  minWithdrawal: string;
  fees: string;
  conditions: string;
  enabled: boolean;
  verifiedByAdmin: boolean;
}

interface EarnPendingClaim {
  id: string;
  sourceId: string;
  sourceName: string;
  expectedSats: string;
  note: string;
  status: string;
  createdAtUtc: string;
}

interface EarnAdminConfig {
  moduleEnabled: boolean;
  clientAccessEnabled: boolean;
  adminBtcAddress: string | null;
  adminBtcAddressType: string | null;
  sources: EarnSource[];
  pendingClaims: EarnPendingClaim[];
  apiErrors: Array<{ atUtc: string; source: string; message: string }>;
}

interface EarnTrackerSnap {
  address: string;
  sourcesUsed: string[];
  confirmedReceivedSats: string;
  confirmedReceivedBtc: string;
  mempoolPendingSats: string;
  declaredPendingClaimsSats: string;
  usdPrice: number | null;
  recentTransactions: Array<{
    txid: string;
    confirmed: boolean;
    blockTimeUtc: string | null;
    receivedSats: string;
    receivedBtc: string;
    explorerUrl: string;
  }>;
  checkedAtUtc: string;
}

function getAuthHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const t = localStorage.getItem('novexia_session_token');
    if (t) h.Authorization = `Bearer ${t}`;
  } catch {
    // Ignore
  }
  return h;
}

export class BtcEarnCenter {
  private readonly host: HTMLElement;
  private readonly isAdmin: boolean;
  private readonly onClose?: () => void;
  private disposed = false;
  private loading = true;
  private errorMsg = '';
  private statusMsg = '';
  private adminConfig: EarnAdminConfig | null = null;
  private clientSources: EarnSource[] = [];
  private tracker: EarnTrackerSnap | null = null;
  private walletInput = '';
  private trackerLoading = false;

  constructor(host: HTMLElement, options: { isAdmin: boolean; onClose?: () => void }) {
    this.host = host;
    this.isAdmin = options.isAdmin;
    this.onClose = options.onClose;
    void this.load();
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.errorMsg = '';
    this.render();
    try {
      if (this.isAdmin) {
        const res = await fetch('/api/btc-earn/admin/config', {
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as { config?: EarnAdminConfig; message?: string };
        if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
        this.adminConfig = data.config ?? null;
        this.walletInput = this.adminConfig?.adminBtcAddress ?? '';
      } else {
        const res = await fetch('/api/btc-earn/sources', {
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as { sources?: EarnSource[]; message?: string };
        if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
        this.clientSources = data.sources ?? [];
      }
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : 'Erreur chargement BTC Earn.';
    } finally {
      this.loading = false;
      if (!this.disposed) this.render();
    }
  }

  private async refreshTracker(): Promise<void> {
    if (!this.isAdmin || !this.adminConfig?.adminBtcAddress) return;
    this.trackerLoading = true;
    this.errorMsg = '';
    this.render();
    try {
      const res = await fetch('/api/btc-earn/admin/tracker', {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as EarnTrackerSnap & { message?: string };
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
      this.tracker = data;
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : 'Erreur vérification blockchain.';
    } finally {
      this.trackerLoading = false;
      if (!this.disposed) this.render();
    }
  }

  private renderSourcesList(sources: EarnSource[]): string {
    if (sources.length === 0) {
      return `<div class="rounded border border-slate-700/60 bg-black/60 p-4 text-center text-xs text-slate-400">Aucune source externe configurée.</div>`;
    }
    return `
      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        ${sources
          .map(
            (s) => `<div class="rounded-lg border ${s.enabled ? 'border-emerald-500/35' : 'border-slate-700/60 opacity-65'} bg-black/80 p-3 flex flex-col gap-2 text-[11px] box-border">
              <div class="flex items-start justify-between gap-2">
                <div>
                  <div class="font-bold text-emerald-200">${escapeHtml(s.name)}</div>
                  <div class="text-[9px] font-mono text-[#F0D98A]">${escapeHtml(s.category)}</div>
                </div>
                ${
                  this.isAdmin
                    ? `<button type="button" data-toggle-src="${escapeHtml(s.id)}" data-next="${s.enabled ? '0' : '1'}" class="rounded border px-1.5 py-0.5 text-[9px] font-bold cursor-pointer ${s.enabled ? 'border-emerald-400 text-emerald-300' : 'border-slate-500 text-slate-400'}">${s.enabled ? 'ON' : 'OFF'}</button>`
                    : ''
                }
              </div>
              <div class="text-[10px] text-slate-300">${escapeHtml(s.conditions)}</div>
              <div class="text-[10px] font-mono text-emerald-100/70 space-y-0.5">
                <div>Paiement : ${escapeHtml(s.payoutMethod)}</div>
                <div>Min. retrait : ${escapeHtml(s.minWithdrawal)}</div>
                <div>Frais : ${escapeHtml(s.fees)}</div>
              </div>
              <div class="mt-auto flex flex-wrap gap-2 pt-1">
                ${s.officialUrl ? `<a href="${escapeHtml(s.officialUrl)}" target="_blank" rel="noopener noreferrer" class="text-[10px] font-bold text-emerald-300 hover:underline">Site officiel ↗</a>` : ''}
                ${s.documentationUrl ? `<a href="${escapeHtml(s.documentationUrl)}" target="_blank" rel="noopener noreferrer" class="text-[10px] font-bold text-cyan-300 hover:underline">Documentation ↗</a>` : ''}
                ${
                  this.isAdmin
                    ? `<button type="button" data-del-src="${escapeHtml(s.id)}" class="ml-auto text-[10px] font-bold text-rose-300 hover:text-rose-200 cursor-pointer">Supprimer</button>`
                    : ''
                }
              </div>
            </div>`,
          )
          .join('')}
      </div>
    `;
  }

  private render(): void {
    if (this.disposed) return;
    if (this.loading) {
      this.host.innerHTML = `<div class="p-6 text-xs font-mono text-emerald-300">Chargement de NOVEXIA BTC EARN…</div>`;
      return;
    }

    const sources = this.isAdmin ? (this.adminConfig?.sources ?? []) : this.clientSources;

    this.host.innerHTML = `
      <div class="w-full max-w-6xl mx-auto box-border p-3 sm:p-5 space-y-4 overflow-x-hidden">
        <!-- Header -->
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-400/45 bg-gradient-to-r from-[#01140b] via-[#06090f] to-[#01140b] p-4 box-border">
          <div class="min-w-0">
            <div class="text-sm sm:text-base font-black tracking-[0.18em] text-emerald-300 uppercase">NOVEXIA BTC EARN — ZERO INVESTMENT EDITION</div>
            <div class="text-[10px] font-mono text-[#F0D98A]/80">Sources externes vérifiables · Zéro bot · Zéro gain inventé</div>
          </div>
          ${
            this.onClose
              ? `<button type="button" data-action="close-panel" class="rounded border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-3 py-1.5 text-[10px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer">← GOLD AI SIGNALS</button>`
              : ''
          }
        </div>

        ${this.errorMsg ? `<div class="rounded-lg border border-rose-500/50 bg-rose-950/40 p-3 text-xs text-rose-200">${escapeHtml(this.errorMsg)}</div>` : ''}
        ${this.statusMsg ? `<div class="rounded-lg border border-emerald-500/50 bg-emerald-950/40 p-3 text-xs text-emerald-200">${escapeHtml(this.statusMsg)}</div>` : ''}

        <!-- Admin-only wallet & real reward tracker -->
        ${
          this.isAdmin && this.adminConfig
            ? `
              <div class="rounded-xl border border-[#D4AF37]/45 bg-[#0a0c10] p-4 space-y-3 box-border">
                <div class="text-xs font-black tracking-[0.18em] text-[#F0D98A] uppercase">ADMIN BTC MAINNET ADDRESS</div>
                <div class="flex flex-col sm:flex-row gap-2">
                  <input type="text" data-role="earn-wallet" value="${escapeHtml(this.walletInput)}" placeholder="bc1q... · 1... · 3... · bc1p... (jamais de clé privée)" class="flex-1 box-border rounded border border-[#D4AF37]/40 bg-black/90 px-3 py-2 font-mono text-xs text-white" />
                  <button type="button" data-action="save-earn-wallet" class="rounded border border-emerald-300/70 bg-emerald-500/20 px-3.5 py-2 text-[10px] font-bold text-emerald-100 hover:bg-emerald-500/30 cursor-pointer shrink-0">ENREGISTRER &amp; VÉRIFIER</button>
                  <button type="button" data-action="refresh-tracker" ${!this.adminConfig.adminBtcAddress || this.trackerLoading ? 'disabled' : ''} class="rounded border border-cyan-400/50 bg-cyan-500/15 px-3.5 py-2 text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer shrink-0 disabled:opacity-50">${this.trackerLoading ? 'SCAN…' : 'VÉRIFIER PAIEMENTS'}</button>
                </div>

                ${
                  this.tracker
                    ? `<div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-mono pt-1">
                        <div class="rounded bg-black/80 border border-emerald-500/25 p-2.5"><div class="text-slate-400">BTC confirmés reçus</div><div class="text-emerald-300 font-bold text-xs">${escapeHtml(this.tracker.confirmedReceivedBtc)} BTC</div></div>
                        <div class="rounded bg-black/80 border border-emerald-500/25 p-2.5"><div class="text-slate-400">Satoshis confirmés</div><div class="text-white font-bold text-xs">${escapeHtml(this.tracker.confirmedReceivedSats)} sats</div></div>
                        <div class="rounded bg-black/80 border border-amber-400/30 p-2.5"><div class="text-slate-400">En attente (mempool)</div><div class="text-amber-200 font-bold text-xs">${escapeHtml(this.tracker.mempoolPendingSats)} sats</div></div>
                        <div class="rounded bg-black/80 border border-cyan-400/30 p-2.5"><div class="text-slate-400">Déclaré (non confirmé)</div><div class="text-cyan-200 font-bold text-xs">${escapeHtml(this.tracker.declaredPendingClaimsSats)} sats</div></div>
                      </div>
                      <p class="text-[10px] text-slate-400">Sources : ${escapeHtml(this.tracker.sourcesUsed.join(' + '))}. Une récompense annoncée n’est jamais comptabilisée comme confirmée avant vérification on-chain.</p>`
                    : `<p class="text-[10px] text-slate-400 font-mono">Aucune récompense fictive : enregistrez votre adresse publique Mainnet puis vérifiez via Blockstream/Mempool.</p>`
                }
              </div>

              <!-- Add real verified source -->
              <div class="rounded-xl border border-emerald-500/35 bg-black/75 p-4 space-y-3 box-border">
                <div class="text-xs font-black tracking-[0.18em] text-emerald-300 uppercase">AJOUTER UNE SOURCE DE RÉCOMPENSE VÉRIFIÉE</div>
                <form data-role="add-source-form" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px]">
                  <input name="name" required placeholder="Nom du fournisseur" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
                  <select name="category" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border">
                    <option value="MISSIONS">MISSIONS</option>
                    <option value="SURVEYS">SURVEYS</option>
                    <option value="ADS_REWARDS">ADS_REWARDS</option>
                    <option value="LOYALTY">LOYALTY</option>
                    <option value="LIGHTNING_FAUCET">LIGHTNING_FAUCET</option>
                    <option value="OTHER">OTHER</option>
                  </select>
                  <input name="officialUrl" placeholder="https://site-officiel..." class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
                  <input name="documentationUrl" placeholder="https://docs-officielles..." class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
                  <input name="payoutMethod" placeholder="Méthode paiement (On-chain / LN)" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
                  <input name="minWithdrawal" placeholder="Minimum retrait" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
                  <input name="fees" placeholder="Frais" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
                  <input name="conditions" placeholder="Conditions / éligibilité" class="sm:col-span-2 rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
                  <button type="submit" class="sm:col-span-2 lg:col-span-3 rounded border border-emerald-300/70 bg-emerald-500/20 py-2 text-[11px] font-bold text-emerald-100 hover:bg-emerald-500/30 cursor-pointer">+ AJOUTER SOURCE OFFICIELLE</button>
                </form>
              </div>
            `
            : ''
        }

        <!-- Sources directory -->
        <div class="rounded-xl border border-emerald-500/35 bg-black/70 p-4 space-y-3 box-border">
          <div class="text-xs font-black tracking-[0.18em] text-emerald-300 uppercase">BTC EARNING SOURCES</div>
          <p class="text-[10px] text-slate-400">Aucune automatisation de clics publicitaires, d’enquêtes ni d’inscriptions. Aucun revenu garanti. Consultez toujours les conditions officielles de chaque fournisseur.</p>
          ${this.renderSourcesList(sources)}
        </div>
      </div>
    `;

    this.host.querySelector('[data-action="close-panel"]')?.addEventListener('click', () => this.onClose?.());
    if (!this.isAdmin) return;

    this.host.querySelector('[data-role="earn-wallet"]')?.addEventListener('input', (e) => {
      this.walletInput = (e.target as HTMLInputElement).value;
    });
    this.host.querySelector('[data-action="save-earn-wallet"]')?.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/btc-earn/admin/wallet', {
          method: 'PUT',
          credentials: 'include',
          headers: getAuthHeaders(),
          body: JSON.stringify({ address: this.walletInput }),
        });
        const data = (await res.json().catch(() => ({}))) as { config?: EarnAdminConfig; message?: string };
        if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
        this.adminConfig = data.config ?? this.adminConfig;
        this.statusMsg = 'Adresse BTC Mainnet enregistrée.';
        this.errorMsg = '';
      } catch (err) {
        this.errorMsg = err instanceof Error ? err.message : 'Adresse invalide.';
      }
      this.render();
    });
    this.host.querySelector('[data-action="refresh-tracker"]')?.addEventListener('click', () => void this.refreshTracker());

    this.host.querySelector('[data-role="add-source-form"]')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target as HTMLFormElement);
      const res = await fetch('/api/btc-earn/admin/sources', {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
        body: JSON.stringify(Object.fromEntries(fd.entries())),
      });
      const data = (await res.json().catch(() => ({}))) as { config?: EarnAdminConfig; message?: string };
      if (!res.ok) {
        this.errorMsg = data.message || 'Erreur ajout source.';
      } else {
        this.adminConfig = data.config ?? this.adminConfig;
        this.statusMsg = 'Source ajoutée.';
      }
      this.render();
    });

    this.host.querySelectorAll('[data-toggle-src]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const elBtn = btn as HTMLElement;
        const res = await fetch(`/api/btc-earn/admin/sources/${encodeURIComponent(elBtn.dataset.toggleSrc!)}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: getAuthHeaders(),
          body: JSON.stringify({ enabled: elBtn.dataset.next === '1' }),
        });
        const data = (await res.json().catch(() => ({}))) as { config?: EarnAdminConfig };
        if (data.config) this.adminConfig = data.config;
        this.render();
      });
    });

    this.host.querySelectorAll('[data-del-src]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const res = await fetch(`/api/btc-earn/admin/sources/${encodeURIComponent((btn as HTMLElement).dataset.delSrc!)}`, {
          method: 'DELETE',
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as { config?: EarnAdminConfig };
        if (data.config) this.adminConfig = data.config;
        this.render();
      });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.host.innerHTML = '';
  }
}
