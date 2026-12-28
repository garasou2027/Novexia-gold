import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import type { UsdtNetwork } from '../saas/types.ts';
import type { CloudMusicConfig } from '../music/types.ts';

export const ADMIN_EMAIL_ALLOWLIST = 'garasou2008@hotmail.fr';

export interface CloudClientRecord {
  uid: string;
  email: string;
  fullName: string;
  provider: 'google';
  accountStatus: 'ACTIVE' | 'SUSPENDED';
  loginCount: number;
  createdAtIso: string | null;
  lastLoginAtIso: string | null;
}

export interface CloudAppConfigSnapshot {
  paymentsEnabled: boolean;
  paymentUpdatedBy?: string;
  adMob?: Record<string, unknown>;
  wallets?: Record<string, { enabled: boolean; address: string; minConfirmations: number }>;
  extraWallets?: Record<string, { enabled: boolean; address: string; label?: string; networkLabel?: string }>;
  appSettings?: Record<string, unknown>;
  musicConfig?: CloudMusicConfig;
  updatedBy: string;
  updatedAtMs: number;
}

export function isFirebaseAdminSignedIn(): boolean {
  const user = auth.currentUser;
  return Boolean(
    user &&
      user.emailVerified &&
      user.email &&
      user.email.toLowerCase() === ADMIN_EMAIL_ALLOWLIST,
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Firestore timeout (${ms}ms): ${label}`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function toIsoMaybe(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Permanently records or updates a verified Google client in Firestore `client_registry/{uid}`
 * on every registration or login. Strictly matches firestore.rules (monotonic loginCount,
 * immutable createdAt/email/accountStatus).
 */
export async function syncClientLoginToFirestore(
  fullName?: string,
): Promise<{ synced: boolean; loginCount?: number; reason?: string }> {
  const user = auth.currentUser;
  if (!user) return { synced: false, reason: 'no_firebase_session' };
  if (!user.emailVerified || !user.email) return { synced: false, reason: 'email_not_verified' };

  const uid = user.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  const path = `client_registry/${uid}`;
  const ref = doc(db, 'client_registry', uid);
  const safeName = (fullName || user.displayName || user.email.split('@')[0] || 'Client NOVEXIA')
    .trim()
    .slice(0, 120);

  try {
    const existing = await withTimeout(getDoc(ref), 5000, 'client_registry.get');
    if (!existing.exists()) {
      await withTimeout(
        setDoc(ref, {
          uid,
          email: user.email,
          fullName: safeName,
          provider: 'google',
          accountStatus: 'ACTIVE',
          loginCount: 1,
          createdAt: serverTimestamp(),
          lastLoginAt: serverTimestamp(),
        }),
        5000,
        'client_registry.create',
      );
      return { synced: true, loginCount: 1 };
    }
    const data = existing.data();
    const prevCount = Math.max(1, Math.floor(Number(data.loginCount ?? 1)));
    const nextCount = prevCount + 1;
    await withTimeout(
      updateDoc(ref, {
        fullName: safeName,
        loginCount: nextCount,
        lastLoginAt: serverTimestamp(),
      }),
      5000,
      'client_registry.update',
    );
    return { synced: true, loginCount: nextCount };
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      return { synced: false, reason: 'firestore_permission_or_network' };
    }
    return { synced: false, reason: 'firestore_error' };
  }
}

/**
 * Fetches the permanent Firestore client registry for a verified Admin (bounded to 200 docs).
 */
export async function listCloudRegisteredClients(): Promise<CloudClientRecord[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  const colPath = 'client_registry';
  try {
    const q = query(collection(db, colPath), limit(200));
    const snap = await withTimeout(getDocs(q), 4000, 'client_registry.list');
    const out: CloudClientRecord[] = [];
    snap.forEach((docSnap) => {
      const d = docSnap.data();
      out.push({
        uid: String(d.uid ?? docSnap.id),
        email: String(d.email ?? ''),
        fullName: String(d.fullName ?? 'Client'),
        provider: 'google',
        accountStatus: d.accountStatus === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
        loginCount: Math.max(1, Math.floor(Number(d.loginCount ?? 1))),
        createdAtIso: toIsoMaybe(d.createdAt),
        lastLoginAtIso: toIsoMaybe(d.lastLoginAt),
      });
    });
    out.sort((a, b) => (b.lastLoginAtIso ?? '').localeCompare(a.lastLoginAtIso ?? ''));
    return out;
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.LIST, colPath);
    } catch {
      return [];
    }
    return [];
  }
}

/**
 * Reads the permanent non-secret global admin runtime config from Firestore `app_config/global`.
 * Works even before login so Free/Paid mode, site URL, and AdMob master switch never flash defaults.
 */
export async function loadPublicAppConfigFromFirestore(
  timeoutMs = 3000,
): Promise<CloudAppConfigSnapshot | null> {
  try {
    const snap = await withTimeout(getDoc(doc(db, 'app_config', 'global')), timeoutMs, 'app_config.get');
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      paymentsEnabled: typeof d.paymentsEnabled === 'boolean' ? d.paymentsEnabled : true,
      paymentUpdatedBy: typeof d.paymentUpdatedBy === 'string' ? d.paymentUpdatedBy : undefined,
      adMob: d.adMob && typeof d.adMob === 'object' ? (d.adMob as Record<string, unknown>) : undefined,
      wallets:
        d.wallets && typeof d.wallets === 'object'
          ? (d.wallets as CloudAppConfigSnapshot['wallets'])
          : undefined,
      extraWallets:
        d.extraWallets && typeof d.extraWallets === 'object'
          ? (d.extraWallets as CloudAppConfigSnapshot['extraWallets'])
          : undefined,
      appSettings:
        d.appSettings && typeof d.appSettings === 'object'
          ? (d.appSettings as Record<string, unknown>)
          : undefined,
      musicConfig:
        d.musicConfig && typeof d.musicConfig === 'object'
          ? (d.musicConfig as CloudMusicConfig)
          : undefined,
      updatedBy: typeof d.updatedBy === 'string' ? d.updatedBy : 'admin',
      updatedAtMs: typeof d.updatedAtMs === 'number' && Number.isFinite(d.updatedAtMs) ? d.updatedAtMs : 0,
    };
  } catch {
    return null;
  }
}

/**
 * Permanently saves (merges) admin runtime settings into Firestore `app_config/global`.
 * Strictly requires a verified Firebase Admin session (garasou2008@hotmail.fr or /admins/{uid}).
 */
export async function saveAdminAppConfigToFirestore(
  patch: Partial<Omit<CloudAppConfigSnapshot, 'updatedBy' | 'updatedAtMs'>>,
): Promise<{ synced: boolean; reason?: string }> {
  if (!isFirebaseAdminSignedIn()) {
    return { synced: false, reason: 'admin_firebase_auth_required' };
  }
  const user = auth.currentUser!;
  const path = 'app_config/global';
  const ref = doc(db, 'app_config', 'global');

  try {
    const existingSnap = await withTimeout(getDoc(ref), 5000, 'app_config.read');
    const existing = existingSnap.exists() ? existingSnap.data() : {};

    const payload: Record<string, unknown> = {
      paymentsEnabled:
        typeof patch.paymentsEnabled === 'boolean'
          ? patch.paymentsEnabled
          : typeof existing.paymentsEnabled === 'boolean'
            ? existing.paymentsEnabled
            : true,
      updatedBy: (user.email ?? ADMIN_EMAIL_ALLOWLIST).slice(0, 254),
      updatedAtMs: Date.now(),
      updatedAt: serverTimestamp(),
    };

    const paymentUpdatedBy =
      typeof patch.paymentUpdatedBy === 'string'
        ? patch.paymentUpdatedBy
        : typeof existing.paymentUpdatedBy === 'string'
          ? existing.paymentUpdatedBy
          : undefined;
    if (paymentUpdatedBy) payload.paymentUpdatedBy = paymentUpdatedBy.slice(0, 254);

    const adMob = patch.adMob ?? (existing.adMob && typeof existing.adMob === 'object' ? existing.adMob : undefined);
    if (adMob) payload.adMob = adMob;

    const wallets =
      patch.wallets ?? (existing.wallets && typeof existing.wallets === 'object' ? existing.wallets : undefined);
    if (wallets) payload.wallets = wallets;

    const extraWallets =
      patch.extraWallets ??
      (existing.extraWallets && typeof existing.extraWallets === 'object' ? existing.extraWallets : undefined);
    if (extraWallets) payload.extraWallets = extraWallets;

    const appSettings =
      patch.appSettings ??
      (existing.appSettings && typeof existing.appSettings === 'object' ? existing.appSettings : undefined);
    if (appSettings) payload.appSettings = appSettings;

    const musicConfig =
      patch.musicConfig ??
      (existing.musicConfig && typeof existing.musicConfig === 'object' ? existing.musicConfig : undefined);
    if (musicConfig) payload.musicConfig = musicConfig;

    await withTimeout(setDoc(ref, payload), 6000, 'app_config.write');
    return { synced: true };
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      return { synced: false, reason: 'firestore_permission_or_network' };
    }
    return { synced: false, reason: 'firestore_error' };
  }
}

/**
 * Mirrors a client-submitted manual TXID payment proof into Firestore
 * `manual_payment_requests/{requestId}` when the user has a verified Firebase Auth session.
 * Strictly obeys firestore.rules (status MUST be PENDING_VALIDATION, amountUsdt MUST be 15,
 * createdAt MUST be serverTimestamp(), never writes to `subscriptions`).
 */
export async function syncManualPaymentRequestToFirestore(input: {
  requestId: string;
  userName: string;
  network: UsdtNetwork;
  walletAddress: string;
  txId: string;
}): Promise<{ synced: boolean; reason?: string }> {
  const user = auth.currentUser;
  if (!user) {
    return { synced: false, reason: 'no_firebase_session' };
  }
  if (!user.emailVerified || !user.email) {
    return { synced: false, reason: 'email_not_verified' };
  }
  const safeId = input.requestId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  const path = `manual_payment_requests/${safeId}`;
  try {
    await setDoc(doc(db, 'manual_payment_requests', safeId), {
      userId: user.uid,
      userName: (input.userName || user.displayName || 'Client NOVEXIA').trim().slice(0, 120),
      userEmail: user.email,
      network: input.network,
      walletAddress: input.walletAddress.trim().slice(0, 128),
      amountUsdt: 15,
      txId: input.txId.trim(),
      status: 'PENDING_VALIDATION',
      createdAt: serverTimestamp(),
    });
    return { synced: true };
  } catch (error) {
    // Surface rich diagnostic context per firebase-integration-rpc contract without crashing backend flow
    try {
      handleFirestoreError(error, OperationType.CREATE, path);
    } catch {
      return { synced: false, reason: 'firestore_permission_or_network' };
    }
    return { synced: false, reason: 'firestore_error' };
  }
}

/**
 * Subscribes in real time (onSnapshot) to pending manual payment requests for an authenticated Admin.
 * Returns an unsubscribe cleanup callback. Never calls onSnapshot unless Firebase Auth is active.
 */
export function subscribeAdminPendingManualRequests(
  onUpdate: (pendingCount: number) => void,
): Unsubscribe | null {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;

  const colPath = 'manual_payment_requests';
  try {
    const q = query(
      collection(db, colPath),
      where('status', '==', 'PENDING_VALIDATION'),
      limit(50),
    );
    return onSnapshot(
      q,
      (snap) => {
        onUpdate(snap.size);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, colPath);
        } catch {
          // Non-fatal if user is not listed as Firebase admin yet
        }
      },
    );
  } catch {
    return null;
  }
}

/**
 * Subscribes in real time (onSnapshot) to the signed-in user's own notifications collection.
 */
export function subscribeOwnFirestoreNotifications(
  onChange: () => void,
): Unsubscribe | null {
  const user = auth.currentUser;
  if (!user) return null;

  const colPath = 'notifications';
  try {
    const q = query(
      collection(db, colPath),
      where('userId', '==', user.uid),
      limit(50),
    );
    return onSnapshot(
      q,
      () => {
        onChange();
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, colPath);
        } catch {
          // Non-fatal fallback to backend notifications endpoint
        }
      },
    );
  } catch {
    return null;
  }
}

/**
 * Subscribes in real time (onSnapshot) to the signed-in user's own `signal_credits/{uid}` document.
 */
export function subscribeOwnSignalCredits(
  onUpdate: (credits: {
    available: number;
    adsWatched: number;
    earned: number;
    used: number;
    dailyDateUtc?: string;
    dailyFreeUsed?: number;
    dailyRewardsEarned?: number;
  }) => void,
): Unsubscribe | null {
  const user = auth.currentUser;
  if (!user) return null;

  const docPath = `signal_credits/${user.uid}`;
  try {
    return onSnapshot(
      doc(db, 'signal_credits', user.uid),
      (snap) => {
        if (!snap.exists()) {
          onUpdate({ available: 0, adsWatched: 0, earned: 0, used: 0 });
          return;
        }
        const d = snap.data();
        onUpdate({
          available: Math.max(0, Math.floor(Number(d.available ?? 0))),
          adsWatched: Math.max(0, Math.floor(Number(d.adsWatched ?? 0))),
          earned: Math.max(0, Math.floor(Number(d.earned ?? 0))),
          used: Math.max(0, Math.floor(Number(d.used ?? 0))),
          dailyDateUtc: typeof d.dailyDateUtc === 'string' ? d.dailyDateUtc : undefined,
          dailyFreeUsed: Math.max(0, Math.floor(Number(d.dailyFreeUsed ?? 0))),
          dailyRewardsEarned: Math.max(0, Math.floor(Number(d.dailyRewardsEarned ?? 0))),
        });
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, docPath);
        } catch {
          // Non-fatal fallback to backend /api/saas/rewards/credits
        }
      },
    );
  } catch {
    return null;
  }
}


