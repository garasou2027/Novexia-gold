import assert from 'node:assert/strict';
import test from 'node:test';
import { SaasStore } from './store.ts';

test('Global payment master switch toggles Free Mode and restores exact previous states when re-enabled', () => {
  const store = new SaasStore({ disableDisk: true });

  // Bootstrap admin
  const adminRes = store.claimFirstAdmin({
    fullName: 'Admin',
    email: 'admin@example.com',
    password: 'AdminPass123!',
  });
  assert.ok(!('error' in adminRes));
  const admin = adminRes.user;

  // Register free user & paid user
  const freeRes = store.registerUser({
    fullName: 'Free User',
    email: 'free@example.com',
    password: 'FreePass123!',
  });
  assert.ok(!('error' in freeRes));
  const paidRes = store.registerUser({
    fullName: 'Paid User',
    email: 'paid@example.com',
    password: 'PaidPass123!',
  });
  assert.ok(!('error' in paidRes));

  // Grant paid user 30-day PREMIUM
  const granted = store.adminUpdateSubscription(admin, paidRes.user.id, {
    action: 'GRANT_AD_FREE',
    note: 'Verified 25 USDT',
  });
  assert.ok(granted);
  const originalExpiry = granted.expiresAtUtc;
  assert.equal(granted.isPremiumActive, true);
  assert.ok(originalExpiry);

  // 1. Default state: payments enabled
  assert.equal(store.isPaymentsEnabled(), true);
  assert.equal(store.getDailyQuota(freeRes.user.id).isUnlimited, false);
  assert.equal(store.getSubscription(freeRes.user.id).isPremiumActive, false);

  // 2. Disable payments -> everything free for everyone
  const off = store.updatePaymentSettings(admin, false);
  assert.equal(off.paymentsEnabled, false);
  assert.equal(store.isPaymentsEnabled(), false);

  const freeQuotaOff = store.getDailyQuota(freeRes.user.id);
  assert.equal(freeQuotaOff.isUnlimited, true);
  assert.equal(freeQuotaOff.adsEnabled, false);

  // Stored subscription of paid user is untouched
  const paidDuringOff = store.getSubscription(paidRes.user.id);
  assert.equal(paidDuringOff.isPremiumActive, true);
  assert.equal(paidDuringOff.expiresAtUtc, originalExpiry);

  // Audit log recorded disable event
  const logsAfterOff = store.adminListAuditLogs(20);
  assert.ok(logsAfterOff.some((l) => l.action === 'PAYMENT_SYSTEM_DISABLED'));

  // 3. Re-enable payments -> everything returns to normal
  const on = store.updatePaymentSettings(admin, true);
  assert.equal(on.paymentsEnabled, true);
  assert.equal(store.isPaymentsEnabled(), true);

  const freeQuotaOn = store.getDailyQuota(freeRes.user.id);
  assert.equal(freeQuotaOn.isUnlimited, false);
  assert.equal(store.getSubscription(freeRes.user.id).isPremiumActive, false);

  const paidAfterOn = store.getSubscription(paidRes.user.id);
  assert.equal(paidAfterOn.isPremiumActive, true);
  assert.equal(paidAfterOn.expiresAtUtc, originalExpiry);

  const logsAfterOn = store.adminListAuditLogs(20);
  assert.ok(logsAfterOn.some((l) => l.action === 'PAYMENT_SYSTEM_ENABLED'));
});
