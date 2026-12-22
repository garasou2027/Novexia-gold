/**
 * NOVEXIA GOLD IA / XAUUSD PRO AI — Firebase Cloud Functions v2
 *
 * IMPORTANT :
 *  - Ce dossier est prêt à être déployé depuis Cloud Shell / votre machine avec `firebase deploy --only functions`
 *    (nécessite le forfait Firebase Blaze pour Cloud Functions).
 *  - L'application principale utilise déjà la validation serveur sécurisée dans `server/saas/*`.
 *  - Ne placez JAMAIS de clés secrètes dans le code client.
 */
import * as admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';

admin.initializeApp();

const DATABASE_ID = 'ai-studio-novexiaxauusdpro-0c65e2c4-870a-4625-b0f0-63fa649d2d5e';
const db = getFirestore(DATABASE_ID);

const SUBSCRIPTION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_EMAIL = 'garasou2008@hotmail.fr';

async function assertAdminCaller(request: { auth?: { uid: string; token: { email?: string; email_verified?: boolean } } }): Promise<string> {
  if (!request.auth || request.auth.token.email_verified !== true) {
    throw new HttpsError('unauthenticated', 'Authentification administrateur vérifiée requise.');
  }
  const uid = request.auth.uid;
  const email = request.auth.token.email || '';
  if (email === ADMIN_EMAIL) return email;
  const snap = await db.collection('admins').doc(uid).get();
  if (!snap.exists) {
    throw new HttpsError('permission-denied', 'Accès réservé à l’administrateur autorisé.');
  }
  return email || uid;
}

/**
 * 1. Trigger instantané : dès qu'un client soumet un TXID dans `manual_payment_requests`,
 *    crée une notification temps réel pour les administrateurs.
 */
export const onManualPaymentCreated = onDocumentCreated(
  { document: 'manual_payment_requests/{requestId}', database: DATABASE_ID },
  async (event) => {
    const data = event.data?.data();
    if (!data || data.status !== 'PENDING_VALIDATION') return;
    const requestId = event.params.requestId;

    const adminsSnap = await db.collection('admins').get();
    const batch = db.batch();
    const now = admin.firestore.FieldValue.serverTimestamp();

    for (const admDoc of adminsSnap.docs) {
      const nRef = db.collection('notifications').doc();
      batch.set(nRef, {
        userId: admDoc.id,
        kind: 'PAYMENT_REQUEST_SUBMITTED',
        title: 'Nouvelle demande de paiement',
        message: `${data.userName} (${data.userEmail}) — ${data.amountUsdt} USDT (${data.network}) · TXID : ${String(data.txId).slice(0, 14)}…`,
        read: false,
        relatedRequestId: requestId,
        createdAt: now,
      });
    }
    await batch.commit();
  },
);

/**
 * 2. Validation serveur (Admin uniquement) :
 *    - Approuve un paiement et active 30 jours dans `subscriptions/{userId}`
 *    - Ou refuse avec explication obligatoire
 *    - Enregistre dans `admin_audit_logs` et notifie le client
 */
export const reviewManualPayment = onCall(async (request) => {
  const adminEmail = await assertAdminCaller(request);
  const { requestId, decision, reason } = (request.data ?? {}) as {
    requestId?: string;
    decision?: 'APPROVE' | 'REJECT';
    reason?: string;
  };

  if (!requestId || (decision !== 'APPROVE' && decision !== 'REJECT')) {
    throw new HttpsError('invalid-argument', 'Paramètres requestId et decision requis.');
  }
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 400) : '';
  if (decision === 'REJECT' && cleanReason.length < 3) {
    throw new HttpsError('invalid-argument', 'Veuillez indiquer le motif du refus.');
  }

  const reqRef = db.collection('manual_payment_requests').doc(requestId);
  await db.runTransaction(async (tx) => {
    const reqSnap = await tx.get(reqRef);
    if (!reqSnap.exists) {
      throw new HttpsError('not-found', 'Demande introuvable.');
    }
    const reqData = reqSnap.data()!;
    if (reqData.status !== 'PENDING_VALIDATION') {
      throw new HttpsError('failed-precondition', 'Cette demande a déjà été traitée.');
    }

    const now = admin.firestore.FieldValue.serverTimestamp();
    const nowMs = Date.now();
    const userId = String(reqData.userId);

    if (decision === 'REJECT') {
      tx.update(reqRef, {
        status: 'REJECTED',
        rejectionReason: cleanReason,
        reviewedBy: adminEmail,
        reviewedAt: now,
      });
      tx.set(db.collection('notifications').doc(), {
        userId,
        kind: 'PAYMENT_REJECTED',
        title: 'Paiement refusé',
        message: `Votre paiement ${reqData.amountUsdt} USDT (${reqData.network}) a été refusé. Motif : ${cleanReason}`,
        read: false,
        relatedRequestId: requestId,
        createdAt: now,
      });
      tx.set(db.collection('admin_audit_logs').doc(), {
        adminUserId: request.auth!.uid,
        action: 'MANUAL_PAYMENT_REJECTED',
        targetId: requestId,
        createdAt: now,
      });
      return;
    }

    // Anti-double-spend check on confirmed txKey
    const txKey = `${String(reqData.network)}_${String(reqData.txId).toLowerCase()}`;
    const txRef = db.collection('payment_transactions').doc(txKey);
    const existingTx = await tx.get(txRef);
    if (existingTx.exists) {
      throw new HttpsError('already-exists', 'Ce TXID a déjà été approuvé.');
    }

    const subRef = db.collection('subscriptions').doc(userId);
    const subSnap = await tx.get(subRef);
    const prevExpiryMs =
      subSnap.exists && subSnap.data()?.expiresAt?.toMillis
        ? Number(subSnap.data()!.expiresAt.toMillis())
        : 0;
    const baseMs = prevExpiryMs > nowMs ? prevExpiryMs : nowMs;
    const newExpiry = admin.firestore.Timestamp.fromMillis(baseMs + SUBSCRIPTION_DURATION_MS);
    const newStart = admin.firestore.Timestamp.fromMillis(nowMs);

    tx.set(txRef, {
      invoiceId: requestId,
      userId,
      network: reqData.network,
      txHash: String(reqData.txId).toLowerCase(),
      amountUsdt: Number(reqData.amountUsdt),
      confirmations: 0,
      status: 'CONFIRMED',
      verifiedAt: now,
    });
    tx.set(
      subRef,
      {
        userId,
        status: 'ACTIVE',
        priceUsd: 9,
        startAt: newStart,
        expiresAt: newExpiry,
        adminNote: cleanReason || `Approuvé par ${adminEmail}`,
        updatedAt: now,
      },
      { merge: true },
    );
    tx.update(reqRef, {
      status: 'APPROVED',
      reviewedBy: adminEmail,
      reviewedAt: now,
    });
    tx.set(db.collection('notifications').doc(), {
      userId,
      kind: 'PAYMENT_APPROVED',
      title: 'Paiement approuvé',
      message: `Votre paiement ${reqData.amountUsdt} USDT (${reqData.network}) a été approuvé.`,
      read: false,
      relatedRequestId: requestId,
      createdAt: now,
    });
    tx.set(db.collection('notifications').doc(), {
      userId,
      kind: 'SUBSCRIPTION_ACTIVATED',
      title: 'Abonnement activé (30 jours)',
      message: `Votre accès Premium est actif jusqu'au ${newExpiry.toDate().toISOString().slice(0, 10)}.`,
      read: false,
      relatedRequestId: requestId,
      createdAt: now,
    });
    tx.set(db.collection('admin_audit_logs').doc(), {
      adminUserId: request.auth!.uid,
      action: 'MANUAL_PAYMENT_APPROVED',
      targetId: requestId,
      createdAt: now,
    });
  });

  return { ok: true };
});

/**
 * 3. Tâche planifiée quotidienne : expire les abonnements arrivés à échéance
 *    et envoie une notification SUBSCRIPTION_EXPIRED.
 */
export const checkExpiredSubscriptions = onSchedule('every 24 hours', async () => {
  const nowTs = admin.firestore.Timestamp.now();
  const snap = await db
    .collection('subscriptions')
    .where('status', '==', 'ACTIVE')
    .where('expiresAt', '<=', nowTs)
    .limit(200)
    .get();

  if (snap.empty) return;
  const batch = db.batch();
  for (const subDoc of snap.docs) {
    batch.update(subDoc.ref, {
      status: 'EXPIRED',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    batch.set(db.collection('notifications').doc(), {
      userId: subDoc.id,
      kind: 'SUBSCRIPTION_EXPIRED',
      title: 'Abonnement expiré',
      message: 'Votre accès Premium NOVEXIA GOLD IA a expiré. Renouvelez en USDT (9 USD / 30 jours).',
      read: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
});
