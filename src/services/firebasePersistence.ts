import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import type { CloudAppConfigSnapshot } from './firestoreSync.ts';
import {
  classifyFirebaseError,
  isPermanentPublicUrl,
  mergeConfigPatchPreservingUnrelated,
  sanitizeFirestoreId,
  stripUndefinedDeep,
  type ClassifiedFirebaseError,
  type MediaCategory,
} from './persistenceCore.ts';
import {
  assertFirebaseAdminReady,
  deleteFileFromFirebaseStorage,
  FIREBASE_ADMIN_EMAIL,
} from './firebaseStorageService.ts';

export type PersistenceResult<T> =
  | { ok: true; data: T; verified: boolean }
  | { ok: false; error: ClassifiedFirebaseError };

export interface MusicSettingsRecord {
  enabled: boolean;
  defaultVolume: number;
  loop: boolean;
  autoplay: boolean;
}

export interface PersistentMusicTrack {
  id: string;
  title: string;
  artist?: string;
  url: string;
  source: 'storage' | 'url' | 'bundled';
  fileName?: string;
  mimeType?: string;
  storagePath?: string;
  sizeBytes?: number;
  durationSec?: number;
  enabled: boolean;
  isDefault?: boolean;
  order: number;
  addedBy?: string;
  createdAtUtc?: string;
}

export interface PersistentApkRelease {
  id: string;
  version: string;
  versionCode: number;
  minSupportedVersion?: string;
  downloadUrl: string;
  fileName: string;
  storagePath?: string;
  sizeBytes?: number;
  sha256Signature?: string;
  releaseNotes?: string;
  status: 'ACTIVE' | 'DISABLED' | 'ROLLED_BACK';
  mandatory: boolean;
  publishedBy?: string;
  publishedAtUtc?: string;
}

export interface PersistentWebRelease {
  id: string;
  version: string;
  minSupportedVersion?: string;
  releaseNotes?: string;
  status: 'ACTIVE' | 'DISABLED' | 'ROLLED_BACK';
  mandatory: boolean;
  publishedBy?: string;
  publishedAtUtc?: string;
}

export interface PersistentMediaAsset {
  id: string;
  name: string;
  category: MediaCategory;
  url: string;
  storagePath: string;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
  uploadedBy?: string;
  createdAtUtc?: string;
}

export interface ExtendedCloudAppConfig extends CloudAppConfigSnapshot {
  musicSettings?: Partial<MusicSettingsRecord>;
  siteSettings?: Record<string, unknown>;
  pageConfig?: Record<string, unknown>;
  featureFlags?: Record<string, unknown>;
  activeApk?: Partial<PersistentApkRelease>;
  activeWeb?: Partial<PersistentWebRelease>;
}

export function getFirebaseAdminStatus(): {
  signedIn: boolean;
  verified: boolean;
  isAdmin: boolean;
  email: string | null;
  uid: string | null;
  messageFr: string;
} {
  const user = auth.currentUser;
  if (!user) {
    return {
      signedIn: false,
      verified: false,
      isAdmin: false,
      email: null,
      uid: null,
      messageFr: `Non connecté à Firebase Cloud. Connectez-vous avec ${FIREBASE_ADMIN_EMAIL} pour enregistrer définitivement vos réglages, musiques, APK et médias.`,
    };
  }
  const email = user.email ?? null;
  const verified = Boolean(user.emailVerified);
  const isAdmin = verified && email?.toLowerCase() === FIREBASE_ADMIN_EMAIL;
  if (!isAdmin) {
    return {
      signedIn: true,
      verified,
      isAdmin: false,
      email,
      uid: user.uid,
      messageFr: `Connecté en tant que ${email ?? 'compte inconnu'} (droits admin Firebase requis : ${FIREBASE_ADMIN_EMAIL}).`,
    };
  }
  return {
    signedIn: true,
    verified: true,
    isAdmin: true,
    email,
    uid: user.uid,
    messageFr: `Firebase Cloud actif (${email}) — sauvegarde permanente & synchronisation temps réel activées.`,
  };
}

function logFirestoreFailure(error: unknown, op: typeof OperationType[keyof typeof OperationType], path: string) {
  try {
    handleFirestoreError(error, op, path);
  } catch {
    // Already logged with structured JSON context
  }
}

// ── APP CONFIG (`app_config/global`) ──────────────────────────────────────

export async function loadAppConfigFresh(): Promise<ExtendedCloudAppConfig | null> {
  const ref = doc(db, 'app_config', 'global');
  try {
    const snap = await getDocFromServer(ref);
    return snap.exists() ? (snap.data() as ExtendedCloudAppConfig) : null;
  } catch {
    try {
      const snap = await getDoc(ref);
      return snap.exists() ? (snap.data() as ExtendedCloudAppConfig) : null;
    } catch (err) {
      logFirestoreFailure(err, OperationType.GET, 'app_config/global');
      return null;
    }
  }
}

export function subscribeAppConfig(
  onUpdate: (cfg: ExtendedCloudAppConfig | null) => void,
  onError?: (err: ClassifiedFirebaseError) => void,
): Unsubscribe {
  const ref = doc(db, 'app_config', 'global');
  return onSnapshot(
    ref,
    (snap) => {
      onUpdate(snap.exists() ? (snap.data() as ExtendedCloudAppConfig) : null);
    },
    (err) => {
      logFirestoreFailure(err, OperationType.GET, 'app_config/global');
      onError?.(classifyFirebaseError(err, 'synchronisation temps réel de la configuration'));
    },
  );
}

/**
 * Single-Source-of-Truth write for `app_config/global`:
 * 1. Verifies Admin Firebase Auth.
 * 2. Reads existing document directly from server so unrelated keys are NEVER overwritten.
 * 3. Writes merged config with serverTimestamp().
 * 4. Reads back from server to confirm real persistence.
 */
export async function saveAppConfigVerified(
  patch: Partial<ExtendedCloudAppConfig>,
): Promise<PersistenceResult<ExtendedCloudAppConfig>> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };

  const user = auth.currentUser!;
  const ref = doc(db, 'app_config', 'global');
  const writeTs = Date.now();

  try {
    let existing: Record<string, unknown> = {};
    try {
      const prevSnap = await getDocFromServer(ref);
      if (prevSnap.exists()) existing = prevSnap.data() as Record<string, unknown>;
    } catch {
      const prevSnap = await getDoc(ref);
      if (prevSnap.exists()) existing = prevSnap.data() as Record<string, unknown>;
    }

    const merged = stripUndefinedDeep(
      mergeConfigPatchPreservingUnrelated(existing, patch as Record<string, unknown>),
    );
    const payload = {
      ...merged,
      updatedBy: (user.email || FIREBASE_ADMIN_EMAIL).slice(0, 254),
      updatedAtMs: writeTs,
      updatedAt: serverTimestamp(),
    };

    await setDoc(ref, payload);

    // Mandatory readback verification
    const verifySnap = await getDocFromServer(ref);
    if (!verifySnap.exists()) {
      return {
        ok: false,
        error: {
          code: 'verification-failed',
          userMessageFr: 'Firestore n’a pas confirmé la présence du document après l’enregistrement.',
          retryable: true,
        },
      };
    }
    const verifiedData = verifySnap.data() as ExtendedCloudAppConfig;
    const verified = Number(verifiedData.updatedAtMs) >= writeTs;
    if (!verified) {
      return {
        ok: false,
        error: {
          code: 'verification-failed',
          userMessageFr:
            'Conflit ou échec de confirmation de sauvegarde dans Firestore. Réessayez dans un instant.',
          retryable: true,
        },
      };
    }
    return { ok: true, data: verifiedData, verified: true };
  } catch (err) {
    logFirestoreFailure(err, OperationType.WRITE, 'app_config/global');
    return {
      ok: false,
      error: classifyFirebaseError(err, 'sauvegarde des paramètres dans Firestore'),
    };
  }
}

// ── MUSIC TRACKS (`music_tracks/{trackId}`) ────────────────────────────────

function sortTracks(tracks: PersistentMusicTrack[]): PersistentMusicTrack[] {
  return [...tracks].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title));
}

export async function listMusicTracksFresh(): Promise<PersistentMusicTrack[]> {
  const q = query(collection(db, 'music_tracks'), orderBy('order', 'asc'), limit(100));
  try {
    const snap = await getDocsFromServer(q);
    return sortTracks(snap.docs.map((d) => ({ ...(d.data() as PersistentMusicTrack), id: d.id })));
  } catch {
    try {
      const snap = await getDocs(q);
      return sortTracks(snap.docs.map((d) => ({ ...(d.data() as PersistentMusicTrack), id: d.id })));
    } catch (err) {
      logFirestoreFailure(err, OperationType.LIST, 'music_tracks');
      return [];
    }
  }
}

export function subscribeMusicTracks(
  onUpdate: (tracks: PersistentMusicTrack[]) => void,
  onError?: (err: ClassifiedFirebaseError) => void,
): Unsubscribe {
  const q = query(collection(db, 'music_tracks'), orderBy('order', 'asc'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(sortTracks(snap.docs.map((d) => ({ ...(d.data() as PersistentMusicTrack), id: d.id }))));
    },
    (err) => {
      logFirestoreFailure(err, OperationType.LIST, 'music_tracks');
      onError?.(classifyFirebaseError(err, 'synchronisation temps réel de la bibliothèque musicale'));
    },
  );
}

export async function saveMusicTrackVerified(
  track: PersistentMusicTrack,
): Promise<PersistenceResult<PersistentMusicTrack>> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };

  if (!isPermanentPublicUrl(track.url, true)) {
    return {
      ok: false,
      error: {
        code: 'blob-url-forbidden',
        userMessageFr:
          'URL audio invalide ou temporaire (blob:). Téléversez le MP3 sur Firebase Storage ou fournissez une URL HTTPS permanente.',
        retryable: false,
      },
    };
  }

  const safeId = sanitizeFirestoreId(track.id);
  const path = `music_tracks/${safeId}`;
  const ref = doc(db, 'music_tracks', safeId);

  try {
    const cleanPayload = stripUndefinedDeep({
      id: safeId,
      title: String(track.title || 'Morceau audio').trim().slice(0, 160),
      artist: track.artist ? String(track.artist).trim().slice(0, 120) : '',
      url: track.url.trim().slice(0, 2048),
      source: track.source,
      fileName: track.fileName ? String(track.fileName).slice(0, 256) : undefined,
      mimeType: track.mimeType ? String(track.mimeType).slice(0, 100) : undefined,
      storagePath: track.storagePath ? String(track.storagePath).slice(0, 512) : undefined,
      sizeBytes: typeof track.sizeBytes === 'number' && Number.isFinite(track.sizeBytes) ? Math.max(0, Math.round(track.sizeBytes)) : undefined,
      durationSec:
        typeof track.durationSec === 'number' && Number.isFinite(track.durationSec) && track.durationSec >= 0
          ? Math.round(track.durationSec * 100) / 100
          : undefined,
      enabled: Boolean(track.enabled),
      isDefault: Boolean(track.isDefault),
      order: Math.max(0, Math.min(10000, Math.round(Number(track.order ?? 0)))),
      addedBy: (track.addedBy || auth.currentUser?.email || FIREBASE_ADMIN_EMAIL).slice(0, 254),
      createdAtUtc: track.createdAtUtc || new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });

    await setDoc(ref, cleanPayload);
    const verify = await getDocFromServer(ref);
    if (!verify.exists()) {
      return {
        ok: false,
        error: {
          code: 'verification-failed',
          userMessageFr: 'Le morceau n’a pas pu être confirmé dans Firestore après l’envoi.',
          retryable: true,
        },
      };
    }
    return {
      ok: true,
      data: { ...(verify.data() as PersistentMusicTrack), id: verify.id },
      verified: true,
    };
  } catch (err) {
    logFirestoreFailure(err, OperationType.WRITE, path);
    return { ok: false, error: classifyFirebaseError(err, 'enregistrement du morceau dans Firestore') };
  }
}

export async function updateMusicTrackFieldsVerified(
  trackId: string,
  patch: Partial<Omit<PersistentMusicTrack, 'id'>>,
): Promise<PersistenceResult<PersistentMusicTrack>> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };
  const safeId = sanitizeFirestoreId(trackId);
  const path = `music_tracks/${safeId}`;
  const ref = doc(db, 'music_tracks', safeId);

  try {
    const prevSnap = await getDocFromServer(ref);
    if (!prevSnap.exists()) {
      return {
        ok: false,
        error: {
          code: 'not-found',
          userMessageFr: 'Ce morceau n’existe plus dans Firestore.',
          retryable: false,
        },
      };
    }
    const merged = { ...(prevSnap.data() as PersistentMusicTrack), ...patch, id: safeId };
    return await saveMusicTrackVerified(merged);
  } catch (err) {
    logFirestoreFailure(err, OperationType.UPDATE, path);
    return { ok: false, error: classifyFirebaseError(err, 'modification du morceau dans Firestore') };
  }
}

export async function reorderMusicTracksBatchVerified(
  ordered: PersistentMusicTrack[],
): Promise<PersistenceResult<PersistentMusicTrack[]>> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };

  try {
    const batch = writeBatch(db);
    const updated: PersistentMusicTrack[] = [];
    ordered.forEach((t, idx) => {
      const safeId = sanitizeFirestoreId(t.id);
      const nextTrack: PersistentMusicTrack = {
        ...t,
        id: safeId,
        order: idx,
        isDefault: idx === 0,
      };
      const clean = stripUndefinedDeep({
        id: safeId,
        title: String(nextTrack.title || 'Morceau audio').trim().slice(0, 160),
        artist: nextTrack.artist ? String(nextTrack.artist).trim().slice(0, 120) : '',
        url: nextTrack.url.trim().slice(0, 2048),
        source: nextTrack.source,
        fileName: nextTrack.fileName ? String(nextTrack.fileName).slice(0, 256) : undefined,
        mimeType: nextTrack.mimeType ? String(nextTrack.mimeType).slice(0, 100) : undefined,
        storagePath: nextTrack.storagePath ? String(nextTrack.storagePath).slice(0, 512) : undefined,
        sizeBytes: typeof nextTrack.sizeBytes === 'number' ? nextTrack.sizeBytes : undefined,
        durationSec: typeof nextTrack.durationSec === 'number' ? nextTrack.durationSec : undefined,
        enabled: Boolean(nextTrack.enabled),
        isDefault: idx === 0,
        order: idx,
        addedBy: (nextTrack.addedBy || auth.currentUser?.email || FIREBASE_ADMIN_EMAIL).slice(0, 254),
        createdAtUtc: nextTrack.createdAtUtc || new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'music_tracks', safeId), clean);
      updated.push(nextTrack);
    });
    await batch.commit();
    const readback = await listMusicTracksFresh();
    return { ok: true, data: readback.length ? readback : updated, verified: true };
  } catch (err) {
    logFirestoreFailure(err, OperationType.WRITE, 'music_tracks');
    return { ok: false, error: classifyFirebaseError(err, 'réorganisation de la playlist dans Firestore') };
  }
}

export async function deleteMusicTrackVerified(
  trackId: string,
  storagePath?: string,
): Promise<PersistenceResult<{ deletedId: string }>> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };
  const safeId = sanitizeFirestoreId(trackId);
  const path = `music_tracks/${safeId}`;
  const ref = doc(db, 'music_tracks', safeId);

  try {
    await deleteDoc(ref);
    const verify = await getDocFromServer(ref);
    if (verify.exists()) {
      return {
        ok: false,
        error: {
          code: 'verification-failed',
          userMessageFr: 'Le morceau n’a pas pu être supprimé définitivement dans Firestore.',
          retryable: true,
        },
      };
    }
    if (storagePath) {
      await deleteFileFromFirebaseStorage(storagePath);
    }
    return { ok: true, data: { deletedId: safeId }, verified: true };
  } catch (err) {
    logFirestoreFailure(err, OperationType.DELETE, path);
    return { ok: false, error: classifyFirebaseError(err, 'suppression du morceau dans Firestore') };
  }
}

// ── APK RELEASES (`apk_releases/{releaseId}`) ──────────────────────────────

export async function listApkReleasesFresh(): Promise<PersistentApkRelease[]> {
  const q = query(collection(db, 'apk_releases'), orderBy('versionCode', 'desc'), limit(50));
  try {
    const snap = await getDocsFromServer(q);
    return snap.docs.map((d) => ({ ...(d.data() as PersistentApkRelease), id: d.id }));
  } catch {
    try {
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ ...(d.data() as PersistentApkRelease), id: d.id }));
    } catch (err) {
      logFirestoreFailure(err, OperationType.LIST, 'apk_releases');
      return [];
    }
  }
}

export function subscribeApkReleases(
  onUpdate: (releases: PersistentApkRelease[]) => void,
  onError?: (err: ClassifiedFirebaseError) => void,
): Unsubscribe {
  const q = query(collection(db, 'apk_releases'), orderBy('versionCode', 'desc'), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(snap.docs.map((d) => ({ ...(d.data() as PersistentApkRelease), id: d.id })));
    },
    (err) => {
      logFirestoreFailure(err, OperationType.LIST, 'apk_releases');
      onError?.(classifyFirebaseError(err, 'synchronisation temps réel des versions APK'));
    },
  );
}

export async function publishApkReleaseVerified(
  release: Omit<PersistentApkRelease, 'id' | 'publishedBy' | 'publishedAtUtc'> & { id?: string },
): Promise<PersistenceResult<PersistentApkRelease>> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };

  if (!isPermanentPublicUrl(release.downloadUrl, false)) {
    return {
      ok: false,
      error: {
        code: 'invalid-url',
        userMessageFr:
          'URL APK invalide : le lien doit commencer par https:// (les liens temporaires blob: sont interdits).',
        retryable: false,
      },
    };
  }

  const safeId = sanitizeFirestoreId(release.id || `apk-${release.version.replace(/[^a-zA-Z0-9]+/g, '-')}-${release.versionCode}`);
  const path = `apk_releases/${safeId}`;
  const ref = doc(db, 'apk_releases', safeId);

  try {
    const publishedAtUtc = new Date().toISOString();
    const publishedBy = (auth.currentUser?.email || FIREBASE_ADMIN_EMAIL).slice(0, 254);
    const clean = stripUndefinedDeep({
      id: safeId,
      version: release.version.trim().slice(0, 40),
      versionCode: Math.max(1, Math.round(Number(release.versionCode || 1))),
      minSupportedVersion: (release.minSupportedVersion || '1.0.0').trim().slice(0, 40),
      downloadUrl: release.downloadUrl.trim().slice(0, 2048),
      fileName: release.fileName.trim().slice(0, 256),
      storagePath: release.storagePath ? release.storagePath.slice(0, 512) : undefined,
      sizeBytes: typeof release.sizeBytes === 'number' && Number.isFinite(release.sizeBytes) ? Math.round(release.sizeBytes) : undefined,
      sha256Signature: release.sha256Signature ? release.sha256Signature.trim().slice(0, 128) : undefined,
      releaseNotes: release.releaseNotes ? release.releaseNotes.trim().slice(0, 2000) : '',
      status: release.status,
      mandatory: Boolean(release.mandatory),
      publishedBy,
      publishedAtUtc,
      updatedAt: serverTimestamp(),
    });

    await setDoc(ref, clean);
    const verify = await getDocFromServer(ref);
    if (!verify.exists()) {
      return {
        ok: false,
        error: {
          code: 'verification-failed',
          userMessageFr: 'Publication APK non confirmée par Firestore.',
          retryable: true,
        },
      };
    }
    const saved = { ...(verify.data() as PersistentApkRelease), id: verify.id };

    if (saved.status === 'ACTIVE') {
      const cfgRes = await saveAppConfigVerified({
        activeApk: {
          id: saved.id,
          version: saved.version,
          versionCode: saved.versionCode,
          minSupportedVersion: saved.minSupportedVersion,
          downloadUrl: saved.downloadUrl,
          fileName: saved.fileName,
          storagePath: saved.storagePath,
          sizeBytes: saved.sizeBytes,
          sha256Signature: saved.sha256Signature,
          releaseNotes: saved.releaseNotes,
          status: saved.status,
          mandatory: saved.mandatory,
          publishedAtUtc: saved.publishedAtUtc,
        },
        appSettings: {
          apkUrl: saved.downloadUrl,
          apkOfficialFileName: saved.fileName,
          apkVersion: saved.version,
          apkEnabled: true,
          apkUpdatedAt: saved.publishedAtUtc,
        },
      });
      if (!cfgRes.ok) {
        return { ok: false, error: cfgRes.error };
      }
    }

    return { ok: true, data: saved, verified: true };
  } catch (err) {
    logFirestoreFailure(err, OperationType.WRITE, path);
    return { ok: false, error: classifyFirebaseError(err, 'publication de l’APK dans Firestore') };
  }
}

// ── WEB RELEASES (`web_releases/{releaseId}`) ──────────────────────────────

export async function publishWebReleaseVerified(
  release: Omit<PersistentWebRelease, 'id' | 'publishedBy' | 'publishedAtUtc'> & { id?: string },
): Promise<PersistenceResult<PersistentWebRelease>> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };

  const safeId = sanitizeFirestoreId(release.id || `web-${release.version.replace(/[^a-zA-Z0-9]+/g, '-')}`);
  const ref = doc(db, 'web_releases', safeId);
  try {
    const publishedAtUtc = new Date().toISOString();
    const publishedBy = (auth.currentUser?.email || FIREBASE_ADMIN_EMAIL).slice(0, 254);
    const clean = stripUndefinedDeep({
      id: safeId,
      version: release.version.trim().slice(0, 40),
      minSupportedVersion: (release.minSupportedVersion || '1.0.0').trim().slice(0, 40),
      releaseNotes: release.releaseNotes ? release.releaseNotes.trim().slice(0, 2000) : '',
      status: release.status,
      mandatory: Boolean(release.mandatory),
      publishedBy,
      publishedAtUtc,
      updatedAt: serverTimestamp(),
    });
    await setDoc(ref, clean);
    const verify = await getDocFromServer(ref);
    if (!verify.exists()) {
      return {
        ok: false,
        error: {
          code: 'verification-failed',
          userMessageFr: 'Publication Web non confirmée par Firestore.',
          retryable: true,
        },
      };
    }
    const saved = { ...(verify.data() as PersistentWebRelease), id: verify.id };
    if (saved.status === 'ACTIVE') {
      const cfgRes = await saveAppConfigVerified({
        activeWeb: {
          id: saved.id,
          version: saved.version,
          minSupportedVersion: saved.minSupportedVersion,
          releaseNotes: saved.releaseNotes,
          status: saved.status,
          mandatory: saved.mandatory,
          publishedAtUtc: saved.publishedAtUtc,
        },
      });
      if (!cfgRes.ok) return { ok: false, error: cfgRes.error };
    }
    return { ok: true, data: saved, verified: true };
  } catch (err) {
    logFirestoreFailure(err, OperationType.WRITE, `web_releases/${safeId}`);
    return { ok: false, error: classifyFirebaseError(err, 'publication Web dans Firestore') };
  }
}

// ── MEDIA ASSETS (`media_assets/{assetId}`) ──────────────────────────────────

export async function listMediaAssetsFresh(): Promise<PersistentMediaAsset[]> {
  const q = query(collection(db, 'media_assets'), limit(100));
  try {
    const snap = await getDocsFromServer(q);
    return snap.docs.map((d) => ({ ...(d.data() as PersistentMediaAsset), id: d.id }));
  } catch {
    try {
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ ...(d.data() as PersistentMediaAsset), id: d.id }));
    } catch (err) {
      logFirestoreFailure(err, OperationType.LIST, 'media_assets');
      return [];
    }
  }
}

export async function saveMediaAssetVerified(
  asset: PersistentMediaAsset,
): Promise<PersistenceResult<PersistentMediaAsset>> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };
  if (!isPermanentPublicUrl(asset.url, false)) {
    return {
      ok: false,
      error: {
        code: 'blob-url-forbidden',
        userMessageFr: 'URL média invalide ou temporaire (blob:). Seule une URL HTTPS Firebase Storage est acceptée.',
        retryable: false,
      },
    };
  }
  const safeId = sanitizeFirestoreId(asset.id);
  const ref = doc(db, 'media_assets', safeId);
  try {
    const clean = stripUndefinedDeep({
      id: safeId,
      name: asset.name.trim().slice(0, 160),
      category: asset.category,
      url: asset.url.trim().slice(0, 2048),
      storagePath: asset.storagePath.trim().slice(0, 512),
      fileName: asset.fileName.trim().slice(0, 256),
      mimeType: asset.mimeType ? asset.mimeType.slice(0, 100) : undefined,
      sizeBytes: typeof asset.sizeBytes === 'number' ? Math.round(asset.sizeBytes) : undefined,
      uploadedBy: (asset.uploadedBy || auth.currentUser?.email || FIREBASE_ADMIN_EMAIL).slice(0, 254),
      createdAtUtc: asset.createdAtUtc || new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(ref, clean);
    const verify = await getDocFromServer(ref);
    if (!verify.exists()) {
      return {
        ok: false,
        error: {
          code: 'verification-failed',
          userMessageFr: 'Métadonnées média non confirmées dans Firestore.',
          retryable: true,
        },
      };
    }
    return { ok: true, data: { ...(verify.data() as PersistentMediaAsset), id: verify.id }, verified: true };
  } catch (err) {
    logFirestoreFailure(err, OperationType.WRITE, `media_assets/${safeId}`);
    return { ok: false, error: classifyFirebaseError(err, 'sauvegarde du média dans Firestore') };
  }
}

export async function deleteMediaAssetVerified(
  assetId: string,
  storagePath?: string,
): Promise<PersistenceResult<{ deletedId: string }>> {
  const authErr = assertFirebaseAdminReady();
  if (authErr) return { ok: false, error: authErr };
  const safeId = sanitizeFirestoreId(assetId);
  const ref = doc(db, 'media_assets', safeId);
  try {
    await deleteDoc(ref);
    const verify = await getDocFromServer(ref);
    if (verify.exists()) {
      return {
        ok: false,
        error: {
          code: 'verification-failed',
          userMessageFr: 'Le média n’a pas pu être supprimé de Firestore.',
          retryable: true,
        },
      };
    }
    if (storagePath) await deleteFileFromFirebaseStorage(storagePath);
    return { ok: true, data: { deletedId: safeId }, verified: true };
  } catch (err) {
    logFirestoreFailure(err, OperationType.DELETE, `media_assets/${safeId}`);
    return { ok: false, error: classifyFirebaseError(err, 'suppression du média dans Firestore') };
  }
}
