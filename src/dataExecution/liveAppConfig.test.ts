import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sanitizeLiveAppConfigPatch, shouldBlockForMaintenance } from './liveAppConfig.ts';
import type { CloudAppConfigSnapshot } from '../services/firestoreSync.ts';

describe('liveAppConfig.sanitizeLiveAppConfigPatch', () => {
  it('accepts valid siteSettings, featureFlags, pageConfig, appSettings, and paymentsEnabled', () => {
    const res = sanitizeLiveAppConfigPatch({
      paymentsEnabled: false,
      siteSettings: {
        appName: 'NOVEXIA LIVE',
        announcementEnabled: true,
        announcementText: 'Maintenance ce soir à 22h',
        announcementTone: 'warning',
        maintenanceMode: false,
        goldAccentHex: '#d4af37',
        primaryBgHex: '#05070c',
      },
      featureFlags: {
        showBtcScanner: false,
        showSolanaKeys: true,
        showQuotaBar: false,
      },
      pageConfig: {
        workspaceLabelGold: 'OR AI PRO',
      },
      appSettings: {
        officialSiteUrl: 'https://example.com',
      },
    });
    assert.equal(res.valid, true);
    assert.equal(res.errors.length, 0);
    assert.equal(res.patch.paymentsEnabled, false);
    assert.equal(res.patch.siteSettings?.goldAccentHex, '#D4AF37');
    assert.equal(res.patch.featureFlags?.showBtcScanner, false);
    assert.equal(res.patch.pageConfig?.workspaceLabelGold, 'OR AI PRO');
  });

  it('rejects invalid hex colors, invalid tones, and javascript: URLs', () => {
    const res = sanitizeLiveAppConfigPatch({
      siteSettings: {
        goldAccentHex: 'not-a-color',
        announcementTone: 'purple',
      },
      appSettings: {
        officialSiteUrl: 'javascript:alert(1)',
      },
    });
    assert.equal(res.valid, false);
    assert.equal(res.errors.length, 3);
  });

  it('ignores unknown keys with explicit warnings and rejects empty patches', () => {
    const res = sanitizeLiveAppConfigPatch({
      __proto__: {},
      arbitraryScript: 'alert(1)',
      siteSettings: { unknownKey: true },
    });
    assert.equal(res.valid, false);
    assert.ok(res.warnings.length >= 2);
  });
});

describe('liveAppConfig.shouldBlockForMaintenance', () => {
  const maintOn = {
    paymentsEnabled: true,
    updatedBy: 'admin',
    updatedAtMs: 1,
    siteSettings: { maintenanceMode: true },
  } as CloudAppConfigSnapshot;

  const maintOff = {
    paymentsEnabled: true,
    updatedBy: 'admin',
    updatedAtMs: 1,
    siteSettings: { maintenanceMode: false },
  } as CloudAppConfigSnapshot;

  it('blocks visitors on normal routes when maintenance is active', () => {
    assert.equal(
      shouldBlockForMaintenance({ cfg: maintOn, route: 'landing', isSaasAdmin: false, isFirebaseAdmin: false }),
      true,
    );
    assert.equal(
      shouldBlockForMaintenance({ cfg: maintOn, route: 'premium', isSaasAdmin: false, isFirebaseAdmin: false }),
      true,
    );
  });

  it('always allows auth/admin-claim routes and both SaaS and Firebase admins', () => {
    assert.equal(
      shouldBlockForMaintenance({ cfg: maintOn, route: 'auth', isSaasAdmin: false, isFirebaseAdmin: false }),
      false,
    );
    assert.equal(
      shouldBlockForMaintenance({ cfg: maintOn, route: 'admin-claim', isSaasAdmin: false, isFirebaseAdmin: false }),
      false,
    );
    assert.equal(
      shouldBlockForMaintenance({ cfg: maintOn, route: 'landing', isSaasAdmin: true, isFirebaseAdmin: false }),
      false,
    );
    assert.equal(
      shouldBlockForMaintenance({ cfg: maintOn, route: 'admin', isSaasAdmin: false, isFirebaseAdmin: true }),
      false,
    );
    assert.equal(
      shouldBlockForMaintenance({ cfg: maintOff, route: 'landing', isSaasAdmin: false, isFirebaseAdmin: false }),
      false,
    );
  });
});
