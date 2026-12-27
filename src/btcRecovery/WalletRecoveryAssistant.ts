import { escapeHtml } from './BTCScanHistory.ts';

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
    };

    render();
  }
}
