import { apiUrl, getFetchCredentials, parseJsonResponseSafely } from '../config/apiConfig.ts';
import { getAuthHeaders } from './saasApi.ts';
import type {
  AdminMusicOverviewDto,
  MusicTrackDto,
  PublicMusicPlaylistDto,
} from '../music/types.ts';

async function musicFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), {
    ...init,
    credentials: getFetchCredentials(),
    headers: {
      Accept: 'application/json',
      ...(init?.body && !(init.body instanceof ArrayBuffer) && !ArrayBuffer.isView(init.body)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...getAuthHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  const data = await parseJsonResponseSafely<T & { message?: string; error?: string }>(res);
  if (!res.ok) {
    throw new Error(data.message || data.error || `Erreur HTTP ${res.status}`);
  }
  return data;
}

export function notifyMusicUpdated(): void {
  window.dispatchEvent(new CustomEvent('novexia:music-updated'));
}

export function probeAudioDuration(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    try {
      const objUrl = URL.createObjectURL(file);
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      const cleanup = () => {
        clearTimeout(timer);
        audio.removeAttribute('src');
        URL.revokeObjectURL(objUrl);
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve(undefined);
      }, 4000);
      audio.addEventListener('loadedmetadata', () => {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.duration * 100) / 100 : undefined;
        cleanup();
        resolve(dur);
      });
      audio.addEventListener('error', () => {
        cleanup();
        resolve(undefined);
      });
      audio.src = objUrl;
    } catch {
      resolve(undefined);
    }
  });
}

export const musicApi = {
  getPlaylist(): Promise<PublicMusicPlaylistDto> {
    return musicFetch('/api/music/playlist');
  },

  getAdminOverview(): Promise<AdminMusicOverviewDto> {
    return musicFetch('/api/music/admin/overview');
  },

  updateSettings(patch: {
    enabled?: boolean;
    defaultVolume?: number;
    loop?: boolean;
  }): Promise<AdminMusicOverviewDto> {
    return musicFetch('/api/music/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  addUrlTrack(input: {
    title: string;
    artist?: string;
    url: string;
    durationSec?: number;
    enabled?: boolean;
  }): Promise<{ track: MusicTrackDto; overview: AdminMusicOverviewDto }> {
    return musicFetch('/api/music/admin/tracks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async uploadTrackFile(input: {
    title: string;
    artist?: string;
    file: File;
    durationSec?: number;
    onProgress?: (percent: number) => void;
  }): Promise<{ track: MusicTrackDto; overview: AdminMusicOverviewDto }> {
    const durationSec = input.durationSec ?? (await probeAudioDuration(input.file));
    const url = apiUrl('/api/music/admin/upload');
    const authHeaders = getAuthHeaders();

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.withCredentials = getFetchCredentials() === 'include';
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.setRequestHeader('Content-Type', input.file.type || 'application/octet-stream');
      xhr.setRequestHeader('X-Track-Filename', encodeURIComponent(input.file.name || 'morceau.mp3'));
      xhr.setRequestHeader('X-Track-Title', encodeURIComponent(input.title || input.file.name));
      xhr.setRequestHeader('X-Track-Artist', encodeURIComponent(input.artist || 'CRYPTOSCAN Audio'));
      if (durationSec && Number.isFinite(durationSec) && durationSec > 0) {
        xhr.setRequestHeader('X-Track-Duration', String(durationSec));
      }
      for (const [k, v] of Object.entries(authHeaders)) {
        xhr.setRequestHeader(k, v);
      }

      xhr.upload.addEventListener('progress', (evt) => {
        if (evt.lengthComputable && input.onProgress) {
          input.onProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
        }
      });

      xhr.addEventListener('load', () => {
        let parsed: { track?: MusicTrackDto; overview?: AdminMusicOverviewDto; message?: string; error?: string } = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {
          // Non-JSON response
        }
        if (xhr.status >= 200 && xhr.status < 300 && parsed.track && parsed.overview) {
          input.onProgress?.(100);
          resolve({ track: parsed.track, overview: parsed.overview });
        } else {
          reject(new Error(parsed.message || parsed.error || `Échec de l’envoi (HTTP ${xhr.status}).`));
        }
      });

      xhr.addEventListener('error', () => {
        reject(new Error('Erreur réseau pendant l’envoi du fichier audio.'));
      });

      xhr.addEventListener('abort', () => {
        reject(new Error('Envoi annulé.'));
      });

      xhr.send(input.file);
    });
  },

  updateTrack(
    id: string,
    patch: { title?: string; artist?: string; enabled?: boolean; durationSec?: number },
  ): Promise<{ track: MusicTrackDto; overview: AdminMusicOverviewDto }> {
    return musicFetch(`/api/music/admin/tracks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  moveTrack(id: string, direction: 'up' | 'down'): Promise<AdminMusicOverviewDto> {
    return musicFetch(`/api/music/admin/tracks/${encodeURIComponent(id)}/move`, {
      method: 'POST',
      body: JSON.stringify({ direction }),
    });
  },

  setTrackFirst(id: string): Promise<AdminMusicOverviewDto> {
    return musicFetch(`/api/music/admin/tracks/${encodeURIComponent(id)}/first`, {
      method: 'POST',
    });
  },

  deleteTrack(id: string): Promise<AdminMusicOverviewDto> {
    return musicFetch(`/api/music/admin/tracks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
};
