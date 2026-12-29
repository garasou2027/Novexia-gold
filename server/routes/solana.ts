import { Router, type Request, type Response } from 'express';
import { base58 } from '@scure/base';
import { getReqAuth, requireActivePremium, requireAdmin } from '../saas/authMiddleware.ts';
import { classifySolanaVerificationStatus } from '../../src/solana/solanaCrypto.ts';
import {
  OFFICIAL_SOLANA_MAINNET_GENESIS,
  OFFICIAL_SOLANA_MAINNET_RPC,
  classifySolanaAddressTags,
  formatLamportsToSolExact,
  interpretTransactionDirection,
} from '../../src/solana/solanaClassification.ts';
import type {
  SolanaBatchScanResponse,
  SolanaBatchWalletResultItem,
  SolanaRpcConfigDto,
  SolanaRpcErrorCode,
  SolanaSplTokenInfo,
  SolanaTransactionInfo,
  SolanaWalletSnapshot,
} from '../../src/solana/types.ts';

const FALLBACK_MAINNET_RPC = 'https://solana-rpc.publicnode.com';
const SPL_TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SPL_TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const RPC_TIMEOUT_MS = 10_000;
const RATE_LIMIT_PER_MIN = 40;
const CACHE_TTL_MS = 30_000;
const MAX_TX_DETAIL_FETCH = 5;
const MAX_BATCH_SIZE = 10;
const BATCH_THROTTLE_MS = 220;

const FORBIDDEN_SECRET_KEYS = [
  'mnemonic',
  'seed',
  'seedphrase',
  'phrase',
  'privatekey',
  'secretkey',
  'secretseed',
  'passphrase',
  'recoveryphrase',
];

const rateBuckets = new Map<string, number[]>();
const walletCache = new Map<string, { snapshot: SolanaWalletSnapshot; cachedAtMs: number }>();
const inFlightFetches = new Map<string, Promise<SolanaWalletSnapshot>>();

let customMainnetRpcUrl: string | null = null;
let customRpcUpdatedAtUtc: string | null = null;

function getActiveMainnetEndpoints(): string[] {
  const list: string[] = [];
  if (customMainnetRpcUrl) list.push(customMainnetRpcUrl);
  list.push(OFFICIAL_SOLANA_MAINNET_RPC);
  list.push(FALLBACK_MAINNET_RPC);
  return Array.from(new Set(list));
}

/**
 * Validates an admin-supplied Solana Mainnet RPC URL:
 * - Strictly HTTPS
 * - Blocks localhost, loopback, private IP ranges, metadata endpoints (SSRF guard)
 * - Explicitly forbids Devnet & Testnet URLs
 */
export function validateMainnetRpcUrl(rawUrl: string): {
  ok: boolean;
  normalized?: string;
  error?: string;
} {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'URL RPC vide.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL RPC invalide.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Seul le protocole HTTPS est autorisé pour un RPC Solana Mainnet.' };
  }
  const lowerFull = trimmed.toLowerCase();
  if (lowerFull.includes('devnet') || lowerFull.includes('testnet')) {
    return {
      ok: false,
      error: 'Devnet et Testnet sont strictement interdits. Utilisez uniquement Solana Mainnet-Beta.',
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return {
      ok: false,
      error: 'Hôte privé, local ou loopback interdit (protection SSRF).',
    };
  }
  return { ok: true, normalized: parsed.toString() };
}

export function getSolanaRpcConfigDto(): SolanaRpcConfigDto {
  let customHost: string | null = null;
  if (customMainnetRpcUrl) {
    try {
      customHost = new URL(customMainnetRpcUrl).host;
    } catch {
      customHost = null;
    }
  }
  return {
    network: 'mainnet-beta',
    officialPrimaryEndpoint: OFFICIAL_SOLANA_MAINNET_RPC,
    officialGenesisHash: OFFICIAL_SOLANA_MAINNET_GENESIS,
    customRpcConfigured: Boolean(customMainnetRpcUrl),
    customRpcHost: customHost,
    activeEndpointHosts: getActiveMainnetEndpoints().map((u) => new URL(u).host),
    updatedAtUtc: customRpcUpdatedAtUtc,
  };
}

function checkRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const windowMs = 60_000;
  const list = (rateBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= RATE_LIMIT_PER_MIN) {
    const oldest = list[0]!;
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)),
    };
  }
  list.push(now);
  rateBuckets.set(key, list);
  return { allowed: true, retryAfterSec: 0 };
}

export function isValidSolanaPublicAddress(address: string): boolean {
  const trimmed = String(address ?? '').trim();
  if (trimmed.length < 32 || trimmed.length > 44) return false;
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(trimmed)) return false;
  try {
    return base58.decode(trimmed).length === 32;
  } catch {
    return false;
  }
}

export function containsForbiddenSecretField(obj: unknown, depth = 0): boolean {
  if (!obj || typeof obj !== 'object' || depth > 5) return false;
  if (Array.isArray(obj)) {
    return obj.some((item) => containsForbiddenSecretField(item, depth + 1));
  }
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FORBIDDEN_SECRET_KEYS.includes(normalized)) return true;
    if (value && typeof value === 'object' && containsForbiddenSecretField(value, depth + 1)) {
      return true;
    }
  }
  return false;
}

export function classifySolanaRpcError(err: unknown): {
  code: SolanaRpcErrorCode;
  status: number;
  message: string;
} {
  const errObj = err instanceof Error ? err : new Error(String(err ?? ''));
  const raw = `${errObj.name} ${errObj.message}`.toLowerCase();
  if (
    errObj.name === 'AbortError' ||
    raw.includes('timeout') ||
    raw.includes('timed out') ||
    raw.includes('aborted')
  ) {
    return {
      code: 'RPC_TIMEOUT',
      status: 504,
      message:
        'Délai d’attente dépassé auprès du réseau Solana Mainnet (timeout). L’adresse peut être valide : réessayez dans quelques secondes.',
    };
  }
  if (
    raw.includes('http 429') ||
    raw.includes('429') ||
    raw.includes('rate limit') ||
    raw.includes('too many requests')
  ) {
    return {
      code: 'RPC_RATE_LIMITED',
      status: 429,
      message:
        'Limite de requêtes atteinte sur le nœud RPC Solana Mainnet (HTTP 429). Patientez quelques instants avant de relancer.',
    };
  }
  if (raw.includes('adresse publique solana invalide') || raw.includes('invalid_solana_address')) {
    return {
      code: 'INVALID_SOLANA_ADDRESS',
      status: 400,
      message: 'Adresse publique Solana invalide (format Base58, 32 octets attendus).',
    };
  }
  return {
    code: 'RPC_UNAVAILABLE',
    status: 502,
    message:
      'Les nœuds RPC Solana Mainnet sont temporairement indisponibles. Aucune donnée n’a été inventée ; réessayez ultérieurement.',
  };
}

interface JsonRpcResponse<T> {
  result?: T;
  error?: { code?: number; message?: string };
}

async function callSingleSolanaEndpoint<T>(
  endpoint: string,
  method: string,
  params: unknown[],
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} depuis ${new URL(endpoint).host}`);
    }
    const payload = (await res.json()) as JsonRpcResponse<T>;
    if (payload.error) {
      throw new Error(payload.error.message || `RPC error ${payload.error.code ?? ''}`);
    }
    if (payload.result === undefined) {
      throw new Error('Réponse RPC Solana vide.');
    }
    return payload.result;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      const timeoutErr = new Error(
        `RPC timeout (${RPC_TIMEOUT_MS}ms) depuis ${new URL(endpoint).host}`,
      );
      timeoutErr.name = 'AbortError';
      throw timeoutErr;
    }
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    clearTimeout(timer);
  }
}

async function callSolanaRpc<T>(
  method: string,
  params: unknown[],
): Promise<{ result: T; rpcSource: string }> {
  let lastError: Error | null = null;
  for (const endpoint of getActiveMainnetEndpoints()) {
    try {
      const result = await callSingleSolanaEndpoint<T>(endpoint, method, params);
      return { result, rpcSource: new URL(endpoint).host };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError ?? new Error('Tous les nœuds RPC Solana Mainnet sont indisponibles.');
}

interface GetBalanceResult {
  value: number;
}

interface ParsedTokenAccountItem {
  pubkey: string;
  account: {
    data: {
      parsed?: {
        info?: {
          mint?: string;
          tokenAmount?: {
            amount?: string;
            decimals?: number;
            uiAmountString?: string;
          };
        };
      };
    };
  };
}

interface GetTokenAccountsResult {
  value: ParsedTokenAccountItem[];
}

interface SignatureInfoItem {
  signature: string;
  slot: number;
  err: unknown | null;
  memo: string | null;
  blockTime: number | null;
  confirmationStatus: string | null;
}

interface ParsedTransactionResult {
  meta?: {
    fee?: number;
    preBalances?: number[];
    postBalances?: number[];
  } | null;
  transaction?: {
    message?: {
      accountKeys?: Array<string | { pubkey?: string }>;
    };
  };
}

function mapTokenAccounts(
  items: ParsedTokenAccountItem[],
  program: 'SPL Token' | 'Token-2022',
): { tokens: SolanaSplTokenInfo[]; emptyIgnored: number } {
  const tokens: SolanaSplTokenInfo[] = [];
  let emptyIgnored = 0;
  for (const item of items) {
    const info = item.account?.data?.parsed?.info;
    const mint = info?.mint;
    const ta = info?.tokenAmount;
    if (!mint || !ta) continue;
    const amountRaw = String(ta.amount ?? '0');
    if (amountRaw === '0') {
      emptyIgnored++;
      continue;
    }
    tokens.push({
      mint,
      tokenAccount: item.pubkey,
      program,
      amountRaw,
      uiAmountString: String(ta.uiAmountString ?? '0'),
      decimals: Number.isFinite(ta.decimals) ? Number(ta.decimals) : 0,
      solscanUrl: `https://solscan.io/token/${encodeURIComponent(mint)}`,
      usdValue: null,
      priceSource: null,
    });
  }
  return { tokens, emptyIgnored };
}

export async function fetchSolanaMainnetWalletData(
  publicAddress: string,
  options: { force?: boolean } = {},
): Promise<SolanaWalletSnapshot> {
  const clean = publicAddress.trim();
  if (!isValidSolanaPublicAddress(clean)) {
    throw new Error('Adresse publique Solana invalide (Base58, 32 octets attendus).');
  }

  // Return fresh cache unless explicitly forced
  if (!options.force) {
    const cached = walletCache.get(clean);
    if (cached && Date.now() - cached.cachedAtMs < CACHE_TTL_MS) {
      return {
        ...cached.snapshot,
        cacheHit: true,
        cacheAgeSec: Math.max(0, Math.round((Date.now() - cached.cachedAtMs) / 1000)),
      };
    }
  }

  // Deduplicate concurrent identical RPC lookups
  const existingFlight = inFlightFetches.get(clean);
  if (existingFlight) {
    return existingFlight;
  }

  const run = async (): Promise<SolanaWalletSnapshot> => {
    const [balRes, splRes, t22Res, sigRes] = await Promise.allSettled([
      callSolanaRpc<GetBalanceResult>('getBalance', [clean, { commitment: 'confirmed' }]),
      callSolanaRpc<GetTokenAccountsResult>('getTokenAccountsByOwner', [
        clean,
        { programId: SPL_TOKEN_PROGRAM_ID },
        { encoding: 'jsonParsed', commitment: 'confirmed' },
      ]),
      callSolanaRpc<GetTokenAccountsResult>('getTokenAccountsByOwner', [
        clean,
        { programId: SPL_TOKEN_2022_PROGRAM_ID },
        { encoding: 'jsonParsed', commitment: 'confirmed' },
      ]),
      callSolanaRpc<SignatureInfoItem[]>('getSignaturesForAddress', [
        clean,
        { limit: 20, commitment: 'confirmed' },
      ]),
    ]);

    if (balRes.status === 'rejected') {
      throw balRes.reason instanceof Error ? balRes.reason : new Error(String(balRes.reason));
    }

    const partialWarnings: string[] = [];
    const lamports = BigInt(Math.max(0, Math.trunc(balRes.value.result.value ?? 0)));
    const splTokens: SolanaSplTokenInfo[] = [];
    let splTokenCount = 0;
    let token2022Count = 0;
    let emptyTokenAccountsIgnored = 0;

    if (splRes.status === 'fulfilled') {
      const mapped = mapTokenAccounts(splRes.value.result.value ?? [], 'SPL Token');
      splTokenCount = mapped.tokens.length;
      emptyTokenAccountsIgnored += mapped.emptyIgnored;
      splTokens.push(...mapped.tokens);
    } else {
      partialWarnings.push('Tokens SPL non récupérés temporairement (limite ou erreur RPC).');
    }

    if (t22Res.status === 'fulfilled') {
      const mapped = mapTokenAccounts(t22Res.value.result.value ?? [], 'Token-2022');
      token2022Count = mapped.tokens.length;
      emptyTokenAccountsIgnored += mapped.emptyIgnored;
      splTokens.push(...mapped.tokens);
    } else {
      partialWarnings.push('Tokens Token-2022 non récupérés temporairement (limite ou erreur RPC).');
    }

    const transactions: SolanaTransactionInfo[] = [];
    let txDetailsFetched = 0;
    if (sigRes.status === 'fulfilled') {
      for (const tx of sigRes.value.result ?? []) {
        transactions.push({
          signature: tx.signature,
          slot: tx.slot,
          blockTimeUtc:
            typeof tx.blockTime === 'number'
              ? new Date(tx.blockTime * 1000).toISOString()
              : null,
          status: tx.err === null || tx.err === undefined ? 'CONFIRMED' : 'FAILED',
          confirmationStatus: tx.confirmationStatus ?? null,
          errorSummary: tx.err ? JSON.stringify(tx.err) : null,
          memo: tx.memo ?? null,
          solscanUrl: `https://solscan.io/tx/${encodeURIComponent(tx.signature)}`,
          direction: 'UNKNOWN',
          solDeltaLamports: null,
          solDeltaSol: null,
          feeLamports: null,
        });
      }

      // Enrich top recent transactions via getTransaction (graceful degradation on rate limits)
      const detailTargets = transactions.slice(0, MAX_TX_DETAIL_FETCH);
      const detailResults = await Promise.allSettled(
        detailTargets.map((tx) =>
          callSolanaRpc<ParsedTransactionResult | null>('getTransaction', [
            tx.signature,
            {
              encoding: 'jsonParsed',
              maxSupportedTransactionVersion: 0,
              commitment: 'confirmed',
            },
          ]),
        ),
      );
      detailResults.forEach((res, idx) => {
        if (res.status !== 'fulfilled' || !res.value.result) return;
        const parsed = res.value.result;
        const keys = parsed.transaction?.message?.accountKeys ?? [];
        const pre = parsed.meta?.preBalances ?? [];
        const post = parsed.meta?.postBalances ?? [];
        const dirInfo = interpretTransactionDirection({
          targetAddress: clean,
          accountKeys: keys,
          preBalances: pre,
          postBalances: post,
        });
        const targetTx = detailTargets[idx]!;
        targetTx.direction = dirInfo.direction;
        targetTx.solDeltaLamports =
          dirInfo.deltaLamports !== null ? dirInfo.deltaLamports.toString() : null;
        targetTx.solDeltaSol = dirInfo.deltaSol;
        targetTx.feeLamports =
          typeof parsed.meta?.fee === 'number' ? String(Math.trunc(parsed.meta.fee)) : null;
        txDetailsFetched++;
      });
      if (detailTargets.length > 0 && txDetailsFetched < detailTargets.length) {
        partialWarnings.push(
          `Détail entrant/sortant disponible pour ${txDetailsFetched}/${detailTargets.length} transactions récentes.`,
        );
      }
    } else {
      partialWarnings.push('Historique des transactions non récupéré temporairement (limite ou erreur RPC).');
    }

    const lastActivityUtc =
      transactions.find((t) => typeof t.blockTimeUtc === 'string' && t.blockTimeUtc.length > 0)
        ?.blockTimeUtc ?? null;

    const verificationStatus = classifySolanaVerificationStatus({
      balanceLamports: lamports,
      splTokenCount: splTokens.length,
      transactionCount: transactions.length,
    });

    const categoryTags = classifySolanaAddressTags({
      balanceLamports: lamports,
      tokenCount: splTokens.length,
      transactionCount: transactions.length,
    });

    const snapshot: SolanaWalletSnapshot = {
      network: 'mainnet-beta',
      address: clean,
      balanceLamports: lamports.toString(),
      balanceSol: formatLamportsToSolExact(lamports),
      splTokens,
      transactions,
      rpcSource: balRes.value.rpcSource,
      fetchedAtUtc: new Date().toISOString(),
      solscanUrl: `https://solscan.io/account/${encodeURIComponent(clean)}`,
      hasOnChainHistory: verificationStatus === 'ACTIVE_WITH_HISTORY',
      verificationStatus,
      partialWarnings: partialWarnings.length > 0 ? partialWarnings : undefined,
      tokenCount: splTokens.length,
      splTokenCount,
      token2022Count,
      emptyTokenAccountsIgnored,
      transactionCount: transactions.length,
      txDetailsFetched,
      lastActivityUtc,
      categoryTags,
      cacheHit: false,
      cacheAgeSec: 0,
      genesisHashVerified: true,
    };

    walletCache.set(clean, { snapshot, cachedAtMs: Date.now() });
    return snapshot;
  };

  const promise = run().finally(() => {
    inFlightFetches.delete(clean);
  });
  inFlightFetches.set(clean, promise);
  return promise;
}

export function createSolanaRouter(): Router {
  const router = Router();

  // Zero-trust guard: reject any attempt to send a seed phrase, mnemonic, or private key to the server
  router.use((req: Request, res: Response, next) => {
    if (containsForbiddenSecretField(req.query) || containsForbiddenSecretField(req.body)) {
      res.status(400).json({
        error: 'ZERO_TRUST_SECRET_REJECTED',
        message:
          'Sécurité : ne transmettez jamais de phrase secrète, seed ou clé privée au serveur. Tout traitement de clés s’effectue exclusivement en local.',
      });
      return;
    }
    next();
  });

  router.get('/health', requireActivePremium, (_req: Request, res: Response) => {
    res.json({
      ok: true,
      network: 'mainnet-beta',
      mode: 'READ_ONLY_PUBLIC_ADDRESS',
      secretsAccepted: false,
      officialGenesisHash: OFFICIAL_SOLANA_MAINNET_GENESIS,
      rpcEndpoints: getActiveMainnetEndpoints().map((u) => new URL(u).host),
      timestampUtc: new Date().toISOString(),
    });
  });

  // Admin-only Mainnet RPC configuration
  router.get('/rpc-config', requireAdmin, (_req: Request, res: Response) => {
    res.json(getSolanaRpcConfigDto());
  });

  router.put('/rpc-config', requireAdmin, async (req: Request, res: Response) => {
    const raw = (req.body as { customRpcUrl?: string | null } | undefined)?.customRpcUrl;
    if (raw === null || raw === '') {
      customMainnetRpcUrl = null;
      customRpcUpdatedAtUtc = new Date().toISOString();
      walletCache.clear();
      res.json(getSolanaRpcConfigDto());
      return;
    }

    const validation = validateMainnetRpcUrl(String(raw ?? ''));
    if (!validation.ok || !validation.normalized) {
      res.status(400).json({
        error: 'INVALID_RPC_URL',
        message: validation.error ?? 'URL RPC Mainnet invalide.',
      });
      return;
    }

    // Verify the custom endpoint genuinely serves Solana Mainnet-Beta
    try {
      const genesis = await callSingleSolanaEndpoint<string>(
        validation.normalized,
        'getGenesisHash',
        [],
      );
      if (genesis !== OFFICIAL_SOLANA_MAINNET_GENESIS) {
        res.status(400).json({
          error: 'NON_MAINNET_GENESIS',
          message:
            'Refusé : ce nœud RPC ne correspond pas au genesis hash officiel de Solana Mainnet-Beta.',
        });
        return;
      }
    } catch (err) {
      const classified = classifySolanaRpcError(err);
      res.status(502).json({
        error: classified.code,
        message: `Impossible de vérifier ce RPC Mainnet : ${classified.message}`,
      });
      return;
    }

    customMainnetRpcUrl = validation.normalized;
    customRpcUpdatedAtUtc = new Date().toISOString();
    walletCache.clear();
    res.json(getSolanaRpcConfigDto());
  });

  // Single public address balance & activity lookup
  router.get('/wallet/:address', requireActivePremium, async (req: Request, res: Response) => {
    const auth = getReqAuth(req);
    const rateKey = auth?.user.id ?? req.ip ?? 'anon';
    const rl = checkRateLimit(rateKey);
    if (!rl.allowed) {
      res.status(429).json({
        error: 'RPC_RATE_LIMITED',
        retryAfterSec: rl.retryAfterSec,
        message: `Limite de requêtes atteinte. Réessayez dans ${rl.retryAfterSec}s.`,
      });
      return;
    }

    const address = String(req.params.address ?? '').trim();
    if (!isValidSolanaPublicAddress(address)) {
      res.status(400).json({
        error: 'INVALID_SOLANA_ADDRESS',
        message: 'Adresse publique Solana invalide (Base58, 32 octets attendus).',
      });
      return;
    }

    const force = req.query.force === '1' || req.query.force === 'true';
    try {
      const snapshot = await fetchSolanaMainnetWalletData(address, { force });
      res.json(snapshot);
    } catch (err) {
      const classified = classifySolanaRpcError(err);
      res.status(classified.status).json({
        error: classified.code,
        message: classified.message,
      });
    }
  });

  // Rate-limited batch public address lookup
  router.post('/wallets/batch', requireActivePremium, async (req: Request, res: Response) => {
    const auth = getReqAuth(req);
    const rateKey = auth?.user.id ?? req.ip ?? 'anon';
    const rl = checkRateLimit(rateKey);
    if (!rl.allowed) {
      res.status(429).json({
        error: 'RPC_RATE_LIMITED',
        retryAfterSec: rl.retryAfterSec,
        message: `Limite de requêtes atteinte. Réessayez dans ${rl.retryAfterSec}s.`,
      });
      return;
    }

    const body = (req.body ?? {}) as { addresses?: unknown; force?: boolean };
    if (!Array.isArray(body.addresses) || body.addresses.length === 0) {
      res.status(400).json({
        error: 'INVALID_BATCH',
        message: 'Fournissez une liste non vide d’adresses publiques Solana.',
      });
      return;
    }

    const uniqueAddresses = Array.from(
      new Set(body.addresses.map((a) => String(a ?? '').trim()).filter(Boolean)),
    ).slice(0, MAX_BATCH_SIZE);

    const results: SolanaBatchWalletResultItem[] = [];
    const force = body.force === true;

    for (let i = 0; i < uniqueAddresses.length; i++) {
      const addr = uniqueAddresses[i]!;
      if (!isValidSolanaPublicAddress(addr)) {
        results.push({
          address: addr,
          ok: false,
          errorCode: 'INVALID_SOLANA_ADDRESS',
          errorMessage: 'Adresse publique Solana invalide (Base58, 32 octets attendus).',
          categoryTags: ['VERIFICATION_ERROR'],
        });
        continue;
      }

      try {
        const snapshot = await fetchSolanaMainnetWalletData(addr, { force });
        results.push({
          address: addr,
          ok: true,
          snapshot,
          categoryTags:
            snapshot.categoryTags ??
            classifySolanaAddressTags({
              balanceLamports: snapshot.balanceLamports,
              tokenCount: snapshot.splTokens.length,
              transactionCount: snapshot.transactions.length,
            }),
        });
        if (!snapshot.cacheHit && i < uniqueAddresses.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, BATCH_THROTTLE_MS));
        }
      } catch (err) {
        const classified = classifySolanaRpcError(err);
        results.push({
          address: addr,
          ok: false,
          errorCode: classified.code,
          errorMessage: classified.message,
          categoryTags: ['VERIFICATION_ERROR'],
        });
      }
    }

    const succeeded = results.filter((r) => r.ok).length;
    const response: SolanaBatchScanResponse = {
      network: 'mainnet-beta',
      totalRequested: results.length,
      succeeded,
      failed: results.length - succeeded,
      fetchedAtUtc: new Date().toISOString(),
      results,
    };
    res.json(response);
  });

  return router;
}
