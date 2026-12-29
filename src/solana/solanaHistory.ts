/**
 * NOVEXIA Solana Public-Only Local History.
 *
 * SECURITY CONTRACT:
 * - Stores ONLY PUBLIC metadata (public Base58 address, derivation method, index, verification state).
 * - NEVER stores mnemonic phrases, seeds, passphrases, or private keys.
 * - Runtime sanitizer explicitly rejects forbidden secret fields before persistence.
 */

import { isValidSolanaAddress } from './solanaCrypto.ts';
import type {
  CanonicalSolanaDerivationMethod,
  SolanaHistorySource,
  SolanaHistoryVerificationState,
  SolanaPublicHistoryEntry,
} from './types.ts';

const HISTORY_STORAGE_KEY = 'novexia_solana_v2_public_history';
const MAX_HISTORY_ENTRIES = 120;

const FORBIDDEN_KEYS = new Set([
  'mnemonic',
  'seed',
  'seedphrase',
  'phrase',
  'privatekey',
  'secretkey',
  'secretseed',
  'passphrase',
  'recoveryphrase',
]);

function hasForbiddenSecretKey(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    const norm = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FORBIDDEN_KEYS.has(norm)) return true;
  }
  return false;
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function sanitizePublicHistoryEntry(
  raw: Omit<SolanaPublicHistoryEntry, 'id' | 'createdAtUtc'> & {
    id?: string;
    createdAtUtc?: string;
  },
): SolanaPublicHistoryEntry {
  if (hasForbiddenSecretKey(raw)) {
    throw new Error('Sécurité : refus de sauvegarder un champ secret dans l’historique local.');
  }
  const cleanAddr = String(raw.publicKeyAddress ?? '').trim();
  if (!isValidSolanaAddress(cleanAddr)) {
    throw new Error('Adresse publique Solana invalide pour l’historique local.');
  }
  const allowedMethods: Array<CanonicalSolanaDerivationMethod | 'public-address'> = [
    'bip44-change',
    'bip44',
    'deprecated',
    'public-address',
  ];
  const method = allowedMethods.includes(raw.method) ? raw.method : 'public-address';

  return {
    id:
      raw.id ||
      `sol_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    createdAtUtc: raw.createdAtUtc || new Date().toISOString(),
    source: raw.source,
    method,
    path: String(raw.path ?? '').slice(0, 64),
    accountIndex:
      typeof raw.accountIndex === 'number' && Number.isFinite(raw.accountIndex)
        ? Math.max(0, Math.trunc(raw.accountIndex))
        : null,
    publicKeyAddress: cleanAddr,
    verificationState: raw.verificationState,
    balanceSol: raw.balanceSol !== null ? String(raw.balanceSol).slice(0, 32) : null,
    transactionCount:
      typeof raw.transactionCount === 'number' && Number.isFinite(raw.transactionCount)
        ? Math.max(0, Math.trunc(raw.transactionCount))
        : null,
    lastActivityUtc: raw.lastActivityUtc ? String(raw.lastActivityUtc).slice(0, 40) : null,
    errorMessage: raw.errorMessage ? String(raw.errorMessage).slice(0, 200) : null,
  };
}

export function loadSolanaPublicHistory(): SolanaPublicHistoryEntry[] {
  const store = getStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: SolanaPublicHistoryEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || hasForbiddenSecretKey(item)) continue;
      try {
        out.push(sanitizePublicHistoryEntry(item as SolanaPublicHistoryEntry));
      } catch {
        // Skip invalid entries safely
      }
    }
    return out.slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function saveSolanaPublicHistory(entries: SolanaPublicHistoryEntry[]): void {
  const store = getStorage();
  if (!store) return;
  try {
    const clean = entries
      .slice(0, MAX_HISTORY_ENTRIES)
      .map((e) => sanitizePublicHistoryEntry(e));
    store.setItem(HISTORY_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota errors
  }
}

export function appendSolanaHistoryEntry(params: {
  source: SolanaHistorySource;
  method: CanonicalSolanaDerivationMethod | 'public-address';
  path: string;
  accountIndex: number | null;
  publicKeyAddress: string;
  verificationState?: SolanaHistoryVerificationState;
  balanceSol?: string | null;
  transactionCount?: number | null;
  lastActivityUtc?: string | null;
  errorMessage?: string | null;
}): SolanaPublicHistoryEntry[] {
  const entry = sanitizePublicHistoryEntry({
    source: params.source,
    method: params.method,
    path: params.path,
    accountIndex: params.accountIndex,
    publicKeyAddress: params.publicKeyAddress,
    verificationState: params.verificationState ?? 'PENDING',
    balanceSol: params.balanceSol ?? null,
    transactionCount: params.transactionCount ?? null,
    lastActivityUtc: params.lastActivityUtc ?? null,
    errorMessage: params.errorMessage ?? null,
  });
  const current = loadSolanaPublicHistory();
  const next = [entry, ...current].slice(0, MAX_HISTORY_ENTRIES);
  saveSolanaPublicHistory(next);
  return next;
}

export function updateSolanaHistoryVerification(
  publicKeyAddress: string,
  update: {
    verificationState: SolanaHistoryVerificationState;
    balanceSol?: string | null;
    transactionCount?: number | null;
    lastActivityUtc?: string | null;
    errorMessage?: string | null;
  },
): SolanaPublicHistoryEntry[] {
  const target = String(publicKeyAddress ?? '').trim();
  const current = loadSolanaPublicHistory();
  let updatedLatest = false;
  const next = current.map((e) => {
    if (!updatedLatest && e.publicKeyAddress === target) {
      updatedLatest = true;
      return sanitizePublicHistoryEntry({
        ...e,
        verificationState: update.verificationState,
        balanceSol: update.balanceSol !== undefined ? update.balanceSol : e.balanceSol,
        transactionCount:
          update.transactionCount !== undefined ? update.transactionCount : e.transactionCount,
        lastActivityUtc:
          update.lastActivityUtc !== undefined ? update.lastActivityUtc : e.lastActivityUtc,
        errorMessage: update.errorMessage !== undefined ? update.errorMessage : e.errorMessage,
      });
    }
    return e;
  });
  if (updatedLatest) {
    saveSolanaPublicHistory(next);
  }
  return next;
}

export function clearSolanaPublicHistory(): void {
  const store = getStorage();
  if (!store) return;
  try {
    store.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    // Ignore errors
  }
}

/**
 * Counts duplicate occurrences of public addresses in the history list.
 */
export function detectHistoryDuplicates(entries: SolanaPublicHistoryEntry[]): {
  addressCounts: Map<string, number>;
  duplicateAddresses: Set<string>;
  duplicateEntryCount: number;
} {
  const addressCounts = new Map<string, number>();
  for (const e of entries) {
    addressCounts.set(e.publicKeyAddress, (addressCounts.get(e.publicKeyAddress) ?? 0) + 1);
  }
  const duplicateAddresses = new Set<string>();
  let duplicateEntryCount = 0;
  for (const [addr, count] of addressCounts.entries()) {
    if (count > 1) {
      duplicateAddresses.add(addr);
      duplicateEntryCount += count;
    }
  }
  return { addressCounts, duplicateAddresses, duplicateEntryCount };
}
