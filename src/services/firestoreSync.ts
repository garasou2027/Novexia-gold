import {
  collection,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import type { UsdtNetwork } from '../saas/types.ts';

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

