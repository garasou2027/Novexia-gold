import { onAuthStateChanged, type Unsubscribe } from 'firebase/auth';
import { auth, signInWithGoogle } from '../firebase.ts';
import { isFirebaseAdminSignedIn } from '../services/firestoreSync.ts';
import { el } from '../ui/dom.ts';
import {
  DATA_EXEC_LIMITS,
  detectInputType,
  executeDataOperation,
  getExecutionHandlers,
  type DataExecutionStatus,
  type DataInputType,
} from './dataExecutionEngine.ts';
import {
  deleteDataExecutionRecordFromFirestore,
  listDataExecutionHistoryFromFirestore,
  saveDataExecutionRecordToFirestore,
  type DataExecutionRecordDto,
} from './dataExecutionStore.ts';
import { LIVE_CONFIG_PRESETS } from './liveAppConfig.ts';
import { loadPublicAppConfigFromFirestore } from '../services/firestoreSync.ts';

const STATUS_BADGE_STYLES: Record<DataExecutionStatus, string> = {
  SAVED: 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F0D98A]',
  SUCCESS: 'border-emerald-400/60 bg-emerald-500/15 text-emerald-300',
  WARNING: 'border-amber-400/60 bg-amber-500/15 text-amber-200',
  ERROR: 'border-rose-400/60 bg-rose-500/15 text-rose-300',
};

const ACCEPTED_FILE_EXTS = '.txt,.json,.csv,.md,.ini,.cfg,.log,.yaml,.yml,.xml,.toml,.env,.sql';

function formatLocalDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || '—';
  return date.toLocaleString('fr-FR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function previewText(value: string, maxLen = 140): string {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (!compact) return '—';
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
}

interface ActiveResultState {
  status: DataExecutionStatus;
  title: string;
  action: string;
  summary: string;
  output: string;
  errorMessage: string;
  durationMs: number;
  persistedId: string | null;
  timestampIso: string;
}

/**
 * Independent premium NOVEXIA black & gold Admin module: DATA EXECUTION CENTER.
 * Allows admins to paste text/JSON/params/structured instructions or import files,
 * execute safe registered handlers, persist everything in Firebase Firestore,
 * and browse persistent execution history.
 */
export class DataExecutionCenterPanel {
  private readonly host: HTMLElement;
  private authUnsub: Unsubscribe | null = null;
  private activeView: 'workspace' | 'history' = 'workspace';
  private title = '';
  private selectedAction = 'AUTO_DETECT';
  private selectedType: 'AUTO' | DataInputType = 'AUTO';
  private rawInput = '';
  private sourceFileName = '';
  private busy = false;
  private statusMessage: { tone: 'ok' | 'warn' | 'err'; text: string } | null = null;
  private activeResult: ActiveResultState | null = null;
  private historyRecords: DataExecutionRecordDto[] = [];
  private historyLoading = false;
  private historyError: string | null = null;
  private expandedHistoryId: string | null = null;

  constructor(host: HTMLElement) {
    this.host = host;
    this.authUnsub = onAuthStateChanged(auth, () => {
      this.render();
      if (isFirebaseAdminSignedIn() && this.activeView === 'history') {
        void this.loadHistory();
      }
    });
    this.render();
    if (isFirebaseAdminSignedIn()) {
      void this.loadHistory();
    }
  }

  private async ensureAdminSignIn(): Promise<boolean> {
    if (isFirebaseAdminSignedIn()) return true;
    try {
      await signInWithGoogle();
      if (isFirebaseAdminSignedIn()) {
        this.statusMessage = {
          tone: 'ok',
          text: `Connecté à Firebase Admin (${auth.currentUser?.email ?? ''}).`,
        };
        this.render();
        await this.loadHistory();
        return true;
      }
      this.statusMessage = {
        tone: 'err',
        text: 'Ce compte Google n’est pas autorisé comme administrateur Firebase.',
      };
      this.render();
      return false;
    } catch (err) {
      this.statusMessage = {
        tone: 'err',
        text: `Connexion Google annulée ou impossible : ${err instanceof Error ? err.message : String(err)}`,
      };
      this.render();
      return false;
    }
  }

  private async loadHistory(): Promise<void> {
    if (!isFirebaseAdminSignedIn()) {
      this.historyError = 'Connectez-vous avec votre compte Google Administrateur pour charger l’historique Firebase.';
      this.historyRecords = [];
      this.render();
      return;
    }
    this.historyLoading = true;
    this.historyError = null;
    this.render();
    try {
      this.historyRecords = await listDataExecutionHistoryFromFirestore(50);
    } catch (err) {
      this.historyError =
        err instanceof Error ? err.message : 'Impossible de charger l’historique depuis Firebase.';
    } finally {
      this.historyLoading = false;
      this.render();
    }
  }

  private async handleSave(): Promise<void> {
    if (this.busy) return;
    if (!this.rawInput.trim()) {
      this.statusMessage = { tone: 'warn', text: 'Saisissez ou importez des données avant d’enregistrer.' };
      this.render();
      return;
    }
    const signedIn = await this.ensureAdminSignIn();
    if (!signedIn) return;

    this.busy = true;
    this.statusMessage = null;
    this.render();

    const resolvedType: DataInputType =
      this.selectedType === 'AUTO'
        ? detectInputType(this.rawInput, this.sourceFileName || undefined)
        : this.selectedType;
    const label = this.title.trim() || (this.sourceFileName ? `Import ${this.sourceFileName}` : `Données ${resolvedType}`);

    try {
      const saved = await saveDataExecutionRecordToFirestore({
        title: label,
        inputType: resolvedType,
        action: 'SAVE_ONLY',
        rawInput: this.rawInput,
        ...(this.sourceFileName ? { sourceFileName: this.sourceFileName } : {}),
        status: 'SAVED',
        resultSummary: 'Données enregistrées de manière permanente dans Firebase Firestore.',
        resultOutput: '',
        errorMessage: '',
        durationMs: 0,
      });

      this.activeResult = {
        status: 'SAVED',
        title: saved.title,
        action: saved.action,
        summary: saved.resultSummary,
        output: `ID Firestore : ${saved.id}\nType détecté : ${saved.inputType}\nTaille : ${saved.rawInput.length.toLocaleString('fr-FR')} caractères`,
        errorMessage: '',
        durationMs: 0,
        persistedId: saved.id,
        timestampIso: saved.createdAtIso,
      };
      this.historyRecords = [saved, ...this.historyRecords].slice(0, 50);
      this.statusMessage = {
        tone: 'ok',
        text: `Enregistré dans Firebase (ID : ${saved.id}).`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statusMessage = { tone: 'err', text: `Échec de la sauvegarde Firebase : ${msg}` };
      this.activeResult = {
        status: 'ERROR',
        title: label,
        action: 'SAVE_ONLY',
        summary: 'La sauvegarde Firebase a échoué.',
        output: '',
        errorMessage: msg,
        durationMs: 0,
        persistedId: null,
        timestampIso: new Date().toISOString(),
      };
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async handleExecute(): Promise<void> {
    if (this.busy) return;
    if (!this.rawInput.trim()) {
      this.statusMessage = { tone: 'warn', text: 'Saisissez ou importez des données avant d’exécuter.' };
      this.render();
      return;
    }

    this.busy = true;
    this.statusMessage = null;
    this.render();

    const declaredType: DataInputType =
      this.selectedType === 'AUTO'
        ? detectInputType(this.rawInput, this.sourceFileName || undefined)
        : this.selectedType;

    const outcome = await executeDataOperation(this.selectedAction, {
      rawInput: this.rawInput,
      inputType: declaredType,
      sourceFileName: this.sourceFileName || undefined,
    });

    const label =
      this.title.trim() ||
      (this.sourceFileName ? `${outcome.action} — ${this.sourceFileName}` : `${outcome.action} (${outcome.detectedType})`);

    let persistedId: string | null = null;
    let persistNote = '';

    if (isFirebaseAdminSignedIn()) {
      try {
        const saved = await saveDataExecutionRecordToFirestore({
          title: label,
          inputType: outcome.detectedType,
          action: outcome.action,
          rawInput: this.rawInput,
          ...(this.sourceFileName ? { sourceFileName: this.sourceFileName } : {}),
          status: outcome.status,
          resultSummary: outcome.summary,
          resultOutput: outcome.output,
          errorMessage: outcome.errorMessage,
          durationMs: outcome.durationMs,
        });
        persistedId = saved.id;
        this.historyRecords = [saved, ...this.historyRecords].slice(0, 50);
        persistNote = ` Sauvegardé dans Firebase (${saved.id}).`;
      } catch (err) {
        persistNote = ` Exécution locale OK, mais échec d’enregistrement Firebase : ${
          err instanceof Error ? err.message : String(err)
        }`;
      }
    } else {
      persistNote = ' Non sauvegardé dans Firebase : connectez votre session Google Admin pour archiver.';
    }

    this.activeResult = {
      status: outcome.status,
      title: label,
      action: outcome.action,
      summary: outcome.summary,
      output: outcome.output,
      errorMessage: outcome.errorMessage,
      durationMs: outcome.durationMs,
      persistedId,
      timestampIso: new Date().toISOString(),
    };

    this.statusMessage = {
      tone: outcome.status === 'ERROR' ? 'err' : outcome.status === 'WARNING' || !persistedId ? 'warn' : 'ok',
      text: `${outcome.summary}${persistNote}`,
    };

    this.busy = false;
    this.render();
  }

  private handleClear(): void {
    this.title = '';
    this.rawInput = '';
    this.sourceFileName = '';
    this.activeResult = null;
    this.statusMessage = { tone: 'ok', text: 'Zone de saisie réinitialisée.' };
    this.render();
  }

  private handleFileImport(file: File): void {
    if (file.size > DATA_EXEC_LIMITS.maxRawInputLength * 2) {
      this.statusMessage = {
        tone: 'err',
        text: `Fichier trop volumineux (${file.size.toLocaleString('fr-FR')} octets). Limite texte : ${DATA_EXEC_LIMITS.maxRawInputLength.toLocaleString('fr-FR')} caractères.`,
      };
      this.render();
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      if (text.length > DATA_EXEC_LIMITS.maxRawInputLength) {
        this.statusMessage = {
          tone: 'err',
          text: `Le contenu dépasse ${DATA_EXEC_LIMITS.maxRawInputLength.toLocaleString('fr-FR')} caractères (troncature refusée pour préserver l’intégrité).`,
        };
        this.render();
        return;
      }
      this.rawInput = text;
      this.sourceFileName = file.name;
      if (!this.title.trim()) this.title = `Import ${file.name}`.slice(0, DATA_EXEC_LIMITS.maxTitleLength);
      this.selectedType = 'FILE';
      this.statusMessage = {
        tone: 'ok',
        text: `Fichier « ${file.name} » chargé localement (${text.length.toLocaleString('fr-FR')} caractères).`,
      };
      this.render();
    };
    reader.onerror = () => {
      this.statusMessage = { tone: 'err', text: 'Impossible de lire ce fichier.' };
      this.render();
    };
    reader.readAsText(file, 'UTF-8');
  }

  private async handleDeleteRecord(recordId: string): Promise<void> {
    if (!isFirebaseAdminSignedIn()) return;
    try {
      await deleteDataExecutionRecordFromFirestore(recordId);
      this.historyRecords = this.historyRecords.filter((r) => r.id !== recordId);
      if (this.expandedHistoryId === recordId) this.expandedHistoryId = null;
      this.statusMessage = { tone: 'ok', text: `Enregistrement ${recordId} supprimé de Firebase.` };
    } catch (err) {
      this.statusMessage = {
        tone: 'err',
        text: `Échec de suppression : ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    this.render();
  }

  private buildWorkspaceSection(handlers: ReturnType<typeof getExecutionHandlers>): HTMLElement {
    const body = el('div', 'space-y-5');

    // Top metadata row (Title, Type, Action, File import)
    const metaGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');

    const titleWrap = el('label', 'block space-y-1');
    titleWrap.appendChild(el('span', 'text-[10px] font-bold uppercase tracking-[0.14em] text-[#F0D98A]', 'Titre / Référence'));
    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.maxLength = DATA_EXEC_LIMITS.maxTitleLength;
    titleInput.value = this.title;
    titleInput.placeholder = 'Ex. Config pipeline M15, JSON paramètres...';
    titleInput.className =
      'w-full rounded-xl border border-[#D4AF37]/30 bg-[#05070C] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37] transition';
    titleInput.addEventListener('input', () => {
      this.title = titleInput.value;
    });
    titleWrap.appendChild(titleInput);

    const typeWrap = el('label', 'block space-y-1');
    typeWrap.appendChild(el('span', 'text-[10px] font-bold uppercase tracking-[0.14em] text-[#F0D98A]', 'Type de données'));
    const typeSelect = document.createElement('select');
    typeSelect.className =
      'w-full rounded-xl border border-[#D4AF37]/30 bg-[#05070C] px-3 py-2 text-xs text-white focus:outline-none focus:border-[#D4AF37] transition';
    const typeOptions: Array<{ value: 'AUTO' | DataInputType; label: string }> = [
      { value: 'AUTO', label: 'Détection automatique' },
      { value: 'TEXT', label: 'Texte libre' },
      { value: 'JSON', label: 'JSON structuré' },
      { value: 'PARAMS', label: 'Paramètres (clé=valeur)' },
      { value: 'INSTRUCTION', label: 'Instruction déclarative' },
      { value: 'FILE', label: 'Fichier importé' },
    ];
    for (const opt of typeOptions) {
      const o = new Option(opt.label, opt.value, false, this.selectedType === opt.value);
      typeSelect.add(o);
    }
    typeSelect.addEventListener('change', () => {
      this.selectedType = typeSelect.value as 'AUTO' | DataInputType;
    });
    typeWrap.appendChild(typeSelect);

    const actionWrap = el('label', 'block space-y-1');
    actionWrap.appendChild(el('span', 'text-[10px] font-bold uppercase tracking-[0.14em] text-[#F0D98A]', 'Traitement (EXECUTE)'));
    const actionSelect = document.createElement('select');
    actionSelect.className =
      'w-full rounded-xl border border-[#D4AF37]/30 bg-[#05070C] px-3 py-2 text-xs text-white focus:outline-none focus:border-[#D4AF37] transition';
    for (const h of handlers) {
      const o = new Option(`${h.label} (${h.id})`, h.id, false, this.selectedAction === h.id);
      actionSelect.add(o);
    }
    actionSelect.addEventListener('change', () => {
      this.selectedAction = actionSelect.value;
      const descEl = body.querySelector('[data-role="handler-desc"]');
      const picked = handlers.find((h) => h.id === this.selectedAction);
      if (descEl && picked) descEl.textContent = picked.description;
    });
    actionWrap.appendChild(actionSelect);

    metaGrid.append(titleWrap, typeWrap, actionWrap);
    body.appendChild(metaGrid);

    const selectedHandler = handlers.find((h) => h.id === this.selectedAction);
    const handlerDesc = el(
      'p',
      'text-[11px] text-[#CBD5E1]/75 -mt-2 px-1',
      selectedHandler?.description ?? '',
    );
    handlerDesc.setAttribute('data-role', 'handler-desc');
    body.appendChild(handlerDesc);

    // Quick live app modification presets
    const presetBar = el('div', 'flex flex-wrap items-center gap-2 rounded-xl border border-[#D4AF37]/25 bg-[#090C13] px-3 py-2.5');
    presetBar.appendChild(
      el('span', 'text-[10px] font-black uppercase tracking-[0.14em] text-[#D4AF37] mr-1', 'Modifs en direct :'),
    );

    const loadPreset = (label: string, titleStr: string, payload: unknown) => {
      const btn = el(
        'button',
        'rounded-lg border border-[#D4AF37]/35 bg-black/70 px-2.5 py-1 text-[10px] font-bold text-[#F0D98A] hover:border-[#D4AF37] hover:bg-[#D4AF37]/15 transition cursor-pointer',
        label,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.title = titleStr;
        this.selectedType = 'JSON';
        this.selectedAction = 'APPLY_APP_CONFIG';
        this.rawInput = JSON.stringify(payload, null, 2);
        this.sourceFileName = '';
        this.statusMessage = {
          tone: 'ok',
          text: `Modèle « ${label} » chargé. Modifiez les valeurs puis cliquez sur EXECUTE pour appliquer en direct.`,
        };
        this.render();
      });
      return btn;
    };

    const loadCurrentBtn = el(
      'button',
      'rounded-lg border border-emerald-400/45 bg-emerald-500/12 px-2.5 py-1 text-[10px] font-bold text-emerald-200 hover:bg-emerald-500/25 transition cursor-pointer',
      '↓ Config actuelle (Firebase)',
    );
    loadCurrentBtn.type = 'button';
    loadCurrentBtn.addEventListener('click', () => {
      void (async () => {
        const cfg = await loadPublicAppConfigFromFirestore(5000);
        const editable = {
          paymentsEnabled: cfg?.paymentsEnabled ?? true,
          siteSettings: cfg?.siteSettings ?? {},
          featureFlags: cfg?.featureFlags ?? {},
          pageConfig: cfg?.pageConfig ?? {},
          appSettings: cfg?.appSettings ?? {},
        };
        this.title = 'Config live Firebase';
        this.selectedType = 'JSON';
        this.selectedAction = 'APPLY_APP_CONFIG';
        this.rawInput = JSON.stringify(editable, null, 2);
        this.sourceFileName = '';
        this.statusMessage = {
          tone: 'ok',
          text: 'Configuration live actuelle chargée depuis Firebase. Modifiez puis cliquez sur EXECUTE.',
        };
        this.render();
      })();
    });

    presetBar.append(
      loadCurrentBtn,
      loadPreset('Annonce', 'Bannière d’annonce live', LIVE_CONFIG_PRESETS.announcement),
      loadPreset('Modules / Noms', 'Visibilité & libellés des modules', LIVE_CONFIG_PRESETS.modules),
      loadPreset('Thème / Titre', 'Couleurs & titre de l’application', LIVE_CONFIG_PRESETS.theme),
      loadPreset('Maintenance', 'Mode maintenance', LIVE_CONFIG_PRESETS.maintenance),
      loadPreset('Maintenance OFF', 'Désactiver la maintenance', LIVE_CONFIG_PRESETS.maintenanceOff),
      loadPreset('Gratuit / Payant', 'Mode paiement global', LIVE_CONFIG_PRESETS.payments),
    );
    body.appendChild(presetBar);

    // Input textarea + drag & drop file import bar
    const editorCard = el('div', 'rounded-2xl border border-[#D4AF37]/35 bg-[#04060A] p-3.5 space-y-3 transition focus-within:border-[#D4AF37] focus-within:shadow-[0_0_24px_rgba(212,175,55,0.16)]');

    const editorHeader = el('div', 'flex flex-wrap items-center justify-between gap-2');
    const editorLabel = el('div', 'flex items-center gap-2 min-w-0');
    editorLabel.appendChild(el('span', 'text-[11px] font-black uppercase tracking-[0.14em] text-[#F0D98A]', 'Zone de saisie manuelle'));
    if (this.sourceFileName) {
      editorLabel.appendChild(
        el(
          'span',
          'rounded-md border border-[#D4AF37]/45 bg-[#D4AF37]/15 px-2 py-0.5 text-[10px] font-mono text-[#F0D98A] truncate max-w-[220px]',
          `📄 ${this.sourceFileName}`,
        ),
      );
    }

    const importControls = el('div', 'flex flex-wrap items-center gap-2');
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = ACCEPTED_FILE_EXTS;
    fileInput.className = 'hidden';
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) this.handleFileImport(file);
      fileInput.value = '';
    });

    const importBtn = el(
      'button',
      'rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/12 px-3 py-1.5 text-[10px] font-black uppercase tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/25 transition cursor-pointer',
      '↑ Importer un fichier',
    );
    importBtn.type = 'button';
    importBtn.addEventListener('click', () => fileInput.click());

    const charCounter = el(
      'span',
      'text-[10px] font-mono text-[#94A3B8] tabular-nums',
      `${this.rawInput.length.toLocaleString('fr-FR')} / ${DATA_EXEC_LIMITS.maxRawInputLength.toLocaleString('fr-FR')} car.`,
    );

    importControls.append(fileInput, importBtn, charCounter);
    editorHeader.append(editorLabel, importControls);
    editorCard.appendChild(editorHeader);

    const textarea = document.createElement('textarea');
    textarea.rows = 12;
    textarea.value = this.rawInput;
    textarea.placeholder =
      'Collez ici du texte, du JSON, des paramètres (cle=valeur), une instruction structurée\nEx: { "operation": "VALIDATE_JSON", "payload": { "mode": "production", "pairs": ["XAUUSD"] } }';
    textarea.className =
      'w-full min-h-[260px] resize-y rounded-xl border border-white/[0.08] bg-[#020306] p-3.5 font-mono text-xs leading-relaxed text-[#E2E8F0] placeholder:text-slate-600 focus:outline-none focus:border-[#D4AF37]/70';
    textarea.addEventListener('input', () => {
      this.rawInput = textarea.value;
      charCounter.textContent = `${this.rawInput.length.toLocaleString('fr-FR')} / ${DATA_EXEC_LIMITS.maxRawInputLength.toLocaleString('fr-FR')} car.`;
    });

    editorCard.addEventListener('dragover', (e) => {
      e.preventDefault();
      editorCard.classList.add('border-[#D4AF37]');
    });
    editorCard.addEventListener('dragleave', () => {
      editorCard.classList.remove('border-[#D4AF37]');
    });
    editorCard.addEventListener('drop', (e) => {
      e.preventDefault();
      editorCard.classList.remove('border-[#D4AF37]');
      const file = e.dataTransfer?.files?.[0];
      if (file) this.handleFileImport(file);
    });

    editorCard.appendChild(textarea);
    body.appendChild(editorCard);

    // Action Buttons: ENREGISTRER, EXECUTE, CLEAR, HISTORY
    const btnBar = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-2.5');

    const mkActionBtn = (label: string, cls: string, disabled: boolean, onClick: () => void) => {
      const b = el(
        'button',
        `rounded-xl px-4 py-3 text-xs font-black tracking-[0.14em] uppercase border transition-all duration-200 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed active:scale-[0.98] ${cls}`,
        label,
      );
      b.type = 'button';
      b.disabled = disabled;
      b.addEventListener('click', onClick);
      return b;
    };

    btnBar.append(
      mkActionBtn(
        this.busy ? 'EN COURS…' : 'ENREGISTRER',
        'border-[#D4AF37] bg-[#D4AF37]/18 text-[#F0D98A] hover:bg-[#D4AF37]/30 shadow-[0_0_16px_rgba(212,175,55,0.2)]',
        this.busy,
        () => void this.handleSave(),
      ),
      mkActionBtn(
        this.busy ? 'EXÉCUTION…' : 'EXECUTE',
        'border-[#F0D98A] bg-gradient-to-r from-[#B88A1E] via-[#D4AF37] to-[#F0D98A] text-[#05070C] hover:brightness-110 shadow-[0_0_22px_rgba(212,175,55,0.35)]',
        this.busy,
        () => void this.handleExecute(),
      ),
      mkActionBtn(
        'CLEAR',
        'border-white/20 bg-white/[0.04] text-[#E2E8F0] hover:border-rose-400/50 hover:text-rose-200',
        this.busy,
        () => this.handleClear(),
      ),
      mkActionBtn(
        `HISTORY (${this.historyRecords.length})`,
        'border-[#D4AF37]/45 bg-[#090B12] text-[#F0D98A] hover:border-[#D4AF37] hover:bg-[#14110A]',
        false,
        () => {
          this.activeView = 'history';
          this.render();
          void this.loadHistory();
        },
      ),
    );
    body.appendChild(btnBar);

    // Results panel
    const resultCard = el('div', 'rounded-2xl border border-[#D4AF37]/35 bg-[#04060A] overflow-hidden');
    const resultHead = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-[#D4AF37]/20 bg-[#0B0D14] px-4 py-3');
    resultHead.appendChild(el('span', 'text-[11px] font-black uppercase tracking-[0.14em] text-[#F0D98A]', 'Zone de résultats & diagnostic'));

    if (this.activeResult) {
      const rightMeta = el('div', 'flex flex-wrap items-center gap-2');
      rightMeta.appendChild(
        el(
          'span',
          `rounded-md border px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${STATUS_BADGE_STYLES[this.activeResult.status]}`,
          this.activeResult.status,
        ),
      );
      rightMeta.appendChild(
        el('span', 'text-[10px] font-mono text-[#94A3B8]', `${this.activeResult.durationMs} ms · ${this.activeResult.action}`),
      );
      if (this.activeResult.output) {
        const copyBtn = el(
          'button',
          'rounded-md border border-white/15 bg-white/5 px-2.5 py-0.5 text-[10px] font-bold text-[#E2E8F0] hover:border-[#D4AF37]/50 cursor-pointer',
          'Copier',
        );
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', () => {
          void navigator.clipboard?.writeText(this.activeResult?.output ?? '');
          copyBtn.textContent = 'Copié ✓';
          setTimeout(() => {
            copyBtn.textContent = 'Copier';
          }, 1400);
        });
        rightMeta.appendChild(copyBtn);
      }
      resultHead.appendChild(rightMeta);
    }

    resultCard.appendChild(resultHead);

    const resultBody = el('div', 'p-4 space-y-2.5');
    if (!this.activeResult) {
      resultBody.appendChild(
        el(
          'p',
          'text-xs text-[#94A3B8]',
          'Aucun résultat pour le moment. Saisissez des données puis cliquez sur ENREGISTRER ou EXECUTE.',
        ),
      );
    } else {
      resultBody.appendChild(el('div', 'text-xs font-semibold text-white', this.activeResult.summary));
      if (this.activeResult.errorMessage) {
        resultBody.appendChild(
          el(
            'div',
            'rounded-xl border border-rose-400/45 bg-rose-500/10 p-3 font-mono text-[11px] text-rose-200 whitespace-pre-wrap break-words',
            this.activeResult.errorMessage,
          ),
        );
      }
      if (this.activeResult.output) {
        const pre = el(
          'pre',
          'max-h-[380px] overflow-auto rounded-xl border border-white/[0.08] bg-black/85 p-3 font-mono text-[11px] leading-relaxed text-[#E2E8F0] whitespace-pre-wrap break-words',
          this.activeResult.output,
        );
        resultBody.appendChild(pre);
      }
      if (this.activeResult.persistedId) {
        resultBody.appendChild(
          el(
            'div',
            'text-[10px] font-mono text-emerald-300/90',
            `✓ Persisté dans Firebase Firestore : data_execution_records/${this.activeResult.persistedId} (${formatLocalDateTime(this.activeResult.timestampIso)})`,
          ),
        );
      }
    }
    resultCard.appendChild(resultBody);
    body.appendChild(resultCard);

    // Extensibility architecture info
    const archCard = el('div', 'rounded-2xl border border-dashed border-[#D4AF37]/40 bg-[#080704] p-4 space-y-2');
    archCard.appendChild(
      el(
        'div',
        'text-[11px] font-black uppercase tracking-[0.14em] text-[#D4AF37]',
        'Architecture modulaire extensible (Handlers enregistrés)',
      ),
    );
    archCard.appendChild(
      el(
        'p',
        'text-[11px] text-[#CBD5E1]/75 leading-relaxed',
        'Traitement déclaratif strict (aucune exécution de code arbitraire). Les futurs modules NOVEXIA peuvent se connecter en enregistrant un nouveau handler sécurisé via registerExecutionHandler().',
      ),
    );
    const pills = el('div', 'flex flex-wrap gap-1.5 pt-1');
    for (const h of handlers) {
      pills.appendChild(
        el(
          'span',
          'rounded-md border border-[#D4AF37]/30 bg-black/70 px-2 py-0.5 font-mono text-[10px] text-[#F0D98A]',
          h.id,
        ),
      );
    }
    archCard.appendChild(pills);
    body.appendChild(archCard);

    return body;
  }

  private buildHistorySection(): HTMLElement {
    const body = el('div', 'space-y-4');

    const topBar = el('div', 'flex flex-wrap items-center justify-between gap-2');
    topBar.appendChild(
      el('div', 'text-xs font-bold uppercase tracking-[0.14em] text-[#F0D98A]', 'Historique persistant Firebase Firestore'),
    );
    const rightBtns = el('div', 'flex flex-wrap items-center gap-2');
    const refreshBtn = el(
      'button',
      'rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/12 px-3 py-1.5 text-[10px] font-black uppercase tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/25 transition cursor-pointer',
      this.historyLoading ? 'Chargement…' : 'Actualiser',
    );
    refreshBtn.type = 'button';
    refreshBtn.disabled = this.historyLoading;
    refreshBtn.addEventListener('click', () => void this.loadHistory());

    const backBtn = el(
      'button',
      'rounded-lg border border-white/20 bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white hover:border-[#D4AF37]/50 transition cursor-pointer',
      '← Retour à l’éditeur',
    );
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => {
      this.activeView = 'workspace';
      this.render();
    });
    rightBtns.append(refreshBtn, backBtn);
    topBar.appendChild(rightBtns);
    body.appendChild(topBar);

    if (this.historyError) {
      body.appendChild(
        el('div', 'rounded-xl border border-amber-400/45 bg-amber-500/10 p-3 text-xs text-amber-100', this.historyError),
      );
      return body;
    }

    if (this.historyLoading && this.historyRecords.length === 0) {
      body.appendChild(el('p', 'text-xs text-[#F0D98A] animate-pulse', 'Chargement des enregistrements depuis Firestore…'));
      return body;
    }

    if (this.historyRecords.length === 0) {
      body.appendChild(
        el(
          'div',
          'rounded-xl border border-white/[0.08] bg-[#04060A] p-5 text-xs text-[#94A3B8]',
          'Aucune opération enregistrée dans Firebase pour le moment.',
        ),
      );
      return body;
    }

    const list = el('div', 'space-y-3');
    for (const rec of this.historyRecords) {
      const expanded = this.expandedHistoryId === rec.id;
      const card = el(
        'article',
        'rounded-xl border border-[#D4AF37]/28 bg-[#05070C] p-4 space-y-2.5 hover:border-[#D4AF37]/60 transition',
      );

      const head = el('div', 'flex flex-wrap items-start justify-between gap-2');
      const titleBox = el('div', 'min-w-0');
      titleBox.appendChild(el('div', 'text-sm font-bold text-white break-words', rec.title));
      titleBox.appendChild(
        el(
          'div',
          'mt-0.5 font-mono text-[10px] text-[#94A3B8]',
          `${formatLocalDateTime(rec.createdAtIso)} · ${rec.inputType} · ${rec.action} · ${rec.durationMs} ms`,
        ),
      );
      head.appendChild(titleBox);
      head.appendChild(
        el(
          'span',
          `shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${STATUS_BADGE_STYLES[rec.status]}`,
          rec.status,
        ),
      );
      card.appendChild(head);

      card.appendChild(el('div', 'text-xs text-[#E2E8F0]', rec.resultSummary || '—'));
      card.appendChild(
        el('div', 'font-mono text-[10px] text-[#CBD5E1]/70 break-all', `Données envoyées : ${previewText(rec.rawInput, 180)}`),
      );

      if (expanded) {
        const detail = el('div', 'space-y-2 pt-2 border-t border-white/[0.08]');
        detail.appendChild(el('div', 'text-[10px] font-bold uppercase tracking-wider text-[#F0D98A]', 'Données envoyées (complet)'));
        detail.appendChild(
          el(
            'pre',
            'max-h-56 overflow-auto rounded-lg border border-white/10 bg-black/80 p-2.5 font-mono text-[10px] text-[#E2E8F0] whitespace-pre-wrap break-words',
            rec.rawInput || '—',
          ),
        );
        if (rec.errorMessage) {
          detail.appendChild(el('div', 'text-[10px] font-bold uppercase tracking-wider text-rose-300', 'Erreur'));
          detail.appendChild(
            el(
              'pre',
              'rounded-lg border border-rose-400/35 bg-rose-500/10 p-2.5 font-mono text-[10px] text-rose-200 whitespace-pre-wrap break-words',
              rec.errorMessage,
            ),
          );
        }
        if (rec.resultOutput) {
          detail.appendChild(el('div', 'text-[10px] font-bold uppercase tracking-wider text-emerald-300', 'Résultat'));
          detail.appendChild(
            el(
              'pre',
              'max-h-64 overflow-auto rounded-lg border border-emerald-400/25 bg-black/80 p-2.5 font-mono text-[10px] text-emerald-100 whitespace-pre-wrap break-words',
              rec.resultOutput,
            ),
          );
        }
        card.appendChild(detail);
      }

      const actions = el('div', 'flex flex-wrap items-center gap-2 pt-1');
      const toggleBtn = el(
        'button',
        'rounded-lg border border-white/20 bg-white/5 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-[#E2E8F0] hover:border-[#D4AF37]/50 cursor-pointer',
        expanded ? 'Réduire' : 'Voir détails',
      );
      toggleBtn.type = 'button';
      toggleBtn.addEventListener('click', () => {
        this.expandedHistoryId = expanded ? null : rec.id;
        this.render();
      });

      const loadBtn = el(
        'button',
        'rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer',
        'Charger dans l’éditeur',
      );
      loadBtn.type = 'button';
      loadBtn.addEventListener('click', () => {
        this.title = rec.title;
        this.rawInput = rec.rawInput;
        this.sourceFileName = rec.sourceFileName ?? '';
        this.selectedType = rec.inputType;
        if (rec.action !== 'SAVE_ONLY') this.selectedAction = rec.action;
        this.activeView = 'workspace';
        this.statusMessage = { tone: 'ok', text: `Données chargées depuis ${rec.id}.` };
        this.render();
      });

      const delBtn = el(
        'button',
        'rounded-lg border border-rose-400/35 bg-rose-500/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-rose-200 hover:bg-rose-500/25 cursor-pointer',
        'Supprimer',
      );
      delBtn.type = 'button';
      delBtn.addEventListener('click', () => void this.handleDeleteRecord(rec.id));

      actions.append(toggleBtn, loadBtn, delBtn);
      card.appendChild(actions);
      list.appendChild(card);
    }

    body.appendChild(list);
    return body;
  }

  private render(): void {
    const handlers = getExecutionHandlers();
    const firebaseReady = isFirebaseAdminSignedIn();
    this.host.innerHTML = '';

    const shell = el(
      'section',
      'w-full max-w-6xl mx-auto rounded-2xl border border-[#D4AF37]/55 bg-[#05070C] shadow-[0_0_45px_rgba(212,175,55,0.14)] overflow-hidden text-[#F8FAFC]',
    );

    // Header
    const header = el(
      'div',
      'flex flex-wrap items-center justify-between gap-3 border-b border-[#D4AF37]/30 bg-gradient-to-r from-[#090C14] via-[#130F07] to-[#090C14] px-4 sm:px-6 py-4',
    );
    const titleGroup = el('div', 'min-w-0');
    const titleLine = el('div', 'flex items-center gap-2.5');
    titleLine.appendChild(el('span', 'h-2.5 w-2.5 rounded-full bg-[#D4AF37] shadow-[0_0_12px_rgba(212,175,55,0.9)] animate-pulse'));
    titleLine.appendChild(
      el('h2', 'font-[Manrope] text-sm sm:text-base font-black tracking-[0.16em] uppercase text-[#F0D98A]', 'DATA EXECUTION CENTER'),
    );
    titleGroup.appendChild(titleLine);
    titleGroup.appendChild(
      el(
        'p',
        'mt-1 text-[11px] text-[#CBD5E1]/75',
        'Centre administrateur indépendant : saisie manuelle, import de fichiers, traitement déclaratif sécurisé et sauvegarde permanente Firebase.',
      ),
    );

    const statusGroup = el('div', 'flex flex-wrap items-center gap-2');
    statusGroup.appendChild(
      el(
        'span',
        `rounded-lg border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ${
          firebaseReady
            ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
            : 'border-amber-400/50 bg-amber-500/15 text-amber-200'
        }`,
        firebaseReady ? `Firebase Admin OK` : 'Firebase non connecté',
      ),
    );
    if (!firebaseReady) {
      const signInBtn = el(
        'button',
        'rounded-lg border border-[#D4AF37] bg-[#D4AF37]/20 px-3 py-1 text-[10px] font-black uppercase tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/35 transition cursor-pointer',
        'Connecter Google Admin',
      );
      signInBtn.type = 'button';
      signInBtn.addEventListener('click', () => void this.ensureAdminSignIn());
      statusGroup.appendChild(signInBtn);
    }

    header.append(titleGroup, statusGroup);
    shell.appendChild(header);

    // View tabs inside the module
    const subNav = el('div', 'flex flex-wrap gap-2 border-b border-white/[0.08] bg-[#080A10] px-4 sm:px-6 py-2.5');
    const mkTab = (id: 'workspace' | 'history', label: string) => {
      const b = el(
        'button',
        `rounded-lg px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-wider transition cursor-pointer ${
          this.activeView === id
            ? 'bg-[#D4AF37] text-[#05070C]'
            : 'border border-white/15 bg-black/50 text-[#CBD5E1] hover:border-[#D4AF37]/50 hover:text-[#F0D98A]'
        }`,
        label,
      );
      b.type = 'button';
      b.addEventListener('click', () => {
        this.activeView = id;
        this.render();
        if (id === 'history') void this.loadHistory();
      });
      return b;
    };
    subNav.append(mkTab('workspace', 'Éditeur & Exécution'), mkTab('history', `Historique Firebase (${this.historyRecords.length})`));
    shell.appendChild(subNav);

    // Body
    const content = el('div', 'p-4 sm:p-6 space-y-4');
    if (this.statusMessage) {
      const toneCls =
        this.statusMessage.tone === 'ok'
          ? 'border-emerald-400/45 bg-emerald-500/12 text-emerald-200'
          : this.statusMessage.tone === 'warn'
            ? 'border-amber-400/45 bg-amber-500/12 text-amber-100'
            : 'border-rose-400/45 bg-rose-500/12 text-rose-200';
      content.appendChild(el('div', `rounded-xl border px-3.5 py-2.5 text-xs ${toneCls}`, this.statusMessage.text));
    }

    content.appendChild(
      this.activeView === 'workspace' ? this.buildWorkspaceSection(handlers) : this.buildHistorySection(),
    );
    shell.appendChild(content);
    this.host.appendChild(shell);
  }

  dispose(): void {
    this.authUnsub?.();
    this.authUnsub = null;
    this.host.innerHTML = '';
  }
}
