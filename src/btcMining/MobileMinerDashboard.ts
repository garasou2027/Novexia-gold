import { escapeHtml } from '../btcRecovery/BTCScanHistory.ts';

interface MobileMinerView {
  pairingConfigured: boolean;
  tokenCreatedAtUtc?: string | null;
  stopRequested?: boolean;
  poolEndpoint: {
    url: string;
    mode: 'SOLO';
    password: 'x';
    usernameTemplate: string;
  };
  settings: {
    threads: number;
    dutyCyclePct: number;
    maxSessionSec: number;
    maxBatteryTempC: number;
    minBatteryPct: number;
    autoStopOnThermalSevere: boolean;
    allowAutoStartOnBoot: false;
    workerName: string;
  };
  online: boolean;
  engineState: 'RUNNING' | 'PAUSED' | 'ENGINE OFFLINE' | 'STOPPED_SAFETY';
  telemetry: {
    stratumState: string;
    hashrateHps: number | null;
    hashesDone: number;
    sharesSubmitted: number;
    sharesAccepted: number;
    sharesRejected: number;
    batteryTempC: number | null;
    batteryPct: number | null;
    thermalStatus: string;
    cpuLoadPct: number | null;
    threads: number;
    dutyCyclePct: number;
    sessionSeconds: number;
    stopReason: string | null;
    receivedAtUtc: string;
  } | null;
  benchmarkReference: {
    arch: string;
    compiler: string;
    fipsSha256AbcPassed: boolean;
    genesisBlock0Passed: boolean;
    genesisBlockHash: string;
    genesisNonceFound: number;
    stopFlagImmediatePassed: boolean;
    hashesMeasured: number;
    elapsedSeconds: number;
    hashrateHps: number;
    androidArm64BinaryCompiled: boolean;
    note: string;
  };
}

interface TlsProbeResult {
  ok: boolean;
  host: string;
  port: number;
  tlsProtocol: string | null;
  certAuthorized: boolean;
  extranonce1Hex: string | null;
  extranonce2Size: number | null;
  latencyMs: number;
  error: string | null;
  checkedAtUtc: string;
}

function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const t = localStorage.getItem('novexia_session_token');
    if (t) h.Authorization = `Bearer ${t}`;
  } catch {
    // Ignore
  }
  return h;
}

export class MobileMinerDashboard {
  private readonly host: HTMLElement;
  private readonly isAdmin: boolean;
  private disposed = false;
  private view: MobileMinerView | null = null;
  private busy = false;
  private msg = '';
  private err = '';
  private freshToken: string | null = null;
  private tlsProbe: TlsProbeResult | null = null;
  private pollTimer: number | null = null;

  constructor(host: HTMLElement, options: { isAdmin: boolean }) {
    this.host = host;
    this.isAdmin = options.isAdmin;
    void this.load();
    this.pollTimer = window.setInterval(() => {
      if (!this.disposed && !this.busy) void this.load(true);
    }, 8000);
  }

  private async load(silent = false): Promise<void> {
    if (!silent) {
      this.busy = true;
      this.render();
    }
    try {
      const res = await fetch('/api/btc-mining/mobile-miner/status', {
        credentials: 'include',
        headers: authHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as MobileMinerView & { message?: string };
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
      this.view = data;
    } catch (e) {
      if (!silent) this.err = e instanceof Error ? e.message : 'Erreur chargement Mobile Miner.';
    } finally {
      if (!silent) this.busy = false;
      if (!this.disposed) this.render();
    }
  }

  private async postAction(url: string, method: 'POST' | 'DELETE' | 'PUT', body?: unknown, onDone?: (d: Record<string, unknown>) => void): Promise<void> {
    this.busy = true;
    this.err = '';
    this.msg = '';
    this.render();
    try {
      const res = await fetch(url, {
        method,
        credentials: 'include',
        headers: authHeaders(),
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(String(data.message || `HTTP ${res.status}`));
      onDone?.(data);
    } catch (e) {
      this.err = e instanceof Error ? e.message : 'Erreur action Mobile Miner.';
    } finally {
      this.busy = false;
      if (!this.disposed) this.render();
    }
  }

  private render(): void {
    if (this.disposed) return;
    const v = this.view;
    if (!v) {
      this.host.innerHTML = `<div class="rounded-xl border border-emerald-500/30 bg-black/70 p-4 text-[11px] font-mono text-emerald-300">Chargement de NOVEXIA BTC MOBILE MINER…</div>`;
      return;
    }

    const t = v.telemetry;
    const stateCls =
      v.engineState === 'RUNNING'
        ? 'border-emerald-300 bg-emerald-500/20 text-emerald-200'
        : v.engineState === 'STOPPED_SAFETY'
          ? 'border-amber-400 bg-amber-500/20 text-amber-200'
          : 'border-slate-500/60 bg-slate-800/60 text-slate-200';

    const metric = (label: string, val: string, tone = 'text-white') => `
      <div class="rounded-lg border border-emerald-500/20 bg-black/80 p-2.5 min-w-0">
        <div class="text-[9px] uppercase tracking-wider text-emerald-300/70">${escapeHtml(label)}</div>
        <div class="mt-0.5 text-xs font-mono font-bold ${tone} break-words">${escapeHtml(val)}</div>
      </div>
    `;

    const br = v.benchmarkReference;

    this.host.innerHTML = `
      <div class="rounded-xl border border-cyan-500/40 bg-gradient-to-b from-[#041016]/95 to-[#05080d] p-4 space-y-3 box-border">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="text-xs font-black tracking-[0.18em] text-cyan-200 uppercase">NOVEXIA BTC MOBILE MINER (EXPÉRIMENTAL ARM64)</div>
            <div class="text-[10px] font-mono text-slate-300">Compagnon natif Kotlin + C++17 NDK · Stratum V1 TLS · Zéro simulation</div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <span class="rounded-full border px-2.5 py-0.5 text-[9px] font-black ${stateCls}">${escapeHtml(v.engineState)}</span>
            <button type="button" data-mm="refresh" ${this.busy ? 'disabled' : ''} class="rounded border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer">ACTUALISER</button>
          </div>
        </div>

        <div class="rounded-lg border border-amber-400/45 bg-amber-950/25 px-3 py-2 text-[10px] font-mono text-amber-100">
          <strong>Statut binaire Android :</strong> ${escapeHtml(br.note)} Aucun minage ni gain garanti sur smartphone.
        </div>

        ${this.err ? `<div class="rounded border border-rose-500/50 bg-rose-950/40 px-3 py-2 text-[10px] font-mono text-rose-200">${escapeHtml(this.err)}</div>` : ''}
        ${this.msg ? `<div class="rounded border border-emerald-500/50 bg-emerald-950/40 px-3 py-2 text-[10px] font-mono text-emerald-200">${escapeHtml(this.msg)}</div>` : ''}

        <!-- 10 REAL MEASURED TELEMETRY METRICS -->
        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          ${metric('Hashrate (H/s)', t && t.hashrateHps !== null ? `${t.hashrateHps.toFixed(0)} H/s` : 'ENGINE OFFLINE', t ? 'text-emerald-300' : 'text-slate-400')}
          ${metric('Hashes effectués', t ? t.hashesDone.toLocaleString('en-US') : '0', 'text-white')}
          ${metric('Shares soumises', t ? String(t.sharesSubmitted) : '0', 'text-cyan-200')}
          ${metric('Shares acceptées', t ? String(t.sharesAccepted) : '0', 'text-emerald-300')}
          ${metric('Shares rejetées', t ? String(t.sharesRejected) : '0', t && t.sharesRejected > 0 ? 'text-rose-300' : 'text-slate-300')}
          ${metric('Connexion Stratum TLS', t ? t.stratumState : 'DISCONNECTED', t?.stratumState === 'STRATUM_AUTHORIZED' ? 'text-emerald-300' : 'text-amber-200')}
          ${metric('Température batterie', t?.batteryTempC !== null && t?.batteryTempC !== undefined ? `${t.batteryTempC.toFixed(1)} °C` : 'DATA UNAVAILABLE', 'text-amber-200')}
          ${metric('Charge CPU', t?.cpuLoadPct !== null && t?.cpuLoadPct !== undefined ? `${t.cpuLoadPct.toFixed(0)}%` : 'DATA UNAVAILABLE', 'text-white')}
          ${metric('Batterie', t?.batteryPct !== null && t?.batteryPct !== undefined ? `${t.batteryPct}%` : 'DATA UNAVAILABLE', 'text-white')}
          ${metric('Durée de session', t ? `${t.sessionSeconds}s` : '0s', 'text-[#F0D98A]')}
        </div>
        ${t?.stopReason ? `<div class="rounded border border-amber-400/40 bg-black/75 px-3 py-1.5 text-[10px] font-mono text-amber-200">Dernière raison d’arrêt : ${escapeHtml(t.stopReason)}</div>` : ''}

        <!-- OFFICIAL PUBLIC POOL TLS STRATUM CONFIG -->
        <div class="rounded-lg border border-emerald-500/30 bg-black/75 p-3 space-y-2 text-[10px] font-mono">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-emerald-300 font-bold uppercase tracking-wider">Configuration officielle Public Pool SOLO (Stratum V1 TLS)</div>
            ${
              this.isAdmin
                ? `<button type="button" data-mm="tls-probe" ${this.busy ? 'disabled' : ''} class="rounded border border-emerald-400/60 bg-emerald-500/15 px-2.5 py-1 text-[10px] font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer">TESTER HANDSHAKE TLS</button>`
                : ''
            }
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div class="rounded bg-black/70 border border-slate-700/60 p-2 break-all"><span class="text-slate-400">URL TLS :</span> <strong class="text-emerald-200">${escapeHtml(v.poolEndpoint.url)}</strong></div>
            <div class="rounded bg-black/70 border border-slate-700/60 p-2 break-all"><span class="text-slate-400">Username :</span> <strong class="text-[#F0D98A]">${escapeHtml(v.poolEndpoint.usernameTemplate)}</strong></div>
            <div class="rounded bg-black/70 border border-slate-700/60 p-2"><span class="text-slate-400">Password :</span> <strong class="text-white">x</strong></div>
          </div>
          ${
            this.tlsProbe
              ? `<div class="rounded border ${this.tlsProbe.ok ? 'border-emerald-400/50 bg-emerald-950/30 text-emerald-200' : 'border-rose-400/50 bg-rose-950/30 text-rose-200'} p-2">
                  ${
                    this.tlsProbe.ok
                      ? `✓ Handshake ${escapeHtml(this.tlsProbe.tlsProtocol ?? 'TLS')} OK (certificat vérifié=${this.tlsProbe.certAuthorized}, ${this.tlsProbe.latencyMs}ms) · extranonce1=${escapeHtml(this.tlsProbe.extranonce1Hex ?? '—')} · extranonce2_size=${this.tlsProbe.extranonce2Size ?? '—'} (distinct des stats HTTP publiques).`
                      : `✕ Échec TLS Stratum : ${escapeHtml(this.tlsProbe.error ?? 'inconnu')}`
                  }
                </div>`
              : ''
          }
        </div>

        <!-- VERIFIED OFFLINE C++17 SHA-256d REFERENCE BENCHMARK -->
        <div class="rounded-lg border border-slate-700/70 bg-black/70 p-3 space-y-1 text-[10px] font-mono">
          <div class="text-[#F0D98A] font-bold uppercase tracking-wider">Validation cryptographique hors ligne (C++17 SHA-256d)</div>
          <div class="text-slate-300">FIPS SHA-256("abc") : <strong class="text-emerald-300">${br.fipsSha256AbcPassed ? 'PASS' : 'FAIL'}</strong> · Genesis Block #0 : <strong class="text-emerald-300">${br.genesisBlock0Passed ? 'PASS' : 'FAIL'}</strong> (nonce <code>${br.genesisNonceFound}</code>) · Arrêt immédiat : <strong class="text-emerald-300">${br.stopFlagImmediatePassed ? 'PASS' : 'FAIL'}</strong></div>
          <div class="text-slate-400">Benchmark hôte (<em>${escapeHtml(br.arch)}</em>) : <strong>${br.hashrateHps.toLocaleString('en-US')} H/s</strong> (${br.hashesMeasured.toLocaleString('en-US')} hashes en ${br.elapsedSeconds.toFixed(2)}s).</div>
        </div>

        ${
          this.isAdmin
            ? `
              <!-- ADMIN SAFETY & PAIRING CONTROLS -->
              <div class="rounded-lg border border-[#D4AF37]/35 bg-[#090c11] p-3 space-y-3 text-[10px] font-mono">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="text-[#F0D98A] font-bold uppercase tracking-wider">Contrôles CPU, Sécurité & Appairage Android</div>
                  <div class="flex flex-wrap gap-1.5">
                    <span class="rounded border border-emerald-400/40 bg-emerald-500/10 px-2 py-0.5 text-[9px] text-emerald-300">Thermal sévère : VERROUILLÉ ACTIF</span>
                    <span class="rounded border border-rose-400/40 bg-rose-500/10 px-2 py-0.5 text-[9px] text-rose-200">Auto-start boot : INTERDIT</span>
                  </div>
                </div>

                <form data-mm="settings-form" class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  <label class="block"><span class="text-[9px] text-slate-400">Cœurs (1–2)</span><input type="number" name="threads" min="1" max="2" value="${v.settings.threads}" class="mt-0.5 w-full rounded border border-cyan-500/35 bg-black/85 px-2 py-1 text-white" /></label>
                  <label class="block"><span class="text-[9px] text-slate-400">Duty cycle (%)</span><input type="number" name="dutyCyclePct" min="10" max="70" value="${v.settings.dutyCyclePct}" class="mt-0.5 w-full rounded border border-cyan-500/35 bg-black/85 px-2 py-1 text-white" /></label>
                  <label class="block"><span class="text-[9px] text-slate-400">Session max (s)</span><input type="number" name="maxSessionSec" min="30" max="1800" value="${v.settings.maxSessionSec}" class="mt-0.5 w-full rounded border border-cyan-500/35 bg-black/85 px-2 py-1 text-white" /></label>
                  <label class="block"><span class="text-[9px] text-slate-400">Seuil temp (°C)</span><input type="number" step="0.5" name="maxBatteryTempC" min="34" max="44" value="${v.settings.maxBatteryTempC}" class="mt-0.5 w-full rounded border border-cyan-500/35 bg-black/85 px-2 py-1 text-white" /></label>
                  <label class="block"><span class="text-[9px] text-slate-400">Batterie min (%)</span><input type="number" name="minBatteryPct" min="15" max="80" value="${v.settings.minBatteryPct}" class="mt-0.5 w-full rounded border border-cyan-500/35 bg-black/85 px-2 py-1 text-white" /></label>
                  <label class="block"><span class="text-[9px] text-slate-400">Worker</span><input type="text" name="workerName" value="${escapeHtml(v.settings.workerName)}" class="mt-0.5 w-full rounded border border-cyan-500/35 bg-black/85 px-2 py-1 text-white" /></label>
                  <button type="submit" ${this.busy ? 'disabled' : ''} class="col-span-2 sm:col-span-3 lg:col-span-6 rounded border border-[#D4AF37]/60 bg-[#D4AF37]/15 py-1.5 text-[10px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer">ENREGISTRER LIMITES DE SÉCURITÉ</button>
                </form>

                ${
                  this.freshToken
                    ? `<div class="rounded border border-emerald-400/60 bg-emerald-950/40 p-2.5 text-emerald-100 break-all">
                        <strong>Jeton compagnon (affiché une seule fois) :</strong><br><code>${escapeHtml(this.freshToken)}</code>
                      </div>`
                    : ''
                }

                <div class="flex flex-wrap gap-2">
                  <button type="button" data-mm="gen-token" ${this.busy ? 'disabled' : ''} class="rounded border border-emerald-400/60 bg-emerald-500/15 px-3 py-1.5 font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer">${v.pairingConfigured ? 'RÉGÉNÉRER JETON ANDROID' : 'GÉNÉRER JETON ANDROID'}</button>
                  ${v.pairingConfigured ? `<button type="button" data-mm="rev-token" ${this.busy ? 'disabled' : ''} class="rounded border border-amber-400/60 bg-amber-500/15 px-3 py-1.5 font-bold text-amber-200 hover:bg-amber-500/25 cursor-pointer">RÉVOQUER JETON</button>` : ''}
                  <button type="button" data-mm="stop" ${this.busy ? 'disabled' : ''} class="rounded border border-rose-500/70 bg-rose-600/25 px-3 py-1.5 font-bold text-rose-100 hover:bg-rose-600/40 cursor-pointer">■ STOP IMMÉDIAT</button>
                </div>
              </div>
            `
            : ''
        }
      </div>
    `;

    this.host.querySelector('[data-mm="refresh"]')?.addEventListener('click', () => void this.load());
    if (!this.isAdmin) return;

    this.host.querySelector('[data-mm="tls-probe"]')?.addEventListener('click', () => {
      void (async () => {
        this.busy = true;
        this.err = '';
        this.msg = '';
        this.render();
        try {
          const res = await fetch('/api/btc-mining/admin/mobile-miner/tls-probe', {
            credentials: 'include',
            headers: authHeaders(),
          });
          const data = (await res.json().catch(() => ({}))) as TlsProbeResult;
          this.tlsProbe = data;
        } catch (e) {
          this.err = e instanceof Error ? e.message : 'Erreur sonde TLS.';
        } finally {
          this.busy = false;
          if (!this.disposed) this.render();
        }
      })();
    });

    this.host.querySelector('[data-mm="gen-token"]')?.addEventListener('click', () => {
      void this.postAction('/api/btc-mining/admin/mobile-miner/token', 'POST', undefined, (d) => {
        this.freshToken = String(d.token ?? '');
        this.msg = 'Nouveau jeton d’appairage généré (copiez-le maintenant).';
        void this.load(true);
      });
    });

    this.host.querySelector('[data-mm="rev-token"]')?.addEventListener('click', () => {
      void this.postAction('/api/btc-mining/admin/mobile-miner/token', 'DELETE', undefined, (d) => {
        this.freshToken = null;
        if (d.view) this.view = d.view as MobileMinerView;
        this.msg = 'Jeton révoqué — engine passé ENGINE OFFLINE.';
      });
    });

    this.host.querySelector('[data-mm="stop"]')?.addEventListener('click', () => {
      void this.postAction('/api/btc-mining/admin/mobile-miner/stop', 'POST', undefined, (d) => {
        if (d.view) this.view = d.view as MobileMinerView;
        this.msg = 'Signal STOP immédiat envoyé au compagnon Android.';
      });
    });

    this.host.querySelector('[data-mm="settings-form"]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target as HTMLFormElement);
      const body = {
        threads: Number(fd.get('threads')),
        dutyCyclePct: Number(fd.get('dutyCyclePct')),
        maxSessionSec: Number(fd.get('maxSessionSec')),
        maxBatteryTempC: Number(fd.get('maxBatteryTempC')),
        minBatteryPct: Number(fd.get('minBatteryPct')),
        workerName: String(fd.get('workerName') ?? ''),
      };
      void this.postAction('/api/btc-mining/admin/mobile-miner/settings', 'PUT', body, (d) => {
        if (d.view) this.view = d.view as MobileMinerView;
        this.msg = 'Limites de sécurité enregistrées.';
      });
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.host.innerHTML = '';
  }
}
