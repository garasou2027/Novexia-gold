import type {
  BtcScanHistoryItem,
  BtcScanResult,
  DormancyClassification,
} from './types.ts';

const STORAGE_KEY = 'novexia_btc_scan_history_v1';
const MAX_HISTORY_ITEMS = 120;

export function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  return `"${s.replace(/"/g, '""')}"`;
}

export class BTCScanHistory {
  static load(): BtcScanHistoryItem[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as BtcScanHistoryItem[]) : [];
    } catch {
      return [];
    }
  }

  static save(items: BtcScanHistoryItem[]): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)));
    } catch {
      // Ignore quota errors
    }
  }

  static addFromScan(result: BtcScanResult): BtcScanHistoryItem[] {
    const items = this.load();
    const item: BtcScanHistoryItem = {
      scanId: result.scanId,
      scannedAtUtc: result.scannedAtUtc,
      address: result.analysis.address,
      balanceBtc: result.analysis.confirmedBalanceBtc,
      usdValue: result.analysis.usdValue,
      txCount: result.analysis.txCount,
      lastActivityUtc: result.analysis.lastActivityUtc,
      classification: result.analysis.classification,
      verification: result.crossCheck.verification,
      sourcesUsed: result.crossCheck.sourcesUsed,
      explorerAddressUrl: result.explorerAddressUrl,
    };
    const next = [item, ...items.filter((x) => x.scanId !== item.scanId)].slice(
      0,
      MAX_HISTORY_ITEMS,
    );
    this.save(next);
    return next;
  }

  static clear(): void {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore
    }
  }

  static exportCsv(items: BtcScanHistoryItem[]): void {
    const header = [
      'DATE_UTC',
      'BITCOIN_ADDRESS',
      'BALANCE_BTC',
      'USD_VALUE',
      'TOTAL_TX',
      'LAST_ACTIVITY_UTC',
      'STATUS',
      'VERIFICATION',
      'SOURCES',
      'EXPLORER_URL',
    ].join(',');
    const rows = items.map((item) =>
      [
        csvCell(item.scannedAtUtc),
        csvCell(item.address),
        csvCell(item.balanceBtc),
        csvCell(item.usdValue ?? ''),
        csvCell(item.txCount),
        csvCell(item.lastActivityUtc ?? ''),
        csvCell(item.classification),
        csvCell(item.verification),
        csvCell(item.sourcesUsed.join(' + ')),
        csvCell(item.explorerAddressUrl),
      ].join(','),
    );
    const csv = [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `novexia-btc-scan-history-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  /**
   * Print-safe PDF export without window.open or popups.
   * Renders a dedicated printable summary overlay and invokes window.print().
   */
  static exportPdfPrint(items: BtcScanHistoryItem[]): void {
    const existing = document.getElementById('novexia-btc-print-sheet');
    if (existing) existing.remove();

    const sheet = document.createElement('div');
    sheet.id = 'novexia-btc-print-sheet';
    sheet.className = 'novexia-btc-print-sheet';
    sheet.innerHTML = `
      <div style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; padding: 24px; color: #052e16; background: #ffffff;">
        <h1 style="margin: 0 0 4px; font-size: 20px;">CRYPTOSCAN BTC RECOVERY AI — SCAN HISTORY</h1>
        <p style="margin: 0 0 16px; font-size: 11px; color: #475569;">Exporté le ${escapeHtml(new Date().toISOString())} · Données publiques uniquement (aucune clé privée).</p>
        <table style="width: 100%; border-collapse: collapse; font-size: 10px;">
          <thead>
            <tr style="background: #ecfdf5; text-align: left;">
              <th style="border: 1px solid #86efac; padding: 6px;">Date UTC</th>
              <th style="border: 1px solid #86efac; padding: 6px;">Adresse BTC</th>
              <th style="border: 1px solid #86efac; padding: 6px;">Solde (BTC)</th>
              <th style="border: 1px solid #86efac; padding: 6px;">TX</th>
              <th style="border: 1px solid #86efac; padding: 6px;">Statut</th>
              <th style="border: 1px solid #86efac; padding: 6px;">Vérification</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (it) => `<tr>
                  <td style="border: 1px solid #cbd5e1; padding: 5px;">${escapeHtml(it.scannedAtUtc.slice(0, 19).replace('T', ' '))}</td>
                  <td style="border: 1px solid #cbd5e1; padding: 5px; word-break: break-all;">${escapeHtml(it.address)}</td>
                  <td style="border: 1px solid #cbd5e1; padding: 5px;">${escapeHtml(it.balanceBtc)}</td>
                  <td style="border: 1px solid #cbd5e1; padding: 5px;">${it.txCount}</td>
                  <td style="border: 1px solid #cbd5e1; padding: 5px;">${escapeHtml(it.classification)}</td>
                  <td style="border: 1px solid #cbd5e1; padding: 5px;">${escapeHtml(it.verification)}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    document.body.appendChild(sheet);
    document.body.classList.add('novexia-btc-printing');
    const cleanup = () => {
      document.body.classList.remove('novexia-btc-printing');
      sheet.remove();
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  }

  static mountPanel(
    container: HTMLElement,
    onSelectAddress: (address: string) => void,
  ): { refresh: () => void } {
    let query = '';
    let filter: 'ALL' | DormancyClassification = 'ALL';

    const render = () => {
      const all = this.load();
      const filtered = all.filter((item) => {
        if (filter !== 'ALL' && item.classification !== filter) return false;
        if (query && !item.address.toLowerCase().includes(query.toLowerCase())) return false;
        return true;
      });

      container.innerHTML = `
        <div class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-xs font-bold tracking-[0.18em] text-emerald-300 uppercase">BTC SCAN HISTORY</div>
              <p class="text-[11px] text-emerald-100/60">Historique local (public uniquement, jamais de clés privées) · ${all.length} entrée(s)</p>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <button type="button" data-action="csv" class="px-2.5 py-1 text-[10px] font-bold tracking-wider rounded border border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25 cursor-pointer" ${all.length === 0 ? 'disabled' : ''}>EXPORT CSV</button>
              <button type="button" data-action="pdf" class="px-2.5 py-1 text-[10px] font-bold tracking-wider rounded border border-cyan-400/50 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25 cursor-pointer" ${all.length === 0 ? 'disabled' : ''}>EXPORT PDF</button>
              <button type="button" data-action="clear" class="px-2.5 py-1 text-[10px] font-bold tracking-wider rounded border border-rose-400/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20 cursor-pointer" ${all.length === 0 ? 'disabled' : ''}>EFFACER</button>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input type="text" data-role="search" value="${escapeHtml(query)}" placeholder="Rechercher une adresse BTC..." class="sm:col-span-2 rounded border border-emerald-500/40 bg-black/80 px-2.5 py-1.5 text-xs text-emerald-100 placeholder:text-emerald-200/35 focus:outline-none focus:border-emerald-300 font-mono" />
            <select data-role="filter" class="rounded border border-emerald-500/40 bg-black/80 px-2 py-1.5 text-xs text-emerald-100 focus:outline-none focus:border-emerald-300">
              <option value="ALL" ${filter === 'ALL' ? 'selected' : ''}>Tous les statuts</option>
              <option value="ACTIVE ADDRESS" ${filter === 'ACTIVE ADDRESS' ? 'selected' : ''}>ACTIVE ADDRESS</option>
              <option value="INACTIVE ADDRESS" ${filter === 'INACTIVE ADDRESS' ? 'selected' : ''}>INACTIVE ADDRESS</option>
              <option value="DORMANT ADDRESS" ${filter === 'DORMANT ADDRESS' ? 'selected' : ''}>DORMANT ADDRESS</option>
              <option value="HISTORIC ADDRESS" ${filter === 'HISTORIC ADDRESS' ? 'selected' : ''}>HISTORIC ADDRESS</option>
              <option value="UNKNOWN STATUS" ${filter === 'UNKNOWN STATUS' ? 'selected' : ''}>UNKNOWN STATUS</option>
            </select>
          </div>

          ${
            filtered.length === 0
              ? `<div class="rounded border border-emerald-500/20 bg-black/50 p-6 text-center text-xs text-emerald-100/55">Aucun scan enregistré${query || filter !== 'ALL' ? ' pour ce filtre' : ''}. Lancez une analyse dans l’onglet Scanner.</div>`
              : `<div class="space-y-2 max-h-[300px] overflow-y-auto pr-1">
                  ${filtered
                    .map(
                      (item) => `
                      <div class="rounded border border-emerald-500/30 bg-black/65 p-2.5 flex flex-col gap-1.5 hover:border-emerald-300/60 transition">
                        <div class="flex items-start justify-between gap-2">
                          <button type="button" data-rescan="${escapeHtml(item.address)}" class="text-left font-mono text-[11px] text-emerald-300 hover:text-emerald-100 break-all cursor-pointer">${escapeHtml(item.address)}</button>
                          <span class="shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded border border-emerald-400/40 bg-emerald-500/10 text-emerald-200">${escapeHtml(item.verification)}</span>
                        </div>
                        <div class="flex flex-wrap items-center justify-between gap-2 text-[10px] text-emerald-100/70 font-mono">
                          <span>${escapeHtml(item.balanceBtc)} BTC${item.usdValue !== null ? ` ($${item.usdValue.toLocaleString('en-US')})` : ''}</span>
                          <span>${item.txCount} tx · ${escapeHtml(item.classification)}</span>
                          <span class="text-emerald-200/45">${escapeHtml(item.scannedAtUtc.slice(0, 16).replace('T', ' '))}</span>
                        </div>
                      </div>`,
                    )
                    .join('')}
                </div>`
          }
        </div>
      `;

      container.querySelector('[data-role="search"]')?.addEventListener('input', (e) => {
        query = (e.target as HTMLInputElement).value;
        render();
        const input = container.querySelector('[data-role="search"]') as HTMLInputElement | null;
        if (input) {
          input.focus();
          input.setSelectionRange(query.length, query.length);
        }
      });
      container.querySelector('[data-role="filter"]')?.addEventListener('change', (e) => {
        filter = (e.target as HTMLSelectElement).value as 'ALL' | DormancyClassification;
        render();
      });
      container.querySelector('[data-action="csv"]')?.addEventListener('click', () => {
        if (all.length > 0) this.exportCsv(all);
      });
      container.querySelector('[data-action="pdf"]')?.addEventListener('click', () => {
        if (all.length > 0) this.exportPdfPrint(all);
      });
      container.querySelector('[data-action="clear"]')?.addEventListener('click', () => {
        this.clear();
        render();
      });
      container.querySelectorAll('[data-rescan]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const addr = (btn as HTMLElement).dataset.rescan;
          if (addr) onSelectAddress(addr);
        });
      });
    };

    render();
    return { refresh: render };
  }
}
