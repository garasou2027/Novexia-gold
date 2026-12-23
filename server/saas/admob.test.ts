import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GOOGLE_ADMOB_TEST_IDS } from '../../src/saas/types.ts';
import {
  buildPublicAdMobConfig,
  clampAdFrequency,
  defaultAdMobSettings,
  isGoogleTestAdId,
  isValidAdMobMode,
  validateAdMobAppId,
  validateAdMobUnitId,
  validateProductionAdMobPatch,
} from './admob.ts';
import { SaasStore } from './store.ts';

describe('Google AdMob validators & policy', () => {
  it('accepts official Google AdMob test IDs in test mode', () => {
    assert.equal(validateAdMobAppId(GOOGLE_ADMOB_TEST_IDS.androidAppId).valid, true);
    assert.equal(validateAdMobUnitId(GOOGLE_ADMOB_TEST_IDS.bannerUnitId, 'Bannière').valid, true);
    assert.equal(validateAdMobUnitId(GOOGLE_ADMOB_TEST_IDS.interstitialUnitId, 'Interstitiel').valid, true);
    assert.equal(validateAdMobUnitId(GOOGLE_ADMOB_TEST_IDS.rewardedUnitId, 'Récompensée').valid, true);
    assert.equal(isGoogleTestAdId(GOOGLE_ADMOB_TEST_IDS.androidAppId), true);
    assert.equal(isGoogleTestAdId(GOOGLE_ADMOB_TEST_IDS.bannerUnitId), true);
  });

  it('rejects malformed App ID and Unit IDs', () => {
    assert.equal(validateAdMobAppId('ca-app-pub-123/456').valid, false);
    assert.equal(validateAdMobAppId('invalid').valid, false);
    assert.equal(validateAdMobUnitId('ca-app-pub-3940256099942544~3347511713', 'Bannière').valid, false);
    assert.equal(validateAdMobAppId('').valid, true);
    assert.equal(validateAdMobUnitId('', 'Bannière').valid, true);
  });

  it('validates mode and clamps frequency limits safely', () => {
    assert.equal(isValidAdMobMode('test'), true);
    assert.equal(isValidAdMobMode('production'), true);
    assert.equal(isValidAdMobMode('demo'), false);
    assert.equal(clampAdFrequency(5, 30, 3600, 180), 30);
    assert.equal(clampAdFrequency(9999, 30, 3600, 180), 3600);
    assert.equal(clampAdFrequency(Number.NaN, 30, 3600, 180), 180);
  });

  it('blocks Google test IDs and missing required IDs in production mode', () => {
    const base = defaultAdMobSettings('2026-01-01T00:00:00Z');
    const missing = { ...base, enabled: true, mode: 'production' as const };
    assert.equal(validateProductionAdMobPatch(missing).ok, false);

    const withTestAppId = {
      ...base,
      enabled: true,
      mode: 'production' as const,
      androidAppId: GOOGLE_ADMOB_TEST_IDS.androidAppId,
      bannerUnitId: 'ca-app-pub-1234567890123456/1234567890',
      interstitialUnitId: 'ca-app-pub-1234567890123456/2345678901',
    };
    assert.equal(validateProductionAdMobPatch(withTestAppId).ok, false);

    const validProd = {
      ...base,
      enabled: true,
      mode: 'production' as const,
      androidAppId: 'ca-app-pub-1234567890123456~1234567890',
      bannerUnitId: 'ca-app-pub-1234567890123456/1234567890',
      interstitialUnitId: 'ca-app-pub-1234567890123456/2345678901',
      rewardedEnabled: false,
    };
    assert.equal(validateProductionAdMobPatch(validProd).ok, true);
  });

  it('always reports webSupported=false and exposes test IDs only in test mode', () => {
    const s = defaultAdMobSettings('2026-01-01T00:00:00Z');
    const pubTest = buildPublicAdMobConfig(s);
    assert.equal(pubTest.webSupported, false);
    assert.equal(pubTest.enabled, false);
    assert.equal(pubTest.usingTestIds, true);
    assert.equal(pubTest.androidAppId, GOOGLE_ADMOB_TEST_IDS.androidAppId);

    const prodEmpty = buildPublicAdMobConfig({ ...s, enabled: true, mode: 'production' });
    assert.equal(prodEmpty.webSupported, false);
    assert.equal(prodEmpty.configured, false);
    assert.equal(prodEmpty.enabled, false);
    assert.equal(prodEmpty.androidAppId, '');
  });

  it('persists admin updates in isolated SaasStore and records audit log', () => {
    const store = new SaasStore({ disableDisk: true });
    const admin = {
      id: 'adm-1',
      email: 'admin@novexia.test',
      fullName: 'Admin',
      emailVerified: true,
      role: 'ADMIN' as const,
      accountStatus: 'ACTIVE' as const,
      createdAtUtc: '2026-01-01T00:00:00Z',
      authProvider: 'email' as const,
    };

    const initial = store.getAdMobSettings();
    assert.equal(initial.enabled, false);
    assert.equal(initial.hideForPremium, true);

    const updated = store.updateAdMobSettings(admin, {
      ...initial,
      enabled: true,
      rewardedEnabled: true,
      interstitialCooldownSec: 240,
    });
    assert.equal(updated.enabled, true);
    assert.equal(updated.rewardedEnabled, true);
    assert.equal(updated.updatedBy, 'admin@novexia.test');

    const pub = store.getPublicAdMobConfig();
    assert.equal(pub.enabled, true);
    assert.equal(pub.webSupported, false);
    assert.equal(pub.interstitialCooldownSec, 240);

    const logs = store.adminListAuditLogs();
    assert.equal(logs.some((l) => l.action === 'ADMOB_SETTINGS_UPDATED' && l.targetId === 'global'), true);
  });
});
