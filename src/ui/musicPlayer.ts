import { el } from './dom.ts';
import { musicApi } from '../services/musicApi.ts';
import { loadPublicAppConfigFromFirestore } from '../services/firestoreSync.ts';
import {
  subscribeAppConfig,
  subscribeMusicTracks,
  type PersistentMusicTrack,
} from '../services/firebasePersistence.ts';
import { isPermanentPublicUrl } from '../services/persistenceCore.ts';
import {
  DEFAULT_BUNDLED_TRACKS,
  DEFAULT_MUSIC_VOLUME,
  formatAudioTime,
  mergeMissingBundledTracks,
  type MusicTrackDto,
} from '../music/types.ts';

const PREFS_KEY = 'novexia_music_prefs_v1';

interface MusicPrefs {
  volume: number;
  muted: boolean;
  userPaused: boolean;
  repeatOne: boolean;
  trackId: string | null;
  minimized: boolean;
  hidden: boolean;
  dockSide: 'left' | 'right';
  posX: number | null;
  posY: number | null;
}

const BUNDLED_FALLBACK_TRACKS: MusicTrackDto[] = DEFAULT_BUNDLED_TRACKS.map((t) => ({
  id: t.id,
  title: t.title,
  artist: t.artist,
  url: t.url,
  source: 'bundled' as const,
  fileName: t.fileName,
  mimeType: t.mimeType,
  sizeBytes: t.sizeBytes,
  durationSec: t.durationSec,
  enabled: true,
  isDefault: t.isDefault,
  order: t.order,
  addedBy: 'system',
  createdAtUtc: '',
}));

function loadPrefs(): MusicPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<MusicPrefs>;
      const vol =
        typeof p.volume === 'number' && Number.isFinite(p.volume)
          ? Math.max(0, Math.min(1, p.volume))
          : DEFAULT_MUSIC_VOLUME;
      const posX =
        typeof p.posX === 'number' && Number.isFinite(p.posX) ? Math.round(p.posX) : null;
      const posY =
        typeof p.posY === 'number' && Number.isFinite(p.posY) ? Math.round(p.posY) : null;
      return {
        volume: vol,
        muted: Boolean(p.muted),
        userPaused: Boolean(p.userPaused),
        repeatOne: Boolean(p.repeatOne),
        trackId: typeof p.trackId === 'string' ? p.trackId : null,
        minimized: Boolean(p.minimized),
        hidden: Boolean(p.hidden),
        dockSide: p.dockSide === 'left' ? 'left' : 'right',
        posX,
        posY,
      };
    }
  } catch {
    // Ignore storage restrictions
  }
  return {
    volume: DEFAULT_MUSIC_VOLUME,
    muted: false,
    userPaused: false,
    repeatOne: false,
    trackId: null,
    minimized: false,
    hidden: false,
    dockSide: 'right',
    posX: null,
    posY: null,
  };
}

function savePrefs(prefs: MusicPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage restrictions
  }
}

function createIconSvg(pathD: string, viewBox = '0 0 24 24', cls = 'w-4 h-4'): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('class', cls);
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', pathD);
  svg.appendChild(p);
  return svg;
}

const ICON_PLAY = 'M8 5.14v14l11-7-11-7z';
const ICON_PAUSE = 'M6 5h4v14H6V5zm8 0h4v14h-4V5z';
const ICON_PREV = 'M6 6h2v12H6V6zm3.5 6l8.5 6V6l-8.5 6z';
const ICON_NEXT = 'M16 6h2v12h-2V6zM6 18l8.5-6L6 6v12z';
const ICON_VOL_ON = 'M3 10v4h4l5 5V5L7 10H3zm13.5 2c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z';
const ICON_VOL_OFF = 'M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z';
const ICON_LOOP = 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z';
const ICON_PLAYLIST = 'M3 10h11v2H3v-2zm0-4h11v2H3V6zm0 8h7v2H3v-2zm13-1v8l6-4-6-4z';
const ICON_CHEVRON_DOWN = 'M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z';
const ICON_CHEVRON_UP = 'M7.41 15.41L12 10.83l4.59 4.58L18 14l-6-6-6 6z';
const ICON_CHEVRON_LEFT = 'M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z';
const ICON_CHEVRON_RIGHT = 'M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z';
const ICON_GRIP = 'M9 5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM9 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM9 16a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z';
const ICON_NOTE = 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z';

export class AmbientMusicPlayer {
  readonly element: HTMLElement;
  private readonly audio: HTMLAudioElement;
  private tracks: MusicTrackDto[] = [...BUNDLED_FALLBACK_TRACKS];
  private currentIndex = 0;
  private musicEnabled = true;
  private isPlaying = false;
  private playlistOpen = false;
  private seeking = false;
  private dragSuppressClick = false;
  private activeDragCleanup: (() => void) | null = null;
  private prefs: MusicPrefs;
  private autoplayUnlockBound = false;
  private disposed = false;
  private unsubFirestoreTracks: (() => void) | null = null;
  private unsubFirestoreConfig: (() => void) | null = null;
  private hasFirestoreTracks = false;

  private readonly handleUpdated = () => {
    void this.refreshPlaylist(true);
  };

  private readonly handleResize = () => {
    if (this.prefs.hidden || this.prefs.posX !== null || this.prefs.posY !== null) {
      this.applyPosition();
    }
  };

  private readonly handleFirstInteraction = (e: Event) => {
    if (this.disposed || this.prefs.userPaused || !this.musicEnabled || this.isPlaying) {
      this.detachAutoplayUnlock();
      return;
    }
    const target = e.target as Node | null;
    if (target && this.element.contains(target)) {
      return;
    }
    this.detachAutoplayUnlock();
    void this.tryPlay();
  };

  constructor() {
    this.prefs = loadPrefs();
    this.element = el(
      'aside',
      'fixed z-40 flex flex-col select-none pointer-events-none',
    );
    this.element.setAttribute('aria-label', 'Lecteur de musique d’ambiance');
    this.element.setAttribute('data-music-player', '1');

    this.audio = document.createElement('audio');
    this.audio.preload = 'auto';
    this.audio.volume = this.prefs.volume;
    this.audio.muted = this.prefs.muted;
    this.audio.loop = true;

    this.audio.addEventListener('play', () => {
      this.isPlaying = true;
      this.render();
    });
    this.audio.addEventListener('pause', () => {
      this.isPlaying = false;
      this.render();
    });
    this.audio.addEventListener('timeupdate', () => {
      this.updateProgressDom();
    });
    this.audio.addEventListener('loadedmetadata', () => {
      this.updateProgressDom();
    });
    this.audio.addEventListener('durationchange', () => {
      this.updateProgressDom();
    });
    this.audio.addEventListener('ended', () => {
      if (this.tracks.length === 0) return;
      if (this.prefs.repeatOne || this.tracks.length === 1) {
        this.audio.currentTime = 0;
        void this.tryPlay();
      } else {
        this.currentIndex = (this.currentIndex + 1) % this.tracks.length;
        this.prefs.trackId = this.getCurrentTrack()?.id ?? null;
        savePrefs(this.prefs);
        this.loadCurrentTrack(true);
      }
    });
    this.audio.addEventListener('error', () => {
      if (this.tracks.length > 1) {
        const nextIdx = (this.currentIndex + 1) % this.tracks.length;
        if (nextIdx !== this.currentIndex) {
          this.currentIndex = nextIdx;
          this.loadCurrentTrack(!this.prefs.userPaused);
        }
      } else {
        this.isPlaying = false;
        this.render();
      }
    });

    this.loadCurrentTrack(false);
    this.render();

    window.addEventListener('novexia:music-updated', this.handleUpdated);
    window.addEventListener('resize', this.handleResize, { passive: true });
    if (!this.prefs.userPaused) {
      void this.tryPlay();
    }
    this.startFirestoreRealtimeSync();
    void this.refreshPlaylist(false);
  }

  private startFirestoreRealtimeSync(): void {
    try {
      this.unsubFirestoreTracks = subscribeMusicTracks((docs) => {
        if (this.disposed) return;
        const validDocs = docs.filter((t) => isPermanentPublicUrl(t.url, true));
        if (validDocs.length === 0) {
          this.hasFirestoreTracks = false;
          return;
        }
        this.hasFirestoreTracks = true;
        this.applyFirestoreTracks(validDocs);
      });
    } catch {
      // Non-fatal fallback to backend API / bundled track
    }
    try {
      this.unsubFirestoreConfig = subscribeAppConfig((cfg) => {
        if (this.disposed || !cfg) return;
        const ms = cfg.musicSettings;
        const mc = cfg.musicConfig;
        let changed = false;
        if (typeof ms?.enabled === 'boolean' && ms.enabled !== this.musicEnabled) {
          this.musicEnabled = ms.enabled;
          changed = true;
        } else if (typeof mc?.enabled === 'boolean' && mc.enabled !== this.musicEnabled) {
          this.musicEnabled = mc.enabled;
          changed = true;
        }
        const defVol =
          typeof ms?.defaultVolume === 'number'
            ? ms.defaultVolume
            : typeof mc?.defaultVolume === 'number'
              ? mc.defaultVolume
              : null;
        if (defVol !== null && Number.isFinite(defVol) && !window.localStorage.getItem(PREFS_KEY)) {
          const clamped = Math.max(0, Math.min(1, defVol));
          this.prefs.volume = clamped;
          this.audio.volume = clamped;
          changed = true;
        }
        if (changed) {
          if (!this.musicEnabled) {
            this.audio.pause();
            this.isPlaying = false;
            this.playlistOpen = false;
          } else if (!this.prefs.userPaused && this.audio.paused) {
            void this.tryPlay();
          }
          this.render();
        }
      });
    } catch {
      // Non-fatal fallback
    }
  }

  private applyFirestoreTracks(docs: PersistentMusicTrack[]): void {
    const mapped = docs
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map<MusicTrackDto>((t, idx) => ({
        id: t.id,
        title: t.title,
        artist: t.artist || 'CRYPTOSCAN Audio',
        url: t.url,
        source: t.source === 'storage' ? 'upload' : t.source === 'bundled' ? 'bundled' : 'url',
        fileName: t.fileName,
        mimeType: t.mimeType,
        sizeBytes: t.sizeBytes,
        durationSec: t.durationSec,
        enabled: t.enabled !== false,
        isDefault: Boolean(t.isDefault || idx === 0),
        order: typeof t.order === 'number' ? t.order : idx,
        addedBy: t.addedBy || 'admin',
        createdAtUtc: t.createdAtUtc || '',
      }));

    const withBundled = mergeMissingBundledTracks(mapped, (seed, order) => ({
      id: seed.id,
      title: seed.title,
      artist: seed.artist,
      url: seed.url,
      source: 'bundled' as const,
      fileName: seed.fileName,
      mimeType: seed.mimeType,
      sizeBytes: seed.sizeBytes,
      durationSec: seed.durationSec,
      enabled: true,
      isDefault: false,
      order,
      addedBy: 'system',
      createdAtUtc: '',
    }));

    const enabled = withBundled
      .filter((t) => t.enabled !== false)
      .sort((a, b) => a.order - b.order);

    const prevUrl = this.getCurrentTrack()?.url ?? null;
    this.tracks = enabled;
    if (!this.musicEnabled || this.tracks.length === 0) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.isPlaying = false;
      this.playlistOpen = false;
      this.render();
      return;
    }
    const sameIdx = prevUrl ? this.tracks.findIndex((t) => t.url === prevUrl) : -1;
    const savedIdx = this.prefs.trackId ? this.tracks.findIndex((t) => t.id === this.prefs.trackId) : -1;
    this.currentIndex = sameIdx >= 0 ? sameIdx : savedIdx >= 0 ? savedIdx : 0;
    this.syncAudioLoopMode();
    const curUrl = this.getCurrentTrack()?.url ?? null;
    if (curUrl && curUrl !== prevUrl) {
      this.loadCurrentTrack(!this.prefs.userPaused);
    }
    this.render();
  }

  private getCurrentTrack(): MusicTrackDto | null {
    if (this.tracks.length === 0) return null;
    return this.tracks[this.currentIndex] ?? this.tracks[0] ?? null;
  }

  private getEffectiveDuration(): number {
    if (Number.isFinite(this.audio.duration) && this.audio.duration > 0) {
      return this.audio.duration;
    }
    return this.getCurrentTrack()?.durationSec ?? 0;
  }

  private syncAudioLoopMode(): void {
    this.audio.loop = this.prefs.repeatOne || this.tracks.length <= 1;
  }

  private syncBodyBottomPadding(): void {
    document.body.style.paddingBottom = '';
  }

  private updateProgressDom(): void {
    if (this.seeking) return;
    const dur = this.getEffectiveDuration();
    const cur = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
    const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;

    const slider = this.element.querySelector('[data-music-progress]') as HTMLInputElement | null;
    if (slider) {
      slider.value = String(pct);
    }
    const curEl = this.element.querySelector('[data-music-time-cur]');
    if (curEl) curEl.textContent = formatAudioTime(cur);
    const totEl = this.element.querySelector('[data-music-time-tot]');
    if (totEl) totEl.textContent = formatAudioTime(dur);
  }

  private loadCurrentTrack(autoPlay: boolean): void {
    const track = this.getCurrentTrack();
    if (!track) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.isPlaying = false;
      this.render();
      return;
    }
    if (this.audio.getAttribute('src') !== track.url) {
      this.audio.setAttribute('src', track.url);
      this.audio.load();
    }
    this.audio.volume = this.prefs.volume;
    this.audio.muted = this.prefs.muted;
    this.syncAudioLoopMode();
    if (autoPlay && this.musicEnabled && !this.prefs.userPaused) {
      void this.tryPlay();
    }
    this.render();
  }

  private attachAutoplayUnlock(): void {
    if (this.autoplayUnlockBound || this.disposed) return;
    this.autoplayUnlockBound = true;
    window.addEventListener('pointerdown', this.handleFirstInteraction, { passive: true });
    window.addEventListener('keydown', this.handleFirstInteraction, { passive: true });
  }

  private detachAutoplayUnlock(): void {
    if (!this.autoplayUnlockBound) return;
    this.autoplayUnlockBound = false;
    window.removeEventListener('pointerdown', this.handleFirstInteraction);
    window.removeEventListener('keydown', this.handleFirstInteraction);
  }

  private async tryPlay(): Promise<void> {
    if (this.disposed || !this.musicEnabled || this.tracks.length === 0) return;
    this.audio.volume = this.prefs.volume;
    this.audio.muted = this.prefs.muted;
    this.syncAudioLoopMode();
    try {
      await this.audio.play();
      this.detachAutoplayUnlock();
    } catch {
      if (!this.prefs.userPaused) {
        this.attachAutoplayUnlock();
      }
      this.isPlaying = false;
      this.render();
    }
  }

  private togglePlayPause(): void {
    if (!this.musicEnabled || this.tracks.length === 0) return;
    if (this.audio.paused) {
      this.prefs.userPaused = false;
      savePrefs(this.prefs);
      void this.tryPlay();
    } else {
      this.prefs.userPaused = true;
      savePrefs(this.prefs);
      this.detachAutoplayUnlock();
      this.audio.pause();
    }
  }

  private prevTrack(): void {
    if (this.tracks.length === 0) return;
    if (this.tracks.length === 1) {
      this.audio.currentTime = 0;
      void this.tryPlay();
      return;
    }
    const prevIdx = (this.currentIndex - 1 + this.tracks.length) % this.tracks.length;
    this.selectTrack(prevIdx, true);
  }

  private nextTrack(): void {
    if (this.tracks.length === 0) return;
    if (this.tracks.length === 1) {
      this.audio.currentTime = 0;
      void this.tryPlay();
      return;
    }
    const nextIdx = (this.currentIndex + 1) % this.tracks.length;
    this.selectTrack(nextIdx, true);
  }

  private setVolume(vol: number): void {
    const clamped = Math.round(Math.max(0, Math.min(1, vol)) * 100) / 100;
    this.prefs.volume = clamped;
    if (clamped > 0 && this.prefs.muted) {
      this.prefs.muted = false;
      this.audio.muted = false;
    }
    this.audio.volume = clamped;
    savePrefs(this.prefs);
    const label = this.element.querySelector('[data-music-vol-label]');
    if (label) label.textContent = `${Math.round(clamped * 100)}%`;
  }

  private toggleMute(): void {
    this.prefs.muted = !this.prefs.muted;
    this.audio.muted = this.prefs.muted;
    savePrefs(this.prefs);
    this.render();
  }

  private toggleRepeatOne(): void {
    this.prefs.repeatOne = !this.prefs.repeatOne;
    this.syncAudioLoopMode();
    savePrefs(this.prefs);
    this.render();
  }

  private selectTrack(index: number, autoPlay: boolean): void {
    if (index < 0 || index >= this.tracks.length) return;
    this.currentIndex = index;
    const track = this.tracks[index];
    this.prefs.trackId = track?.id ?? null;
    if (autoPlay) {
      this.prefs.userPaused = false;
    }
    savePrefs(this.prefs);
    this.loadCurrentTrack(autoPlay);
  }

  private async refreshPlaylist(fromAdminUpdate: boolean): Promise<void> {
    if (this.hasFirestoreTracks && !fromAdminUpdate) return;
    try {
      const playlist = await musicApi.getPlaylist();
      if (this.disposed) return;
      // When Firestore is actively populated with permanent tracks, do not clobber with ephemeral disk
      if (this.hasFirestoreTracks) return;

      const serverEdited = Boolean(playlist.updatedBy && playlist.updatedBy !== 'system');
      let nextTracks = Array.isArray(playlist.tracks) ? [...playlist.tracks] : [];
      let nextEnabled = playlist.enabled !== false;
      let nextDefaultVolume =
        typeof playlist.defaultVolume === 'number' && Number.isFinite(playlist.defaultVolume)
          ? Math.max(0, Math.min(1, playlist.defaultVolume))
          : DEFAULT_MUSIC_VOLUME;

      // Only hydrate URL tracks from Firestore when the server store appears reset to defaults
      // so Admin disable/delete actions on the backend always take immediate effect.
      if (!fromAdminUpdate && !serverEdited) {
        const cloudCfg = await loadPublicAppConfigFromFirestore(2500);
        if (cloudCfg?.musicConfig && typeof cloudCfg.musicConfig === 'object') {
          const mc = cloudCfg.musicConfig;
          if (typeof mc.enabled === 'boolean') {
            nextEnabled = mc.enabled;
          }
          if (
            typeof mc.defaultVolume === 'number' &&
            Number.isFinite(mc.defaultVolume) &&
            !window.localStorage.getItem(PREFS_KEY)
          ) {
            nextDefaultVolume = Math.max(0, Math.min(1, mc.defaultVolume));
          }
          if (Array.isArray(mc.urlTracks)) {
            const existingUrls = new Set(nextTracks.map((t) => t.url));
            for (const ct of mc.urlTracks) {
              if (ct && ct.enabled !== false && typeof ct.url === 'string' && !existingUrls.has(ct.url)) {
                nextTracks.push({
                  id: String(ct.id || `cloud-${nextTracks.length}`),
                  title: String(ct.title || 'Morceau'),
                  artist: String(ct.artist || 'CRYPTOSCAN Audio'),
                  url: ct.url,
                  source: 'url',
                  durationSec: typeof ct.durationSec === 'number' ? ct.durationSec : undefined,
                  enabled: true,
                  isDefault: false,
                  order: typeof ct.order === 'number' ? ct.order : nextTracks.length,
                  addedBy: String(ct.addedBy || 'admin'),
                  createdAtUtc: String(ct.createdAtUtc || ''),
                });
              }
            }
          }
        }
      }

      if (!window.localStorage.getItem(PREFS_KEY)) {
        this.prefs.volume = nextDefaultVolume;
        this.audio.volume = nextDefaultVolume;
      }

      const prevTrackUrl = this.getCurrentTrack()?.url ?? null;
      this.musicEnabled = nextEnabled;
      this.tracks = nextTracks;

      if (!this.musicEnabled || this.tracks.length === 0) {
        this.audio.pause();
        this.audio.removeAttribute('src');
        this.isPlaying = false;
        this.playlistOpen = false;
        this.render();
        return;
      }

      const sameUrlIdx = prevTrackUrl ? this.tracks.findIndex((t) => t.url === prevTrackUrl) : -1;
      const savedIdx = this.prefs.trackId
        ? this.tracks.findIndex((t) => t.id === this.prefs.trackId)
        : -1;
      if (sameUrlIdx >= 0 && !fromAdminUpdate) {
        this.currentIndex = sameUrlIdx;
      } else if (sameUrlIdx >= 0 && fromAdminUpdate) {
        this.currentIndex = sameUrlIdx;
      } else if (savedIdx >= 0) {
        this.currentIndex = savedIdx;
      } else {
        this.currentIndex = 0;
      }

      this.syncAudioLoopMode();
      const curUrl = this.getCurrentTrack()?.url ?? null;
      if (curUrl && curUrl !== prevTrackUrl) {
        this.loadCurrentTrack(!this.prefs.userPaused);
      } else if (fromAdminUpdate && !this.prefs.userPaused && this.audio.paused) {
        void this.tryPlay();
      }
      this.render();
    } catch {
      // Keep playing bundled track seamlessly if API is momentarily unavailable
    }
  }

  private renderEqualizer(): HTMLElement {
    const eqWrap = el('span', 'inline-flex items-end gap-[2px] h-3.5 w-3.5 shrink-0 justify-center');
    if (this.isPlaying) {
      eqWrap.append(
        el('span', 'w-[2.5px] h-2 bg-[#D4AF37] rounded-full animate-pulse'),
        el('span', 'w-[2.5px] h-3.5 bg-[#F0D98A] rounded-full animate-pulse'),
        el('span', 'w-[2.5px] h-1.5 bg-[#D4AF37] rounded-full animate-pulse'),
      );
    } else {
      eqWrap.appendChild(createIconSvg(ICON_NOTE, '0 0 24 24', 'w-3.5 h-3.5 text-[#F0D98A]'));
    }
    return eqWrap;
  }

  private getDefaultTopPx(): number {
    return window.innerWidth >= 640 ? 72 : 106;
  }

  private getDefaultRightPx(): number {
    return window.innerWidth >= 640 ? 16 : 10;
  }

  private clampCoords(x: number, y: number, w: number, h: number): { x: number; y: number } {
    const margin = 6;
    const maxX = Math.max(margin, window.innerWidth - w - margin);
    const maxY = Math.max(margin, window.innerHeight - h - margin);
    return {
      x: Math.round(Math.max(margin, Math.min(maxX, x))),
      y: Math.round(Math.max(margin, Math.min(maxY, y))),
    };
  }

  private applyPosition(): void {
    const s = this.element.style;
    if (this.prefs.hidden) {
      const topRaw = this.prefs.posY ?? this.getDefaultTopPx();
      const maxTop = Math.max(8, window.innerHeight - 56);
      const clampedY = Math.round(Math.max(8, Math.min(maxTop, topRaw)));
      s.top = `${clampedY}px`;
      s.bottom = '';
      if (this.prefs.dockSide === 'left') {
        s.left = '0px';
        s.right = '';
        this.element.style.alignItems = 'flex-start';
      } else {
        s.left = '';
        s.right = '0px';
        this.element.style.alignItems = 'flex-end';
      }
      return;
    }

    if (this.prefs.posX !== null && this.prefs.posY !== null) {
      const rect = this.element.getBoundingClientRect();
      const w = rect.width > 0 ? rect.width : this.prefs.minimized ? 130 : 272;
      const h = rect.height > 0 ? rect.height : this.prefs.minimized ? 30 : 58;
      const clamped = this.clampCoords(this.prefs.posX, this.prefs.posY, w, h);
      this.prefs.posX = clamped.x;
      this.prefs.posY = clamped.y;
      s.left = `${clamped.x}px`;
      s.right = '';
      s.top = `${clamped.y}px`;
      s.bottom = '';
      const alignRight = clamped.x + w / 2 >= window.innerWidth / 2;
      this.element.style.alignItems = alignRight ? 'flex-end' : 'flex-start';
    } else {
      s.left = '';
      s.right = `${this.getDefaultRightPx()}px`;
      s.top = `${this.getDefaultTopPx()}px`;
      s.bottom = '';
      this.element.style.alignItems = 'flex-end';
    }
  }

  private hideToSide(): void {
    const rect = this.element.getBoundingClientRect();
    if (rect.width > 0) {
      const centerX = rect.left + rect.width / 2;
      this.prefs.dockSide = centerX >= window.innerWidth / 2 ? 'right' : 'left';
      this.prefs.posY = Math.round(rect.top);
    }
    this.playlistOpen = false;
    this.prefs.hidden = true;
    savePrefs(this.prefs);
    this.render();
  }

  private revealFromSide(): void {
    this.prefs.hidden = false;
    savePrefs(this.prefs);
    this.render();
  }

  private bindDrag(handle: HTMLElement, options: { verticalOnly?: boolean } = {}): void {
    handle.style.touchAction = 'none';
    handle.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const target = e.target as HTMLElement | null;
      // Do not hijack range inputs or explicit action buttons unless handle itself is a button
      if (target && target !== handle && (target.closest('input') || target.closest('button'))) {
        return;
      }

      const startRect = this.element.getBoundingClientRect();
      const startPointerX = e.clientX;
      const startPointerY = e.clientY;
      const startLeft = startRect.left;
      const startTop = startRect.top;
      let moved = false;

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startPointerX;
        const dy = ev.clientY - startPointerY;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        moved = true;
        ev.preventDefault();

        const liveRect = this.element.getBoundingClientRect();
        const w = liveRect.width || startRect.width;
        const h = liveRect.height || startRect.height;

        if (options.verticalOnly) {
          const maxTop = Math.max(8, window.innerHeight - h - 8);
          const nextY = Math.round(Math.max(8, Math.min(maxTop, startTop + dy)));
          this.prefs.posY = nextY;
          this.element.style.top = `${nextY}px`;
        } else {
          const clamped = this.clampCoords(startLeft + dx, startTop + dy, w, h);
          this.prefs.posX = clamped.x;
          this.prefs.posY = clamped.y;
          this.element.style.left = `${clamped.x}px`;
          this.element.style.right = '';
          this.element.style.top = `${clamped.y}px`;
          this.element.style.bottom = '';
          const alignRight = clamped.x + w / 2 >= window.innerWidth / 2;
          this.element.style.alignItems = alignRight ? 'flex-end' : 'flex-start';
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        this.activeDragCleanup = null;
      };

      const onUp = () => {
        cleanup();
        if (moved) {
          this.dragSuppressClick = true;
          if (!options.verticalOnly && this.prefs.posX !== null) {
            const liveRect = this.element.getBoundingClientRect();
            const centerX = this.prefs.posX + liveRect.width / 2;
            this.prefs.dockSide = centerX >= window.innerWidth / 2 ? 'right' : 'left';
          }
          savePrefs(this.prefs);
          setTimeout(() => {
            this.dragSuppressClick = false;
          }, 80);
        }
      };

      this.activeDragCleanup?.();
      this.activeDragCleanup = cleanup;
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  private render(): void {
    this.element.replaceChildren();
    this.syncBodyBottomPadding();

    if (!this.musicEnabled || this.tracks.length === 0) {
      this.element.classList.add('hidden');
      return;
    }
    this.element.classList.remove('hidden');

    const track = this.getCurrentTrack()!;
    const volPct = Math.round((this.prefs.muted ? 0 : this.prefs.volume) * 100);
    const dur = this.getEffectiveDuration();
    const cur = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
    const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;

    // State 1: Hidden tucked to screen edge with small reveal arrow
    if (this.prefs.hidden) {
      const isLeft = this.prefs.dockSide === 'left';
      const tab = el(
        'button',
        `pointer-events-auto flex flex-col items-center justify-center gap-1 w-7 h-12 border border-[#D4AF37]/55 bg-[#070B12]/94 backdrop-blur-xl shadow-lg shadow-black/80 text-[#F0D98A] hover:bg-[#D4AF37]/20 hover:text-white cursor-pointer transition ${
          isLeft ? 'rounded-r-xl border-l-0' : 'rounded-l-xl border-r-0'
        }`,
      );
      tab.type = 'button';
      tab.setAttribute('data-music-reveal', '1');
      tab.setAttribute('data-music-bar', '1');
      tab.title = 'Afficher le lecteur audio (glisser verticalement pour déplacer)';
      tab.setAttribute('aria-label', 'Afficher le lecteur audio');

      if (this.isPlaying) {
        tab.appendChild(el('span', 'w-1.5 h-1.5 rounded-full bg-[#D4AF37] animate-pulse'));
      }
      tab.appendChild(
        createIconSvg(isLeft ? ICON_CHEVRON_RIGHT : ICON_CHEVRON_LEFT, '0 0 24 24', 'w-4 h-4'),
      );
      this.bindDrag(tab, { verticalOnly: true });
      tab.addEventListener('click', () => {
        if (this.dragSuppressClick) return;
        this.revealFromSide();
      });

      this.element.appendChild(tab);
      this.applyPosition();
      return;
    }

    const hideIcon = this.prefs.dockSide === 'left' ? ICON_CHEVRON_LEFT : ICON_CHEVRON_RIGHT;

    // State 2: Minimized draggable ultra-compact pill
    if (this.prefs.minimized) {
      const pill = el(
        'div',
        'pointer-events-auto inline-flex items-center gap-1 rounded-full border border-[#D4AF37]/45 bg-[#070B12]/92 backdrop-blur-xl shadow-lg shadow-black/75 px-1.5 py-0.5 text-[#F8FAFC] cursor-grab active:cursor-grabbing',
      );
      pill.setAttribute('data-music-bar', '1');

      const grip = el('span', 'text-[#94A3B8] hover:text-[#F0D98A] flex items-center shrink-0');
      grip.setAttribute('data-music-drag', '1');
      grip.title = 'Déplacer le lecteur';
      grip.appendChild(createIconSvg(ICON_GRIP, '0 0 24 24', 'w-3 h-3'));

      const ppBtn = el(
        'button',
        `w-6 h-6 rounded-full flex items-center justify-center cursor-pointer transition shrink-0 ${
          this.isPlaying
            ? 'bg-[#D4AF37] text-[#05070B]'
            : 'bg-[#D4AF37]/20 text-[#F0D98A] border border-[#D4AF37]/50'
        }`,
      );
      ppBtn.type = 'button';
      ppBtn.setAttribute('data-music-toggle', '1');
      ppBtn.setAttribute('aria-label', this.isPlaying ? 'Mettre en pause' : 'Lire la musique');
      ppBtn.appendChild(createIconSvg(this.isPlaying ? ICON_PAUSE : ICON_PLAY, '0 0 24 24', 'w-3 h-3'));
      ppBtn.addEventListener('click', () => this.togglePlayPause());

      const expandBtn = el(
        'button',
        'inline-flex items-center gap-1 text-[10px] font-bold text-[#F0D98A] hover:text-white cursor-pointer max-w-[96px]',
      );
      expandBtn.type = 'button';
      expandBtn.setAttribute('data-music-expand', '1');
      expandBtn.setAttribute('aria-label', 'Agrandir le lecteur audio');
      expandBtn.append(
        this.renderEqualizer(),
        el('span', 'truncate', this.isPlaying ? track.title : 'Audio'),
        createIconSvg(ICON_CHEVRON_DOWN, '0 0 24 24', 'w-3 h-3 shrink-0'),
      );
      expandBtn.addEventListener('click', () => {
        if (this.dragSuppressClick) return;
        this.prefs.minimized = false;
        savePrefs(this.prefs);
        this.render();
      });

      const hideBtn = el(
        'button',
        'w-5 h-5 rounded-full text-[#94A3B8] hover:text-[#F0D98A] hover:bg-white/[0.08] flex items-center justify-center cursor-pointer transition shrink-0',
      );
      hideBtn.type = 'button';
      hideBtn.setAttribute('data-music-hide', '1');
      hideBtn.title = 'Cacher sur le côté de l’écran';
      hideBtn.setAttribute('aria-label', 'Cacher le lecteur sur le côté');
      hideBtn.appendChild(createIconSvg(hideIcon, '0 0 24 24', 'w-3 h-3'));
      hideBtn.addEventListener('click', () => this.hideToSide());

      pill.append(grip, ppBtn, expandBtn, hideBtn);
      this.bindDrag(pill);
      this.element.appendChild(pill);
      this.applyPosition();
      return;
    }

    // State 3: Compact floating draggable mini audio card
    const bar = el(
      'div',
      'pointer-events-auto w-[256px] sm:w-[280px] max-w-[calc(100vw-20px)] rounded-xl border border-[#D4AF37]/40 bg-[#070B12]/92 backdrop-blur-xl shadow-[0_8px_24px_rgba(0,0,0,0.65)] px-2 py-1.5 text-[#F8FAFC] space-y-1',
    );
    bar.setAttribute('data-music-bar', '1');

    // Row 1: Drag grip + Equalizer + Draggable Title + Prev/Play/Next/Playlist/Minimize/Hide
    const topRow = el('div', 'flex items-center gap-1 min-w-0');

    const dragHandle = el(
      'div',
      'flex items-center gap-1 flex-1 min-w-0 cursor-grab active:cursor-grabbing py-0.5',
    );
    dragHandle.setAttribute('data-music-drag', '1');
    dragHandle.title = 'Glisser pour déplacer le lecteur';
    dragHandle.appendChild(createIconSvg(ICON_GRIP, '0 0 24 24', 'w-3 h-3 text-[#94A3B8] shrink-0'));
    dragHandle.appendChild(this.renderEqualizer());

    const titleEl = el('div', 'text-[10.5px] font-bold text-[#F0D98A] truncate flex-1 min-w-0', track.title);
    titleEl.setAttribute('data-music-title', '1');
    titleEl.title = `${track.title} — ${track.artist}`;
    dragHandle.appendChild(titleEl);
    this.bindDrag(dragHandle);
    topRow.appendChild(dragHandle);

    const prevBtn = el(
      'button',
      'w-5 h-5 rounded-full border border-white/[0.12] bg-white/[0.04] text-[#CBD5E1] hover:border-[#D4AF37]/60 hover:text-[#F0D98A] flex items-center justify-center cursor-pointer transition shrink-0',
    );
    prevBtn.type = 'button';
    prevBtn.setAttribute('data-music-prev', '1');
    prevBtn.setAttribute('aria-label', 'Morceau précédent');
    prevBtn.appendChild(createIconSvg(ICON_PREV, '0 0 24 24', 'w-2.5 h-2.5'));
    prevBtn.addEventListener('click', () => this.prevTrack());

    const playBtn = el(
      'button',
      `w-6 h-6 rounded-full flex items-center justify-center cursor-pointer transition active:scale-95 shrink-0 ${
        this.isPlaying
          ? 'bg-[#D4AF37] text-[#05070B] shadow shadow-[#D4AF37]/35'
          : 'bg-[#D4AF37]/25 border border-[#D4AF37]/60 text-[#F0D98A] hover:bg-[#D4AF37]/35'
      }`,
    );
    playBtn.type = 'button';
    playBtn.setAttribute('data-music-toggle', '1');
    playBtn.setAttribute('aria-label', this.isPlaying ? 'Mettre en pause' : 'Lire la musique');
    playBtn.appendChild(createIconSvg(this.isPlaying ? ICON_PAUSE : ICON_PLAY, '0 0 24 24', 'w-3 h-3'));
    playBtn.addEventListener('click', () => this.togglePlayPause());

    const nextBtn = el(
      'button',
      'w-5 h-5 rounded-full border border-white/[0.12] bg-white/[0.04] text-[#CBD5E1] hover:border-[#D4AF37]/60 hover:text-[#F0D98A] flex items-center justify-center cursor-pointer transition shrink-0',
    );
    nextBtn.type = 'button';
    nextBtn.setAttribute('data-music-next', '1');
    nextBtn.setAttribute('aria-label', 'Morceau suivant');
    nextBtn.appendChild(createIconSvg(ICON_NEXT, '0 0 24 24', 'w-2.5 h-2.5'));
    nextBtn.addEventListener('click', () => this.nextTrack());

    const plBtn = el(
      'button',
      `w-5 h-5 rounded border flex items-center justify-center cursor-pointer transition shrink-0 ${
        this.playlistOpen
          ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F0D98A]'
          : 'border-white/[0.1] bg-white/[0.04] text-[#CBD5E1] hover:border-[#D4AF37]/50'
      }`,
    );
    plBtn.type = 'button';
    plBtn.title = `Playlist (${this.tracks.length})`;
    plBtn.setAttribute('aria-label', 'Afficher la playlist');
    plBtn.appendChild(createIconSvg(ICON_PLAYLIST, '0 0 24 24', 'w-2.5 h-2.5'));
    plBtn.addEventListener('click', () => {
      this.playlistOpen = !this.playlistOpen;
      this.render();
    });

    const minBtn = el(
      'button',
      'w-5 h-5 rounded border border-white/[0.1] bg-white/[0.04] text-[#94A3B8] hover:text-[#F0D98A] flex items-center justify-center cursor-pointer transition shrink-0',
    );
    minBtn.type = 'button';
    minBtn.setAttribute('data-music-minimize', '1');
    minBtn.title = 'Réduire le lecteur';
    minBtn.setAttribute('aria-label', 'Réduire le lecteur');
    minBtn.appendChild(createIconSvg(ICON_CHEVRON_UP, '0 0 24 24', 'w-3 h-3'));
    minBtn.addEventListener('click', () => {
      this.playlistOpen = false;
      this.prefs.minimized = true;
      savePrefs(this.prefs);
      this.render();
    });

    const hideBtn = el(
      'button',
      'w-5 h-5 rounded border border-white/[0.1] bg-white/[0.04] text-[#94A3B8] hover:text-[#F0D98A] flex items-center justify-center cursor-pointer transition shrink-0',
    );
    hideBtn.type = 'button';
    hideBtn.setAttribute('data-music-hide', '1');
    hideBtn.title = 'Cacher sur le côté de l’écran';
    hideBtn.setAttribute('aria-label', 'Cacher le lecteur sur le côté');
    hideBtn.appendChild(createIconSvg(hideIcon, '0 0 24 24', 'w-3 h-3'));
    hideBtn.addEventListener('click', () => this.hideToSide());

    topRow.append(prevBtn, playBtn, nextBtn, plBtn, minBtn, hideBtn);

    // Row 2: Slim Progress + Loop + Compact Volume
    const bottomRow = el('div', 'flex items-center gap-1.5 min-w-0');

    const curTimeEl = el('span', 'text-[9px] font-mono text-[#CBD5E1] shrink-0 tabular-nums', formatAudioTime(cur));
    curTimeEl.setAttribute('data-music-time-cur', '1');

    const progress = document.createElement('input');
    progress.type = 'range';
    progress.min = '0';
    progress.max = '100';
    progress.step = '0.2';
    progress.value = String(pct);
    progress.setAttribute('aria-label', 'Progression de la lecture');
    progress.setAttribute('data-music-progress', '1');
    progress.className = 'flex-1 min-w-0 h-1 rounded-lg appearance-none bg-white/[0.14] accent-[#D4AF37] cursor-pointer';
    progress.addEventListener('pointerdown', () => {
      this.seeking = true;
    });
    progress.addEventListener('input', () => {
      const total = this.getEffectiveDuration();
      if (total > 0) {
        curTimeEl.textContent = formatAudioTime((Number(progress.value) / 100) * total);
      }
    });
    progress.addEventListener('change', () => {
      const total = this.getEffectiveDuration();
      if (total > 0) {
        this.audio.currentTime = (Number(progress.value) / 100) * total;
      }
      this.seeking = false;
    });

    const totTimeEl = el('span', 'text-[9px] font-mono text-[#94A3B8] shrink-0 tabular-nums', formatAudioTime(dur));
    totTimeEl.setAttribute('data-music-time-tot', '1');

    const loopBtn = el(
      'button',
      `px-1 h-4 rounded border text-[9px] font-bold inline-flex items-center justify-center cursor-pointer transition shrink-0 ${
        this.prefs.repeatOne
          ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F0D98A]'
          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
      }`,
      this.prefs.repeatOne ? '1×' : '∞',
    );
    loopBtn.type = 'button';
    loopBtn.setAttribute('data-music-loop', '1');
    loopBtn.title = this.prefs.repeatOne ? 'Répéter ce morceau' : 'Boucle continue';
    loopBtn.addEventListener('click', () => this.toggleRepeatOne());

    const muteBtn = el(
      'button',
      'w-4 h-4 rounded text-[#F0D98A] hover:text-white flex items-center justify-center cursor-pointer transition shrink-0',
    );
    muteBtn.type = 'button';
    muteBtn.setAttribute('data-music-mute', '1');
    muteBtn.setAttribute('aria-label', this.prefs.muted ? 'Réactiver le son' : 'Couper le son');
    muteBtn.appendChild(
      createIconSvg(this.prefs.muted || this.prefs.volume === 0 ? ICON_VOL_OFF : ICON_VOL_ON, '0 0 24 24', 'w-3 h-3'),
    );
    muteBtn.addEventListener('click', () => this.toggleMute());

    const volSlider = document.createElement('input');
    volSlider.type = 'range';
    volSlider.min = '0';
    volSlider.max = '100';
    volSlider.step = '1';
    volSlider.value = String(volPct);
    volSlider.setAttribute('aria-label', 'Volume de la musique');
    volSlider.setAttribute('data-music-volume', '1');
    volSlider.className = 'w-11 h-1 rounded-lg appearance-none bg-white/[0.14] accent-[#D4AF37] cursor-pointer shrink-0';
    volSlider.addEventListener('input', () => {
      this.setVolume(Number(volSlider.value) / 100);
    });

    const volLabel = el('span', 'text-[9px] font-mono font-bold text-[#F0D98A] w-6 text-right shrink-0 tabular-nums', `${volPct}%`);
    volLabel.setAttribute('data-music-vol-label', '1');

    bottomRow.append(curTimeEl, progress, totTimeEl, loopBtn, muteBtn, volSlider, volLabel);
    bar.append(topRow, bottomRow);

    // Floating playlist drawer (flips upward automatically when near bottom of screen)
    const openUpward = this.prefs.posY !== null && this.prefs.posY > window.innerHeight * 0.58;
    const makeDrawer = () => {
      const drawer = el(
        'div',
        `pointer-events-auto ${openUpward ? 'mb-1.5' : 'mt-1.5'} w-[256px] sm:w-[280px] max-w-[calc(100vw-20px)] rounded-xl border border-[#D4AF37]/35 bg-[#080C14]/96 backdrop-blur-xl shadow-2xl shadow-black/85 p-2.5 space-y-1.5 text-[#F8FAFC]`,
      );
      const dHead = el('div', 'flex items-center justify-between gap-2 pb-1 border-b border-white/[0.08]');
      dHead.append(
        el('span', 'text-[11px] font-extrabold text-[#F0D98A]', `Playlist (${this.tracks.length})`),
        el('span', 'text-[9px] font-mono text-emerald-300', this.prefs.repeatOne ? 'Boucle 1×' : 'Boucle ∞'),
      );
      drawer.appendChild(dHead);

      const list = el('div', 'space-y-1 max-h-52 overflow-y-auto');
      this.tracks.forEach((tr, idx) => {
        const active = idx === this.currentIndex;
        const row = el(
          'button',
          `w-full text-left px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-[10px] cursor-pointer transition ${
            active
              ? 'bg-[#D4AF37]/20 border border-[#D4AF37]/40 text-[#F0D98A] font-bold'
              : 'bg-white/[0.03] border border-transparent text-[#CBD5E1] hover:bg-white/[0.07]'
          }`,
        );
        row.type = 'button';
        const left = el('div', 'min-w-0 flex-1');
        left.append(
          el('div', 'truncate', `${idx + 1}. ${tr.title}`),
          el('div', 'text-[9px] text-[#94A3B8] truncate', tr.artist),
        );
        const right = el(
          'span',
          'text-[9px] font-mono text-[#94A3B8] shrink-0 tabular-nums',
          tr.durationSec ? formatAudioTime(tr.durationSec) : '',
        );
        row.append(left, right);
        row.addEventListener('click', () => {
          this.selectTrack(idx, true);
          this.playlistOpen = false;
          this.render();
        });
        list.appendChild(row);
      });
      drawer.appendChild(list);
      return drawer;
    };

    if (this.playlistOpen && openUpward) {
      this.element.appendChild(makeDrawer());
    }
    this.element.appendChild(bar);
    if (this.playlistOpen && !openUpward) {
      this.element.appendChild(makeDrawer());
    }
    this.applyPosition();
  }

  dispose(): void {
    this.disposed = true;
    this.unsubFirestoreTracks?.();
    this.unsubFirestoreTracks = null;
    this.unsubFirestoreConfig?.();
    this.unsubFirestoreConfig = null;
    this.activeDragCleanup?.();
    this.detachAutoplayUnlock();
    window.removeEventListener('novexia:music-updated', this.handleUpdated);
    window.removeEventListener('resize', this.handleResize);
    document.body.style.paddingBottom = '';
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.element.remove();
  }
}
