import crypto from 'node:crypto';

export interface AdMobSsvVerifierKey {
  keyId: number;
  pem: string;
  base64?: string;
}

export interface AdMobSsvPayload {
  transactionId: string;
  userId: string;
  adUnit: string;
  adNetwork: string;
  rewardAmount: number;
  rewardItem: string;
  customData: string;
  timestampMs: number;
  keyId: number;
  signature: string;
  signedContent: string;
}

export type AdMobSsvVerifyResult =
  | { ok: true; payload: AdMobSsvPayload }
  | { ok: false; code: 'INVALID_QUERY' | 'MISSING_FIELDS' | 'KEY_NOT_FOUND' | 'INVALID_SIGNATURE' | 'KEY_FETCH_FAILED'; reason: string };

const GOOGLE_ADMOB_VERIFIER_KEYS_URL = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
const KEY_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

let cachedKeys: { fetchedAtMs: number; map: Map<number, string> } | null = null;

/**
 * Extracts the exact canonical query string bytes signed by Google AdMob SSV:
 * per https://developers.google.com/admob/android/ssv, Google signs the UTF-8 bytes
 * of the query string strictly BEFORE "&signature=" (preserving original parameter order
 * and raw encoding).
 */
export function parseAdMobSsvQuery(rawQuery: string): { ok: true; payload: AdMobSsvPayload } | { ok: false; code: 'INVALID_QUERY' | 'MISSING_FIELDS'; reason: string } {
  const query = rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery;
  if (!query) {
    return { ok: false, code: 'INVALID_QUERY', reason: 'Query SSV vide.' };
  }

  const sigMarker = '&signature=';
  const sigIndex = query.indexOf(sigMarker);
  if (sigIndex <= 0) {
    return {
      ok: false,
      code: 'MISSING_FIELDS',
      reason: 'Paramètre signature absent ou mal positionné dans le callback AdMob SSV.',
    };
  }

  const signedContent = query.slice(0, sigIndex);
  const params = new URLSearchParams(query);

  const transactionId = (params.get('transaction_id') ?? '').trim();
  const userId = (params.get('user_id') ?? '').trim();
  const adUnit = (params.get('ad_unit') ?? '').trim();
  const adNetwork = (params.get('ad_network') ?? '').trim();
  const rewardItem = (params.get('reward_item') ?? 'signal_credit').trim();
  const customData = (params.get('custom_data') ?? '').trim();
  const signature = (params.get('signature') ?? '').trim();
  const keyIdRaw = (params.get('key_id') ?? '').trim();
  const rewardAmountRaw = Number.parseInt(params.get('reward_amount') ?? '1', 10);
  const timestampRaw = Number.parseInt(params.get('timestamp') ?? '0', 10);

  if (!transactionId || !userId || !signature || !keyIdRaw) {
    return {
      ok: false,
      code: 'MISSING_FIELDS',
      reason: 'Champs SSV obligatoires manquants (transaction_id, user_id, signature, key_id).',
    };
  }

  const keyId = Number.parseInt(keyIdRaw, 10);
  if (!Number.isFinite(keyId) || keyId <= 0) {
    return { ok: false, code: 'INVALID_QUERY', reason: 'key_id SSV invalide.' };
  }

  if (!/^[a-zA-Z0-9._\-:]{4,128}$/.test(transactionId)) {
    return { ok: false, code: 'INVALID_QUERY', reason: 'Format transaction_id SSV invalide.' };
  }

  if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(userId)) {
    return { ok: false, code: 'INVALID_QUERY', reason: 'Format user_id SSV invalide.' };
  }

  return {
    ok: true,
    payload: {
      transactionId,
      userId,
      adUnit: adUnit.slice(0, 128),
      adNetwork: adNetwork.slice(0, 64),
      rewardAmount: Number.isFinite(rewardAmountRaw) && rewardAmountRaw > 0 ? rewardAmountRaw : 1,
      rewardItem: rewardItem.slice(0, 64),
      customData: customData.slice(0, 256),
      timestampMs: Number.isFinite(timestampRaw) && timestampRaw > 0 ? timestampRaw : Date.now(),
      keyId,
      signature,
      signedContent,
    },
  };
}

/**
 * Decodes Google's URL-safe base64 ECDSA signature (handles missing padding and -/_ chars).
 */
export function decodeUrlSafeBase64(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

/**
 * Verifies the ECDSA-SHA256 signature against a specific PEM public key.
 */
export function verifyEcdsaSignature(signedContent: string, signatureBase64Url: string, pemPublicKey: string): boolean {
  try {
    const verifier = crypto.createVerify('SHA256');
    verifier.update(signedContent, 'utf8');
    verifier.end();
    const sigBuf = decodeUrlSafeBase64(signatureBase64Url);
    return verifier.verify(pemPublicKey, sigBuf);
  } catch {
    return false;
  }
}

export async function fetchGoogleAdMobVerifierKeys(forceRefresh = false): Promise<Map<number, string>> {
  const nowMs = Date.now();
  if (!forceRefresh && cachedKeys && nowMs - cachedKeys.fetchedAtMs < KEY_CACHE_TTL_MS) {
    return cachedKeys.map;
  }
  const resp = await fetch(GOOGLE_ADMOB_VERIFIER_KEYS_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8_000),
  });
  if (!resp.ok) {
    throw new Error(`Impossible de récupérer les clés SSV Google (HTTP ${resp.status}).`);
  }
  const data = (await resp.json()) as { keys?: AdMobSsvVerifierKey[] };
  const map = new Map<number, string>();
  if (Array.isArray(data.keys)) {
    for (const k of data.keys) {
      if (typeof k.keyId === 'number' && typeof k.pem === 'string' && k.pem.includes('BEGIN PUBLIC KEY')) {
        map.set(k.keyId, k.pem);
      }
    }
  }
  if (map.size === 0) {
    throw new Error('Jeu de clés publiques AdMob SSV vide.');
  }
  cachedKeys = { fetchedAtMs: nowMs, map };
  return map;
}

/**
 * Full official Google AdMob Server-Side Verification (SSV).
 * Pass `customKeys` in unit tests to verify ECDSA signatures deterministically without network access.
 */
export async function verifyAdMobSsvCallback(
  rawQuery: string,
  options?: { customKeys?: Map<number, string> },
): Promise<AdMobSsvVerifyResult> {
  const parsed = parseAdMobSsvQuery(rawQuery);
  if (!parsed.ok) return parsed;

  let keyMap: Map<number, string>;
  try {
    keyMap = options?.customKeys ?? (await fetchGoogleAdMobVerifierKeys(false));
  } catch (err) {
    return {
      ok: false,
      code: 'KEY_FETCH_FAILED',
      reason: err instanceof Error ? err.message : 'Échec de chargement des clés publiques Google SSV.',
    };
  }

  let pem = keyMap.get(parsed.payload.keyId);
  if (!pem && !options?.customKeys) {
    // Refresh once on key rotation
    try {
      keyMap = await fetchGoogleAdMobVerifierKeys(true);
      pem = keyMap.get(parsed.payload.keyId);
    } catch {
      pem = undefined;
    }
  }

  if (!pem) {
    return {
      ok: false,
      code: 'KEY_NOT_FOUND',
      reason: `Clé publique AdMob SSV introuvable pour key_id=${parsed.payload.keyId}.`,
    };
  }

  if (!verifyEcdsaSignature(parsed.payload.signedContent, parsed.payload.signature, pem)) {
    return {
      ok: false,
      code: 'INVALID_SIGNATURE',
      reason: 'Signature cryptographique Google AdMob SSV invalide.',
    };
  }

  return { ok: true, payload: parsed.payload };
}
