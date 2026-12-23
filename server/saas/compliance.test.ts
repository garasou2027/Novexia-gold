import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAdminOnlyNotificationKind } from '../../src/saas/types.ts';
import { SaasStore } from './store.ts';

describe('Google Play Readiness, Account Deletion & Notification Isolation', () => {
  it('strictly hides admin-only notification kinds from non-admin users', () => {
    const store = new SaasStore({ disableDisk: true });
    const adminReg = store.registerUser({
      email: 'admin@example.com',
      fullName: 'Admin User',
      password: 'Password123',
      role: 'ADMIN',
    });
    assert.ok('user' in adminReg);

    const clientReg = store.registerUser({
      email: 'client@example.com',
      fullName: 'Client User',
      password: 'Password123',
      role: 'USER',
    });
    assert.ok('user' in clientReg);

    // Even if an admin-only notification somehow lands on a non-admin user ID,
    // listNotifications(..., false) MUST hide it!
    store.pushNotification(
      clientReg.user.id,
      'PAYMENT_REQUEST_SUBMITTED',
      'Admin Payment Alert',
      'Should never be visible to client',
    );
    store.pushNotification(
      clientReg.user.id,
      'DELETION_REQUEST_SUBMITTED',
      'Admin Deletion Alert',
      'Should never be visible to client',
    );
    store.pushNotification(
      clientReg.user.id,
      'PAYMENT_APPROVED',
      'Client Approved',
      'Visible to client',
    );

    const clientVisible = store.listNotifications(clientReg.user.id, 50, false);
    assert.equal(clientVisible.length, 1);
    assert.equal(clientVisible[0].kind, 'PAYMENT_APPROVED');

    // Public web deletion request notifies ADMIN only
    const delReq = store.createDeletionRequest({
      email: clientReg.user.email,
      reason: 'Plus besoin du compte',
      source: 'WEB_FORM',
    });
    assert.equal(delReq.status, 'PENDING');
    assert.equal(delReq.source, 'WEB_FORM');

    const adminNotifs = store.listNotifications(adminReg.user.id, 50, true);
    assert.ok(adminNotifs.some((n) => n.kind === 'DELETION_REQUEST_SUBMITTED' && n.relatedRequestId === delReq.id));

    const clientNotifsAfter = store.listNotifications(clientReg.user.id, 50, false);
    assert.ok(clientNotifsAfter.every((n) => !isAdminOnlyNotificationKind(n.kind)));
  });

  it('cascades in-app account deletion and redacts PII while protecting last admin', () => {
    const store = new SaasStore({ disableDisk: true });
    const adminReg = store.registerUser({
      email: 'root@example.com',
      fullName: 'Root Admin',
      password: 'Password123',
      role: 'ADMIN',
    });
    assert.ok('user' in adminReg);

    // Last active admin cannot be deleted
    const lastAdmAttempt = store.deleteUserAccount(adminReg.user.id, 'test');
    assert.equal(lastAdmAttempt.ok, false);
    assert.equal(lastAdmAttempt.error, 'CANNOT_DELETE_LAST_ADMIN');

    const userReg = store.registerUser({
      email: 'trader@example.com',
      fullName: 'Gold Trader',
      password: 'Password123',
      role: 'USER',
    });
    assert.ok('user' in userReg);
    const uid = userReg.user.id;
    const token = store.createSession(uid, 'unit-test');
    store.pushNotification(uid, 'PAYMENT_RECEIVED', 'Reçu', 'En attente');

    // Configure TRC20 wallet and submit manual request to verify PII redaction preserves TXID
    store.updateWalletSetting(adminReg.user, 'TRC20', {
      address: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL',
      enabled: true,
      minConfirmations: 19,
    });
    const fakeTx = 'a'.repeat(64);
    store.submitManualPaymentRequest(userReg.user, {
      network: 'TRC20',
      txId: fakeTx,
    });

    const del = store.deleteUserAccount(uid, 'RGPD', Date.now(), 'IN_APP');
    assert.equal(del.ok, true);
    assert.ok(del.redactedEmail?.includes('@redacted.invalid'));

    // User, profile, sessions, notifications must be wiped
    assert.equal(store.findUserById(uid), undefined);
    assert.equal(store.getProfile(uid), null);
    assert.equal(store.resolveSession(token), null);
    assert.equal(store.listNotifications(uid, 50, true).length, 0);

    // Payment TXID retained for anti-double-spend, PII redacted
    const allReqs = store.listManualPaymentRequests();
    assert.equal(allReqs.length, 1);
    assert.equal(allReqs[0].txId, fakeTx);
    assert.equal(allReqs[0].userName, 'Compte supprimé');
    assert.ok(allReqs[0].userEmail.includes('@redacted.invalid'));
  });

  it('resolves web deletion request via admin queue and purges matching user', () => {
    const store = new SaasStore({ disableDisk: true });
    const adminReg = store.registerUser({
      email: 'adm2@example.com',
      fullName: 'Admin Two',
      password: 'Password123',
      role: 'ADMIN',
    });
    const clientReg = store.registerUser({
      email: 'bye@example.com',
      fullName: 'Bye User',
      password: 'Password123',
      role: 'USER',
    });
    assert.ok('user' in adminReg && 'user' in clientReg);

    const req = store.createDeletionRequest({
      email: 'bye@example.com',
      reason: 'Delete web',
      source: 'WEB_FORM',
    });
    const resolved = store.adminResolveDeletionRequest(adminReg.user, req.id, 'COMPLETE', 'Fait');
    assert.equal(resolved.ok, true);
    assert.equal(store.findUserByEmail('bye@example.com'), undefined);
    const list = store.listDeletionRequests();
    assert.ok(list.every((r) => !r.email.includes('bye@example.com')));
  });
});
