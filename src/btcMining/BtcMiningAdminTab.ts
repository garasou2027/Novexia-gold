import { escapeHtml } from '../btcRecovery/BTCScanHistory.ts';
import { BtcMiningCenter } from './BtcMiningCenter.ts';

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

export class BtcMiningAdminTab {
  static mount(container: HTMLElement): () => void {
    let disposed = false;
    let center: BtcMiningCenter | null = null;
    let cfg: {
      moduleEnabled: boolean;
      clientAccessEnabled: boolean;
      notificationsEnabled: boolean;
      apiErrors: Array<{ atUtc: string; source: string; message: string }>;
    } | null = null;
    let msg = '';

    const load = async () => {
      try {
        const res = await fetch('/api/btc-mining/admin/config', {
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        const data = (await res.json().catch(() => ({}))) as { config?: typeof cfg };
        if (res.ok && data.config) cfg = data.config;
      } catch {
        // Handled by inner center
      }
      if (!disposed) render();
    };

    const toggle = async (key: 'moduleEnabled' | 'clientAccessEnabled' | 'notificationsEnabled') => {
      if (!cfg) return;
      const res = await fetch('/api/btc-mining/admin/settings', {
        method: 'PUT',
        credentials: 'include',
        headers: getAuthHeaders(),
        body: JSON.stringify({ [key]: !cfg[key] }),
      });
      const data = (await res.json().catch(() => ({}))) as { config?: typeof cfg };
      if (res.ok && data.config) {
        cfg = data.config;
        msg = 'Paramètre mis à jour.';
        window.dispatchEvent(new CustomEvent('novexia:btc-config-changed'));
      }
      render();
    };

    const render = () => {
      if (disposed) return;
      center?.dispose();
      const row = (id: string, title: string, desc: string, on: boolean) => `
        <div class="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-black/60 p-3">
          <div><div class="text-xs font-bold text-slate-100">${title}</div><div class="text-[11px] text-slate-400">${desc}</div></div>
          <button type="button" data-mtoggle="${id}" class="shrink-0 rounded-full px-3 py-1 text-[10px] font-bold border cursor-pointer ${on ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300' : 'border-rose-400/50 bg-rose-500/15 text-rose-300'}">${on ? 'ACTIF' : 'DÉSACTIVÉ'}</button>
        </div>
      `;

      container.innerHTML = `
        <div class="space-y-4">
          <div class="rounded-xl border border-[#D4AF37]/40 bg-slate-950/90 p-4 space-y-3">
            <div class="text-xs font-black tracking-[0.2em] text-[#F0D98A] uppercase">NOVEXIA MINING ADMIN CENTER</div>
            ${msg ? `<div class="rounded border border-emerald-500/40 bg-emerald-950/40 p-2 text-xs text-emerald-200">${escapeHtml(msg)}</div>` : ''}
            ${
              cfg
                ? `<div class="grid grid-cols-1 md:grid-cols-3 gap-2">
                    ${row('moduleEnabled', 'Module Mining Center', 'Active ou masque le module.', cfg.moduleEnabled)}
                    ${row('clientAccessEnabled', 'Accès clients', 'L’adresse admin reste toujours masquée.', cfg.clientAccessEnabled)}
                    ${row('notificationsEnabled', 'Notifications erreurs', 'Journalise les alertes API / pool.', cfg.notificationsEnabled)}
                  </div>
                  ${
                    cfg.apiErrors.length > 0
                      ? `<div class="rounded border border-rose-500/30 bg-black/60 p-2.5 text-[10px] font-mono max-h-28 overflow-y-auto space-y-1">
                          ${cfg.apiErrors.slice(0, 8).map((e) => `<div class="text-rose-200">[${escapeHtml(e.atUtc.slice(0, 19))}] <strong>${escapeHtml(e.source)}</strong>: ${escapeHtml(e.message)}</div>`).join('')}
                        </div>`
                      : ''
                  }`
                : ''
            }
          </div>
          <div data-role="mining-center-host"></div>
        </div>
      `;

      container.querySelectorAll('[data-mtoggle]').forEach((b) => {
        b.addEventListener('click', () => {
          void toggle((b as HTMLElement).dataset.mtoggle as 'moduleEnabled' | 'clientAccessEnabled' | 'notificationsEnabled');
        });
      });

      const host = container.querySelector('[data-role="mining-center-host"]') as HTMLElement | null;
      if (host) {
        center = new BtcMiningCenter(host, { isAdmin: true });
      }
    };

    void load();
    return () => {
      disposed = true;
      center?.dispose();
    };
  }
}
