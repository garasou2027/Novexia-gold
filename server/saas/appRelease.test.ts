import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSha256Hex,
  formatFileSize,
  isPrivateOrLoopbackHost,
  isValidApkExtension,
  isValidApkMagicBytes,
  sanitizeApkFilename,
  validateExternalApkUrl,
  validateOfficialSiteUrl,
  verifyRemoteApkExists,
} from './appRelease.ts';
import { SaasStore } from './store.ts';

function makeTinyApkBuffer(payload = 'novexia-test-apk-payload'): Buffer {
  // Starts with ZIP/APK local file header signature PK\x03\x04
  return Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(payload, 'utf8')]);
}

test('validateOfficialSiteUrl enforces strict public HTTPS URLs', () => {
  assert.equal(validateOfficialSiteUrl('').valid, true);
  assert.equal(validateOfficialSiteUrl('https://novexia-gold.example').valid, true);
  assert.equal(validateOfficialSiteUrl('https://novexia-gold.example/app?ref=1').valid, true);

  assert.equal(validateOfficialSiteUrl('http://novexia-gold.example').valid, false);
  assert.equal(validateOfficialSiteUrl('javascript:alert(1)').valid, false);
  assert.equal(validateOfficialSiteUrl('https://user:pass@novexia-gold.example').valid, false);
  assert.equal(validateOfficialSiteUrl('https://localhost/').valid, false);
  assert.equal(validateOfficialSiteUrl('https://127.0.0.1/').valid, false);
  assert.equal(validateOfficialSiteUrl('https://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateOfficialSiteUrl('https://10.0.0.5/').valid, false);
  assert.equal(validateOfficialSiteUrl('https://192.168.1.1/').valid, false);
  assert.equal(validateOfficialSiteUrl('https://[::ffff:127.0.0.1]/').valid, false);
  assert.equal(isPrivateOrLoopbackHost('::1'), true);
});

test('validateExternalApkUrl allows only HTTPS .apk URLs and blocks executables/SSRF', () => {
  assert.equal(validateExternalApkUrl('').valid, true);
  const ok = validateExternalApkUrl('https://cdn.novexia-gold.example/releases/novexia-v2.1.apk');
  assert.equal(ok.valid, true);
  assert.equal(ok.fileName, 'novexia-v2.1.apk');

  assert.equal(validateExternalApkUrl('http://cdn.novexia-gold.example/app.apk').valid, false);
  assert.equal(validateExternalApkUrl('https://cdn.novexia-gold.example/app.exe').valid, false);
  assert.equal(validateExternalApkUrl('https://cdn.novexia-gold.example/install.sh').valid, false);
  assert.equal(validateExternalApkUrl('https://cdn.novexia-gold.example/download').valid, false);
  assert.equal(validateExternalApkUrl('https://127.0.0.1/app.apk').valid, false);
  assert.equal(validateExternalApkUrl('https://localhost/app.apk').valid, false);
  assert.equal(validateExternalApkUrl('https://192.168.0.10/app.apk').valid, false);
});

test('APK extension, filename sanitization, and magic byte checks', () => {
  assert.equal(isValidApkExtension('novexia-gold-ia.apk'), true);
  assert.equal(isValidApkExtension('NOVEXIA.APK'), true);
  assert.equal(isValidApkExtension('malware.exe'), false);
  assert.equal(isValidApkExtension('script.apk.exe'), false);
  assert.equal(sanitizeApkFilename('../../evil?.exe'), 'novexia-gold-ia-official.apk');
  assert.equal(sanitizeApkFilename('Novexia Gold v2.apk'), 'Novexia-Gold-v2.apk');

  assert.equal(isValidApkMagicBytes(makeTinyApkBuffer()), true);
  assert.equal(isValidApkMagicBytes(Buffer.from('MZ\x90\x00fake-exe')), false);
  assert.equal(isValidApkMagicBytes(Buffer.from('<!doctype html>')), false);
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.00 Mo');
});

test('verifyRemoteApkExists validates real HTTP responses, rejects HTML/404/SSRF redirects, parses Content-Range', async () => {
  // 1. Valid HEAD response
  const resOk = await verifyRemoteApkExists(
    'https://cdn.novexia-gold.example/app.apk',
    async () =>
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'application/vnd.android.package-archive',
          'content-length': '12582912',
        },
      }),
  );
  assert.equal(resOk.ok, true);
  assert.equal(resOk.contentLength, 12582912);

  // 2. 404 Not Found
  const res404 = await verifyRemoteApkExists(
    'https://cdn.novexia-gold.example/missing.apk',
    async () => new Response(null, { status: 404 }),
  );
  assert.equal(res404.ok, false);

  // 3. 200 HTML SPA fallback must be rejected
  const resHtml = await verifyRemoteApkExists(
    'https://cdn.novexia-gold.example/fake.apk',
    async () =>
      new Response(null, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
  );
  assert.equal(resHtml.ok, false);

  // 4. HEAD 405 -> Range GET 206 with valid PK\x03\x04 and Content-Range total size
  let callCount = 0;
  const resRange = await verifyRemoteApkExists(
    'https://cdn.novexia-gold.example/range.apk',
    async (_url, init) => {
      callCount++;
      if (init?.method === 'HEAD') return new Response(null, { status: 405 });
      return new Response(makeTinyApkBuffer().subarray(0, 4), {
        status: 206,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': '4',
          'content-range': 'bytes 0-3/8388608',
        },
      });
    },
  );
  assert.equal(callCount, 2);
  assert.equal(resRange.ok, true);
  assert.equal(resRange.contentLength, 8388608);

  // 5. Redirect to private IP must be rejected
  const resSsrf = await verifyRemoteApkExists(
    'https://cdn.novexia-gold.example/redir.apk',
    async () => {
      const r = new Response(null, { status: 200 });
      Object.defineProperty(r, 'url', { value: 'https://127.0.0.1/secret.apk' });
      return r;
    },
  );
  assert.equal(resSsrf.ok, false);
});

test('SaasStore manages official site & APK lifecycle honestly with audit logs and keeps Premium gated', () => {
  const store = new SaasStore({ disableDisk: true });
  const admin = store.grantOrEnsureEnvAdmin('admin@novexia-test.local', 'AdminPass!2026');
  const clientRes = store.registerUser({
    email: 'visitor@novexia-test.local',
    fullName: 'Visitor Test',
    password: 'StrongPassword!2026',
  });
  assert.ok(!('error' in clientRes));

  // Initially no fake URL and no fake APK
  const initialPub = store.getPublicAppDistribution();
  assert.equal(initialPub.officialSiteConfigured, false);
  assert.equal(initialPub.apkAvailable, false);
  assert.equal(initialPub.apkEnabled, false);
  assert.equal(initialPub.apkVerified, false);

  // Admin updates official site URL
  store.updateAppSettings(store.toPublicUser(admin), {
    officialSiteUrl: 'https://officiel.novexia-gold.example/',
  });
  const afterSite = store.getPublicAppDistribution();
  assert.equal(afterSite.officialSiteConfigured, true);
  assert.equal(afterSite.officialSiteUrl, 'https://officiel.novexia-gold.example/');
  assert.equal(afterSite.apkAvailable, false);

  // Upload real PK\x03\x04 APK -> exact SHA-256 and public availability
  const apkBuf = makeTinyApkBuffer('official-novexia-v2.0.0');
  const expectedSha = computeSha256Hex(apkBuf);
  const uploaded = store.saveUploadedApk(store.toPublicUser(admin), {
    buffer: apkBuf,
    originalFileName: 'novexia-gold-v2.0.0.apk',
    version: '2.0.0',
    updatedAt: '2026-12-22',
    changelog: 'Corrections et améliorations mobile',
    enableNow: true,
  });
  assert.equal(uploaded.apkSha256, expectedSha);
  const pubUploaded = store.getPublicAppDistribution();
  assert.equal(pubUploaded.apkAvailable, true);
  assert.equal(pubUploaded.apkDownloadUrl, '/api/saas/app/download');
  assert.equal(pubUploaded.apkSha256, expectedSha);
  assert.equal(pubUploaded.apkVersion, '2.0.0');

  // Unsubscribed client STILL has NO Premium access even when APK is available
  assert.equal(store.hasActivePremium(clientRes.user.id), false);

  // Temporarily disabling removes public download availability
  store.updateAppSettings(store.toPublicUser(admin), { apkEnabled: false });
  assert.equal(store.getPublicAppDistribution().apkAvailable, false);

  // Removing APK clears verification & download availability
  store.removeUploadedApk(store.toPublicUser(admin));
  const afterRemove = store.getPublicAppDistribution();
  assert.equal(afterRemove.apkAvailable, false);
  assert.equal(afterRemove.apkVerified, false);
  assert.equal(afterRemove.apkDownloadUrl, '');

  // Audit logs recorded every admin change
  const actions = store.adminListAuditLogs(20).map((l) => l.action);
  assert.ok(actions.includes('APP_SETTINGS_UPDATED'));
  assert.ok(actions.includes('APK_PUBLISHED'));
  assert.ok(actions.includes('APK_REMOVED'));
});
