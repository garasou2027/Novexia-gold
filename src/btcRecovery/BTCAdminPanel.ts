import { BlockchainAPIService, type BtcAdminConfigResponse } from './BlockchainAPIService.ts';
import { escapeHtml } from './BTCScanHistory.ts';

export class BTCAdminPanel {
  static mount(container: HTMLElement): () => void {
    let disposed = false;
    let loading = true;
    let saving = false;
    let testing = false;
    let errorMsg = '';
    let statusMsg = '';
    let state: BtcAdminConfigResponse | null = null;

    const load = async () => {
      loading = true;
      errorMsg = '';
      render();
      try {
        state = await BlockchainAPIService.getAdminConfig();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Impossible de charger la configuration BTC.';
      } finally {
        loading = false;
        if (!disposed) render();
      }
    };

    const renderToggle = (
      id: string,
      label: string,
      desc: string,
      checked: boolean,
    ) => `
      <div class="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/25 bg-slate-950/60 p-3">
        <div>
          <div class="text-xs font-bold text-slate-100">${escapeHtml(label)}</div>
          <div class="text-[11px] text-slate-400">${escapeHtml(desc)}</div>
        </div>
        <button type="button" data-toggle="${id}" class="shrink-0 rounded-full px-3 py-1 text-[10px] font-bold tracking-wider border cursor-pointer transition ${
          checked
            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
            : 'border-rose-400/50 bg-rose-500/15 text-rose-300'
        }">${checked ? 'ACTIF' : 'DÉSACTIVÉ'}</button>
      </div>
    `;

    const render = () => {
      if (disposed) return;
      if (loading && !state) {
        container.innerHTML = `<div class="p-4 text-xs text-slate-400">Chargement de BTC RECOVERY CONTROL CENTER…</div>`;
        return;
      }

      const cfg = state?.config;
      const stats = state?.stats;
      const bs = stats?.apiHealth.blockstream;
      const mp = stats?.apiHealth.mempool;

      container.innerHTML = `
        <div class="space-y-4 rounded-xl border border-emerald-500/35 bg-slate-950/80 p-4">
          <div class="flex flex-wrap items-start justify-between gap-3 border-b border-emerald-500/20 pb-3">
            <div>
              <div class="text-xs font-black tracking-[0.2em] text-emerald-300 uppercase">BTC RECOVERY CONTROL CENTER</div>
              <p class="mt-0.5 text-[11px] text-slate-400">Contrôle autonome du module CRYPTOSCAN BTC RECOVERY AI (séparé du moteur XAUUSD).</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" data-action="test-apis" ${testing ? 'disabled' : ''} class="rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer disabled:opacity-50">
                ${testing ? 'TEST EN COURS…' : 'TESTER LES APIS BTC'}
              </button>
              <button type="button" data-action="refresh" class="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-[11px] font-bold text-slate-200 hover:bg-slate-700 cursor-pointer">
                ACTUALISER
              </button>
            </div>
          </div>

          ${errorMsg ? `<div class="rounded-lg border border-rose-500/40 bg-rose-950/40 p-2.5 text-xs text-rose-200">${escapeHtml(errorMsg)}</div>` : ''}
          ${statusMsg ? `<div class="rounded-lg border border-emerald-500/40 bg-emerald-950/40 p-2.5 text-xs text-emerald-200">${escapeHtml(statusMsg)}</div>` : ''}

          ${
            cfg && stats
              ? `
                <!-- KPI Stats -->
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div class="rounded-lg border border-slate-700/70 bg-slate-900/70 p-2.5">
                    <div class="text-[10px] uppercase text-slate-400">Scans BTC</div>
                    <div class="mt-0.5 text-lg font-black text-emerald-300 font-mono">${stats.totalScans}</div>
                  </div>
                  <div class="rounded-lg border border-slate-700/70 bg-slate-900/70 p-2.5">
                    <div class="text-[10px] uppercase text-slate-400">Requêtes Gemini AI</div>
                    <div class="mt-0.5 text-lg font-black text-cyan-300 font-mono">${stats.totalAiQueries}</div>
                  </div>
                  <div class="rounded-lg border border-slate-700/70 bg-slate-900/70 p-2.5">
                    <div class="text-[10px] uppercase text-slate-400">Erreurs API</div>
                    <div class="mt-0.5 text-lg font-black ${stats.apiErrors > 0 ? 'text-rose-300' : 'text-emerald-300'} font-mono">${stats.apiErrors}</div>
                  </div>
                  <div class="rounded-lg border border-slate-700/70 bg-slate-900/70 p-2.5">
                    <div class="text-[10px] uppercase text-slate-400">Gemini Server Key</div>
                    <div class="mt-0.5 text-xs font-bold ${state?.geminiConfigured ? 'text-emerald-300' : 'text-amber-300'}">${state?.geminiConfigured ? 'CONFIGURÉE' : 'NON CONFIGURÉE'}</div>
                  </div>
                </div>

                <!-- Toggles -->
                <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  ${renderToggle('moduleEnabled', 'Module BTC Recovery AI', 'Active ou masque complètement le module BTC.', cfg.moduleEnabled)}
                  ${renderToggle('scannerEnabled', 'Scanner Blockchain', 'Autorise les scans Blockstream / Mempool.', cfg.scannerEnabled)}
                  ${renderToggle('recoveryAssistantEnabled', 'Assistant IA & Gemini', 'Active l’assistant IA de récupération.', cfg.recoveryAssistantEnabled)}
                  ${renderToggle('clientAccessEnabled', 'Accès clients', 'Autorise les utilisateurs non-admin à utiliser le scanner.', cfg.clientAccessEnabled)}
                </div>

                <!-- Rate Limits -->
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end rounded-lg border border-slate-700/60 bg-slate-900/50 p-3">
                  <div>
                    <label class="block text-[10px] font-bold uppercase text-slate-400 mb-1">Limite req / min (par IP)</label>
                    <input type="number" min="2" max="120" data-role="rate-limit" value="${cfg.rateLimitPerMinute}" class="w-full rounded border border-slate-600 bg-black/70 px-2.5 py-1.5 text-xs text-slate-100 font-mono" />
                  </div>
                  <div>
                    <label class="block text-[10px] font-bold uppercase text-slate-400 mb-1">Pages TX max (pagination)</label>
                    <input type="number" min="1" max="10" data-role="max-pages" value="${cfg.maxPaginationPages}" class="w-full rounded border border-slate-600 bg-black/70 px-2.5 py-1.5 text-xs text-slate-100 font-mono" />
                  </div>
                  <button type="button" data-action="save-limits" ${saving ? 'disabled' : ''} class="rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-3 py-1.5 text-xs font-bold text-emerald-200 hover:bg-emerald-500/30 cursor-pointer disabled:opacity-50">
                    ${saving ? 'ENREGISTREMENT…' : 'ENREGISTRER LIMITES'}
                  </button>
                </div>

                <!-- API Health -->
                <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div class="rounded-lg border border-slate-700/70 bg-slate-900/60 p-3 text-[11px] font-mono">
                    <div class="font-bold text-slate-200">Blockstream Esplora (Primaire)</div>
                    ${
                      bs
                        ? `<div class="mt-1 ${bs.ok ? 'text-emerald-300' : 'text-rose-300'}">${bs.ok ? `ONLINE · Bloc #${bs.blockHeight} · ${bs.latencyMs}ms` : `OFFLINE · ${escapeHtml(bs.error ?? 'erreur')}`}</div>`
                        : `<div class="mt-1 text-slate-400">Non testée</div>`
                    }
                  </div>
                  <div class="rounded-lg border border-slate-700/70 bg-slate-900/60 p-3 text-[11px] font-mono">
                    <div class="font-bold text-slate-200">Mempool.space (Secondaire)</div>
                    ${
                      mp
                        ? `<div class="mt-1 ${mp.ok ? 'text-emerald-300' : 'text-rose-300'}">${mp.ok ? `ONLINE · Bloc #${mp.blockHeight} · ${mp.latencyMs}ms` : `OFFLINE · ${escapeHtml(mp.error ?? 'erreur')}`}</div>`
                        : `<div class="mt-1 text-slate-400">Non testée</div>`
                    }
                  </div>
                </div>

                <!-- Recent Errors -->
                <div class="rounded-lg border border-slate-700/60 bg-slate-900/50 p-3 space-y-2">
                  <div class="flex items-center justify-between gap-2">
                    <div class="text-[11px] font-bold uppercase text-slate-300">Journal récent des erreurs API (${stats.recentErrors.length})</div>
                    <button type="button" data-action="reset-stats" class="text-[10px] font-bold text-rose-300 hover:text-rose-200 cursor-pointer">Réinitialiser compteurs</button>
                  </div>
                  ${
                    stats.recentErrors.length === 0
                      ? `<div class="text-[11px] text-slate-500">Aucune erreur enregistrée.</div>`
                      : `<div class="max-h-40 overflow-y-auto space-y-1 font-mono text-[10px]">
                          ${stats.recentErrors
                            .map(
                              (e) => `<div class="rounded bg-black/50 px-2 py-1 text-rose-200/90">[${escapeHtml(e.atUtc.slice(0, 19))}] <strong>${escapeHtml(e.provider)}</strong>: ${escapeHtml(e.message)}</div>`,
                            )
                            .join('')}
                        </div>`
                  }
                </div>
              `
              : ''
          }
        </div>
      `;

      container.querySelector('[data-action="refresh"]')?.addEventListener('click', () => void load());
      container.querySelector('[data-action="test-apis"]')?.addEventListener('click', async () => {
        testing = true;
        statusMsg = '';
        errorMsg = '';
        render();
        try {
          const res = await BlockchainAPIService.testAdminApis();
          if (state) state.stats = res.stats;
          statusMsg = `Test terminé — Blockstream: ${res.blockstream.ok ? 'OK' : 'KO'}, Mempool: ${res.mempool.ok ? 'OK' : 'KO'}.`;
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Erreur test APIs.';
        } finally {
          testing = false;
          render();
        }
      });

      container.querySelectorAll('[data-toggle]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!state) return;
          const key = (btn as HTMLElement).dataset.toggle as
            | 'moduleEnabled'
            | 'scannerEnabled'
            | 'recoveryAssistantEnabled'
            | 'clientAccessEnabled';
          saving = true;
          errorMsg = '';
          statusMsg = '';
          render();
          try {
            const res = await BlockchainAPIService.updateAdminConfig({
              [key]: !state.config[key],
            });
            state.config = res.config;
            state.stats = res.stats;
            statusMsg = 'Paramètre mis à jour.';
            window.dispatchEvent(new CustomEvent('novexia:btc-config-changed'));
          } catch (err) {
            errorMsg = err instanceof Error ? err.message : 'Erreur mise à jour.';
          } finally {
            saving = false;
            render();
          }
        });
      });

      container.querySelector('[data-action="save-limits"]')?.addEventListener('click', async () => {
        if (!state) return;
        const rlInput = container.querySelector('[data-role="rate-limit"]') as HTMLInputElement | null;
        const pgInput = container.querySelector('[data-role="max-pages"]') as HTMLInputElement | null;
        saving = true;
        errorMsg = '';
        statusMsg = '';
        render();
        try {
          const res = await BlockchainAPIService.updateAdminConfig({
            rateLimitPerMinute: Number(rlInput?.value ?? state.config.rateLimitPerMinute),
            maxPaginationPages: Number(pgInput?.value ?? state.config.maxPaginationPages),
          });
          state.config = res.config;
          state.stats = res.stats;
          statusMsg = 'Limites de débit et pagination enregistrées.';
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Erreur enregistrement.';
        } finally {
          saving = false;
          render();
        }
      });

      container.querySelector('[data-action="reset-stats"]')?.addEventListener('click', async () => {
        try {
          const res = await BlockchainAPIService.resetAdminStats();
          if (state) state.stats = res.stats;
          statusMsg = 'Compteurs réinitialisés.';
          render();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Erreur réinitialisation.';
          render();
        }
      });
    };

    void load();
    return () => {
      disposed = true;
    };
  }
}
