export const DEFAULT_MUSIC_VOLUME = 0.6;
export const DEFAULT_MUSIC_TRACK_ID = 'default-ambient-piano';
export const DEFAULT_MUSIC_TRACK_URL = '/assets/aistudio/ssstik.io_1798422343433_326b4dca.mp3';
export const DEFAULT_MUSIC_TRACK_DURATION_SEC = 64.86;
export const DEFAULT_MUSIC_TRACK_SIZE_BYTES = 1038254;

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
