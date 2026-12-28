import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStoragePath,
  classifyFirebaseError,
  isPermanentPublicUrl,
  mergeConfigPatchPreservingUnrelated,
  sanitizeFileName,
  sanitizeFirestoreId,
  STORAGE_LIMITS_BYTES,
  stripUndefinedDeep,
  validateUploadFile,
} from '../../src/services/persistenceCore.ts';

describe('Firebase persistenceCore helpers', () => {
  it('strictly rejects blob:, data:, javascript:, file:, and http:// URLs', () => {
    assert.equal(isPermanentPublicUrl('blob:https://example.com/1234', true), false);
    assert.equal(isPermanentPublicUrl('blob:http://localhost:3000/abc', false), false);
    assert.equal(isPermanentPublicUrl('data:audio/mpeg;base64,AAA', true), false);
    assert.equal(isPermanentPublicUrl('javascript:alert(1)', true), false);
    assert.equal(isPermanentPublicUrl('file:///etc/passwd', true), false);
    assert.equal(isPermanentPublicUrl('http://insecure.example.com/song.mp3', true), false);
    assert.equal(isPermanentPublicUrl('https://firebasestorage.googleapis.com/v0/b/x/o/music%2F1.mp3', false), true);
    assert.equal(isPermanentPublicUrl('/assets/aistudio/track.mp3', true), true);
    assert.equal(isPermanentPublicUrl('/assets/aistudio/track.mp3', false), false);
    assert.equal(isPermanentPublicUrl('/assets/../secret.env', true), false);
  });

  it('sanitizes storage paths and Firestore document IDs against traversal', () => {
    assert.equal(sanitizeFileName('../../evil song (1).mp3'), 'evil-song-1-.mp3');
    assert.equal(buildStoragePath('music', 'trk/123', '../track.mp3'), 'music/trk-123/track.mp3');
    assert.equal(buildStoragePath('apk', 'v2.1.0', 'NOVEXIA v2.apk'), 'apk/v2.1.0/NOVEXIA-v2.apk');
    assert.equal(
      buildStoragePath('media', 'med_1', 'logo final.png', 'logo'),
      'media/logo/med_1/logo-final.png',
    );
    assert.match(sanitizeFirestoreId('bad id!@#$%'), /^[a-zA-Z0-9_-]{1,128}$/);
  });

  it('validates music, APK, and media uploads for empty, oversized, and wrong formats', () => {
    // Empty file rejected
    const empty = validateUploadFile({ name: 'a.mp3', size: 0, type: 'audio/mpeg' }, 'music');
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.error.code, 'empty-file');

    // Valid MP3 accepted
    const mp3 = validateUploadFile({ name: 'ambient.mp3', size: 2_000_000, type: 'audio/mpeg' }, 'music');
    assert.equal(mp3.ok, true);

    // Oversized MP3 rejected (>25 MB)
    const bigMp3 = validateUploadFile(
      { name: 'huge.mp3', size: STORAGE_LIMITS_BYTES.music + 1, type: 'audio/mpeg' },
      'music',
    );
    assert.equal(bigMp3.ok, false);
    if (!bigMp3.ok) assert.equal(bigMp3.error.code, 'file-too-large');

    // Wrong file type for APK rejected
    const fakeApk = validateUploadFile({ name: 'malware.exe', size: 5000, type: 'application/octet-stream' }, 'apk');
    assert.equal(fakeApk.ok, false);
    if (!fakeApk.ok) assert.equal(fakeApk.error.code, 'invalid-file-type');

    // Valid APK accepted
    const goodApk = validateUploadFile({ name: 'NOVEXIA-v2.apk', size: 12_000_000, type: '' }, 'apk');
    assert.equal(goodApk.ok, true);
    if (goodApk.ok) assert.equal(goodApk.normalizedMimeType, 'application/vnd.android.package-archive');

    // Valid logo image accepted, script rejected
    const goodImg = validateUploadFile({ name: 'logo.webp', size: 120_000, type: 'image/webp' }, 'media');
    assert.equal(goodImg.ok, true);
    const badMedia = validateUploadFile({ name: 'hack.sh', size: 100, type: 'application/x-sh' }, 'media');
    assert.equal(badMedia.ok, false);
  });

  it('classifies Firebase errors into explicit French admin messages', () => {
    const perm = classifyFirebaseError({ code: 'permission-denied', message: 'Missing permissions' }, 'sauvegarde');
    assert.equal(perm.code, 'permission-denied');
    assert.match(perm.userMessageFr, /garasou2008@hotmail\.fr/);

    const storageAuth = classifyFirebaseError({ code: 'storage/unauthorized' }, 'upload MP3');
    assert.equal(storageAuth.code, 'storage/unauthorized');
    assert.match(storageAuth.userMessageFr, /Accès refusé/);

    const unauth = classifyFirebaseError({ code: 'unauthenticated' }, 'sauvegarde');
    assert.match(unauth.userMessageFr, /Connecter Google Cloud/);

    const net = classifyFirebaseError(new Error('Failed to fetch offline'), 'sync');
    assert.equal(net.retryable, true);
    assert.match(net.userMessageFr, /réseau/i);

    const quota = classifyFirebaseError({ code: 'storage/quota-exceeded' }, 'upload APK');
    assert.match(quota.userMessageFr, /Quota Firebase dépassé/);
  });

  it('merges partial config updates without overwriting unrelated sibling fields', () => {
    const existing = {
      paymentsEnabled: false,
      adMob: { enabled: true, mode: 'production', androidAppId: 'ca-app-pub-123' },
      appSettings: { officialSiteUrl: 'https://novexia.example', apkVersion: '1.5.0' },
      musicSettings: { enabled: true, defaultVolume: 0.6 },
    };
    const next = mergeConfigPatchPreservingUnrelated(existing, {
      musicSettings: { defaultVolume: 0.4 },
      activeApk: { version: '2.0.0', downloadUrl: 'https://firebasestorage.googleapis.com/x' },
    });
    assert.equal(next.paymentsEnabled, false);
    assert.deepEqual(next.adMob, existing.adMob);
    assert.deepEqual(next.appSettings, existing.appSettings);
    assert.deepEqual(next.musicSettings, { enabled: true, defaultVolume: 0.4 });
    assert.deepEqual(next.activeApk, {
      version: '2.0.0',
      downloadUrl: 'https://firebasestorage.googleapis.com/x',
    });
  });

  it('strips undefined values deeply for Firestore writes', () => {
    const cleaned = stripUndefinedDeep({
      a: 1,
      b: undefined,
      c: { d: 'ok', e: undefined },
      arr: [{ x: 1, y: undefined }],
    });
    assert.deepEqual(cleaned, { a: 1, c: { d: 'ok' }, arr: [{ x: 1 }] });
  });
});
