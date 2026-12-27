import { BlockchainAPIService } from './BlockchainAPIService.ts';
import { escapeHtml } from './BTCScanHistory.ts';
import type { BtcScanResult } from './types.ts';

function clientSecretCheck(text: string): boolean {
  const t = text.trim();
  if (/\b(xprv|yprv|zprv|tprv)[1-9A-HJ-NP-Za-km-z]{40,}\b/.test(t)) return true;
  if (/\b(5[HJK][1-9A-HJ-NP-Za-km-z]{49}|[KL][1-9A-HJ-NP-Za-km-z]{51})\b/.test(t)) return true;
  const words = t.toLowerCase().split(/[\s,;]+/).filter(Boolean);
  if (
    words.every((w) => /^[a-z]{3,10}$/.test(w)) &&
    (words.length === 12 || words.length === 15 || words.length === 18 || words.length === 21 || words.length === 24)
  ) {
    return true;
  }
  return false;
}

export class GeminiBlockchainAssistant {
  static mountPanel(
    container: HTMLElement,
    getCurrentScan: () => BtcScanResult | null,
  ): { refresh: () => void } {
    let question = '';
    let loading = false;
    let reply = '';
    let errorMsg = '';
    let disclaimer =
      'Analyse éducative et technique des données publiques Bitcoin uniquement. Ne saisissez jamais de seed phrase ni de clé privée.';

    const presets = [
      'Explique ce scan Bitcoin et la signification du statut de dormance.',
      'Que signifient les UTXO non dépensés et le dust ?',
      'Comment retrouver le logiciel d’origine pour un vieux wallet.dat ?',
      'Quelle est la différence entre Blockstream et Mempool dans le cross-check ?',
    ];

    const render = () => {
      const scan = getCurrentScan();
      container.innerHTML = `
        <div class="space-y-3 text-xs">
          <div class="rounded border border-emerald-400/40 bg-emerald-500/10 p-2.5 flex items-start justify-between gap-2">
            <div>
              <div class="text-[11px] font-bold tracking-[0.16em] text-emerald-300 uppercase">GEMINI BLOCKCHAIN AI</div>
              <div class="text-[10px] text-emerald-100/70 mt-0.5">
                ${
                  scan
                    ? `Contexte public actif : <span class="font-mono text-emerald-200">${escapeHtml(scan.analysis.address.slice(0, 14))}…</span> (${escapeHtml(scan.analysis.confirmedBalanceBtc)} BTC)`
                    : 'Aucun scan actif — vous pouvez poser une question générale sur Bitcoin ou la restauration légitime.'
                }
              </div>
            </div>
            <span class="text-[9px] font-bold px-1.5 py-0.5 rounded border border-emerald-400/50 bg-black/60 text-emerald-300">SERVER AI</span>
          </div>

          <div class="flex flex-wrap gap-1.5">
            ${presets
              .map(
                (p, idx) => `<button type="button" data-preset="${idx}" class="text-left text-[10px] px-2 py-1 rounded border border-emerald-500/30 bg-black/65 text-emerald-200/80 hover:border-emerald-300/60 hover:text-emerald-100 cursor-pointer">${escapeHtml(p)}</button>`,
              )
              .join('')}
          </div>

          <textarea data-role="question" rows="3" placeholder="Posez une question technique (données publiques uniquement — JAMAIS de seed phrase ou clé privée)..." class="w-full rounded border border-emerald-500/40 bg-black/85 p-2.5 font-mono text-[11px] text-emerald-100 placeholder:text-emerald-200/35 focus:outline-none focus:border-emerald-300">${escapeHtml(question)}</textarea>

          <div class="flex items-center justify-between gap-2">
            <span class="text-[10px] text-amber-200/75">Protection anti-fuite active (xprv, WIF et phrases 12–24 mots bloqués).</span>
            <button type="button" data-action="ask" ${loading ? 'disabled' : ''} class="px-3.5 py-1.5 rounded border border-emerald-300/70 bg-emerald-500/25 text-[11px] font-bold tracking-wider text-emerald-100 hover:bg-emerald-500/35 disabled:opacity-50 cursor-pointer">
              ${loading ? 'ANALYSE IA…' : 'INTERROGER GEMINI AI'}
            </button>
          </div>

          ${
            errorMsg
              ? `<div class="rounded border border-rose-400/50 bg-rose-950/35 p-2.5 text-[11px] text-rose-200 font-mono">${escapeHtml(errorMsg)}</div>`
              : ''
          }

          ${
            reply
              ? `<div class="rounded border border-emerald-400/45 bg-black/80 p-3 space-y-2">
                  <div class="text-[10px] font-bold tracking-wider text-emerald-300 uppercase">Réponse Gemini Blockchain AI</div>
                  <div class="text-[11px] text-emerald-50/90 whitespace-pre-wrap leading-relaxed">${escapeHtml(reply)}</div>
                </div>`
              : ''
          }

          <p class="text-[10px] text-emerald-100/45">${escapeHtml(disclaimer)}</p>
        </div>
      `;

      container.querySelectorAll('[data-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number((btn as HTMLElement).dataset.preset);
          if (presets[i]) {
            question = presets[i];
            render();
          }
        });
      });

      container.querySelector('[data-role="question"]')?.addEventListener('input', (e) => {
        question = (e.target as HTMLTextAreaElement).value;
      });

      container.querySelector('[data-action="ask"]')?.addEventListener('click', async () => {
        const q = question.trim();
        if (!q) {
          errorMsg = 'Veuillez saisir une question.';
          render();
          return;
        }
        if (clientSecretCheck(q)) {
          errorMsg =
            'BLOQUÉ PAR SÉCURITÉ : votre message ressemble à une seed phrase ou clé privée. Ne partagez jamais vos secrets avec une IA.';
          reply = '';
          render();
          return;
        }
        loading = true;
        errorMsg = '';
        render();
        try {
          const res = await BlockchainAPIService.explainWithGemini(q, getCurrentScan());
          disclaimer = res.disclaimer || disclaimer;
          if (!res.ok) {
            errorMsg = res.error || 'Gemini AI est temporairement indisponible.';
            reply = '';
          } else {
            reply = res.reply;
            errorMsg = '';
          }
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Erreur réseau Gemini AI.';
        } finally {
          loading = false;
          render();
        }
      });
    };

    render();
    return { refresh: render };
  }
}
