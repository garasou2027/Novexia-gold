/**
 * Partial BIP39 mnemonic recovery.
 *
 * SCOPE & SAFETY MODEL — read before changing anything here.
 *
 * This module helps someone complete a Bitcoin seed phrase they ALREADY mostly
 * remember: they provide every word they know (and its exact position), the
 * public address their wallet is supposed to use, and the tool brute-forces
 * ONLY the missing words, keeping a candidate only when:
 *   1. its BIP39 checksum is valid, AND
 *   2. the address it derives to matches the address the caller already owns.
 *
 * It is intentionally NOT a tool for generating or scanning arbitrary/unknown
 * mnemonics in bulk to see which ones happen to hold a balance — that is a
 * wallet-draining technique, not account recovery, and this module refuses to
 * run when the number of unknown words would make it behave that way
 * (MAX_UNKNOWN_WORDS caps the search space to something only the true owner,
 * who already knows nearly the whole phrase, could plausibly complete).
 *
 * Everything here is pure, synchronous-per-step and side-effect free: no
 * network calls, no storage, no logging of mnemonics/addresses. Callers
 * (the UI layer) must keep it that way — never persist a result, never send
 * any of these inputs or outputs off the device.
 */
import { bech32, createBase58check } from '@scure/base';
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const WORDLIST_SIZE = 2048;

/** Hard ceiling: above this many unknown words the search space is no longer
 * something a true owner (who remembers almost all of their own phrase)
 * could be completing — refuse outright rather than let this double as a
 * mass-guessing tool. */
export const MAX_UNKNOWN_WORDS = 3;

/** Soft ceiling: 3 unknown words is allowed but can take a very long time in
 * a browser tab (BIP39 seed derivation is deliberately slow). The UI should
 * warn clearly above this. */
export const RECOMMENDED_MAX_UNKNOWN_WORDS = 2;

export const MAX_INDEX_RANGE = 10;

export const VALID_MNEMONIC_LENGTHS = [12, 15, 18, 21, 24] as const;

export type SupportedAddressType = 'LEGACY' | 'SEGWIT_WRAPPED' | 'SEGWIT_NATIVE';

export const ADDRESS_TYPE_LABELS: Record<SupportedAddressType, string> = {
  LEGACY: 'Legacy — P2PKH (adresses commençant par 1…, BIP44)',
  SEGWIT_WRAPPED: 'SegWit imbriqué — P2SH-P2WPKH (adresses commençant par 3…, BIP49)',
  SEGWIT_NATIVE: 'SegWit natif — P2WPKH (adresses bc1q…, BIP84)',
};

export interface PartialRecoveryTarget {
  type: SupportedAddressType;
  account: number;
  change: 0 | 1;
  indexStart: number;
  indexEnd: number; // inclusive
}

export interface PartialRecoveryRequest {
  /** One entry per mnemonic word slot, in order. Empty string / null = unknown. */
  words: Array<string | null | undefined>;
  /** Optional BIP39 passphrase ("25th word"), exactly as the owner would enter it. */
  passphrase: string;
  /** The owner's own public address, used purely to confirm a match — never to look anything up. */
  targetAddress: string;
  targets: PartialRecoveryTarget[];
}

export interface PartialRecoveryProgress {
  checkedCombinations: number;
  totalCombinations: number;
  checksumValidCount: number;
  elapsedMs: number;
  ratePerSec: number;
  etaMs: number | null;
  cancelled: boolean;
  done: boolean;
}

export interface PartialRecoveryMatch {
  mnemonic: string;
  path: string;
  addressType: SupportedAddressType;
  address: string;
}

export interface PartialRecoveryValidationError {
  code: string;
  message: string;
}

export interface PartialRecoveryCallbacks {
  onProgress: (progress: PartialRecoveryProgress) => void;
  shouldCancel: () => boolean;
}

export interface PartialRecoveryOutcome {
  matches: PartialRecoveryMatch[];
  error: PartialRecoveryValidationError | null;
}

const base58check = createBase58check(sha256);

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function hash160(data: Uint8Array): Uint8Array {
  return ripemd160(sha256(data));
}

function toLegacyAddress(pubkey: Uint8Array): string {
  const payload = concatBytes(new Uint8Array([0x00]), hash160(pubkey));
  return base58check.encode(payload);
}

function toP2shWrappedSegwitAddress(pubkey: Uint8Array): string {
  const redeemScript = concatBytes(new Uint8Array([0x00, 0x14]), hash160(pubkey));
  const payload = concatBytes(new Uint8Array([0x05]), hash160(redeemScript));
  return base58check.encode(payload);
}

function toNativeSegwitAddress(pubkey: Uint8Array): string {
  const words = bech32.toWords(hash160(pubkey));
  return bech32.encode('bc', [0, ...words]);
}

function deriveAddressForType(pubkey: Uint8Array, type: SupportedAddressType): string {
  switch (type) {
    case 'LEGACY':
      return toLegacyAddress(pubkey);
    case 'SEGWIT_WRAPPED':
      return toP2shWrappedSegwitAddress(pubkey);
    case 'SEGWIT_NATIVE':
      return toNativeSegwitAddress(pubkey);
  }
}

export function buildDerivationPath(type: SupportedAddressType, account: number, change: 0 | 1, index: number): string {
  const purpose = type === 'LEGACY' ? 44 : type === 'SEGWIT_WRAPPED' ? 49 : 84;
  return `m/${purpose}'/0'/${account}'/${change}/${index}`;
}

function deriveAddress(mnemonic: string, passphrase: string, path: string, type: SupportedAddressType): string {
  const seed = mnemonicToSeedSync(mnemonic, passphrase);
  const child = HDKey.fromMasterSeed(seed).derive(path);
  if (!child.publicKey) {
    throw new Error('Dérivation impossible pour ce chemin.');
  }
  return deriveAddressForType(child.publicKey, type);
}

function addressesEqual(a: string, b: string): boolean {
  const aTrim = a.trim();
  const bTrim = b.trim();
  if (aTrim.toLowerCase().startsWith('bc1') && bTrim.toLowerCase().startsWith('bc1')) {
    return aTrim.toLowerCase() === bTrim.toLowerCase();
  }
  return aTrim === bTrim;
}

export function validatePartialRecoveryRequest(req: PartialRecoveryRequest): PartialRecoveryValidationError | null {
  const len = req.words.length;
  if (!VALID_MNEMONIC_LENGTHS.includes(len as (typeof VALID_MNEMONIC_LENGTHS)[number])) {
    return {
      code: 'BAD_LENGTH',
      message: 'La phrase doit comporter 12, 15, 18, 21 ou 24 mots (nombre standard BIP39).',
    };
  }
  let unknownCount = 0;
  for (let i = 0; i < len; i += 1) {
    const raw = (req.words[i] ?? '').trim().toLowerCase();
    if (!raw) {
      unknownCount += 1;
      continue;
    }
    if (!wordlist.includes(raw)) {
      return {
        code: 'UNKNOWN_WORD',
        message: `Le mot en position ${i + 1} ("${req.words[i]}") ne figure pas dans la liste BIP39 anglaise. Vérifiez l'orthographe.`,
      };
    }
  }
  if (unknownCount === 0) {
    return {
      code: 'NOTHING_TO_SEARCH',
      message: 'Aucun mot manquant : il n’y a rien à compléter. Vérifiez simplement que la phrase entière est correcte.',
    };
  }
  if (unknownCount > MAX_UNKNOWN_WORDS) {
    return {
      code: 'TOO_MANY_UNKNOWN',
      message: `${unknownCount} mots manquants, c'est trop pour cet outil (maximum ${MAX_UNKNOWN_WORDS}). Au-delà, le nombre de combinaisons possibles (${WORDLIST_SIZE}^${unknownCount}) devient trop grand pour être testé — et cela cesserait d'être une récupération pour devenir une recherche en aveugle, ce que cet outil refuse délibérément de faire.`,
    };
  }
  const target = (req.targetAddress ?? '').trim();
  if (target.length < 20) {
    return {
      code: 'BAD_ADDRESS',
      message: 'Indiquez l’adresse publique de votre propre portefeuille : elle sert à confirmer qu’une phrase retrouvée est bien la vôtre.',
    };
  }
  if (!req.targets || req.targets.length === 0) {
    return { code: 'NO_TARGETS', message: 'Précisez au moins un type d’adresse / chemin de dérivation à tester.' };
  }
  for (const t of req.targets) {
    if (t.indexEnd < t.indexStart || t.indexStart < 0) {
      return { code: 'BAD_RANGE', message: 'Plage d’index invalide.' };
    }
    if (t.indexEnd - t.indexStart + 1 > MAX_INDEX_RANGE) {
      return {
        code: 'RANGE_TOO_WIDE',
        message: `Limitez la plage d’index à ${MAX_INDEX_RANGE} adresses consécutives maximum par recherche.`,
      };
    }
    if (t.account < 0 || t.account > 20) {
      return { code: 'BAD_ACCOUNT', message: 'Numéro de compte hors plage raisonnable (0–20).' };
    }
  }
  return null;
}

export interface CombinationEstimate {
  unknownWordCount: number;
  totalWordCombinations: number;
  expectedChecksumValid: number;
  derivationAttemptsPerValidCandidate: number;
}

export function estimateCombinations(req: PartialRecoveryRequest): CombinationEstimate {
  const unknownWordCount = req.words.filter((w) => !(w ?? '').trim()).length;
  const totalWordCombinations = WORDLIST_SIZE ** unknownWordCount;
  // Checksum length in bits is (word count / 3), so the fraction of random
  // word-fills that pass the BIP39 checksum is 1 / 2^(len/3).
  const len = req.words.length;
  const checksumBits = len > 0 ? Math.round(len / 3) : 0;
  const expectedChecksumValid = Math.max(1, Math.round(totalWordCombinations / 2 ** checksumBits));
  const derivationAttemptsPerValidCandidate = (req.targets ?? []).reduce(
    (sum, t) => sum + (t.indexEnd - t.indexStart + 1),
    0,
  );
  return { unknownWordCount, totalWordCombinations, expectedChecksumValid, derivationAttemptsPerValidCandidate };
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'inconnue';
  const sec = ms / 1000;
  if (sec < 60) return `${Math.ceil(sec)} s`;
  const min = sec / 60;
  if (min < 60) return `${Math.ceil(min)} min`;
  const hr = min / 60;
  if (hr < 48) return `${hr.toFixed(1)} h`;
  const days = hr / 24;
  return `${days.toFixed(1)} j`;
}

function makeProgress(
  checked: number,
  total: number,
  checksumValid: number,
  startTime: number,
  cancelled: boolean,
  done: boolean,
): PartialRecoveryProgress {
  const elapsedMs = Date.now() - startTime;
  const ratePerSec = elapsedMs > 0 ? checked / (elapsedMs / 1000) : 0;
  const remaining = Math.max(0, total - checked);
  const etaMs = ratePerSec > 0 ? (remaining / ratePerSec) * 1000 : null;
  return { checkedCombinations: checked, totalCombinations: total, checksumValidCount: checksumValid, elapsedMs, ratePerSec, etaMs, cancelled, done };
}

/**
 * Runs entirely on the caller's machine. Yields control to the event loop
 * periodically so the tab stays responsive and can be cancelled.
 */
export async function runPartialMnemonicRecovery(
  req: PartialRecoveryRequest,
  callbacks: PartialRecoveryCallbacks,
): Promise<PartialRecoveryOutcome> {
  const validationError = validatePartialRecoveryRequest(req);
  if (validationError) {
    return { matches: [], error: validationError };
  }
  const targetAddress = req.targetAddress.trim();
  const passphrase = req.passphrase ?? '';
  const len = req.words.length;
  const unknownPositions: number[] = [];
  const baseWords: string[] = req.words.map((w, i) => {
    const norm = (w ?? '').trim().toLowerCase();
    if (!norm) {
      unknownPositions.push(i);
      return '';
    }
    return norm;
  });
  void len;
  const k = unknownPositions.length;
  const total = WORDLIST_SIZE ** k;
  const matches: PartialRecoveryMatch[] = [];
  const startTime = Date.now();
  let checked = 0;
  let checksumValid = 0;
  let lastYield = Date.now();
  for (let counter = 0; counter < total; counter += 1) {
    if (callbacks.shouldCancel()) {
      callbacks.onProgress(makeProgress(checked, total, checksumValid, startTime, true, false));
      return { matches, error: null };
    }
    let rem = counter;
    const candidate = baseWords.slice();
    for (let s = 0; s < k; s += 1) {
      const digit = rem % WORDLIST_SIZE;
      rem = Math.floor(rem / WORDLIST_SIZE);
      candidate[unknownPositions[s]] = wordlist[digit];
    }
    checked += 1;
    const mnemonic = candidate.join(' ');
    if (validateMnemonic(mnemonic, wordlist)) {
      checksumValid += 1;
      outer: for (const target of req.targets) {
        for (let idx = target.indexStart; idx <= target.indexEnd; idx += 1) {
          const path = buildDerivationPath(target.type, target.account, target.change, idx);
          try {
            const address = deriveAddress(mnemonic, passphrase, path, target.type);
            if (addressesEqual(address, targetAddress)) {
              matches.push({ mnemonic, path, addressType: target.type, address });
              break outer;
            }
          } catch {
            // Skip a derivation that fails for this candidate/path and keep searching.
          }
        }
      }
      if (matches.length > 0) {
        callbacks.onProgress(makeProgress(checked, total, checksumValid, startTime, false, true));
        return { matches, error: null };
      }
    }
    if (Date.now() - lastYield > 120) {
      callbacks.onProgress(makeProgress(checked, total, checksumValid, startTime, false, false));
      lastYield = Date.now();
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  callbacks.onProgress(makeProgress(checked, total, checksumValid, startTime, false, true));
  return { matches, error: null };
}
