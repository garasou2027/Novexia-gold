import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAdminOnlyNotificationKind } from '../../src/saas/types.ts';
import { SaasStore } from './store.ts';

const VALID_TRC20_ADDR = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';

function makeStoreWithAdminAndClient(adminEmail = 'admin@example.com', clientEmail = 'client@example.com') {
  const store = new SaasStore({ disableDisk: true });
  const claim = store.claimFirstAdmin({
    email: adminEmail,
    fullName: 'Admin User',
    password: 'StrongAdminPassword!123',
  });
  assert.ok('user' in claim);

  const clientReg = store.registerUser({
    email: clientEmail,
    fullName: 'Client User',
    password: 'StrongClientPassword!123',
  });
  assert.ok('user' in clientReg);
  return { store, admin: claim.user, client: clientReg.user };
}

describe('Google Play Readiness, Account Deletion & Notification Isolation', () => {
  it('strictly hides admin-only notification kinds from non-admin users', () => {
    const { store, admin, client } = makeStoreWithAdminAndClient();

    // Even if an admin-only notification somehow lands on a non-admin user ID,
    // listNotifications(..., false) MUST hide it!
    store.pushNotification(
      client.id,
      'PAYMENT_REQUEST_SUBMITTED',
      'Admin Payment Alert',
      'Should never be visible to client',
    );
    store.pushNotification(
      client.id,
      'DELETION_REQUEST_SUBMITTED',
      'Admin Deletion Alert',
      'Should never be visible to client',
    );
    store.pushNotification(
      client.id,
      'PAYMENT_APPROVED',
      'Client Approved',
      'Visible to client',
    );

    const clientVisible = store.listNotifications(client.id, 50, false);
    assert.ok(clientVisible.some((n) => n.kind === 'PAYMENT_APPROVED'));
    assert.ok(clientVisible.every((n) => !isAdminOnlyNotificationKind(n.kind)));
    assert.equal(clientVisible.some((n) => n.title === 'Admin Payment Alert'), false);
    assert.equal(clientVisible.some((n) => n.title === 'Admin Deletion Alert'), false);

    // Public web deletion request notifies ADMIN only
    const delReq = store.createDeletionRequest({
      email: client.email,
      reason: 'Plus besoin du compte',
      source: 'WEB_FORM',
    });
    assert.equal(delReq.status, 'PENDING');
    assert.equal(delReq.source, 'WEB_FORM');

    const adminNotifs = store.listNotifications(admin.id, 50, true);
    assert.ok(adminNotifs.some((n) => n.kind === 'DELETION_REQUEST_SUBMITTED' && n.relatedRequestId === delReq.id));

    const clientNotifsAfter = store.listNotifications(client.id, 50, false);
    assert.ok(clientNotifsAfter.every((n) => !isAdminOnlyNotificationKind(n.kind)));
  });

  it('cascades in-app account deletion and redacts PII while protecting last admin', () => {
    const { store, admin, client } = makeStoreWithAdminAndClient('root@example.com', 'trader@example.com');

    // Last active admin cannot be deleted
    const lastAdmAttempt = store.deleteUserAccount(admin.id, 'test');
    assert.equal(lastAdmAttempt.ok, false);
    assert.equal(lastAdmAttempt.error, 'CANNOT_DELETE_LAST_ADMIN');

    const uid = client.id;
    const token = store.createSession(uid, 'unit-test');
    store.pushNotification(uid, 'PAYMENT_RECEIVED', 'Reçu', 'En attente');

    // Configure TRC20 wallet and submit manual request to verify PII redaction preserves TXID
    store.updateWallet('TRC20', { address: VALID_TRC20_ADDR, enabled: true }, admin);
    const fakeTx = 'a'.repeat(64);
    const reqRes = store.createManualPaymentRequest({
      userId: uid,
      network: 'TRC20',
      txId: fakeTx,
    });
    assert.ok('request' in reqRes);

    const del = store.deleteUserAccount(uid, 'RGPD', Date.now(), 'IN_APP');
    assert.equal(del.ok, true);
    assert.ok(del.redactedEmail?.includes('@redacted.invalid'));

    // User, profile, sessions, notifications must be wiped
    assert.equal(store.findUserById(uid), undefined);
    assert.equal(store.hasProfile(uid), false);
    assert.equal(store.resolveSession(token), null);
    assert.equal(store.listNotifications(uid, 50, true).length, 0);

    // Payment TXID retained for anti-double-spend, PII redacted
    const allReqs = store.adminListManualRequests().requests;
    assert.equal(allReqs.length, 1);
    assert.equal(allReqs[0].txId, fakeTx);
    assert.equal(allReqs[0].userName, 'Compte supprimé');
    assert.ok(allReqs[0].userEmail.includes('@redacted.invalid'));
  });

  it('resolves web deletion request via admin queue and purges matching user', () => {
    const { store, admin } = makeStoreWithAdminAndClient('adm2@example.com', 'bye@example.com');

    const req = store.createDeletionRequest({
      email: 'bye@example.com',
      reason: 'Delete web',
      source: 'WEB_FORM',
    });
    const resolved = store.adminResolveDeletionRequest(admin, req.id, 'COMPLETE', 'Fait');
    assert.equal(resolved.ok, true);
    assert.equal(store.findUserByEmail('bye@example.com'), undefined);
    const list = store.listDeletionRequests();
    assert.ok(list.every((r) => !r.email.includes('bye@example.com')));
  });
});
