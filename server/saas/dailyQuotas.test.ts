import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import { createSaasRouter } from './routes.ts';
import { algiersDateKey, SaasStore, saasStore } from './store.ts';

function startTestServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.use('/api/saas', createSaasRouter());
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

describe('Daily Free Attempts (10/day Africa/Algiers) & Admin Quota Management', () => {
  it('computes Africa/Algiers midnight rollover accurately (UTC+1)', () => {
    // 22:59:59 UTC == 23:59:59 Africa/Algiers (same day)
    // 23:00:00 UTC == 00:00:00 Africa/Algiers (next day)
    const beforeMidnight = Date.UTC(2026, 0, 15, 22, 59, 59);
    const atMidnight = Date.UTC(2026, 0, 15, 23, 0, 0);
    assert.equal(algiersDateKey(beforeMidnight), '2026-01-15');
    assert.equal(algiersDateKey(atMidnight), '2026-01-16');

    // Summer time check (Algeria does NOT observe DST — stays UTC+1!)
    const summerBefore = Date.UTC(2026, 6, 10, 22, 59, 59);
    const summerAt = Date.UTC(2026, 6, 10, 23, 0, 0);
    assert.equal(algiersDateKey(summerBefore), '2026-07-10');
    assert.equal(algiersDateKey(summerAt), '2026-07-11');
  });

  it('enforces consumption order (free -> bonus -> block), GOLD separation, error refund, and admin controls', () => {
    const store = new SaasStore({ disableDisk: true });
    const day1 = Date.UTC(2026, 5, 20, 10, 0, 0);
    const day2 = Date.UTC(2026, 5, 20, 23, 0, 1); // Next day in Africa/Algiers

    const adminClaim = store.claimFirstAdmin({
      email: 'quota.admin@novexia.test',
      fullName: 'Quota Admin',
      password: 'AdminPassword!123',
    });
    assert.ok('user' in adminClaim);
    const admin = adminClaim.user;

    const reg = store.registerUser({
      fullName: 'Quota Trader',
      email: 'trader.quota@novexia.test',
      password: 'StrongPassword#2026',
      nowMs: day1,
    });
    assert.ok('user' in reg);
    const uid = reg.user.id;

    // 1. Give client 100 GOLD coins — MUST NOT convert into attempts!
    const goldSend = store.adminAdjustClientGold(
      admin,
      { userId: uid, mode: 'ADD', amount: 100, description: 'Separate wallet test', idempotencyKey: 'q-gold-100' },
      day1,
    );
    assert.equal(goldSend.ok, true);
    assert.equal(store.getSignalCredits(uid, day1).available, 100);
    assert.equal(store.getDailyQuota(uid, day1).totalRemaining, 10);

    // 2. Consume 10 free attempts; verify GOLD coins untouched
    for (let i = 0; i < 10; i++) {
      const r = store.reserveSignalCreditForGeneration(uid, day1 + i);
      assert.equal(r.allowed, true);
      assert.equal(r.source, 'DAILY_FREE');
      store.releaseSignalGenerationLock(uid, r.reservationId, false);
    }
    assert.equal(store.getDailyQuota(uid, day1).freeRemaining, 0);
    assert.equal(store.getDailyQuota(uid, day1).totalRemaining, 0);
    assert.equal(store.getSignalCredits(uid, day1).available, 100);

    // 3. With 0 attempts left and 100 GOLD coins, signal generation MUST STILL BE BLOCKED
    const blocked = store.reserveSignalCreditForGeneration(uid, day1 + 50);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'NO_CREDITS');
    assert.equal(store.getSignalCredits(uid, day1).available, 100);

    // 4. Admin adds 3 bonus attempts, removes 1 (leaving 2), rejects removing more than available
    const addBonus = store.adminAdjustClientBonusAttempts(admin, uid, 'ADD', 3, 'Support bonus', day1 + 100);
    assert.equal(addBonus.ok, true);
    assert.equal(addBonus.quota?.bonusAttempts, 3);
    assert.equal(addBonus.quota?.totalRemaining, 3);

    const remOver = store.adminAdjustClientBonusAttempts(admin, uid, 'REMOVE', 5, 'Too many', day1 + 110);
    assert.equal(remOver.ok, false);
    assert.equal(remOver.error, 'INSUFFICIENT_BONUS');
    assert.equal(store.getDailyQuota(uid, day1 + 110).bonusAttempts, 3);

    const remOk = store.adminAdjustClientBonusAttempts(admin, uid, 'REMOVE', 1, 'Correction', day1 + 120);
    assert.equal(remOk.ok, true);
    assert.equal(remOk.quota?.bonusAttempts, 2);

    // 5. Consume bonus attempt, test refund on failure
    const bFail = store.reserveSignalCreditForGeneration(uid, day1 + 130);
    assert.equal(bFail.allowed, true);
    assert.equal(bFail.source, 'BONUS_ATTEMPT');
    store.releaseSignalGenerationLock(uid, bFail.reservationId, true); // Failed signal -> refunded!
    assert.equal(store.getDailyQuota(uid, day1 + 130).bonusAttempts, 2);

    const bOk = store.reserveSignalCreditForGeneration(uid, day1 + 140);
    assert.equal(bOk.allowed, true);
    assert.equal(bOk.source, 'BONUS_ATTEMPT');
    store.releaseSignalGenerationLock(uid, bOk.reservationId, false); // Success -> consumed!
    assert.equal(store.getDailyQuota(uid, day1 + 140).bonusAttempts, 1);

    // 6. Admin resets daily counter -> freeRemaining back to 10, adsUsedToday back to 0, bonusAttempts preserved
    const resetRes = store.adminResetClientDailyQuota(admin, uid, day1 + 200);
    assert.ok(resetRes);
    assert.equal(resetRes.freeRemaining, 10);
    assert.equal(resetRes.adsUsedToday, 0);
    assert.equal(resetRes.bonusAttempts, 1);
    assert.equal(resetRes.totalRemaining, 11);

    // 7. Admin grants & revokes unlimited access
    const grantRes = store.adminSetClientUnlimitedAccess(admin, uid, true, day1 + 250);
    assert.ok(grantRes);
    assert.equal(grantRes.isUnlimited, true);
    assert.equal(grantRes.unlimitedGrantedByAdmin, true);

    const unlimRun = store.reserveSignalCreditForGeneration(uid, day1 + 260);
    assert.equal(unlimRun.allowed, true);
    assert.equal(unlimRun.consumed, false);
    assert.equal(unlimRun.source, 'UNLIMITED_GRANT');
    store.releaseSignalGenerationLock(uid, unlimRun.reservationId, false);

    const revokeRes = store.adminSetClientUnlimitedAccess(admin, uid, false, day1 + 270);
    assert.ok(revokeRes);
    assert.equal(revokeRes.isUnlimited, false);
    assert.equal(revokeRes.unlimitedGrantedByAdmin, false);

    // 8. Next Africa/Algiers day auto-resets free attempts and preserves bonus + GOLD
    const nextRun = store.reserveSignalCreditForGeneration(uid, day1 + 300);
    assert.equal(nextRun.allowed, true);
    store.releaseSignalGenerationLock(uid, nextRun.reservationId, false);
    assert.equal(store.getDailyQuota(uid, day1 + 300).freeRemaining, 9);

    const afterMidnight = store.getDailyQuota(uid, day2);
    assert.equal(afterMidnight.dailyDateAlgiers, '2026-06-21');
    assert.equal(afterMidnight.freeRemaining, 10);
    assert.equal(afterMidnight.bonusAttempts, 1);
    assert.equal(store.getSignalCredits(uid, day2).available, 100);

    // 9. Notifications and audit logs recorded
    const notifs = store.listNotifications(uid);
    assert.ok(notifs.some((n) => n.kind === 'QUOTA_UPDATED'));
    const audits = store.adminListAuditLogs(30).map((l) => l.action);
    assert.ok(audits.includes('QUOTA_BONUS_ADDED'));
    assert.ok(audits.includes('QUOTA_BONUS_REMOVED'));
    assert.ok(audits.includes('QUOTA_DAILY_RESET'));
    assert.ok(audits.includes('QUOTA_UNLIMITED_GRANTED'));
    assert.ok(audits.includes('QUOTA_UNLIMITED_REVOKED'));
  });

  it('enforces RBAC (401 unauth, 403 client, 200 admin) on /api/saas/quota and /api/saas/admin/client-quotas*', async () => {
    process.env.NOVEXIA_DISABLE_DISK_STORE = '1';
    const server = await startTestServer();
    try {
      // Unauthenticated -> 401
      assert.equal((await fetch(`${server.baseUrl}/api/saas/quota`)).status, 401);
      assert.equal((await fetch(`${server.baseUrl}/api/saas/admin/client-quotas`)).status, 401);
      assert.equal(
        (await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/usr_fake/bonus/add`, { method: 'POST' })).status,
        401,
      );
      assert.equal(
        (await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/usr_fake/bonus/remove`, { method: 'POST' })).status,
        401,
      );
      assert.equal(
        (await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/usr_fake/reset`, { method: 'POST' })).status,
        401,
      );
      assert.equal(
        (await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/usr_fake/unlimited`, { method: 'POST' })).status,
        401,
      );

      // Client registers -> 200 on own /quota, 403 on all admin quota endpoints
      const regRes = await fetch(`${server.baseUrl}/api/saas/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Quota RBAC Client',
          email: `quota-rbac-${Date.now()}@novexia.test`,
          password: 'StrongPassword#2026',
          confirmPassword: 'StrongPassword#2026',
        }),
      });
      assert.equal(regRes.status, 201);
      const regJson = (await regRes.json()) as { token: string; user: { id: string } };
      const clientHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${regJson.token}` };

      const myQuotaRes = await fetch(`${server.baseUrl}/api/saas/quota`, { headers: clientHdr });
      assert.equal(myQuotaRes.status, 200);
      const myQuota = (await myQuotaRes.json()) as { quota: { freeLimit: number; freeRemaining: number; timezone: string } };
      assert.equal(myQuota.quota.freeLimit, 10);
      assert.equal(myQuota.quota.freeRemaining, 10);
      assert.equal(myQuota.quota.timezone, 'Africa/Algiers');

      assert.equal((await fetch(`${server.baseUrl}/api/saas/admin/client-quotas`, { headers: clientHdr })).status, 403);
      assert.equal(
        (
          await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/${regJson.user.id}/bonus/add`, {
            method: 'POST',
            headers: clientHdr,
            body: JSON.stringify({ amount: 5 }),
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/${regJson.user.id}/reset`, {
            method: 'POST',
            headers: clientHdr,
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/${regJson.user.id}/unlimited`, {
            method: 'POST',
            headers: clientHdr,
            body: JSON.stringify({ enabled: true }),
          })
        ).status,
        403,
      );

      // Admin token
      let adminToken = '';
      if (!saasStore.hasAdminAccount()) {
        const claim = await fetch(`${server.baseUrl}/api/saas/admin/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Quota RBAC Admin',
            email: `quota-admin-${Date.now()}@novexia.test`,
            password: 'AdminPassword!123',
            confirmPassword: 'AdminPassword!123',
          }),
        });
        assert.equal(claim.status, 201);
        adminToken = ((await claim.json()) as { token: string }).token;
      } else {
        const adm = saasStore.grantOrEnsureEnvAdmin(`quota-admin-${Date.now()}@novexia.test`, 'AdminPassword!123');
        adminToken = saasStore.createSession(adm.id, 'test');
      }
      const admHdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

      const listRes = await fetch(`${server.baseUrl}/api/saas/admin/client-quotas`, { headers: admHdr });
      assert.equal(listRes.status, 200);

      const addRes = await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/${regJson.user.id}/bonus/add`, {
        method: 'POST',
        headers: admHdr,
        body: JSON.stringify({ amount: 4, note: 'HTTP test' }),
      });
      assert.equal(addRes.status, 200);
      assert.equal(((await addRes.json()) as { client: { bonusAttempts: number } }).client.bonusAttempts, 4);

      const remRes = await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/${regJson.user.id}/bonus/remove`, {
        method: 'POST',
        headers: admHdr,
        body: JSON.stringify({ amount: 1 }),
      });
      assert.equal(remRes.status, 200);
      assert.equal(((await remRes.json()) as { client: { bonusAttempts: number } }).client.bonusAttempts, 3);

      const rstRes = await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/${regJson.user.id}/reset`, {
        method: 'POST',
        headers: admHdr,
      });
      assert.equal(rstRes.status, 200);

      const unlRes = await fetch(`${server.baseUrl}/api/saas/admin/client-quotas/${regJson.user.id}/unlimited`, {
        method: 'POST',
        headers: admHdr,
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(unlRes.status, 200);
      assert.equal(((await unlRes.json()) as { client: { isUnlimited: boolean } }).client.isUnlimited, true);
    } finally {
      await server.close();
    }
  });
});
