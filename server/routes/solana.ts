import { Router, type Request, type Response } from 'express';
import { base58 } from '@scure/base';
import { getReqAuth, requireActivePremium } from '../saas/authMiddleware.ts';
import type {
  SolanaSplTokenInfo,
  SolanaTransactionInfo,
  SolanaWalletSnapshot,
} from '../../src/solana/types.ts';

const SOLANA_MAINNET_RPCS = [
  'https://api.mainnet-beta.solana.com',
  'https://solana-rpc.publicnode.com',
];

const SPL_TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SPL_TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const LAMPORTS_PER_SOL = 1_000_000_000n;
const RPC_TIMEOUT_MS = 10_000;
const RATE_LIMIT_PER_MIN = 30;

const FORBIDDEN_SECRET_KEYS = [
  'mnemonic',
  'seed',
  'seedphrase',
  'phrase',
  'privatekey',
  'secretkey',
  'secretseed',
  'passphrase',
];

const rateBuckets = new Map<string, number[]>();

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

export function containsForbiddenSecretField(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FORBIDDEN_SECRET_KEYS.includes(normalized)) return true;
  }
  return false;
}

function formatLamportsToSol(lamports: bigint): string {
  const whole = lamports / LAMPORTS_PER_SOL;
  const frac = lamports % LAMPORTS_PER_SOL;
  const fracStr = frac.toString().padStart(9, '0').replace(/0+$/, '');
  return fracStr ? `${whole.toString()}.${fracStr}` : whole.toString();
}

interface JsonRpcResponse<T> {
  result?: T;
  error?: { code?: number; message?: string };
}

async function callSolanaRpc<T>(
  method: string,
  params: unknown[],
): Promise<{ result: T; rpcSource: string }> {
  let lastError: Error | null = null;
  for (const endpoint of SOLANA_MAINNET_RPCS) {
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
      return { result: payload.result, rpcSource: new URL(endpoint).host };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(timer);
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

function mapTokenAccounts(
  items: ParsedTokenAccountItem[],
  program: 'SPL Token' | 'Token-2022',
): SolanaSplTokenInfo[] {
  const out: SolanaSplTokenInfo[] = [];
  for (const item of items) {
    const info = item.account?.data?.parsed?.info;
    const mint = info?.mint;
    const ta = info?.tokenAmount;
    if (!mint || !ta) continue;
    const amountRaw = String(ta.amount ?? '0');
    if (amountRaw === '0') continue;
    out.push({
      mint,
      tokenAccount: item.pubkey,
      program,
      amountRaw,
      uiAmountString: String(ta.uiAmountString ?? '0'),
      decimals: Number.isFinite(ta.decimals) ? Number(ta.decimals) : 0,
      solscanUrl: `https://solscan.io/token/${encodeURIComponent(mint)}`,
    });
  }
  return out;
}

export async function fetchSolanaMainnetWalletData(
  publicAddress: string,
): Promise<SolanaWalletSnapshot> {
  const clean = publicAddress.trim();
  if (!isValidSolanaPublicAddress(clean)) {
    throw new Error('Adresse publique Solana invalide (Base58, 32 octets attendus).');
  }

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
    throw new Error(
      `Solana Mainnet RPC indisponible : ${
        balRes.reason instanceof Error ? balRes.reason.message : String(balRes.reason)
      }`,
    );
  }

  const lamports = BigInt(Math.max(0, Math.trunc(balRes.value.result.value ?? 0)));
  const splTokens: SolanaSplTokenInfo[] = [];
  if (splRes.status === 'fulfilled') {
    splTokens.push(...mapTokenAccounts(splRes.value.result.value ?? [], 'SPL Token'));
  }
  if (t22Res.status === 'fulfilled') {
    splTokens.push(...mapTokenAccounts(t22Res.value.result.value ?? [], 'Token-2022'));
  }

  const transactions: SolanaTransactionInfo[] = [];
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
      });
    }
  }

  return {
    network: 'mainnet-beta',
    address: clean,
    balanceLamports: lamports.toString(),
    balanceSol: formatLamportsToSol(lamports),
    splTokens,
    transactions,
    rpcSource: balRes.value.rpcSource,
    fetchedAtUtc: new Date().toISOString(),
    solscanUrl: `https://solscan.io/account/${encodeURIComponent(clean)}`,
  };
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
      rpcEndpoints: SOLANA_MAINNET_RPCS.map((u) => new URL(u).host),
      timestampUtc: new Date().toISOString(),
    });
  });

  router.get('/wallet/:address', requireActivePremium, async (req: Request, res: Response) => {
    const auth = getReqAuth(req);
    const rateKey = auth?.user.id ?? req.ip ?? 'anon';
    const rl = checkRateLimit(rateKey);
    if (!rl.allowed) {
      res.status(429).json({
        error: 'RATE_LIMITED',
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

    try {
      const snapshot = await fetchSolanaMainnetWalletData(address);
      res.json(snapshot);
    } catch (err) {
      res.status(502).json({
        error: 'RPC_UNAVAILABLE',
        message:
          err instanceof Error
            ? err.message
            : 'Impossible de joindre le réseau Solana Mainnet actuellement.',
      });
    }
  });

  return router;
}
