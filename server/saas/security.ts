import crypto from 'node:crypto';
import type { Request } from 'express';
import type { UsdtNetwork } from '../../src/saas/types.ts';

const SCRYPT_KEYLEN = 64;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TRON_ADDR_RE = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const EVM_ADDR_RE = /^0x[a-fA-F0-9]{40}$/;
const TRON_TX_RE = /^[a-fA-F0-9]{64}$/;
const EVM_TX_RE = /^0x[a-fA-F0-9]{64}$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function validateEmail(email: string): boolean {
  const norm = normalizeEmail(email);
  return norm.length >= 5 && norm.length <= 254 && EMAIL_RE.test(norm);
}

export function validatePasswordStrength(password: string): { valid: boolean; reason?: string } {
  if (typeof password !== 'string' || password.length < 8) {
    return { valid: false, reason: 'Le mot de passe doit contenir au moins 8 caractères.' };
  }
  if (password.length > 128) {
    return { valid: false, reason: 'Le mot de passe ne doit pas dépasser 128 caractères.' };
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return { valid: false, reason: 'Le mot de passe doit contenir au moins une lettre et un chiffre.' };
  }
  return { valid: true };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.startsWith('scrypt:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

export function validateWalletAddress(network: UsdtNetwork, address: string): { valid: boolean; reason?: string } {
  const trimmed = address.trim();
  if (!trimmed) {
    return { valid: true }; // empty string means intentionally unconfigured
  }
  if (network === 'TRC20') {
    if (!TRON_ADDR_RE.test(trimmed)) {
      return { valid: false, reason: 'Adresse TRON TRC20 invalide (doit commencer par T et faire 34 caractères).' };
    }
    return { valid: true };
  }
  if (!EVM_ADDR_RE.test(trimmed)) {
    return { valid: false, reason: `Adresse ${network} invalide (doit commencer par 0x suivi de 40 caractères hexadécimaux).` };
  }
  return { valid: true };
}

const BTC_ADDR_RE = /^(bc1[ac-hj-np-z02-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/;

export function validateExtraCryptoAddress(
  asset: 'BTC' | 'ETH',
  address: string,
): { valid: boolean; reason?: string } {
  const trimmed = address.trim();
  if (!trimmed) {
    return { valid: true };
  }
  if (asset === 'BTC') {
    if (!BTC_ADDR_RE.test(trimmed)) {
      return {
        valid: false,
        reason: 'Adresse Bitcoin (BTC) invalide (format Bech32 bc1... ou Base58 1.../3... attendu).',
      };
    }
    return { valid: true };
  }
  if (!EVM_ADDR_RE.test(trimmed)) {
    return {
      valid: false,
      reason: 'Adresse Ethereum (ETH) invalide (0x suivi de 40 caractères hexadécimaux attendu).',
    };
  }
  return { valid: true };
}

export function validateTxHash(network: UsdtNetwork, txHash: string): { valid: boolean; normalized: string; reason?: string } {
  const trimmed = txHash.trim();
  if (network === 'TRC20') {
    if (!TRON_TX_RE.test(trimmed)) {
      return { valid: false, normalized: '', reason: 'Hash de transaction TRON invalide (64 caractères hexadécimaux attendus).' };
    }
    return { valid: true, normalized: trimmed.toLowerCase() };
  }
  if (!EVM_TX_RE.test(trimmed)) {
    return { valid: false, normalized: '', reason: `Hash de transaction ${network} invalide (0x + 64 caractères hexadécimaux attendus).` };
  }
  return { valid: true, normalized: trimmed.toLowerCase() };
}

export function parseBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    return token.length >= 20 ? token : null;
  }
  return null;
}

export function parseCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const pairs = header.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim());
      } catch {
        return pair.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

export function verifyCsrfForCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (req.headers['x-requested-with'] === 'novexia-web') return true;
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (typeof origin === 'string' && typeof host === 'string') {
    try {
      const originHost = new URL(origin).host;
      return originHost === host;
    } catch {
      return false;
    }
  }
  return false;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

export class SlidingRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;

  constructor(maxAttempts: number, windowMs: number) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  check(key: string, nowMs = Date.now()): RateLimitResult {
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= nowMs) {
      this.buckets.set(key, { count: 1, resetAt: nowMs + this.windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (bucket.count >= this.maxAttempts) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000)) };
    }
    bucket.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}
