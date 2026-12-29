/**
 * NOVEXIA Solana & Phantom Compatibility Engine V2 — Local Cryptography Core.
 *
 * SECURITY CONTRACT:
 * - 100% local in-memory processing (browser / Node tests only).
 * - ZERO network calls.
 * - ZERO localStorage, sessionStorage, IndexedDB, or cookie writes.
 * - Supports all 3 public Phantom/Sollet Solana derivation methods independently:
 *   1. BIP44 Change : m/44'/501'/{index}'/0'  (SLIP-0010 Ed25519, hardened)
 *   2. BIP44        : m/44'/501'/{index}'     (SLIP-0010 Ed25519, hardened)
 *   3. Deprecated   : m/501'/{index}'/0/0     (BIP32 secp256k1 private key -> Ed25519 seed, Sollet legacy)
 * - Strictly isolated from the TRON TRC20 module (secp256k1 addresses).
 */

import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { base58 } from '@scure/base';
import { HDKey } from '@scure/bip32';
import {
  generateMnemonic,
  mnemonicToEntropy,
  mnemonicToSeedSync,
  validateMnemonic,
} from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import type {
  CanonicalSolanaDerivationMethod,
  DerivedSolanaKeypair,
  EncryptedSolanaBackup,
  MnemonicValidationResult,
  SolanaAccountPreview,
  SolanaDerivationComparisonItem,
  SolanaDerivationInfo,
  SolanaDerivationPreset,
  SolanaDualDerivationResult,
  SolanaTripleDerivationItem,
  SolanaTripleDerivationResult,
  SolanaVerificationStatus,
} from './types.ts';

const ED25519_SLIP10_CURVE = new TextEncoder().encode('ed25519 seed');
const HARDENED_OFFSET = 0x80000000;
const PBKDF2_ITERATIONS = 310_000;
const MIN_BACKUP_PASSWORD_LENGTH = 8;
const WORDLIST_SET = new Set<string>(wordlist);

export const MAX_SOLANA_ACCOUNT_INDEX = 100;

export const SOLANA_COMPATIBILITY_DISCLAIMER =
  "Ces trois chemins publics (BIP44 Change m/44'/501'/i'/0', BIP44 m/44'/501'/i' et Deprecated m/501'/i'/0/0) reproduisent les méthodes standards documentées de Phantom et Sollet, mais ne couvrent pas les imports de clés privées brutes, les schémas propriétaires tiers ou les portefeuilles protégés par une passphrase BIP39 inconnue.";

export const SOLANA_DERIVATION_PRESETS: ReadonlyArray<{
  preset: CanonicalSolanaDerivationMethod;
  label: string;
  shortLabel: string;
  description: string;
  template: string;
  curveScheme: 'SLIP-0010 Ed25519' | 'BIP32 secp256k1 → Ed25519';
}> = [
  {
    preset: 'bip44-change',
    label: "BIP44 Change (m/44'/501'/i'/0')",
    shortLabel: 'BIP44 Change',
    description: 'Chemin par défaut actuel de Phantom Wallet (SLIP-0010 Ed25519 hardened).',
    template: "m/44'/501'/{i}'/0'",
    curveScheme: 'SLIP-0010 Ed25519',
  },
  {
    preset: 'bip44',
    label: "BIP44 (m/44'/501'/i')",
    shortLabel: 'BIP44',
    description: 'Ancien chemin Phantom / Trust Wallet (SLIP-0010 Ed25519 hardened).',
    template: "m/44'/501'/{i}'",
    curveScheme: 'SLIP-0010 Ed25519',
  },
  {
    preset: 'deprecated',
    label: "Deprecated (m/501'/i'/0/0)",
    shortLabel: 'Deprecated (Sollet)',
    description: 'Ancien chemin Sollet / premiers portefeuilles Phantom (BIP32 secp256k1 non-hardened → seed Ed25519).',
    template: "m/501'/{i}'/0/0",
    curveScheme: 'BIP32 secp256k1 → Ed25519',
  },
];

export function resolveCanonicalDerivationMethod(
  preset: SolanaDerivationPreset = 'bip44-change',
): CanonicalSolanaDerivationMethod {
  if (preset === 'phantom-standard' || preset === 'bip44-change') return 'bip44-change';
  if (preset === 'phantom-legacy' || preset === 'bip44') return 'bip44';
  if (preset === 'deprecated') return 'deprecated';
  return 'bip44-change';
}

export function normalizeSolanaAccountIndex(accountIndex: number): number {
  if (!Number.isFinite(accountIndex)) return 0;
  return Math.max(0, Math.min(MAX_SOLANA_ACCOUNT_INDEX, Math.trunc(accountIndex)));
}

export function buildSolanaDerivationPath(
  preset: SolanaDerivationPreset = 'bip44-change',
  accountIndex = 0,
): SolanaDerivationInfo {
  const canonical = resolveCanonicalDerivationMethod(preset);
  const safeIndex = normalizeSolanaAccountIndex(accountIndex);

  if (canonical === 'deprecated') {
    return {
      preset: 'deprecated',
      accountIndex: safeIndex,
      path: `m/501'/${safeIndex}'/0/0`,
      label: `Compte #${safeIndex} · Deprecated (Sollet)`,
      curveScheme: 'BIP32 secp256k1 → Ed25519',
    };
  }
  if (canonical === 'bip44') {
    return {
      preset: 'bip44',
      accountIndex: safeIndex,
      path: `m/44'/501'/${safeIndex}'`,
      label: `Compte #${safeIndex} · BIP44`,
      curveScheme: 'SLIP-0010 Ed25519',
    };
  }
  return {
    preset: 'bip44-change',
    accountIndex: safeIndex,
    path: `m/44'/501'/${safeIndex}'/0'`,
    label: `Compte #${safeIndex} · BIP44 Change`,
    curveScheme: 'SLIP-0010 Ed25519',
  };
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function getWebCryptoSubtle(): SubtleCrypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || !cryptoObj.subtle) {
    throw new Error('Web Crypto API (AES-GCM / PBKDF2) indisponible dans ce navigateur.');
  }
  return cryptoObj.subtle;
}

/**
 * Overwrites sensitive byte buffers in volatile RAM with zeroes.
 */
export function wipeSolanaBuffer(buf: Uint8Array | null | undefined): void {
  if (!buf) return;
  buf.fill(0);
}

/**
 * Normalizes spacing and casing of a BIP39 mnemonic string.
 */
export function normalizeMnemonicPhrase(phrase: string): string {
  return String(phrase ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Generates a fresh 12-word (128-bit) or 24-word (256-bit) BIP39 English recovery phrase
 * locally using a cryptographically secure random number generator (CSPRNG).
 */
export function generateSolanaMnemonic(wordCount: 12 | 24 = 12): string {
  const strength = wordCount === 24 ? 256 : 128;
  return generateMnemonic(wordlist, strength);
}

/**
 * Cryptographically validates a BIP39 English mnemonic (word count, wordlist membership, SHA-256 checksum).
 */
export function validateSolanaMnemonic(rawPhrase: string): MnemonicValidationResult {
  const normalizedPhrase = normalizeMnemonicPhrase(rawPhrase);
  const words = normalizedPhrase ? normalizedPhrase.split(' ') : [];
  const wordCount = words.length;

  if (wordCount === 0) {
    return {
      valid: false,
      wordCount: 0,
      expectedWordCount: null,
      normalizedPhrase: '',
      words: [],
      invalidWords: [],
      checksumValid: false,
      checksumHex: null,
      entropyBits: null,
      error: 'Veuillez saisir ou générer une phrase de récupération BIP39 (12 ou 24 mots).',
    };
  }

  const invalidWords = words.filter((w) => !WORDLIST_SET.has(w));
  const expectedWordCount: 12 | 24 | null = wordCount === 12 ? 12 : wordCount === 24 ? 24 : null;

  if (expectedWordCount === null) {
    return {
      valid: false,
      wordCount,
      expectedWordCount: null,
      normalizedPhrase,
      words,
      invalidWords,
      checksumValid: false,
      checksumHex: null,
      entropyBits: null,
      error: `Nombre de mots invalide (${wordCount}). Une phrase BIP39 compatible doit contenir exactement 12 ou 24 mots.`,
    };
  }

  if (invalidWords.length > 0) {
    return {
      valid: false,
      wordCount,
      expectedWordCount,
      normalizedPhrase,
      words,
      invalidWords,
      checksumValid: false,
      checksumHex: null,
      entropyBits: null,
      error: `Mot(s) non reconnu(s) dans le dictionnaire BIP39 anglais : ${invalidWords.slice(0, 4).join(', ')}.`,
    };
  }

  const isValid = validateMnemonic(normalizedPhrase, wordlist);
  if (!isValid) {
    return {
      valid: false,
      wordCount,
      expectedWordCount,
      normalizedPhrase,
      words,
      invalidWords: [],
      checksumValid: false,
      checksumHex: null,
      entropyBits: null,
      error: 'Checksum BIP39 invalide : vérifiez l’orthographe et l’ordre exact des mots.',
    };
  }

  const entropy = mnemonicToEntropy(normalizedPhrase, wordlist);
  const digest = sha256(entropy);
  const checksumHex = bytesToHex(digest.slice(0, 1));
  const entropyBits = entropy.length * 8;
  wipeSolanaBuffer(entropy);
  wipeSolanaBuffer(digest);

  return {
    valid: true,
    wordCount,
    expectedWordCount,
    normalizedPhrase,
    words,
    invalidWords: [],
    checksumValid: true,
    checksumHex,
    entropyBits,
    error: null,
  };
}

/**
 * Parses a hardened SLIP-0010 Ed25519 derivation path (e.g. m/44'/501'/0'/0').
 */
export function parseHardenedSlip10Path(path: string): number[] {
  const clean = path.trim();
  if (!/^m(\/\d+')+$/.test(clean)) {
    throw new Error(
      `Chemin SLIP-0010 Ed25519 invalide : "${clean}". Tous les segments doivent être hardened (ex. m/44'/501'/0'/0').`,
    );
  }
  return clean
    .slice(2)
    .split('/')
    .map((segment) => {
      const idx = Number.parseInt(segment.slice(0, -1), 10);
      if (!Number.isFinite(idx) || idx < 0 || idx >= HARDENED_OFFSET) {
        throw new Error(`Index de dérivation hors limites : ${segment}`);
      }
      return idx;
    });
}

/**
 * Exact SLIP-0010 hardened key derivation for Ed25519 from a 64-byte BIP39 seed.
 * Reference: https://github.com/satoshilabs/slips/blob/master/slip-0010.md
 */
export function deriveSlip10Ed25519Key(seed: Uint8Array, path: string): Uint8Array {
  const indices = parseHardenedSlip10Path(path);
  let i = hmac(sha512, ED25519_SLIP10_CURVE, seed);
  let key = i.slice(0, 32);
  let chainCode = i.slice(32, 64);

  const data = new Uint8Array(37); // 0x00 || key(32) || ser32(index | 0x80000000)
  for (const idx of indices) {
    data[0] = 0x00;
    data.set(key, 1);
    const hardened = (idx + HARDENED_OFFSET) >>> 0;
    data[33] = (hardened >>> 24) & 0xff;
    data[34] = (hardened >>> 16) & 0xff;
    data[35] = (hardened >>> 8) & 0xff;
    data[36] = hardened & 0xff;

    const next = hmac(sha512, chainCode, data);
    wipeSolanaBuffer(i);
    wipeSolanaBuffer(key);
    wipeSolanaBuffer(chainCode);
    i = next;
    key = next.slice(0, 32);
    chainCode = next.slice(32, 64);
  }

  const finalSeed = new Uint8Array(32);
  finalSeed.set(key);

  wipeSolanaBuffer(data);
  wipeSolanaBuffer(i);
  wipeSolanaBuffer(key);
  wipeSolanaBuffer(chainCode);
  return finalSeed;
}

/**
 * Exact Sollet / early-Phantom deprecated path derivation: m/501'/{index}'/0/0.
 * Uses BIP32 secp256k1 hierarchical derivation (supporting unhardened /0/0 segments)
 * and uses the resulting 32-byte private key directly as an Ed25519 seed,
 * matching serum-foundation/spl-token-wallet.
 */
export function deriveBip32DeprecatedKey(seed: Uint8Array, path: string): Uint8Array {
  const clean = path.trim();
  if (!/^m\/501'\/\d+'\/0\/0$/.test(clean)) {
    throw new Error(
      `Chemin Deprecated (Sollet) invalide : "${clean}". Format attendu : m/501'/{index}'/0/0.`,
    );
  }
  const master = HDKey.fromMasterSeed(seed);
  const child = master.derive(clean);
  if (!child.privateKey || child.privateKey.length !== 32) {
    throw new Error(`Échec de dérivation BIP32 pour le chemin "${clean}".`);
  }
  const finalSeed = new Uint8Array(32);
  finalSeed.set(child.privateKey);
  wipeSolanaBuffer(child.privateKey);
  if (master.privateKey) wipeSolanaBuffer(master.privateKey);
  return finalSeed;
}

/**
 * Derives a Solana Ed25519 keypair and Base58 public address from a BIP39 mnemonic
 * using any of the 3 independent Phantom/Sollet methods.
 * Always call `keypair.wipe()` when finished to zero the secret seed in memory.
 */
export function deriveSolanaKeypair(
  rawPhrase: string,
  preset: SolanaDerivationPreset = 'bip44-change',
  accountIndex = 0,
  passphrase = '',
): DerivedSolanaKeypair {
  const validation = validateSolanaMnemonic(rawPhrase);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Phrase BIP39 invalide.');
  }

  const info = buildSolanaDerivationPath(preset, accountIndex);
  const seed = mnemonicToSeedSync(validation.normalizedPhrase, passphrase);
  let secretSeed: Uint8Array;
  try {
    secretSeed =
      info.preset === 'deprecated'
        ? deriveBip32DeprecatedKey(seed, info.path)
        : deriveSlip10Ed25519Key(seed, info.path);
  } finally {
    wipeSolanaBuffer(seed);
  }

  const publicKeyBytes = ed25519.getPublicKey(secretSeed);
  const publicKeyAddress = base58.encode(publicKeyBytes);
  const publicKeyHex = bytesToHex(publicKeyBytes);

  return {
    publicKeyAddress,
    publicKeyHex,
    derivationPath: info.path,
    preset: info.preset,
    accountIndex: info.accountIndex,
    curveScheme: info.curveScheme,
    secretSeed,
    wipe: () => wipeSolanaBuffer(secretSeed),
  };
}

/**
 * Derives a public-only account preview for one method & index and immediately wipes the secret seed.
 */
export function deriveSolanaAccountPreview(
  rawPhrase: string,
  preset: SolanaDerivationPreset = 'bip44-change',
  accountIndex = 0,
  passphrase = '',
): SolanaAccountPreview {
  const kp = deriveSolanaKeypair(rawPhrase, preset, accountIndex, passphrase);
  try {
    return {
      method: kp.preset,
      accountIndex: kp.accountIndex,
      path: kp.derivationPath,
      curveScheme: kp.curveScheme,
      publicKeyAddress: kp.publicKeyAddress,
      publicKeyHex: kp.publicKeyHex,
    };
  } finally {
    kp.wipe();
  }
}

/**
 * Derives public-only account previews (indices startIndex..startIndex+count-1)
 * and immediately wipes every secret key buffer.
 */
export function deriveSolanaAccountPreviews(
  rawPhrase: string,
  preset: SolanaDerivationPreset = 'bip44-change',
  count = 6,
  startIndex = 0,
  passphrase = '',
): SolanaAccountPreview[] {
  const safeStart = normalizeSolanaAccountIndex(startIndex);
  const safeCount = Math.max(1, Math.min(10, Math.trunc(Number.isFinite(count) ? count : 6)));
  const end = Math.min(MAX_SOLANA_ACCOUNT_INDEX, safeStart + safeCount - 1);
  const previews: SolanaAccountPreview[] = [];
  for (let i = safeStart; i <= end; i++) {
    previews.push(deriveSolanaAccountPreview(rawPhrase, preset, i, passphrase));
  }
  return previews;
}

/**
 * Compares all 3 Phantom/Sollet methods independently for a given account index.
 */
export function compareAllSolanaDerivationPaths(
  rawPhrase: string,
  accountIndex = 0,
  passphrase = '',
): SolanaTripleDerivationResult {
  const safeIndex = normalizeSolanaAccountIndex(accountIndex);
  const bip44Change = deriveSolanaAccountPreview(rawPhrase, 'bip44-change', safeIndex, passphrase);
  const bip44 = deriveSolanaAccountPreview(rawPhrase, 'bip44', safeIndex, passphrase);
  const deprecated = deriveSolanaAccountPreview(rawPhrase, 'deprecated', safeIndex, passphrase);

  const seen = new Map<string, number>();
  for (const addr of [
    bip44Change.publicKeyAddress,
    bip44.publicKeyAddress,
    deprecated.publicKeyAddress,
  ]) {
    seen.set(addr, (seen.get(addr) ?? 0) + 1);
  }
  const duplicates = Array.from(seen.entries())
    .filter(([, count]) => count > 1)
    .map(([addr]) => addr);

  return {
    accountIndex: safeIndex,
    bip44Change,
    bip44,
    deprecated,
    allDistinct: duplicates.length === 0,
    duplicates,
    disclaimer: SOLANA_COMPATIBILITY_DISCLAIMER,
  };
}

/**
 * Derives 3-method comparison rows across a range of account indices.
 */
export function deriveTripleSolanaAccountPreviews(
  rawPhrase: string,
  count = 6,
  startIndex = 0,
  passphrase = '',
): SolanaTripleDerivationItem[] {
  const safeStart = normalizeSolanaAccountIndex(startIndex);
  const safeCount = Math.max(1, Math.min(10, Math.trunc(Number.isFinite(count) ? count : 6)));
  const end = Math.min(MAX_SOLANA_ACCOUNT_INDEX, safeStart + safeCount - 1);
  const items: SolanaTripleDerivationItem[] = [];
  for (let i = safeStart; i <= end; i++) {
    const compared = compareAllSolanaDerivationPaths(rawPhrase, i, passphrase);
    items.push({
      accountIndex: compared.accountIndex,
      bip44Change: compared.bip44Change,
      bip44: compared.bip44,
      deprecated: compared.deprecated,
      allDistinct: compared.allDistinct,
      duplicates: compared.duplicates,
    });
  }
  return items;
}

/**
 * Backward-compatible V1 dual comparison helper (BIP44 Change vs BIP44).
 */
export function compareSolanaDerivationPaths(
  rawPhrase: string,
  accountIndex = 0,
  passphrase = '',
): SolanaDualDerivationResult {
  const safeIndex = normalizeSolanaAccountIndex(accountIndex);
  const standard = deriveSolanaAccountPreview(rawPhrase, 'bip44-change', safeIndex, passphrase);
  const legacy = deriveSolanaAccountPreview(rawPhrase, 'bip44', safeIndex, passphrase);

  return {
    accountIndex: safeIndex,
    standard,
    legacy,
    differs: standard.publicKeyAddress !== legacy.publicKeyAddress,
    disclaimer: SOLANA_COMPATIBILITY_DISCLAIMER,
  };
}

/**
 * Backward-compatible V1 dual account previews helper.
 */
export function deriveDualSolanaAccountPreviews(
  rawPhrase: string,
  count = 6,
  startIndex = 0,
  passphrase = '',
): SolanaDerivationComparisonItem[] {
  const safeStart = normalizeSolanaAccountIndex(startIndex);
  const safeCount = Math.max(1, Math.min(10, Math.trunc(Number.isFinite(count) ? count : 6)));
  const end = Math.min(MAX_SOLANA_ACCOUNT_INDEX, safeStart + safeCount - 1);
  const items: SolanaDerivationComparisonItem[] = [];
  for (let i = safeStart; i <= end; i++) {
    const compared = compareSolanaDerivationPaths(rawPhrase, i, passphrase);
    items.push({
      accountIndex: compared.accountIndex,
      standard: compared.standard,
      legacy: compared.legacy,
      differs: compared.differs,
    });
  }
  return items;
}

/**
 * Distinguishes a valid Solana address with on-chain history from a valid address
 * that simply has no balance/tokens/transactions yet (never conflated with an invalid address).
 */
export function classifySolanaVerificationStatus(input: {
  balanceLamports: string | bigint;
  splTokenCount: number;
  transactionCount: number;
}): SolanaVerificationStatus {
  let lamports = 0n;
  try {
    lamports =
      typeof input.balanceLamports === 'bigint'
        ? input.balanceLamports
        : BigInt(input.balanceLamports || '0');
  } catch {
    lamports = 0n;
  }
  if (lamports > 0n || input.splTokenCount > 0 || input.transactionCount > 0) {
    return 'ACTIVE_WITH_HISTORY';
  }
  return 'VALID_EMPTY_NO_HISTORY';
}

/**
 * Validates a Solana Mainnet public address (strict Base58 decoding to exactly 32 bytes).
 */
export function isValidSolanaAddress(address: string): boolean {
  const trimmed = String(address ?? '').trim();
  if (trimmed.length < 32 || trimmed.length > 44) return false;
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(trimmed)) return false;
  try {
    const decoded = base58.decode(trimmed);
    return decoded.length === 32;
  } catch {
    return false;
  }
}

export function formatShortSolanaAddress(address: string, head = 6, tail = 6): string {
  const clean = String(address ?? '').trim();
  if (clean.length <= head + tail + 3) return clean;
  return `${clean.slice(0, head)}…${clean.slice(-tail)}`;
}

/**
 * Encrypts a Solana/Phantom-compatible recovery phrase locally with AES-256-GCM + PBKDF2-SHA256.
 * No data leaves the device.
 */
export async function encryptSolanaWalletBackup(params: {
  mnemonic: string;
  password: string;
  preset?: SolanaDerivationPreset;
  accountIndex?: number;
}): Promise<EncryptedSolanaBackup> {
  if (!params.password || params.password.length < MIN_BACKUP_PASSWORD_LENGTH) {
    throw new Error(
      `Le mot de passe de sauvegarde doit contenir au moins ${MIN_BACKUP_PASSWORD_LENGTH} caractères.`,
    );
  }
  const preset = resolveCanonicalDerivationMethod(params.preset ?? 'bip44-change');
  const accountIndex = normalizeSolanaAccountIndex(params.accountIndex ?? 0);
  const validation = validateSolanaMnemonic(params.mnemonic);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Phrase BIP39 invalide.');
  }

  const kp = deriveSolanaKeypair(validation.normalizedPhrase, preset, accountIndex);
  const publicKeyAddress = kp.publicKeyAddress;
  const derivationPath = kp.derivationPath;
  kp.wipe();

  const subtle = getWebCryptoSubtle();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();

  const passBytes = enc.encode(params.password);
  let keyMaterial: CryptoKey;
  try {
    keyMaterial = await subtle.importKey('raw', toArrayBuffer(passBytes), 'PBKDF2', false, [
      'deriveKey',
    ]);
  } finally {
    wipeSolanaBuffer(passBytes);
  }

  const aesKey = await subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );

  const plaintext = enc.encode(
    JSON.stringify({
      mnemonic: validation.normalizedPhrase,
      publicKeyAddress,
      derivationPath,
      preset,
      accountIndex,
      blockchain: 'solana-mainnet',
    }),
  );

  try {
    const cipherBuf = await subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(plaintext),
    );
    return {
      format: 'novexia-solana-phantom-backup',
      version: 1,
      network: 'mainnet-beta',
      compatibility: 'phantom-bip39-slip0010-ed25519',
      derivationPath,
      publicKeyAddress,
      kdf: 'PBKDF2-SHA256',
      iterations: PBKDF2_ITERATIONS,
      cipher: 'AES-256-GCM',
      saltB64: bytesToBase64(salt),
      ivB64: bytesToBase64(iv),
      ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
      exportedAtUtc: new Date().toISOString(),
    };
  } finally {
    wipeSolanaBuffer(plaintext);
  }
}

/**
 * Decrypts a local AES-256-GCM Solana/Phantom backup JSON purely in memory.
 */
export async function decryptSolanaWalletBackup(
  backup: EncryptedSolanaBackup,
  password: string,
): Promise<{
  mnemonic: string;
  publicKeyAddress: string;
  derivationPath: string;
  preset: CanonicalSolanaDerivationMethod;
  accountIndex: number;
}> {
  if (!backup || backup.format !== 'novexia-solana-phantom-backup' || backup.version !== 1) {
    throw new Error('Format de sauvegarde Solana/Phantom non reconnu.');
  }
  if (!password) {
    throw new Error('Mot de passe requis pour déchiffrer la sauvegarde.');
  }

  const subtle = getWebCryptoSubtle();
  const enc = new TextEncoder();
  const salt = base64ToBytes(backup.saltB64);
  const iv = base64ToBytes(backup.ivB64);
  const ciphertext = base64ToBytes(backup.ciphertextB64);

  const passBytes = enc.encode(password);
  let keyMaterial: CryptoKey;
  try {
    keyMaterial = await subtle.importKey('raw', toArrayBuffer(passBytes), 'PBKDF2', false, [
      'deriveKey',
    ]);
  } finally {
    wipeSolanaBuffer(passBytes);
  }

  const aesKey = await subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations: Math.max(100_000, backup.iterations || PBKDF2_ITERATIONS),
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );

  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(ciphertext),
    );
  } catch {
    throw new Error('Mot de passe incorrect ou fichier de sauvegarde corrompu.');
  }

  const plainBytes = new Uint8Array(plainBuf);
  try {
    const parsed = JSON.parse(new TextDecoder().decode(plainBytes)) as {
      mnemonic?: string;
      publicKeyAddress?: string;
      preset?: SolanaDerivationPreset;
      accountIndex?: number;
    };
    if (!parsed.mnemonic) {
      throw new Error('La sauvegarde ne contient pas de phrase BIP39 valide.');
    }
    const preset = resolveCanonicalDerivationMethod(parsed.preset ?? 'bip44-change');
    const accountIndex = Number.isFinite(parsed.accountIndex) ? Number(parsed.accountIndex) : 0;
    const kp = deriveSolanaKeypair(parsed.mnemonic, preset, accountIndex);
    const derivedAddr = kp.publicKeyAddress;
    const derivationPath = kp.derivationPath;
    kp.wipe();

    if (backup.publicKeyAddress && derivedAddr !== backup.publicKeyAddress) {
      throw new Error('L’adresse dérivée ne correspond pas aux métadonnées de la sauvegarde.');
    }
    return {
      mnemonic: normalizeMnemonicPhrase(parsed.mnemonic),
      publicKeyAddress: derivedAddr,
      derivationPath,
      preset,
      accountIndex,
    };
  } finally {
    wipeSolanaBuffer(plainBytes);
  }
}
