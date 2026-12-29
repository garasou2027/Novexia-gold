import { SolanaApiError, fetchSolanaWalletSnapshot } from './solanaApi.ts';
import {
  MAX_SOLANA_ACCOUNT_INDEX,
  SOLANA_COMPATIBILITY_DISCLAIMER,
  SOLANA_DERIVATION_PRESETS,
  classifySolanaVerificationStatus,
  compareSolanaDerivationPaths,
  decryptSolanaWalletBackup,
  deriveDualSolanaAccountPreviews,
  deriveSolanaKeypair,
  encryptSolanaWalletBackup,
  formatShortSolanaAddress,
  generateSolanaMnemonic,
  isValidSolanaAddress,
  normalizeSolanaAccountIndex,
  validateSolanaMnemonic,
} from './solanaCrypto.ts';
import {
  phantomGhostSvg,
  shieldLockSvg,
  solanaLogoSvg,
  trashIconSvg,
} from './solanaIcons.ts';
import type {
  EncryptedSolanaBackup,
  MnemonicValidationResult,
  SolanaDerivationComparisonItem,
  SolanaDerivationPreset,
  SolanaDualDerivationResult,
  SolanaRpcErrorCode,
  SolanaWalletSnapshot,
} from './types.ts';

type WalletTabMode = 'import' | 'create' | 'readonly';

interface LastRpcError {
  code: SolanaRpcErrorCode;
  message: string;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function spinnerSvg(size = 14): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" class="animate-spin shrink-0" aria-hidden="true">
    <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.25" stroke-width="3"></circle>
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
  </svg>`;
}

function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Independent tab: PHANTOM WALLET – COMPATIBILITÉ STANDARD & LEGACY
 * BIP39 (12/24 words) + SLIP-0010 Ed25519 Solana Mainnet wallet compatibility & verification module.
 *
 * SECURITY CONTRACT:
 * - 100% local in-memory cryptography on the user's device.
 * - ZERO secret phrases, seeds, passphrases, or private keys sent to Firebase, backend, logs, or admins.
 * - Backend receives public Base58 Solana addresses ONLY for read-only Mainnet queries.
 */
export class PhantomWalletPanel {
  private readonly host: HTMLElement;
  private readonly root: HTMLElement;
  private readonly onClose: () => void;

  private mode: WalletTabMode = 'import';
  private preset: SolanaDerivationPreset = 'phantom-standard';
  private accountIndex = 0;
  private previewStartIndex = 0;

  // Volatile secret state (never stored in localStorage/sessionStorage/Firebase, cleared on reset/dispose)
  private activeMnemonic = '';
  private activePassphrase = '';
  private importDraft = '';
  private importPassphraseDraft = '';
  private showPassphraseOption = false;
  private revealMnemonic = false;
  private validation: MnemonicValidationResult | null = null;
  private activeComparison: SolanaDualDerivationResult | null = null;
  private dualPreviews: SolanaDerivationComparisonItem[] = [];

  // Public wallet / Mainnet verification state
  private activePublicAddress = '';
  private activeDerivationPath = '';
  private readonlyInput = '';
  private walletOrigin: 'LOCAL_PHRASE' | 'READ_ONLY_ADDRESS' | null = null;
  private snapshot: SolanaWalletSnapshot | null = null;
  private loading = false;
  private lastRpcError: LastRpcError | null = null;
  private activeFetchController: AbortController | null = null;
  private statusMsg: { kind: 'ok' | 'warn' | 'err'; text: string } | null = null;
  private showBackupExport = false;
  private showBackupImport = false;
  private txConfirmModalOpen = false;

  constructor(host: HTMLElement, opts: { onClose: () => void }) {
    this.host = host;
    this.onClose = opts.onClose;
    this.root = h(
      'div',
      'w-full max-w-full box-border overflow-x-hidden px-3 sm:px-6 py-5 bg-[#04060A] text-[#E5E7EB]',
    );
    this.root.setAttribute('data-phantom-wallet-panel', '1');
    this.host.replaceChildren(this.root);
    this.render();
  }

  private cancelInFlightLookup(): void {
    if (this.activeFetchController) {
      this.activeFetchController.abort();
      this.activeFetchController = null;
    }
  }

  public wipeMemory(): void {
    this.cancelInFlightLookup();
    this.activeMnemonic = '';
    this.activePassphrase = '';
    this.importDraft = '';
    this.importPassphraseDraft = '';
    this.validation = null;
    this.activeComparison = null;
    this.dualPreviews = [];
    this.activePublicAddress = '';
    this.activeDerivationPath = '';
    this.readonlyInput = '';
    this.walletOrigin = null;
    this.snapshot = null;
    this.lastRpcError = null;
    this.loading = false;
    this.revealMnemonic = false;
    this.showBackupExport = false;
    this.showBackupImport = false;
    this.txConfirmModalOpen = false;
    this.previewStartIndex = 0;
    this.statusMsg = {
      kind: 'ok',
      text: 'Mémoire volatile effacée : phrase secrète, passphrase, clés dérivées et requêtes actives ont été supprimées du navigateur.',
    };
    this.render();
  }

  private applyMnemonic(
    phrase: string,
    sourceLabel: string,
    passphrase = '',
    clearDraftInputs = true,
  ): void {
    const val = validateSolanaMnemonic(phrase);
    this.validation = val;
    if (!val.valid) {
      this.statusMsg = { kind: 'err', text: val.error ?? 'Phrase BIP39 invalide.' };
      this.render();
      return;
    }

    this.activeMnemonic = val.normalizedPhrase;
    this.activePassphrase = passphrase;
    if (clearDraftInputs) {
      this.importDraft = '';
      this.importPassphraseDraft = '';
    }
    this.walletOrigin = 'LOCAL_PHRASE';
    this.lastRpcError = null;
    this.snapshot = null;
    this.deriveAndSelectAccount(this.accountIndex, this.preset, false);

    const passNote = this.activePassphrase ? ' · passphrase BIP39 active' : '';
    this.statusMsg = {
      kind: 'ok',
      text: `${sourceLabel} (${val.wordCount} mots, checksum SHA-256 valide${passNote}). Comptes Standard et Legacy dérivés localement sans aucun envoi serveur.`,
    };
    this.render();
    void this.refreshOnChain();
  }

  private deriveAndSelectAccount(
    index: number,
    preset: SolanaDerivationPreset = this.preset,
    triggerRefresh = true,
  ): void {
    if (!this.activeMnemonic) return;
    this.accountIndex = normalizeSolanaAccountIndex(index);
    this.preset = preset;

    // Keep preview window containing selected index when jumping to high index
    if (
      this.accountIndex < this.previewStartIndex ||
      this.accountIndex >= this.previewStartIndex + 6
    ) {
      this.previewStartIndex = Math.max(
        0,
        Math.min(MAX_SOLANA_ACCOUNT_INDEX - 5, Math.floor(this.accountIndex / 6) * 6),
      );
    }

    const kp = deriveSolanaKeypair(
      this.activeMnemonic,
      this.preset,
      this.accountIndex,
      this.activePassphrase,
    );
    try {
      this.activePublicAddress = kp.publicKeyAddress;
      this.activeDerivationPath = kp.derivationPath;
    } finally {
      kp.wipe();
    }

    this.activeComparison = compareSolanaDerivationPaths(
      this.activeMnemonic,
      this.accountIndex,
      this.activePassphrase,
    );
    this.dualPreviews = deriveDualSolanaAccountPreviews(
      this.activeMnemonic,
      6,
      this.previewStartIndex,
      this.activePassphrase,
    );

    if (triggerRefresh) {
      this.snapshot = null;
      this.lastRpcError = null;
      void this.refreshOnChain();
    }
  }

  private shiftPreviewWindow(delta: number): void {
    if (!this.activeMnemonic) return;
    this.previewStartIndex = Math.max(
      0,
      Math.min(MAX_SOLANA_ACCOUNT_INDEX - 5, this.previewStartIndex + delta),
    );
    this.dualPreviews = deriveDualSolanaAccountPreviews(
      this.activeMnemonic,
      6,
      this.previewStartIndex,
      this.activePassphrase,
    );
    this.render();
  }

  private async refreshOnChain(): Promise<void> {
    if (!this.activePublicAddress || !isValidSolanaAddress(this.activePublicAddress)) return;

    this.cancelInFlightLookup();
    const controller = new AbortController();
    this.activeFetchController = controller;
    const targetAddress = this.activePublicAddress;

    this.loading = true;
    this.lastRpcError = null;
    this.render();

    try {
      const data = await fetchSolanaWalletSnapshot(targetAddress, controller.signal);
      if (this.activeFetchController !== controller || this.activePublicAddress !== targetAddress) {
        return;
      }
      this.snapshot = data;
      this.lastRpcError = null;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      if (this.activeFetchController !== controller || this.activePublicAddress !== targetAddress) {
        return;
      }
      this.snapshot = null;
      if (err instanceof SolanaApiError) {
        this.lastRpcError = { code: err.code, message: err.message };
        this.statusMsg = { kind: err.code === 'RPC_TIMEOUT' || err.code === 'RPC_RATE_LIMITED' ? 'warn' : 'err', text: err.message };
      } else {
        const msg =
          err instanceof Error
            ? err.message
            : 'Impossible de charger les données publiques Solana Mainnet.';
        this.lastRpcError = { code: 'RPC_UNAVAILABLE', message: msg };
        this.statusMsg = { kind: 'warn', text: `Lecture Mainnet indisponible : ${msg}` };
      }
    } finally {
      if (this.activeFetchController === controller) {
        this.activeFetchController = null;
        this.loading = false;
        this.render();
      }
    }
  }

  private async copyText(val: string, label: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(val);
      this.statusMsg = { kind: 'ok', text: `${label} copié.` };
    } catch {
      this.statusMsg = { kind: 'warn', text: 'Copie automatique bloquée par le navigateur.' };
    }
    this.render();
  }

  private render(): void {
    this.root.replaceChildren();
    const wrap = h('div', 'max-w-5xl mx-auto flex flex-col gap-5 min-w-0');

    // Header — NOVEXIA Gold IA deep black + gold border aesthetic
    const header = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/50 bg-gradient-to-br from-[#120e05] via-[#06080F] to-[#0A0814] p-4 sm:p-6 shadow-[0_0_32px_rgba(212,175,55,0.12)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 min-w-0 transition-all duration-200',
    );
    const titleCol = h('div', 'flex items-start gap-3 min-w-0');
    const logoWrap = h(
      'div',
      'w-12 h-12 rounded-xl border border-[#D4AF37]/60 bg-[#141008] flex items-center justify-center shrink-0 shadow-[0_0_20px_rgba(212,175,55,0.2)]',
    );
    logoWrap.innerHTML = phantomGhostSvg(26);
    const titleText = h('div', 'min-w-0');
    const badges = h('div', 'flex flex-wrap items-center gap-2 mb-1.5');
    badges.append(
      h(
        'span',
        'rounded-md border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-2 py-0.5 text-[10px] font-black tracking-[0.1em] text-[#F0D98A]',
        'STANDARD & LEGACY',
      ),
      h(
        'span',
        'rounded-md border border-[#AB9FF2]/45 bg-[#AB9FF2]/10 px-2 py-0.5 text-[10px] font-black tracking-[0.1em] text-[#E9D5FF]',
        'COMPATIBLE PHANTOM · NON OFFICIEL',
      ),
      h(
        'span',
        'rounded-md border border-[#14F195]/40 bg-[#14F195]/10 px-2 py-0.5 text-[10px] font-black tracking-[0.1em] text-[#14F195]',
        'SOLANA MAINNET',
      ),
    );
    const title = h(
      'h1',
      'text-lg sm:text-2xl font-black tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-[#F0D98A] via-[#D4AF37] to-[#14F195]',
      'PHANTOM SOLANA — COMPATIBILITÉ LEGACY & STANDARD',
    );
    const sub = h(
      'p',
      'text-xs sm:text-sm text-[#CBD5E1]/85 mt-1 leading-relaxed',
      "Dérivation cryptographique locale BIP39 (12/24 mots) + SLIP-0010 Ed25519 pour Phantom Standard (m/44'/501'/i'/0') et Phantom Legacy (m/44'/501'/i'), avec comparaison des comptes et vérification publique sur Solana Mainnet.",
    );
    titleText.append(badges, title, sub);
    titleCol.append(logoWrap, titleText);

    const hActions = h('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const wipeBtn = h(
      'button',
      'inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-[11px] font-black tracking-wider text-rose-200 hover:bg-rose-500/25 cursor-pointer transition-all duration-200',
    );
    wipeBtn.type = 'button';
    wipeBtn.setAttribute('data-phantom-wipe', '1');
    wipeBtn.innerHTML = trashIconSvg(14);
    wipeBtn.appendChild(document.createTextNode('EFFACER LA MÉMOIRE'));
    wipeBtn.addEventListener('click', () => this.wipeMemory());

    const backBtn = h(
      'button',
      'rounded-lg border border-[#D4AF37]/35 bg-[#D4AF37]/10 px-3 py-2 text-[11px] font-bold tracking-wider text-[#F0D98A] hover:border-[#D4AF37] hover:bg-[#D4AF37]/20 cursor-pointer transition-all duration-200',
      'RETOUR GOLD',
    );
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => {
      this.wipeMemory();
      this.onClose();
    });
    hActions.append(wipeBtn, backBtn);
    header.append(titleCol, hActions);
    wrap.appendChild(header);

    // Zero-trust security banner
    const securityCard = h(
      'div',
      'rounded-xl border border-[#D4AF37]/30 bg-[#0A0803] px-4 py-3 text-xs text-[#CBD5E1] flex items-start gap-2.5',
    );
    const sIcon = h('span', 'text-[#F0D98A] mt-0.5 shrink-0');
    sIcon.innerHTML = shieldLockSvg(16);
    const sText = h(
      'div',
      'leading-relaxed',
      'Sécurité absolue (Zero-Trust) : toute dérivation BIP39 / SLIP-0010 s’effectue exclusivement en mémoire locale (RAM) sur votre appareil. Aucune phrase secrète, passphrase ou clé privée n’est jamais envoyée à Firebase, au serveur, dans les logs ou à un administrateur. Seules les adresses publiques Base58 sont vérifiées sur Solana Mainnet.',
    );
    securityCard.append(sIcon, sText);
    wrap.appendChild(securityCard);

    if (this.statusMsg) {
      const cls =
        this.statusMsg.kind === 'ok'
          ? 'border-[#14F195]/40 bg-[#14F195]/10 text-[#14F195]'
          : this.statusMsg.kind === 'warn'
            ? 'border-[#D4AF37]/55 bg-[#D4AF37]/10 text-[#F0D98A]'
            : 'border-rose-500/45 bg-rose-500/10 text-rose-200';
      const msgBox = h(
        'div',
        `rounded-xl border px-4 py-2.5 text-xs font-semibold transition-all duration-200 ${cls}`,
        this.statusMsg.text,
      );
      msgBox.setAttribute('data-phantom-status-banner', this.statusMsg.kind);
      wrap.appendChild(msgBox);
    }

    // Mode tabs
    const modeBar = h('div', 'flex flex-wrap gap-2 border-b border-[#D4AF37]/20 pb-3');
    const mkMode = (id: WalletTabMode, label: string) => {
      const active = this.mode === id;
      const b = h(
        'button',
        `rounded-xl px-4 py-2 text-xs font-black tracking-wider border cursor-pointer transition-all duration-200 ${
          active
            ? 'border-[#D4AF37] bg-gradient-to-r from-[#D4AF37]/25 to-[#D4AF37]/10 text-[#F0D98A] shadow-[0_0_16px_rgba(212,175,55,0.22)]'
            : 'border-white/10 bg-[#080B12] text-[#94A3B8] hover:border-[#D4AF37]/45 hover:text-[#F0D98A]'
        }`,
        label,
      );
      b.type = 'button';
      b.setAttribute('data-phantom-mode', id);
      b.addEventListener('click', () => {
        this.mode = id;
        this.render();
      });
      return b;
    };
    modeBar.append(
      mkMode('import', 'IMPORTER (12 / 24 MOTS)'),
      mkMode('create', 'CRÉER UN PORTEFEUILLE'),
      mkMode('readonly', 'VÉRIFIER UNE ADRESSE (LECTURE SEULE)'),
    );
    wrap.appendChild(modeBar);

    // Mode content
    if (this.mode === 'import') {
      wrap.appendChild(this.renderImportSection());
    } else if (this.mode === 'create') {
      wrap.appendChild(this.renderCreateSection());
    } else {
      wrap.appendChild(this.renderReadonlySection());
    }

    // Side-by-side Standard vs Legacy comparison (only when local phrase is validated)
    if (this.walletOrigin === 'LOCAL_PHRASE' && this.activeComparison) {
      wrap.appendChild(this.renderDualComparisonCard());
    }

    // Loaded Wallet & Mainnet Verification Dashboard
    if (this.activePublicAddress) {
      wrap.appendChild(this.renderWalletDashboard());
    }

    // Encrypted backup import box
    if (this.showBackupImport) {
      wrap.appendChild(this.renderBackupImportBox());
    }

    // Explicit transaction security modal
    if (this.txConfirmModalOpen) {
      wrap.appendChild(this.renderTxConfirmModal());
    }

    // Transparency & Historical Compatibility Disclaimer Footer
    const foot = h(
      'div',
      'rounded-xl border border-[#D4AF37]/25 bg-[#07090F] px-4 py-3.5 text-[11px] text-[#94A3B8] leading-relaxed flex flex-col gap-1.5',
    );
    foot.setAttribute('data-phantom-disclaimer', '1');
    foot.append(
      h(
        'div',
        'font-black tracking-wider text-[#F0D98A] text-[10px]',
        'LIMITES DE COMPATIBILITÉ & TRANSPARENCE',
      ),
      h('p', '', SOLANA_COMPATIBILITY_DISCLAIMER),
      h(
        'p',
        'text-[#94A3B8]/85',
        'Un portefeuille ne peut jamais être récupéré à partir d’une adresse publique seule. NOVEXIA GOLD IA n’est pas affilié à Phantom Technologies et ce module est strictement isolé du portefeuille TRON TRC20.',
      ),
    );
    wrap.appendChild(foot);

    this.root.appendChild(wrap);
  }

  private renderMethodSelectorGrid(onSelect: (preset: SolanaDerivationPreset) => void): HTMLElement {
    const grid = h('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0');
    for (const p of SOLANA_DERIVATION_PRESETS) {
      const selected = this.preset === p.preset;
      const btn = h(
        'button',
        `rounded-xl border p-3.5 text-left cursor-pointer transition-all duration-200 min-w-0 ${
          selected
            ? 'border-[#D4AF37] bg-[#D4AF37]/12 shadow-[0_0_18px_rgba(212,175,55,0.18)]'
            : 'border-white/15 bg-[#05070D] hover:border-[#D4AF37]/50'
        }`,
      );
      btn.type = 'button';
      btn.setAttribute('data-phantom-preset', p.preset);

      const top = h('div', 'flex items-center justify-between gap-2');
      top.append(
        h(
          'span',
          `text-xs font-black tracking-wider ${selected ? 'text-[#F0D98A]' : 'text-white'}`,
          p.shortLabel.toUpperCase(),
        ),
        h(
          'span',
          `rounded px-1.5 py-0.5 text-[9px] font-black tracking-wider shrink-0 ${
            selected
              ? 'border border-[#D4AF37]/60 bg-[#D4AF37]/20 text-[#F0D98A]'
              : 'border border-white/15 bg-white/5 text-[#94A3B8]'
          }`,
          selected ? 'ACTIF' : 'SÉLECTIONNER',
        ),
      );
      const pathText = h(
        'div',
        'font-mono text-xs text-[#14F195] mt-1.5 break-all',
        p.template.replace('{i}', String(this.accountIndex)),
      );
      const desc = h('p', 'text-[11px] text-[#94A3B8] mt-1 leading-snug', p.description);
      btn.append(top, pathText, desc);
      btn.addEventListener('click', () => onSelect(p.preset));
      grid.appendChild(btn);
    }
    return grid;
  }

  private renderImportSection(): HTMLElement {
    const card = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/40 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-4 min-w-0',
    );
    const head = h('div', 'flex flex-wrap items-center justify-between gap-2');
    head.appendChild(
      h(
        'h2',
        'text-sm font-black tracking-wider text-[#F0D98A]',
        'IMPORTER & VÉRIFIER UN PORTEFEUILLE PHANTOM (STANDARD / LEGACY)',
      ),
    );
    const impBackupBtn = h(
      'button',
      'rounded-lg border border-[#D4AF37]/45 bg-[#D4AF37]/10 px-3 py-1.5 text-[10px] font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/20 cursor-pointer transition-all duration-200',
      'SAUVEGARDE CHIFFRÉE (.JSON)',
    );
    impBackupBtn.type = 'button';
    impBackupBtn.addEventListener('click', () => {
      this.showBackupImport = !this.showBackupImport;
      this.render();
    });
    head.appendChild(impBackupBtn);
    card.appendChild(head);

    card.appendChild(
      h(
        'p',
        'text-xs text-[#94A3B8] leading-relaxed',
        'Saisissez votre phrase BIP39 de 12 ou 24 mots anglais. Le checksum SHA-256 est vérifié localement et les DEUX méthodes (Standard et Legacy) sont calculées indépendamment pour détecter toute différence.',
      ),
    );

    const ta = h(
      'textarea',
      'w-full rounded-xl border border-[#D4AF37]/40 bg-[#04060A] p-3 text-xs sm:text-sm font-mono text-white placeholder-[#64748B] focus:border-[#F0D98A] outline-none resize-y transition-colors',
    );
    ta.rows = 3;
    ta.placeholder = 'Ex. : word1 word2 word3 ... (12 ou 24 mots anglais BIP39)';
    ta.value = this.importDraft;
    ta.setAttribute('autocomplete', 'off');
    ta.setAttribute('autocorrect', 'off');
    ta.setAttribute('autocapitalize', 'off');
    ta.setAttribute('spellcheck', 'false');
    ta.setAttribute('data-phantom-phrase-input', '1');
    ta.addEventListener('input', () => {
      this.importDraft = ta.value;
    });
    card.appendChild(ta);

    // Optional BIP39 passphrase toggle + input
    const passToggle = h(
      'button',
      'self-start text-[11px] font-bold text-[#94A3B8] hover:text-[#F0D98A] underline cursor-pointer',
      this.showPassphraseOption
        ? 'Masquer l’option passphrase BIP39'
        : '+ Ajouter une passphrase BIP39 optionnelle (avancé)',
    );
    passToggle.type = 'button';
    passToggle.addEventListener('click', () => {
      this.showPassphraseOption = !this.showPassphraseOption;
      this.render();
    });
    card.appendChild(passToggle);

    let passInputEl: HTMLInputElement | null = null;
    if (this.showPassphraseOption) {
      const pwWrap = h('label', 'flex flex-col gap-1 text-[10px] font-bold tracking-wider text-[#94A3B8]');
      pwWrap.appendChild(document.createTextNode('PASSPHRASE BIP39 OPTIONNELLE (LOCALE UNIQUEMENT)'));
      passInputEl = h(
        'input',
        'w-full sm:max-w-md rounded-xl border border-[#D4AF37]/30 bg-[#04060A] px-3 py-2 text-xs text-white placeholder-[#64748B] outline-none focus:border-[#F0D98A]',
      );
      passInputEl.type = 'password';
      passInputEl.autocomplete = 'off';
      passInputEl.placeholder = 'Laissez vide si votre portefeuille n’en utilise pas';
      passInputEl.value = this.importPassphraseDraft;
      passInputEl.addEventListener('input', () => {
        if (passInputEl) this.importPassphraseDraft = passInputEl.value;
      });
      pwWrap.appendChild(passInputEl);
      card.appendChild(pwWrap);
    }

    // Independent Standard vs Legacy selector cards
    const methodLabel = h('div', 'text-[10px] font-black tracking-wider text-[#F0D98A]');
    methodLabel.textContent = '1. MÉTHODE PRINCIPALE À VÉRIFIER (LES DEUX RESTENT INDÉPENDANTES)';
    card.appendChild(methodLabel);
    card.appendChild(
      this.renderMethodSelectorGrid((preset) => {
        this.preset = preset;
        if (this.activeMnemonic) {
          this.deriveAndSelectAccount(this.accountIndex, preset, true);
        }
        this.render();
      }),
    );

    // Account index selector (0..100 + quick buttons 0..5)
    const idxWrap = h('div', 'flex flex-col gap-2');
    idxWrap.appendChild(
      h('div', 'text-[10px] font-black tracking-wider text-[#F0D98A]', `2. INDEX DE COMPTE (0 À ${MAX_SOLANA_ACCOUNT_INDEX})`),
    );
    const idxRow = h('div', 'flex flex-wrap items-center gap-2');
    const idxInput = h(
      'input',
      'w-24 rounded-lg border border-[#D4AF37]/40 bg-[#04060A] px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-[#F0D98A]',
    );
    idxInput.type = 'number';
    idxInput.min = '0';
    idxInput.max = String(MAX_SOLANA_ACCOUNT_INDEX);
    idxInput.step = '1';
    idxInput.value = String(this.accountIndex);
    idxInput.setAttribute('data-phantom-index-input', '1');
    idxInput.addEventListener('change', () => {
      const next = normalizeSolanaAccountIndex(Number.parseInt(idxInput.value, 10));
      this.accountIndex = next;
      idxInput.value = String(next);
      if (this.activeMnemonic) {
        this.deriveAndSelectAccount(next, this.preset, true);
      }
      this.render();
    });
    idxRow.appendChild(idxInput);

    for (let i = 0; i < 6; i++) {
      const isCurrent = this.accountIndex === i;
      const qb = h(
        'button',
        `rounded-lg border px-2.5 py-1.5 text-[11px] font-mono font-bold cursor-pointer transition-all duration-200 ${
          isCurrent
            ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F0D98A]'
            : 'border-white/10 bg-[#05070D] text-[#94A3B8] hover:border-[#D4AF37]/45 hover:text-white'
        }`,
        `#${i}`,
      );
      qb.type = 'button';
      qb.addEventListener('click', () => {
        this.accountIndex = i;
        if (this.activeMnemonic) {
          this.deriveAndSelectAccount(i, this.preset, true);
        }
        this.render();
      });
      idxRow.appendChild(qb);
    }
    idxWrap.appendChild(idxRow);
    card.appendChild(idxWrap);

    const btnRow = h('div', 'flex flex-wrap gap-2 pt-1');
    const submitBtn = h(
      'button',
      'rounded-xl border border-[#D4AF37] bg-gradient-to-r from-[#D4AF37]/30 via-[#B89228]/25 to-[#14F195]/20 px-5 py-2.5 text-xs font-black tracking-wider text-[#F0D98A] hover:brightness-110 cursor-pointer shadow-[0_0_20px_rgba(212,175,55,0.2)] transition-all duration-200',
      'VÉRIFIER & DÉRIVER (STANDARD + LEGACY)',
    );
    submitBtn.type = 'button';
    submitBtn.setAttribute('data-phantom-import-btn', '1');
    submitBtn.addEventListener('click', () => {
      const rawPhrase = ta.value;
      const rawPass = passInputEl ? passInputEl.value : this.importPassphraseDraft;
      // Clear DOM input values immediately to reduce residual exposure
      ta.value = '';
      if (passInputEl) passInputEl.value = '';
      this.applyMnemonic(rawPhrase, 'Portefeuille importé localement', rawPass, true);
    });
    btnRow.appendChild(submitBtn);
    card.appendChild(btnRow);

    return card;
  }

  private renderDualComparisonCard(): HTMLElement {
    const cmp = this.activeComparison!;
    const card = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/45 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-4 min-w-0 shadow-[0_0_24px_rgba(212,175,55,0.1)]',
    );
    card.setAttribute('data-phantom-comparison', '1');

    const head = h('div', 'flex flex-wrap items-center justify-between gap-2');
    head.append(
      h(
        'h2',
        'text-sm font-black tracking-wider text-[#F0D98A]',
        `COMPARAISON STANDARD vs LEGACY · COMPTE #${cmp.accountIndex}`,
      ),
      h(
        'span',
        `rounded-md border px-2.5 py-0.5 text-[10px] font-black tracking-wider ${
          cmp.differs
            ? 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F0D98A]'
            : 'border-[#14F195]/50 bg-[#14F195]/10 text-[#14F195]'
        }`,
        cmp.differs
          ? 'DIFFÉRENCE DÉTECTÉE (2 CHEMINS INDÉPENDANTS)'
          : 'ADRESSES IDENTIQUES',
      ),
    );
    card.appendChild(head);

    card.appendChild(
      h(
        'p',
        'text-xs text-[#94A3B8] leading-relaxed',
        cmp.differs
          ? "Les chemins Phantom Standard et Phantom Legacy génèrent deux adresses publiques totalement distinctes à partir de la même phrase BIP39. Si vous ne voyez pas vos fonds sur l’un, vérifiez l’autre."
          : 'Les deux chemins ont produit la même adresse publique pour cet index.',
      ),
    );

    const grid = h('div', 'grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0');
    const mkSide = (
      preset: SolanaDerivationPreset,
      title: string,
      path: string,
      address: string,
      accentBorder: string,
    ) => {
      const isSelected = this.preset === preset;
      const box = h(
        'div',
        `rounded-xl border p-3.5 flex flex-col gap-2.5 min-w-0 transition-all duration-200 ${
          isSelected
            ? `${accentBorder} bg-[#D4AF37]/10 shadow-[0_0_16px_rgba(212,175,55,0.16)]`
            : 'border-white/10 bg-[#05070D]'
        }`,
      );
      const top = h('div', 'flex items-center justify-between gap-2');
      top.append(
        h('span', `text-xs font-black tracking-wider ${isSelected ? 'text-[#F0D98A]' : 'text-white'}`, title),
        h(
          'span',
          'font-mono text-[10px] rounded border border-white/15 bg-black/50 px-2 py-0.5 text-[#14F195] shrink-0',
          path,
        ),
      );
      box.appendChild(top);
      box.appendChild(
        h(
          'code',
          'text-xs font-mono text-white break-all bg-black/50 rounded-lg border border-white/10 p-2',
          address,
        ),
      );
      const actRow = h('div', 'flex flex-wrap gap-2');
      const selBtn = h(
        'button',
        `rounded-lg border px-3 py-1.5 text-[11px] font-black tracking-wider cursor-pointer transition-all duration-200 ${
          isSelected
            ? 'border-[#14F195]/60 bg-[#14F195]/15 text-[#14F195]'
            : 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A] hover:bg-[#D4AF37]/25'
        }`,
        isSelected ? 'VÉRIFIÉ / ACTIF' : 'VÉRIFIER SUR MAINNET',
      );
      selBtn.type = 'button';
      selBtn.addEventListener('click', () => {
        this.deriveAndSelectAccount(cmp.accountIndex, preset, true);
      });
      const copyBtn = h(
        'button',
        'rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-bold text-[#CBD5E1] hover:border-[#D4AF37]/50 cursor-pointer',
        'COPIER',
      );
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => void this.copyText(address, `Adresse ${title}`));
      actRow.append(selBtn, copyBtn);
      box.appendChild(actRow);
      return box;
    };

    grid.append(
      mkSide(
        'phantom-standard',
        'PHANTOM STANDARD',
        cmp.standard.path,
        cmp.standard.publicKeyAddress,
        'border-[#D4AF37]',
      ),
      mkSide(
        'phantom-legacy',
        'PHANTOM LEGACY',
        cmp.legacy.path,
        cmp.legacy.publicKeyAddress,
        'border-[#D4AF37]',
      ),
    );
    card.appendChild(grid);

    // Dual preview table across 6 account indices with pagination
    if (this.dualPreviews.length > 0) {
      const listHeader = h('div', 'flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10');
      listHeader.appendChild(
        h(
          'span',
          'text-xs font-black tracking-wider text-white',
          `COMPTES DÉRIVÉS (#${this.previewStartIndex} À #${this.dualPreviews[this.dualPreviews.length - 1]!.accountIndex})`,
        ),
      );
      const nav = h('div', 'flex items-center gap-2');
      const prevBtn = h(
        'button',
        'rounded-lg border border-[#D4AF37]/35 bg-[#04060A] px-2.5 py-1 text-[10px] font-bold text-[#F0D98A] disabled:opacity-35 cursor-pointer',
        '← PRÉCÉDENTS',
      );
      prevBtn.type = 'button';
      prevBtn.disabled = this.previewStartIndex <= 0;
      prevBtn.addEventListener('click', () => this.shiftPreviewWindow(-6));

      const nextBtn = h(
        'button',
        'rounded-lg border border-[#D4AF37]/35 bg-[#04060A] px-2.5 py-1 text-[10px] font-bold text-[#F0D98A] disabled:opacity-35 cursor-pointer',
        'SUIVANTS →',
      );
      nextBtn.type = 'button';
      nextBtn.disabled = this.previewStartIndex + 6 > MAX_SOLANA_ACCOUNT_INDEX;
      nextBtn.addEventListener('click', () => this.shiftPreviewWindow(6));
      nav.append(prevBtn, nextBtn);
      listHeader.appendChild(nav);
      card.appendChild(listHeader);

      const sc = h('div', 'w-full overflow-x-auto');
      const table = h('table', 'w-full text-left text-xs border-collapse');
      const thead = h('thead', '');
      const thRow = h('tr', 'border-b border-[#D4AF37]/25 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Index', "Standard (m/44'/501'/i'/0')", "Legacy (m/44'/501'/i')", 'Comparaison'].forEach((c) =>
        thRow.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)),
      );
      thead.appendChild(thRow);

      const tbody = h('tbody', '');
      for (const row of this.dualPreviews) {
        const tr = h('tr', 'border-b border-white/[0.06]');
        const isIdx = row.accountIndex === this.accountIndex;
        tr.appendChild(
          h(
            'td',
            `py-2 pr-3 font-mono font-black whitespace-nowrap ${isIdx ? 'text-[#F0D98A]' : 'text-[#CBD5E1]'}`,
            `#${row.accountIndex}`,
          ),
        );

        const mkCellBtn = (preset: SolanaDerivationPreset, addr: string) => {
          const td = h('td', 'py-2 pr-3 whitespace-nowrap');
          const activeCell = isIdx && this.preset === preset;
          const b = h(
            'button',
            `font-mono text-xs rounded-lg border px-2 py-1 cursor-pointer transition-all duration-200 ${
              activeCell
                ? 'border-[#14F195]/70 bg-[#14F195]/15 text-[#14F195] font-bold'
                : 'border-white/10 bg-[#04060A] text-white hover:border-[#D4AF37]/60'
            }`,
            formatShortSolanaAddress(addr, 6, 6),
          );
          b.type = 'button';
          b.title = addr;
          b.addEventListener('click', () => {
            this.deriveAndSelectAccount(row.accountIndex, preset, true);
          });
          td.appendChild(b);
          return td;
        };

        tr.append(
          mkCellBtn('phantom-standard', row.standard.publicKeyAddress),
          mkCellBtn('phantom-legacy', row.legacy.publicKeyAddress),
          h(
            'td',
            `py-2 text-[10px] font-black whitespace-nowrap ${row.differs ? 'text-[#F0D98A]' : 'text-[#14F195]'}`,
            row.differs ? 'DIFFÉRENT' : 'IDENTIQUE',
          ),
        );
        tbody.appendChild(tr);
      }

      table.append(thead, tbody);
      sc.appendChild(table);
      card.appendChild(sc);
    }

    return card;
  }

  private renderCreateSection(): HTMLElement {
    const card = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/40 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-3 min-w-0',
    );
    card.appendChild(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', 'CRÉER UN NOUVEAU PORTEFEUILLE SOLANA (COMPATIBLE PHANTOM)'),
    );
    card.appendChild(
      h(
        'p',
        'text-xs text-[#94A3B8]',
        "Génère localement une nouvelle phrase BIP39 cryptographique (CSPRNG), puis affiche les deux dérivations (Phantom Standard m/44'/501'/0'/0' et Legacy m/44'/501'/0') pour une transparence totale.",
      ),
    );
    const btns = h('div', 'flex flex-wrap gap-2.5');
    const mk = (n: 12 | 24) => {
      const b = h(
        'button',
        'rounded-xl border border-[#D4AF37]/60 bg-[#D4AF37]/15 px-4 py-2.5 text-xs font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer transition-all duration-200',
        `CRÉER (${n} MOTS BIP39)`,
      );
      b.type = 'button';
      b.addEventListener('click', () => {
        this.revealMnemonic = true;
        this.accountIndex = 0;
        this.preset = 'phantom-standard';
        this.applyMnemonic(generateSolanaMnemonic(n), 'Nouveau portefeuille créé');
      });
      return b;
    };
    btns.append(mk(12), mk(24));
    card.appendChild(btns);

    if (this.activeMnemonic && this.walletOrigin === 'LOCAL_PHRASE' && this.validation) {
      const pBox = h('div', 'rounded-xl border border-[#D4AF37]/35 bg-[#04060A] p-3 flex flex-col gap-3');
      const top = h('div', 'flex flex-wrap items-center justify-between gap-2');
      top.appendChild(
        h(
          'span',
          'text-[10px] font-black tracking-wider text-[#14F195]',
          `PHRASE ACTIVE (${this.validation.wordCount} MOTS) · CHECKSUM SHA-256 VALIDE`,
        ),
      );
      const tog = h(
        'button',
        'rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-bold text-[#CBD5E1] cursor-pointer hover:border-[#D4AF37]/50',
        this.revealMnemonic ? 'MASQUER' : 'AFFICHER',
      );
      tog.type = 'button';
      tog.addEventListener('click', () => {
        this.revealMnemonic = !this.revealMnemonic;
        this.render();
      });
      top.appendChild(tog);
      pBox.appendChild(top);

      const grid = h('div', 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2');
      this.validation.words.forEach((w, i) => {
        const c = h('div', 'rounded-lg border border-white/10 bg-[#080B12] px-2.5 py-1.5 text-xs font-mono flex gap-2');
        c.append(h('span', 'text-[#F0D98A]/70', `${i + 1}.`), h('span', 'text-white font-bold', this.revealMnemonic ? w : '•••••'));
        grid.appendChild(c);
      });
      pBox.appendChild(grid);
      card.appendChild(pBox);
    }

    return card;
  }

  private renderReadonlySection(): HTMLElement {
    const card = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/40 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-3 min-w-0',
    );
    card.appendChild(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', 'VÉRIFICATION SOLANA MAINNET (ADRESSE PUBLIQUE UNIQUEMENT)'),
    );
    card.appendChild(
      h(
        'p',
        'text-xs text-[#CBD5E1]/90 leading-relaxed',
        'Entrez une adresse publique Solana Base58 pour vérifier son solde, ses tokens SPL et son historique public. Une adresse valide sans transaction ni solde (0 SOL) reste une adresse valide.',
      ),
    );
    const row = h('div', 'flex flex-col sm:flex-row gap-2.5');
    const inp = h(
      'input',
      'flex-1 rounded-xl border border-[#D4AF37]/40 bg-[#04060A] px-3 py-2.5 text-xs sm:text-sm font-mono text-white placeholder-[#64748B] outline-none focus:border-[#F0D98A]',
    );
    inp.placeholder = 'Adresse publique Solana Base58 (32–44 caractères)';
    inp.setAttribute('data-phantom-readonly-input', '1');
    inp.value = this.readonlyInput;
    inp.addEventListener('input', () => {
      this.readonlyInput = inp.value;
    });
    const btn = h(
      'button',
      'rounded-xl border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-2.5 text-xs font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/30 cursor-pointer shrink-0 transition-all duration-200',
      'VÉRIFIER MAINNET',
    );
    btn.type = 'button';
    btn.setAttribute('data-phantom-readonly-btn', '1');
    btn.addEventListener('click', () => {
      const clean = this.readonlyInput.trim();
      if (!isValidSolanaAddress(clean)) {
        this.lastRpcError = {
          code: 'INVALID_SOLANA_ADDRESS',
          message:
            'Adresse publique Solana invalide (format Base58, 32 octets attendus). Vérifiez qu’il ne s’agit pas d’une adresse TRON (T...) ou BTC.',
        };
        this.statusMsg = { kind: 'err', text: this.lastRpcError.message };
        this.render();
        return;
      }
      this.activeMnemonic = '';
      this.activePassphrase = '';
      this.activeComparison = null;
      this.dualPreviews = [];
      this.walletOrigin = 'READ_ONLY_ADDRESS';
      this.activePublicAddress = clean;
      this.activeDerivationPath = 'Adresse publique directe';
      this.snapshot = null;
      this.lastRpcError = null;
      this.statusMsg = { kind: 'ok', text: 'Adresse Base58 valide. Vérification en lecture seule sur Solana Mainnet…' };
      void this.refreshOnChain();
    });
    row.append(inp, btn);
    card.appendChild(row);
    return card;
  }

  private renderVerificationStatusBadge(): HTMLElement {
    const badgeWrap = h('div', 'rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs transition-all duration-200');
    badgeWrap.setAttribute('data-phantom-verification-badge', '1');

    if (this.loading) {
      badgeWrap.className += ' border-[#D4AF37]/50 bg-[#D4AF37]/10 text-[#F0D98A]';
      const left = h('div', 'flex items-center gap-2 font-black tracking-wider');
      left.innerHTML = `${spinnerSvg(14)}<span>VÉRIFICATION SOLANA MAINNET EN COURS…</span>`;
      badgeWrap.append(left, h('span', 'text-[10px] font-mono text-[#CBD5E1]', 'mainnet-beta'));
      return badgeWrap;
    }

    if (this.lastRpcError) {
      const isTimeoutOrLimit =
        this.lastRpcError.code === 'RPC_TIMEOUT' || this.lastRpcError.code === 'RPC_RATE_LIMITED';
      badgeWrap.className += isTimeoutOrLimit
        ? ' border-amber-400/50 bg-amber-500/10 text-amber-200'
        : ' border-rose-500/50 bg-rose-500/10 text-rose-200';
      const info = h('div', 'flex flex-col gap-0.5 min-w-0');
      info.append(
        h('span', 'font-black tracking-wider', `ÉCHEC DE VÉRIFICATION · ${this.lastRpcError.code}`),
        h('span', 'text-[11px] opacity-90', this.lastRpcError.message),
      );
      const retryB = h(
        'button',
        'rounded-lg border border-current px-3 py-1 text-[10px] font-black tracking-wider cursor-pointer shrink-0 hover:bg-white/10',
        'RÉESSAYER',
      );
      retryB.type = 'button';
      retryB.addEventListener('click', () => void this.refreshOnChain());
      badgeWrap.append(info, retryB);
      return badgeWrap;
    }

    if (this.snapshot) {
      const status =
        this.snapshot.verificationStatus ??
        classifySolanaVerificationStatus({
          balanceLamports: this.snapshot.balanceLamports,
          splTokenCount: this.snapshot.splTokens.length,
          transactionCount: this.snapshot.transactions.length,
        });

      if (status === 'ACTIVE_WITH_HISTORY') {
        badgeWrap.className += ' border-[#14F195]/45 bg-[#14F195]/10 text-[#14F195]';
        badgeWrap.append(
          h('span', 'font-black tracking-wider', '● ADRESSE VALIDE · ACTIVE SUR SOLANA MAINNET'),
          h('span', 'text-[10px] font-mono text-[#CBD5E1]', `Source : ${this.snapshot.rpcSource}`),
        );
      } else {
        badgeWrap.className += ' border-sky-400/45 bg-sky-500/10 text-sky-200';
        const col = h('div', 'flex flex-col gap-0.5');
        col.append(
          h('span', 'font-black tracking-wider', '● ADRESSE VALIDE · SANS HISTORIQUE ON-CHAIN'),
          h(
            'span',
            'text-[11px] text-sky-100/90',
            'Solde de 0 SOL et aucune transaction publique trouvée. Cette adresse est cryptographiquement VALIDE — ce n’est PAS une adresse invalide.',
          ),
        );
        badgeWrap.append(col, h('span', 'text-[10px] font-mono text-[#CBD5E1] shrink-0', `Source : ${this.snapshot.rpcSource}`));
      }
      return badgeWrap;
    }

    badgeWrap.className += ' border-white/15 bg-black/40 text-[#94A3B8]';
    badgeWrap.appendChild(h('span', 'font-bold', 'Adresse publique valide prête pour vérification Solana Mainnet.'));
    return badgeWrap;
  }

  private renderWalletDashboard(): HTMLElement {
    const container = h('div', 'flex flex-col gap-4 min-w-0');

    // Summary card
    const summary = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/45 bg-gradient-to-br from-[#0E0B05] via-[#06080F] to-[#071112] p-4 sm:p-5 flex flex-col gap-4 min-w-0 shadow-[0_0_24px_rgba(212,175,55,0.1)]',
    );
    const sHead = h('div', 'flex flex-wrap items-center justify-between gap-3');
    const sLeft = h('div', 'flex items-center gap-2.5 min-w-0');
    const logo = h('span', 'shrink-0');
    logo.innerHTML = solanaLogoSvg(20);
    const sTitle = h('div', 'min-w-0');
    const methodLabel =
      this.walletOrigin === 'LOCAL_PHRASE'
        ? `${this.preset === 'phantom-legacy' ? 'PHANTOM LEGACY' : 'PHANTOM STANDARD'} · COMPTE #${this.accountIndex} (${this.activeDerivationPath})`
        : 'VÉRIFICATION LECTURE SEULE (ADRESSE PUBLIQUE)';
    sTitle.append(
      h('div', 'text-[10px] font-black tracking-[0.12em] text-[#F0D98A] break-all', methodLabel),
      h('code', 'text-xs sm:text-sm font-mono text-white break-all block mt-0.5', this.activePublicAddress),
    );
    sLeft.append(logo, sTitle);

    const sBtns = h('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const copyB = h(
      'button',
      'rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-bold text-[#CBD5E1] hover:border-[#D4AF37] cursor-pointer',
      'COPIER',
    );
    copyB.type = 'button';
    copyB.addEventListener('click', () => void this.copyText(this.activePublicAddress, 'Adresse publique'));

    const refB = h(
      'button',
      'inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/60 bg-[#D4AF37]/15 px-3 py-1.5 text-[11px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer disabled:opacity-60',
    );
    refB.type = 'button';
    refB.disabled = this.loading;
    if (this.loading) {
      refB.innerHTML = `${spinnerSvg(12)}<span>VÉRIFICATION…</span>`;
    } else {
      refB.textContent = 'ACTUALISER MAINNET';
    }
    refB.addEventListener('click', () => void this.refreshOnChain());

    const txBtn = h(
      'button',
      'rounded-lg border border-[#AB9FF2]/50 bg-[#7C3AED]/15 px-3 py-1.5 text-[11px] font-bold text-[#E9D5FF] hover:bg-[#7C3AED]/30 cursor-pointer',
      'SÉCURITÉ TX',
    );
    txBtn.type = 'button';
    txBtn.addEventListener('click', () => {
      this.txConfirmModalOpen = true;
      this.render();
    });

    const scanA = h(
      'a',
      'rounded-lg border border-[#14F195]/45 bg-[#14F195]/10 px-3 py-1.5 text-[11px] font-bold text-[#14F195] hover:bg-[#14F195]/20',
      'SOLSCAN ↗',
    );
    scanA.href = `https://solscan.io/account/${encodeURIComponent(this.activePublicAddress)}`;
    scanA.target = '_blank';
    scanA.rel = 'noopener noreferrer';

    sBtns.append(copyB, refB, txBtn, scanA);
    sHead.append(sLeft, sBtns);
    summary.appendChild(sHead);

    // Explicit Verification Status Badge
    summary.appendChild(this.renderVerificationStatusBadge());

    // Partial warnings if secondary RPC calls failed while balance succeeded
    if (this.snapshot?.partialWarnings && this.snapshot.partialWarnings.length > 0) {
      const pw = h('div', 'rounded-xl border border-amber-400/40 bg-amber-500/10 px-3.5 py-2 text-[11px] text-amber-200 flex flex-col gap-1');
      pw.appendChild(h('strong', 'tracking-wider', 'VÉRIFICATION PARTIELLE (SOLDE OK) :'));
      for (const w of this.snapshot.partialWarnings) {
        pw.appendChild(h('span', '', `• ${w}`));
      }
      summary.appendChild(pw);
    }

    // Balance metrics
    const metrics = h('div', 'grid grid-cols-1 sm:grid-cols-3 gap-3');
    const mkMetric = (label: string, value: string, sub: string, accent: string) => {
      const m = h('div', 'rounded-xl border border-[#D4AF37]/20 bg-black/55 p-3 min-w-0');
      m.append(
        h('div', 'text-[10px] font-bold tracking-wider text-[#94A3B8]', label),
        h('div', `text-lg sm:text-xl font-black mt-0.5 truncate ${accent}`, value),
        h('div', 'text-[10px] font-mono text-[#64748B] truncate mt-0.5', sub),
      );
      return m;
    };
    metrics.append(
      mkMetric(
        'SOLDE SOL (MAINNET)',
        this.snapshot ? `${this.snapshot.balanceSol} SOL` : this.loading ? 'Chargement…' : '—',
        this.snapshot ? `${this.snapshot.balanceLamports} lamports` : this.lastRpcError ? this.lastRpcError.code : 'En attente',
        'text-[#14F195]',
      ),
      mkMetric(
        'TOKENS SPL / TOKEN-2022',
        this.snapshot ? String(this.snapshot.splTokens.length) : this.loading ? '…' : '—',
        'Comptes non nuls détectés',
        'text-[#E9D5FF]',
      ),
      mkMetric(
        'DERNIÈRE LECTURE RPC',
        this.snapshot ? this.snapshot.rpcSource : this.loading ? 'Connexion…' : '—',
        this.snapshot ? this.snapshot.fetchedAtUtc.replace('T', ' ').slice(0, 19) + ' UTC' : 'Solana mainnet-beta',
        'text-[#F0D98A]',
      ),
    );
    summary.appendChild(metrics);

    // Export encrypted backup (only when local phrase is present)
    if (this.walletOrigin === 'LOCAL_PHRASE' && this.activeMnemonic) {
      const bRow = h('div', 'flex flex-wrap items-center gap-2 pt-1');
      const expBtn = h(
        'button',
        'rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-3 py-1.5 text-[11px] font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer',
        this.showBackupExport ? 'FERMER EXPORT CHIFFRÉ' : 'EXPORTER SAUVEGARDE CHIFFRÉE (AES-256-GCM)',
      );
      expBtn.type = 'button';
      expBtn.addEventListener('click', () => {
        this.showBackupExport = !this.showBackupExport;
        this.render();
      });
      bRow.appendChild(expBtn);
      summary.appendChild(bRow);

      if (this.showBackupExport) {
        const expBox = h('div', 'rounded-xl border border-[#D4AF37]/35 bg-black/60 p-3 flex flex-col gap-2.5');
        if (this.activePassphrase) {
          expBox.appendChild(
            h(
              'p',
              'text-[11px] text-amber-200',
              'Note : la sauvegarde chiffrée contient uniquement la phrase BIP39 (pas la passphrase optionnelle). Conservez votre passphrase séparément.',
            ),
          );
        }
        const formRow = h('div', 'flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end');
        const pw1W = h('label', 'flex-1 flex flex-col gap-1 text-[10px] font-bold text-[#94A3B8]');
        pw1W.appendChild(document.createTextNode('MOT DE PASSE (MIN. 8 CARACTÈRES)'));
        const pw1 = h('input', 'rounded-lg border border-white/15 bg-[#04060A] px-3 py-2 text-xs text-white outline-none focus:border-[#D4AF37]');
        pw1.type = 'password';
        pw1W.appendChild(pw1);
        const pw2W = h('label', 'flex-1 flex flex-col gap-1 text-[10px] font-bold text-[#94A3B8]');
        pw2W.appendChild(document.createTextNode('CONFIRMER'));
        const pw2 = h('input', 'rounded-lg border border-white/15 bg-[#04060A] px-3 py-2 text-xs text-white outline-none focus:border-[#D4AF37]');
        pw2.type = 'password';
        pw2W.appendChild(pw2);
        const goBtn = h(
          'button',
          'rounded-lg border border-[#D4AF37] bg-[#D4AF37]/25 px-4 py-2 text-xs font-black text-[#F0D98A] cursor-pointer shrink-0',
          'CHIFFRER & TÉLÉCHARGER',
        );
        goBtn.type = 'button';
        goBtn.addEventListener('click', async () => {
          if (pw1.value.length < 8 || pw1.value !== pw2.value) {
            this.statusMsg = {
              kind: 'err',
              text: 'Utilisez deux mots de passe identiques d’au moins 8 caractères.',
            };
            this.render();
            return;
          }
          try {
            const encrypted = await encryptSolanaWalletBackup({
              mnemonic: this.activeMnemonic,
              password: pw1.value,
              preset: this.preset,
              accountIndex: this.accountIndex,
            });
            pw1.value = '';
            pw2.value = '';
            downloadJsonFile(
              `novexia-phantom-backup-${formatShortSolanaAddress(this.activePublicAddress, 5, 5).replace('…', '-')}.json`,
              encrypted,
            );
            this.showBackupExport = false;
            this.statusMsg = {
              kind: 'ok',
              text: 'Sauvegarde chiffrée AES-256-GCM exportée localement.',
            };
          } catch (err) {
            this.statusMsg = {
              kind: 'err',
              text: err instanceof Error ? err.message : 'Erreur de chiffrement.',
            };
          }
          this.render();
        });
        formRow.append(pw1W, pw2W, goBtn);
        expBox.appendChild(formRow);
        summary.appendChild(expBox);
      }
    }

    container.appendChild(summary);

    // SPL Tokens
    const splCard = h('div', 'rounded-2xl border border-[#D4AF37]/25 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-3 min-w-0');
    splCard.appendChild(h('h3', 'text-sm font-black tracking-wider text-[#F0D98A]', 'TOKENS SPL / TOKEN-2022 (SOLANA MAINNET)'));
    if (this.snapshot && this.snapshot.splTokens.length > 0) {
      const sc = h('div', 'w-full overflow-x-auto');
      const t = h('table', 'w-full text-left text-xs border-collapse');
      const th = h('tr', 'border-b border-[#D4AF37]/20 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Programme', 'Mint', 'Solde', 'Décimales', 'Explorateur'].forEach((c) => th.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)));
      const tbody = h('tbody', '');
      for (const tok of this.snapshot.splTokens) {
        const tr = h('tr', 'border-b border-white/[0.06]');
        tr.append(
          h('td', 'py-2 pr-3 whitespace-nowrap text-[#E9D5FF] font-bold', tok.program),
          h('td', 'py-2 pr-3 font-mono whitespace-nowrap text-white', formatShortSolanaAddress(tok.mint, 6, 6)),
          h('td', 'py-2 pr-3 font-mono font-bold text-[#14F195] whitespace-nowrap', tok.uiAmountString),
          h('td', 'py-2 pr-3 font-mono text-[#94A3B8] whitespace-nowrap', String(tok.decimals)),
        );
        const tdL = h('td', 'py-2 whitespace-nowrap');
        const link = h('a', 'text-[#F0D98A] hover:underline font-bold', 'Solscan ↗');
        link.href = tok.solscanUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        tdL.appendChild(link);
        tr.appendChild(tdL);
        tbody.appendChild(tr);
      }
      t.append(h('thead', ''), tbody);
      t.firstChild!.appendChild(th);
      sc.appendChild(t);
      splCard.appendChild(sc);
    } else {
      splCard.appendChild(
        h(
          'p',
          'text-xs text-[#94A3B8]',
          this.loading
            ? 'Interrogation des tokens SPL sur Solana Mainnet…'
            : this.lastRpcError
              ? 'Données tokens indisponibles suite à une erreur RPC.'
              : 'Aucun token SPL avec solde positif détecté pour cette adresse valide.',
        ),
      );
    }
    container.appendChild(splCard);

    // Recent Transactions
    const txCard = h('div', 'rounded-2xl border border-[#D4AF37]/25 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-3 min-w-0');
    txCard.appendChild(h('h3', 'text-sm font-black tracking-wider text-[#F0D98A]', 'TRANSACTIONS RÉCENTES (MAINNET-BETA)'));
    if (this.snapshot && this.snapshot.transactions.length > 0) {
      const sc = h('div', 'w-full overflow-x-auto');
      const t = h('table', 'w-full text-left text-xs border-collapse');
      const th = h('tr', 'border-b border-[#D4AF37]/20 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Signature', 'Slot', 'Date (UTC)', 'Statut', 'Lien'].forEach((c) => th.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)));
      const tbody = h('tbody', '');
      for (const tx of this.snapshot.transactions) {
        const tr = h('tr', 'border-b border-white/[0.06]');
        const ok = tx.status === 'CONFIRMED';
        tr.append(
          h('td', 'py-2 pr-3 font-mono text-white whitespace-nowrap', formatShortSolanaAddress(tx.signature, 8, 8)),
          h('td', 'py-2 pr-3 font-mono text-[#CBD5E1] whitespace-nowrap', String(tx.slot)),
          h(
            'td',
            'py-2 pr-3 font-mono text-[#94A3B8] whitespace-nowrap',
            tx.blockTimeUtc ? tx.blockTimeUtc.replace('T', ' ').slice(0, 19) : '—',
          ),
          h(
            'td',
            `py-2 pr-3 font-black whitespace-nowrap ${ok ? 'text-[#14F195]' : 'text-rose-400'}`,
            ok ? 'CONFIRMÉE' : 'ÉCHEC',
          ),
        );
        const tdL = h('td', 'py-2 whitespace-nowrap');
        const link = h('a', 'text-[#F0D98A] hover:underline font-bold', 'Solscan ↗');
        link.href = tx.solscanUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        tdL.appendChild(link);
        tr.appendChild(tdL);
        tbody.appendChild(tr);
      }
      t.append(h('thead', ''), tbody);
      t.firstChild!.appendChild(th);
      sc.appendChild(t);
      txCard.appendChild(sc);
    } else {
      txCard.appendChild(
        h(
          'p',
          'text-xs text-[#94A3B8]',
          this.loading
            ? 'Interrogation de l’historique sur Solana Mainnet…'
            : this.lastRpcError
              ? 'Historique indisponible suite à une erreur RPC.'
              : 'Aucune transaction enregistrée sur Solana Mainnet pour cette adresse (adresse valide sans historique).',
        ),
      );
    }
    container.appendChild(txCard);

    return container;
  }

  private renderBackupImportBox(): HTMLElement {
    const box = h('div', 'rounded-2xl border border-[#D4AF37]/45 bg-[#0d0a04] p-4 flex flex-col gap-3');
    box.appendChild(h('h3', 'text-xs font-black tracking-wider text-[#F0D98A]', 'DÉCHIFFRER UNE SAUVEGARDE LOCALE (.JSON AES-256-GCM)'));
    const fInput = h('input', 'text-xs text-[#CBD5E1]');
    fInput.type = 'file';
    fInput.accept = '.json,application/json';
    const pw = h('input', 'rounded-lg border border-white/15 bg-[#04060A] px-3 py-2 text-xs text-white outline-none focus:border-[#D4AF37]');
    pw.type = 'password';
    pw.placeholder = 'Mot de passe de la sauvegarde';
    const row = h('div', 'flex flex-wrap gap-2');
    const decBtn = h('button', 'rounded-lg border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-2 text-xs font-black text-[#F0D98A] cursor-pointer', 'DÉCHIFFRER LOCALEMENT');
    decBtn.type = 'button';
    const cancelBtn = h('button', 'rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs text-[#CBD5E1] cursor-pointer', 'FERMER');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => {
      this.showBackupImport = false;
      this.render();
    });
    decBtn.addEventListener('click', async () => {
      const file = fInput.files?.[0];
      if (!file) {
        this.statusMsg = { kind: 'err', text: 'Sélectionnez un fichier .json de sauvegarde.' };
        this.render();
        return;
      }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as EncryptedSolanaBackup;
        const result = await decryptSolanaWalletBackup(parsed, pw.value);
        pw.value = '';
        this.preset = result.preset;
        this.accountIndex = result.accountIndex;
        this.showBackupImport = false;
        this.applyMnemonic(result.mnemonic, 'Sauvegarde chiffrée déchiffrée localement');
      } catch (err) {
        this.statusMsg = {
          kind: 'err',
          text: err instanceof Error ? err.message : 'Échec du déchiffrement.',
        };
        this.render();
      }
    });
    row.append(decBtn, cancelBtn);
    box.append(fInput, pw, row);
    return box;
  }

  private renderTxConfirmModal(): HTMLElement {
    const overlay = h('div', 'fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4');
    const modal = h('div', 'max-w-md w-full rounded-2xl border border-[#D4AF37]/60 bg-[#080B12] p-5 flex flex-col gap-3 shadow-[0_0_40px_rgba(212,175,55,0.25)]');
    modal.append(
      h('h3', 'text-sm font-black tracking-wider text-[#F0D98A]', 'PROTECTION & CONFIRMATION DE TRANSACTION'),
      h(
        'p',
        'text-xs text-[#CBD5E1] leading-relaxed',
        'Par mesure de sécurité zero-trust, aucune transaction n’est signée ni diffusée automatiquement par NOVEXIA. Ce module effectue exclusivement de la dérivation locale et de la vérification publique en lecture seule sur Solana Mainnet.',
      ),
      h(
        'p',
        'text-[11px] text-[#14F195] font-semibold',
        'Garantie : aucune phrase secrète ne quitte jamais votre appareil.',
      ),
    );
    const closeB = h(
      'button',
      'self-end rounded-lg border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-2 text-xs font-black text-[#F0D98A] cursor-pointer hover:bg-[#D4AF37]/30',
      'J’AI COMPRIS',
    );
    closeB.type = 'button';
    closeB.addEventListener('click', () => {
      this.txConfirmModalOpen = false;
      this.render();
    });
    modal.appendChild(closeB);
    overlay.appendChild(modal);
    return overlay;
  }

  public dispose(): void {
    this.wipeMemory();
    this.root.remove();
  }
}
