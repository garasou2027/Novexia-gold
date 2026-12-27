import { escapeHtml } from '../btcRecovery/BTCScanHistory.ts';
import {
  computeAsicProfitability,
  type ProfitabilityCurrency,
} from './profitabilityCalc.ts';
import { MobileMinerDashboard } from './MobileMinerDashboard.ts';

interface MinerRecord {
  id: string;
  minerName: string;
  minerModel: string;
  minerIpAddress: string;
  hashrateThs: number | null;
  miningAlgorithm: string;
  poolProvider: string;
  poolServerUrl: string;
  workerName: string;
  powerWatts: number | null;
  efficiencyJth: number | null;
  connectionStatus: 'DISCONNECTED' | 'CONFIGURED_UNVERIFIED' | 'REACHABLE' | 'UNREACHABLE';
  lastCheckedAtUtc: string | null;
  lastError: string | null;
}

interface MiningAdminConfig {
  moduleEnabled: boolean;
  clientAccessEnabled: boolean;
  notificationsEnabled: boolean;
  adminPayoutAddress: string | null;
  adminPayoutAddressType: string | null;
  adminPayoutVerifiedAtUtc: string | null;
  defaultCurrency: string;
  defaultKwhPrice: number;
  defaultPoolFeePct: number;
  minPayoutBtc: number | null;
  connectedPoolId: string | null;
  connectedPoolAtUtc: string | null;
  miners: MinerRecord[];
  apiErrors: Array<{ atUtc: string; source: string; message: string }>;
}

interface FreePoolDef {
  id: string;
  name: string;
  mode: 'SOLO' | 'PPLNS';
  feeLabel: string;
  feePct: number;
  stratumUrl: string;
  stratumTlsUrl: string | null;
  websiteUrl: string;
  description: string;
}

interface FreePoolSnap {
  pool: FreePoolDef;
  online: boolean;
  stratumReachable: boolean;
  stratumLatencyMs: number | null;
  stratumError: string | null;
  poolHashrateLabel: string | null;
  totalMinersOrUsers: number | null;
  totalWorkers: number | null;
  blockHeight: number | null;
  acceptedSharesGlobal: string | null;
  rejectedSharesGlobal: string | null;
  latestBlock: {
    height: number;
    hash: string;
    createdAtUtc: string;
    explorerUrl: string;
  } | null;
  userStats: {
    activeWorkers: number;
    hashrateLabel: string;
    acceptedShares: string | null;
    bestDifficulty: string | null;
    lastShareUtc: string | null;
    workers: Array<{ name: string; hashrateLabel: string }>;
    note: string;
  } | null;
  sourceUrl: string;
  error: string | null;
  checkedAtUtc: string;
}

interface BtcPriceSnap {
  status: 'LIVE' | 'DATA_DELAYED' | 'DATA_UNAVAILABLE';
  source: string | null;
  usd: number | null;
  eur: number | null;
  gbp: number | null;
  updatedAtUtc: string | null;
  fetchedAtUtc: string;
  ageSeconds: number | null;
  note: string;
}

interface EarnSummarySnap {
  isAdmin: boolean;
  enabledSourcesCount: number;
  hasWalletConfigured: boolean;
  confirmedReceivedSats: string | null;
  confirmedReceivedBtc: string | null;
  mempoolPendingSats: string | null;
  declaredPendingClaimsSats: string | null;
  pendingClaimsCount: number | null;
  checkedAtUtc: string;
  note: string;
}

interface WalletMonitorSnap {
  address: string;
  sources: string[];
  confirmedBalanceBtc: string;
  unconfirmedBalanceBtc: string;
  totalReceivedBtc: string;
  totalSpentBtc: string;
  txCount: number;
  utxoCount: number | null;
  usdPrice: number | null;
  lastIncomingUtc: string | null;
  recentTransactions: Array<{
    txid: string;
    confirmed: boolean;
    blockHeight: number | null;
    blockTimeUtc: string | null;
    netBtc: string;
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

/**
 * Current approximate Bitcoin network revenue per TH/s/day is NOT hardcoded/faked;
 * users enter real pool-quoted BTC/TH/day (or 0 when unknown) for honest estimation.
 */
export class BtcMiningCenter {
  private readonly host: HTMLElement;
  private readonly isAdmin: boolean;
  private readonly onClose?: () => void;
  private disposed = false;
  private loading = true;
  private errorMsg = '';
  private statusMsg = '';
  private btcUsdPrice: number | null = null;
  private btcPriceSnap: BtcPriceSnap | null = null;
  private priceLoading = false;
  private profitMode: 'asic' | 'smartphone' | 'rewards' = 'asic';
  private earnSummary: EarnSummarySnap | null = null;
  private earnLoading = false;
  private adminConfig: MiningAdminConfig | null = null;
  private clientOverview: {
    activeMinerCount: number;
    connectedMinerCount: number;
    totalConfiguredHashrateThs: number;
    defaultCurrency: string;
    defaultKwhPrice: number;
    defaultPoolFeePct: number;
    minPayoutBtc: number | null;
    connectedPoolId: string | null;
  } | null = null;
  private availablePools: FreePoolDef[] = [];
  private poolLive: FreePoolSnap | null = null;
  private poolBusy = false;
  private walletSnap: WalletMonitorSnap | null = null;
  private walletLoading = false;
  private walletInput = '';
  private editingWallet = false;
  private provingId: string | null = null;
  private mobileMinerDash: MobileMinerDashboard | null = null;

  // Profitability calculator inputs (strictly user-provided — never faked!)
  private calcHashrateThs = '';
  private calcEfficiencyJth = '';
  private calcPowerWatts = '';
  private calcKwhPrice = '0.12';
  private calcCurrency: ProfitabilityCurrency = 'USD';
  private calcCustomFxPerUsd = '';
  private calcPoolFeePct = '0';
  private calcPoolBtcPerThDay = '';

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
        const res = await fetch('/api/btc-mining/admin/config', {
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as {
          config?: MiningAdminConfig;
          btcUsdPrice?: number | null;
          btcPriceSnapshot?: BtcPriceSnap | null;
          availablePools?: FreePoolDef[];
          connectedPoolLive?: FreePoolSnap | null;
          message?: string;
        };
        if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
        this.adminConfig = data.config ?? null;
        this.btcPriceSnap = data.btcPriceSnapshot ?? null;
        this.btcUsdPrice = this.btcPriceSnap?.usd ?? data.btcUsdPrice ?? null;
        this.availablePools = data.availablePools ?? [];
        this.poolLive = data.connectedPoolLive ?? null;
        if (this.adminConfig) {
          this.calcKwhPrice = String(this.adminConfig.defaultKwhPrice);
          const dc = this.adminConfig.defaultCurrency.toUpperCase();
          this.calcCurrency = (dc === 'EUR' || dc === 'GBP' || dc === 'DZD' ? dc : 'USD');
          this.calcPoolFeePct = String(this.adminConfig.defaultPoolFeePct);
          this.walletInput = this.adminConfig.adminPayoutAddress ?? '';
        }
      } else {
        const res = await fetch('/api/btc-mining/overview', {
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as {
          btcUsdPrice?: number | null;
          btcPriceSnapshot?: BtcPriceSnap | null;
          clientView?: BtcMiningCenter['clientOverview'];
          availablePools?: FreePoolDef[];
          connectedPoolLive?: FreePoolSnap | null;
          message?: string;
        };
        if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
        this.btcPriceSnap = data.btcPriceSnapshot ?? null;
        this.btcUsdPrice = this.btcPriceSnap?.usd ?? data.btcUsdPrice ?? null;
        this.clientOverview = data.clientView ?? null;
        this.availablePools = data.availablePools ?? [];
        this.poolLive = data.connectedPoolLive ?? null;
      }
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : 'Erreur chargement BTC Mining Center.';
    } finally {
      this.loading = false;
      if (!this.disposed) this.render();
    }
  }

  private async refreshBtcPrice(): Promise<void> {
    if (this.priceLoading) return;
    this.priceLoading = true;
    this.render();
    try {
      const res = await fetch('/api/btc-mining/price?refresh=1', {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as BtcPriceSnap;
      if (res.ok && data.status) {
        this.btcPriceSnap = data;
        this.btcUsdPrice = data.usd;
      }
    } catch {
      this.btcPriceSnap = {
        status: 'DATA_UNAVAILABLE',
        source: null,
        usd: null,
        eur: null,
        gbp: null,
        updatedAtUtc: null,
        fetchedAtUtc: new Date().toISOString(),
        ageSeconds: null,
        note: 'DATA UNAVAILABLE — échec de contact des APIs publiques.',
      };
      this.btcUsdPrice = null;
    } finally {
      this.priceLoading = false;
      if (!this.disposed) this.render();
    }
  }

  private async loadEarnSummary(): Promise<void> {
    if (this.earnLoading) return;
    this.earnLoading = true;
    this.render();
    try {
      const res = await fetch('/api/btc-mining/earn-summary', {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as EarnSummarySnap;
      if (res.ok) this.earnSummary = data;
    } catch {
      // Keep honest null
    } finally {
      this.earnLoading = false;
      if (!this.disposed) this.render();
    }
  }

  private async refreshLivePool(): Promise<void> {
    if (this.poolBusy) return;
    this.poolBusy = true;
    this.errorMsg = '';
    this.render();
    try {
      const res = await fetch('/api/btc-mining/pool-live', {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as {
        snapshot?: FreePoolSnap | null;
        availablePools?: FreePoolDef[];
        message?: string;
      };
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
      this.poolLive = data.snapshot ?? null;
      if (data.availablePools) this.availablePools = data.availablePools;
      this.statusMsg = this.poolLive?.online
        ? `Données temps réel actualisées depuis ${this.poolLive.pool.name}.`
        : 'Aucune réponse temps réel du pool.';
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : 'Erreur actualisation pool.';
    } finally {
      this.poolBusy = false;
      if (!this.disposed) this.render();
    }
  }

  private async selectFreePool(poolId: string | null): Promise<void> {
    if (!this.isAdmin || this.poolBusy) return;
    this.poolBusy = true;
    this.errorMsg = '';
    this.statusMsg = '';
    this.render();
    try {
      const res = await fetch('/api/btc-mining/admin/pool', {
        method: 'PUT',
        credentials: 'include',
        headers: getAuthHeaders(),
        body: JSON.stringify({ poolId }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        config?: MiningAdminConfig;
        connectedPoolLive?: FreePoolSnap | null;
        availablePools?: FreePoolDef[];
        message?: string;
      };
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
      if (data.config) {
        this.adminConfig = data.config;
        this.calcPoolFeePct = String(data.config.defaultPoolFeePct);
      }
      this.poolLive = data.connectedPoolLive ?? null;
      if (data.availablePools) this.availablePools = data.availablePools;
      this.statusMsg = poolId
        ? data.message || 'Pool gratuit connecté.'
        : 'Pool en ligne déconnecté.';
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : 'Impossible de changer de pool.';
    } finally {
      this.poolBusy = false;
      if (!this.disposed) this.render();
    }
  }

  private async refreshWalletMonitor(): Promise<void> {
    if (!this.isAdmin || !this.adminConfig?.adminPayoutAddress) return;
    this.walletLoading = true;
    this.errorMsg = '';
    this.render();
    try {
      const res = await fetch('/api/btc-mining/admin/wallet-monitor', {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as WalletMonitorSnap & { message?: string };
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
      this.walletSnap = data;
      if (data.usdPrice) this.btcUsdPrice = data.usdPrice;
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : 'Erreur monitoring wallet.';
    } finally {
      this.walletLoading = false;
      if (!this.disposed) this.render();
    }
  }

  private getPriceBadgeHtml(): string {
    const snap = this.btcPriceSnap;
    const status = snap?.status ?? 'DATA_UNAVAILABLE';
    const badgeCls =
      status === 'LIVE'
        ? 'border-emerald-300 bg-emerald-500/20 text-emerald-200'
        : status === 'DATA_DELAYED'
          ? 'border-amber-400 bg-amber-500/20 text-amber-200'
          : 'border-rose-400 bg-rose-500/20 text-rose-200';
    const label =
      status === 'LIVE' ? '● LIVE' : status === 'DATA_DELAYED' ? '▲ DATA DELAYED' : '✕ DATA UNAVAILABLE';
    const updatedStr = snap?.updatedAtUtc
      ? snap.updatedAtUtc.slice(0, 19).replace('T', ' ') + ' UTC'
      : 'Non disponible';
    const ageStr = snap?.ageSeconds !== null && snap?.ageSeconds !== undefined ? ` (il y a ${snap.ageSeconds}s)` : '';
    const currencyPrice =
      this.calcCurrency === 'EUR'
        ? snap?.eur
        : this.calcCurrency === 'GBP'
          ? snap?.gbp
          : this.calcCurrency === 'USD'
            ? snap?.usd
            : null;
    const displayPrice =
      status === 'DATA_UNAVAILABLE'
        ? 'DATA UNAVAILABLE'
        : currencyPrice && currencyPrice > 0
          ? `${currencyPrice.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${this.calcCurrency}`
          : this.calcCurrency === 'DZD'
            ? (snap?.usd ? `${snap.usd.toLocaleString('en-US', { maximumFractionDigits: 2 })} USD (saisir taux DZD)` : 'DATA UNAVAILABLE')
            : 'DATA UNAVAILABLE';

    return `
      <div class="rounded-lg border border-emerald-500/30 bg-black/75 p-3 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
        <div class="space-y-0.5 min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="rounded-full border px-2 py-0.5 text-[9px] font-black ${badgeCls}">${label}</span>
            <span class="text-white font-bold text-xs">BTC : ${escapeHtml(displayPrice)}</span>
          </div>
          <div class="text-slate-400 break-words">
            Source : ${escapeHtml(snap?.source ?? 'Aucune')} · MAJ : ${escapeHtml(updatedStr)}${escapeHtml(ageStr)}
          </div>
        </div>
        <button type="button" data-action="refresh-price" ${this.priceLoading ? 'disabled' : ''} class="shrink-0 rounded border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer disabled:opacity-50">
          ${this.priceLoading ? 'MAJ…' : 'ACTUALISER PRIX'}
        </button>
      </div>
    `;
  }

  private renderEngineCircle(connectedCount: number, totalHashrate: number): string {
    const active = connectedCount > 0;
    return `
      <div class="relative flex flex-col items-center justify-center rounded-xl border border-emerald-500/35 bg-gradient-to-b from-[#01140b] to-black/95 p-5 box-border overflow-hidden">
        <div class="relative flex h-44 w-44 items-center justify-center">
          <div class="absolute inset-0 rounded-full ${active ? 'bg-emerald-500/20' : 'bg-[#D4AF37]/8'} blur-2xl"></div>
          <div class="absolute inset-1 rounded-full border-2 ${active ? 'border-emerald-300/70 btc-ring-spin' : 'border-[#D4AF37]/35'}"></div>
          <div class="absolute inset-4 rounded-full border border-dashed ${active ? 'border-emerald-400/60 btc-ring-spin-reverse' : 'border-emerald-500/30'}"></div>
          ${active ? '<div class="absolute inset-1 rounded-full btc-radar-sweep"></div>' : ''}
          <div class="relative z-10 flex h-28 w-28 flex-col items-center justify-center rounded-full border ${active ? 'border-emerald-300 bg-[#021b0f]' : 'border-[#D4AF37]/50 bg-[#070a0f]'} text-center p-2">
            <div class="text-[9px] font-black tracking-[0.16em] ${active ? 'text-emerald-300' : 'text-[#F0D98A]'} uppercase leading-tight">
              ${active ? 'MINING ENGINE ACTIVE' : 'WAITING FOR EXTERNAL MINER'}
            </div>
            <div class="mt-1 text-[9px] font-mono ${active ? 'text-cyan-200' : 'text-slate-400'}">
              ${active ? 'SHA-256 PROCESSING' : 'STANDBY — 0 SIMULATED'}
            </div>
            <div class="mt-1 text-xs font-mono font-bold text-white">
              ${active ? `${totalHashrate.toFixed(1)} TH/s` : 'DATA UNAVAILABLE'}
            </div>
          </div>
        </div>
        <p class="mt-3 max-w-md text-center text-[10px] font-mono text-emerald-100/65">
          Aucun minage n’est exécuté ni simulé sur le téléphone Android. Le calcul SHA-256 réel nécessite un appareil ASIC externe connecté.
        </p>
      </div>
    `;
  }

  private renderFreePoolSection(): string {
    const activeId = this.isAdmin
      ? (this.adminConfig?.connectedPoolId ?? null)
      : (this.clientOverview?.connectedPoolId ?? null);
    const snap = this.poolLive;
    const sampleUser = this.isAdmin && this.adminConfig?.adminPayoutAddress
      ? `${this.adminConfig.adminPayoutAddress}.novexia01`
      : '<VOTRE_ADRESSE_BTC_MAINNET>.novexia01';

    const metric = (label: string, val: string, tone = 'text-slate-100') => `
      <div class="rounded-lg border border-emerald-500/20 bg-black/75 p-2.5 min-w-0">
        <div class="text-[9px] uppercase tracking-wider text-emerald-300/70">${escapeHtml(label)}</div>
        <div class="mt-0.5 text-xs font-mono font-bold ${tone} break-words">${escapeHtml(val)}</div>
      </div>
    `;

    return `
      <div class="rounded-xl border border-emerald-400/50 bg-gradient-to-b from-[#01180d]/95 to-[#05090e] p-4 space-y-3 box-border">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="text-xs font-black tracking-[0.18em] text-emerald-300 uppercase">POOL EN LIGNE GRATUIT RÉEL (LIVE API)</div>
            <div class="text-[10px] font-mono text-slate-300">Pools Bitcoin publics réels sans inscription ni clé API · Zéro simulation</div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <span class="rounded-full border px-2.5 py-0.5 text-[9px] font-bold ${
              snap?.online
                ? 'border-emerald-300 bg-emerald-500/20 text-emerald-200'
                : 'border-amber-400/50 bg-amber-500/15 text-amber-200'
            }">${snap?.online ? `CONNECTÉ · ${escapeHtml(snap.pool.name.toUpperCase())}` : 'NON CONNECTÉ'}</span>
            ${
              activeId
                ? `<button type="button" data-action="refresh-pool" ${this.poolBusy ? 'disabled' : ''} class="rounded border border-emerald-400/60 bg-emerald-500/15 px-2.5 py-1 text-[10px] font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer disabled:opacity-50">${this.poolBusy ? 'ACTUALISATION…' : 'ACTUALISER LIVE'}</button>`
                : ''
            }
          </div>
        </div>

        ${
          snap
            ? `
              <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                ${metric('Statut Stratum TCP', snap.stratumReachable ? `EN LIGNE (${snap.stratumLatencyMs ?? 0} ms)` : 'INJOIGNABLE', snap.stratumReachable ? 'text-emerald-300' : 'text-rose-300')}
                ${metric('Hashrate global pool', snap.poolHashrateLabel ?? 'DATA UNAVAILABLE', 'text-cyan-200')}
                ${metric('Mineurs / Utilisateurs', snap.totalMinersOrUsers !== null ? snap.totalMinersOrUsers.toLocaleString('en-US') : 'DATA UNAVAILABLE', 'text-white')}
                ${metric('Workers globaux', snap.totalWorkers !== null ? snap.totalWorkers.toLocaleString('en-US') : 'DATA UNAVAILABLE', 'text-white')}
                ${metric('Hauteur bloc BTC', snap.blockHeight !== null ? `#${snap.blockHeight.toLocaleString('en-US')}` : (snap.acceptedSharesGlobal ? `${Number(snap.acceptedSharesGlobal).toLocaleString('en-US')} shares` : 'DATA UNAVAILABLE'), 'text-[#F0D98A]')}
                ${metric('Frais pool', snap.pool.feeLabel, 'text-emerald-300')}
              </div>

              ${
                snap.latestBlock
                  ? `<div class="rounded-lg border border-[#D4AF37]/30 bg-black/70 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
                      <span class="text-[#F0D98A]">Dernier bloc trouvé par ce pool : <strong>#${snap.latestBlock.height.toLocaleString('en-US')}</strong> (${escapeHtml(snap.latestBlock.createdAtUtc.slice(0, 10))})</span>
                      <a href="${escapeHtml(snap.latestBlock.explorerUrl)}" target="_blank" rel="noopener noreferrer" class="text-emerald-300 hover:underline">Vérifier sur Blockstream ↗</a>
                    </div>`
                  : ''
              }

              <div class="rounded-lg border border-cyan-500/30 bg-black/80 p-3 space-y-1.5 text-[10px] font-mono">
                <div class="text-cyan-300 font-bold uppercase tracking-wider">Paramètres Stratum V1 réels (pour votre ASIC / Bitaxe / NerdMiner)</div>
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div class="rounded bg-black/70 border border-slate-700/60 p-2 break-all"><span class="text-slate-400">URL Pool :</span><br><strong class="text-emerald-200">${escapeHtml(snap.pool.stratumUrl)}</strong></div>
                  <div class="rounded bg-black/70 border border-slate-700/60 p-2 break-all"><span class="text-slate-400">Username / Worker :</span><br><strong class="text-[#F0D98A]">${escapeHtml(sampleUser)}</strong></div>
                  <div class="rounded bg-black/70 border border-slate-700/60 p-2"><span class="text-slate-400">Mot de passe :</span><br><strong class="text-white">x</strong></div>
                </div>
                <div class="text-slate-400">Site officiel : <a href="${escapeHtml(snap.pool.websiteUrl)}" target="_blank" rel="noopener noreferrer" class="text-emerald-300 hover:underline">${escapeHtml(snap.pool.websiteUrl)}</a> · API live : ${escapeHtml(snap.sourceUrl)}</div>
              </div>

              ${
                this.isAdmin && snap.userStats
                  ? `<div class="rounded-lg border border-[#D4AF37]/35 bg-[#090d11] p-3 space-y-2 text-[10px] font-mono">
                      <div class="text-[#F0D98A] font-bold uppercase">VOS WORKERS PERSONNELS SUR ${escapeHtml(snap.pool.name.toUpperCase())}</div>
                      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        ${metric('Vos workers actifs', String(snap.userStats.activeWorkers), snap.userStats.activeWorkers > 0 ? 'text-emerald-300' : 'text-amber-200')}
                        ${metric('Votre hashrate', snap.userStats.hashrateLabel, 'text-white')}
                        ${metric('Shares acceptées', snap.userStats.acceptedShares ?? '0', 'text-cyan-200')}
                        ${metric('Meilleure difficulté', snap.userStats.bestDifficulty ?? '—', 'text-[#F0D98A]')}
                      </div>
                      <div class="text-slate-400">${escapeHtml(snap.userStats.note)}</div>
                    </div>`
                  : this.isAdmin
                    ? `<div class="text-[10px] font-mono text-amber-200/80">Enregistrez votre adresse Bitcoin Mainnet ci-dessous pour suivre automatiquement vos vrais workers et shares sur ${escapeHtml(snap.pool.name)}.</div>`
                    : ''
              }
            `
            : `<div class="rounded border border-slate-700/60 bg-black/60 p-3 text-[11px] text-slate-300 font-mono">Aucun pool public en ligne sélectionné.</div>`
        }

        ${
          this.isAdmin && this.availablePools.length > 0
            ? `<div class="pt-1 space-y-2">
                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-300">Choisir / changer de pool gratuit :</div>
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  ${this.availablePools
                    .map((p) => {
                      const isCurrent = activeId === p.id;
                      return `<div class="rounded-lg border ${isCurrent ? 'border-emerald-300 bg-emerald-950/35' : 'border-emerald-500/25 bg-black/70'} p-3 flex flex-col justify-between gap-2 text-[10px]">
                        <div class="space-y-1">
                          <div class="flex items-center justify-between gap-1">
                            <span class="font-bold text-white">${escapeHtml(p.name)}</span>
                            <span class="rounded border border-emerald-400/40 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-mono text-emerald-300">${escapeHtml(p.mode)}</span>
                          </div>
                          <div class="text-slate-400">${escapeHtml(p.description)}</div>
                          <div class="font-mono text-[#F0D98A]">Frais : ${escapeHtml(p.feeLabel)}</div>
                          <div class="font-mono text-cyan-200 break-all">${escapeHtml(p.stratumUrl)}</div>
                        </div>
                        <button type="button" data-connect-pool="${escapeHtml(p.id)}" ${this.poolBusy || isCurrent ? 'disabled' : ''} class="w-full rounded border ${isCurrent ? 'border-emerald-300/60 bg-emerald-500/25 text-emerald-100' : 'border-emerald-400/60 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/30'} py-1.5 text-[10px] font-bold cursor-pointer disabled:opacity-70">
                          ${isCurrent ? '✓ POOL ACTIF' : 'CONNECTER'}
                        </button>
                      </div>`;
                    })
                    .join('')}
                </div>
                ${
                  activeId
                    ? `<button type="button" data-connect-pool="none" ${this.poolBusy ? 'disabled' : ''} class="rounded border border-rose-400/40 bg-rose-500/10 px-3 py-1 text-[10px] font-bold text-rose-200 hover:bg-rose-500/20 cursor-pointer">DÉCONNECTER LE POOL</button>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>
    `;
  }

  private renderPoolMonitor(connectedCount: number, minPayout: number | null): string {
    const us = this.poolLive?.userStats ?? null;
    const activeWorkers = us ? us.activeWorkers : connectedCount;
    const cell = (label: string, val: string, tone = 'text-slate-200') => `
      <div class="rounded-lg border border-emerald-500/20 bg-black/75 p-2.5">
        <div class="text-[9px] uppercase tracking-wider text-emerald-300/70">${escapeHtml(label)}</div>
        <div class="mt-0.5 text-xs font-mono font-bold ${tone} break-words">${escapeHtml(val)}</div>
      </div>
    `;
    return `
      <div class="rounded-xl border border-emerald-500/35 bg-black/70 p-4 space-y-3 box-border">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs font-black tracking-[0.18em] text-[#F0D98A] uppercase">MINING POOL MONITOR (ASIC PERSONNEL)</div>
          <span class="rounded-full border px-2 py-0.5 text-[9px] font-bold ${
            activeWorkers > 0 ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300' : 'border-amber-400/50 bg-amber-500/15 text-amber-200'
          }">${activeWorkers > 0 ? `${activeWorkers} WORKER ACTIF` : 'WAITING FOR EXTERNAL MINER'}</span>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          ${cell('Hashrate actuel', us && us.activeWorkers > 0 ? us.hashrateLabel : 'DATA UNAVAILABLE', us && us.activeWorkers > 0 ? 'text-emerald-300' : 'text-amber-200/80')}
          ${cell('Hashrate pool global', this.poolLive?.poolHashrateLabel ?? 'DATA UNAVAILABLE', this.poolLive?.poolHashrateLabel ? 'text-cyan-200' : 'text-amber-200/80')}
          ${cell('Shares acceptées', us?.acceptedShares ?? 'DATA UNAVAILABLE', us?.acceptedShares ? 'text-emerald-300' : 'text-amber-200/80')}
          ${cell('Shares rejetées', 'DATA UNAVAILABLE', 'text-amber-200/80')}
          ${cell('Workers actifs', String(activeWorkers), activeWorkers > 0 ? 'text-emerald-300' : 'text-slate-300')}
          ${cell('Température ASIC', 'DATA UNAVAILABLE', 'text-amber-200/80')}
          ${cell('Consommation (W)', 'DATA UNAVAILABLE', 'text-amber-200/80')}
          ${cell('Revenus estimés', 'DATA UNAVAILABLE', 'text-amber-200/80')}
          ${cell('Paiements confirmés', 'DATA UNAVAILABLE', 'text-amber-200/80')}
          ${cell('Seuil min. paiement', minPayout !== null ? `${minPayout} BTC` : 'DATA UNAVAILABLE', minPayout !== null ? 'text-emerald-300' : 'text-amber-200/80')}
        </div>
        <p class="text-[10px] text-slate-400 font-mono">
          Les statistiques globales du pool proviennent de l’API publique live. Vos métriques personnelles (hashrate ASIC, température, revenus) affichent <strong>DATA UNAVAILABLE</strong> tant qu’aucun mineur physique n’envoie de shares.
        </p>
      </div>
    `;
  }

  private renderProfitabilityCard(): string {
    const tabBtn = (id: 'asic' | 'smartphone' | 'rewards', label: string) => `
      <button type="button" data-profit-mode="${id}" class="rounded-lg px-3 py-1.5 text-[10px] font-black tracking-wider border transition cursor-pointer ${
        this.profitMode === id
          ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F0D98A]'
          : 'border-emerald-500/25 bg-black/60 text-slate-300 hover:border-emerald-400/60 hover:text-emerald-200'
      }">${label}</button>
    `;

    let bodyHtml = '';

    if (this.profitMode === 'smartphone') {
      bodyHtml = `
        <div class="rounded-xl border border-amber-400/50 bg-amber-950/25 p-4 space-y-3 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="font-black tracking-[0.14em] text-amber-200 uppercase">SMARTPHONE MODE — RÉALITÉ MATÉRIELLE</div>
            <span class="rounded border border-rose-400/50 bg-rose-500/15 px-2 py-0.5 text-[9px] font-bold text-rose-200">NON RENTABLE</span>
          </div>
          <p class="text-slate-200 leading-relaxed">
            Un smartphone Android <strong>ne produit pas de revenus Bitcoin significatifs par minage direct</strong>. Le réseau Bitcoin repose sur des ASICs spécialisés SHA-256 développant des centaines de TH/s, soit plusieurs milliards de fois plus de puissance qu’un processeur mobile.
          </p>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[10px] font-mono">
            <div class="rounded border border-slate-700/70 bg-black/75 p-2.5">
              <div class="text-slate-400">Hashrate téléphone</div>
              <div class="mt-0.5 text-amber-200 font-bold">DATA UNAVAILABLE (0 simulé)</div>
            </div>
            <div class="rounded border border-slate-700/70 bg-black/75 p-2.5">
              <div class="text-slate-400">Revenus minage mobile</div>
              <div class="mt-0.5 text-rose-300 font-bold">≈ 0 BTC (NON VIABLE)</div>
            </div>
            <div class="rounded border border-slate-700/70 bg-black/75 p-2.5">
              <div class="text-slate-400">Risque matériel</div>
              <div class="mt-0.5 text-amber-200 font-bold">Surchauffe & usure batterie</div>
            </div>
          </div>
          <div class="flex flex-wrap gap-2 pt-1">
            <button type="button" data-profit-mode="asic" class="rounded border border-emerald-400/60 bg-emerald-500/15 px-3 py-1.5 text-[10px] font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer">→ Passer en mode ASIC MINING</button>
            <button type="button" data-profit-mode="rewards" class="rounded border border-[#D4AF37]/60 bg-[#D4AF37]/15 px-3 py-1.5 text-[10px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer">→ Voir FREE BTC REWARDS</button>
          </div>
        </div>
      `;
    } else if (this.profitMode === 'rewards') {
      const es = this.earnSummary;
      bodyHtml = `
        <div class="rounded-xl border border-emerald-500/35 bg-black/70 p-4 space-y-3 text-[10px] font-mono">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-xs font-black tracking-[0.14em] text-emerald-300 uppercase">FREE BTC REWARDS — SANS DÉPÔT INITIAL</div>
              <div class="text-slate-400">Suivi strict des récompenses externes réellement reçues on-chain (zéro bot, zéro faux gain).</div>
            </div>
            <button type="button" data-action="refresh-earn" ${this.earnLoading ? 'disabled' : ''} class="rounded border border-emerald-400/60 bg-emerald-500/15 px-2.5 py-1 text-[10px] font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer disabled:opacity-50">
              ${this.earnLoading ? 'CHARGEMENT…' : 'ACTUALISER SUIVI'}
            </button>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div class="rounded border border-emerald-500/20 bg-black/80 p-2.5">
              <div class="text-slate-400">Sources réelles actives</div>
              <div class="mt-0.5 text-emerald-300 font-bold text-xs">${es ? es.enabledSourcesCount : 'DATA UNAVAILABLE'}</div>
            </div>
            <div class="rounded border border-emerald-500/20 bg-black/80 p-2.5">
              <div class="text-slate-400">Reçu confirmé on-chain</div>
              <div class="mt-0.5 text-[#F0D98A] font-bold text-xs">${es?.confirmedReceivedBtc ? `${escapeHtml(es.confirmedReceivedBtc)} BTC` : 'DATA UNAVAILABLE'}</div>
            </div>
            <div class="rounded border border-emerald-500/20 bg-black/80 p-2.5">
              <div class="text-slate-400">En attente mempool</div>
              <div class="mt-0.5 text-cyan-200 font-bold text-xs">${es?.mempoolPendingSats !== null && es?.mempoolPendingSats !== undefined ? `${escapeHtml(es.mempoolPendingSats)} sats` : 'DATA UNAVAILABLE'}</div>
            </div>
            <div class="rounded border border-emerald-500/20 bg-black/80 p-2.5">
              <div class="text-slate-400">Déclaré (non confirmé)</div>
              <div class="mt-0.5 text-amber-200 font-bold text-xs">${es?.declaredPendingClaimsSats !== null && es?.declaredPendingClaimsSats !== undefined ? `${escapeHtml(es.declaredPendingClaimsSats)} sats` : 'DATA UNAVAILABLE'}</div>
            </div>
          </div>
          <div class="text-slate-400">${escapeHtml(es?.note ?? 'Cliquez sur « ACTUALISER SUIVI » pour vérifier les paiements confirmés on-chain.')}</div>
        </div>
      `;
    } else {
      const r = computeAsicProfitability({
        hashrateThs: this.calcHashrateThs,
        efficiencyJth: this.calcEfficiencyJth,
        powerWatts: this.calcPowerWatts,
        kwhPrice: this.calcKwhPrice,
        currency: this.calcCurrency,
        customFxPerUsd: this.calcCustomFxPerUsd,
        poolFeePct: this.calcPoolFeePct,
        poolBtcPerThDay: this.calcPoolBtcPerThDay,
        btcPriceUsd: this.btcPriceSnap?.usd ?? this.btcUsdPrice,
        btcPriceEur: this.btcPriceSnap?.eur ?? null,
        btcPriceGbp: this.btcPriceSnap?.gbp ?? null,
        btcPriceStatus: this.btcPriceSnap?.status ?? 'DATA_UNAVAILABLE',
      });

      const realPaidText = this.isAdmin && this.walletSnap
        ? `${this.walletSnap.totalReceivedBtc} BTC (on-chain confirmé)`
        : 'DATA UNAVAILABLE';

      bodyHtml = `
        <div class="space-y-3">
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
            <label class="block">
              <span class="text-[9px] uppercase text-slate-400">Hashrate réel (TH/s)</span>
              <input type="number" step="0.1" min="0" data-calc="hashrate" value="${escapeHtml(this.calcHashrateThs)}" placeholder="ex: 200" class="mt-0.5 w-full box-border rounded border border-emerald-500/35 bg-black/80 px-2 py-1.5 font-mono text-xs text-white" />
            </label>
            <label class="block">
              <span class="text-[9px] uppercase text-slate-400">Efficacité (J/TH)</span>
              <input type="number" step="0.1" min="0" data-calc="eff" value="${escapeHtml(this.calcEfficiencyJth)}" placeholder="ex: 17.5" class="mt-0.5 w-full box-border rounded border border-emerald-500/35 bg-black/80 px-2 py-1.5 font-mono text-xs text-white" />
            </label>
            <label class="block">
              <span class="text-[9px] uppercase text-slate-400">Puissance (Watts)</span>
              <input type="number" step="1" min="0" data-calc="watts" value="${escapeHtml(this.calcPowerWatts)}" placeholder="auto = TH/s × J/TH" class="mt-0.5 w-full box-border rounded border border-emerald-500/35 bg-black/80 px-2 py-1.5 font-mono text-xs text-white" />
            </label>
            <label class="block">
              <span class="text-[9px] uppercase text-slate-400">Prix kWh (${escapeHtml(this.calcCurrency)})</span>
              <input type="number" step="0.01" min="0" data-calc="kwh" value="${escapeHtml(this.calcKwhPrice)}" class="mt-0.5 w-full box-border rounded border border-emerald-500/35 bg-black/80 px-2 py-1.5 font-mono text-xs text-white" />
            </label>
            <label class="block">
              <span class="text-[9px] uppercase text-slate-400">Devise</span>
              <select data-calc="currency" class="mt-0.5 w-full box-border rounded border border-emerald-500/35 bg-black/80 px-2 py-1.5 font-mono text-xs text-white">
                ${(['USD', 'EUR', 'GBP', 'DZD'] as const).map((c) => `<option value="${c}" ${this.calcCurrency === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </label>
            <label class="block">
              <span class="text-[9px] uppercase text-slate-400">Frais pool (%)</span>
              <input type="number" step="0.1" min="0" max="25" data-calc="fee" value="${escapeHtml(this.calcPoolFeePct)}" class="mt-0.5 w-full box-border rounded border border-emerald-500/35 bg-black/80 px-2 py-1.5 font-mono text-xs text-white" />
            </label>
            <label class="block">
              <span class="text-[9px] uppercase text-slate-400">Rendement pool (BTC/TH/j)</span>
              <input type="number" step="0.00000001" min="0" data-calc="yield" value="${escapeHtml(this.calcPoolBtcPerThDay)}" placeholder="fourni par pool" class="mt-0.5 w-full box-border rounded border border-emerald-500/35 bg-black/80 px-2 py-1.5 font-mono text-xs text-white" />
            </label>
            ${
              this.calcCurrency === 'DZD'
                ? `<label class="block">
                    <span class="text-[9px] uppercase text-amber-200">Taux DZD / 1 USD</span>
                    <input type="number" step="0.1" min="0" data-calc="fx" value="${escapeHtml(this.calcCustomFxPerUsd)}" placeholder="taux réel" class="mt-0.5 w-full box-border rounded border border-amber-400/50 bg-black/80 px-2 py-1.5 font-mono text-xs text-white" />
                  </label>`
                : `<div class="rounded border border-emerald-500/20 bg-black/60 p-2 flex flex-col justify-center">
                    <span class="text-[9px] uppercase text-slate-400">Puissance effective</span>
                    <span class="font-mono text-xs font-bold text-white">${r.effectiveWatts !== null ? `${r.effectiveWatts.toFixed(0)} W` : 'DATA UNAVAILABLE'}</span>
                  </div>`
            }
          </div>

          ${r.validationErrors.map((e) => `<div class="rounded border border-rose-500/50 bg-rose-950/35 px-3 py-1.5 text-[10px] font-mono text-rose-200">✕ ${escapeHtml(e)}</div>`).join('')}
          ${r.validationWarnings.map((w) => `<div class="rounded border border-amber-400/50 bg-amber-950/30 px-3 py-1.5 text-[10px] font-mono text-amber-200">⚠ ${escapeHtml(w)}</div>`).join('')}
          ${r.autoDerivedNote ? `<div class="rounded border border-cyan-500/35 bg-cyan-950/25 px-3 py-1.5 text-[10px] font-mono text-cyan-200">ℹ ${escapeHtml(r.autoDerivedNote)}</div>` : ''}

          <div class="space-y-2">
            <div class="text-[9px] font-bold uppercase tracking-wider text-amber-200">ESTIMATIONS CALCULÉES — NON GARANTI</div>
            <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-[10px] font-mono">
              <div class="rounded bg-black/75 border border-slate-700/60 p-2">
                <div class="text-slate-400">Conso. / jour</div>
                <div class="mt-0.5 text-white font-bold">${r.dailyKwh !== null ? `${r.dailyKwh.toFixed(2)} kWh` : 'DATA UNAVAILABLE'}</div>
              </div>
              <div class="rounded bg-black/75 border border-slate-700/60 p-2">
                <div class="text-slate-400">Coût élec. / j</div>
                <div class="mt-0.5 text-rose-300 font-bold">${r.dailyPowerCost !== null ? `${r.dailyPowerCost.toFixed(2)} ${escapeHtml(this.calcCurrency)}` : 'DATA UNAVAILABLE'}</div>
              </div>
              <div class="rounded bg-black/75 border border-slate-700/60 p-2">
                <div class="text-slate-400">Revenu brut / j</div>
                <div class="mt-0.5 text-emerald-300 font-bold">${r.validRevenue && r.grossFiatDay !== null ? `${r.grossFiatDay.toFixed(2)} ${escapeHtml(this.calcCurrency)}` : 'DATA UNAVAILABLE'}</div>
              </div>
              <div class="rounded bg-black/75 border border-slate-700/60 p-2">
                <div class="text-slate-400">Frais pool / j</div>
                <div class="mt-0.5 text-amber-200 font-bold">${r.validRevenue && r.feeFiatDay !== null ? `${r.feeFiatDay.toFixed(2)} ${escapeHtml(this.calcCurrency)}` : 'DATA UNAVAILABLE'}</div>
              </div>
              <div class="rounded bg-black/75 border border-slate-700/60 p-2">
                <div class="text-slate-400">Net estimé / j</div>
                <div class="mt-0.5 font-bold ${(r.netFiatDay ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${r.validRevenue && r.netFiatDay !== null ? `${r.netFiatDay.toFixed(2)} ${escapeHtml(this.calcCurrency)}` : 'DATA UNAVAILABLE'}</div>
              </div>
              <div class="rounded bg-black/75 border border-slate-700/60 p-2">
                <div class="text-slate-400">Net est. 30 jours</div>
                <div class="mt-0.5 font-bold ${(r.netFiat30d ?? 0) >= 0 ? 'text-[#F0D98A]' : 'text-rose-300'}">${r.validRevenue && r.netFiat30d !== null ? `${r.netFiat30d.toFixed(2)} ${escapeHtml(this.calcCurrency)}` : 'DATA UNAVAILABLE'}</div>
              </div>
            </div>
            ${r.revenueUnavailableReason ? `<div class="text-[10px] font-mono text-slate-400">ℹ Revenus non calculés : ${escapeHtml(r.revenueUnavailableReason)}</div>` : ''}
          </div>

          <div class="rounded-lg border border-emerald-500/35 bg-[#03130c] p-3 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
            <div>
              <div class="text-emerald-300 font-bold uppercase tracking-wider">PAIEMENTS RÉELLEMENT REÇUS (DISTINCT DES ESTIMATIONS)</div>
              <div class="text-slate-400">Basé uniquement sur les transactions confirmées Blockstream / Mempool de votre adresse Bitcoin Mainnet.</div>
            </div>
            <div class="text-xs font-bold text-white">${escapeHtml(realPaidText)}</div>
          </div>
        </div>
      `;
    }

    return `
      <div class="rounded-xl border border-[#D4AF37]/35 bg-[#06090f]/95 p-4 space-y-3 box-border">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs font-black tracking-[0.18em] text-[#F0D98A] uppercase">BTC MINING PROFITABILITY</div>
          <span class="rounded border border-amber-400/50 bg-amber-500/10 px-2 py-0.5 text-[9px] font-bold text-amber-200">ESTIMATION — NON GARANTI</span>
        </div>

        ${this.getPriceBadgeHtml()}

        <div class="flex flex-wrap gap-2">
          ${tabBtn('asic', '1. ASIC MINING')}
          ${tabBtn('smartphone', '2. SMARTPHONE MODE')}
          ${tabBtn('rewards', '3. FREE BTC REWARDS')}
        </div>

        ${bodyHtml}
      </div>
    `;
  }

  private renderAdminSections(): string {
    const cfg = this.adminConfig!;
    return `
      <!-- ADMIN BTC PAYOUT WALLET -->
      <div class="rounded-xl border border-[#D4AF37]/45 bg-[#0a0c10] p-4 space-y-3 box-border">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="text-xs font-black tracking-[0.18em] text-[#F0D98A] uppercase">ADMIN BTC PAYOUT WALLET</div>
            <div class="text-[10px] text-slate-400">Strictement réservé à l’administrateur — jamais visible ni modifiable par les clients.</div>
          </div>
          <span class="rounded border border-emerald-400/40 bg-emerald-500/10 px-2 py-0.5 text-[9px] font-bold text-emerald-300">MAINNET ONLY</span>
        </div>

        <label class="block space-y-1">
          <span class="text-[10px] font-bold uppercase text-emerald-300">MY BITCOIN MAINNET PAYOUT ADDRESS</span>
          <input type="text" data-role="wallet-input" value="${escapeHtml(this.walletInput)}" ${cfg.adminPayoutAddress && !this.editingWallet ? 'readonly' : ''} placeholder="bc1q... · 1... · 3... · bc1p... (jamais de clé privée ni seed phrase)" class="w-full max-w-full box-border rounded border border-[#D4AF37]/40 bg-black/90 px-3 py-2 font-mono text-xs text-white" />
        </label>

        ${
          cfg.adminPayoutAddress
            ? `<div class="rounded border border-emerald-500/35 bg-emerald-950/25 p-2.5 text-[10px] font-mono text-emerald-200 break-all">
                Adresse enregistrée (${escapeHtml(cfg.adminPayoutAddressType ?? 'Mainnet')}) : <strong>${escapeHtml(cfg.adminPayoutAddress)}</strong>
              </div>`
            : `<div class="text-[10px] font-mono text-amber-200/80">Aucune adresse publique Bitcoin Mainnet enregistrée.</div>`
        }

        <div class="flex flex-wrap gap-2">
          <button type="button" data-action="save-wallet" class="rounded border border-emerald-300/70 bg-emerald-500/20 px-3 py-1.5 text-[10px] font-bold text-emerald-100 hover:bg-emerald-500/30 cursor-pointer">SAVE WALLET</button>
          <button type="button" data-action="verify-wallet" class="rounded border border-cyan-400/60 bg-cyan-500/15 px-3 py-1.5 text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer">VERIFY ADDRESS</button>
          <button type="button" data-action="change-wallet" class="rounded border border-[#D4AF37]/60 bg-[#D4AF37]/15 px-3 py-1.5 text-[10px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer">CHANGE ADDRESS</button>
          <button type="button" data-action="delete-wallet" class="rounded border border-rose-400/60 bg-rose-500/15 px-3 py-1.5 text-[10px] font-bold text-rose-200 hover:bg-rose-500/25 cursor-pointer">DELETE ADDRESS</button>
        </div>
      </div>

      <!-- MY BTC WALLET MONITOR -->
      <div class="rounded-xl border border-emerald-500/35 bg-black/75 p-4 space-y-3 box-border">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="text-xs font-black tracking-[0.18em] text-emerald-300 uppercase">MY BTC WALLET MONITOR</div>
            <div class="text-[10px] text-slate-400">Surveillance publique Blockstream + Mempool.space (le solde total n’est jamais confondu avec les récompenses du pool).</div>
          </div>
          <button type="button" data-action="refresh-wallet" ${!cfg.adminPayoutAddress || this.walletLoading ? 'disabled' : ''} class="rounded border border-emerald-400/60 bg-emerald-500/15 px-3 py-1.5 text-[10px] font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer disabled:opacity-50">
            ${this.walletLoading ? 'CHARGEMENT…' : 'ACTUALISER BLOCKCHAIN'}
          </button>
        </div>

        ${
          this.walletSnap
            ? `<div class="space-y-2 text-[10px] font-mono">
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div class="rounded bg-black/80 border border-emerald-500/20 p-2"><div class="text-slate-400">Solde confirmé</div><div class="text-emerald-300 font-bold text-xs">${escapeHtml(this.walletSnap.confirmedBalanceBtc)} BTC</div></div>
                  <div class="rounded bg-black/80 border border-emerald-500/20 p-2"><div class="text-slate-400">Non confirmé</div><div class="text-cyan-200 font-bold text-xs">${escapeHtml(this.walletSnap.unconfirmedBalanceBtc)} BTC</div></div>
                  <div class="rounded bg-black/80 border border-emerald-500/20 p-2"><div class="text-slate-400">Total reçu</div><div class="text-white font-bold">${escapeHtml(this.walletSnap.totalReceivedBtc)} BTC</div></div>
                  <div class="rounded bg-black/80 border border-emerald-500/20 p-2"><div class="text-slate-400">Total dépensé</div><div class="text-white font-bold">${escapeHtml(this.walletSnap.totalSpentBtc)} BTC</div></div>
                </div>
                <div class="text-slate-400">Dernière réception : ${this.walletSnap.lastIncomingUtc ? escapeHtml(this.walletSnap.lastIncomingUtc.slice(0, 19).replace('T', ' ') + ' UTC') : 'Aucune'} · Sources : ${escapeHtml(this.walletSnap.sources.join(' + '))}</div>
                <div class="max-h-36 overflow-y-auto space-y-1">
                  ${this.walletSnap.recentTransactions
                    .slice(0, 8)
                    .map(
                      (tx) => `<div class="flex items-center justify-between gap-2 rounded bg-black/70 px-2 py-1 border border-emerald-500/15 min-w-0">
                        <a href="${escapeHtml(tx.explorerUrl)}" target="_blank" rel="noopener noreferrer" class="text-emerald-300 hover:underline truncate">${escapeHtml(tx.txid.slice(0, 16))}…</a>
                        <span class="shrink-0 text-white">${escapeHtml(tx.netBtc)} BTC</span>
                      </div>`,
                    )
                    .join('')}
                </div>
              </div>`
            : `<div class="text-[11px] text-slate-400 font-mono">Cliquez sur « ACTUALISER BLOCKCHAIN » après avoir enregistré votre adresse publique Mainnet.</div>`
        }
      </div>

      <!-- EXTERNAL ASIC MINER CONNECTION -->
      <div class="rounded-xl border border-emerald-500/35 bg-black/75 p-4 space-y-3 box-border">
        <div>
          <div class="text-xs font-black tracking-[0.18em] text-emerald-300 uppercase">EXTERNAL ASIC MINER CONNECTION</div>
          <p class="text-[10px] text-slate-400">Exemple documenté : <code class="text-emerald-200">stratum+tcp://btc.f2pool.com:3333</code> (vérifiez toujours la documentation officielle de votre pool avant utilisation).</p>
        </div>

        <form data-role="add-miner-form" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
          <input name="minerName" required placeholder="Miner Name (ex: Antminer #1)" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
          <input name="minerModel" placeholder="Miner Model (ex: S19 Pro)" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
          <input name="minerIpAddress" placeholder="Miner IP Address (LAN)" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white font-mono box-border" />
          <input name="hashrateThs" type="number" step="0.1" placeholder="Hashrate (TH/s)" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white font-mono box-border" />
          <input name="miningAlgorithm" value="SHA-256" placeholder="Algorithm" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white font-mono box-border" />
          <input name="poolProvider" placeholder="Pool Provider (ex: F2Pool)" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white box-border" />
          <input name="poolServerUrl" placeholder="stratum+tcp://host:port" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white font-mono box-border" />
          <input name="workerName" placeholder="Worker Name" class="rounded border border-emerald-500/35 bg-black/85 px-2.5 py-1.5 text-white font-mono box-border" />
          <button type="submit" class="sm:col-span-2 lg:col-span-4 rounded border border-emerald-300/70 bg-emerald-500/20 py-2 text-[11px] font-bold text-emerald-100 hover:bg-emerald-500/30 cursor-pointer">+ AJOUTER UN ASIC EXTERNE</button>
        </form>

        <div class="space-y-2">
          ${
            cfg.miners.length === 0
              ? `<div class="rounded border border-slate-700/60 bg-black/60 p-3 text-center text-[11px] text-slate-400">Aucun appareil ASIC configuré. État : WAITING FOR EXTERNAL MINER.</div>`
              : cfg.miners
                  .map(
                    (m) => `<div class="rounded-lg border border-emerald-500/25 bg-black/80 p-3 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
                      <div class="min-w-0 space-y-0.5">
                        <div class="text-xs font-bold text-emerald-200">${escapeHtml(m.minerName)} ${m.minerModel ? `· ${escapeHtml(m.minerModel)}` : ''}</div>
                        <div class="text-slate-300 break-all">${escapeHtml(m.miningAlgorithm)} · ${escapeHtml(m.poolProvider || 'Pool')} · ${escapeHtml(m.poolServerUrl || 'Non renseigné')}</div>
                        <div class="text-slate-400">Worker : ${escapeHtml(m.workerName || '—')} · Hashrate : ${m.hashrateThs !== null ? `${m.hashrateThs} TH/s` : 'N/A'} · Statut : <strong class="${m.connectionStatus === 'REACHABLE' ? 'text-emerald-300' : m.connectionStatus === 'UNREACHABLE' ? 'text-rose-300' : 'text-amber-300'}">${escapeHtml(m.connectionStatus)}</strong></div>
                        ${m.lastError ? `<div class="text-rose-300">${escapeHtml(m.lastError)}</div>` : ''}
                      </div>
                      <div class="flex gap-1.5 shrink-0">
                        <button type="button" data-probe="${escapeHtml(m.id)}" ${this.provingId === m.id ? 'disabled' : ''} class="rounded border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer">${this.provingId === m.id ? 'TEST…' : 'TESTER POOL'}</button>
                        <button type="button" data-del-miner="${escapeHtml(m.id)}" class="rounded border border-rose-400/50 bg-rose-500/15 px-2.5 py-1 text-[10px] font-bold text-rose-200 hover:bg-rose-500/25 cursor-pointer">SUPPRIMER</button>
                      </div>
                    </div>`,
                  )
                  .join('')
          }
        </div>
      </div>
    `;
  }

  private render(): void {
    if (this.disposed) return;
    if (this.loading) {
      this.host.innerHTML = `<div class="p-6 text-xs font-mono text-emerald-300">Chargement de NOVEXIA BTC MINING CENTER…</div>`;
      return;
    }

    const connectedCount = this.isAdmin
      ? (this.adminConfig?.miners.filter((m) => m.connectionStatus === 'REACHABLE').length ?? 0)
      : (this.clientOverview?.connectedMinerCount ?? 0);
    const totalHashrate = this.isAdmin
      ? (this.adminConfig?.miners
          .filter((m) => m.connectionStatus === 'REACHABLE')
          .reduce((a, m) => a + (m.hashrateThs ?? 0), 0) ?? 0)
      : (this.clientOverview?.totalConfiguredHashrateThs ?? 0);
    const minPayout = this.isAdmin
      ? (this.adminConfig?.minPayoutBtc ?? null)
      : (this.clientOverview?.minPayoutBtc ?? null);

    this.host.innerHTML = `
      <div class="w-full max-w-6xl mx-auto box-border p-3 sm:p-5 space-y-4 overflow-x-hidden">
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D4AF37]/40 bg-gradient-to-r from-[#02120b] via-[#06090f] to-[#02120b] p-4 box-border">
          <div class="min-w-0">
            <div class="text-sm sm:text-base font-black tracking-[0.18em] text-[#F0D98A] uppercase">NOVEXIA BTC MINING CENTER</div>
            <div class="text-[10px] font-mono text-emerald-200/70">Monitoring réel ASIC / Pools · Zéro minage simulé sur mobile</div>
          </div>
          ${
            this.onClose
              ? `<button type="button" data-action="close-panel" class="rounded border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-3 py-1.5 text-[10px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer">← GOLD AI SIGNALS</button>`
              : ''
          }
        </div>

        ${this.errorMsg ? `<div class="rounded-lg border border-rose-500/50 bg-rose-950/40 p-3 text-xs text-rose-200">${escapeHtml(this.errorMsg)}</div>` : ''}
        ${this.statusMsg ? `<div class="rounded-lg border border-emerald-500/50 bg-emerald-950/40 p-3 text-xs text-emerald-200">${escapeHtml(this.statusMsg)}</div>` : ''}

        ${this.renderEngineCircle(connectedCount, totalHashrate)}
        ${this.renderFreePoolSection()}
        <div data-role="mobile-miner-host"></div>
        ${this.renderPoolMonitor(connectedCount, minPayout)}
        ${this.renderProfitabilityCard()}
        ${this.isAdmin && this.adminConfig ? this.renderAdminSections() : ''}
      </div>
    `;

    this.mobileMinerDash?.dispose();
    const mmHost = this.host.querySelector('[data-role="mobile-miner-host"]') as HTMLElement | null;
    if (mmHost) {
      this.mobileMinerDash = new MobileMinerDashboard(mmHost, { isAdmin: this.isAdmin });
    }

    this.host.querySelector('[data-action="close-panel"]')?.addEventListener('click', () => this.onClose?.());
    this.host.querySelector('[data-action="refresh-price"]')?.addEventListener('click', () => void this.refreshBtcPrice());
    this.host.querySelector('[data-action="refresh-earn"]')?.addEventListener('click', () => void this.loadEarnSummary());
    this.host.querySelectorAll('[data-profit-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn as HTMLElement).dataset.profitMode as 'asic' | 'smartphone' | 'rewards';
        if (!mode || this.profitMode === mode) return;
        this.profitMode = mode;
        if (mode === 'rewards' && !this.earnSummary) {
          void this.loadEarnSummary();
          return;
        }
        this.render();
      });
    });
    this.host.querySelector('[data-action="refresh-pool"]')?.addEventListener('click', () => void this.refreshLivePool());
    this.host.querySelectorAll('[data-connect-pool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).dataset.connectPool ?? '';
        void this.selectFreePool(id === 'none' ? null : id);
      });
    });

    // Profitability live inputs (preserve focus & caret during re-render)
    const bindCalc = (sel: string, setter: (v: string) => void) => {
      this.host.querySelector(sel)?.addEventListener('input', (e) => {
        const el = e.target as HTMLInputElement | HTMLSelectElement;
        const caret = 'selectionStart' in el ? el.selectionStart : null;
        setter(el.value);
        this.render();
        const next = this.host.querySelector(sel) as HTMLInputElement | HTMLSelectElement | null;
        if (next) {
          next.focus();
          if (caret !== null && 'setSelectionRange' in next && next.type !== 'number') {
            try { next.setSelectionRange(caret, caret); } catch { /* ignore */ }
          }
        }
      });
    };
    bindCalc('[data-calc="hashrate"]', (v) => (this.calcHashrateThs = v));
    bindCalc('[data-calc="eff"]', (v) => (this.calcEfficiencyJth = v));
    bindCalc('[data-calc="watts"]', (v) => (this.calcPowerWatts = v));
    bindCalc('[data-calc="kwh"]', (v) => (this.calcKwhPrice = v));
    bindCalc('[data-calc="currency"]', (v) => {
      this.calcCurrency = (v === 'EUR' || v === 'GBP' || v === 'DZD' ? v : 'USD');
    });
    bindCalc('[data-calc="fx"]', (v) => (this.calcCustomFxPerUsd = v));
    bindCalc('[data-calc="fee"]', (v) => (this.calcPoolFeePct = v));
    bindCalc('[data-calc="yield"]', (v) => (this.calcPoolBtcPerThDay = v));

    if (!this.isAdmin) return;

    this.host.querySelector('[data-role="wallet-input"]')?.addEventListener('input', (e) => {
      this.walletInput = (e.target as HTMLInputElement).value;
    });

    const saveWallet = async () => {
      this.errorMsg = '';
      this.statusMsg = '';
      try {
        const res = await fetch('/api/btc-mining/admin/wallet', {
          method: 'PUT',
          credentials: 'include',
          headers: getAuthHeaders(),
          body: JSON.stringify({ address: this.walletInput }),
        });
        const data = (await res.json().catch(() => ({}))) as { config?: MiningAdminConfig; message?: string };
        if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
        this.adminConfig = data.config ?? this.adminConfig;
        this.editingWallet = false;
        this.statusMsg = 'Adresse Bitcoin Mainnet vérifiée et enregistrée.';
      } catch (err) {
        this.errorMsg = err instanceof Error ? err.message : 'Adresse invalide.';
      }
      this.render();
    };

    this.host.querySelector('[data-action="save-wallet"]')?.addEventListener('click', () => void saveWallet());
    this.host.querySelector('[data-action="verify-wallet"]')?.addEventListener('click', () => void saveWallet());
    this.host.querySelector('[data-action="change-wallet"]')?.addEventListener('click', () => {
      this.editingWallet = true;
      this.statusMsg = 'Modification activée — saisissez votre nouvelle adresse puis cliquez sur SAVE WALLET.';
      this.render();
    });
    this.host.querySelector('[data-action="delete-wallet"]')?.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/btc-mining/admin/wallet', {
          method: 'DELETE',
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as { config?: MiningAdminConfig };
        this.adminConfig = data.config ?? this.adminConfig;
        this.walletInput = '';
        this.walletSnap = null;
        this.editingWallet = true;
        this.statusMsg = 'Adresse de paiement supprimée.';
      } catch (err) {
        this.errorMsg = err instanceof Error ? err.message : 'Erreur suppression.';
      }
      this.render();
    });
    this.host.querySelector('[data-action="refresh-wallet"]')?.addEventListener('click', () => void this.refreshWalletMonitor());

    this.host.querySelector('[data-role="add-miner-form"]')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target as HTMLFormElement);
      const payload = Object.fromEntries(fd.entries());
      try {
        const res = await fetch('/api/btc-mining/admin/miners', {
          method: 'POST',
          credentials: 'include',
          headers: getAuthHeaders(),
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => ({}))) as { config?: MiningAdminConfig; message?: string };
        if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
        this.adminConfig = data.config ?? this.adminConfig;
        this.statusMsg = 'Appareil ASIC ajouté (statut non vérifié tant que le pool n’est pas testé).';
      } catch (err) {
        this.errorMsg = err instanceof Error ? err.message : 'Erreur ajout ASIC.';
      }
      this.render();
    });

    this.host.querySelectorAll('[data-probe]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = (btn as HTMLElement).dataset.probe!;
        this.provingId = id;
        this.render();
        try {
          const res = await fetch(`/api/btc-mining/admin/miners/${encodeURIComponent(id)}/probe`, {
            method: 'POST',
            credentials: 'include',
            headers: getAuthHeaders(),
          });
          const data = (await res.json().catch(() => ({}))) as { ok?: boolean; note?: string; error?: string };
          this.statusMsg = data.ok ? data.note || 'Pool joignable.' : '';
          if (!data.ok) this.errorMsg = data.error || 'Serveur pool injoignable.';
          await this.load();
        } finally {
          this.provingId = null;
          if (!this.disposed) this.render();
        }
      });
    });

    this.host.querySelectorAll('[data-del-miner]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = (btn as HTMLElement).dataset.delMiner!;
        const res = await fetch(`/api/btc-mining/admin/miners/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as { config?: MiningAdminConfig };
        if (data.config) this.adminConfig = data.config;
        this.render();
      });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.mobileMinerDash?.dispose();
    this.mobileMinerDash = null;
    this.host.innerHTML = '';
  }
}
