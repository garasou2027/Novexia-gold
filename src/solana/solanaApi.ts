import { isValidSolanaAddress } from './solanaCrypto.ts';
import type {
  SolanaBatchScanResponse,
  SolanaRpcConfigDto,
  SolanaRpcErrorCode,
  SolanaWalletSnapshot,
} from './types.ts';

const CLIENT_RPC_TIMEOUT_MS = 18_000;
const inFlightClientRequests = new Map<string, Promise<SolanaWalletSnapshot>>();

export class SolanaApiError extends Error {
  public readonly code: SolanaRpcErrorCode;
  public readonly status: number;

  constructor(code: SolanaRpcErrorCode, status: number, message: string) {
    super(message);
    this.name = 'SolanaApiError';
    this.code = code;
    this.status = status;
  }
}

function getAuthHeaders(withJson = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (withJson) headers['Content-Type'] = 'application/json';
  try {
    const token = localStorage.getItem('novexia_session_token');
    if (token) headers.Authorization = `Bearer ${token}`;
  } catch {
    // Ignore storage access errors
  }
  return headers;
}

function mapHttpError(
  status: number,
  data: { error?: string; message?: string },
): SolanaApiError {
  if (status === 401 || status === 403) {
    return new SolanaApiError(
      'AUTH_REQUIRED',
      status,
      data.message || 'Session requise pour consulter Solana Mainnet. Reconnectez-vous puis réessayez.',
    );
  }
  if (status === 429 || data.error === 'RPC_RATE_LIMITED' || data.error === 'RATE_LIMITED') {
    return new SolanaApiError(
      'RPC_RATE_LIMITED',
      429,
      data.message || 'Limite de requêtes atteinte sur le nœud RPC Solana Mainnet (HTTP 429). Patientez quelques secondes.',
    );
  }
  if (status === 504 || data.error === 'RPC_TIMEOUT') {
    return new SolanaApiError(
      'RPC_TIMEOUT',
      504,
      data.message || 'Délai d’attente dépassé auprès du réseau Solana Mainnet. Veuillez réessayer.',
    );
  }
  if (status === 400 && data.error === 'ZERO_TRUST_SECRET_REJECTED') {
    return new SolanaApiError(
      'ZERO_TRUST_SECRET_REJECTED',
      400,
      data.message || 'Requête bloquée : aucun secret ne doit transiter vers le serveur.',
    );
  }
  if (status === 400 && data.error === 'INVALID_SOLANA_ADDRESS') {
    return new SolanaApiError(
      'INVALID_SOLANA_ADDRESS',
      400,
      data.message || 'Adresse publique Solana invalide (Base58, 32 octets attendus).',
    );
  }
  return new SolanaApiError(
    'RPC_UNAVAILABLE',
    status,
    data.message || `Erreur Solana Mainnet (HTTP ${status}). Les nœuds RPC sont peut-être temporairement indisponibles.`,
  );
}

/**
 * Fetches read-only Solana Mainnet balance, SPL / Token-2022 tokens, and recent transactions.
 * ZERO-TRUST CONTRACT: Only the PUBLIC Base58 Solana address is ever sent.
 * Includes client-side in-flight deduplication and optional cache-bypass (`force`).
 */
export async function fetchSolanaWalletSnapshot(
  publicAddress: string,
  externalSignalOrOpts?: AbortSignal | { signal?: AbortSignal; force?: boolean },
): Promise<SolanaWalletSnapshot> {
  const clean = publicAddress.trim();
  if (!isValidSolanaAddress(clean)) {
    throw new SolanaApiError(
      'INVALID_SOLANA_ADDRESS',
      400,
      'Adresse publique Solana invalide (Base58, 32 octets attendus). Vérifiez qu’il ne s’agit pas d’une adresse TRON (T...) ou BTC.',
    );
  }

  const externalSignal =
    externalSignalOrOpts instanceof AbortSignal
      ? externalSignalOrOpts
      : externalSignalOrOpts?.signal;
  const force =
    externalSignalOrOpts instanceof AbortSignal ? false : Boolean(externalSignalOrOpts?.force);

  // Deduplicate simultaneous identical non-forced calls without abort signals
  const dedupeKey = `${clean}:${force ? '1' : '0'}`;
  if (!externalSignal) {
    const existing = inFlightClientRequests.get(dedupeKey);
    if (existing) return existing;
  }

  const execute = async (): Promise<SolanaWalletSnapshot> => {
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, CLIENT_RPC_TIMEOUT_MS);

    try {
      const qs = force ? '?force=1' : '';
      const res = await fetch(`/api/solana/wallet/${encodeURIComponent(clean)}${qs}`, {
        method: 'GET',
        credentials: 'include',
        headers: getAuthHeaders(),
        signal: controller.signal,
      });

      const data = (await res.json().catch(() => ({}))) as SolanaWalletSnapshot & {
        error?: string;
        message?: string;
      };

      if (!res.ok) {
        throw mapHttpError(res.status, data);
      }
      return data;
    } catch (err) {
      if (err instanceof SolanaApiError) throw err;
      if (timedOut) {
        throw new SolanaApiError(
          'RPC_TIMEOUT',
          504,
          'Délai d’attente dépassé (18s) lors de la vérification Solana Mainnet. Réessayez ou vérifiez sur Solscan.',
        );
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      throw new SolanaApiError(
        'NETWORK_ERROR',
        0,
        'Impossible de contacter le serveur de vérification Solana Mainnet. Vérifiez votre connexion Internet.',
      );
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  };

  const promise = execute().finally(() => {
    if (!externalSignal) {
      inFlightClientRequests.delete(dedupeKey);
    }
  });
  if (!externalSignal) {
    inFlightClientRequests.set(dedupeKey, promise);
  }
  return promise;
}

export async function fetchSolanaBatchSnapshots(
  addresses: string[],
  opts: { force?: boolean; signal?: AbortSignal } = {},
): Promise<SolanaBatchScanResponse> {
  const res = await fetch('/api/solana/wallets/batch', {
    method: 'POST',
    credentials: 'include',
    headers: getAuthHeaders(true),
    body: JSON.stringify({ addresses, force: Boolean(opts.force) }),
    signal: opts.signal,
  });
  const data = (await res.json().catch(() => ({}))) as SolanaBatchScanResponse & {
    error?: string;
    message?: string;
  };
  if (!res.ok) {
    throw mapHttpError(res.status, data);
  }
  return data;
}

export async function fetchSolanaRpcConfig(): Promise<SolanaRpcConfigDto> {
  const res = await fetch('/api/solana/rpc-config', {
    method: 'GET',
    credentials: 'include',
    headers: getAuthHeaders(),
  });
  const data = (await res.json().catch(() => ({}))) as SolanaRpcConfigDto & {
    error?: string;
    message?: string;
  };
  if (!res.ok) {
    throw mapHttpError(res.status, data);
  }
  return data;
}

export async function updateSolanaRpcConfig(
  customRpcUrl: string | null,
): Promise<SolanaRpcConfigDto> {
  const res = await fetch('/api/solana/rpc-config', {
    method: 'PUT',
    credentials: 'include',
    headers: getAuthHeaders(true),
    body: JSON.stringify({ customRpcUrl }),
  });
  const data = (await res.json().catch(() => ({}))) as SolanaRpcConfigDto & {
    error?: string;
    message?: string;
  };
  if (!res.ok) {
    throw mapHttpError(res.status, data);
  }
  return data;
}
