import { base58, bech32, bech32m } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { SATS_PER_BTC, type BtcAddressType } from '../../src/btcRecovery/types.ts';

export interface BtcAddressValidationResult {
  valid: boolean;
  normalized: string;
  addressType: BtcAddressType;
  error: string | null;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function validateBase58Check(address: string): { ok: boolean; version?: number; error?: string } {
  let decoded: Uint8Array;
  try {
    decoded = base58.decode(address);
  } catch {
    return { ok: false, error: 'Caractères Base58 invalides.' };
  }
  if (decoded.length !== 25) {
    return { ok: false, error: 'Longueur d’adresse Base58Check invalide.' };
  }
  const payload = decoded.slice(0, 21);
  const checksum = decoded.slice(21, 25);
  const expected = sha256(sha256(payload)).slice(0, 4);
  if (!bytesEqual(checksum, expected)) {
    return { ok: false, error: 'Checksum Base58Check invalide.' };
  }
  return { ok: true, version: payload[0] };
}

export function validateBitcoinAddress(raw: string): BtcAddressValidationResult {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      normalized: '',
      addressType: 'UNKNOWN',
      error: 'Veuillez saisir une adresse Bitcoin.',
    };
  }
  if (trimmed.length < 26 || trimmed.length > 90) {
    return {
      valid: false,
      normalized: trimmed,
      addressType: 'UNKNOWN',
      error: 'Longueur d’adresse Bitcoin hors plage valide (26–90 caractères).',
    };
  }
  if (/\s/.test(trimmed)) {
    return {
      valid: false,
      normalized: trimmed,
      addressType: 'UNKNOWN',
      error: 'L’adresse ne doit pas contenir d’espaces.',
    };
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('bc1')) {
    if (trimmed !== lower && trimmed !== trimmed.toUpperCase()) {
      return {
        valid: false,
        normalized: trimmed,
        addressType: 'UNKNOWN',
        error: 'Une adresse Bech32 ne peut pas mélanger majuscules et minuscules.',
      };
    }

    try {
      const dec = bech32.decode(lower as `${string}1${string}`);
      if (dec.prefix !== 'bc') {
        return {
          valid: false,
          normalized: lower,
          addressType: 'UNKNOWN',
          error: 'Préfixe réseau non mainnet (bc1 requis).',
        };
      }
      const witnessVersion = dec.words[0];
      const program = bech32.fromWords(dec.words.slice(1));
      if (witnessVersion === 0 && (program.length === 20 || program.length === 32)) {
        return {
          valid: true,
          normalized: lower,
          addressType: 'P2WPKH/P2WSH (SegWit)',
          error: null,
        };
      }
    } catch {
      // Fallback to bech32m check below for Taproot (witness v1+).
    }

    try {
      const dec = bech32m.decode(lower as `${string}1${string}`);
      if (dec.prefix !== 'bc') {
        return {
          valid: false,
          normalized: lower,
          addressType: 'UNKNOWN',
          error: 'Préfixe réseau non mainnet (bc1 requis).',
        };
      }
      const witnessVersion = dec.words[0];
      const program = bech32m.fromWords(dec.words.slice(1));
      if (witnessVersion === 1 && program.length === 32) {
        return {
          valid: true,
          normalized: lower,
          addressType: 'P2TR (Taproot)',
          error: null,
        };
      }
      if (witnessVersion >= 2 && witnessVersion <= 16 && program.length >= 2 && program.length <= 40) {
        return {
          valid: true,
          normalized: lower,
          addressType: 'P2WPKH/P2WSH (SegWit)',
          error: null,
        };
      }
      return {
        valid: false,
        normalized: lower,
        addressType: 'UNKNOWN',
        error: 'Programme témoin SegWit/Taproot invalide.',
      };
    } catch {
      return {
        valid: false,
        normalized: lower,
        addressType: 'UNKNOWN',
        error: 'Checksum Bech32/Bech32m invalide.',
      };
    }
  }

  if (trimmed.startsWith('1') || trimmed.startsWith('3')) {
    const check = validateBase58Check(trimmed);
    if (!check.ok) {
      return {
        valid: false,
        normalized: trimmed,
        addressType: 'UNKNOWN',
        error: check.error ?? 'Adresse Base58Check invalide.',
      };
    }
    if (check.version === 0x00) {
      return {
        valid: true,
        normalized: trimmed,
        addressType: 'P2PKH (Legacy)',
        error: null,
      };
    }
    if (check.version === 0x05) {
      return {
        valid: true,
        normalized: trimmed,
        addressType: 'P2SH (Script)',
        error: null,
      };
    }
    return {
      valid: false,
      normalized: trimmed,
      addressType: 'UNKNOWN',
      error: 'Version réseau non mainnet.',
    };
  }

  return {
    valid: false,
    normalized: trimmed,
    addressType: 'UNKNOWN',
    error: 'Format non reconnu. Formats mainnet supportés : 1..., 3..., bc1q..., bc1p....',
  };
}

export function isValidTxid(raw: string): boolean {
  const trimmed = (raw ?? '').trim();
  return /^[0-9a-fA-F]{64}$/.test(trimmed);
}

export function formatSatsToBtc(sats: bigint): string {
  const negative = sats < 0n;
  const abs = negative ? -sats : sats;
  const whole = abs / SATS_PER_BTC;
  const frac = (abs % SATS_PER_BTC).toString().padStart(8, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function satsToNumberBtc(sats: bigint): number {
  return Number(sats) / Number(SATS_PER_BTC);
}

export function parseBtcToSats(btcStr: string): bigint | null {
  const trimmed = (btcStr ?? '').trim();
  if (!/^-?\d+(\.\d{1,8})?$/.test(trimmed)) return null;
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [wholePart, fracPart = ''] = unsigned.split('.');
  const value = BigInt(wholePart) * SATS_PER_BTC + BigInt(fracPart.padEnd(8, '0'));
  return negative ? -value : value;
}

export function toSafeBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return BigInt(Math.trunc(value));
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return 0n;
}
