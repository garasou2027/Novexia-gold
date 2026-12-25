import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import { createSaasRouter } from './routes.ts';
import { SaasStore, saasStore } from './store.ts';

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

describe('Admin GOLD Coins Management (CLIENT GOLD MANAGEMENT)', () => {
  it('supports unlimited admin coins, bonus/deduction ledger, idempotency, 10/day ad cap isolation, AD-FREE safety, and PII redaction', () => {
    const store = new SaasStore({ disableDisk: true });
    const t0 = Date.UTC(2026, 7, 1, 12, 0, 0);

    const adminClaim = store.claimFirstAdmin({
      email: 'admin.gold@novexia.test',
      fullName: 'Gold Admin',
      password: 'AdminPassword!123',
    });
    assert.ok('user' in adminClaim);
    const admin = adminClaim.user;

    const c1 = store.registerUser({
      fullName: 'Alice Gold',
      email: 'alice.gold@novexia.test',
      password: 'StrongPassword#2026',
      nowMs: t0,
    });
    const c2 = store.registerUser({
      fullName: 'Bob Lifetime',
      email: 'bob.adfree@novexia.test',
      password: 'StrongPassword#2026',
      nowMs: t0,
    });
    assert.ok('user' in c1 && 'user' in c2);

    // 1. Admin has unlimited GOLD coins and reservation never consumes
    const adminCreds = store.getSignalCredits(admin.id, t0);
    assert.equal(adminCreds.isUnlimited, true);
    const adminResv = store.reserveSignalCreditForGeneration(admin.id, t0);
    assert.equal(adminResv.allowed, true);
    assert.equal(adminResv.consumed, false);
    assert.equal(adminResv.isUnlimited, true);

    // 2. Search clients excludes admin accounts
    const allClients = store.listClientsForGoldManagement('', t0);
    assert.equal(allClients.length, 2);
    assert.ok(allClients.every((c) => c.email !== admin.email));
    const filtered = store.listClientsForGoldManagement('alice', t0);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].bonusBalance, 0);

    // 3. Cannot modify admin account via adminAdjustClientGold
    const targetAdmin = store.adminAdjustClientGold(
      admin,
      { userId: admin.id, mode: 'ADD', amount: 100, idempotencyKey: 'adm-self-1' },
      t0,
    );
    assert.equal(targetAdmin.ok, false);
    assert.equal(targetAdmin.error, 'FORBIDDEN_TARGET');

    // 4. Send GOLD coins (ADMIN_BONUS) does NOT count toward 10/day rewarded-ad cap
    const send1 = store.adminAdjustClientGold(
      admin,
      {
        userId: c1.user.id,
        mode: 'ADD',
        amount: 50,
        description: 'Welcome VIP bonus',
        idempotencyKey: 'bonus-alice-50',
      },
      t0 + 1000,
    );
    assert.equal(send1.ok, true);
    assert.equal(send1.duplicate, false);
    assert.equal(send1.client?.bonusBalance, 50);
    assert.equal(send1.client?.dailyRewardsEarned, 0); // NOT counted against 10/day ad cap
    assert.equal(send1.client?.dailyRewardsLimit, 10);
    assert.equal(send1.credits?.adsWatched, 0);
    assert.equal(send1.credits?.totalAvailableToday, 10); // 10 daily free attempts (GOLD kept separate!)
    assert.equal(send1.transaction?.type, 'ADMIN_BONUS');
    assert.equal(send1.transaction?.amount, 50);
    assert.equal(send1.transaction?.balanceBefore, 0);
    assert.equal(send1.transaction?.balanceAfter, 50);
    assert.equal(send1.transaction?.adminEmail, admin.email);
    assert.equal(send1.transaction?.description, 'Welcome VIP bonus');

    // 5. Idempotency key prevents duplicate credits on retry / double-click
    const sendDup = store.adminAdjustClientGold(
      admin,
      {
        userId: c1.user.id,
        mode: 'ADD',
        amount: 50,
        description: 'Welcome VIP bonus',
        idempotencyKey: 'bonus-alice-50',
      },
      t0 + 1500,
    );
    assert.equal(sendDup.ok, true);
    assert.equal(sendDup.duplicate, true);
    assert.equal(sendDup.client?.bonusBalance, 50);

    // 6. Client receives GOLD_COINS_UPDATED notification
    const aliceNotifs = store.listNotifications(c1.user.id);
    assert.ok(aliceNotifs.some((n) => n.kind === 'GOLD_COINS_UPDATED'));

    // 7. Rewarded ad SSV also logs REWARDED_AD in goldTransactions and respects 10/day cap
    for (let i = 1; i <= 10; i++) {
      const ssv = store.creditRewardFromVerifiedSsv(
        {
          transactionId: `ssv_gold_tx_${i}`,
          userId: c1.user.id,
          adUnitId: 'ca-app-pub-3940256099942544/5224354917',
          network: 'AdMob',
          rewardItem: 'signal_credit',
        },
        t0 + 2000 + i,
      );
      assert.equal(ssv.status, 'CREDITED');
    }
    const ssvCap = store.creditRewardFromVerifiedSsv(
      {
        transactionId: 'ssv_gold_tx_11',
        userId: c1.user.id,
        adUnitId: 'ca-app-pub-3940256099942544/5224354917',
        network: 'AdMob',
        rewardItem: 'signal_credit',
      },
      t0 + 3000,
    );
    assert.equal(ssvCap.status, 'REJECTED_CAP');
    assert.equal(store.getSignalCredits(c1.user.id, t0 + 3000).available, 50); // GOLD remains 50 (SSV goes to bonusAttempts!)
    assert.equal(store.getDailyQuota(c1.user.id, t0 + 3000).bonusAttempts, 10);

    // 8. Admin can still send unlimited bonus GOLD even after client hits 10/day ad cap
    const sendAfterCap = store.adminAdjustClientGold(
      admin,
      {
        userId: c1.user.id,
        mode: 'ADD',
        amount: 25,
        description: 'Post-cap bonus',
        idempotencyKey: 'bonus-alice-25',
      },
      t0 + 4000,
    );
    assert.equal(sendAfterCap.ok, true);
    assert.equal(sendAfterCap.client?.bonusBalance, 75);
    assert.equal(sendAfterCap.client?.dailyRewardsEarned, 10);

    // 9. Deduct rejects insufficient balance & prevents negative balance
    const overDeduct = store.adminAdjustClientGold(
      admin,
      { userId: c1.user.id, mode: 'DEDUCT', amount: 100, idempotencyKey: 'deduct-over' },
      t0 + 5000,
    );
    assert.equal(overDeduct.ok, false);
    assert.equal(overDeduct.error, 'INSUFFICIENT_BALANCE');
    assert.equal(store.getSignalCredits(c1.user.id, t0 + 5000).available, 75);

    const deduct = store.adminAdjustClientGold(
      admin,
      {
        userId: c1.user.id,
        mode: 'DEDUCT',
        amount: 15,
        description: 'Manual adjustment',
        idempotencyKey: 'deduct-alice-15',
      },
      t0 + 6000,
    );
    assert.equal(deduct.ok, true);
    assert.equal(deduct.client?.bonusBalance, 60);
    assert.equal(deduct.transaction?.type, 'ADMIN_DEDUCTION');
    assert.equal(deduct.transaction?.amount, -15);
    assert.equal(deduct.transaction?.balanceBefore, 75);
    assert.equal(deduct.transaction?.balanceAfter, 60);

    // 10. Invalid amounts rejected
    for (const bad of [0, -5, 1.5, Number.NaN]) {
      const r = store.adminAdjustClientGold(admin, { userId: c1.user.id, mode: 'ADD', amount: bad }, t0 + 6500);
      assert.equal(r.ok, false);
      assert.equal(r.error, 'INVALID_AMOUNT');
    }

    // 11. AD-FREE ($15 lifetime) client keeps AD-FREE status while receiving bonus GOLD
    store.adminUpdateSubscription(admin, c2.user.id, { action: 'GRANT_AD_FREE' }, t0 + 7000);
    const bobBonus = store.adminAdjustClientGold(
      admin,
      { userId: c2.user.id, mode: 'ADD', amount: 10, description: 'Loyalty gift', idempotencyKey: 'bob-gift-10' },
      t0 + 7500,
    );
    assert.equal(bobBonus.ok, true);
    assert.equal(store.getSubscription(c2.user.id, t0 + 7000).isPremiumActive, true);
    assert.equal(bobBonus.client?.bonusBalance, 10);
    assert.equal(bobBonus.credits?.totalAvailableToday, 10); // 10 daily free attempts (GOLD kept separate!)
    assert.equal(store.getSubscription(c2.user.id, t0 + 7500).status, 'PREMIUM');

    // 12. Summary & audit logs
    const summary = store.getAdminGoldSummary(t0 + 8000);
    assert.equal(summary.adminUnlimited, true);
    assert.equal(summary.totalClients, 2);
    assert.equal(summary.totalClientGoldBalance, 70); // 60 + 10
    assert.equal(summary.totalAdminGranted, 85); // 50 + 25 + 10
    assert.equal(summary.totalAdminDeducted, 15);
    assert.equal(summary.totalRewardedAds, 10);

    const auditActions = store.adminListAuditLogs(30).map((l) => l.action);
    assert.ok(auditActions.includes('ADMIN_GOLD_BONUS'));
    assert.ok(auditActions.includes('ADMIN_GOLD_DEDUCTION'));

    // 13. Transaction ledger filters
    const aliceBonuses = store.listGoldTransactions({ userId: c1.user.id, type: 'ADMIN_BONUS' });
    assert.equal(aliceBonuses.length, 2);
    const aliceDeductions = store.listGoldTransactions({ userId: c1.user.id, type: 'ADMIN_DEDUCTION' });
    assert.equal(aliceDeductions.length, 1);
    const aliceAds = store.listGoldTransactions({ userId: c1.user.id, type: 'REWARDED_AD' });
    assert.equal(aliceAds.length, 10);

    // 14. Deleting a user redacts PII on goldTransactions
    const del = store.deleteUserAccount(c1.user.id, 'GDPR test', t0 + 9000);
    assert.equal(del.ok, true);
    const redactedTxs = store.listGoldTransactions({ type: 'ADMIN_BONUS', limit: 50 });
    assert.ok(redactedTxs.some((t) => t.email.includes('@redacted.invalid') && t.username === 'Deleted account'));
    assert.ok(redactedTxs.every((t) => t.email !== 'alice.gold@novexia.test'));
  });

  it('enforces strict admin-only RBAC (401 unauth, 403 client, 200 admin) on /api/saas/admin/client-gold & /gold-transactions routes', async () => {
    process.env.NOVEXIA_DISABLE_DISK_STORE = '1';
    const server = await startTestServer();
    try {
      // Unauthenticated -> 401
      assert.equal((await fetch(`${server.baseUrl}/api/saas/admin/client-gold`)).status, 401);
      assert.equal((await fetch(`${server.baseUrl}/api/saas/admin/gold-transactions`)).status, 401);
      assert.equal(
        (await fetch(`${server.baseUrl}/api/saas/admin/client-gold/usr_fake/send`, { method: 'POST' })).status,
        401,
      );
      assert.equal(
        (await fetch(`${server.baseUrl}/api/saas/admin/client-gold/usr_fake/deduct`, { method: 'POST' })).status,
        401,
      );

      // Regular client -> 403 on all admin gold endpoints
      const clientEmail = `gold-rbac-${Date.now()}@novexia.test`;
      const regRes = await fetch(`${server.baseUrl}/api/saas/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Gold Client',
          email: clientEmail,
          password: 'StrongPassword#2026',
          confirmPassword: 'StrongPassword#2026',
        }),
      });
      assert.equal(regRes.status, 201);
      const regJson = (await regRes.json()) as { token: string; user: { id: string } };

      assert.equal(
        (
          await fetch(`${server.baseUrl}/api/saas/admin/client-gold`, {
            headers: { Authorization: `Bearer ${regJson.token}` },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${server.baseUrl}/api/saas/admin/client-gold/${regJson.user.id}/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regJson.token}` },
            body: JSON.stringify({ amount: 9999 }),
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${server.baseUrl}/api/saas/admin/client-gold/${regJson.user.id}/deduct`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regJson.token}` },
            body: JSON.stringify({ amount: 1 }),
          })
        ).status,
        403,
      );

      // Ensure admin token
      let adminToken = '';
      if (!saasStore.hasAdminAccount()) {
        const claim = await fetch(`${server.baseUrl}/api/saas/admin/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Gold RBAC Admin',
            email: `gold-admin-${Date.now()}@novexia.test`,
            password: 'AdminPassword!123',
            confirmPassword: 'AdminPassword!123',
          }),
        });
        assert.equal(claim.status, 201);
        adminToken = ((await claim.json()) as { token: string }).token;
      } else {
        const adm = saasStore.grantOrEnsureEnvAdmin(`gold-admin-${Date.now()}@novexia.test`, 'AdminPassword!123');
        adminToken = saasStore.createSession(adm.id, 'test');
      }

      // Admin sends GOLD coins -> 200
      const sendRes = await fetch(`${server.baseUrl}/api/saas/admin/client-gold/${regJson.user.id}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ amount: 20, description: 'HTTP test bonus', idempotencyKey: `http-send-${Date.now()}` }),
      });
      assert.equal(sendRes.status, 200);
      const sendJson = (await sendRes.json()) as { ok: boolean; client: { bonusBalance: number } };
      assert.equal(sendJson.ok, true);
      assert.equal(sendJson.client.bonusBalance, 20);

      // Client reads own balance & goldTransactions via /rewards/credits -> 200
      const credRes = await fetch(`${server.baseUrl}/api/saas/rewards/credits`, {
        headers: { Authorization: `Bearer ${regJson.token}` },
      });
      assert.equal(credRes.status, 200);
      const credJson = (await credRes.json()) as {
        credits: { available: number; totalAvailableToday: number };
        goldTransactions: Array<{ type: string; amount: number; description: string }>;
      };
      assert.equal(credJson.credits.available, 20);
      assert.equal(credJson.credits.totalAvailableToday, 10); // 10 daily free attempts (GOLD kept separate!)
      assert.equal(credJson.goldTransactions.length, 1);
      assert.equal(credJson.goldTransactions[0].type, 'ADMIN_BONUS');
      assert.equal(credJson.goldTransactions[0].amount, 20);
      assert.equal(credJson.goldTransactions[0].description, 'HTTP test bonus');

      // Admin deducts GOLD coins -> 200
      const dedRes = await fetch(`${server.baseUrl}/api/saas/admin/client-gold/${regJson.user.id}/deduct`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ amount: 5, description: 'HTTP test deduct', idempotencyKey: `http-ded-${Date.now()}` }),
      });
      assert.equal(dedRes.status, 200);
      const dedJson = (await dedRes.json()) as { ok: boolean; client: { bonusBalance: number } };
      assert.equal(dedJson.client.bonusBalance, 15);

      // Admin reads /admin/gold-transactions -> 200
      const txRes = await fetch(
        `${server.baseUrl}/api/saas/admin/gold-transactions?userId=${encodeURIComponent(regJson.user.id)}`,
        { headers: { Authorization: `Bearer ${adminToken}` } },
      );
      assert.equal(txRes.status, 200);
      const txJson = (await txRes.json()) as { transactions: Array<{ type: string; amount: number }> };
      assert.equal(txJson.transactions.length, 2);
      assert.equal(txJson.transactions[0].type, 'ADMIN_DEDUCTION');
      assert.equal(txJson.transactions[0].amount, -5);
      assert.equal(txJson.transactions[1].type, 'ADMIN_BONUS');
      assert.equal(txJson.transactions[1].amount, 20);
    } finally {
      await server.close();
    }
  });
});
