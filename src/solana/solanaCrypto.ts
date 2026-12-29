/**
 * NOVEXIA Solana & Phantom-Compatible Local Cryptography Engine.
 *
 * SECURITY CONTRACT:
 * - 100% local in-memory processing (browser / Node tests only).
 * - ZERO network calls.
 * - ZERO localStorage, sessionStorage, IndexedDB, or cookie writes.
 * - Uses CSPRNG via @scure/bip39 + Web Crypto API.
 * - Implements exact SLIP-0010 Ed25519 hardened key derivation compatible with Phantom Wallet.
 * - Strictly separate from the existing TRON TRC20 module (secp256k1).
 */

import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { base58 } from '@scure/base';
import {
  generateMnemonic,
  mnemonicToEntropy,
  mnemonicToSeedSync,
  validateMnemonic,
} from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import type {
  DerivedSolanaKeypair,
  EncryptedSolanaBackup,
  MnemonicValidationResult,
  SolanaAccountPreview,
  SolanaDerivationComparisonItem,
  SolanaDerivationInfo,
  SolanaDerivationPreset,
  SolanaDualDerivationResult,
  SolanaVerificationStatus,
} from './types.ts';

const ED25519_SLIP10_CURVE = new TextEncoder().encode('ed25519 seed');
const HARDENED_OFFSET = 0x80000000;
const PBKDF2_ITERATIONS = 310_000;
const MIN_BACKUP_PASSWORD_LENGTH = 8;
const WORDLIST_SET = new Set<string>(wordlist);

export const MAX_SOLANA_ACCOUNT_INDEX = 100;

export const SOLANA_COMPATIBILITY_DISCLAIMER =
  "Ces deux chemins de dérivation (Phantom Standard m/44'/501'/i'/0' et Phantom Legacy m/44'/501'/i') couvrent les formats BIP39 les plus courants de Phantom, mais ne couvrent pas toutes les anciennes méthodes de création de portefeuilles Phantom ou Solana (ex. clé privée brute importée, passphrase BIP39 personnalisée, portefeuilles Solflare/Slope/Ledger ou schémas propriétaires antérieurs).";

export const SOLANA_DERIVATION_PRESETS: ReadonlyArray<{
  preset: SolanaDerivationPreset;
  label: string;
  shortLabel: string;
  description: string;
  template: string;
}> = [
  {
    preset: 'phantom-standard',
    label: "Phantom Standard (m/44'/501'/i'/0')",
    shortLabel: 'Phantom Standard',
    description: 'Chemin de dérivation par défaut utilisé par les versions récentes de Phantom Wallet pour Solana.',
    template: "m/44'/501'/{i}'/0'",
  },
  {
    preset: 'phantom-legacy',
    label: "Phantom Legacy (m/44'/501'/i')",
    shortLabel: 'Phantom Legacy',
    description: 'Ancien format Solana (compatibilité Sollet / anciens comptes Phantom).',
    template: "m/44'/501'/{i}'",
  },
];

export function normalizeSolanaAccountIndex(accountIndex: number): number {
  if (!Number.isFinite(accountIndex)) return 0;
  return Math.max(0, Math.min(MAX_SOLANA_ACCOUNT_INDEX, Math.trunc(accountIndex)));
}

export function buildSolanaDerivationPath(
  preset: SolanaDerivationPreset = 'phantom-standard',
  accountIndex = 0,
): SolanaDerivationInfo {
  const safeIndex = normalizeSolanaAccountIndex(accountIndex);
  if (preset === 'phantom-legacy') {
    return {
      preset,
      accountIndex: safeIndex,
      path: `m/44'/501'/${safeIndex}'`,
      label: `Compte #${safeIndex} · Phantom Legacy`,
    };
  }
  return {
    preset: 'phantom-standard',
    accountIndex: safeIndex,
    path: `m/44'/501'/${safeIndex}'/0'`,
    label: `Compte #${safeIndex} · Phantom Standard`,
  };
}

function bytesToHex(bytes: Uint8Array): string {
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
 * Generates a fresh 12-word (128-bit) or 24-word (256-bit) BIP39 recovery phrase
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
      error: `Nombre de mots invalide (${wordCount}). Une phrase Phantom compatible doit contenir exactement 12 ou 24 mots.`,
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
 * Derives a Solana Ed25519 keypair and Base58 public address from a BIP39 mnemonic.
 * Always call `keypair.wipe()` when finished to zero the secret seed in memory.
 */
export function deriveSolanaKeypair(
  rawPhrase: string,
  preset: SolanaDerivationPreset = 'phantom-standard',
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
    secretSeed = deriveSlip10Ed25519Key(seed, info.path);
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
    secretSeed,
    wipe: () => wipeSolanaBuffer(secretSeed),
  };
}

/**
 * Derives public-only account previews (indices startIndex..startIndex+count-1)
 * and immediately wipes every secret key buffer.
 */
export function deriveSolanaAccountPreviews(
  rawPhrase: string,
  preset: SolanaDerivationPreset = 'phantom-standard',
  count = 6,
  startIndex = 0,
  passphrase = '',
): SolanaAccountPreview[] {
  const safeStart = normalizeSolanaAccountIndex(startIndex);
  const safeCount = Math.max(1, Math.min(10, Math.trunc(Number.isFinite(count) ? count : 6)));
  const end = Math.min(MAX_SOLANA_ACCOUNT_INDEX, safeStart + safeCount - 1);
  const previews: SolanaAccountPreview[] = [];
  for (let i = safeStart; i <= end; i++) {
    const kp = deriveSolanaKeypair(rawPhrase, preset, i, passphrase);
    try {
      previews.push({
        accountIndex: i,
        path: kp.derivationPath,
        publicKeyAddress: kp.publicKeyAddress,
        publicKeyHex: kp.publicKeyHex,
      });
    } finally {
      kp.wipe();
    }
  }
  return previews;
}

/**
 * Independently derives BOTH Phantom Standard (m/44'/501'/i'/0') and Phantom Legacy (m/44'/501'/i')
 * public addresses for a given account index, detects divergence, and immediately wipes secret seeds.
 */
export function compareSolanaDerivationPaths(
  rawPhrase: string,
  accountIndex = 0,
  passphrase = '',
): SolanaDualDerivationResult {
  const safeIndex = normalizeSolanaAccountIndex(accountIndex);
  const stdKp = deriveSolanaKeypair(rawPhrase, 'phantom-standard', safeIndex, passphrase);
  let standard: SolanaAccountPreview;
  try {
    standard = {
      accountIndex: safeIndex,
      path: stdKp.derivationPath,
      publicKeyAddress: stdKp.publicKeyAddress,
      publicKeyHex: stdKp.publicKeyHex,
    };
  } finally {
    stdKp.wipe();
  }

  const legKp = deriveSolanaKeypair(rawPhrase, 'phantom-legacy', safeIndex, passphrase);
  let legacy: SolanaAccountPreview;
  try {
    legacy = {
      accountIndex: safeIndex,
      path: legKp.derivationPath,
      publicKeyAddress: legKp.publicKeyAddress,
      publicKeyHex: legKp.publicKeyHex,
    };
  } finally {
    legKp.wipe();
  }

  return {
    accountIndex: safeIndex,
    standard,
    legacy,
    differs: standard.publicKeyAddress !== legacy.publicKeyAddress,
    disclaimer: SOLANA_COMPATIBILITY_DISCLAIMER,
  };
}

/**
 * Derives side-by-side Standard vs Legacy public previews across a range of account indices.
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
    lamports = typeof input.balanceLamports === 'bigint' ? input.balanceLamports : BigInt(input.balanceLamports || '0');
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
  const preset = params.preset ?? 'phantom-standard';
  const accountIndex = params.accountIndex ?? 0;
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
  preset: SolanaDerivationPreset;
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
    const preset: SolanaDerivationPreset =
      parsed.preset === 'phantom-legacy' ? 'phantom-legacy' : 'phantom-standard';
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
