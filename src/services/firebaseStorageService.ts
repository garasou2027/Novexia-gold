import { deleteObject, getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage';
import { auth, storage } from '../firebase.ts';
import {
  buildStoragePath,
  classifyFirebaseError,
  isPermanentPublicUrl,
  validateUploadFile,
  type ClassifiedFirebaseError,
  type MediaCategory,
  type StorageAssetKind,
} from './persistenceCore.ts';

export const FIREBASE_ADMIN_EMAIL = 'garasou2008@hotmail.fr';

export interface UploadStorageSuccess {
  ok: true;
  downloadUrl: string;
  storagePath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  urlVerified: boolean;
}

export interface UploadStorageFailure {
  ok: false;
  error: ClassifiedFirebaseError;
}

export type UploadStorageResult = UploadStorageSuccess | UploadStorageFailure;

export function assertFirebaseAdminReady(): ClassifiedFirebaseError | null {
  const user = auth.currentUser;
  if (!user) {
    return {
      code: 'unauthenticated',
      userMessageFr:
        'Session Google Cloud requise : cliquez sur « Connecter Google Cloud » (garasou2008@hotmail.fr) pour téléverser et enregistrer définitivement dans Firebase.',
      retryable: false,
    };
  }
  if (!user.emailVerified || !user.email) {
    return {
      code: 'unauthenticated',
      userMessageFr:
        'Votre adresse e-mail Firebase n’est pas vérifiée. Connectez-vous avec un compte Google vérifié (garasou2008@hotmail.fr).',
      retryable: false,
    };
  }
  if (user.email.toLowerCase() !== FIREBASE_ADMIN_EMAIL) {
    return {
      code: 'permission-denied',
      userMessageFr: `Ce compte Google (${user.email}) n’est pas autorisé à modifier les fichiers administrateur. Utilisez ${FIREBASE_ADMIN_EMAIL}.`,
      retryable: false,
    };
  }
  return null;
}

export async function verifyPublicUrlAccessible(url: string, timeoutMs = 4500): Promise<boolean> {
  if (!isPermanentPublicUrl(url, false)) return false;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller.signal,
    });
    return res.ok || res.status === 405; // 405 means endpoint exists but HEAD disallowed
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function uploadFileToFirebaseStorage(params: {
  file: File;
  kind: StorageAssetKind;
  idOrVersion: string;
  category?: MediaCategory;
  onProgress?: (percent: number) => void;
}): Promise<UploadStorageResult> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };

  const validation = validateUploadFile(
    { name: params.file.name, size: params.file.size, type: params.file.type },
    params.kind,
  );
  if (!validation.ok) return { ok: false, error: validation.error };

  const storagePath = buildStoragePath(
    params.kind,
    params.idOrVersion,
    validation.safeFileName,
    params.category ?? 'image',
  );
  const fileRef = ref(storage, storagePath);

  try {
    const uploadTask = uploadBytesResumable(fileRef, params.file, {
      contentType: validation.normalizedMimeType,
      cacheControl: 'public, max-age=31536000',
    });

    const snapshot = await new Promise<typeof uploadTask.snapshot>((resolve, reject) => {
      uploadTask.on(
        'state_changed',
        (snap) => {
          if (params.onProgress && snap.totalBytes > 0) {
            const pct = Math.min(99, Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
            params.onProgress(pct);
          }
        },
        (err) => reject(err),
        () => resolve(uploadTask.snapshot),
      );
    });

    const downloadUrl = await getDownloadURL(snapshot.ref);
    if (!isPermanentPublicUrl(downloadUrl, false)) {
      return {
        ok: false,
        error: {
          code: 'invalid-url',
          userMessageFr:
            'Firebase Storage n’a pas retourné une URL HTTPS permanente valide. Enregistrement annulé.',
          retryable: false,
        },
      };
    }

    const urlVerified = await verifyPublicUrlAccessible(downloadUrl);
    params.onProgress?.(100);

    return {
      ok: true,
      downloadUrl,
      storagePath,
      fileName: validation.safeFileName,
      mimeType: validation.normalizedMimeType,
      sizeBytes: params.file.size,
      urlVerified,
    };
  } catch (error) {
    return {
      ok: false,
      error: classifyFirebaseError(error, 'téléversement vers Firebase Storage'),
    };
  }
}

export async function deleteFileFromFirebaseStorage(
  storagePath: string,
): Promise<{ ok: true } | { ok: false; error: ClassifiedFirebaseError }> {
  if (!storagePath || !storagePath.trim()) return { ok: true };
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };
  try {
    await deleteObject(ref(storage, storagePath));
    return { ok: true };
  } catch (error) {
    const classified = classifyFirebaseError(error, 'suppression du fichier Firebase Storage');
    if (classified.code === 'storage/object-not-found' || classified.code === 'not-found') {
      return { ok: true };
    }
    return { ok: false, error: classified };
  }
}
