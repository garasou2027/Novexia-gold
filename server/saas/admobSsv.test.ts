import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { parseAdMobSsvQuery, verifyAdMobSsvCallback } from './admobSsv.ts';
import { SaasStore } from './store.ts';

function signSsvQuery(paramsWithoutSig: string, privateKeyPem: string, keyId: number): string {
  const signer = crypto.createSign('SHA256');
  signer.update(paramsWithoutSig, 'utf8');
  signer.end();
  const derSig = signer.sign(privateKeyPem);
  const b64url = derSig.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${paramsWithoutSig}&signature=${b64url}&key_id=${keyId}`;
}

describe('AdMob SSV cryptographic verification & atomic credits ledger', () => {
  it('verifies a genuine ECDSA-SHA256 AdMob SSV callback and rejects tampering', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const keyId = 3335741209;
    const customKeys = new Map<number, string>([[keyId, publicKey]]);

    const baseQuery =
      'ad_network=5450213213286189855&ad_unit=1234567890&custom_data=novexia_1&reward_amount=1&reward_item=signal_credit&timestamp=1734900000000&transaction_id=tx_ssv_0001&user_id=usr_abc123';
    const validRaw = signSsvQuery(baseQuery, privateKey, keyId);

    const okRes = await verifyAdMobSsvCallback(validRaw, { customKeys });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.payload.transactionId, 'tx_ssv_0001');
      assert.equal(okRes.payload.userId, 'usr_abc123');
    }

    // Tamper user_id while keeping original signature -> MUST FAIL
    const tampered = validRaw.replace('usr_abc123', 'usr_hacker');
    const badRes = await verifyAdMobSsvCallback(tampered, { customKeys });
    assert.equal(badRes.ok, false);
    if (!badRes.ok) assert.equal(badRes.code, 'INVALID_SIGNATURE');

    // Unknown key_id -> MUST FAIL
    const wrongKey = validRaw.replace(String(keyId), '99999999');
    const keyRes = await verifyAdMobSsvCallback(wrongKey, { customKeys });
    assert.equal(keyRes.ok, false);
    if (!keyRes.ok) assert.equal(keyRes.code, 'KEY_NOT_FOUND');

    // Missing signature -> MUST FAIL
    assert.equal(parseAdMobSsvQuery(baseQuery).ok, false);
  });

  it('enforces 10 daily free attempts (Africa/Algiers), +1 SSV bonus attempt (max 10/day), double-click lock, GOLD separation, and AD_FREE non-unlimited policy', () => {
    const store = new SaasStore({ disableDisk: true });
    // Africa/Algiers is UTC+1 year-round: 22:59:59Z is 23:59:59 same day; 23:00:00Z is 00:00:00 next day!
    const day1 = Date.UTC(2026, 6, 10, 22, 50, 0);
    const day2 = Date.UTC(2026, 6, 10, 23, 0, 5);
    const reg = store.registerUser({
      fullName: 'Free Trader',
      email: 'free@novexia.test',
      password: 'StrongPassword#2026',
      nowMs: day1,
    });
    assert.ok('user' in reg);
    const uid = reg.user.id;

    // Initial FREE state: 10 daily free attempts, 0 bonus attempts, 0 GOLD coins
    const init = store.getSignalCredits(uid, day1);
    const initQ = store.getDailyQuota(uid, day1);
    assert.equal(init.dailyFreeAvailable, 10);
    assert.equal(init.available, 0);
    assert.equal(init.isUnlimited, false);
    assert.equal(init.isAdFreeLifetime, false);
    assert.equal(initQ.freeRemaining, 10);
    assert.equal(initQ.bonusAttempts, 0);
    assert.equal(initQ.totalRemaining, 10);
    assert.equal(initQ.timezone, 'Africa/Algiers');

    // First signal consumes 1 daily free attempt; double-click while in flight blocked
    const firstRun = store.reserveSignalCreditForGeneration(uid, day1);
    assert.equal(firstRun.allowed, true);
    assert.equal(firstRun.source, 'DAILY_FREE');
    const dupClick = store.reserveSignalCreditForGeneration(uid, day1);
    assert.equal(dupClick.allowed, false);
    assert.equal(dupClick.reason, 'GENERATION_IN_PROGRESS');
    // Refund test: failed generation MUST NOT consume attempt
    store.releaseSignalGenerationLock(uid, firstRun.reservationId, true);
    assert.equal(store.getDailyQuota(uid, day1).freeRemaining, 10);

    // Consume all 10 daily free attempts successfully
    for (let i = 1; i <= 10; i++) {
      const r = store.reserveSignalCreditForGeneration(uid, day1 + i * 10);
      assert.equal(r.allowed, true);
      assert.equal(r.source, 'DAILY_FREE');
      store.releaseSignalGenerationLock(uid, r.reservationId, false);
    }
    assert.equal(store.getDailyQuota(uid, day1).freeRemaining, 0);
    assert.equal(store.getDailyQuota(uid, day1).totalRemaining, 0);

    // 11th signal on same Algiers day blocked (0 daily free, 0 bonus)
    const blocked = store.reserveSignalCreditForGeneration(uid, day1 + 500);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'NO_CREDITS');

    // Rewarded SSV grants +1 BONUS ATTEMPT (1..10) on day1, keeping GOLD coin balance separate at 0!
    for (let i = 1; i <= 10; i++) {
      const res = store.creditRewardFromVerifiedSsv(
        {
          transactionId: `ssv_tx_day1_${i}`,
          userId: uid,
          adUnitId: 'ca-app-pub-3940256099942544/5224354917',
          network: 'AdMob',
          rewardItem: 'signal_credit',
        },
        day1 + i * 1000,
      );
      assert.equal(res.ok, true);
      assert.equal(res.status, 'CREDITED');
      assert.equal(res.event.rewardAmount, 1);
    }

    // Duplicate retry MUST NOT double-credit
    const dup = store.creditRewardFromVerifiedSsv(
      {
        transactionId: 'ssv_tx_day1_1',
        userId: uid,
        adUnitId: 'ca-app-pub-3940256099942544/5224354917',
        network: 'AdMob',
        rewardItem: 'signal_credit',
      },
      day1 + 20_000,
    );
    assert.equal(dup.ok, true);
    assert.equal(dup.status, 'DUPLICATE');
    assert.equal(store.getDailyQuota(uid, day1).bonusAttempts, 10);
    assert.equal(store.getSignalCredits(uid, day1).available, 0); // GOLD remains strictly separate!

    // 11th rewarded ad on same Algiers day MUST be rejected with 0 reward (MAX 10/DAY)
    const eleventh = store.creditRewardFromVerifiedSsv(
      {
        transactionId: 'ssv_tx_day1_11',
        userId: uid,
        adUnitId: 'ca-app-pub-3940256099942544/5224354917',
        network: 'AdMob',
        rewardItem: 'signal_credit',
      },
      day1 + 30_000,
    );
    assert.equal(eleventh.status, 'REJECTED_CAP');
    assert.equal(eleventh.event.rewardAmount, 0);
    assert.equal(store.getDailyQuota(uid, day1).bonusAttempts, 10);
    assert.equal(store.getDailyQuota(uid, day1).adsUsedToday, 10);
    assert.equal(store.getDailyQuota(uid, day1).adsRemainingToday, 0);

    // Next Algiers day (23:00:05Z = 00:00:05 CET+1) resets daily free to 10 AND daily ads to 0
    const nextDayQuota = store.getDailyQuota(uid, day2);
    assert.equal(nextDayQuota.freeRemaining, 10);
    assert.equal(nextDayQuota.adsUsedToday, 0);
    assert.equal(nextDayQuota.adsRemainingToday, 10);
    assert.equal(nextDayQuota.bonusAttempts, 10); // Earned bonus attempts retained

    // Upgrade to lifetime AD_FREE: NO ads allowed, NOT unlimited, keeps 10 daily free attempts!
    const admin = store.claimFirstAdmin({
      email: 'admin@novexia.test',
      fullName: 'Admin',
      password: 'AdminPassword!123',
    });
    assert.ok('user' in admin);
    store.adminUpdateSubscription(admin.user, uid, { action: 'GRANT_AD_FREE' }, day2);

    const adFreeCreds = store.getSignalCredits(uid, day2);
    assert.equal(adFreeCreds.isAdFreeLifetime, true);
    assert.equal(adFreeCreds.adsEnabled, false);
    assert.equal(adFreeCreds.isUnlimited, false);
    assert.equal(adFreeCreds.dailyFreeAvailable, 10);

    // Rewarded ad SSV refused for lifetime AD_FREE user (0 reward)
    const noAdsSsv = store.creditRewardFromVerifiedSsv(
      {
        transactionId: 'ssv_tx_adfree_blocked',
        userId: uid,
        adUnitId: 'ca-app-pub-3940256099942544/5224354917',
        network: 'AdMob',
        rewardItem: 'signal_credit',
      },
      day2 + 5000,
    );
    assert.equal(noAdsSsv.status, 'REJECTED');
    assert.equal(noAdsSsv.reason, 'AD_FREE_NO_ADS');
    assert.equal(noAdsSsv.event.rewardAmount, 0);

    // AD_FREE user consumes daily free attempt
    const af1 = store.reserveSignalCreditForGeneration(uid, day2);
    assert.equal(af1.allowed, true);
    assert.equal(af1.source, 'DAILY_FREE');
    store.releaseSignalGenerationLock(uid, af1.reservationId, false);

    // Verify ADMIN stays unlimited
    const admRun = store.reserveSignalCreditForGeneration(admin.user.id, day2);
    assert.equal(admRun.allowed, true);
    assert.equal(admRun.isUnlimited, true);
    assert.equal(admRun.consumed, false);
  });
});
