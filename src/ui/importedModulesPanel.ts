import { apiUrl, getFetchCredentials } from '../config/apiConfig.ts';
import { getAuthHeaders } from '../services/saasApi.ts';

export interface ImportedModuleFileMeta {
  id: string;
  fileName: string;
  extension: string;
  exists: boolean;
  readable: boolean;
  isBinary: boolean;
  sizeBytes: number | null;
  lineCount: number | null;
  sha256: string | null;
  updatedAtIso: string | null;
  note: string;
}

interface ImportedModuleContentResponse {
  ok: boolean;
  readOnly: boolean;
  meta: ImportedModuleFileMeta;
  content: string | null;
  binaryMessage: string | null;
  error?: string;
}

const DEFAULT_FILES: readonly ImportedModuleFileMeta[] = [
  {
    id: 'gen-tsx',
    fileName: 'Gen.tsx',
    extension: '.tsx',
    exists: true,
    readable: true,
    isBinary: false,
    sizeBytes: null,
    lineCount: null,
    sha256: null,
    updatedAtIso: null,
    note: 'Lecture seule uniquement — aucune exécution ni modification.',
  },
  {
    id: 'generateur-ts-1-txt',
    fileName: 'générateur.ts-1.txt',
    extension: '.txt',
    exists: true,
    readable: true,
    isBinary: false,
    sizeBytes: null,
    lineCount: null,
    sha256: null,
    updatedAtIso: null,
    note: 'Lecture seule uniquement — aucune exécution ni modification.',
  },
  {
    id: 'generateur-ts-doc',
    fileName: 'générateur.ts.doc',
    extension: '.doc',
    exists: true,
    readable: true,
    isBinary: true,
    sizeBytes: null,
    lineCount: null,
    sha256: null,
    updatedAtIso: null,
    note: 'Document binaire Word/WPS (.doc) — non exécutable dans le navigateur.',
  },
  {
    id: 'generateur-ts-txt',
    fileName: 'générateur.ts.txt',
    extension: '.txt',
    exists: true,
    readable: true,
    isBinary: false,
    sizeBytes: null,
    lineCount: null,
    sha256: null,
    updatedAtIso: null,
    note: 'Lecture seule uniquement — aucune exécution ni modification.',
  },
];

function escapeText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return 'En attente de lecture API';
  return `${bytes.toLocaleString('fr-FR')} octets`;
}

/**
 * Standalone, read-only black-and-gold window for viewing the 4 imported files.
 * Kept fully decoupled so existing shell and server files stay untouched.
 */
export class ImportedModulesPanel {
  private readonly host: HTMLElement;
  private readonly onClose?: () => void;
  private readonly apiBase: string;
  private files: ImportedModuleFileMeta[] = DEFAULT_FILES.map((f) => ({ ...f }));
  private apiConnected = false;
  private apiError: string | null = null;
  private selectedId: string | null = null;
  private loadingContent = false;
  private viewerContent: string | null = null;
  private viewerBinaryMessage: string | null = null;
  private viewerError: string | null = null;
  private showRawContent = true;

  constructor(host: HTMLElement, options: { onClose?: () => void; apiBase?: string } = {}) {
    this.host = host;
    this.onClose = options.onClose;
    this.apiBase = options.apiBase ?? '/api/imported-modules';
    this.render();
    void this.refreshList();
  }

  private async refreshList(): Promise<void> {
    this.apiError = null;
    try {
      const resp = await fetch(apiUrl(this.apiBase), {
        cache: 'no-store',
        credentials: getFetchCredentials(),
        headers: getAuthHeaders(),
      });
      if (!resp.ok) {
        this.apiConnected = false;
        this.apiError =
          resp.status === 401 || resp.status === 403
            ? 'Accès réservé à l’administrateur authentifié.'
            : 'Route serveur /api/imported-modules indisponible.';
        this.render();
        return;
      }
      const data = (await resp.json()) as { ok?: boolean; files?: ImportedModuleFileMeta[] };
      if (!data.ok || !Array.isArray(data.files)) {
        this.apiConnected = false;
        this.apiError = 'Réponse inattendue du service de lecture seule.';
        this.render();
        return;
      }
      this.files = data.files;
      this.apiConnected = true;
      this.render();
    } catch {
      this.apiConnected = false;
      this.apiError = 'Impossible de joindre le service /api/imported-modules.';
      this.render();
    }
  }

  private async openFile(id: string): Promise<void> {
    this.selectedId = id;
    this.showRawContent = true;
    this.loadingContent = true;
    this.viewerContent = null;
    this.viewerBinaryMessage = null;
    this.viewerError = null;
    this.render();

    try {
      const resp = await fetch(apiUrl(`${this.apiBase}/${encodeURIComponent(id)}/content`), {
        cache: 'no-store',
        credentials: getFetchCredentials(),
        headers: getAuthHeaders(),
      });
      const data = (await resp.json()) as ImportedModuleContentResponse;
      if (!resp.ok || !data.ok) {
        this.viewerError =
          resp.status === 401 || resp.status === 403
            ? 'Accès réservé à l’administrateur authentifié.'
            : data.error ?? 'Impossible de charger le contenu en lecture seule.';
        this.loadingContent = false;
        this.render();
        return;
      }
      this.viewerContent = data.content;
      this.viewerBinaryMessage = data.binaryMessage;
      this.files = this.files.map((f) => (f.id === data.meta.id ? data.meta : f));
      this.loadingContent = false;
      this.render();
    } catch {
      this.viewerError = 'Impossible de joindre le service de lecture seule.';
      this.loadingContent = false;
      this.render();
    }
  }

  private navigateRelative(step: -1 | 1): void {
    if (this.files.length === 0) return;
    const currentIndex = this.files.findIndex((f) => f.id === this.selectedId);
    const nextIndex =
      currentIndex < 0 ? 0 : (currentIndex + step + this.files.length) % this.files.length;
    const next = this.files[nextIndex];
    if (next) void this.openFile(next.id);
  }

  private render(): void {
    const selectedFile = this.files.find((f) => f.id === this.selectedId) ?? null;

    this.host.innerHTML = `
      <section class="w-full max-w-6xl mx-auto p-3 sm:p-5 box-border text-[#F8FAFC]">
        <div class="relative rounded-2xl border border-[#D4AF37]/60 bg-[#05070C] shadow-[0_0_40px_rgba(212,175,55,0.16)] overflow-hidden transition-all duration-300">
          <!-- Header -->
          <div class="flex flex-wrap items-center justify-between gap-3 border-b border-[#D4AF37]/30 bg-gradient-to-r from-[#090B12] via-[#120F07] to-[#090B12] px-4 sm:px-6 py-4">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="h-2.5 w-2.5 rounded-full bg-[#D4AF37] shadow-[0_0_12px_rgba(212,175,55,0.9)] animate-pulse"></span>
                <h2 class="text-sm sm:text-base font-black tracking-[0.16em] uppercase text-[#F0D98A]">
                  MODULES IMPORTÉS
                </h2>
              </div>
              <p class="mt-1 text-[11px] text-[#CBD5E1]/75">
                Espace indépendant en lecture seule — les 4 fichiers originaux restent intacts, non renommés et non exécutés.
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <span class="rounded-lg border px-2.5 py-1 text-[10px] font-bold tracking-wider uppercase ${
                this.apiConnected
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A]'
              }">
                ${this.apiConnected ? 'ADMIN · LECTURE SEULE ACTIVE' : 'CONNEXION EN ATTENTE'}
              </span>
              <button
                type="button"
                data-action="refresh"
                class="rounded-lg border border-[#D4AF37]/50 bg-black/70 px-3 py-1.5 text-[10px] font-bold tracking-wider uppercase text-[#F0D98A] hover:bg-[#D4AF37]/15 transition cursor-pointer"
              >
                Actualiser
              </button>
              ${
                this.onClose
                  ? `<button
                      type="button"
                      data-action="close"
                      class="rounded-lg border border-white/20 bg-white/5 px-3 py-1.5 text-[10px] font-bold tracking-wider uppercase text-white/80 hover:border-[#D4AF37]/60 hover:text-[#F0D98A] transition cursor-pointer"
                    >
                      Fermer
                    </button>`
                  : ''
              }
            </div>
          </div>

          <!-- Content -->
          <div class="p-4 sm:p-6 space-y-5">
            ${
              this.apiError
                ? `<div class="rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-4 py-3 text-[11px] text-[#F0D98A]/90">
                    ${escapeText(this.apiError)}
                  </div>`
                : ''
            }

            <!-- Four individual file cards -->
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
              ${this.files
                .map((file) => {
                  const isSelected = file.id === this.selectedId;
                  const statusLabel = !this.apiConnected
                    ? 'Présence non vérifiée'
                    : file.exists && file.readable
                      ? 'Présent · Disponible'
                      : 'Indisponible';
                  const statusClasses = !this.apiConnected
                    ? 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A]'
                    : file.exists && file.readable
                      ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                      : 'border-rose-400/50 bg-rose-500/15 text-rose-300';

                  return `
                    <article
                      class="group rounded-xl border p-4 bg-gradient-to-br from-[#0A0C13] to-[#05060A] transition-all duration-300 ${
                        isSelected
                          ? 'border-[#D4AF37] shadow-[0_0_24px_rgba(212,175,55,0.28)]'
                          : 'border-[#D4AF37]/30 hover:border-[#D4AF37]/75 hover:shadow-[0_0_18px_rgba(212,175,55,0.18)]'
                      }"
                    >
                      <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                          <div class="font-mono text-sm font-bold text-[#F8FAFC] break-all">
                            ${escapeText(file.fileName)}
                          </div>
                          <div class="mt-1 text-[10px] font-mono text-[#CBD5E1]/65">
                            ${file.isBinary ? 'FORMAT BINAIRE' : 'TEXTE UTF-8'} · ${escapeText(formatBytes(file.sizeBytes))}${
                              file.lineCount !== null ? ` · ${file.lineCount} lignes` : ''
                            }
                          </div>
                        </div>
                        <span class="shrink-0 rounded-md border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${statusClasses}">
                          ${escapeText(statusLabel)}
                        </span>
                      </div>

                      <p class="mt-2.5 text-[11px] text-[#CBD5E1]/70 leading-relaxed">
                        ${escapeText(file.note)}
                      </p>

                      ${
                        file.sha256
                          ? `<div class="mt-2 font-mono text-[9px] text-[#D4AF37]/75 break-all">SHA-256 : ${escapeText(file.sha256.slice(0, 24))}…</div>`
                          : ''
                      }

                      <div class="mt-3.5 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-open-id="${escapeText(file.id)}"
                          class="rounded-lg border border-[#D4AF37] bg-[#D4AF37]/20 px-3.5 py-1.5 text-[10px] font-black tracking-[0.12em] uppercase text-[#F0D98A] hover:bg-[#D4AF37]/35 shadow-[0_0_12px_rgba(212,175,55,0.2)] transition cursor-pointer"
                        >
                          OUVRIR
                        </button>
                        <button
                          type="button"
                          data-readonly-id="${escapeText(file.id)}"
                          class="rounded-lg border border-white/20 bg-black/60 px-3 py-1.5 text-[10px] font-bold tracking-wider uppercase text-[#E2E8F0] hover:border-[#D4AF37]/60 hover:text-[#F0D98A] transition cursor-pointer"
                        >
                          Contenu en lecture seule
                        </button>
                      </div>
                    </article>
                  `;
                })
                .join('')}
            </div>

            <!-- Read-only file viewer with navigation -->
            <div class="rounded-xl border border-[#D4AF37]/40 bg-[#040509] overflow-hidden">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#D4AF37]/25 bg-[#0A0C12] px-4 py-3">
                <div class="min-w-0">
                  <div class="text-[11px] font-black uppercase tracking-[0.14em] text-[#F0D98A]">
                    ${selectedFile ? `Aperçu lecture seule — ${escapeText(selectedFile.fileName)}` : 'Aperçu lecture seule'}
                  </div>
                  <div class="text-[10px] text-[#CBD5E1]/60">
                    Affichage brut sécurisé (texte échappé, jamais exécuté).
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-nav="prev"
                    class="rounded-lg border border-[#D4AF37]/40 bg-black/70 px-2.5 py-1 text-[10px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/15 transition cursor-pointer"
                  >
                    ← Précédent
                  </button>
                  <button
                    type="button"
                    data-nav="next"
                    class="rounded-lg border border-[#D4AF37]/40 bg-black/70 px-2.5 py-1 text-[10px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/15 transition cursor-pointer"
                  >
                    Suivant →
                  </button>
                  ${
                    selectedFile
                      ? `<button
                          type="button"
                          data-action="toggle-raw"
                          class="rounded-lg border border-white/20 bg-white/5 px-2.5 py-1 text-[10px] font-bold text-[#E2E8F0] hover:border-[#D4AF37]/50 transition cursor-pointer"
                        >
                          ${this.showRawContent ? 'Masquer' : 'Afficher'}
                        </button>`
                      : ''
                  }
                </div>
              </div>

              <div class="p-4">
                ${
                  !selectedFile
                    ? `<p class="text-xs text-[#CBD5E1]/65">Cliquez sur <strong>OUVRIR</strong> sur l’une des quatre cartes ci-dessus pour inspecter son fichier original sans quitter cette fenêtre.</p>`
                    : this.loadingContent
                      ? `<p class="text-xs text-[#F0D98A] animate-pulse">Lecture sécurisée en cours…</p>`
                      : this.viewerError
                        ? `<div class="rounded-lg border border-rose-400/40 bg-rose-500/10 p-3 text-[11px] text-rose-200">${escapeText(this.viewerError)}</div>`
                        : this.viewerBinaryMessage
                          ? `<div class="rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 p-3 text-[11px] text-[#F0D98A]">${escapeText(this.viewerBinaryMessage)}</div>`
                          : this.showRawContent
                            ? `<pre class="max-h-[420px] overflow-auto rounded-lg border border-white/10 bg-black/80 p-3 font-mono text-[11px] leading-relaxed text-[#E2E8F0] whitespace-pre-wrap break-words">${escapeText(this.viewerContent ?? '')}</pre>`
                            : `<p class="text-xs text-[#CBD5E1]/60">Contenu masqué. Cliquez sur « Afficher » pour revoir le texte original.</p>`
                }
              </div>
            </div>

            <!-- Reserved inactive zone for future integration -->
            <div class="rounded-xl border border-dashed border-[#D4AF37]/45 bg-[#090805] p-4 space-y-1.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-[11px] font-black uppercase tracking-[0.14em] text-[#D4AF37]">
                  Zone réservée — Intégration future (inactive)
                </span>
                <span class="rounded border border-white/20 bg-white/5 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-[#CBD5E1]/70">
                  DÉSACTIVÉE
                </span>
              </div>
              <p class="text-[11px] text-[#CBD5E1]/65 leading-relaxed">
                Aucune intégration automatique n’est activée. Les quatre fichiers présents à la racine sont conservés uniquement à titre d’inspection en lecture seule et ne modifient ni Firebase, ni l’authentification, ni les modules actifs de l’application.
              </p>
            </div>
          </div>
        </div>
      </section>
    `;

    this.host.querySelector('[data-action="refresh"]')?.addEventListener('click', () => {
      void this.refreshList();
    });
    this.host.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.onClose?.();
    });
    this.host.querySelector('[data-nav="prev"]')?.addEventListener('click', () => {
      this.navigateRelative(-1);
    });
    this.host.querySelector('[data-nav="next"]')?.addEventListener('click', () => {
      this.navigateRelative(1);
    });
    this.host.querySelector('[data-action="toggle-raw"]')?.addEventListener('click', () => {
      this.showRawContent = !this.showRawContent;
      this.render();
    });
    this.host.querySelectorAll('[data-open-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).dataset.openId;
        if (id) void this.openFile(id);
      });
    });
    this.host.querySelectorAll('[data-readonly-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).dataset.readonlyId;
        if (id) void this.openFile(id);
      });
    });
  }

  dispose(): void {
    this.host.innerHTML = '';
  }
}
