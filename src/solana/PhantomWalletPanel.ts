import { fetchSolanaWalletSnapshot } from './solanaApi.ts';
import {
  SOLANA_DERIVATION_PRESETS,
  decryptSolanaWalletBackup,
  deriveSolanaAccountPreviews,
  deriveSolanaKeypair,
  encryptSolanaWalletBackup,
  formatShortSolanaAddress,
  generateSolanaMnemonic,
  isValidSolanaAddress,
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
  SolanaAccountPreview,
  SolanaDerivationPreset,
  SolanaWalletSnapshot,
} from './types.ts';

type WalletTabMode = 'create' | 'import' | 'readonly';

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
 * Independent tab: PHANTOM WALLET – PHRASE SECRÈTE
 * Phantom-compatible BIP39 (12/24 words) + SLIP-0010 Ed25519 Solana Mainnet wallet manager.
 * ZERO-TRUST: Secrets stay 100% in volatile browser RAM. Backend receives public Base58 addresses ONLY.
 */
export class PhantomWalletPanel {
  private readonly host: HTMLElement;
  private readonly root: HTMLElement;
  private readonly onClose: () => void;

  private mode: WalletTabMode = 'import';
  private preset: SolanaDerivationPreset = 'phantom-standard';
  private accountIndex = 0;

  // Volatile secret state (never stored anywhere, wiped on reset/tab change/dispose)
  private activeMnemonic = '';
  private importDraft = '';
  private revealMnemonic = false;
  private validation: MnemonicValidationResult | null = null;
  private accounts: SolanaAccountPreview[] = [];

  // Public wallet / Mainnet explorer state
  private activePublicAddress = '';
  private readonlyInput = '';
  private walletOrigin: 'LOCAL_PHRASE' | 'READ_ONLY_ADDRESS' | null = null;
  private snapshot: SolanaWalletSnapshot | null = null;
  private loading = false;
  private statusMsg: { kind: 'ok' | 'warn' | 'err'; text: string } | null = null;
  private showBackupExport = false;
  private showBackupImport = false;
  private txConfirmModalOpen = false;

  constructor(host: HTMLElement, opts: { onClose: () => void }) {
    this.host = host;
    this.onClose = opts.onClose;
    this.root = h(
      'div',
      'w-full max-w-full box-border overflow-x-hidden px-3 sm:px-6 py-5 bg-[#05070d] text-[#E5E7EB]',
    );
    this.root.setAttribute('data-phantom-wallet-panel', '1');
    this.host.replaceChildren(this.root);
    this.render();
  }

  public wipeMemory(): void {
    this.activeMnemonic = '';
    this.importDraft = '';
    this.validation = null;
    this.accounts = [];
    this.activePublicAddress = '';
    this.readonlyInput = '';
    this.walletOrigin = null;
    this.snapshot = null;
    this.revealMnemonic = false;
    this.showBackupExport = false;
    this.showBackupImport = false;
    this.txConfirmModalOpen = false;
    this.statusMsg = {
      kind: 'ok',
      text: 'Mémoire volatile effacée : phrase secrète, clés dérivées et données de session supprimées du navigateur.',
    };
    this.render();
  }

  private applyMnemonic(phrase: string, sourceLabel: string): void {
    const val = validateSolanaMnemonic(phrase);
    this.validation = val;
    if (!val.valid) {
      this.statusMsg = { kind: 'err', text: val.error ?? 'Phrase BIP39 invalide.' };
      this.render();
      return;
    }
    this.activeMnemonic = val.normalizedPhrase;
    this.importDraft = '';
    this.walletOrigin = 'LOCAL_PHRASE';
    this.deriveAndSelectAccount(this.accountIndex, false);
    this.statusMsg = {
      kind: 'ok',
      text: `${sourceLabel} (${val.wordCount} mots, checksum SHA-256 valide). Adresse publique dérivée localement sans aucun envoi serveur.`,
    };
    this.render();
    void this.refreshOnChain();
  }

  private deriveAndSelectAccount(index: number, triggerRefresh = true): void {
    if (!this.activeMnemonic) return;
    this.accountIndex = Math.max(0, Math.min(20, index));
    const kp = deriveSolanaKeypair(this.activeMnemonic, this.preset, this.accountIndex);
    try {
      this.activePublicAddress = kp.publicKeyAddress;
    } finally {
      kp.wipe();
    }
    this.accounts = deriveSolanaAccountPreviews(this.activeMnemonic, this.preset, 6);
    if (triggerRefresh) {
      void this.refreshOnChain();
    }
  }

  private async refreshOnChain(): Promise<void> {
    if (!this.activePublicAddress || !isValidSolanaAddress(this.activePublicAddress)) return;
    this.loading = true;
    this.render();
    try {
      this.snapshot = await fetchSolanaWalletSnapshot(this.activePublicAddress);
    } catch (err) {
      this.snapshot = null;
      this.statusMsg = {
        kind: 'warn',
        text:
          err instanceof Error
            ? `Lecture Mainnet indisponible : ${err.message}`
            : 'Impossible de charger les données Solana Mainnet.',
      };
    } finally {
      this.loading = false;
      this.render();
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

    // Header
    const header = h(
      'div',
      'rounded-2xl border border-[#AB9FF2]/45 bg-gradient-to-br from-[#120b26] via-[#05070d] to-[#04141d] p-4 sm:p-6 shadow-[0_0_34px_rgba(171,159,242,0.18)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 min-w-0',
    );
    const titleCol = h('div', 'flex items-start gap-3 min-w-0');
    const logoWrap = h(
      'div',
      'w-12 h-12 rounded-xl border border-[#AB9FF2]/55 bg-[#191133] flex items-center justify-center shrink-0 shadow-[0_0_20px_rgba(171,159,242,0.3)]',
    );
    logoWrap.innerHTML = phantomGhostSvg(26);
    const titleText = h('div', 'min-w-0');
    const badges = h('div', 'flex flex-wrap items-center gap-2 mb-1');
    badges.append(
      h(
        'span',
        'rounded-md border border-[#AB9FF2]/45 bg-[#AB9FF2]/15 px-2 py-0.5 text-[10px] font-black tracking-[0.1em] text-[#E9D5FF]',
        'COMPATIBLE PHANTOM · NON OFFICIEL',
      ),
      h(
        'span',
        'rounded-md border border-[#14F195]/45 bg-[#14F195]/10 px-2 py-0.5 text-[10px] font-black tracking-[0.1em] text-[#14F195]',
        'SOLANA MAINNET',
      ),
      h(
        'span',
        'rounded-md border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2 py-0.5 text-[10px] font-black tracking-[0.1em] text-[#F0D98A]',
        'TRON TRC20 ISOLÉ',
      ),
    );
    const title = h(
      'h1',
      'text-lg sm:text-2xl font-black tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-[#AB9FF2] via-[#F0D98A] to-[#14F195]',
      'PHANTOM WALLET – PHRASE SECRÈTE',
    );
    const sub = h(
      'p',
      'text-xs sm:text-sm text-[#CBD5E1]/85 mt-0.5',
      'Créez ou importez un portefeuille Solana compatible Phantom via sa phrase BIP39 de 12 ou 24 mots. Consultez le solde SOL, les tokens SPL et l’historique Mainnet.',
    );
    titleText.append(badges, title, sub);
    titleCol.append(logoWrap, titleText);

    const hActions = h('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const wipeBtn = h(
      'button',
      'inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-[11px] font-black tracking-wider text-rose-200 hover:bg-rose-500/25 cursor-pointer transition',
    );
    wipeBtn.type = 'button';
    wipeBtn.setAttribute('data-phantom-wipe', '1');
    wipeBtn.innerHTML = trashIconSvg(14);
    wipeBtn.appendChild(document.createTextNode('EFFACER LA MÉMOIRE'));
    wipeBtn.addEventListener('click', () => this.wipeMemory());

    const backBtn = h(
      'button',
      'rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-[11px] font-bold tracking-wider text-[#CBD5E1] hover:border-[#D4AF37]/50 hover:text-[#F0D98A] cursor-pointer transition',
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
      'rounded-xl border border-[#14F195]/30 bg-[#041411] px-4 py-3 text-xs text-[#CBD5E1] flex items-start gap-2.5',
    );
    const sIcon = h('span', 'text-[#14F195] mt-0.5 shrink-0');
    sIcon.innerHTML = shieldLockSvg(16);
    const sText = h(
      'div',
      'leading-relaxed',
      'Protection maximale : votre phrase de récupération est traitée exclusivement en mémoire locale (RAM) du navigateur. Elle n’est jamais envoyée au serveur, à l’administrateur, à Admin Monitor, ni stockée dans localStorage ou des cookies. Seule l’adresse publique Base58 est interrogée en lecture seule sur Solana Mainnet.',
    );
    securityCard.append(sIcon, sText);
    wrap.appendChild(securityCard);

    if (this.statusMsg) {
      const cls =
        this.statusMsg.kind === 'ok'
          ? 'border-[#14F195]/40 bg-[#14F195]/10 text-[#14F195]'
          : this.statusMsg.kind === 'warn'
            ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
            : 'border-rose-500/45 bg-rose-500/10 text-rose-200';
      wrap.appendChild(h('div', `rounded-xl border px-4 py-2.5 text-xs font-semibold ${cls}`, this.statusMsg.text));
    }

    // Mode tabs
    const modeBar = h('div', 'flex flex-wrap gap-2 border-b border-white/10 pb-3');
    const mkMode = (id: WalletTabMode, label: string) => {
      const active = this.mode === id;
      const b = h(
        'button',
        `rounded-xl px-4 py-2 text-xs font-black tracking-wider border cursor-pointer transition ${
          active
            ? 'border-[#AB9FF2] bg-[#7C3AED]/25 text-white shadow-[0_0_16px_rgba(124,58,237,0.3)]'
            : 'border-white/10 bg-[#080c16] text-[#94A3B8] hover:border-[#AB9FF2]/50 hover:text-white'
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
      mkMode('import', 'IMPORTER (PHRASE 12 / 24 MOTS)'),
      mkMode('create', 'CRÉER UN PORTEFEUILLE'),
      mkMode('readonly', 'EXPLORER ADRESSE (LECTURE SEULE)'),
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

    // Loaded Wallet & Mainnet Dashboard
    if (this.activePublicAddress) {
      wrap.appendChild(this.renderWalletDashboard());
    }

    // Encrypted backup import modal/inline block
    if (this.showBackupImport) {
      wrap.appendChild(this.renderBackupImportBox());
    }

    // Explicit transaction confirmation modal
    if (this.txConfirmModalOpen) {
      wrap.appendChild(this.renderTxConfirmModal());
    }

    // Disclaimer footer
    const foot = h(
      'div',
      'rounded-xl border border-white/10 bg-[#070a12] px-4 py-3 text-[11px] text-[#94A3B8] leading-relaxed',
      'Avis de transparence : un portefeuille ne peut jamais être récupéré à partir d’une adresse publique seule. NOVEXIA GOLD IA n’est pas affilié à Phantom Technologies et ne vous demandera jamais de transmettre votre phrase secrète à un administrateur ou à un tiers. Ce module est strictement séparé du portefeuille TRON TRC20.',
    );
    wrap.appendChild(foot);

    this.root.appendChild(wrap);
  }

  private renderImportSection(): HTMLElement {
    const card = h(
      'div',
      'rounded-2xl border border-[#7C3AED]/35 bg-[#080c16] p-4 sm:p-5 flex flex-col gap-3 min-w-0',
    );
    const head = h('div', 'flex flex-wrap items-center justify-between gap-2');
    head.appendChild(
      h('h2', 'text-sm font-black tracking-wider text-white', 'IMPORTER UN PORTEFEUILLE COMPATIBLE PHANTOM'),
    );
    const impBackupBtn = h(
      'button',
      'rounded-lg border border-[#D4AF37]/45 bg-[#D4AF37]/10 px-3 py-1.5 text-[10px] font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/20 cursor-pointer',
      'IMPORTER SAUVEGARDE CHIFFRÉE (.JSON)',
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
        'text-xs text-[#94A3B8]',
        'Saisissez votre phrase de récupération BIP39 de 12 ou 24 mots (séparés par des espaces). Vérification cryptographique SHA-256 checksum 100% locale. Ne collez jamais une adresse publique ici.',
      ),
    );

    const ta = h(
      'textarea',
      'w-full rounded-xl border border-[#7C3AED]/40 bg-[#05070d] p-3 text-xs sm:text-sm font-mono text-white placeholder-[#64748B] focus:border-[#14F195] outline-none resize-y',
    );
    ta.rows = 3;
    ta.placeholder = 'Ex. : word1 word2 word3 ... (12 ou 24 mots anglais BIP39)';
    ta.value = this.importDraft;
    ta.setAttribute('autocomplete', 'off');
    ta.setAttribute('spellcheck', 'false');
    ta.setAttribute('data-phantom-phrase-input', '1');
    ta.addEventListener('input', () => {
      this.importDraft = ta.value;
    });
    card.appendChild(ta);

    const pathRow = h('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3');
    const pWrap = h('label', 'flex flex-col gap-1 text-[10px] font-bold tracking-wider text-[#94A3B8]');
    pWrap.appendChild(document.createTextNode('CHEMIN DE DÉRIVATION'));
    const pSel = h(
      'select',
      'rounded-lg border border-white/15 bg-[#05070d] px-3 py-2 text-xs text-white outline-none focus:border-[#AB9FF2]',
    );
    for (const p of SOLANA_DERIVATION_PRESETS) {
      const opt = h('option', '', p.label);
      opt.value = p.preset;
      opt.selected = this.preset === p.preset;
      pSel.appendChild(opt);
    }
    pSel.addEventListener('change', () => {
      this.preset = pSel.value as SolanaDerivationPreset;
      if (this.activeMnemonic) {
        this.deriveAndSelectAccount(this.accountIndex, true);
        this.render();
      }
    });
    pWrap.appendChild(pSel);

    const accWrap = h('label', 'flex flex-col gap-1 text-[10px] font-bold tracking-wider text-[#94A3B8]');
    accWrap.appendChild(document.createTextNode('COMPTE PHANTOM'));
    const aSel = h(
      'select',
      'rounded-lg border border-white/15 bg-[#05070d] px-3 py-2 text-xs text-white outline-none focus:border-[#AB9FF2]',
    );
    for (let i = 0; i < 6; i++) {
      const opt = h('option', '', `Compte #${i}`);
      opt.value = String(i);
      opt.selected = this.accountIndex === i;
      aSel.appendChild(opt);
    }
    aSel.addEventListener('change', () => {
      this.accountIndex = Number.parseInt(aSel.value, 10) || 0;
      if (this.activeMnemonic) {
        this.deriveAndSelectAccount(this.accountIndex, true);
        this.render();
      }
    });
    accWrap.appendChild(aSel);
    pathRow.append(pWrap, accWrap);
    card.appendChild(pathRow);

    const btnRow = h('div', 'flex flex-wrap gap-2');
    const submitBtn = h(
      'button',
      'rounded-xl border border-[#14F195]/60 bg-gradient-to-r from-[#7C3AED]/45 to-[#00C2FF]/30 px-4 py-2.5 text-xs font-black tracking-wider text-white hover:brightness-110 cursor-pointer shadow-[0_0_18px_rgba(124,58,237,0.28)]',
      'VÉRIFIER & IMPORTER LOCALEMENT',
    );
    submitBtn.type = 'button';
    submitBtn.setAttribute('data-phantom-import-btn', '1');
    submitBtn.addEventListener('click', () => this.applyMnemonic(this.importDraft, 'Portefeuille importé localement'));
    btnRow.appendChild(submitBtn);
    card.appendChild(btnRow);

    return card;
  }

  private renderCreateSection(): HTMLElement {
    const card = h(
      'div',
      'rounded-2xl border border-[#14F195]/35 bg-[#080c16] p-4 sm:p-5 flex flex-col gap-3 min-w-0',
    );
    card.appendChild(
      h('h2', 'text-sm font-black tracking-wider text-white', 'CRÉER UN NOUVEAU PORTEFEUILLE SOLANA (COMPATIBLE PHANTOM)'),
    );
    card.appendChild(
      h(
        'p',
        'text-xs text-[#94A3B8]',
        'Génère localement une nouvelle phrase BIP39 cryptographique (CSPRNG) puis dérive votre adresse publique Solana avec le chemin Phantom Standard m/44\'/501\'/0\'/0\'.',
      ),
    );
    const btns = h('div', 'flex flex-wrap gap-2.5');
    const mk = (n: 12 | 24) => {
      const b = h(
        'button',
        'rounded-xl border border-[#AB9FF2]/55 bg-[#7C3AED]/25 px-4 py-2.5 text-xs font-black tracking-wider text-white hover:bg-[#7C3AED]/40 cursor-pointer',
        `CRÉER (${n} MOTS BIP39)`,
      );
      b.type = 'button';
      b.addEventListener('click', () => {
        this.revealMnemonic = true;
        this.applyMnemonic(generateSolanaMnemonic(n), `Nouveau portefeuille créé`);
      });
      return b;
    };
    btns.append(mk(12), mk(24));
    card.appendChild(btns);

    if (this.activeMnemonic && this.walletOrigin === 'LOCAL_PHRASE' && this.validation) {
      const pBox = h('div', 'rounded-xl border border-[#AB9FF2]/35 bg-[#05070d] p-3 flex flex-col gap-3');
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
        'rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-bold text-[#CBD5E1] cursor-pointer',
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
        const c = h('div', 'rounded-lg border border-white/10 bg-[#080c16] px-2.5 py-1.5 text-xs font-mono flex gap-2');
        c.append(h('span', 'text-[#AB9FF2]/70', `${i + 1}.`), h('span', 'text-white font-bold', this.revealMnemonic ? w : '•••••'));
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
      'rounded-2xl border border-[#00C2FF]/35 bg-[#080c16] p-4 sm:p-5 flex flex-col gap-3 min-w-0',
    );
    card.appendChild(
      h('h2', 'text-sm font-black tracking-wider text-white', 'EXPLORATEUR SOLANA MAINNET (LECTURE SEULE)'),
    );
    card.appendChild(
      h(
        'p',
        'text-xs text-amber-200/90',
        'Important : une adresse publique permet uniquement de consulter le solde, les tokens SPL et les transactions publiques. Elle ne permet JAMAIS de récupérer ou signer un portefeuille.',
      ),
    );
    const row = h('div', 'flex flex-col sm:flex-row gap-2.5');
    const inp = h(
      'input',
      'flex-1 rounded-xl border border-[#00C2FF]/40 bg-[#05070d] px-3 py-2.5 text-xs sm:text-sm font-mono text-white placeholder-[#64748B] outline-none focus:border-[#14F195]',
    );
    inp.placeholder = 'Adresse publique Solana Base58 (32–44 caractères)';
    inp.value = this.readonlyInput;
    inp.addEventListener('input', () => {
      this.readonlyInput = inp.value;
    });
    const btn = h(
      'button',
      'rounded-xl border border-[#00C2FF]/60 bg-[#00C2FF]/20 px-4 py-2.5 text-xs font-black tracking-wider text-[#7DD3FC] hover:bg-[#00C2FF]/30 cursor-pointer shrink-0',
      'CONSULTER MAINNET',
    );
    btn.type = 'button';
    btn.addEventListener('click', () => {
      const clean = this.readonlyInput.trim();
      if (!isValidSolanaAddress(clean)) {
        this.statusMsg = {
          kind: 'err',
          text: 'Adresse Solana invalide (Base58, 32 octets attendus). Vérifiez qu’il ne s’agit pas d’une adresse TRON (T...).',
        };
        this.render();
        return;
      }
      this.activeMnemonic = '';
      this.accounts = [];
      this.walletOrigin = 'READ_ONLY_ADDRESS';
      this.activePublicAddress = clean;
      this.statusMsg = { kind: 'ok', text: 'Mode lecture seule activé sur Solana Mainnet.' };
      void this.refreshOnChain();
    });
    row.append(inp, btn);
    card.appendChild(row);
    return card;
  }

  private renderWalletDashboard(): HTMLElement {
    const container = h('div', 'flex flex-col gap-4 min-w-0');

    // Summary card
    const summary = h(
      'div',
      'rounded-2xl border border-[#14F195]/40 bg-gradient-to-br from-[#061311] via-[#070a14] to-[#120b26] p-4 sm:p-5 flex flex-col gap-4 min-w-0 shadow-[0_0_24px_rgba(20,241,149,0.12)]',
    );
    const sHead = h('div', 'flex flex-wrap items-center justify-between gap-3');
    const sLeft = h('div', 'flex items-center gap-2.5 min-w-0');
    const logo = h('span', 'shrink-0');
    logo.innerHTML = solanaLogoSvg(20);
    const sTitle = h('div', 'min-w-0');
    sTitle.append(
      h(
        'div',
        'text-[10px] font-black tracking-[0.12em] text-[#14F195]',
        this.walletOrigin === 'LOCAL_PHRASE'
          ? `PORTEFEUILLE LOCAL COMPATIBLE PHANTOM · COMPTE #${this.accountIndex}`
          : 'EXPLORATION LECTURE SEULE (SANS CLÉ PRIVÉE)',
      ),
      h('code', 'text-xs sm:text-sm font-mono text-white break-all block mt-0.5', this.activePublicAddress),
    );
    sLeft.append(logo, sTitle);

    const sBtns = h('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const copyB = h(
      'button',
      'rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-bold text-[#CBD5E1] hover:border-[#14F195] cursor-pointer',
      'COPIER',
    );
    copyB.type = 'button';
    copyB.addEventListener('click', () => void this.copyText(this.activePublicAddress, 'Adresse publique'));

    const refB = h(
      'button',
      'rounded-lg border border-[#14F195]/50 bg-[#14F195]/15 px-3 py-1.5 text-[11px] font-bold text-[#14F195] hover:bg-[#14F195]/25 cursor-pointer',
      this.loading ? 'ACTUALISATION…' : 'ACTUALISER',
    );
    refB.type = 'button';
    refB.disabled = this.loading;
    refB.addEventListener('click', () => void this.refreshOnChain());

    const txBtn = h(
      'button',
      'rounded-lg border border-[#AB9FF2]/50 bg-[#7C3AED]/20 px-3 py-1.5 text-[11px] font-bold text-[#E9D5FF] hover:bg-[#7C3AED]/35 cursor-pointer',
      'SÉCURITÉ TRANSACTION',
    );
    txBtn.type = 'button';
    txBtn.addEventListener('click', () => {
      this.txConfirmModalOpen = true;
      this.render();
    });

    const scanA = h(
      'a',
      'rounded-lg border border-[#00C2FF]/45 bg-[#00C2FF]/15 px-3 py-1.5 text-[11px] font-bold text-[#7DD3FC] hover:bg-[#00C2FF]/25',
      'SOLSCAN ↗',
    );
    scanA.href = `https://solscan.io/account/${encodeURIComponent(this.activePublicAddress)}`;
    scanA.target = '_blank';
    scanA.rel = 'noopener noreferrer';

    sBtns.append(copyB, refB, txBtn, scanA);
    sHead.append(sLeft, sBtns);
    summary.appendChild(sHead);

    // Balance metrics
    const metrics = h('div', 'grid grid-cols-1 sm:grid-cols-3 gap-3');
    const mkMetric = (label: string, value: string, sub: string, accent: string) => {
      const m = h('div', 'rounded-xl border border-white/10 bg-black/50 p-3 min-w-0');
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
        this.snapshot ? `${this.snapshot.balanceLamports} lamports` : 'RPC en attente',
        'text-[#14F195]',
      ),
      mkMetric(
        'TOKENS SPL / TOKEN-2022',
        this.snapshot ? String(this.snapshot.splTokens.length) : this.loading ? '…' : '—',
        'Comptes non nuls détectés',
        'text-[#AB9FF2]',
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
        const expBox = h('div', 'rounded-xl border border-[#D4AF37]/35 bg-black/60 p-3 flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end');
        const pw1W = h('label', 'flex-1 flex flex-col gap-1 text-[10px] font-bold text-[#94A3B8]');
        pw1W.appendChild(document.createTextNode('MOT DE PASSE (MIN. 8 CARACTÈRES)'));
        const pw1 = h('input', 'rounded-lg border border-white/15 bg-[#05070d] px-3 py-2 text-xs text-white outline-none focus:border-[#D4AF37]');
        pw1.type = 'password';
        pw1W.appendChild(pw1);
        const pw2W = h('label', 'flex-1 flex flex-col gap-1 text-[10px] font-bold text-[#94A3B8]');
        pw2W.appendChild(document.createTextNode('CONFIRMER'));
        const pw2 = h('input', 'rounded-lg border border-white/15 bg-[#05070d] px-3 py-2 text-xs text-white outline-none focus:border-[#D4AF37]');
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
        expBox.append(pw1W, pw2W, goBtn);
        summary.appendChild(expBox);
      }
    }

    container.appendChild(summary);

    // Multi-account selector when phrase loaded
    if (this.accounts.length > 0) {
      const aCard = h('div', 'rounded-2xl border border-white/10 bg-[#080c16] p-4 flex flex-col gap-2.5 min-w-0');
      aCard.appendChild(h('h3', 'text-xs font-black tracking-wider text-white', 'COMPTES PHANTOM DÉRIVÉS (SÉLECTION RAPIDE)'));
      const aGrid = h('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2');
      for (const acc of this.accounts) {
        const active = acc.accountIndex === this.accountIndex;
        const btn = h(
          'button',
          `rounded-xl border p-2.5 text-left cursor-pointer transition min-w-0 ${
            active
              ? 'border-[#14F195]/60 bg-[#14F195]/10'
              : 'border-white/10 bg-[#05070d] hover:border-[#AB9FF2]/50'
          }`,
        );
        btn.type = 'button';
        btn.append(
          h('div', 'flex items-center justify-between text-[10px] font-black', ''),
        );
        const topLine = btn.firstChild as HTMLElement;
        topLine.append(
          h('span', active ? 'text-[#14F195]' : 'text-[#AB9FF2]', `Compte #${acc.accountIndex}`),
          h('span', 'font-mono text-[#64748B]', acc.path),
        );
        btn.appendChild(
          h('div', 'text-xs font-mono text-white mt-1 truncate', formatShortSolanaAddress(acc.publicKeyAddress, 8, 8)),
        );
        btn.addEventListener('click', () => {
          this.deriveAndSelectAccount(acc.accountIndex, true);
          this.render();
        });
        aGrid.appendChild(btn);
      }
      aCard.appendChild(aGrid);
      container.appendChild(aCard);
    }

    // SPL Tokens
    const splCard = h('div', 'rounded-2xl border border-white/10 bg-[#080c16] p-4 sm:p-5 flex flex-col gap-3 min-w-0');
    splCard.appendChild(h('h3', 'text-sm font-black tracking-wider text-white', 'TOKENS SPL (SOLANA MAINNET)'));
    if (this.snapshot && this.snapshot.splTokens.length > 0) {
      const sc = h('div', 'w-full overflow-x-auto');
      const t = h('table', 'w-full text-left text-xs border-collapse');
      const th = h('tr', 'border-b border-white/10 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Programme', 'Mint', 'Solde', 'Décimales', 'Explorateur'].forEach((c) => th.appendChild(h('th', 'py-2 pr-3 font-bold', c)));
      const tbody = h('tbody', '');
      for (const tok of this.snapshot.splTokens) {
        const tr = h('tr', 'border-b border-white/[0.06]');
        tr.append(
          h('td', 'py-2 pr-3 whitespace-nowrap text-[#AB9FF2] font-bold', tok.program),
          h('td', 'py-2 pr-3 font-mono whitespace-nowrap text-white', formatShortSolanaAddress(tok.mint, 6, 6)),
          h('td', 'py-2 pr-3 font-mono font-bold text-[#14F195] whitespace-nowrap', tok.uiAmountString),
          h('td', 'py-2 pr-3 font-mono text-[#94A3B8] whitespace-nowrap', String(tok.decimals)),
        );
        const tdL = h('td', 'py-2 whitespace-nowrap');
        const link = h('a', 'text-[#7DD3FC] hover:underline font-bold', 'Solscan ↗');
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
          this.loading ? 'Chargement des tokens SPL…' : 'Aucun token SPL avec solde positif détecté pour cette adresse.',
        ),
      );
    }
    container.appendChild(splCard);

    // Recent Transactions
    const txCard = h('div', 'rounded-2xl border border-white/10 bg-[#080c16] p-4 sm:p-5 flex flex-col gap-3 min-w-0');
    txCard.appendChild(h('h3', 'text-sm font-black tracking-wider text-white', 'TRANSACTIONS RÉCENTES (MAINNET-BETA)'));
    if (this.snapshot && this.snapshot.transactions.length > 0) {
      const sc = h('div', 'w-full overflow-x-auto');
      const t = h('table', 'w-full text-left text-xs border-collapse');
      const th = h('tr', 'border-b border-white/10 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Signature', 'Slot', 'Date (UTC)', 'Statut', 'Lien'].forEach((c) => th.appendChild(h('th', 'py-2 pr-3 font-bold', c)));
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
        const link = h('a', 'text-[#7DD3FC] hover:underline font-bold', 'Solscan ↗');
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
          this.loading ? 'Chargement des transactions…' : 'Aucune transaction récente enregistrée sur Solana Mainnet pour cette adresse.',
        ),
      );
    }
    container.appendChild(txCard);

    return container;
  }

  private renderBackupImportBox(): HTMLElement {
    const box = h('div', 'rounded-2xl border border-[#D4AF37]/40 bg-[#0d0a04] p-4 flex flex-col gap-3');
    box.appendChild(h('h3', 'text-xs font-black tracking-wider text-[#F0D98A]', 'DÉCHIFFRER UNE SAUVEGARDE LOCALE (.JSON AES-256-GCM)'));
    const fInput = h('input', 'text-xs text-[#CBD5E1]');
    fInput.type = 'file';
    fInput.accept = '.json,application/json';
    const pw = h('input', 'rounded-lg border border-white/15 bg-[#05070d] px-3 py-2 text-xs text-white outline-none focus:border-[#D4AF37]');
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
    const overlay = h('div', 'fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4');
    const modal = h('div', 'max-w-md w-full rounded-2xl border border-[#AB9FF2]/55 bg-[#080c16] p-5 flex flex-col gap-3 shadow-[0_0_40px_rgba(124,58,237,0.35)]');
    modal.append(
      h('h3', 'text-sm font-black tracking-wider text-[#AB9FF2]', 'PROTECTION & CONFIRMATION DE TRANSACTION'),
      h(
        'p',
        'text-xs text-[#CBD5E1] leading-relaxed',
        'Par mesure de sécurité zero-trust, aucune transaction n’est signée ni diffusée automatiquement par NOVEXIA. Chaque future transaction exige une confirmation explicite de votre part (destinataire, montant exact en SOL/SPL, frais réseau et adresse émettrice).',
      ),
      h(
        'p',
        'text-[11px] text-[#14F195] font-semibold',
        'Statut actuel : ce module fonctionne en mode sécurisé dérivation locale + consultation Mainnet en lecture seule.',
      ),
    );
    const closeB = h(
      'button',
      'self-end rounded-lg border border-[#AB9FF2]/50 bg-[#7C3AED]/25 px-4 py-2 text-xs font-black text-white cursor-pointer hover:bg-[#7C3AED]/40',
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
