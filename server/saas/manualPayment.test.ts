import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SaasStore } from './store.ts';
import { SUBSCRIPTION_DURATION_MS } from '../../src/saas/types.ts';

const VALID_TRC20_ADDR = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const VALID_TRC20_TX_1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const VALID_TRC20_TX_2 = 'b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1';
const VALID_TRC20_TX_3 = 'c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2';

function makeStoreWithAdminAndClient() {
  const store = new SaasStore({ disableDisk: true });
  const claim = store.claimFirstAdmin({
    email: 'admin@novexia.test',
    fullName: 'Admin Novexia',
    password: 'StrongAdminPassword!123',
  });
  assert.ok('user' in claim);
  const reg = store.registerUser({
    email: 'client@novexia.test',
    fullName: 'Client Test',
    password: 'StrongClientPassword!123',
  });
  assert.ok('user' in reg);
  return { store, admin: claim.user, client: reg.user };
}

describe('Manual payment proof system & notifications', () => {
  it('refuses submission when wallet is not configured for selected network', () => {
    const { store, client } = makeStoreWithAdminAndClient();
    const res = store.createManualPaymentRequest({
      userId: client.id,
      network: 'TRC20',
      txId: VALID_TRC20_TX_1,
    });
    assert.deepEqual(res, { error: 'NETWORK_UNAVAILABLE' });
    assert.equal(store.getPendingManualRequestCount(), 0);
  });

  it('records PENDING_VALIDATION without auto-activating and notifies client + admin', () => {
    const { store, admin, client } = makeStoreWithAdminAndClient();
    store.updateWallet('TRC20', { address: VALID_TRC20_ADDR, enabled: true }, admin);

    const t0 = Date.UTC(2026, 5, 1, 12, 0, 0);
    const res = store.createManualPaymentRequest({
      userId: client.id,
      network: 'TRC20',
      txId: VALID_TRC20_TX_1.toUpperCase(),
      nowMs: t0,
    });
    assert.ok('request' in res);
    assert.equal(res.request.status, 'PENDING_VALIDATION');
    assert.equal(res.request.txId, VALID_TRC20_TX_1);
    assert.equal(res.request.amountUsdt, 9);
    assert.ok(res.request.explorerTxUrl.includes(VALID_TRC20_TX_1));
    assert.equal(res.request.chainVerified, false);

    // Must NEVER auto-activate on TXID submission!
    assert.equal(store.hasActivePremium(client.id, t0), false);
    assert.equal(res.subscription.isPremiumActive, false);
    assert.equal(res.subscription.status, 'PENDING_PAYMENT');

    // Pending count & admin stats updated
    assert.equal(store.getPendingManualRequestCount(), 1);
    assert.equal(store.adminGetStats(t0).pendingPayments, 1);

    // Notifications pushed to both client and admin
    const clientNotifs = store.listNotifications(client.id);
    assert.ok(clientNotifs.some((n) => n.kind === 'PAYMENT_RECEIVED' && n.relatedRequestId === res.request.id));
    const adminNotifs = store.listNotifications(admin.id);
    assert.ok(adminNotifs.some((n) => n.kind === 'PAYMENT_REQUEST_SUBMITTED' && n.relatedRequestId === res.request.id));

    // Duplicate pending TXID rejected
    const dup = store.createManualPaymentRequest({
      userId: client.id,
      network: 'TRC20',
      txId: VALID_TRC20_TX_1,
      nowMs: t0 + 1000,
    });
    assert.deepEqual(dup, { error: 'DUPLICATE_PENDING' });
  });

  it('chain check records honest verification status without auto-approving', () => {
    const { store, admin, client } = makeStoreWithAdminAndClient();
    store.updateWallet('TRC20', { address: VALID_TRC20_ADDR, enabled: true }, admin);
    const created = store.createManualPaymentRequest({
      userId: client.id,
      network: 'TRC20',
      txId: VALID_TRC20_TX_1,
    });
    assert.ok('request' in created);

    const checked = store.recordManualRequestChainCheck(created.request.id, {
      status: 'CONFIRMED',
      summary: '9.00 USDT confirmé sur TRON',
      confirmations: 25,
      amountUsdt: 9,
    });
    assert.ok(checked);
    assert.equal(checked.chainVerified, true);
    assert.equal(checked.chainConfirmations, 25);
    assert.equal(checked.status, 'PENDING_VALIDATION');
    assert.equal(store.hasActivePremium(client.id), false);
  });

  it('rejects only with an explanation, never activates, and notifies client', () => {
    const { store, admin, client } = makeStoreWithAdminAndClient();
    store.updateWallet('TRC20', { address: VALID_TRC20_ADDR, enabled: true }, admin);
    const created = store.createManualPaymentRequest({
      userId: client.id,
      network: 'TRC20',
      txId: VALID_TRC20_TX_2,
    });
    assert.ok('request' in created);

    const noReason = store.adminReviewManualRequest(admin, created.request.id, 'REJECT', '  ');
    assert.deepEqual(noReason, { error: 'REASON_REQUIRED' });

    const rejected = store.adminReviewManualRequest(
      admin,
      created.request.id,
      'REJECT',
      'Transaction introuvable sur TronScan',
    );
    assert.ok('request' in rejected);
    assert.equal(rejected.request.status, 'REJECTED');
    assert.equal(rejected.request.rejectionReason, 'Transaction introuvable sur TronScan');
    assert.equal(store.hasActivePremium(client.id), false);
    assert.equal(store.getPendingManualRequestCount(), 0);

    const notifs = store.listNotifications(client.id);
    assert.ok(
      notifs.some(
        (n) =>
          n.kind === 'PAYMENT_REJECTED' &&
          n.message.includes('Transaction introuvable sur TronScan'),
      ),
    );
    const audits = store.adminListAuditLogs();
    assert.ok(audits.some((a) => a.action === 'MANUAL_PAYMENT_REJECTED' && a.targetId === created.request.id));
  });

  it('approves payment, activates 30 days, blocks double-spend, and emits expiry notification', () => {
    const { store, admin, client } = makeStoreWithAdminAndClient();
    store.updateWallet('TRC20', { address: VALID_TRC20_ADDR, enabled: true }, admin);
    const t0 = Date.UTC(2026, 5, 1, 10, 0, 0);
    const created = store.createManualPaymentRequest({
      userId: client.id,
      network: 'TRC20',
      txId: VALID_TRC20_TX_3,
      nowMs: t0,
    });
    assert.ok('request' in created);

    const approved = store.adminReviewManualRequest(admin, created.request.id, 'APPROVE', 'Vérifié sur TronScan', t0);
    assert.ok('request' in approved);
    assert.equal(approved.request.status, 'APPROVED');
    assert.equal(approved.subscription.isPremiumActive, true);
    assert.equal(approved.subscription.startAtMs, t0);
    assert.equal(approved.subscription.expiresAtMs, t0 + SUBSCRIPTION_DURATION_MS);
    assert.ok(approved.request.subscriptionStartAtUtc);
    assert.ok(approved.request.subscriptionExpiresAtUtc);
    assert.equal(store.hasActivePremium(client.id, t0), true);

    const clientNotifs = store.listNotifications(client.id);
    assert.ok(clientNotifs.some((n) => n.kind === 'PAYMENT_APPROVED'));
    assert.ok(clientNotifs.some((n) => n.kind === 'SUBSCRIPTION_ACTIVATED'));
    assert.ok(store.adminListAuditLogs().some((a) => a.action === 'MANUAL_PAYMENT_APPROVED'));

    // Re-approving same request rejected
    const twice = store.adminReviewManualRequest(admin, created.request.id, 'APPROVE', '', t0 + 1000);
    assert.deepEqual(twice, { error: 'ALREADY_PROCESSED' });

    // Reusing approved TXID in a new request rejected (anti-double-spend)
    const reuse = store.createManualPaymentRequest({
      userId: client.id,
      network: 'TRC20',
      txId: VALID_TRC20_TX_3,
      nowMs: t0 + 2000,
    });
    assert.deepEqual(reuse, { error: 'TX_ALREADY_USED' });

    // After 30 days + 1s, subscription expires and emits SUBSCRIPTION_EXPIRED notification
    const afterExpiry = store.getSubscription(client.id, t0 + SUBSCRIPTION_DURATION_MS + 1000);
    assert.equal(afterExpiry.status, 'EXPIRED');
    assert.equal(afterExpiry.isPremiumActive, false);
    assert.ok(store.listNotifications(client.id).some((n) => n.kind === 'SUBSCRIPTION_EXPIRED'));
  });

  it('isolates manual payment requests between clients', () => {
    const { store, admin, client } = makeStoreWithAdminAndClient();
    const reg2 = store.registerUser({
      email: 'client2@novexia.test',
      fullName: 'Client Deux',
      password: 'StrongClient2Password!123',
    });
    assert.ok('user' in reg2);
    store.updateWallet('TRC20', { address: VALID_TRC20_ADDR, enabled: true }, admin);

    store.createManualPaymentRequest({
      userId: client.id,
      network: 'TRC20',
      txId: VALID_TRC20_TX_1,
    });

    assert.equal(store.listUserManualRequests(client.id).length, 1);
    assert.equal(store.listUserManualRequests(reg2.user.id).length, 0);
    assert.equal(store.adminListManualRequests().requests.length, 1);
  });
});
