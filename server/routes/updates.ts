import { Router } from 'express';
import type { UpdateChannel } from '../../src/updates/types.ts';
import { getReqAuth, requireAdmin } from '../saas/authMiddleware.ts';
import {
  UpdateReleaseStore,
  updateStore as defaultUpdateStore,
} from '../updates/updateStore.ts';

export function createUpdatesRouter(options: { store?: UpdateReleaseStore } = {}): Router {
  const router = Router();
  const store = options.store ?? defaultUpdateStore;

  // --- Public read-only update manifest & anonymous version adoption heartbeat ---
  router.get('/manifest', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.json(store.getPublicManifest());
  });

  router.post('/heartbeat', (req, res) => {
    const channel: UpdateChannel = req.body?.channel === 'apk' ? 'apk' : 'web';
    const version = String(req.body?.version || '').trim();
    const deviceId = String(req.body?.deviceId || '').trim().slice(0, 64);
    store.recordHeartbeat(channel, version, deviceId);
    res.json({ ok: true });
  });

  // --- Admin-only Update Management Dashboard endpoints ---
  router.get('/admin/overview', requireAdmin, (_req, res) => {
    res.json(store.getAdminOverview());
  });

  router.post('/admin/web', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const release = store.publishWebRelease({
        version: String(req.body?.version || ''),
        releaseNotes: String(req.body?.releaseNotes || ''),
        minSupportedVersion:
          typeof req.body?.minSupportedVersion === 'string'
            ? req.body.minSupportedVersion
            : undefined,
        mandatory: Boolean(req.body?.mandatory),
        publishedBy: ctx.user.email,
      });
      res.status(201).json({ release, overview: store.getAdminOverview() });
    } catch (err) {
      res.status(400).json({
        error: 'UPDATE_PUBLISH_ERROR',
        message: err instanceof Error ? err.message : 'Unable to publish web release.',
      });
    }
  });

  router.post('/admin/apk', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const release = store.publishApkRelease({
        version: String(req.body?.version || ''),
        versionCode: Number(req.body?.versionCode ?? 0),
        releaseNotes: String(req.body?.releaseNotes || ''),
        minSupportedVersion:
          typeof req.body?.minSupportedVersion === 'string'
            ? req.body.minSupportedVersion
            : undefined,
        downloadUrl: String(req.body?.downloadUrl || ''),
        fileName: typeof req.body?.fileName === 'string' ? req.body.fileName : undefined,
        sha256Signature:
          typeof req.body?.sha256Signature === 'string' ? req.body.sha256Signature : undefined,
        packageNameHint:
          typeof req.body?.packageNameHint === 'string' ? req.body.packageNameHint : undefined,
        mandatory: Boolean(req.body?.mandatory),
        publishedBy: ctx.user.email,
      });
      res.status(201).json({ release, overview: store.getAdminOverview() });
    } catch (err) {
      res.status(400).json({
        error: 'APK_PUBLISH_ERROR',
        message: err instanceof Error ? err.message : 'Unable to publish APK release.',
      });
    }
  });

  router.post('/admin/rollback', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const targetVersion =
        typeof req.body?.targetVersion === 'string' ? req.body.targetVersion : undefined;
      const activeWeb = store.rollbackWebRelease(targetVersion, ctx.user.email);
      res.json({ activeWeb, overview: store.getAdminOverview() });
    } catch (err) {
      res.status(400).json({
        error: 'ROLLBACK_ERROR',
        message: err instanceof Error ? err.message : 'Unable to roll back web release.',
      });
    }
  });

  router.post('/admin/disable', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const channel: UpdateChannel = req.body?.channel === 'apk' ? 'apk' : 'web';
      const version = String(req.body?.version || '');
      store.disableRelease(channel, version, ctx.user.email);
      res.json({ ok: true, overview: store.getAdminOverview() });
    } catch (err) {
      res.status(400).json({
        error: 'DISABLE_UPDATE_ERROR',
        message: err instanceof Error ? err.message : 'Unable to disable release.',
      });
    }
  });

  router.post('/admin/notify', requireAdmin, (req, res) => {
    const ctx = getReqAuth(req)!;
    const rawCh = String(req.body?.channel || 'all');
    const channel = rawCh === 'web' || rawCh === 'apk' ? rawCh : 'all';
    const title = String(req.body?.title || '').trim();
    const message = String(req.body?.message || '').trim();
    const version = String(req.body?.version || '').trim();
    if (!title || !message) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Title and message are required.' });
      return;
    }
    const notification = store.addNotification({
      channel,
      version: version || 'all',
      title,
      message,
      createdBy: ctx.user.email,
    });
    res.status(201).json({ notification, overview: store.getAdminOverview() });
  });

  return router;
}
