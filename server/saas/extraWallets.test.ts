import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateExtraCryptoAddress } from './security.ts';
import { SaasStore } from './store.ts';
import type { PublicUserDto } from '../../src/saas/types.ts';

const MOCK_ADMIN: PublicUserDto = {
  id: 'usr_admin_test',
  fullName: 'Test Admin',
  email: 'admin@example.com',
  emailVerified: true,
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  createdAtUtc: '2026-01-01T00:00:00.000Z',
  lastLoginAtUtc: null,
};

test('validateExtraCryptoAddress validates BTC (Bech32 and Base58) strictly', () => {
  assert.equal(validateExtraCryptoAddress('BTC', '').valid, true);
  assert.equal(validateExtraCryptoAddress('BTC', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4').valid, true);
  assert.equal(validateExtraCryptoAddress('BTC', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa').valid, true);
  assert.equal(validateExtraCryptoAddress('BTC', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy').valid, true);
  assert.equal(validateExtraCryptoAddress('BTC', '0x742d35Cc6634C0532925a3b844Bc454e4438f44e').valid, false);
  assert.equal(validateExtraCryptoAddress('BTC', 'not-a-btc-address').valid, false);
});

test('validateExtraCryptoAddress validates ETH (0x + 40 hex) strictly', () => {
  assert.equal(validateExtraCryptoAddress('ETH', '').valid, true);
  assert.equal(validateExtraCryptoAddress('ETH', '0x742d35Cc6634C0532925a3b844Bc454e4438f44e').valid, true);
  assert.equal(validateExtraCryptoAddress('ETH', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4').valid, false);
  assert.equal(validateExtraCryptoAddress('ETH', '0x1234').valid, false);
});

test('SaasStore extraCryptoWallets default to empty, disabled, and blocked from public checkout', () => {
  const store = new SaasStore({ disableDisk: true });
  const initial = store.getExtraWallets();
  assert.equal(initial.length, 2);

  for (const w of initial) {
    assert.equal(w.address, '');
    assert.equal(w.configured, false);
    assert.equal(w.enabled, false);
    assert.equal(w.publicCheckoutAllowed, false);
  }

  // Attempting to enable without an address stays disabled
  const stillDisabled = store.updateExtraWallet('BTC', { enabled: true }, MOCK_ADMIN);
  assert.equal(stillDisabled.enabled, false);
  assert.equal(stillDisabled.configured, false);
  assert.equal(stillDisabled.publicCheckoutAllowed, false);

  // Saving a real-format address marks configured and writes an admin audit log,
  // while strictly keeping publicCheckoutAllowed === false for Google Play compliance
  const updated = store.updateExtraWallet(
    'ETH',
    { address: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e', enabled: true },
    MOCK_ADMIN,
  );
  assert.equal(updated.configured, true);
  assert.equal(updated.enabled, true);
  assert.equal(updated.publicCheckoutAllowed, false);
  assert.equal(updated.updatedBy, MOCK_ADMIN.email);

  const logs = store.adminListAuditLogs(10);
  assert.ok(logs.some((l) => l.action === 'EXTRA_WALLET_UPDATED' && l.targetId === 'ETH'));

  // Clearing address automatically disables it
  const cleared = store.updateExtraWallet('ETH', { address: '' }, MOCK_ADMIN);
  assert.equal(cleared.configured, false);
  assert.equal(cleared.enabled, false);
});
