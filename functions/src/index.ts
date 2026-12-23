/**
 * NOVEXIA GOLD IA / XAUUSD PRO AI — Firebase Cloud Functions v2
 *
 * IMPORTANT :
 *  - Ce dossier est prêt à être déployé depuis Cloud Shell / votre machine avec `firebase deploy --only functions`
 *    (nécessite le forfait Firebase Blaze pour Cloud Functions).
 *  - L'application principale utilise déjà la validation serveur sécurisée dans `server/saas/*`.
 *  - Ne placez JAMAIS de clés secrètes dans le code client.
 */
import * as crypto from 'node:crypto';
import * as admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';

admin.initializeApp();

const DATABASE_ID = 'ai-studio-novexiaxauusdpro-0c65e2c4-870a-4625-b0f0-63fa649d2d5e';
const db = getFirestore(DATABASE_ID);

const AD_FREE_PRICE_USDT = 15;
const DAILY_FREE_SIGNAL_ATTEMPTS = 1;
const MAX_DAILY_AD_REWARDS = 10;
const ADMIN_EMAIL = 'garasou2008@hotmail.fr';

function utcDateKey(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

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
        title: 'Nouvelle demande AD-FREE (15 USDT)',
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

    const paidAmount = Number(reqData.amountUsdt);
    if (!Number.isFinite(paidAmount) || paidAmount < AD_FREE_PRICE_USDT) {
      throw new HttpsError('failed-precondition', `Montant insuffisant (minimum ${AD_FREE_PRICE_USDT} USDT requis).`);
    }

    const subRef = db.collection('subscriptions').doc(userId);
    tx.set(txRef, {
      invoiceId: requestId,
      userId,
      network: reqData.network,
      txHash: String(reqData.txId).toLowerCase(),
      amountUsdt: paidAmount,
      confirmations: Number(reqData.chainConfirmations ?? 0),
      status: 'CONFIRMED',
      verifiedAt: now,
    });
    tx.set(
      subRef,
      {
        userId,
        status: 'AD_FREE',
        entitlementType: 'lifetime',
        priceUsd: AD_FREE_PRICE_USDT,
        adsEnabled: false,
        purchasedAt: now,
        paymentId: requestId,
        network: reqData.network,
        txId: String(reqData.txId).toLowerCase(),
        amountPaidUsdt: paidAmount,
        expiresAt: null,
        adminNote: cleanReason || `AD-FREE à vie approuvé par ${adminEmail}`,
        updatedAt: now,
      },
      { merge: true },
    );
    tx.update(reqRef, {
      status: 'APPROVED',
      entitlementType: 'lifetime',
      reviewedBy: adminEmail,
      reviewedAt: now,
    });
    tx.set(db.collection('notifications').doc(), {
      userId,
      kind: 'PAYMENT_APPROVED',
      title: 'Paiement AD-FREE approuvé',
      message: `Votre paiement unique de ${paidAmount} USDT (${reqData.network}) a été approuvé.`,
      read: false,
      relatedRequestId: requestId,
      createdAt: now,
    });
    tx.set(db.collection('notifications').doc(), {
      userId,
      kind: 'AD_FREE_ACTIVATED',
      title: 'NOVEXIA AD-FREE activé à vie',
      message: 'Toutes les publicités sont définitivement supprimées. Vous conservez 1 tentative quotidienne gratuite.',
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
 * 3. Tâche planifiée quotidienne : gère uniquement l'expiration des anciens abonnements mensuels legacy.
 *    Les accès NOVEXIA AD-FREE à vie (`entitlementType === 'lifetime'` / `status === 'AD_FREE'`) n'expirent JAMAIS
 *    et les anciens abonnements ne sont JAMAIS convertis automatiquement en AD-FREE.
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
    const data = subDoc.data();
    if (data.entitlementType === 'lifetime' || data.status === 'AD_FREE') continue;
    batch.update(subDoc.ref, {
      status: 'FREE',
      entitlementType: 'free',
      legacyStatus: 'EXPIRED',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    batch.set(db.collection('notifications').doc(), {
      userId: subDoc.id,
      kind: 'SUBSCRIPTION_EXPIRED',
      title: 'Ancien abonnement expiré',
      message: 'Votre ancien accès mensuel a expiré. Votre compte est désormais FREE (1 tentative/jour). Option : NOVEXIA AD-FREE à vie (15 USD paiement unique).',
      read: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
});

const GOOGLE_SSV_KEYS_URL = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
let ssvKeysCache: { fetchedAtMs: number; keys: Map<number, string> } | null = null;

async function getGoogleSsvKey(keyId: number): Promise<string | null> {
  const nowMs = Date.now();
  if (!ssvKeysCache || nowMs - ssvKeysCache.fetchedAtMs > 60 * 60 * 1000) {
    const resp = await fetch(GOOGLE_SSV_KEYS_URL);
    if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching Google SSV keys`);
    const json = (await resp.json()) as { keys?: Array<{ keyId: number; pem: string }> };
    const map = new Map<number, string>();
    for (const k of json.keys ?? []) {
      if (typeof k.keyId === 'number' && typeof k.pem === 'string') {
        map.set(k.keyId, k.pem);
      }
    }
    ssvKeysCache = { fetchedAtMs: nowMs, keys: map };
  }
  return ssvKeysCache.keys.get(keyId) ?? null;
}

/**
 * 4. Callback officiel Google AdMob Server-Side Verification (SSV).
 *    - Vérifie la signature ECDSA-SHA256 Google sur la query brute avant "&signature=".
 *    - Empêche les doubles récompenses via `ad_reward_events/{transaction_id}`.
 *    - Ajoute exactement +1 tentative dans `signal_credits/{userId}`.
 */
export const adMobSsvCallback = onRequest(async (req, res) => {
  const qIdx = req.originalUrl.indexOf('?');
  const rawQuery = qIdx >= 0 ? req.originalUrl.slice(qIdx + 1) : '';
  const sigIdx = rawQuery.indexOf('&signature=');
  if (sigIdx <= 0) {
    res.status(400).json({ error: 'INVALID_SSV_QUERY' });
    return;
  }

  const signedContent = rawQuery.slice(0, sigIdx);
  const params = new URLSearchParams(rawQuery);
  const transactionId = (params.get('transaction_id') ?? '').trim();
  const userId = (params.get('user_id') ?? '').trim();
  const adUnit = (params.get('ad_unit') ?? '').trim();
  const adNetwork = (params.get('ad_network') ?? '').trim();
  const rewardItem = (params.get('reward_item') ?? 'signal_credit').trim();
  const signatureRaw = (params.get('signature') ?? '').trim();
  const keyId = Number.parseInt((params.get('key_id') ?? '').trim(), 10);

  if (!transactionId || !userId || !signatureRaw || !Number.isFinite(keyId)) {
    res.status(400).json({ error: 'MISSING_SSV_FIELDS' });
    return;
  }

  try {
    const pem = await getGoogleSsvKey(keyId);
    if (!pem) {
      res.status(403).json({ error: 'UNKNOWN_KEY_ID' });
      return;
    }
    const normalizedSig = signatureRaw.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalizedSig.length % 4)) % 4;
    const sigBuf = Buffer.from(normalizedSig + '='.repeat(padLen), 'base64');

    const verifier = crypto.createVerify('SHA256');
    verifier.update(signedContent, 'utf8');
    verifier.end();
    if (!verifier.verify(pem, sigBuf)) {
      res.status(403).json({ error: 'INVALID_SIGNATURE' });
      return;
    }

    const eventRef = db.collection('ad_reward_events').doc(transactionId);
    const creditsRef = db.collection('signal_credits').doc(userId);
    const subRef = db.collection('subscriptions').doc(userId);
    const today = utcDateKey();
    let outcome: 'CREDITED' | 'DUPLICATE' | 'REJECTED_CAP' | 'AD_FREE_NO_ADS' = 'CREDITED';

    await db.runTransaction(async (tx) => {
      const [evSnap, subSnap, credSnap] = await Promise.all([
        tx.get(eventRef),
        tx.get(subRef),
        tx.get(creditsRef),
      ]);
      if (evSnap.exists) {
        outcome = 'DUPLICATE';
        return;
      }
      const now = admin.firestore.FieldValue.serverTimestamp();
      const subData = subSnap.exists ? subSnap.data() : null;
      if (subData?.entitlementType === 'lifetime' || subData?.status === 'AD_FREE') {
        outcome = 'AD_FREE_NO_ADS';
        tx.set(eventRef, {
          id: transactionId,
          userId,
          adUnitId: adUnit.slice(0, 128),
          network: adNetwork.slice(0, 64),
          source: 'ADMOB_SSV',
          status: 'REJECTED',
          rewardAmount: 0,
          rewardItem: rewardItem.slice(0, 64),
          createdAt: now,
        });
        return;
      }

      const prev = credSnap.exists ? credSnap.data()! : {};
      const sameDay = prev.dailyDateUtc === today;
      const dailyRewardsEarned = sameDay ? Math.max(0, Math.floor(Number(prev.dailyRewardsEarned ?? 0))) : 0;

      if (dailyRewardsEarned >= MAX_DAILY_AD_REWARDS) {
        outcome = 'REJECTED_CAP';
        tx.set(eventRef, {
          id: transactionId,
          userId,
          adUnitId: adUnit.slice(0, 128),
          network: adNetwork.slice(0, 64),
          source: 'ADMOB_SSV',
          status: 'REJECTED_CAP',
          rewardAmount: 0,
          rewardItem: rewardItem.slice(0, 64),
          createdAt: now,
        });
        return;
      }

      tx.set(eventRef, {
        id: transactionId,
        userId,
        adUnitId: adUnit.slice(0, 128),
        network: adNetwork.slice(0, 64),
        source: 'ADMOB_SSV',
        status: 'CREDITED',
        rewardAmount: 1,
        rewardItem: rewardItem.slice(0, 64),
        createdAt: now,
      });

      tx.set(
        creditsRef,
        {
          userId,
          available: Number(prev.available ?? 0) + 1,
          adsWatched: Number(prev.adsWatched ?? 0) + 1,
          earned: Number(prev.earned ?? 0) + 1,
          used: Number(prev.used ?? 0),
          dailyDateUtc: today,
          dailyFreeUsed: sameDay ? Math.max(0, Math.floor(Number(prev.dailyFreeUsed ?? 0))) : 0,
          dailyRewardsEarned: dailyRewardsEarned + 1,
          updatedAt: now,
        },
        { merge: true },
      );

      tx.set(db.collection('notifications').doc(), {
        userId,
        kind: 'SUBSCRIPTION_ACTIVATED',
        title: '+1 tentative de signal XAUUSD',
        message: `Publicité récompensée vérifiée (${dailyRewardsEarned + 1}/${MAX_DAILY_AD_REWARDS} aujourd’hui).`,
        read: false,
        relatedRequestId: transactionId,
        createdAt: now,
      });
    });

    res.status(200).json({
      ok: true,
      status: outcome,
      transactionId,
      rewardAdded: outcome === 'CREDITED' ? 1 : 0,
    });
  } catch (err) {
    res.status(500).json({ error: 'SSV_ERROR', message: err instanceof Error ? err.message : 'Erreur SSV.' });
  }
});

/**
 * 5. Consommation atomique d'une tentative lors du lancement d'un signal XAUUSD.
 *    - ADMIN uniquement : illimité sans déduction.
 *    - FREE & AD_FREE : consomme d'abord 1 tentative quotidienne gratuite (UTC),
 *      puis un crédit récompensé SSV si disponible.
 *    - L'achat AD_FREE ne donne jamais de signaux illimités.
 */
export const consumeSignalAttempt = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Connexion requise.');
  }
  const userId = request.auth.uid;
  const creditsRef = db.collection('signal_credits').doc(userId);
  const adminRef = db.collection('admins').doc(userId);
  const today = utcDateKey();

  return db.runTransaction(async (tx) => {
    const [credSnap, admSnap] = await Promise.all([tx.get(creditsRef), tx.get(adminRef)]);
    const isAdmin = admSnap.exists || request.auth!.token.email === ADMIN_EMAIL;

    if (isAdmin) {
      return { allowed: true, consumed: false, source: 'ADMIN', isUnlimited: true, remaining: null };
    }

    const prev = credSnap.exists ? credSnap.data()! : {};
    const sameDay = prev.dailyDateUtc === today;
    const dailyFreeUsed = sameDay ? Math.max(0, Math.floor(Number(prev.dailyFreeUsed ?? 0))) : 0;
    const dailyRewardsEarned = sameDay ? Math.max(0, Math.floor(Number(prev.dailyRewardsEarned ?? 0))) : 0;
    const available = Math.max(0, Math.floor(Number(prev.available ?? 0)));

    if (dailyFreeUsed < DAILY_FREE_SIGNAL_ATTEMPTS) {
      tx.set(
        creditsRef,
        {
          userId,
          available,
          adsWatched: Number(prev.adsWatched ?? 0),
          earned: Number(prev.earned ?? 0),
          used: Number(prev.used ?? 0) + 1,
          dailyDateUtc: today,
          dailyFreeUsed: dailyFreeUsed + 1,
          dailyRewardsEarned,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      return {
        allowed: true,
        consumed: true,
        source: 'DAILY_FREE',
        isUnlimited: false,
        dailyFreeAvailable: Math.max(0, DAILY_FREE_SIGNAL_ATTEMPTS - (dailyFreeUsed + 1)),
        remaining: available,
      };
    }

    if (available <= 0) {
      throw new HttpsError('failed-precondition', 'Tentative quotidienne et crédits épuisés.');
    }

    tx.set(
      creditsRef,
      {
        userId,
        available: available - 1,
        adsWatched: Number(prev.adsWatched ?? 0),
        earned: Number(prev.earned ?? 0),
        used: Number(prev.used ?? 0) + 1,
        dailyDateUtc: today,
        dailyFreeUsed,
        dailyRewardsEarned,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true },
    );

    return {
      allowed: true,
      consumed: true,
      source: 'REWARDED_CREDIT',
      isUnlimited: false,
      dailyFreeAvailable: 0,
      remaining: available - 1,
    };
  });
});

