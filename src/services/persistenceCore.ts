export interface ClassifiedFirebaseError {
  code: string;
  userMessageFr: string;
  retryable: boolean;
  detail?: string;
}

export type StorageAssetKind = 'music' | 'apk' | 'media';
export type MediaCategory = 'logo' | 'image' | 'document' | 'banner';

export const STORAGE_LIMITS_BYTES: Record<StorageAssetKind, number> = {
  music: 25 * 1024 * 1024, // 25 MB
  apk: 200 * 1024 * 1024, // 200 MB
  media: 15 * 1024 * 1024, // 15 MB
};

const ALLOWED_MUSIC_EXT = new Set(['mp3', 'mpeg', 'm4a', 'aac', 'wav', 'ogg', 'webm']);
const ALLOWED_MEDIA_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'ico', 'pdf', 'txt', 'json']);

export function sanitizeFirestoreId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 128);
  return cleaned || `id-${Date.now().toString(36)}`;
}

export function sanitizeStorageSegment(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return cleaned || 'item';
}

export function sanitizeFileName(raw: string, fallback = 'file.bin'): string {
  const base = String(raw || fallback).split(/[\\/]/).pop() || fallback;
  const cleaned = base
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 120);
  return cleaned || fallback;
}

export function buildStoragePath(
  kind: StorageAssetKind,
  idOrVersion: string,
  fileName: string,
  category: MediaCategory = 'image',
): string {
  const safeName = sanitizeFileName(fileName);
  const safeRef = sanitizeStorageSegment(idOrVersion);
  if (kind === 'music') return `music/${safeRef}/${safeName}`;
  if (kind === 'apk') return `apk/${safeRef}/${safeName}`;
  return `media/${sanitizeStorageSegment(category)}/${safeRef}/${safeName}`;
}

export function getFileExtension(fileName: string): string {
  const idx = String(fileName || '').lastIndexOf('.');
  if (idx < 0) return '';
  return fileName.slice(idx + 1).toLowerCase().trim();
}

export function isPermanentPublicUrl(url: string, allowRelativeAssets = false): boolean {
  const trimmed = String(url || '').trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('blob:') ||
    lower.startsWith('data:') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('file:') ||
    lower.startsWith('http://')
  ) {
    return false;
  }
  if (allowRelativeAssets && trimmed.startsWith('/assets/')) {
    return !trimmed.includes('..');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export interface FileValidationInput {
  name: string;
  size: number;
  type: string;
}

export type FileValidationResult =
  | { ok: true; normalizedMimeType: string; safeFileName: string }
  | { ok: false; error: ClassifiedFirebaseError };

export function validateUploadFile(
  file: FileValidationInput,
  kind: StorageAssetKind,
): FileValidationResult {
  const safeFileName = sanitizeFileName(file.name, kind === 'apk' ? 'app.apk' : kind === 'music' ? 'audio.mp3' : 'asset.bin');
  const ext = getFileExtension(safeFileName);
  const mime = String(file.type || '').toLowerCase().trim();
  const maxBytes = STORAGE_LIMITS_BYTES[kind];

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      error: {
        code: 'empty-file',
        userMessageFr: 'Le fichier sélectionné est vide (0 octet). Aucun téléversement effectué.',
        retryable: false,
      },
    };
  }

  if (file.size > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    const gotMb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: {
        code: 'file-too-large',
        userMessageFr: `Fichier trop volumineux (${gotMb} Mo). Limite maximale autorisée : ${maxMb} Mo.`,
        retryable: false,
      },
    };
  }

  if (kind === 'music') {
    const valid = mime.startsWith('audio/') || ALLOWED_MUSIC_EXT.has(ext);
    if (!valid) {
      return {
        ok: false,
        error: {
          code: 'invalid-file-type',
          userMessageFr: 'Format audio non pris en charge. Utilisez un fichier MP3, M4A, AAC, WAV ou OGG.',
          retryable: false,
        },
      };
    }
    const normalizedMimeType = mime.startsWith('audio/') ? mime : ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg';
    return { ok: true, normalizedMimeType, safeFileName };
  }

  if (kind === 'apk') {
    const valid = ext === 'apk' || mime === 'application/vnd.android.package-archive';
    if (!valid) {
      return {
        ok: false,
        error: {
          code: 'invalid-file-type',
          userMessageFr: 'Fichier invalide : veuillez sélectionner un véritable fichier Android (.apk).',
          retryable: false,
        },
      };
    }
    return {
      ok: true,
      normalizedMimeType: 'application/vnd.android.package-archive',
      safeFileName: safeFileName.toLowerCase().endsWith('.apk') ? safeFileName : `${safeFileName}.apk`,
    };
  }

  const valid =
    mime.startsWith('image/') ||
    mime === 'application/pdf' ||
    mime === 'text/plain' ||
    mime === 'application/json' ||
    ALLOWED_MEDIA_EXT.has(ext);
  if (!valid) {
    return {
      ok: false,
      error: {
        code: 'invalid-file-type',
        userMessageFr: 'Format média non autorisé. Utilisez PNG, JPG, WEBP, SVG, GIF, PDF, TXT ou JSON.',
        retryable: false,
      },
    };
  }
  const normalizedMimeType =
    mime || (ext === 'pdf' ? 'application/pdf' : ext === 'svg' ? 'image/svg+xml' : ext === 'png' ? 'image/png' : 'image/jpeg');
  return { ok: true, normalizedMimeType, safeFileName };
}

function extractRawCode(error: unknown): string {
  if (!error) return '';
  if (typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code.toLowerCase();
  }
  const msg = error instanceof Error ? error.message : String(error);
  const match = msg.match(/(storage\/[a-z-]+|permission-denied|unauthenticated|unavailable|resource-exhausted|deadline-exceeded|not-found|failed-precondition)/i);
  return match ? match[1]!.toLowerCase() : '';
}

export function classifyFirebaseError(error: unknown, contextLabel = 'opération Firebase'): ClassifiedFirebaseError {
  const rawMsg = error instanceof Error ? error.message : String(error ?? '');
  const lower = rawMsg.toLowerCase();
  const code = extractRawCode(error);

  if (code === 'unauthenticated' || code === 'storage/unauthenticated' || lower.includes('no_firebase_session')) {
    return {
      code: code || 'unauthenticated',
      userMessageFr:
        `Authentification Google Admin requise pour cette ${contextLabel}. ` +
        `Cliquez sur « Connecter Google Cloud » avec le compte garasou2008@hotmail.fr puis réessayez. Aucune donnée précédente n’a été effacée.`,
      retryable: false,
      detail: rawMsg,
    };
  }

  if (
    code === 'permission-denied' ||
    code === 'storage/unauthorized' ||
    lower.includes('missing or insufficient permissions') ||
    lower.includes('not_admin')
  ) {
    return {
      code: code || 'permission-denied',
      userMessageFr:
        `Accès refusé par les règles de sécurité Firebase (${contextLabel}). ` +
        `Vérifiez que vous êtes connecté avec le compte administrateur vérifié (garasou2008@hotmail.fr) et que les règles Firestore/Storage sont bien publiées. Aucune donnée précédente n’a été écrasée.`,
      retryable: false,
      detail: rawMsg,
    };
  }

  if (code === 'storage/quota-exceeded' || code === 'resource-exhausted' || lower.includes('quota')) {
    return {
      code: code || 'resource-exhausted',
      userMessageFr: `Quota Firebase dépassé pendant cette ${contextLabel}. Vérifiez l’espace Storage ou le quota Firestore dans la console Firebase.`,
      retryable: false,
      detail: rawMsg,
    };
  }

  if (
    code === 'unavailable' ||
    code === 'storage/retry-limit-exceeded' ||
    code === 'deadline-exceeded' ||
    lower.includes('offline') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('failed to fetch')
  ) {
    return {
      code: code || 'unavailable',
      userMessageFr: `Erreur réseau ou délai dépassé pendant cette ${contextLabel}. Vérifiez votre connexion Internet puis réessayez. Vos anciennes données sont conservées.`,
      retryable: true,
      detail: rawMsg,
    };
  }

  if (code === 'storage/canceled' || lower.includes('canceled')) {
    return {
      code: 'storage/canceled',
      userMessageFr: `Téléversement annulé avant la fin. Aucune modification n’a été enregistrée.`,
      retryable: true,
      detail: rawMsg,
    };
  }

  if (code === 'storage/object-not-found' || code === 'not-found') {
    return {
      code: code || 'not-found',
      userMessageFr: `Fichier ou document introuvable dans Firebase (${contextLabel}). Actualisez la liste pour synchroniser l’état réel.`,
      retryable: false,
      detail: rawMsg,
    };
  }

  if (lower.includes('blob:') || lower.includes('blob-url')) {
    return {
      code: 'blob-url-forbidden',
      userMessageFr: `URL temporaire (blob:) refusée : seul un fichier téléversé sur Firebase Storage ou une URL HTTPS permanente peut être enregistré.`,
      retryable: false,
      detail: rawMsg,
    };
  }

  return {
    code: code || 'firebase-error',
    userMessageFr: `Échec de la ${contextLabel}${rawMsg ? ` : ${rawMsg.slice(0, 180)}` : '.'} Les données précédentes sont restées intactes.`,
    retryable: false,
    detail: rawMsg,
  };
}

/**
 * Merges a partial AppConfig update into the existing Firestore document WITHOUT
 * accidentally wiping unrelated top-level or nested fields.
 */
export function mergeConfigPatchPreservingUnrelated(
  existing: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing };
  const nestedMapKeys = [
    'adMob',
    'wallets',
    'extraWallets',
    'appSettings',
    'musicConfig',
    'musicSettings',
    'siteSettings',
    'pageConfig',
    'featureFlags',
    'activeApk',
    'activeWeb',
  ];

  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (nestedMapKeys.includes(k) && v && typeof v === 'object' && !Array.isArray(v)) {
      const prev =
        existing[k] && typeof existing[k] === 'object' && !Array.isArray(existing[k])
          ? (existing[k] as Record<string, unknown>)
          : {};
      merged[k] = { ...prev, ...(v as Record<string, unknown>) };
    } else {
      merged[k] = v;
    }
  }

  if (typeof merged.paymentsEnabled !== 'boolean') {
    merged.paymentsEnabled = true;
  }

  return merged;
}

/**
 * Strips `undefined` values recursively so Firestore setDoc/updateDoc never throws
 * on optional undefined properties.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (v !== undefined) out[k] = stripUndefinedDeep(v);
      }
      return out as T;
    }
  }
  return value;
}
