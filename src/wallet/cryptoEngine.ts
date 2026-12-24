import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { base58 } from '@scure/base';
import { TRON_DERIVATION_PATH } from './config.ts';
import type {
  DerivedTronWallet,
  EncryptedWalletBackup,
  SecureStorageInfo,
  SignedTronTransactionPayload,
  TronNetworkId,
  UnsignedTronTransactionPayload,
} from './types.ts';

const PBKDF2_ITERATIONS = 310_000;
const MIN_BACKUP_PASSWORD_LENGTH = 8;

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase().replace(/^0x/, '');
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    throw new Error('Invalid hexadecimal string.');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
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

function doubleSha256(data: Uint8Array): Uint8Array {
  return sha256(sha256(data));
}

function getWebCryptoSubtle(): SubtleCrypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || !cryptoObj.subtle) {
    throw new Error('Web Crypto API (AES-GCM/PBKDF2) is unavailable in this environment.');
  }
  return cryptoObj.subtle;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Zeroes out a sensitive key buffer in memory when locking or disposing the wallet.
 */
export function clearSecretBuffer(buf: Uint8Array | null | undefined): void {
  if (!buf) return;
  buf.fill(0);
}

/**
 * Reports honestly whether hardware-backed Android Keystore storage is available.
 * Standard web browsers and WebAPKs cannot access Android Keystore natively, so
 * decrypted keys stay strictly in volatile JS memory (never localStorage/sessionStorage).
 */
export function detectSecureStorageCapability(): SecureStorageInfo {
  const win = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null;
  const hasNativeBridge = Boolean(win && win.NovexiaKeystoreBridge);
  if (hasNativeBridge) {
    return {
      capability: 'ANDROID_KEYSTORE',
      hardwareBacked: true,
      label: 'Android Keystore Bridge Detected',
      explanation: 'Native Android Keystore secure storage bridge is available.',
    };
  }
  return {
    capability: 'WEB_MEMORY_ONLY',
    hardwareBacked: false,
    label: 'Browser / WebAPK Memory-Only (No Hardware Keystore)',
    explanation:
      'Standard web apps and WebAPKs cannot access hardware-backed Android Keystore. To stay safe, NOVEXIA never writes recovery phrases or private keys to localStorage, sessionStorage, cookies, or any server. Export an AES-256-GCM encrypted backup file to save your wallet.',
  };
}

/**
 * Converts a 21-byte TRON hex address (41 + 20 bytes) to Base58Check (T...).
 */
export function tronHexToBase58(hexAddress: string): string {
  const clean = hexAddress.trim().toLowerCase().replace(/^0x/, '');
  if (!/^41[0-9a-f]{40}$/.test(clean)) {
    throw new Error('Invalid TRON hex address (expected 41 prefix + 40 hex chars).');
  }
  const raw = hexToBytes(clean);
  const checksum = doubleSha256(raw).slice(0, 4);
  const combined = new Uint8Array(raw.length + 4);
  combined.set(raw, 0);
  combined.set(checksum, raw.length);
  return base58.encode(combined);
}

/**
 * Converts and validates a Base58Check TRON address (T...) to 41-prefixed hex.
 */
export function tronBase58ToHex(address: string): string {
  const trimmed = address.trim();
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(trimmed)) {
    throw new Error('Invalid TRON address format (must start with T and be 34 chars).');
  }
  let decoded: Uint8Array;
  try {
    decoded = base58.decode(trimmed);
  } catch {
    throw new Error('Invalid Base58 encoding in TRON address.');
  }
  if (decoded.length !== 25) {
    throw new Error('Invalid TRON address byte length.');
  }
  const payload = decoded.slice(0, 21);
  const checksum = decoded.slice(21, 25);
  if (payload[0] !== 0x41) {
    throw new Error('Invalid TRON network byte (expected 0x41).');
  }
  const expected = doubleSha256(payload).slice(0, 4);
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== expected[i]) {
      throw new Error('TRON address checksum verification failed.');
    }
  }
  return bytesToHex(payload);
}

export function isValidTronAddress(address: string): boolean {
  try {
    tronBase58ToHex(address);
    return true;
  } catch {
    return false;
  }
}

/**
 * Computes the TRON Base58Check address from a 32-byte secp256k1 private key.
 */
export function deriveTronAddressFromPrivateKey(privateKeyBytes: Uint8Array): {
  publicKeyHex: string;
  hexAddress: string;
  base58Address: string;
} {
  if (privateKeyBytes.length !== 32) {
    throw new Error('secp256k1 private key must be exactly 32 bytes.');
  }
  const uncompressedPub = secp256k1.getPublicKey(privateKeyBytes, false); // 65 bytes (04 + X + Y)
  const pubWithoutPrefix = uncompressedPub.slice(1); // 64 bytes
  const hash = keccak_256(pubWithoutPrefix); // 32 bytes
  const addrBytes = new Uint8Array(21);
  addrBytes[0] = 0x41;
  addrBytes.set(hash.slice(12), 1); // last 20 bytes
  const hexAddress = bytesToHex(addrBytes);
  return {
    publicKeyHex: bytesToHex(uncompressedPub),
    hexAddress,
    base58Address: tronHexToBase58(hexAddress),
  };
}

/**
 * Generates a fresh BIP39 mnemonic locally using CSPRNG.
 */
export function generateLocalMnemonic(wordCount: 12 | 24 = 12): string {
  const strength = wordCount === 24 ? 256 : 128;
  return generateMnemonic(wordlist, strength);
}

export function validateLocalMnemonic(mnemonic: string): boolean {
  const normalized = mnemonic.trim().toLowerCase().replace(/\s+/g, ' ');
  return validateMnemonic(normalized, wordlist);
}

/**
 * Derives a standard TRON wallet at m/44'/195'/0'/0/0 purely in memory.
 */
export function deriveTronWalletFromMnemonic(
  mnemonic: string,
  includeMnemonic = false,
): DerivedTronWallet {
  const normalized = mnemonic.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error('Invalid BIP39 recovery phrase. Check word spelling and order.');
  }
  const seed = mnemonicToSeedSync(normalized);
  try {
    const master = HDKey.fromMasterSeed(seed);
    const child = master.derive(TRON_DERIVATION_PATH);
    if (!child.privateKey) {
      throw new Error('Failed to derive TRON private key.');
    }
    const privateKeyBytes = new Uint8Array(child.privateKey);
    const derived = deriveTronAddressFromPrivateKey(privateKeyBytes);
    return {
      ...(includeMnemonic ? { mnemonic: normalized } : {}),
      privateKeyBytes,
      publicKeyHex: derived.publicKeyHex,
      hexAddress: derived.hexAddress,
      base58Address: derived.base58Address,
      derivationPath: TRON_DERIVATION_PATH,
      createdAtUtc: new Date().toISOString(),
    };
  } finally {
    clearSecretBuffer(seed);
  }
}

export function createLocalTronWallet(wordCount: 12 | 24 = 12): DerivedTronWallet {
  const mnemonic = generateLocalMnemonic(wordCount);
  return deriveTronWalletFromMnemonic(mnemonic, true);
}

/**
 * Signs a TRON transaction ID (32-byte SHA-256 hex digest of raw_data_hex) locally
 * using secp256k1 recoverable ECDSA, returning the standard 65-byte hex string (r||s||v).
 *
 * Compatible with @noble/curves v2.x (`prehash: false`, `format: 'recovered'`).
 */
export function signTronTxIdLocally(txIdHex: string, privateKeyBytes: Uint8Array): string {
  const cleanTxId = txIdHex.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(cleanTxId)) {
    throw new Error('Invalid TRON txID (expected 64 hex chars / 32 bytes).');
  }
  if (privateKeyBytes.length !== 32) {
    throw new Error('Invalid private key length for signing.');
  }
  const digest = hexToBytes(cleanTxId);
  // @noble/curves v2 returns 65 bytes [recovery(0|1), r(32), s(32)] for format: 'recovered'
  const recovered = secp256k1.sign(digest, privateKeyBytes, {
    prehash: false,
    lowS: true,
    format: 'recovered',
  });
  const recovery = recovered[0]!;
  const rs = recovered.slice(1, 65);
  const tronSig = new Uint8Array(65);
  tronSig.set(rs, 0);
  tronSig[64] = recovery + 27; // TRON/Ethereum v byte (27 or 28)
  return bytesToHex(tronSig);
}

/**
 * Verifies a 65-byte TRON signature hex matches the expected TRON Base58Check address.
 */
export function verifyTronTxSignature(
  txIdHex: string,
  signatureHex: string,
  expectedBase58Address: string,
): boolean {
  try {
    const cleanTxId = txIdHex.trim().toLowerCase().replace(/^0x/, '');
    const cleanSig = signatureHex.trim().toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{64}$/.test(cleanTxId) || !/^[0-9a-f]{130}$/.test(cleanSig)) {
      return false;
    }
    const sigBytes = hexToBytes(cleanSig);
    const v = sigBytes[64]!;
    const recovery = v >= 27 ? v - 27 : v;
    if (recovery !== 0 && recovery !== 1) return false;
    const nobleRecovered = new Uint8Array(65);
    nobleRecovered[0] = recovery;
    nobleRecovered.set(sigBytes.slice(0, 64), 1);
    const pub = secp256k1.recoverPublicKey(nobleRecovered, hexToBytes(cleanTxId), {
      prehash: false,
    });
    const point = secp256k1.Point.fromBytes(pub).toBytes(false);
    const hash = keccak_256(point.slice(1));
    const addrBytes = new Uint8Array(21);
    addrBytes[0] = 0x41;
    addrBytes.set(hash.slice(12), 1);
    return tronHexToBase58(bytesToHex(addrBytes)) === expectedBase58Address;
  } catch {
    return false;
  }
}

export function attachLocalSignatureToTransaction(
  unsignedTx: UnsignedTronTransactionPayload,
  privateKeyBytes: Uint8Array,
): SignedTronTransactionPayload {
  const signatureHex = signTronTxIdLocally(unsignedTx.txID, privateKeyBytes);
  return {
    txID: unsignedTx.txID,
    raw_data: unsignedTx.raw_data,
    raw_data_hex: unsignedTx.raw_data_hex,
    visible: unsignedTx.visible ?? true,
    signature: [signatureHex],
  };
}

/**
 * Encrypts a wallet recovery phrase locally with AES-256-GCM + PBKDF2-SHA256 (310,000 iterations).
 */
export async function encryptWalletBackup(params: {
  mnemonic: string;
  password: string;
  network: TronNetworkId;
}): Promise<EncryptedWalletBackup> {
  if (!params.password || params.password.length < MIN_BACKUP_PASSWORD_LENGTH) {
    throw new Error(`Backup password must be at least ${MIN_BACKUP_PASSWORD_LENGTH} characters.`);
  }
  const normalized = params.mnemonic.trim().toLowerCase().replace(/\s+/g, ' ');
  const derived = deriveTronWalletFromMnemonic(normalized, false);
  clearSecretBuffer(derived.privateKeyBytes);

  const subtle = getWebCryptoSubtle();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();

  const keyMaterial = await subtle.importKey(
    'raw',
    toArrayBuffer(enc.encode(params.password)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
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
      mnemonic: normalized,
      base58Address: derived.base58Address,
      derivationPath: TRON_DERIVATION_PATH,
    }),
  );
  const cipherBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    aesKey,
    toArrayBuffer(plaintext),
  );
  clearSecretBuffer(plaintext);

  return {
    format: 'novexia-tron-wallet-backup',
    version: 1,
    network: params.network,
    derivationPath: TRON_DERIVATION_PATH,
    base58Address: derived.base58Address,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-256-GCM',
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(new Uint8Array(cipherBuffer)),
    exportedAtUtc: new Date().toISOString(),
  };
}

/**
 * Decrypts a previously exported AES-256-GCM backup file locally in memory.
 */
export async function decryptWalletBackup(
  backup: EncryptedWalletBackup,
  password: string,
): Promise<DerivedTronWallet> {
  if (!backup || backup.format !== 'novexia-tron-wallet-backup' || backup.version !== 1) {
    throw new Error('Unrecognized wallet backup file format.');
  }
  if (!password) {
    throw new Error('Password is required to decrypt the backup.');
  }
  const subtle = getWebCryptoSubtle();
  const enc = new TextEncoder();
  const salt = base64ToBytes(backup.saltB64);
  const iv = base64ToBytes(backup.ivB64);
  const ciphertext = base64ToBytes(backup.ciphertextB64);

  const keyMaterial = await subtle.importKey(
    'raw',
    toArrayBuffer(enc.encode(password)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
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
    throw new Error('Incorrect backup password or corrupted backup file.');
  }
  const plainBytes = new Uint8Array(plainBuf);
  try {
    const parsed = JSON.parse(new TextDecoder().decode(plainBytes)) as {
      mnemonic?: string;
      base58Address?: string;
    };
    if (!parsed.mnemonic) {
      throw new Error('Backup does not contain a valid recovery phrase.');
    }
    const wallet = deriveTronWalletFromMnemonic(parsed.mnemonic, true);
    if (backup.base58Address && wallet.base58Address !== backup.base58Address) {
      clearSecretBuffer(wallet.privateKeyBytes);
      throw new Error('Recovered address does not match backup metadata.');
    }
    return wallet;
  } finally {
    clearSecretBuffer(plainBytes);
  }
}

export function formatShortTronAddress(address: string): string {
  const clean = address.trim();
  if (clean.length < 14) return clean;
  return `${clean.slice(0, 6)}...${clean.slice(-6)}`;
}

export function parseUsdtToUnits(amountStr: string | number): bigint {
  const s = String(amountStr).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) {
    throw new Error('Enter a valid USDT amount with up to 6 decimal places.');
  }
  const [whole, frac = ''] = s.split('.');
  const padded = frac.padEnd(6, '0');
  const units = BigInt(whole!) * 1_000_000n + BigInt(padded);
  if (units <= 0n) {
    throw new Error('Amount must be greater than 0.');
  }
  return units;
}

export function formatUnitsToUsdt(units: string | bigint): number {
  const n = typeof units === 'bigint' ? units : BigInt(units || '0');
  return Number(n) / 1_000_000;
}

export function encodeTrc20TransferParameter(toBase58Address: string, amountUnits: bigint): string {
  if (amountUnits <= 0n) {
    throw new Error('Transfer amount must be positive.');
  }
  const toHex = tronBase58ToHex(toBase58Address); // 41 + 40 hex chars
  const addr20 = toHex.slice(2).padStart(64, '0');
  const amountHex = amountUnits.toString(16).padStart(64, '0');
  return `${addr20}${amountHex}`;
}
