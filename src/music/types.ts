export const DEFAULT_MUSIC_VOLUME = 0.6;
export const DEFAULT_MUSIC_TRACK_ID = 'default-ambient-piano';
export const DEFAULT_MUSIC_TRACK_URL = '/assets/aistudio/ssstik.io_1798422343433_326b4dca.mp3';
export const DEFAULT_MUSIC_TRACK_DURATION_SEC = 64.86;
export const DEFAULT_MUSIC_TRACK_SIZE_BYTES = 1038254;

export const DEFAULT_BUNDLED_TRACKS = [
  {
    id: DEFAULT_MUSIC_TRACK_ID,
    title: 'Ambiance Piano — CRYPTOSCAN IA',
    artist: 'CRYPTOSCAN Audio',
    url: DEFAULT_MUSIC_TRACK_URL,
    fileName: 'ssstik.io_1798422343433_326b4dca.mp3',
    mimeType: 'audio/mpeg',
    sizeBytes: DEFAULT_MUSIC_TRACK_SIZE_BYTES,
    durationSec: DEFAULT_MUSIC_TRACK_DURATION_SEC,
    isDefault: true,
    order: 0,
  },
  {
    id: 'bundled-nethala-fi-rassi',
    title: 'Nethala Fi Rassi',
    artist: 'Djalil Palermo ft RDB',
    url: '/assets/aistudio/Djalil_Palermo_ft_RDB_-_Nethala_Fi_Rassi__Official_Music_Video__c9f587e1.mp3',
    fileName: 'Djalil_Palermo_ft_RDB_-_Nethala_Fi_Rassi__Official_Music_Video__c9f587e1.mp3',
    mimeType: 'audio/mpeg',
    sizeBytes: 3552741,
    durationSec: 207.17,
    isDefault: false,
    order: 1,
  },
  {
    id: 'bundled-skati',
    title: 'سكاتي',
    artist: 'CRYPTOSCAN Audio',
    url: '/assets/aistudio/______94a82ba4.mp3',
    fileName: '______94a82ba4.mp3',
    mimeType: 'audio/mpeg',
    sizeBytes: 4506435,
    durationSec: 270.05,
    isDefault: false,
    order: 2,
  },
] as const;

export type MusicTrackSource = 'bundled' | 'upload' | 'url';

export interface MusicTrackDto {
  id: string;
  title: string;
  artist: string;
  url: string;
  source: MusicTrackSource;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  durationSec?: number;
  enabled: boolean;
  isDefault: boolean;
  order: number;
  addedBy: string;
  createdAtUtc: string;
}

export interface PublicMusicPlaylistDto {
  enabled: boolean;
  defaultVolume: number;
  loop: boolean;
  tracks: MusicTrackDto[];
  updatedAtUtc: string;
  updatedBy: string;
}

export interface AdminMusicOverviewDto {
  enabled: boolean;
  defaultVolume: number;
  loop: boolean;
  tracks: MusicTrackDto[];
  updatedAtUtc: string;
  updatedBy: string;
  storageReady: boolean;
  storageDirHint: string;
}

export interface CloudMusicConfig {
  enabled: boolean;
  defaultVolume: number;
  urlTracks: Array<{
    id: string;
    title: string;
    artist: string;
    url: string;
    durationSec?: number;
    enabled: boolean;
    order: number;
    addedBy: string;
    createdAtUtc: string;
  }>;
}

export function formatAudioTime(seconds: number | undefined | null): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function mergeMissingBundledTracks<
  T extends { id: string; url: string; order?: number },
>(
  existing: readonly T[],
  createFromSeed: (
    seed: (typeof DEFAULT_BUNDLED_TRACKS)[number],
    order: number,
  ) => T,
): T[] {
  const seenIds = new Set(existing.map((t) => t.id));
  const seenUrls = new Set(existing.map((t) => t.url));
  const merged = [...existing];
  let nextOrder =
    merged.reduce(
      (max, t, idx) => Math.max(max, typeof t.order === 'number' ? t.order : idx),
      -1,
    ) + 1;
  for (const seed of DEFAULT_BUNDLED_TRACKS) {
    if (seenIds.has(seed.id) || seenUrls.has(seed.url)) continue;
    merged.push(createFromSeed(seed, nextOrder++));
  }
  return merged;
}
