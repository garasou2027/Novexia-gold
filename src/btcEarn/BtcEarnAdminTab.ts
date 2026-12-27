import { escapeHtml } from '../btcRecovery/BTCScanHistory.ts';
import { BtcEarnCenter } from './BtcEarnCenter.ts';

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

export class BtcEarnAdminTab {
  static mount(container: HTMLElement): () => void {
    let disposed = false;
    let center: BtcEarnCenter | null = null;
    let cfg: {
      moduleEnabled: boolean;
      clientAccessEnabled: boolean;
      apiErrors: Array<{ atUtc: string; source: string; message: string }>;
    } | null = null;
    let msg = '';

    const load = async () => {
      try {
        const res = await fetch('/api/btc-earn/admin/config', {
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

    const toggle = async (key: 'moduleEnabled' | 'clientAccessEnabled') => {
      if (!cfg) return;
      const res = await fetch('/api/btc-earn/admin/settings', {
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
          <button type="button" data-etoggle="${id}" class="shrink-0 rounded-full px-3 py-1 text-[10px] font-bold border cursor-pointer ${on ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300' : 'border-rose-400/50 bg-rose-500/15 text-rose-300'}">${on ? 'ACTIF' : 'DÉSACTIVÉ'}</button>
        </div>
      `;

      container.innerHTML = `
        <div class="space-y-4">
          <div class="rounded-xl border border-emerald-400/40 bg-slate-950/90 p-4 space-y-3">
            <div class="text-xs font-black tracking-[0.2em] text-emerald-300 uppercase">BTC EARN ADMIN CONTROL</div>
            ${msg ? `<div class="rounded border border-emerald-500/40 bg-emerald-950/40 p-2 text-xs text-emerald-200">${escapeHtml(msg)}</div>` : ''}
            ${
              cfg
                ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                    ${row('moduleEnabled', 'Module BTC Earn', 'Active ou masque le module.', cfg.moduleEnabled)}
                    ${row('clientAccessEnabled', 'Accès clients (annuaire seul)', 'L’adresse admin reste toujours masquée.', cfg.clientAccessEnabled)}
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
          <div data-role="earn-center-host"></div>
        </div>
      `;

      container.querySelectorAll('[data-etoggle]').forEach((b) => {
        b.addEventListener('click', () => {
          void toggle((b as HTMLElement).dataset.etoggle as 'moduleEnabled' | 'clientAccessEnabled');
        });
      });

      const host = container.querySelector('[data-role="earn-center-host"]') as HTMLElement | null;
      if (host) {
        center = new BtcEarnCenter(host, { isAdmin: true });
      }
    };

    void load();
    return () => {
      disposed = true;
      center?.dispose();
    };
  }
}
