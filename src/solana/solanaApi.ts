import { isValidSolanaAddress } from './solanaCrypto.ts';
import type { SolanaWalletSnapshot } from './types.ts';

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
): Promise<SolanaWalletSnapshot> {
  const clean = publicAddress.trim();
  if (!isValidSolanaAddress(clean)) {
    throw new Error('Adresse publique Solana invalide (Base58, 32 octets attendus).');
  }

  const res = await fetch(`/api/solana/wallet/${encodeURIComponent(clean)}`, {
    method: 'GET',
    credentials: 'include',
    headers: getAuthHeaders(),
  });

  const data = (await res.json().catch(() => ({}))) as SolanaWalletSnapshot & {
    error?: string;
    message?: string;
  };

  if (!res.ok) {
    throw new Error(
      data.message || `Erreur Solana Mainnet (${res.status}). Vérifiez votre connexion.`,
    );
  }
  return data;
}
