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

describe('Admin manual client ad removal (MANAGE CLIENT ADS)', () => {
  it('persists manual disable/restore, preserves $15 lifetime AD-FREE & 10/day reward cap, logs audit trail, and blocks SSV while disabled', () => {
    const store = new SaasStore({ disableDisk: true });
    const t0 = Date.UTC(2026, 6, 15, 10, 0, 0);

    const adminClaim = store.claimFirstAdmin({
      email: 'admin.ads@novexia.test',
      fullName: 'Lead Admin',
      password: 'AdminPassword!123',
    });
    assert.ok('user' in adminClaim);
    const admin = adminClaim.user;

    const c1 = store.registerUser({
      fullName: 'Alice Gold',
      email: 'alice@novexia.test',
      password: 'StrongPassword#2026',
      nowMs: t0,
    });
    const c2 = store.registerUser({
      fullName: 'Bob Silver',
      email: 'bob@novexia.test',
      password: 'StrongPassword#2026',
      nowMs: t0,
    });
    assert.ok('user' in c1 && 'user' in c2);

    // Searchable list contains only registered clients (not admin)
    const allClients = store.listClientsForAdsManagement('', t0);
    assert.equal(allClients.length, 2);
    assert.ok(allClients.every((c) => c.email !== admin.email));

    const filtered = store.listClientsForAdsManagement('alice', t0);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].username, 'Alice Gold');
    assert.equal(filtered[0].adStatus, 'ADS_ACTIVE');
    assert.equal(filtered[0].adminAdsDisabled, false);
    assert.equal(filtered[0].adsEnabled, true);

    // Disable ads for Alice without requiring any payment
    const disabled = store.setClientAdsDisabled(admin, c1.user.id, true, t0 + 1000);
    assert.ok(disabled);
    assert.equal(disabled.adStatus, 'ADS_DISABLED');
    assert.equal(disabled.adminAdsDisabled, true);
    assert.equal(disabled.adsEnabled, false);
    assert.equal(disabled.isAdFreeLifetime, false); // NOT converted to $15 lifetime AD-FREE
    assert.equal(disabled.modifiedByEmail, admin.email);
    assert.ok(disabled.lastModifiedUtc);

    // Subscription & SignalCredits reflect override immediately
    const aliceSub = store.getSubscription(c1.user.id, t0 + 1000);
    assert.equal(aliceSub.adminAdsDisabled, true);
    assert.equal(aliceSub.adsEnabled, false);
    assert.equal(aliceSub.isAdFreeLifetime, false);
    assert.equal(aliceSub.status, 'FREE');

    const aliceCreds = store.getSignalCredits(c1.user.id, t0 + 1000);
    assert.equal(aliceCreds.adminAdsDisabled, true);
    assert.equal(aliceCreds.adsEnabled, false);
    assert.equal(aliceCreds.dailyFreeAvailable, 10); // 10 daily free attempts intact (Africa/Algiers)
    assert.equal(aliceCreds.dailyRewardsLimit, 10); // 10/day reward cap untouched

    // Rewarded AdMob SSV is blocked while adminAdsDisabled === true
    const blockedSsv = store.creditRewardFromVerifiedSsv(
      {
        transactionId: 'ssv_admin_disabled_1',
        userId: c1.user.id,
        adUnitId: 'ca-app-pub-3940256099942544/5224354917',
        network: 'AdMob',
        rewardItem: 'signal_credit',
      },
      t0 + 2000,
    );
    assert.equal(blockedSsv.status, 'REJECTED');
    assert.equal(blockedSsv.reason, 'ADMIN_ADS_DISABLED');
    assert.equal(blockedSsv.event.rewardAmount, 0);

    // Restore ads for Alice -> normal ad & rewarded-ad system resumes
    const restored = store.setClientAdsDisabled(admin, c1.user.id, false, t0 + 3000);
    assert.ok(restored);
    assert.equal(restored.adStatus, 'ADS_ACTIVE');
    assert.equal(restored.adminAdsDisabled, false);
    assert.equal(restored.adsEnabled, true);
    assert.equal(restored.modifiedByEmail, admin.email);

    const allowedSsv = store.creditRewardFromVerifiedSsv(
      {
        transactionId: 'ssv_admin_restored_1',
        userId: c1.user.id,
        adUnitId: 'ca-app-pub-3940256099942544/5224354917',
        network: 'AdMob',
        rewardItem: 'signal_credit',
      },
      t0 + 4000,
    );
    assert.equal(allowedSsv.status, 'CREDITED');
    assert.equal(allowedSsv.event.rewardAmount, 1);

    // Paid $15 lifetime AD-FREE purchase MUST remain untouched if admin disables then restores manual override
    store.adminUpdateSubscription(admin, c2.user.id, { action: 'GRANT_AD_FREE' }, t0 + 5000);
    const bobDisabled = store.setClientAdsDisabled(admin, c2.user.id, true, t0 + 6000);
    assert.equal(bobDisabled?.isAdFreeLifetime, true);
    assert.equal(bobDisabled?.adStatus, 'ADS_DISABLED');

    const bobRestored = store.setClientAdsDisabled(admin, c2.user.id, false, t0 + 7000);
    assert.equal(bobRestored?.adminAdsDisabled, false);
    assert.equal(bobRestored?.isAdFreeLifetime, true);
    assert.equal(bobRestored?.adsEnabled, false); // Paid AD-FREE lifetime still protects user
    assert.equal(bobRestored?.adStatus, 'ADS_DISABLED');

    // Cannot target an admin account via client-ads endpoint
    assert.equal(store.setClientAdsDisabled(admin, admin.id, true, t0 + 8000), null);

    // Immutable audit log recorded every manual ad mutation
    const logs = store.adminListAuditLogs(20);
    const adLogs = logs.filter((l) => l.targetType === 'client_ads');
    assert.equal(adLogs.length, 4);
    assert.ok(adLogs.some((l) => l.action === 'CLIENT_ADS_DISABLED' && l.targetId === c1.user.id));
    assert.ok(adLogs.some((l) => l.action === 'CLIENT_ADS_RESTORED' && l.targetId === c1.user.id));

    // Client received real-time ADS_STATUS_UPDATED notification
    const aliceNotifs = store.listNotifications(c1.user.id);
    assert.ok(aliceNotifs.some((n) => n.kind === 'ADS_STATUS_UPDATED'));
  });

  it('enforces strict admin-only RBAC (401 unauth, 403 client, 200 admin) on /api/saas/admin/client-ads routes', async () => {
    // Ensure clean in-memory store state for HTTP test
    process.env.NOVEXIA_DISABLE_DISK_STORE = '1';
    const server = await startTestServer();
    try {
      // Unauthenticated requests -> 401
      const unauthList = await fetch(`${server.baseUrl}/api/saas/admin/client-ads`);
      assert.equal(unauthList.status, 401);

      const unauthDisable = await fetch(`${server.baseUrl}/api/saas/admin/client-ads/usr_fake/disable`, {
        method: 'POST',
      });
      assert.equal(unauthDisable.status, 401);

      // Register regular client and try to access or self-disable -> 403
      const clientEmail = `rbac-client-${Date.now()}@novexia.test`;
      const regRes = await fetch(`${server.baseUrl}/api/saas/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Regular Client',
          email: clientEmail,
          password: 'StrongPassword#2026',
          confirmPassword: 'StrongPassword#2026',
        }),
      });
      assert.equal(regRes.status, 201);
      const regJson = (await regRes.json()) as { token: string; user: { id: string } };

      const clientList = await fetch(`${server.baseUrl}/api/saas/admin/client-ads`, {
        headers: { Authorization: `Bearer ${regJson.token}` },
      });
      assert.equal(clientList.status, 403);

      const selfDisable = await fetch(`${server.baseUrl}/api/saas/admin/client-ads/${regJson.user.id}/disable`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${regJson.token}` },
      });
      assert.equal(selfDisable.status, 403);

      const selfRestore = await fetch(`${server.baseUrl}/api/saas/admin/client-ads/${regJson.user.id}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${regJson.token}` },
      });
      assert.equal(selfRestore.status, 403);

      // Grant admin session directly if needed in shared singleton store
      let adminToken = '';
      if (!saasStore.hasAdminAccount()) {
        const claim = await fetch(`${server.baseUrl}/api/saas/admin/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'RBAC Admin',
            email: `rbac-admin-${Date.now()}@novexia.test`,
            password: 'AdminPassword!123',
            confirmPassword: 'AdminPassword!123',
          }),
        });
        assert.equal(claim.status, 201);
        adminToken = ((await claim.json()) as { token: string }).token;
      } else {
        const adm = saasStore.grantOrEnsureEnvAdmin(`rbac-admin-${Date.now()}@novexia.test`, 'AdminPassword!123');
        adminToken = saasStore.createSession(adm.id, 'test');
      }

      const adminList = await fetch(`${server.baseUrl}/api/saas/admin/client-ads?search=${encodeURIComponent(clientEmail)}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminList.status, 200);
      const listJson = (await adminList.json()) as {
        clients: Array<{ userId: string; adStatus: string; adminAdsDisabled: boolean }>;
      };
      assert.equal(listJson.clients.length, 1);
      assert.equal(listJson.clients[0].adStatus, 'ADS_ACTIVE');

      const adminDisable = await fetch(`${server.baseUrl}/api/saas/admin/client-ads/${regJson.user.id}/disable`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminDisable.status, 200);
      const disJson = (await adminDisable.json()) as {
        ok: boolean;
        client: { adStatus: string; adminAdsDisabled: boolean; adsEnabled: boolean };
      };
      assert.equal(disJson.ok, true);
      assert.equal(disJson.client.adStatus, 'ADS_DISABLED');
      assert.equal(disJson.client.adminAdsDisabled, true);
      assert.equal(disJson.client.adsEnabled, false);

      const adminRestore = await fetch(`${server.baseUrl}/api/saas/admin/client-ads/${regJson.user.id}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminRestore.status, 200);
      const resJson = (await adminRestore.json()) as {
        ok: boolean;
        client: { adStatus: string; adminAdsDisabled: boolean; adsEnabled: boolean };
      };
      assert.equal(resJson.ok, true);
      assert.equal(resJson.client.adStatus, 'ADS_ACTIVE');
      assert.equal(resJson.client.adminAdsDisabled, false);
      assert.equal(resJson.client.adsEnabled, true);
    } finally {
      await server.close();
    }
  });
});
