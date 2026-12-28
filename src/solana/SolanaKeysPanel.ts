import {
  SOLANA_DERIVATION_PRESETS,
  deriveSolanaAccountPreviews,
  deriveSolanaKeypair,
  encryptSolanaWalletBackup,
  formatShortSolanaAddress,
  generateSolanaMnemonic,
  validateSolanaMnemonic,
} from './solanaCrypto.ts';
import {
  keyIconSvg,
  phantomGhostSvg,
  shieldLockSvg,
  solanaLogoSvg,
  trashIconSvg,
} from './solanaIcons.ts';
import type {
  MnemonicValidationResult,
  SolanaAccountPreview,
  SolanaDerivationPreset,
} from './types.ts';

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
 * Independent tab: SOLANA & KEYS
 * Local-only CSPRNG BIP39 phrase generator, checksum verifier, and SLIP-0010 Ed25519 key derivation.
 */
export class SolanaKeysPanel {
  private readonly host: HTMLElement;
  private readonly root: HTMLElement;
  private readonly onClose: () => void;

  private wordCount: 12 | 24 = 12;
  private preset: SolanaDerivationPreset = 'phantom-standard';
  private accountIndex = 0;
  private phrase = '';
  private validation: MnemonicValidationResult | null = null;
  private revealWords = true;
  private accounts: SolanaAccountPreview[] = [];
  private activePublicAddress = '';
  private activePublicHex = '';
  private activePath = "m/44'/501'/0'/0'";
  private statusMsg: { kind: 'ok' | 'warn' | 'err'; text: string } | null = null;
  private backupOpen = false;

  constructor(host: HTMLElement, opts: { onClose: () => void }) {
    this.host = host;
    this.onClose = opts.onClose;
    this.root = h(
      'div',
      'w-full max-w-full box-border overflow-x-hidden px-3 sm:px-6 py-5 bg-[#05070d] text-[#E5E7EB]',
    );
    this.root.setAttribute('data-solana-keys-panel', '1');
    this.host.replaceChildren(this.root);
    this.render();
  }

  private generate(count: 12 | 24): void {
    this.wordCount = count;
    this.phrase = generateSolanaMnemonic(count);
    this.revealWords = true;
    this.recompute();
    this.statusMsg = {
      kind: 'ok',
      text: `Phrase BIP39 cryptographique de ${count} mots générée localement (CSPRNG). Aucune donnée n’a quitté votre appareil.`,
    };
    this.render();
  }

  private recompute(): void {
    if (!this.phrase.trim()) {
      this.validation = null;
      this.accounts = [];
      this.activePublicAddress = '';
      this.activePublicHex = '';
      return;
    }
    this.validation = validateSolanaMnemonic(this.phrase);
    if (!this.validation.valid) {
      this.accounts = [];
      this.activePublicAddress = '';
      this.activePublicHex = '';
      return;
    }
    const kp = deriveSolanaKeypair(this.validation.normalizedPhrase, this.preset, this.accountIndex);
    try {
      this.activePublicAddress = kp.publicKeyAddress;
      this.activePublicHex = kp.publicKeyHex;
      this.activePath = kp.derivationPath;
    } finally {
      kp.wipe();
    }
    this.accounts = deriveSolanaAccountPreviews(this.validation.normalizedPhrase, this.preset, 6);
  }

  public wipeMemory(): void {
    this.phrase = '';
    this.validation = null;
    this.accounts = [];
    this.activePublicAddress = '';
    this.activePublicHex = '';
    this.backupOpen = false;
    this.statusMsg = {
      kind: 'ok',
      text: 'Mémoire locale effacée : phrase BIP39 et tampons de dérivation réinitialisés.',
    };
    this.render();
  }

  private async copyText(value: string, label: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      this.statusMsg = { kind: 'ok', text: `${label} copié dans le presse-papiers.` };
    } catch {
      this.statusMsg = {
        kind: 'warn',
        text: 'Copie automatique indisponible sur ce navigateur. Sélectionnez le texte manuellement.',
      };
    }
    this.render();
  }

  private render(): void {
    this.root.replaceChildren();
    const wrap = h('div', 'max-w-5xl mx-auto flex flex-col gap-5 min-w-0');

    // Header
    const header = h(
      'div',
      'rounded-2xl border border-[#7C3AED]/45 bg-gradient-to-br from-[#0b0718] via-[#05070d] to-[#041418] p-4 sm:p-6 shadow-[0_0_32px_rgba(124,58,237,0.18)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 min-w-0',
    );
    const titleCol = h('div', 'flex items-start gap-3 min-w-0');
    const logoBox = h(
      'div',
      'w-11 h-11 rounded-xl border border-[#AB9FF2]/45 bg-[#120d26] flex items-center justify-center shrink-0 shadow-[0_0_18px_rgba(171,159,242,0.28)]',
    );
    logoBox.innerHTML = solanaLogoSvg(22);
    const titleText = h('div', 'min-w-0');
    const badgeRow = h('div', 'flex flex-wrap items-center gap-2 mb-1');
    const b1 = h(
      'span',
      'inline-flex items-center gap-1 rounded-md border border-[#14F195]/40 bg-[#14F195]/10 px-2 py-0.5 text-[10px] font-black tracking-[0.12em] text-[#14F195]',
      'SOLANA MAINNET · LOCAL ONLY',
    );
    const b2 = h(
      'span',
      'inline-flex items-center gap-1 rounded-md border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2 py-0.5 text-[10px] font-black tracking-[0.12em] text-[#F0D98A]',
      'SÉPARÉ DE TRON TRC20',
    );
    badgeRow.append(b1, b2);
    const title = h(
      'h1',
      'text-lg sm:text-2xl font-black tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-[#F0D98A] via-[#AB9FF2] to-[#14F195]',
      'SOLANA & KEYS',
    );
    const sub = h(
      'p',
      'text-xs sm:text-sm text-[#CBD5E1]/85 mt-0.5',
      'Générateur cryptographique indépendant BIP39 (12 / 24 mots), vérification SHA-256 checksum et dérivation Ed25519 SLIP-0010 compatible Phantom.',
    );
    titleText.append(badgeRow, title, sub);
    titleCol.append(logoBox, titleText);

    const actions = h('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const wipeBtn = h(
      'button',
      'inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-[11px] font-black tracking-wider text-rose-200 hover:bg-rose-500/25 cursor-pointer transition',
    );
    wipeBtn.type = 'button';
    wipeBtn.setAttribute('data-solana-wipe', '1');
    wipeBtn.innerHTML = trashIconSvg(14);
    wipeBtn.appendChild(document.createTextNode('EFFACER LA MÉMOIRE'));
    wipeBtn.addEventListener('click', () => this.wipeMemory());

    const closeBtn = h(
      'button',
      'rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-[11px] font-bold tracking-wider text-[#CBD5E1] hover:border-[#D4AF37]/50 hover:text-[#F0D98A] cursor-pointer transition',
      'RETOUR GOLD',
    );
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => {
      this.wipeMemory();
      this.onClose();
    });
    actions.append(wipeBtn, closeBtn);
    header.append(titleCol, actions);
    wrap.appendChild(header);

    // Zero-trust & unofficial compatibility notice
    const notice = h(
      'div',
      'rounded-xl border border-[#D4AF37]/35 bg-[#D4AF37]/[0.07] px-4 py-3 text-xs text-[#F0D98A] flex items-start gap-2.5',
    );
    const shieldSpan = h('span', 'mt-0.5 text-[#F0D98A] shrink-0');
    shieldSpan.innerHTML = shieldLockSvg(16);
    const noticeText = h(
      'div',
      'leading-relaxed',
      'Traitement 100% local dans votre navigateur : aucune phrase secrète ni clé privée n’est envoyée au serveur, à l’administrateur, à localStorage, sessionStorage ou aux cookies. NOVEXIA n’est pas une application officielle Phantom — Phantom est cité uniquement comme référence de compatibilité BIP39/SLIP-0010.',
    );
    notice.append(shieldSpan, noticeText);
    wrap.appendChild(notice);

    if (this.statusMsg) {
      const color =
        this.statusMsg.kind === 'ok'
          ? 'border-[#14F195]/40 bg-[#14F195]/10 text-[#14F195]'
          : this.statusMsg.kind === 'warn'
            ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
            : 'border-rose-500/45 bg-rose-500/10 text-rose-200';
      wrap.appendChild(h('div', `rounded-xl border px-4 py-2.5 text-xs font-semibold ${color}`, this.statusMsg.text));
    }

    // Controls Card: Generate 12/24 words + Derivation Path
    const ctrlCard = h(
      'div',
      'rounded-2xl border border-white/10 bg-[#080c16] p-4 sm:p-5 flex flex-col gap-4 min-w-0',
    );
    const genRow = h('div', 'flex flex-wrap items-center justify-between gap-3');
    const genLeft = h('div', 'flex items-center gap-2');
    const kIcon = h('span', 'text-[#AB9FF2]');
    kIcon.innerHTML = keyIconSvg(16);
    genLeft.append(kIcon, h('h2', 'text-sm font-black tracking-wider text-white', '1. GÉNÉRATEUR CSPRNG BIP39'));

    const genBtns = h('div', 'flex flex-wrap gap-2');
    const mkGenBtn = (n: 12 | 24, accent: boolean) => {
      const b = h(
        'button',
        `rounded-xl px-4 py-2 text-xs font-black tracking-wider border cursor-pointer transition ${
          accent
            ? 'border-[#14F195]/60 bg-gradient-to-r from-[#7C3AED]/40 to-[#00C2FF]/25 text-white hover:brightness-110 shadow-[0_0_16px_rgba(20,241,149,0.2)]'
            : 'border-[#AB9FF2]/50 bg-[#AB9FF2]/15 text-[#E9D5FF] hover:bg-[#AB9FF2]/25'
        }`,
        `GÉNÉRER ${n} MOTS (${n === 12 ? '128' : '256'} bits)`,
      );
      b.type = 'button';
      b.setAttribute('data-sol-gen', String(n));
      b.addEventListener('click', () => this.generate(n));
      return b;
    };
    genBtns.append(mkGenBtn(12, false), mkGenBtn(24, true));
    genRow.append(genLeft, genBtns);
    ctrlCard.appendChild(genRow);

    // Derivation selector
    const pathGrid = h('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/10');
    const presetWrap = h('label', 'flex flex-col gap-1 text-[11px] font-bold tracking-wider text-[#94A3B8]');
    presetWrap.appendChild(document.createTextNode('CHEMIN DE DÉRIVATION SOLANA'));
    const presetSelect = h(
      'select',
      'w-full rounded-lg border border-[#7C3AED]/40 bg-[#05070d] px-3 py-2 text-xs text-white focus:border-[#14F195] outline-none',
    );
    for (const p of SOLANA_DERIVATION_PRESETS) {
      const opt = h('option', '', p.label);
      opt.value = p.preset;
      opt.selected = this.preset === p.preset;
      presetSelect.appendChild(opt);
    }
    presetSelect.addEventListener('change', () => {
      this.preset = presetSelect.value as SolanaDerivationPreset;
      this.recompute();
      this.render();
    });
    presetWrap.appendChild(presetSelect);

    const idxWrap = h('label', 'flex flex-col gap-1 text-[11px] font-bold tracking-wider text-[#94A3B8]');
    idxWrap.appendChild(document.createTextNode('INDEX DU COMPTE (PHANTOM MULTI-COMPTES)'));
    const idxSelect = h(
      'select',
      'w-full rounded-lg border border-[#7C3AED]/40 bg-[#05070d] px-3 py-2 text-xs text-white focus:border-[#14F195] outline-none',
    );
    for (let i = 0; i < 6; i++) {
      const opt = h('option', '', `Compte #${i}`);
      opt.value = String(i);
      opt.selected = this.accountIndex === i;
      idxSelect.appendChild(opt);
    }
    idxSelect.addEventListener('change', () => {
      this.accountIndex = Number.parseInt(idxSelect.value, 10) || 0;
      this.recompute();
      this.render();
    });
    idxWrap.appendChild(idxSelect);
    pathGrid.append(presetWrap, idxWrap);
    ctrlCard.appendChild(pathGrid);
    wrap.appendChild(ctrlCard);

    // Generated Phrase Card
    if (this.phrase && this.validation) {
      const phraseCard = h(
        'div',
        'rounded-2xl border border-[#AB9FF2]/40 bg-[#070a14] p-4 sm:p-5 flex flex-col gap-4 shadow-[0_0_24px_rgba(124,58,237,0.12)] min-w-0',
      );
      const top = h('div', 'flex flex-wrap items-center justify-between gap-2');
      const badges = h('div', 'flex flex-wrap items-center gap-2');
      badges.append(
        h(
          'span',
          'rounded-md border border-[#14F195]/45 bg-[#14F195]/10 px-2.5 py-1 text-[10px] font-black tracking-wider text-[#14F195]',
          `CHECKSUM SHA-256 : ${this.validation.checksumValid ? 'VALIDE' : 'INVALIDE'}${this.validation.checksumHex ? ` (0x${this.validation.checksumHex})` : ''}`,
        ),
        h(
          'span',
          'rounded-md border border-[#00C2FF]/40 bg-[#00C2FF]/10 px-2.5 py-1 text-[10px] font-black tracking-wider text-[#7DD3FC]',
          `${this.validation.wordCount} MOTS · ${this.validation.entropyBits ?? 0} BITS ENTROPIE`,
        ),
      );
      const btnRow = h('div', 'flex flex-wrap gap-2');
      const toggleBtn = h(
        'button',
        'rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-bold text-[#CBD5E1] hover:border-[#AB9FF2] cursor-pointer',
        this.revealWords ? 'MASQUER LES MOTS' : 'AFFICHER LES MOTS',
      );
      toggleBtn.type = 'button';
      toggleBtn.addEventListener('click', () => {
        this.revealWords = !this.revealWords;
        this.render();
      });
      const copyBtn = h(
        'button',
        'rounded-lg border border-[#D4AF37]/45 bg-[#D4AF37]/15 px-3 py-1.5 text-[11px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer',
        'COPIER LA PHRASE',
      );
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => void this.copyText(this.phrase, 'Phrase BIP39'));
      btnRow.append(toggleBtn, copyBtn);
      top.append(badges, btnRow);
      phraseCard.appendChild(top);

      const grid = h('div', 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2');
      this.validation.words.forEach((word, idx) => {
        const cell = h(
          'div',
          'rounded-lg border border-[#7C3AED]/30 bg-[#05070d] px-2.5 py-2 flex items-center gap-2 min-w-0',
        );
        cell.appendChild(h('span', 'text-[10px] font-mono text-[#AB9FF2]/75 w-5 shrink-0', `${idx + 1}.`));
        cell.appendChild(
          h(
            'span',
            'text-xs sm:text-sm font-mono font-bold text-white truncate',
            this.revealWords ? word : '•••••',
          ),
        );
        grid.appendChild(cell);
      });
      phraseCard.appendChild(grid);
      phraseCard.appendChild(
        h(
          'p',
          'text-[11px] text-amber-200/85',
          'Attention : notez cette phrase sur papier hors ligne. Ne la partagez jamais avec un administrateur ou un tiers.',
        ),
      );
      wrap.appendChild(phraseCard);

      // Derived Public Address Card
      const addrCard = h(
        'div',
        'rounded-2xl border border-[#14F195]/40 bg-gradient-to-br from-[#061311] via-[#060914] to-[#110a24] p-4 sm:p-5 flex flex-col gap-3 min-w-0',
      );
      const addrHead = h('div', 'flex flex-wrap items-center justify-between gap-2');
      const ahLeft = h('div', 'flex items-center gap-2');
      const gIcon = h('span', '');
      gIcon.innerHTML = phantomGhostSvg(18);
      ahLeft.append(
        gIcon,
        h('h2', 'text-sm font-black tracking-wider text-white', '2. ADRESSE PUBLIQUE SOLANA DÉRIVÉE'),
      );
      ahLeft.appendChild(
        h('span', 'text-[10px] font-mono rounded bg-black/50 border border-white/10 px-2 py-0.5 text-[#14F195]', this.activePath),
      );
      addrHead.appendChild(ahLeft);

      const addrBox = h(
        'div',
        'rounded-xl border border-[#14F195]/30 bg-black/60 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0',
      );
      const addrText = h('code', 'text-xs sm:text-sm font-mono text-[#14F195] break-all min-w-0', this.activePublicAddress);
      addrText.setAttribute('data-sol-derived-address', '1');
      const addrActions = h('div', 'flex flex-wrap items-center gap-2 shrink-0');
      const copyAddr = h(
        'button',
        'rounded-lg border border-[#14F195]/50 bg-[#14F195]/15 px-3 py-1.5 text-[11px] font-bold text-[#14F195] hover:bg-[#14F195]/25 cursor-pointer',
        'COPIER ADRESSE',
      );
      copyAddr.type = 'button';
      copyAddr.addEventListener('click', () => void this.copyText(this.activePublicAddress, 'Adresse Solana'));
      const expLink = h(
        'a',
        'rounded-lg border border-[#00C2FF]/45 bg-[#00C2FF]/15 px-3 py-1.5 text-[11px] font-bold text-[#7DD3FC] hover:bg-[#00C2FF]/25',
        'SOLSCAN ↗',
      );
      expLink.href = `https://solscan.io/account/${encodeURIComponent(this.activePublicAddress)}`;
      expLink.target = '_blank';
      expLink.rel = 'noopener noreferrer';
      addrActions.append(copyAddr, expLink);
      addrBox.append(addrText, addrActions);

      const pubHexLine = h(
        'div',
        'text-[11px] font-mono text-[#94A3B8] break-all',
        `Clé publique Ed25519 (Hex) : ${this.activePublicHex}`,
      );

      // Backup trigger
      const bkpBtn = h(
        'button',
        'self-start rounded-lg border border-[#D4AF37]/45 bg-[#D4AF37]/15 px-3 py-1.5 text-[11px] font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer',
        this.backupOpen ? 'FERMER SAUVEGARDE CHIFFRÉE' : 'EXPORTER SAUVEGARDE CHIFFRÉE (AES-256-GCM)',
      );
      bkpBtn.type = 'button';
      bkpBtn.addEventListener('click', () => {
        this.backupOpen = !this.backupOpen;
        this.render();
      });

      addrCard.append(addrHead, addrBox, pubHexLine, bkpBtn);

      if (this.backupOpen) {
        const bkpBox = h('div', 'rounded-xl border border-[#D4AF37]/30 bg-black/50 p-3 flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end');
        const pw1Wrap = h('label', 'flex-1 flex flex-col gap-1 text-[10px] font-bold text-[#94A3B8]');
        pw1Wrap.appendChild(document.createTextNode('MOT DE PASSE (MIN. 8 CARACTÈRES)'));
        const pw1 = h('input', 'rounded-lg border border-white/15 bg-[#05070d] px-3 py-2 text-xs text-white outline-none focus:border-[#D4AF37]');
        pw1.type = 'password';
        pw1Wrap.appendChild(pw1);

        const pw2Wrap = h('label', 'flex-1 flex flex-col gap-1 text-[10px] font-bold text-[#94A3B8]');
        pw2Wrap.appendChild(document.createTextNode('CONFIRMER'));
        const pw2 = h('input', 'rounded-lg border border-white/15 bg-[#05070d] px-3 py-2 text-xs text-white outline-none focus:border-[#D4AF37]');
        pw2.type = 'password';
        pw2Wrap.appendChild(pw2);

        const doExp = h(
          'button',
          'rounded-lg border border-[#D4AF37] bg-[#D4AF37]/25 px-4 py-2 text-xs font-black text-[#F0D98A] hover:bg-[#D4AF37]/35 cursor-pointer shrink-0',
          'TÉLÉCHARGER .JSON',
        );
        doExp.type = 'button';
        doExp.addEventListener('click', async () => {
          if (pw1.value.length < 8) {
            this.statusMsg = { kind: 'err', text: 'Mot de passe trop court (8 caractères minimum).' };
            this.render();
            return;
          }
          if (pw1.value !== pw2.value) {
            this.statusMsg = { kind: 'err', text: 'Les deux mots de passe ne correspondent pas.' };
            this.render();
            return;
          }
          try {
            const encrypted = await encryptSolanaWalletBackup({
              mnemonic: this.phrase,
              password: pw1.value,
              preset: this.preset,
              accountIndex: this.accountIndex,
            });
            pw1.value = '';
            pw2.value = '';
            downloadJsonFile(
              `novexia-solana-backup-${formatShortSolanaAddress(this.activePublicAddress, 5, 5).replace('…', '-')}.json`,
              encrypted,
            );
            this.statusMsg = {
              kind: 'ok',
              text: 'Sauvegarde chiffrée AES-256-GCM (PBKDF2 310 000 itérations) téléchargée localement.',
            };
            this.backupOpen = false;
          } catch (err) {
            this.statusMsg = {
              kind: 'err',
              text: err instanceof Error ? err.message : 'Erreur lors du chiffrement local.',
            };
          }
          this.render();
        });
        bkpBox.append(pw1Wrap, pw2Wrap, doExp);
        addrCard.appendChild(bkpBox);
      }

      wrap.appendChild(addrCard);

      // Multi-account table
      if (this.accounts.length > 0) {
        const tblCard = h('div', 'rounded-2xl border border-white/10 bg-[#080c16] p-4 sm:p-5 flex flex-col gap-3 min-w-0');
        tblCard.appendChild(
          h('h2', 'text-sm font-black tracking-wider text-white', '3. COMPTES SOLANA DÉRIVÉS (INDEX 0 → 5)'),
        );
        const scroll = h('div', 'w-full overflow-x-auto');
        const table = h('table', 'w-full text-left text-xs border-collapse');
        const thead = h('thead', '');
        const hr = h('tr', 'border-b border-white/10 text-[10px] uppercase tracking-wider text-[#94A3B8]');
        ['Compte', 'Chemin SLIP-0010', 'Adresse publique Base58', 'Action'].forEach((label) => {
          hr.appendChild(h('th', 'py-2 pr-3 font-bold', label));
        });
        thead.appendChild(hr);
        const tbody = h('tbody', '');
        for (const acc of this.accounts) {
          const isCurrent = acc.accountIndex === this.accountIndex;
          const tr = h('tr', `border-b border-white/[0.06] ${isCurrent ? 'bg-[#7C3AED]/15' : ''}`);
          tr.appendChild(h('td', 'py-2 pr-3 font-bold text-[#AB9FF2] whitespace-nowrap', `#${acc.accountIndex}`));
          tr.appendChild(h('td', 'py-2 pr-3 font-mono text-[#CBD5E1] whitespace-nowrap', acc.path));
          tr.appendChild(h('td', 'py-2 pr-3 font-mono text-[#14F195] whitespace-nowrap', formatShortSolanaAddress(acc.publicKeyAddress, 8, 8)));
          const tdAct = h('td', 'py-2 whitespace-nowrap');
          const selBtn = h(
            'button',
            `rounded-md border px-2.5 py-1 text-[10px] font-bold cursor-pointer ${
              isCurrent
                ? 'border-[#14F195]/60 bg-[#14F195]/20 text-[#14F195]'
                : 'border-white/15 bg-white/5 text-[#CBD5E1] hover:border-[#AB9FF2]'
            }`,
            isCurrent ? 'ACTIF' : 'SÉLECTIONNER',
          );
          selBtn.type = 'button';
          selBtn.addEventListener('click', () => {
            this.accountIndex = acc.accountIndex;
            this.recompute();
            this.render();
          });
          tdAct.appendChild(selBtn);
          tr.appendChild(tdAct);
          tbody.appendChild(tr);
        }
        table.append(thead, tbody);
        scroll.appendChild(table);
        tblCard.appendChild(scroll);
        wrap.appendChild(tblCard);
      }
    } else {
      const empty = h(
        'div',
        'rounded-2xl border border-dashed border-[#7C3AED]/40 bg-[#070a14]/70 p-8 text-center flex flex-col items-center gap-2',
      );
      const ic = h('div', 'opacity-80');
      ic.innerHTML = solanaLogoSvg(32);
      empty.append(
        ic,
        h('p', 'text-sm font-bold text-white', 'Aucune phrase active en mémoire'),
        h(
          'p',
          'text-xs text-[#94A3B8] max-w-md',
          'Cliquez sur « GÉNÉRER 12 MOTS » ou « GÉNÉRER 24 MOTS » pour créer une nouvelle phrase BIP39 cryptographique et dériver instantanément vos adresses publiques Solana compatibles Phantom.',
        ),
      );
      wrap.appendChild(empty);
    }

    this.root.appendChild(wrap);
  }

  public dispose(): void {
    this.wipeMemory();
    this.root.remove();
  }
}
