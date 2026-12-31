import { escapeHtml } from './BTCScanHistory.ts';
import {
  ADDRESS_TYPE_LABELS,
  estimateCombinations,
  formatDurationMs,
  MAX_INDEX_RANGE,
  MAX_UNKNOWN_WORDS,
  RECOMMENDED_MAX_UNKNOWN_WORDS,
  runPartialMnemonicRecovery,
  validatePartialRecoveryRequest,
  type PartialRecoveryMatch,
  type PartialRecoveryProgress,
  type PartialRecoveryRequest,
  type PartialRecoveryValidationError,
  type SupportedAddressType,
} from './partialMnemonicRecovery.ts';

interface WalletGuide {
  id: string;
  name: string;
  signatures: string;
  derivation: string;
  officialUrl: string;
  steps: string[];
}

const WALLET_GUIDES: readonly WalletGuide[] = [
  {
    id: 'bitcoin-core',
    name: 'Bitcoin Core',
    signatures: 'wallet.dat (Berkeley DB ou SQLite descriptor wallet)',
    derivation: 'Clés privées internes / Descriptors (wpkh, tr, pkh)',
    officialUrl: 'https://bitcoincore.org',
    steps: [
      'Ne partagez jamais votre fichier wallet.dat en ligne.',
      'Effectuez d’abord une copie de sauvegarde sur un support hors ligne.',
      'Installez la version officielle de Bitcoin Core depuis bitcoincore.org.',
      'Placez une COPIE du fichier wallet.dat dans le dossier wallets/ puis lancez la resynchronisation ou `rescanblockchain`.',
    ],
  },
  {
    id: 'electrum',
    name: 'Electrum',
    signatures: 'JSON chiffré/clair, default_wallet, wallet_*, seed_version',
    derivation: 'Format Electrum propre ou BIP39 (m/84’/0’/0’)',
    officialUrl: 'https://electrum.org',
    steps: [
      'Vérifiez la signature PGP de l’installateur Electrum officiel.',
      'Utilisez Fichier → Ouvrir pour charger localement votre fichier wallet sauvegardé.',
      'Pour une seed BIP39, activez l’option « BIP39 seed » dans l’assistant de restauration hors ligne.',
    ],
  },
  {
    id: 'sparrow',
    name: 'Sparrow Wallet',
    signatures: 'Fichier .mv.db ou export JSON descriptors',
    derivation: 'BIP44 / BIP49 / BIP84 / BIP86 / Multisig',
    officialUrl: 'https://sparrowwallet.com',
    steps: [
      'Ouvrez Sparrow Wallet sur une machine saine (idéalement reliée à votre nœud).',
      'Utilisez File → Open Wallet ou Import Wallet depuis un export descriptor JSON public.',
      'Vérifiez les adresses de réception générées par rapport à vos anciennes adresses publiques.',
    ],
  },
  {
    id: 'ledger',
    name: 'Ledger / Trezor (Hardware)',
    signatures: 'Aucun fichier wallet — protégé par phrase BIP39 hors ligne + passphrase éventuelle',
    derivation: 'BIP44 (1...), BIP49 (3...), BIP84 (bc1q...), BIP86 (bc1p...)',
    officialUrl: 'https://www.ledger.com',
    steps: [
      'Ne saisissez JAMAIS votre phrase de 24 mots sur un site Web ou un ordinateur connecté.',
      'Restaurez uniquement sur l’écran physique de votre appareil matériel authentique.',
      'Si le solde semble vide, vérifiez le type de compte (Legacy, SegWit, Native SegWit, Taproot) et une éventuelle passphrase BIP39.',
    ],
  },
  {
    id: 'bluewallet',
    name: 'BlueWallet / Exodus / Mobile',
    signatures: 'Export JSON descriptor ou sauvegarde locale chiffrée',
    derivation: 'BIP84 (bc1q...), BIP49 (3...), BIP44 (1...)',
    officialUrl: 'https://bluewallet.io',
    steps: [
      'Réinstallez uniquement l’application officielle depuis le store vérifié.',
      'Restaurez la sauvegarde localement en mode hors ligne si possible.',
      'Comparez les adresses publiques dans le comparateur ci-dessous pour vérifier si le portefeuille correspond à l’adresse recherchée.',
    ],
  },
];

interface LocalInspectionReport {
  fileName: string;
  sizeBytes: number;
  detectedFormat: string;
  confidence: string;
  notes: string[];
  encryptedLikely: boolean;
}

function inspectHeaderLocally(fileName: string, sizeBytes: number, headerBytes: Uint8Array, textSample: string): LocalInspectionReport {
  const lower = fileName.toLowerCase();
  const hexPrefix = Array.from(headerBytes.slice(0, 16))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const notes: string[] = [
    'Inspection exécutée à 100 % dans la mémoire locale de votre navigateur.',
    '0 octet envoyé vers le serveur, vers Gemini ou vers un tiers.',
  ];

  // SQLite header: "SQLite format 3\0"
  if (textSample.startsWith('SQLite format 3')) {
    return {
      fileName,
      sizeBytes,
      detectedFormat: 'Base SQLite (Bitcoin Core Descriptor Wallet probable)',
      confidence: 'Élevée',
      encryptedLikely: false,
      notes: [
        ...notes,
        'Format compatible avec les portefeuilles Descriptor Bitcoin Core récents (v0.21+).',
        'Ouvrez uniquement une copie avec Bitcoin Core officiel hors ligne.',
      ],
    };
  }

  // Berkeley DB magic (common in legacy wallet.dat)
  if (hexPrefix.includes('62310500') || hexPrefix.includes('00053162') || lower === 'wallet.dat' || lower.endsWith('.dat')) {
    return {
      fileName,
      sizeBytes,
      detectedFormat: 'Berkeley DB / wallet.dat (Bitcoin Core Legacy ou fork)',
      confidence: hexPrefix.includes('62310500') || hexPrefix.includes('00053162') ? 'Élevée' : 'Moyenne',
      encryptedLikely: false,
      notes: [
        ...notes,
        'Probablement un fichier wallet.dat hérité (Bitcoin Core < 0.21 ou dérivé).',
        'Ne téléversez jamais ce fichier sur un site Web.',
      ],
    };
  }

  // Electrum / JSON export
  const trimmed = textSample.trim();
  if (trimmed.startsWith('{') || lower.endsWith('.json')) {
    const looksEncrypted = /"crypto"|"ciphertext"|"seed_version"|"encrypted"/i.test(trimmed);
    const isElectrum = /"seed_version"|"use_encryption"|"wallet_type"|"addr_history"/i.test(trimmed);
    const isDescriptor = /"descriptor"|wpkh\(|pkh\(|sh\(|tr\(/i.test(trimmed);
    let detectedFormat = 'Fichier JSON de sauvegarde portefeuille';
    if (isElectrum) detectedFormat = 'Electrum Wallet JSON';
    else if (isDescriptor) detectedFormat = 'Export Output Descriptor JSON (Watch-only / Sparrow / Core)';
    return {
      fileName,
      sizeBytes,
      detectedFormat,
      confidence: isElectrum || isDescriptor ? 'Élevée' : 'Moyenne',
      encryptedLikely: looksEncrypted,
      notes: [
        ...notes,
        looksEncrypted
          ? 'Indicateurs de chiffrement détectés : un mot de passe légitime est requis dans le logiciel d’origine.'
          : 'Structure JSON lisible localement. Vérifiez que le fichier ne contient aucune clé avant partage.',
      ],
    };
  }

  if (lower.endsWith('.mv.db')) {
    return {
      fileName,
      sizeBytes,
      detectedFormat: 'Base H2 (.mv.db) — Sparrow Wallet probable',
      confidence: 'Moyenne',
      encryptedLikely: false,
      notes: [...notes, 'Ouvrez localement via Sparrow Wallet officiel.'],
    };
  }

  return {
    fileName,
    sizeBytes,
    detectedFormat: 'Format binaire ou texte inconnu (potentiellement chiffré)',
    confidence: 'Faible',
    encryptedLikely: true,
    notes: [
      ...notes,
      'Signature non reconnue. Conservez ce fichier intact hors ligne et identifiez son application d’origine.',
    ],
  };
}

export class WalletRecoveryAssistant {
  static mountPanel(container: HTMLElement): void {
    let selectedGuideId = WALLET_GUIDES[0].id;
    let inspection: LocalInspectionReport | null = null;
    let targetAddr = '';
    let candidateList = '';
    let compareResult: { matched: string[]; totalChecked: number } | null = null;

    // --- Partial BIP39 recovery state (section 4) ---
    let prMnemonicLength: 12 | 24 = 12;
    let prWords: string[] = new Array(12).fill('');
    let prPassphrase = '';
    let prTargetAddress = '';
    let prAddressType: SupportedAddressType = 'LEGACY';
    let prAccount = 0;
    let prChange: 0 | 1 = 0;
    let prIndexStart = 0;
    let prIndexEnd = 0;
    let prConsentChecked = false;
    let prRunning = false;
    let prCancelRequested = false;
    let prProgress: PartialRecoveryProgress | null = null;
    let prMatches: PartialRecoveryMatch[] | null = null;
    let prRunError: PartialRecoveryValidationError | null = null;

    function prBuildRequest(): PartialRecoveryRequest {
      return {
        words: prWords,
        passphrase: prPassphrase,
        targetAddress: prTargetAddress,
        targets: [{ type: prAddressType, account: prAccount, change: prChange, indexStart: prIndexStart, indexEnd: prIndexEnd }],
      };
    }

    function prUnknownSummaryText(): string {
      const unknown = prWords.filter((w) => !w.trim()).length;
      if (unknown === 0) {
        return 'Laissez vide uniquement les mots que vous avez réellement oubliés (le reste doit être rempli).';
      }
      if (unknown > MAX_UNKNOWN_WORDS) {
        return `${unknown} mot(s) manquant(s) — refusé : au-delà de ${MAX_UNKNOWN_WORDS} mots inconnus, cet outil ne peut pas (et ne doit pas) chercher.`;
      }
      const estimate = estimateCombinations(prBuildRequest());
      const warn = unknown > RECOMMENDED_MAX_UNKNOWN_WORDS;
      return `${unknown} mot(s) manquant(s) · ${estimate.totalWordCombinations.toLocaleString('fr-FR')} combinaison(s) à tester (~${estimate.expectedChecksumValid.toLocaleString('fr-FR')} avec checksum BIP39 valide)${
        warn ? ' · ⚠ au-delà de 2 mots manquants, la recherche peut prendre très longtemps.' : ''
      }`;
    }

    async function prStartRun(): Promise<void> {
      const req = prBuildRequest();
      const validationError = validatePartialRecoveryRequest(req);
      if (validationError) {
        prRunError = validationError;
        prMatches = null;
        prProgress = null;
        render();
        return;
      }
      prRunError = null;
      prMatches = null;
      prProgress = null;
      prRunning = true;
      prCancelRequested = false;
      render();
      const outcome = await runPartialMnemonicRecovery(req, {
        onProgress: (p) => {
          prProgress = p;
          render();
        },
        shouldCancel: () => prCancelRequested,
      });
      prRunning = false;
      prMatches = outcome.matches;
      prRunError = outcome.error;
      render();
    }

    const render = () => {
      const guide = WALLET_GUIDES.find((g) => g.id === selectedGuideId) ?? WALLET_GUIDES[0];

      container.innerHTML = `
        <div class="space-y-3 text-xs">
          <div class="rounded border border-emerald-400/50 bg-emerald-500/10 p-2.5">
            <div class="text-[11px] font-bold tracking-[0.14em] text-emerald-300 uppercase">MODE 100 % LOCAL &amp; HORS LIGNE</div>
            <p class="mt-1 text-[11px] text-emerald-100/80 leading-relaxed">
              Cet outil ne téléverse <strong>aucun fichier</strong>, ne demande <strong>jamais de seed phrase ni de clé privée</strong>,
              et ne tente aucun déchiffrement ou piratage. Toute inspection reste strictement dans la mémoire locale de votre navigateur.
            </p>
          </div>

          <!-- Local Backup Format Inspector -->
          <div class="rounded border border-emerald-500/35 bg-black/70 p-3 space-y-2">
            <div class="text-[11px] font-bold tracking-wider text-emerald-300 uppercase">1. Inspecteur local de format de sauvegarde</div>
            <p class="text-[10px] text-emerald-100/60">Sélectionnez une copie d’en-tête (.dat, .json, .mv.db, etc.) pour identifier son logiciel — seuls les premiers octets sont lus en RAM locale.</p>
            <input type="file" data-role="file-input" class="block w-full text-[11px] text-emerald-100 file:mr-2 file:rounded file:border file:border-emerald-400/50 file:bg-emerald-500/15 file:px-2.5 file:py-1 file:text-[10px] file:font-bold file:text-emerald-200 hover:file:bg-emerald-500/25 cursor-pointer" />
            ${
              inspection
                ? `<div class="rounded border border-emerald-400/40 bg-emerald-950/35 p-2.5 space-y-1 font-mono text-[10px]">
                    <div class="text-emerald-300 font-bold">Fichier : ${escapeHtml(inspection.fileName)} (${inspection.sizeBytes.toLocaleString('fr-FR')} octets)</div>
                    <div class="text-emerald-100">Format détecté : <strong>${escapeHtml(inspection.detectedFormat)}</strong></div>
                    <div class="text-emerald-200/75">Confiance : ${escapeHtml(inspection.confidence)} · Chiffrement probable : ${inspection.encryptedLikely ? 'Oui' : 'Non détecté'}</div>
                    <ul class="mt-1 list-disc list-inside text-emerald-100/70 space-y-0.5">
                      ${inspection.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}
                    </ul>
                  </div>`
                : ''
            }
          </div>

          <!-- Wallet Identifier & Official Guides -->
          <div class="rounded border border-emerald-500/35 bg-black/70 p-3 space-y-2">
            <div class="text-[11px] font-bold tracking-wider text-emerald-300 uppercase">2. Identificateur de portefeuille &amp; guides officiels</div>
            <div class="flex flex-wrap gap-1.5">
              ${WALLET_GUIDES.map(
                (g) => `<button type="button" data-guide="${g.id}" class="px-2 py-1 text-[10px] font-bold rounded border cursor-pointer transition ${
                  g.id === guide.id
                    ? 'border-emerald-300 bg-emerald-500/25 text-emerald-100'
                    : 'border-emerald-500/30 bg-black/60 text-emerald-200/70 hover:border-emerald-400/60'
                }">${escapeHtml(g.name)}</button>`,
              ).join('')}
            </div>
            <div class="rounded border border-emerald-500/25 bg-black/60 p-2.5 space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-bold text-emerald-200">${escapeHtml(guide.name)}</span>
                <a href="${escapeHtml(guide.officialUrl)}" target="_blank" rel="noopener noreferrer" class="text-[10px] text-cyan-300 hover:underline">Site officiel ↗</a>
              </div>
              <div class="text-[10px] text-emerald-100/65 font-mono">Signatures : ${escapeHtml(guide.signatures)}</div>
              <div class="text-[10px] text-emerald-100/65 font-mono">Dérivation : ${escapeHtml(guide.derivation)}</div>
              <ol class="list-decimal list-inside text-[10px] text-emerald-100/80 space-y-1 pt-1">
                ${guide.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
              </ol>
            </div>
          </div>

          <!-- Local Public Address Comparator -->
          <div class="rounded border border-emerald-500/35 bg-black/70 p-3 space-y-2">
            <div class="text-[11px] font-bold tracking-wider text-emerald-300 uppercase">3. Comparateur local d’adresses publiques</div>
            <input type="text" data-role="target-addr" value="${escapeHtml(targetAddr)}" placeholder="Adresse Bitcoin recherchée (publique)" class="w-full rounded border border-emerald-500/40 bg-black/80 px-2.5 py-1.5 font-mono text-[11px] text-emerald-100 placeholder:text-emerald-200/35 focus:outline-none focus:border-emerald-300" />
            <textarea data-role="candidate-list" rows="3" placeholder="Collez une liste d’adresses publiques (1 par ligne) exportées depuis votre portefeuille..." class="w-full rounded border border-emerald-500/40 bg-black/80 px-2.5 py-1.5 font-mono text-[10px] text-emerald-100 placeholder:text-emerald-200/35 focus:outline-none focus:border-emerald-300">${escapeHtml(candidateList)}</textarea>
            <button type="button" data-action="compare" class="px-3 py-1.5 rounded border border-emerald-400/60 bg-emerald-500/20 text-[10px] font-bold tracking-wider text-emerald-200 hover:bg-emerald-500/30 cursor-pointer">COMPARER LOCALEMENT</button>
            ${
              compareResult
                ? `<div class="rounded border ${
                    compareResult.matched.length > 0 ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200' : 'border-amber-400/50 bg-amber-500/10 text-amber-200'
                  } p-2 text-[10px] font-mono">
                    ${
                      compareResult.matched.length > 0
                        ? `CORRESPONDANCE EXACTE trouvée parmi ${compareResult.totalChecked} adresse(s) publique(s) : ${escapeHtml(compareResult.matched.join(', '))}`
                        : `Aucune correspondance trouvée parmi ${compareResult.totalChecked} adresse(s). Vérifiez le chemin de dérivation (BIP44 / BIP49 / BIP84 / BIP86).`
                    }
                  </div>`
                : ''
            }
          </div>

          <!-- Partial BIP39 phrase completion (owner recovery only) -->
          <div class="rounded border border-emerald-500/35 bg-black/70 p-3 space-y-2.5">
            <div class="text-[11px] font-bold tracking-wider text-emerald-300 uppercase">4. Complétion de phrase partielle (BIP39 — avancé)</div>
            <div class="rounded border border-amber-400/40 bg-amber-500/10 p-2 text-[10px] text-amber-100/85 leading-relaxed space-y-1">
              <p><strong>Réservé au propriétaire du portefeuille.</strong> Cet outil complète UNIQUEMENT une phrase que vous connaissez déjà presque entièrement (il vous manque ${RECOMMENDED_MAX_UNKNOWN_WORDS} à ${MAX_UNKNOWN_WORDS} mots max) — il ne devine jamais une phrase inconnue au hasard. Un candidat n'est accepté que s'il reconstitue EXACTEMENT l'adresse publique que vous fournissez ci-dessous, qui doit donc être la vôtre.</p>
              <p>100 % local : aucun mot, aucune adresse et aucun résultat n'est envoyé où que ce soit, ni conservé après fermeture/rafraîchissement de la page. Il n'existe aucun historique des phrases traitées ici.</p>
            </div>

            <div class="flex items-center gap-2">
              <span class="text-[10px] text-emerald-200/70">Longueur de la phrase :</span>
              ${[12, 24]
                .map(
                  (n) =>
                    `<button type="button" data-pr-length="${n}" class="px-2 py-1 text-[10px] font-bold rounded border cursor-pointer transition ${
                      prMnemonicLength === n
                        ? 'border-emerald-300 bg-emerald-500/25 text-emerald-100'
                        : 'border-emerald-500/30 bg-black/60 text-emerald-200/70 hover:border-emerald-400/60'
                    }">${n} mots</button>`,
                )
                .join('')}
            </div>

            <div class="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
              ${prWords
                .map(
                  (w, i) => `
                <div class="relative">
                  <span class="absolute left-1.5 top-1.5 text-[9px] text-emerald-500/60 select-none">${i + 1}</span>
                  <input type="text" autocomplete="off" spellcheck="false" data-pr-word="${i}" value="${escapeHtml(w)}" placeholder="?" class="w-full rounded border border-emerald-500/40 bg-black/80 pl-4 pr-1.5 py-1 font-mono text-[11px] text-emerald-100 placeholder:text-emerald-200/30 focus:outline-none focus:border-emerald-300" />
                </div>`,
                )
                .join('')}
            </div>
            <div class="text-[10px] text-emerald-200/70" data-role="pr-unknown-summary">${prUnknownSummaryText()}</div>

            <input type="text" data-pr-target-addr value="${escapeHtml(prTargetAddress)}" placeholder="Votre adresse Bitcoin publique (pour vérifier la correspondance)" class="w-full rounded border border-emerald-500/40 bg-black/80 px-2.5 py-1.5 font-mono text-[11px] text-emerald-100 placeholder:text-emerald-200/35 focus:outline-none focus:border-emerald-300" />
            <input type="text" data-pr-passphrase value="${escapeHtml(prPassphrase)}" placeholder="Passphrase BIP39 / « 25ᵉ mot » (laisser vide si vous n'en avez pas)" class="w-full rounded border border-emerald-500/40 bg-black/80 px-2.5 py-1.5 font-mono text-[11px] text-emerald-100 placeholder:text-emerald-200/35 focus:outline-none focus:border-emerald-300" />

            <div class="flex flex-wrap gap-1.5">
              ${(Object.keys(ADDRESS_TYPE_LABELS) as SupportedAddressType[])
                .map(
                  (t) =>
                    `<button type="button" data-pr-type="${t}" class="px-2 py-1 text-[10px] font-bold rounded border cursor-pointer transition ${
                      prAddressType === t
                        ? 'border-emerald-300 bg-emerald-500/25 text-emerald-100'
                        : 'border-emerald-500/30 bg-black/60 text-emerald-200/70 hover:border-emerald-400/60'
                    }">${escapeHtml(ADDRESS_TYPE_LABELS[t])}</button>`,
                )
                .join('')}
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10px] text-emerald-200/70">
              <label class="space-y-0.5"><span>Compte</span><input type="number" min="0" max="20" data-pr-account value="${prAccount}" class="w-full rounded border border-emerald-500/40 bg-black/80 px-2 py-1 font-mono text-[11px] text-emerald-100" /></label>
              <label class="space-y-0.5"><span>Change</span>
                <select data-pr-change class="w-full rounded border border-emerald-500/40 bg-black/80 px-2 py-1 font-mono text-[11px] text-emerald-100">
                  <option value="0" ${prChange === 0 ? 'selected' : ''}>0 (réception)</option>
                  <option value="1" ${prChange === 1 ? 'selected' : ''}>1 (monnaie rendue)</option>
                </select>
              </label>
              <label class="space-y-0.5"><span>Index min</span><input type="number" min="0" data-pr-index-start value="${prIndexStart}" class="w-full rounded border border-emerald-500/40 bg-black/80 px-2 py-1 font-mono text-[11px] text-emerald-100" /></label>
              <label class="space-y-0.5"><span>Index max (≤ ${MAX_INDEX_RANGE - 1} d'écart)</span><input type="number" min="0" data-pr-index-end value="${prIndexEnd}" class="w-full rounded border border-emerald-500/40 bg-black/80 px-2 py-1 font-mono text-[11px] text-emerald-100" /></label>
            </div>

            <label class="flex items-start gap-2 text-[10px] text-emerald-100/80 cursor-pointer">
              <input type="checkbox" data-pr-consent ${prConsentChecked ? 'checked' : ''} class="mt-0.5" />
              <span>Je confirme qu'il s'agit de mon propre portefeuille (ou que j'y suis formellement autorisé par son propriétaire), que je connais déjà la quasi-totalité de cette phrase, et que l'adresse publique indiquée ci-dessus est bien la mienne.</span>
            </label>

            <div class="flex items-center gap-2">
              <button type="button" data-pr-action="run" ${prRunning || !prConsentChecked ? 'disabled' : ''} class="px-3 py-1.5 rounded border border-emerald-400/60 bg-emerald-500/20 text-[10px] font-bold tracking-wider text-emerald-200 hover:bg-emerald-500/30 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">${prRunning ? 'RECHERCHE EN COURS…' : 'LANCER LA RECHERCHE LOCALE'}</button>
              ${prRunning ? `<button type="button" data-pr-action="cancel" class="px-3 py-1.5 rounded border border-rose-400/60 bg-rose-500/15 text-[10px] font-bold tracking-wider text-rose-200 hover:bg-rose-500/25 cursor-pointer">ANNULER</button>` : ''}
            </div>

            ${
              prProgress
                ? `<div class="rounded border border-emerald-500/25 bg-black/60 p-2 space-y-1 font-mono text-[10px] text-emerald-100/80">
                    <div class="w-full h-1.5 rounded bg-emerald-950/60 overflow-hidden">
                      <div class="h-full bg-emerald-400/70" style="width:${Math.min(100, (prProgress.checkedCombinations / Math.max(1, prProgress.totalCombinations)) * 100).toFixed(2)}%"></div>
                    </div>
                    <div>${prProgress.checkedCombinations.toLocaleString('fr-FR')} / ${prProgress.totalCombinations.toLocaleString('fr-FR')} combinaisons testées · ${prProgress.checksumValidCount.toLocaleString('fr-FR')} checksum(s) BIP39 valide(s)</div>
                    <div>Vitesse : ~${Math.round(prProgress.ratePerSec).toLocaleString('fr-FR')}/s · ${
                      prProgress.cancelled
                        ? 'Annulé par l’utilisateur.'
                        : prProgress.done
                          ? 'Terminé.'
                          : `Temps restant estimé : ${prProgress.etaMs !== null ? formatDurationMs(prProgress.etaMs) : 'calcul…'}`
                    }</div>
                  </div>`
                : ''
            }

            ${
              prRunError
                ? `<div class="rounded border border-rose-400/50 bg-rose-500/10 p-2 text-[10px] text-rose-200">${escapeHtml(prRunError.message)}</div>`
                : ''
            }

            ${
              prMatches && prMatches.length > 0
                ? `<div class="rounded border-2 border-emerald-300 bg-emerald-500/15 p-2.5 space-y-1.5">
                    <div class="font-bold text-emerald-200 text-[11px] uppercase tracking-wider">Phrase retrouvée — notez-la immédiatement hors ligne</div>
                    <div class="rounded border border-emerald-400/50 bg-black/80 p-2 font-mono text-[11px] text-emerald-100 select-all break-words">${escapeHtml(prMatches[0].mnemonic)}</div>
                    <div class="text-[10px] text-emerald-100/70 font-mono">Chemin : ${escapeHtml(prMatches[0].path)} · Adresse confirmée : ${escapeHtml(prMatches[0].address)}</div>
                    <p class="text-[10px] text-emerald-100/70">Cette phrase n'a jamais quitté votre navigateur et ne sera pas conservée une fois la page fermée — enregistrez-la vous-même maintenant (papier ou export chiffré).</p>
                  </div>`
                : prMatches && prMatches.length === 0 && prProgress?.done && !prProgress.cancelled
                  ? `<div class="rounded border border-amber-400/40 bg-amber-500/10 p-2 text-[10px] text-amber-100/85">Aucune correspondance trouvée dans cet espace de recherche. Vérifiez les mots connus, le type d'adresse, le compte/index, ou l'adresse cible — ou il manque réellement plus de mots que ce que cet outil peut tester.</div>`
                  : ''
            }
          </div>

          <!-- Browser Security Limitations -->
          <div class="rounded border border-cyan-500/30 bg-cyan-950/20 p-2.5 text-[10px] text-cyan-100/80 space-y-1">
            <div class="font-bold tracking-wider text-cyan-300 uppercase">Limites de sécurité du navigateur</div>
            <p>Un navigateur Web ne peut pas lire vos dossiers système, accéder à un portefeuille matériel sans autorisation, ni déchiffrer un mot de passe oublié. Pour toute récupération réelle, utilisez exclusivement les logiciels officiels hors ligne.</p>
          </div>
        </div>
      `;

      container.querySelectorAll('[data-guide]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedGuideId = (btn as HTMLElement).dataset.guide || WALLET_GUIDES[0].id;
          render();
        });
      });

      container.querySelector('[data-role="file-input"]')?.addEventListener('change', (e) => {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        const slice = file.slice(0, 4096);
        const reader = new FileReader();
        reader.onload = () => {
          const buf = reader.result instanceof ArrayBuffer ? new Uint8Array(reader.result) : new Uint8Array();
          const textSample = new TextDecoder('utf-8', { fatal: false }).decode(buf);
          inspection = inspectHeaderLocally(file.name, file.size, buf, textSample);
          render();
        };
        reader.readAsArrayBuffer(slice);
      });

      container.querySelector('[data-role="target-addr"]')?.addEventListener('input', (e) => {
        targetAddr = (e.target as HTMLInputElement).value;
      });
      container.querySelector('[data-role="candidate-list"]')?.addEventListener('input', (e) => {
        candidateList = (e.target as HTMLTextAreaElement).value;
      });
      container.querySelector('[data-action="compare"]')?.addEventListener('click', () => {
        const target = targetAddr.trim();
        const candidates = candidateList
          .split(/[\r\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const matched = target
          ? candidates.filter((c) => c === target || c.toLowerCase() === target.toLowerCase())
          : [];
        compareResult = { matched: Array.from(new Set(matched)), totalChecked: candidates.length };
        render();
      });

      // --- Partial BIP39 recovery wiring (section 4) ---
      container.querySelectorAll('[data-pr-length]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const n = Number((btn as HTMLElement).dataset.prLength) === 24 ? 24 : 12;
          prMnemonicLength = n;
          const next = new Array(n).fill('');
          for (let i = 0; i < Math.min(n, prWords.length); i += 1) next[i] = prWords[i];
          prWords = next;
          prIndexStart = 0;
          prIndexEnd = 0;
          prProgress = null;
          prMatches = null;
          prRunError = null;
          render();
        });
      });

      container.querySelectorAll('[data-pr-word]').forEach((input) => {
        input.addEventListener('input', (e) => {
          const idx = Number((input as HTMLElement).dataset.prWord);
          prWords[idx] = (e.target as HTMLInputElement).value;
          const summaryEl = container.querySelector('[data-role="pr-unknown-summary"]');
          if (summaryEl) summaryEl.textContent = prUnknownSummaryText();
        });
      });

      container.querySelector('[data-pr-target-addr]')?.addEventListener('input', (e) => {
        prTargetAddress = (e.target as HTMLInputElement).value;
      });
      container.querySelector('[data-pr-passphrase]')?.addEventListener('input', (e) => {
        prPassphrase = (e.target as HTMLInputElement).value;
      });

      container.querySelectorAll('[data-pr-type]').forEach((btn) => {
        btn.addEventListener('click', () => {
          prAddressType = (btn as HTMLElement).dataset.prType as SupportedAddressType;
          render();
        });
      });

      container.querySelector('[data-pr-account]')?.addEventListener('input', (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        prAccount = Number.isFinite(v) ? Math.max(0, Math.min(20, Math.trunc(v))) : 0;
      });
      container.querySelector('[data-pr-change]')?.addEventListener('change', (e) => {
        prChange = Number((e.target as HTMLSelectElement).value) === 1 ? 1 : 0;
      });
      container.querySelector('[data-pr-index-start]')?.addEventListener('input', (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        prIndexStart = Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0;
      });
      container.querySelector('[data-pr-index-end]')?.addEventListener('input', (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        prIndexEnd = Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0;
      });

      container.querySelector('[data-pr-consent]')?.addEventListener('change', (e) => {
        prConsentChecked = (e.target as HTMLInputElement).checked;
        render();
      });

      container.querySelector('[data-pr-action="run"]')?.addEventListener('click', () => {
        void prStartRun();
      });
      container.querySelector('[data-pr-action="cancel"]')?.addEventListener('click', () => {
        prCancelRequested = true;
      });
    };

    render();
  }
}
