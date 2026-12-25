import assert from 'node:assert/strict';
import test from 'node:test';
import {
  UpdateReleaseStore,
  compareSemver,
  isValidSemver,
} from './updateStore.ts';

test('compareSemver and isValidSemver handle standard and invalid versions', () => {
  assert.equal(isValidSemver('2.0.0'), true);
  assert.equal(isValidSemver('2.1.3-beta.1'), true);
  assert.equal(isValidSemver('invalid'), false);
  assert.equal(isValidSemver('2.0'), false);

  assert.equal(compareSemver('1.9.9', '2.0.0'), -1);
  assert.equal(compareSemver('2.0.0', '2.0.0'), 0);
  assert.equal(compareSemver('2.1.0', '2.0.9'), 1);
});

test('UpdateReleaseStore publishes web/APK releases, validates HTTPS/SHA256, rolls back, disables, and tracks adoption', () => {
  const store = new UpdateReleaseStore({ persistToDisk: false });

  // Publish new web release
  const w21 = store.publishWebRelease({
    version: '2.1.0',
    releaseNotes: 'Performance upgrade',
    minSupportedVersion: '2.0.0',
    mandatory: false,
    publishedBy: 'admin@example.com',
  });
  assert.equal(w21.version, '2.1.0');
  assert.equal(store.getPublicManifest().activeWeb.version, '2.1.0');
  assert.equal(store.getPublicManifest().previousStableWebVersion, '2.0.0');

  // APK rejects non-HTTPS download URL
  assert.throws(
    () =>
      store.publishApkRelease({
        version: '2.1.0',
        versionCode: 210,
        releaseNotes: 'Bad URL',
        downloadUrl: 'http://insecure.example.com/app.apk',
        publishedBy: 'admin@example.com',
      }),
    /HTTPS/i,
  );

  // APK rejects invalid SHA-256 signature
  assert.throws(
    () =>
      store.publishApkRelease({
        version: '2.1.0',
        versionCode: 210,
        releaseNotes: 'Bad sig',
        downloadUrl: 'https://cdn.example.com/NOVEXIA-v2.1.0.apk',
        sha256Signature: 'not-a-valid-hex-sig!',
        publishedBy: 'admin@example.com',
      }),
    /SHA-256/i,
  );

  // Valid APK release succeeds
  const apk = store.publishApkRelease({
    version: '2.1.0',
    versionCode: 210,
    releaseNotes: 'Signed Android release',
    downloadUrl: 'https://cdn.example.com/NOVEXIA-v2.1.0.apk',
    sha256Signature: 'AB'.repeat(32),
    publishedBy: 'admin@example.com',
  });
  assert.equal(apk.versionCode, 210);

  // Rollback faulty web v2.1.0 -> v2.0.0
  const rolledBack = store.rollbackWebRelease(undefined, 'admin@example.com');
  assert.equal(rolledBack.version, '2.0.0');
  assert.equal(store.getAdminOverview().webHistory.find((r) => r.version === '2.1.0')?.status, 'ROLLED_BACK');

  // Disable faulty APK release
  store.disableRelease('apk', '2.1.0', 'admin@example.com');
  assert.equal(store.getPublicManifest().activeApk.status, 'DISABLED');

  // Anonymous unique device adoption heartbeat
  store.recordHeartbeat('web', '2.0.0', 'device-A');
  store.recordHeartbeat('web', '2.0.0', 'device-A'); // duplicate device id counted once
  store.recordHeartbeat('web', '2.0.0', 'device-B');
  const adoption = store.getAdoptionSummary();
  assert.equal(adoption.find((a) => a.channel === 'web' && a.version === '2.0.0')?.deviceCount, 2);

  // Notification broadcast recorded
  const overview = store.getAdminOverview();
  assert.ok(overview.notifications.length >= 2);
});
