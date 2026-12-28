import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getReqAuth, requireAdmin } from '../saas/authMiddleware.ts';
import {
  MAX_AUDIO_UPLOAD_BYTES,
  MusicStore,
  getAudioMimeTypeByExt,
  musicStore as defaultMusicStore,
} from '../music/musicStore.ts';

function safeDecodeHeader(raw: string | string[] | undefined): string {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val) return '';
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

export function createMusicRouter(options: { store?: MusicStore } = {}): Router {
  const router = Router();
  const store = options.store ?? defaultMusicStore;

  // --- Public playlist endpoint ---
  router.get('/playlist', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.json(store.getPublicPlaylist());
  });

  // --- Public audio file streaming with HTTP Range support (smooth seeking & looping) ---
  router.get('/file/:filename', (req, res) => {
    const filename = String(req.params.filename || '');
    const filePath = store.getUploadFilePath(filename);
    if (!filePath) {
      res.status(404).json({ error: 'TRACK_NOT_FOUND', message: 'Fichier audio introuvable.' });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = getAudioMimeTypeByExt(ext) ?? 'application/octet-stream';
    const stat = fs.statSync(filePath);
    const total = stat.size;
    const rangeHeader = req.headers.range;

    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(filePath).pipe(res);
  });

  // --- Admin music management routes ---
  router.get('/admin/overview', requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(store.getAdminOverview());
  });

  router.patch('/admin/settings', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const overview = store.updateSettings(
        {
          enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
          defaultVolume:
            typeof req.body?.defaultVolume === 'number' ? req.body.defaultVolume : undefined,
          loop: typeof req.body?.loop === 'boolean' ? req.body.loop : undefined,
        },
        ctx.user.email,
      );
      res.json(overview);
    } catch (err) {
      res.status(400).json({
        error: 'MUSIC_SETTINGS_ERROR',
        message: err instanceof Error ? err.message : 'Impossible de mettre à jour les réglages audio.',
      });
    }
  });

  router.post('/admin/tracks', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const rawDur = Number(req.body?.durationSec);
      const track = store.addUrlTrack(
        {
          title: String(req.body?.title ?? ''),
          artist: typeof req.body?.artist === 'string' ? req.body.artist : undefined,
          url: String(req.body?.url ?? ''),
          durationSec: Number.isFinite(rawDur) && rawDur > 0 ? rawDur : undefined,
          enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : true,
        },
        ctx.user.email,
      );
      res.status(201).json({ track, overview: store.getAdminOverview() });
    } catch (err) {
      res.status(400).json({
        error: 'MUSIC_ADD_ERROR',
        message: err instanceof Error ? err.message : 'Impossible d’ajouter le morceau.',
      });
    }
  });

  router.post(
    '/admin/upload',
    requireAdmin,
    express.raw({ type: () => true, limit: MAX_AUDIO_UPLOAD_BYTES }),
    (req, res) => {
      try {
        const ctx = getReqAuth(req)!;
        const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const originalFileName = safeDecodeHeader(req.headers['x-track-filename']) || 'morceau.mp3';
        const title = safeDecodeHeader(req.headers['x-track-title']) || path.parse(originalFileName).name;
        const artist = safeDecodeHeader(req.headers['x-track-artist']) || undefined;
        const durationHeader = Number(safeDecodeHeader(req.headers['x-track-duration']));
        const track = store.addUploadedTrack(
          {
            title,
            artist,
            originalFileName,
            buffer: bodyBuf,
            durationSec: Number.isFinite(durationHeader) && durationHeader > 0 ? durationHeader : undefined,
          },
          ctx.user.email,
        );
        res.status(201).json({ track, overview: store.getAdminOverview() });
      } catch (err) {
        res.status(400).json({
          error: 'MUSIC_UPLOAD_ERROR',
          message: err instanceof Error ? err.message : 'Impossible d’importer le fichier audio.',
        });
      }
    },
  );

  router.patch('/admin/tracks/:id', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const rawDur = Number(req.body?.durationSec);
      const track = store.updateTrack(
        String(req.params.id || ''),
        {
          title: typeof req.body?.title === 'string' ? req.body.title : undefined,
          artist: typeof req.body?.artist === 'string' ? req.body.artist : undefined,
          enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
          durationSec: Number.isFinite(rawDur) && rawDur > 0 ? rawDur : undefined,
        },
        ctx.user.email,
      );
      res.json({ track, overview: store.getAdminOverview() });
    } catch (err) {
      res.status(404).json({
        error: 'MUSIC_UPDATE_ERROR',
        message: err instanceof Error ? err.message : 'Morceau introuvable.',
      });
    }
  });

  router.post('/admin/tracks/:id/move', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const direction = req.body?.direction === 'up' ? 'up' : 'down';
      const overview = store.moveTrack(String(req.params.id || ''), direction, ctx.user.email);
      res.json(overview);
    } catch (err) {
      res.status(404).json({
        error: 'MUSIC_MOVE_ERROR',
        message: err instanceof Error ? err.message : 'Impossible de réordonner le morceau.',
      });
    }
  });

  router.post('/admin/tracks/:id/first', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const overview = store.setTrackFirst(String(req.params.id || ''), ctx.user.email);
      res.json(overview);
    } catch (err) {
      res.status(404).json({
        error: 'MUSIC_FIRST_ERROR',
        message: err instanceof Error ? err.message : 'Impossible de définir ce morceau en premier.',
      });
    }
  });

  router.delete('/admin/tracks/:id', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const overview = store.deleteTrack(String(req.params.id || ''), ctx.user.email);
      res.json(overview);
    } catch (err) {
      res.status(404).json({
        error: 'MUSIC_DELETE_ERROR',
        message: err instanceof Error ? err.message : 'Impossible de supprimer le morceau.',
      });
    }
  });

  return router;
}
