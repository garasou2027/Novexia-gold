/**
 * NOVEXIA Solana Mainnet Balance Detector — Pure Classification & Aggregation Helpers.
 *
 * ZERO DOM, ZERO network, ZERO secret handling.
 * Safe for both browser UI and Node.js backend / unit tests.
 */

import { isValidSolanaAddress } from './solanaCrypto.ts';
import type { SolanaAddressCategoryTag, SolanaTxDirection } from './types.ts';

export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const OFFICIAL_SOLANA_MAINNET_RPC = 'https://api.mainnet-beta.solana.com';
export const OFFICIAL_SOLANA_MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

export function parseLamportsBigInt(
  value: string | bigint | number | null | undefined,
): bigint {
  if (typeof value === 'bigint') return value >= 0n ? value : 0n;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return 0n;
    return BigInt(Math.trunc(value));
  }
  const clean = String(value ?? '').trim();
  if (!/^\d+$/.test(clean)) return 0n;
  try {
    return BigInt(clean);
  } catch {
    return 0n;
  }
}

/**
 * Exact integer-to-decimal conversion (supports negative deltas for transaction flows).
 */
export function formatSignedLamportsToSol(lamports: bigint): string {
  const negative = lamports < 0n;
  const abs = negative ? -lamports : lamports;
  const whole = abs / LAMPORTS_PER_SOL;
  const frac = abs % LAMPORTS_PER_SOL;
  const fracStr = frac.toString().padStart(9, '0').replace(/0+$/, '');
  const formatted = fracStr ? `${whole.toString()}.${fracStr}` : whole.toString();
  return negative ? `-${formatted}` : formatted;
}

/**
 * Exact non-negative lamports -> SOL conversion with zero floating-point drift.
 */
export function formatLamportsToSolExact(
  lamports: string | bigint | number | null | undefined,
): string {
  return formatSignedLamportsToSol(parseLamportsBigInt(lamports));
}

/**
 * Non-mutually-exclusive Solana address classification:
 * - POSITIVE_SOL       (VERT)   : balanceLamports > 0
 * - TOKENS_DETECTED    (VIOLET) : tokenCount > 0 (SPL or Token-2022 non-zero accounts)
 * - HISTORY_NO_BALANCE (BLEU)   : transactionCount > 0 && balanceLamports === 0 && tokenCount === 0
 * - NO_ACTIVITY        (GRIS)   : valid check, balanceLamports === 0, tokenCount === 0, transactionCount === 0
 * - VERIFICATION_ERROR (ROUGE)  : RPC failure / timeout / rate-limit
 */
export function classifySolanaAddressTags(input: {
  balanceLamports: string | bigint | number;
  tokenCount: number;
  transactionCount: number;
  hasError?: boolean;
}): SolanaAddressCategoryTag[] {
  if (input.hasError) {
    return ['VERIFICATION_ERROR'];
  }
  const tags: SolanaAddressCategoryTag[] = [];
  const lamports = parseLamportsBigInt(input.balanceLamports);
  const tokens = Math.max(0, Math.trunc(Number.isFinite(input.tokenCount) ? input.tokenCount : 0));
  const txs = Math.max(
    0,
    Math.trunc(Number.isFinite(input.transactionCount) ? input.transactionCount : 0),
  );

  if (lamports > 0n) {
    tags.push('POSITIVE_SOL');
  }
  if (tokens > 0) {
    tags.push('TOKENS_DETECTED');
  }
  if (txs > 0 && lamports === 0n && tokens === 0) {
    tags.push('HISTORY_NO_BALANCE');
  }
  if (lamports === 0n && tokens === 0 && txs === 0) {
    tags.push('NO_ACTIVITY');
  }
  return tags;
}

export const ADDRESS_TAG_META: Record<
  SolanaAddressCategoryTag,
  { label: string; shortLabel: string; className: string }
> = {
  POSITIVE_SOL: {
    label: 'SOLDE POSITIF',
    shortLabel: 'SOL +',
    className: 'border-emerald-400/60 bg-emerald-500/15 text-emerald-300',
  },
  TOKENS_DETECTED: {
    label: 'TOKENS DÉTECTÉS',
    shortLabel: 'TOKENS',
    className: 'border-violet-400/60 bg-violet-500/15 text-violet-200',
  },
  HISTORY_NO_BALANCE: {
    label: 'HISTORIQUE SANS SOLDE',
    shortLabel: 'HISTORIQUE',
    className: 'border-sky-400/60 bg-sky-500/15 text-sky-200',
  },
  NO_ACTIVITY: {
    label: 'AUCUNE ACTIVITÉ',
    shortLabel: 'INACTIF',
    className: 'border-slate-400/45 bg-slate-500/15 text-slate-300',
  },
  VERIFICATION_ERROR: {
    label: 'ERREUR DE VÉRIFICATION',
    shortLabel: 'ERREUR RPC',
    className: 'border-rose-500/60 bg-rose-500/15 text-rose-200',
  },
};

export interface SolanaPortfolioSummaryInput {
  address: string;
  hasError: boolean;
  balanceLamports: string | bigint | number;
  tokenCount: number;
  transactionCount: number;
  fetchedAtUtc?: string | null;
}

export interface SolanaPortfolioTotals {
  totalVerified: number;
  withSol: number;
  withTokens: number;
  withHistory: number;
  historyNoBalance: number;
  noActivity: number;
  errors: number;
  totalLamports: bigint;
  totalSolExact: string;
  lastUpdatedUtc: string | null;
}

/**
 * Computes exact dashboard counters & BigInt SOL totals across unique addresses.
 */
export function computeSolanaPortfolioTotals(
  items: SolanaPortfolioSummaryInput[],
): SolanaPortfolioTotals {
  const unique = new Map<string, SolanaPortfolioSummaryInput>();
  for (const item of items) {
    unique.set(item.address, item);
  }

  let withSol = 0;
  let withTokens = 0;
  let withHistory = 0;
  let historyNoBalance = 0;
  let noActivity = 0;
  let errors = 0;
  let totalLamports = 0n;
  let lastUpdatedUtc: string | null = null;

  for (const item of unique.values()) {
    if (item.fetchedAtUtc && (!lastUpdatedUtc || item.fetchedAtUtc > lastUpdatedUtc)) {
      lastUpdatedUtc = item.fetchedAtUtc;
    }
    const tags = classifySolanaAddressTags(item);
    if (tags.includes('VERIFICATION_ERROR')) {
      errors++;
      continue;
    }
    const lamports = parseLamportsBigInt(item.balanceLamports);
    totalLamports += lamports;
    if (tags.includes('POSITIVE_SOL')) withSol++;
    if (tags.includes('TOKENS_DETECTED')) withTokens++;
    if (item.transactionCount > 0) withHistory++;
    if (tags.includes('HISTORY_NO_BALANCE')) historyNoBalance++;
    if (tags.includes('NO_ACTIVITY')) noActivity++;
  }

  return {
    totalVerified: unique.size,
    withSol,
    withTokens,
    withHistory,
    historyNoBalance,
    noActivity,
    errors,
    totalLamports,
    totalSolExact: formatLamportsToSolExact(totalLamports),
    lastUpdatedUtc,
  };
}

/**
 * Parses a pasted list of public Solana Base58 addresses (newlines, spaces, commas, semicolons).
 */
export function extractUniqueSolanaAddresses(rawText: string): {
  valid: string[];
  invalid: string[];
} {
  const tokens = String(rawText ?? '')
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const validSet = new Set<string>();
  const invalidSet = new Set<string>();

  for (const tok of tokens) {
    if (isValidSolanaAddress(tok)) {
      validSet.add(tok);
    } else {
      invalidSet.add(tok);
    }
  }
  return {
    valid: Array.from(validSet),
    invalid: Array.from(invalidSet),
  };
}

/**
 * Interprets the exact SOL balance change for a target address in a parsed Solana transaction.
 */
export function interpretTransactionDirection(input: {
  targetAddress: string;
  accountKeys: Array<string | { pubkey?: string }>;
  preBalances: number[];
  postBalances: number[];
}): {
  direction: SolanaTxDirection;
  deltaLamports: bigint | null;
  deltaSol: string | null;
} {
  const idx = input.accountKeys.findIndex((k) =>
    typeof k === 'string' ? k === input.targetAddress : k?.pubkey === input.targetAddress,
  );
  if (
    idx < 0 ||
    typeof input.preBalances[idx] !== 'number' ||
    typeof input.postBalances[idx] !== 'number'
  ) {
    return { direction: 'UNKNOWN', deltaLamports: null, deltaSol: null };
  }
  const pre = BigInt(Math.trunc(input.preBalances[idx]!));
  const post = BigInt(Math.trunc(input.postBalances[idx]!));
  const delta = post - pre;
  const direction: SolanaTxDirection =
    delta > 0n ? 'IN' : delta < 0n ? 'OUT' : 'NEUTRAL';
  return {
    direction,
    deltaLamports: delta,
    deltaSol: formatSignedLamportsToSol(delta),
  };
}
