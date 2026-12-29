import { isValidSolanaAddress } from './solanaCrypto.ts';
import type { SolanaRpcErrorCode, SolanaWalletSnapshot } from './types.ts';

const CLIENT_RPC_TIMEOUT_MS = 15_000;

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

function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  try {
    const token = localStorage.getItem('novexia_session_token');
    if (token) headers.Authorization = `Bearer ${token}`;
  } catch {
    // Ignore storage access errors
  }
  return headers;
}

/**
 * Fetches read-only Solana Mainnet balance, SPL tokens, and recent transactions.
 * ZERO-TRUST CONTRACT: Only the PUBLIC Base58 Solana address is ever sent.
 */
export async function fetchSolanaWalletSnapshot(
  publicAddress: string,
  externalSignal?: AbortSignal,
): Promise<SolanaWalletSnapshot> {
  const clean = publicAddress.trim();
  if (!isValidSolanaAddress(clean)) {
    throw new SolanaApiError(
      'INVALID_SOLANA_ADDRESS',
      400,
      'Adresse publique Solana invalide (Base58, 32 octets attendus). Vérifiez qu’il ne s’agit pas d’une adresse TRON (T...) ou BTC.',
    );
  }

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
    const res = await fetch(`/api/solana/wallet/${encodeURIComponent(clean)}`, {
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
      if (res.status === 401 || res.status === 403) {
        throw new SolanaApiError(
          'AUTH_REQUIRED',
          res.status,
          data.message || 'Session requise pour consulter Solana Mainnet. Reconnectez-vous puis réessayez.',
        );
      }
      if (res.status === 429 || data.error === 'RPC_RATE_LIMITED' || data.error === 'RATE_LIMITED') {
        throw new SolanaApiError(
          'RPC_RATE_LIMITED',
          429,
          data.message || 'Limite de requêtes atteinte sur le nœud RPC Solana Mainnet (HTTP 429). Patientez quelques secondes.',
        );
      }
      if (res.status === 504 || data.error === 'RPC_TIMEOUT') {
        throw new SolanaApiError(
          'RPC_TIMEOUT',
          504,
          data.message || 'Délai d’attente dépassé auprès du réseau Solana Mainnet. Veuillez réessayer.',
        );
      }
      if (res.status === 400 && data.error === 'ZERO_TRUST_SECRET_REJECTED') {
        throw new SolanaApiError(
          'ZERO_TRUST_SECRET_REJECTED',
          400,
          data.message || 'Requête bloquée : aucun secret ne doit transiter vers le serveur.',
        );
      }
      if (res.status === 400 && data.error === 'INVALID_SOLANA_ADDRESS') {
        throw new SolanaApiError(
          'INVALID_SOLANA_ADDRESS',
          400,
          data.message || 'Adresse publique Solana invalide (Base58, 32 octets attendus).',
        );
      }
      throw new SolanaApiError(
        'RPC_UNAVAILABLE',
        res.status,
        data.message || `Erreur Solana Mainnet (HTTP ${res.status}). Les nœuds RPC sont peut-être temporairement indisponibles.`,
      );
    }

    return data;
  } catch (err) {
    if (err instanceof SolanaApiError) throw err;
    if (timedOut) {
      throw new SolanaApiError(
        'RPC_TIMEOUT',
        504,
        'Délai d’attente dépassé (15s) lors de la vérification Solana Mainnet. Réessayez ou vérifiez sur Solscan.',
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
}
