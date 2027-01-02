import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_BUNDLED_TRACKS,
  DEFAULT_MUSIC_TRACK_DURATION_SEC,
  DEFAULT_MUSIC_TRACK_ID,
  DEFAULT_MUSIC_TRACK_SIZE_BYTES,
  DEFAULT_MUSIC_TRACK_URL,
  DEFAULT_MUSIC_VOLUME,
  type AdminMusicOverviewDto,
  type MusicTrackDto,
  type PublicMusicPlaylistDto,
} from '../../src/music/types.ts';

interface MusicDatabase {
  version: number;
  enabled: boolean;
  defaultVolume: number;
  loop: boolean;
  tracks: MusicTrackDto[];
  updatedAtUtc: string;
  updatedBy: string;
}

const STORE_PATH = path.resolve(process.cwd(), 'data', 'music-store.json');
const MIRROR_PATH = path.resolve(process.cwd(), 'data', 'backups', 'music-store.json');
const UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'music');

const ALLOWED_EXTENSIONS: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
};

export const MAX_AUDIO_UPLOAD_BYTES = 25 * 1024 * 1024;

function nowIso(): string {
  return new Date().toISOString();
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MUSIC_VOLUME;
  return Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;
}

function clampDuration(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 86_400) {
    return undefined;
  }
  return Math.round(value * 100) / 100;
}

function sanitizeText(raw: string, maxLen: number, fallback: string): string {
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
  return cleaned || fallback;
}

export function isSafeAudioUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1000) return false;
  if (trimmed.startsWith('/assets/') || trimmed.startsWith('/api/music/file/')) {
    return !trimmed.includes('..');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function getAudioMimeTypeByExt(ext: string): string | null {
  return ALLOWED_EXTENSIONS[ext.toLowerCase()] ?? null;
}

export function isAllowedSafeAudioFilename(filename: string): boolean {
  const base = path.basename(filename);
  if (base !== filename) return false;
  if (!/^[a-zA-Z0-9._-]{4,140}$/.test(base)) return false;
  const ext = path.extname(base).toLowerCase();
  return ext in ALLOWED_EXTENSIONS;
}

function resolveBundledSizeBytes(url = DEFAULT_MUSIC_TRACK_URL, fallback = DEFAULT_MUSIC_TRACK_SIZE_BYTES): number {
  try {
    const full = path.resolve(process.cwd(), 'public', url.replace(/^\/+/, ''));
    if (fs.existsSync(full)) {
      return fs.statSync(full).size;
    }
  } catch {
    // Fallback to known size
  }
  return fallback;
}

function buildDefaultTracks(): MusicTrackDto[] {
  const createdAtUtc = nowIso();
  return DEFAULT_BUNDLED_TRACKS.map((t) => ({
    id: t.id,
    title: t.title,
    artist: t.artist,
    url: t.url,
    source: 'bundled' as const,
    fileName: t.fileName,
    mimeType: t.mimeType,
    sizeBytes: resolveBundledSizeBytes(t.url, t.sizeBytes),
    durationSec: t.durationSec,
    enabled: true,
    isDefault: t.isDefault,
    order: t.order,
    addedBy: 'system',
    createdAtUtc,
  }));
}

function defaultDb(): MusicDatabase {
  return {
    version: 1,
    enabled: true,
    defaultVolume: DEFAULT_MUSIC_VOLUME,
    loop: true,
    tracks: buildDefaultTracks(),
    updatedAtUtc: nowIso(),
    updatedBy: 'system',
  };
}

export class MusicStore {
  private readonly diskDisabled: boolean;
  private db: MusicDatabase;
  private storageReady = true;

  constructor(options: { disableDisk?: boolean } = {}) {
    this.diskDisabled = options.disableDisk ?? process.env.NOVEXIA_DISABLE_DISK_STORE === '1';
    const loaded = this.loadFromDisk();
    this.db = loaded.db;
    this.normalizeOrders();
    this.ensureStorageDirs();
    // Always persist initial seeded music-store.json so the default track exists on disk immediately
    if (!this.diskDisabled && !loaded.fromDisk) {
      this.persist();
    }
  }

  private ensureStorageDirs(): void {
    if (this.diskDisabled) {
      this.storageReady = true;
      return;
    }
    try {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
      fs.mkdirSync(path.dirname(MIRROR_PATH), { recursive: true });
      this.storageReady = true;
    } catch {
      this.storageReady = false;
    }
  }

  private loadFromDisk(): { db: MusicDatabase; fromDisk: boolean } {
    if (this.diskDisabled) return { db: defaultDb(), fromDisk: false };
    for (const candidate of [STORE_PATH, MIRROR_PATH]) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const raw = fs.readFileSync(candidate, 'utf8');
        if (!raw.trim()) continue;
        const parsed = JSON.parse(raw) as Partial<MusicDatabase>;
        const rawTracks = Array.isArray(parsed.tracks)
          ? parsed.tracks.filter((t) => t && typeof t.url === 'string' && isSafeAudioUrl(t.url))
          : [];
        // Filter out uploaded tracks whose physical file disappeared from disk
        const verifiedTracks = rawTracks.filter((t) => {
          if (t.source === 'upload' && t.fileName) {
            return Boolean(this.getUploadFilePath(t.fileName));
          }
          return true;
        });
        // Ensure bundled tracks preserve real duration/size metadata
        const bundledById = new Map<string, (typeof DEFAULT_BUNDLED_TRACKS)[number]>(
          DEFAULT_BUNDLED_TRACKS.map((b) => [b.id, b]),
        );
        const tracks = verifiedTracks.map((t) => {
          const bundled = bundledById.get(t.id);
          if (bundled && (!t.durationSec || !t.sizeBytes)) {
            return {
              ...t,
              durationSec: t.durationSec ?? bundled.durationSec,
              sizeBytes: t.sizeBytes ?? resolveBundledSizeBytes(bundled.url, bundled.sizeBytes),
            };
          }
          if (t.id === DEFAULT_MUSIC_TRACK_ID && (!t.durationSec || !t.sizeBytes)) {
            return {
              ...t,
              durationSec: t.durationSec ?? DEFAULT_MUSIC_TRACK_DURATION_SEC,
              sizeBytes: t.sizeBytes ?? resolveBundledSizeBytes(),
            };
          }
          return t;
        });
        return {
          db: {
            version: 1,
            enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
            defaultVolume:
              typeof parsed.defaultVolume === 'number'
                ? clampVolume(parsed.defaultVolume)
                : DEFAULT_MUSIC_VOLUME,
            loop: typeof parsed.loop === 'boolean' ? parsed.loop : true,
            tracks,
            updatedAtUtc: typeof parsed.updatedAtUtc === 'string' ? parsed.updatedAtUtc : nowIso(),
            updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : 'system',
          },
          fromDisk: true,
        };
      } catch {
        // Fallback to mirror or defaultDb
      }
    }
    return { db: defaultDb(), fromDisk: false };
  }

  private persist(): void {
    if (this.diskDisabled) return;
    try {
      const serialized = JSON.stringify(this.db, null, 2);
      fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
      const tmp = `${STORE_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, serialized, 'utf8');
      fs.renameSync(tmp, STORE_PATH);

      fs.mkdirSync(path.dirname(MIRROR_PATH), { recursive: true });
      const mirrorTmp = `${MIRROR_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(mirrorTmp, serialized, 'utf8');
      fs.renameSync(mirrorTmp, MIRROR_PATH);
      this.storageReady = true;
    } catch {
      this.storageReady = false;
    }
  }

  private normalizeOrders(): void {
    this.db.tracks.sort((a, b) => a.order - b.order);
    this.db.tracks.forEach((t, idx) => {
      t.order = idx;
    });
  }

  private reindexInPlace(): void {
    this.db.tracks.forEach((t, idx) => {
      t.order = idx;
    });
  }

  getUploadFilePath(filename: string): string | null {
    if (!isAllowedSafeAudioFilename(filename)) return null;
    const resolved = path.resolve(UPLOAD_DIR, filename);
    if (!resolved.startsWith(UPLOAD_DIR + path.sep)) return null;
    return fs.existsSync(resolved) ? resolved : null;
  }

  getPublicPlaylist(): PublicMusicPlaylistDto {
    const enabledTracks = this.db.tracks
      .filter((t) => {
        if (!t.enabled) return false;
        if (t.source === 'upload' && t.fileName && !this.diskDisabled) {
          return Boolean(this.getUploadFilePath(t.fileName));
        }
        return true;
      })
      .sort((a, b) => a.order - b.order)
      .map((t) => ({ ...t }));
    return {
      enabled: this.db.enabled,
      defaultVolume: this.db.defaultVolume,
      loop: this.db.loop,
      tracks: enabledTracks,
      updatedAtUtc: this.db.updatedAtUtc,
      updatedBy: this.db.updatedBy,
    };
  }

  getAdminOverview(): AdminMusicOverviewDto {
    return {
      enabled: this.db.enabled,
      defaultVolume: this.db.defaultVolume,
      loop: this.db.loop,
      tracks: [...this.db.tracks].sort((a, b) => a.order - b.order).map((t) => ({ ...t })),
      updatedAtUtc: this.db.updatedAtUtc,
      updatedBy: this.db.updatedBy,
      storageReady: this.storageReady,
      storageDirHint: 'data/music',
    };
  }

  updateSettings(
    patch: { enabled?: boolean; defaultVolume?: number; loop?: boolean },
    adminEmail: string,
  ): AdminMusicOverviewDto {
    if (typeof patch.enabled === 'boolean') this.db.enabled = patch.enabled;
    if (typeof patch.defaultVolume === 'number') this.db.defaultVolume = clampVolume(patch.defaultVolume);
    if (typeof patch.loop === 'boolean') this.db.loop = patch.loop;
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return this.getAdminOverview();
  }

  addUrlTrack(
    input: { title: string; artist?: string; url: string; durationSec?: number; enabled?: boolean },
    adminEmail: string,
  ): MusicTrackDto {
    const rawUrl = String(input.url ?? '').trim();
    if (!isSafeAudioUrl(rawUrl)) {
      throw new Error('URL audio invalide. Utilisez un lien HTTPS direct (MP3, WAV, OGG, M4A, WEBM).');
    }
    const track: MusicTrackDto = {
      id: `trk-${crypto.randomBytes(6).toString('hex')}`,
      title: sanitizeText(String(input.title ?? ''), 120, 'Nouveau morceau'),
      artist: sanitizeText(String(input.artist ?? ''), 80, 'CRYPTOSCAN Audio'),
      url: rawUrl,
      source: 'url',
      durationSec: clampDuration(input.durationSec),
      enabled: typeof input.enabled === 'boolean' ? input.enabled : true,
      isDefault: false,
      order: this.db.tracks.length,
      addedBy: adminEmail,
      createdAtUtc: nowIso(),
    };
    this.db.tracks.push(track);
    this.reindexInPlace();
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return { ...track };
  }

  addUploadedTrack(
    input: {
      title: string;
      artist?: string;
      originalFileName: string;
      buffer: Buffer;
      durationSec?: number;
    },
    adminEmail: string,
  ): MusicTrackDto {
    if (!input.buffer || input.buffer.length === 0) {
      throw new Error('Fichier audio vide.');
    }
    if (input.buffer.length > MAX_AUDIO_UPLOAD_BYTES) {
      throw new Error('Fichier trop volumineux (maximum 25 Mo).');
    }
    const ext = path.extname(String(input.originalFileName || '')).toLowerCase() || '.mp3';
    const mimeType = getAudioMimeTypeByExt(ext);
    if (!mimeType) {
      throw new Error('Format audio non supporté. Formats acceptés : MP3, WAV, OGG, M4A, AAC, WEBM, FLAC.');
    }
    const safeBase =
      path
        .basename(String(input.originalFileName || 'track'), ext)
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .replace(/-+/g, '-')
        .slice(0, 48) || 'track';
    const storedName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeBase}${ext}`;
    if (!this.diskDisabled) {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      const targetPath = path.join(UPLOAD_DIR, storedName);
      fs.writeFileSync(targetPath, input.buffer);
      // Verify file genuinely exists and matches uploaded byte length
      const written = fs.statSync(targetPath);
      if (!written.isFile() || written.size !== input.buffer.length) {
        try {
          fs.unlinkSync(targetPath);
        } catch {
          // Ignore cleanup error
        }
        throw new Error('La sauvegarde du fichier audio sur le serveur a échoué.');
      }
    }
    const track: MusicTrackDto = {
      id: `trk-${crypto.randomBytes(6).toString('hex')}`,
      title: sanitizeText(String(input.title ?? ''), 120, safeBase),
      artist: sanitizeText(String(input.artist ?? ''), 80, 'CRYPTOSCAN Audio'),
      url: `/api/music/file/${storedName}`,
      source: 'upload',
      fileName: storedName,
      mimeType,
      sizeBytes: input.buffer.length,
      durationSec: clampDuration(input.durationSec),
      enabled: true,
      isDefault: false,
      order: this.db.tracks.length,
      addedBy: adminEmail,
      createdAtUtc: nowIso(),
    };
    this.db.tracks.push(track);
    this.reindexInPlace();
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return { ...track };
  }

  updateTrack(
    id: string,
    patch: { title?: string; artist?: string; enabled?: boolean; durationSec?: number },
    adminEmail: string,
  ): MusicTrackDto {
    const track = this.db.tracks.find((t) => t.id === id);
    if (!track) throw new Error('Morceau introuvable.');
    if (typeof patch.title === 'string') {
      track.title = sanitizeText(patch.title, 120, track.title);
    }
    if (typeof patch.artist === 'string') {
      track.artist = sanitizeText(patch.artist, 80, track.artist);
    }
    if (typeof patch.enabled === 'boolean') {
      track.enabled = patch.enabled;
    }
    const dur = clampDuration(patch.durationSec);
    if (dur !== undefined) {
      track.durationSec = dur;
    }
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return { ...track };
  }

  moveTrack(id: string, direction: 'up' | 'down', adminEmail: string): AdminMusicOverviewDto {
    this.normalizeOrders();
    const idx = this.db.tracks.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error('Morceau introuvable.');
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= this.db.tracks.length) {
      return this.getAdminOverview();
    }
    const [item] = this.db.tracks.splice(idx, 1);
    this.db.tracks.splice(targetIdx, 0, item!);
    this.reindexInPlace();
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return this.getAdminOverview();
  }

  setTrackFirst(id: string, adminEmail: string): AdminMusicOverviewDto {
    this.normalizeOrders();
    const idx = this.db.tracks.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error('Morceau introuvable.');
    const [item] = this.db.tracks.splice(idx, 1);
    this.db.tracks.unshift(item!);
    this.db.tracks.forEach((t, i) => {
      t.order = i;
      t.isDefault = i === 0;
    });
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return this.getAdminOverview();
  }

  deleteTrack(id: string, adminEmail: string): AdminMusicOverviewDto {
    const idx = this.db.tracks.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error('Morceau introuvable.');
    const [removed] = this.db.tracks.splice(idx, 1);
    if (removed && removed.source === 'upload' && removed.fileName && !this.diskDisabled) {
      const filePath = this.getUploadFilePath(removed.fileName);
      if (filePath) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // Ignore file removal error
        }
      }
    }
    this.reindexInPlace();
    if (this.db.tracks.length > 0 && !this.db.tracks.some((t) => t.isDefault)) {
      this.db.tracks[0]!.isDefault = true;
    }
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return this.getAdminOverview();
  }
}

export const musicStore = new MusicStore();
