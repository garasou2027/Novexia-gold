import { el } from './dom.ts';
import { musicApi, notifyMusicUpdated } from '../services/musicApi.ts';
import {
  DEFAULT_BUNDLED_TRACKS,
  DEFAULT_MUSIC_VOLUME,
  formatAudioTime,
  mergeMissingBundledTracks,
  type AdminMusicOverviewDto,
  type MusicTrackDto,
} from '../music/types.ts';
import {
  deleteMusicTrackVerified,
  getFirebaseAdminStatus,
  listMusicTracksFresh,
  loadAppConfigFresh,
  reorderMusicTracksBatchVerified,
  saveAppConfigVerified,
  saveMusicTrackVerified,
  updateMusicTrackFieldsVerified,
  type PersistentMusicTrack,
} from '../services/firebasePersistence.ts';
import { uploadFileToFirebaseStorage } from '../services/firebaseStorageService.ts';
import { isPermanentPublicUrl, sanitizeFirestoreId } from '../services/persistenceCore.ts';

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
  return `${Math.round(bytes / 1024)} Ko`;
}

function formatAddedDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toDto(t: PersistentMusicTrack): MusicTrackDto {
  return {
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
    isDefault: Boolean(t.isDefault),
    order: typeof t.order === 'number' ? t.order : 0,
    addedBy: t.addedBy || 'admin',
    createdAtUtc: t.createdAtUtc || '',
  };
}

function toPersistent(t: MusicTrackDto, storagePath?: string): PersistentMusicTrack {
  const source: PersistentMusicTrack['source'] =
    storagePath || t.url.includes('firebasestorage.googleapis.com')
      ? 'storage'
      : t.source === 'bundled' || t.url.startsWith('/assets/')
        ? 'bundled'
        : 'url';
  return {
    id: sanitizeFirestoreId(t.id),
    title: t.title,
    artist: t.artist || 'CRYPTOSCAN Audio',
    url: t.url,
    source,
    fileName: t.fileName,
    mimeType: t.mimeType,
    storagePath,
    sizeBytes: t.sizeBytes,
    durationSec: t.durationSec,
    enabled: t.enabled !== false,
    isDefault: Boolean(t.isDefault),
    order: typeof t.order === 'number' ? t.order : 0,
    addedBy: t.addedBy || 'admin',
    createdAtUtc: t.createdAtUtc || new Date().toISOString(),
  };
}

function makeDefaultBundledTracks(): PersistentMusicTrack[] {
  const createdAtUtc = new Date().toISOString();
  return DEFAULT_BUNDLED_TRACKS.map((t) => ({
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
    createdAtUtc,
  }));
}

export async function mountAdminMusicPanel(host: HTMLElement): Promise<void> {
  let overview: AdminMusicOverviewDto | null = null;
  let cloudTracks: PersistentMusicTrack[] = [];
  let storagePathById = new Map<string, string>();
  let status: { kind: 'ok' | 'err'; text: string } | null = null;
  let busy = false;
  let confirmDeleteId: string | null = null;
  let editingId: string | null = null;
  let editingTitle = '';
  let editingArtist = '';
  let showAddPanel = true;
  let uploadProgress: { label: string; percent: number } | null = null;
  let previewAudio: HTMLAudioElement | null = null;
  let previewTrackId: string | null = null;
  let usingFirebaseSource = false;
  const probedDurations = new Map<string, number>();

  const stopPreview = () => {
    if (previewAudio) {
      previewAudio.pause();
      previewAudio.removeAttribute('src');
      previewAudio = null;
    }
    previewTrackId = null;
  };

  const showStatus = (kind: 'ok' | 'err', text: string) => {
    status = { kind, text };
  };

  const rebuildOverviewFromCloud = (
    docs: PersistentMusicTrack[],
    enabled: boolean,
    defaultVolume: number,
  ): AdminMusicOverviewDto => {
    cloudTracks = docs;
    storagePathById = new Map();
    for (const d of docs) {
      if (d.storagePath) storagePathById.set(d.id, d.storagePath);
    }
    const dtoTracks = docs.map(toDto);
    return {
      enabled,
      defaultVolume,
      loop: true,
      tracks: dtoTracks,
      storageReady: true,
      storageDirHint: 'Firebase Storage (music/)',
      updatedBy: 'firebase',
      updatedAtUtc: new Date().toISOString(),
    };
  };

  const reloadFromFirebase = async (): Promise<void> => {
    const [docs, cfg] = await Promise.all([listMusicTracksFresh(), loadAppConfigFresh()]);
    const ms = cfg?.musicSettings as { enabled?: boolean; defaultVolume?: number } | undefined;
    const mc = cfg?.musicConfig;
    const enabled =
      typeof ms?.enabled === 'boolean'
        ? ms.enabled
        : typeof mc?.enabled === 'boolean'
          ? mc.enabled
          : overview?.enabled ?? true;
    const defaultVolume =
      typeof ms?.defaultVolume === 'number' && Number.isFinite(ms.defaultVolume)
        ? Math.max(0, Math.min(1, ms.defaultVolume))
        : typeof mc?.defaultVolume === 'number' && Number.isFinite(mc.defaultVolume)
          ? Math.max(0, Math.min(1, mc.defaultVolume))
          : overview?.defaultVolume ?? DEFAULT_MUSIC_VOLUME;

    if (docs.length > 0) {
      usingFirebaseSource = true;
      const mergedDocs = mergeMissingBundledTracks(docs, (seed, order) => ({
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
        createdAtUtc: new Date().toISOString(),
      }));
      overview = rebuildOverviewFromCloud(mergedDocs, enabled, defaultVolume);
      return;
    }

    // Fallback read when Firestore music_tracks is still empty
    try {
      const serverOv = await musicApi.getAdminOverview();
      overview = {
        ...serverOv,
        enabled,
        defaultVolume,
      };
      cloudTracks = serverOv.tracks.map((t) => toPersistent(t));
    } catch {
      const fallback = makeDefaultBundledTracks();
      overview = rebuildOverviewFromCloud(fallback, enabled, defaultVolume);
    }
  };

  const ensureDurationProbed = (track: MusicTrackDto) => {
    if (typeof track.durationSec === 'number' && track.durationSec > 0) return;
    if (probedDurations.has(track.id)) return;
    probedDurations.set(track.id, -1);
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    const cleanup = () => audio.removeAttribute('src');
    audio.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        probedDurations.set(track.id, Math.round(audio.duration * 100) / 100);
        if (host.isConnected) render();
      }
      cleanup();
    });
    audio.addEventListener('error', cleanup);
    audio.src = track.url;
  };

  const ensureCloudTracksSeededIfEmpty = async (): Promise<boolean> => {
    const existing = await listMusicTracksFresh();
    if (existing.length > 0) {
      const existingIds = new Set(existing.map((t) => t.id));
      const missingBundled = makeDefaultBundledTracks().filter((b) => !existingIds.has(b.id));
      if (missingBundled.length === 0) return true;
      let nextOrder =
        existing.reduce((max, t, idx) => Math.max(max, typeof t.order === 'number' ? t.order : idx), -1) + 1;
      for (const item of missingBundled) {
        if (!isPermanentPublicUrl(item.url, true)) continue;
        const res = await saveMusicTrackVerified({ ...item, order: nextOrder++, isDefault: false });
        if (!res.ok) {
          showStatus('err', res.error.userMessageFr);
          return false;
        }
      }
      usingFirebaseSource = true;
      return true;
    }
    const seedList =
      cloudTracks.length > 0 ? cloudTracks : makeDefaultBundledTracks();
    for (let i = 0; i < seedList.length; i++) {
      const item = seedList[i]!;
      if (!isPermanentPublicUrl(item.url, true)) continue;
      const res = await saveMusicTrackVerified({ ...item, order: i, isDefault: i === 0 });
      if (!res.ok) {
        showStatus('err', res.error.userMessageFr);
        return false;
      }
    }
    usingFirebaseSource = true;
    return true;
  };

  const render = () => {
    host.replaceChildren();
    const wrap = el('div', 'space-y-5');
    wrap.dataset.musicManager = '1';

    const fbStatus = getFirebaseAdminStatus();

    // Real Firebase Cloud status indicator (no fake success)
    const fbBar = el(
      'div',
      `px-4 py-2.5 rounded-xl border text-[11px] flex flex-wrap items-center justify-between gap-2 ${
        fbStatus.isAdmin
          ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
          : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
      }`,
    );
    fbBar.appendChild(
      el(
        'span',
        'font-medium',
        fbStatus.isAdmin
          ? `☁ Firebase Storage & Firestore connectés (${fbStatus.email}) — sauvegarde définitive vérifiée.`
          : `⚠ ${fbStatus.messageFr}`,
      ),
    );
    if (usingFirebaseSource) {
      fbBar.appendChild(
        el(
          'span',
          'px-2 py-0.5 rounded bg-emerald-500/20 text-[10px] font-mono font-bold text-emerald-100',
          'SOURCE : FIREBASE',
        ),
      );
    }
    wrap.appendChild(fbBar);

    if (status) {
      const notice = el(
        'div',
        `px-4 py-3 rounded-xl text-xs font-medium border flex items-center justify-between gap-3 ${
          status.kind === 'ok'
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
            : 'border-red-500/40 bg-red-500/10 text-red-200'
        }`,
      );
      notice.setAttribute('role', 'status');
      notice.appendChild(el('span', 'flex-1', status.text));
      const dismissBtn = el('button', 'text-[11px] opacity-70 hover:opacity-100 cursor-pointer px-1', '✕');
      dismissBtn.type = 'button';
      dismissBtn.addEventListener('click', () => {
        status = null;
        render();
      });
      notice.appendChild(dismissBtn);
      wrap.appendChild(notice);
    }

    if (!overview) {
      wrap.appendChild(
        el(
          'div',
          'rounded-xl border border-white/[0.08] bg-[#0D1119] p-6 text-xs text-[#94A3B8]',
          'Chargement de MUSIC MANAGER depuis Firebase...',
        ),
      );
      host.appendChild(wrap);
      return;
    }

    const current = overview;

    // ── Header & Global Controls ────────────────────────────────────
    const settingsCard = el(
      'section',
      'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] p-5 space-y-4',
    );
    const sHead = el('div', 'flex flex-wrap items-center justify-between gap-3');
    const sTitle = el('div', 'space-y-0.5');
    sTitle.append(
      el('div', 'flex items-center gap-2', ''),
      el(
        'p',
        'text-xs text-[#94A3B8]',
        `${current.tracks.length} morceau(x) · ${current.tracks.filter((t) => t.enabled).length} actif(s) · Lecture en boucle infinie · Synchronisation temps réel Firebase.`,
      ),
    );
    const titleInner = sTitle.firstElementChild as HTMLElement;
    titleInner.append(
      el('h3', 'font-[Manrope] text-base font-extrabold text-[#F0D98A] tracking-wide', 'MUSIC MANAGER'),
      el(
        'span',
        'px-2 py-0.5 rounded-full bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[10px] font-bold text-[#F0D98A]',
        'ADMIN',
      ),
    );

    const headActions = el('div', 'flex flex-wrap items-center gap-2');
    const addTriggerBtn = el(
      'button',
      'px-4 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer hover:bg-[#E5C65C] transition',
      showAddPanel ? '＋ Masquer l’ajout' : '＋ Ajouter un morceau',
    );
    addTriggerBtn.type = 'button';
    addTriggerBtn.addEventListener('click', () => {
      showAddPanel = !showAddPanel;
      render();
      if (showAddPanel) {
        requestAnimationFrame(() => {
          const target = host.querySelector('[data-music-upload-zone="1"]');
          target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      }
    });

    const toggleBtn = el(
      'button',
      `px-4 py-2 rounded-lg text-xs font-extrabold cursor-pointer transition border ${
        current.enabled
          ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200 hover:bg-emerald-500/30'
          : 'bg-red-500/15 border-red-400/40 text-red-200 hover:bg-red-500/25'
      }`,
      current.enabled ? '● MUSIQUE ACTIVÉE' : '○ MUSIQUE DÉSACTIVÉE',
    );
    toggleBtn.type = 'button';
    toggleBtn.disabled = busy;
    toggleBtn.addEventListener('click', async () => {
      busy = true;
      const nextEnabled = !current.enabled;
      try {
        const res = await saveAppConfigVerified({
          musicSettings: {
            enabled: nextEnabled,
            defaultVolume: current.defaultVolume,
            loop: true,
            autoplay: true,
          },
          musicConfig: {
            enabled: nextEnabled,
            defaultVolume: current.defaultVolume,
            urlTracks: [],
          },
        });
        if (!res.ok) {
          showStatus('err', res.error.userMessageFr);
          render();
          return;
        }
        // Best-effort mirror to backend
        void musicApi.updateSettings({ enabled: nextEnabled }).catch(() => undefined);
        await reloadFromFirebase();
        notifyMusicUpdated();
        showStatus(
          'ok',
          nextEnabled
            ? 'Musique d’ambiance activée et confirmée dans Firebase Firestore.'
            : 'Musique d’ambiance désactivée et confirmée dans Firebase Firestore.',
        );
        render();
      } finally {
        busy = false;
      }
    });

    headActions.append(addTriggerBtn, toggleBtn);
    sHead.append(sTitle, headActions);
    settingsCard.appendChild(sHead);

    const volRow = el('div', 'flex flex-wrap items-center gap-3 pt-3 border-t border-white/[0.06]');
    volRow.appendChild(
      el('label', 'text-xs font-semibold text-[#CBD5E1]', 'Volume par défaut (nouveaux visiteurs) :'),
    );
    const volSlider = document.createElement('input');
    volSlider.type = 'range';
    volSlider.min = '0';
    volSlider.max = '100';
    volSlider.step = '1';
    volSlider.value = String(Math.round(current.defaultVolume * 100));
    volSlider.className = 'w-44 h-1.5 rounded-lg appearance-none bg-white/[0.14] accent-[#D4AF37] cursor-pointer';
    const volVal = el(
      'span',
      'text-xs font-mono font-bold text-[#F0D98A] w-10 tabular-nums',
      `${Math.round(current.defaultVolume * 100)}%`,
    );
    volSlider.addEventListener('input', () => {
      volVal.textContent = `${volSlider.value}%`;
    });
    const saveVolBtn = el(
      'button',
      'px-3.5 py-1.5 rounded-lg bg-white/[0.08] border border-[#D4AF37]/40 text-[#F0D98A] text-xs font-bold cursor-pointer hover:bg-[#D4AF37]/20 transition',
      'Enregistrer le volume',
    );
    saveVolBtn.type = 'button';
    saveVolBtn.disabled = busy;
    saveVolBtn.addEventListener('click', async () => {
      busy = true;
      const vol = Math.max(0, Math.min(1, Number(volSlider.value) / 100));
      try {
        const res = await saveAppConfigVerified({
          musicSettings: {
            enabled: current.enabled,
            defaultVolume: vol,
            loop: true,
            autoplay: true,
          },
          musicConfig: {
            enabled: current.enabled,
            defaultVolume: vol,
            urlTracks: [],
          },
        });
        if (!res.ok) {
          showStatus('err', res.error.userMessageFr);
          render();
          return;
        }
        void musicApi.updateSettings({ defaultVolume: vol, loop: true }).catch(() => undefined);
        await reloadFromFirebase();
        notifyMusicUpdated();
        showStatus(
          'ok',
          `Volume par défaut enregistré à ${Math.round(vol * 100)}% et confirmé dans Firebase Firestore.`,
        );
        render();
      } finally {
        busy = false;
      }
    });
    volRow.append(volSlider, volVal, saveVolBtn);
    settingsCard.appendChild(volRow);
    wrap.appendChild(settingsCard);

    // ── Add New Tracks Grid (Firebase Storage Upload OR HTTPS URL) ───
    if (showAddPanel) {
      const addGrid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');
      addGrid.dataset.musicUploadZone = '1';

      // Card 1: Direct Multi-File Upload to Firebase Storage
      const uploadCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-5 space-y-3');
      uploadCard.append(
        el('h4', 'font-[Manrope] text-sm font-bold text-white', 'Importer un ou plusieurs fichiers MP3'),
        el(
          'p',
          'text-[11px] text-[#94A3B8]',
          'Téléversement permanent dans Firebase Storage + métadonnées confirmées dans Firestore (MP3, WAV, OGG, M4A, AAC, WEBM — max 25 Mo). Aucun lien temporaire.',
        ),
      );
      const upForm = document.createElement('form');
      upForm.className = 'space-y-3';
      const upTitle = document.createElement('input');
      upTitle.type = 'text';
      upTitle.placeholder = 'Titre (optionnel si plusieurs fichiers — nom du fichier utilisé)';
      upTitle.className = 'w-full px-3.5 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white placeholder-[#64748B]';
      const upArtist = document.createElement('input');
      upArtist.type = 'text';
      upArtist.placeholder = 'Artiste / Label (optionnel)';
      upArtist.className = 'w-full px-3.5 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white placeholder-[#64748B]';
      const upFile = document.createElement('input');
      upFile.type = 'file';
      upFile.multiple = true;
      upFile.accept = 'audio/*,.mp3,.wav,.ogg,.m4a,.aac,.webm';
      upFile.required = true;
      upFile.dataset.musicFileInput = '1';
      upFile.className = 'w-full text-xs text-[#CBD5E1] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-[#D4AF37]/20 file:text-[#F0D98A] file:text-xs file:font-bold file:cursor-pointer';

      const selectedInfo = el('div', 'text-[11px] text-[#94A3B8] min-h-[16px]');
      upFile.addEventListener('change', () => {
        const files = Array.from(upFile.files ?? []);
        if (files.length === 0) selectedInfo.textContent = '';
        else if (files.length === 1) selectedInfo.textContent = `1 fichier prêt : ${files[0]!.name} (${formatBytes(files[0]!.size)})`;
        else selectedInfo.textContent = `${files.length} fichiers sélectionnés : ${files.map((f) => f.name).join(', ')}`;
      });

      const progressWrap = el('div', uploadProgress ? 'space-y-1.5' : 'hidden');
      const progressLabel = el('div', 'flex justify-between text-[11px] text-[#F0D98A] font-semibold');
      progressLabel.append(
        el('span', 'truncate', uploadProgress?.label ?? ''),
        el('span', 'tabular-nums', `${uploadProgress?.percent ?? 0}%`),
      );
      const progressTrack = el('div', 'w-full h-2 rounded-full bg-white/[0.08] overflow-hidden');
      const progressFill = el('div', 'h-full bg-[#D4AF37] transition-all duration-150');
      progressFill.style.width = `${uploadProgress?.percent ?? 0}%`;
      progressTrack.appendChild(progressFill);
      progressWrap.append(progressLabel, progressTrack);

      const upSubmit = el(
        'button',
        'w-full py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer hover:bg-[#E5C65C] transition disabled:opacity-60',
        busy && uploadProgress ? 'Envoi Firebase en cours...' : 'Importer vers Firebase Storage',
      );
      upSubmit.type = 'submit';
      upSubmit.disabled = busy;
      upForm.append(upTitle, upArtist, upFile, selectedInfo, progressWrap, upSubmit);

      upForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const files = Array.from(upFile.files ?? []);
        if (files.length === 0) {
          showStatus('err', 'Veuillez sélectionner au moins un fichier audio.');
          render();
          return;
        }
        const fbCheck = getFirebaseAdminStatus();
        if (!fbCheck.isAdmin) {
          showStatus('err', fbCheck.messageFr);
          render();
          return;
        }

        busy = true;
        upSubmit.disabled = true;
        const customTitle = upTitle.value.trim();
        const customArtist = upArtist.value.trim() || 'CRYPTOSCAN Audio';
        const uploadedNames: string[] = [];
        const failedErrors: string[] = [];

        try {
          await ensureCloudTracksSeededIfEmpty();
          let nextOrder = current.tracks.length;

          for (let i = 0; i < files.length; i++) {
            const file = files[i]!;
            const baseTitle =
              files.length === 1 && customTitle
                ? customTitle
                : file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || file.name;
            const trackId = sanitizeFirestoreId(`trk-${Date.now().toString(36)}-${i}`);
            const prefix = files.length > 1 ? `(${i + 1}/${files.length}) ` : '';

            const updateBar = (percent: number) => {
              uploadProgress = { label: `${prefix}${file.name}`, percent };
              progressWrap.className = 'space-y-1.5';
              progressLabel.children[0]!.textContent = uploadProgress.label;
              progressLabel.children[1]!.textContent = `${percent}%`;
              progressFill.style.width = `${percent}%`;
              upSubmit.textContent = `Firebase Storage ${prefix}${percent}%...`;
            };
            updateBar(0);

            const storageRes = await uploadFileToFirebaseStorage({
              file,
              kind: 'music',
              idOrVersion: trackId,
              onProgress: updateBar,
            });
            if (!storageRes.ok) {
              failedErrors.push(`${file.name} : ${storageRes.error.userMessageFr}`);
              continue;
            }

            const saveRes = await saveMusicTrackVerified({
              id: trackId,
              title: baseTitle,
              artist: customArtist,
              url: storageRes.downloadUrl,
              source: 'storage',
              fileName: storageRes.fileName,
              mimeType: storageRes.mimeType,
              storagePath: storageRes.storagePath,
              sizeBytes: storageRes.sizeBytes,
              enabled: true,
              isDefault: nextOrder === 0,
              order: nextOrder,
              addedBy: fbCheck.email || 'admin',
              createdAtUtc: new Date().toISOString(),
            });

            if (!saveRes.ok) {
              failedErrors.push(`${file.name} : ${saveRes.error.userMessageFr}`);
              continue;
            }

            nextOrder += 1;
            uploadedNames.push(baseTitle);
            // Best-effort mirror to backend API
            void musicApi.addUrlTrack({
              title: baseTitle,
              artist: customArtist,
              url: storageRes.downloadUrl,
              enabled: true,
            }).catch(() => undefined);
          }

          uploadProgress = null;
          if (uploadedNames.length > 0) {
            await reloadFromFirebase();
            notifyMusicUpdated();
            const summary =
              uploadedNames.length === 1
                ? `Morceau « ${uploadedNames[0]} » enregistré définitivement dans Firebase Storage & Firestore.`
                : `${uploadedNames.length} morceaux enregistrés définitivement dans Firebase Storage & Firestore.`;
            const suffix = failedErrors.length > 0 ? ` Erreurs : ${failedErrors.join(' | ')}` : '';
            showStatus('ok', summary + suffix);
          } else {
            showStatus('err', failedErrors.join(' | ') || 'Échec du téléversement vers Firebase Storage.');
          }
          render();
        } finally {
          uploadProgress = null;
          busy = false;
        }
      });
      uploadCard.appendChild(upForm);

      // Card 2: Add via HTTPS URL (persisted in Firestore)
      const urlCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-5 space-y-3');
      urlCard.append(
        el('h4', 'font-[Manrope] text-sm font-bold text-white', 'Ajouter par lien audio HTTPS'),
        el(
          'p',
          'text-[11px] text-[#94A3B8]',
          'Lien HTTPS direct vers un fichier MP3/audio permanent. Confirmé dans Firebase Firestore.',
        ),
      );
      const urlForm = document.createElement('form');
      urlForm.className = 'space-y-3';
      const urlTitle = document.createElement('input');
      urlTitle.type = 'text';
      urlTitle.placeholder = 'Titre du morceau';
      urlTitle.required = true;
      urlTitle.className = 'w-full px-3.5 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white placeholder-[#64748B]';
      const urlArtist = document.createElement('input');
      urlArtist.type = 'text';
      urlArtist.placeholder = 'Artiste / Label (optionnel)';
      urlArtist.className = 'w-full px-3.5 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white placeholder-[#64748B]';
      const urlInput = document.createElement('input');
      urlInput.type = 'url';
      urlInput.placeholder = 'https://exemple.com/ma-musique.mp3';
      urlInput.required = true;
      urlInput.className = 'w-full px-3.5 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white placeholder-[#64748B]';
      const urlSubmit = el(
        'button',
        'w-full py-2.5 rounded-lg border border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F0D98A] text-xs font-extrabold cursor-pointer hover:bg-[#D4AF37]/25 transition disabled:opacity-60',
        'Ajouter et confirmer dans Firestore',
      );
      urlSubmit.type = 'submit';
      urlSubmit.disabled = busy;
      urlForm.append(urlTitle, urlArtist, urlInput, urlSubmit);
      urlForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const urlVal = urlInput.value.trim();
        if (!isPermanentPublicUrl(urlVal, false)) {
          showStatus('err', 'URL invalide : utilisez exclusivement un lien HTTPS permanent (pas de http:// ni blob:).');
          render();
          return;
        }
        const fbCheck = getFirebaseAdminStatus();
        if (!fbCheck.isAdmin) {
          showStatus('err', fbCheck.messageFr);
          render();
          return;
        }
        busy = true;
        try {
          await ensureCloudTracksSeededIfEmpty();
          const trackId = sanitizeFirestoreId(`url-${Date.now().toString(36)}`);
          const saveRes = await saveMusicTrackVerified({
            id: trackId,
            title: urlTitle.value.trim(),
            artist: urlArtist.value.trim() || 'CRYPTOSCAN Audio',
            url: urlVal,
            source: 'url',
            enabled: true,
            isDefault: current.tracks.length === 0,
            order: current.tracks.length,
            addedBy: fbCheck.email || 'admin',
            createdAtUtc: new Date().toISOString(),
          });
          if (!saveRes.ok) {
            showStatus('err', saveRes.error.userMessageFr);
            render();
            return;
          }
          void musicApi.addUrlTrack({
            title: saveRes.data.title,
            artist: saveRes.data.artist,
            url: saveRes.data.url,
            enabled: true,
          }).catch(() => undefined);
          await reloadFromFirebase();
          notifyMusicUpdated();
          showStatus('ok', `Lien audio « ${saveRes.data.title} » enregistré et confirmé dans Firebase Firestore.`);
          render();
        } finally {
          busy = false;
        }
      });
      urlCard.appendChild(urlForm);

      addGrid.append(uploadCard, urlCard);
      wrap.appendChild(addGrid);
    }

    // ── Playlist Track List ─────────────────────────────────────────
    const listCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-5 space-y-3');
    const listHead = el('div', 'flex flex-wrap items-center justify-between gap-2');
    listHead.append(
      el('h4', 'font-[Manrope] text-sm font-bold text-white', 'Bibliothèque musicale (ordre de lecture)'),
      el(
        'span',
        'text-[11px] text-[#94A3B8]',
        'Le 1er morceau actif est joué automatiquement au lancement.',
      ),
    );
    listCard.appendChild(listHead);

    if (current.tracks.length === 0) {
      listCard.appendChild(
        el('div', 'py-8 text-center text-xs text-[#94A3B8]', 'Aucun morceau dans la bibliothèque.'),
      );
    } else {
      const list = el('div', 'space-y-2.5');
      current.tracks.forEach((tr, idx) => {
        ensureDurationProbed(tr);
        const probed = probedDurations.get(tr.id);
        const effectiveDuration =
          typeof tr.durationSec === 'number' && tr.durationSec > 0
            ? tr.durationSec
            : probed && probed > 0
              ? probed
              : undefined;

        const row = el(
          'div',
          `rounded-xl border p-3.5 space-y-2.5 transition ${
            idx === 0
              ? 'border-[#D4AF37]/45 bg-[#D4AF37]/[0.05]'
              : tr.enabled
                ? 'border-white/[0.08] bg-[#06080D]'
                : 'border-white/[0.05] bg-[#06080D]/60 opacity-70'
          }`,
        );
        row.dataset.musicTrackId = tr.id;

        if (editingId === tr.id) {
          const editForm = document.createElement('form');
          editForm.className = 'flex flex-wrap items-center gap-2';
          const titleInp = document.createElement('input');
          titleInp.type = 'text';
          titleInp.value = editingTitle;
          titleInp.required = true;
          titleInp.placeholder = 'Titre du morceau';
          titleInp.className = 'flex-1 min-w-[160px] px-3 py-1.5 rounded-lg bg-[#0D1119] border border-[#D4AF37]/50 text-xs text-white';
          const artistInp = document.createElement('input');
          artistInp.type = 'text';
          artistInp.value = editingArtist;
          artistInp.placeholder = 'Artiste';
          artistInp.className = 'w-44 px-3 py-1.5 rounded-lg bg-[#0D1119] border border-white/[0.12] text-xs text-white';
          const saveEditBtn = el(
            'button',
            'px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer',
            'Enregistrer',
          );
          saveEditBtn.type = 'submit';
          const cancelEditBtn = el(
            'button',
            'px-3 py-1.5 rounded-lg border border-white/[0.14] text-xs text-[#CBD5E1] cursor-pointer',
            'Annuler',
          );
          cancelEditBtn.type = 'button';
          cancelEditBtn.addEventListener('click', () => {
            editingId = null;
            render();
          });
          editForm.append(titleInp, artistInp, saveEditBtn, cancelEditBtn);
          editForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const newTitle = titleInp.value.trim();
            if (!newTitle) return;
            busy = true;
            try {
              await ensureCloudTracksSeededIfEmpty();
              const res = await updateMusicTrackFieldsVerified(tr.id, {
                title: newTitle,
                artist: artistInp.value.trim() || 'CRYPTOSCAN Audio',
              });
              if (!res.ok) {
                showStatus('err', res.error.userMessageFr);
                render();
                return;
              }
              editingId = null;
              await reloadFromFirebase();
              notifyMusicUpdated();
              showStatus('ok', `Titre mis à jour et confirmé dans Firebase : « ${newTitle} ».`);
              render();
            } finally {
              busy = false;
            }
          });
          row.appendChild(editForm);
          list.appendChild(row);
          return;
        }

        const topRow = el('div', 'flex flex-wrap items-center justify-between gap-3');
        const left = el('div', 'flex items-center gap-3 min-w-0 flex-1');
        left.appendChild(
          el('span', 'text-xs font-mono font-bold text-[#F0D98A] w-5 shrink-0 tabular-nums', `${idx + 1}.`),
        );
        const meta = el('div', 'min-w-0 flex-1 space-y-0.5');
        const titleRow = el('div', 'flex flex-wrap items-center gap-1.5');
        titleRow.appendChild(el('span', 'text-xs font-bold text-white truncate', tr.title));

        if (idx === 0) {
          titleRow.appendChild(
            el(
              'span',
              'px-1.5 py-0.5 rounded text-[10px] font-extrabold bg-[#D4AF37]/25 border border-[#D4AF37]/50 text-[#F0D98A]',
              '★ 1er morceau',
            ),
          );
        }

        const isCloudStored = Boolean(storagePathById.get(tr.id)) || tr.url.includes('firebasestorage.googleapis.com');
        const badgeText =
          tr.source === 'bundled' ? 'Intégré' : isCloudStored ? 'Firebase Storage' : 'Lien HTTPS';
        titleRow.appendChild(
          el(
            'span',
            `px-1.5 py-0.5 rounded text-[10px] font-bold ${
              tr.source === 'bundled'
                ? 'bg-white/[0.1] text-[#E2E8F0]'
                : isCloudStored
                  ? 'bg-sky-500/20 text-sky-200'
                  : 'bg-emerald-500/20 text-emerald-200'
            }`,
            badgeText,
          ),
        );

        const subParts = [tr.artist];
        if (effectiveDuration) subParts.push(`Durée ${formatAudioTime(effectiveDuration)}`);
        if (tr.sizeBytes) subParts.push(formatBytes(tr.sizeBytes));
        subParts.push(`Ajouté le ${formatAddedDate(tr.createdAtUtc)}`);

        meta.append(
          titleRow,
          el('div', 'text-[11px] text-[#94A3B8] truncate tabular-nums', subParts.join(' · ')),
        );
        left.appendChild(meta);

        const actions = el('div', 'flex flex-wrap items-center gap-1.5 shrink-0');

        // Preview play/pause
        const isPreviewing = previewTrackId === tr.id;
        const previewBtn = el(
          'button',
          `px-2.5 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer transition ${
            isPreviewing
              ? 'border-[#D4AF37] bg-[#D4AF37]/25 text-[#F0D98A]'
              : 'border-white/[0.12] bg-white/[0.04] text-[#CBD5E1] hover:border-[#D4AF37]/50'
          }`,
          isPreviewing ? '⏸ Stop' : '▶ Écouter',
        );
        previewBtn.type = 'button';
        previewBtn.addEventListener('click', () => {
          if (previewTrackId === tr.id) {
            stopPreview();
            render();
            return;
          }
          stopPreview();
          const audio = document.createElement('audio');
          audio.src = tr.url;
          audio.volume = current.defaultVolume;
          audio.loop = true;
          audio.addEventListener('ended', () => {
            previewTrackId = null;
            render();
          });
          previewAudio = audio;
          previewTrackId = tr.id;
          void audio.play().catch(() => {
            showStatus('err', 'Impossible de lire cet aperçu audio.');
            stopPreview();
            render();
          });
          render();
        });
        actions.appendChild(previewBtn);

        // Edit Title / Artist
        const editBtn = el(
          'button',
          'px-2.5 py-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] text-[11px] font-semibold text-[#CBD5E1] hover:border-[#D4AF37]/50 cursor-pointer',
          'Modifier',
        );
        editBtn.type = 'button';
        editBtn.disabled = busy;
        editBtn.addEventListener('click', () => {
          editingId = tr.id;
          editingTitle = tr.title;
          editingArtist = tr.artist;
          render();
        });
        actions.appendChild(editBtn);

        // Helper for atomic reorder in Firestore
        const commitReorder = async (nextOrder: MusicTrackDto[], okText: string) => {
          busy = true;
          try {
            await ensureCloudTracksSeededIfEmpty();
            const persistentList = nextOrder.map((item, i) => ({
              ...toPersistent(item, storagePathById.get(item.id)),
              order: i,
              isDefault: i === 0,
            }));
            const res = await reorderMusicTracksBatchVerified(persistentList);
            if (!res.ok) {
              showStatus('err', res.error.userMessageFr);
              render();
              return;
            }
            await reloadFromFirebase();
            notifyMusicUpdated();
            showStatus('ok', `${okText} (confirmé dans Firebase Firestore)`);
            render();
          } finally {
            busy = false;
          }
        };

        // Play First
        if (idx > 0) {
          const firstBtn = el(
            'button',
            'px-2.5 py-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[11px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/20 cursor-pointer',
            'Jouer en 1er',
          );
          firstBtn.type = 'button';
          firstBtn.disabled = busy;
          firstBtn.addEventListener('click', () => {
            const moved = [tr, ...current.tracks.filter((x) => x.id !== tr.id)];
            void commitReorder(moved, `« ${tr.title} » est désormais le premier morceau`);
          });
          actions.appendChild(firstBtn);
        }

        // Move up/down
        const upBtn = el(
          'button',
          'px-2 py-1.5 rounded-lg border border-white/[0.12] text-[11px] text-[#CBD5E1] hover:border-[#D4AF37]/50 cursor-pointer disabled:opacity-30',
          '▲',
        );
        upBtn.type = 'button';
        upBtn.disabled = busy || idx === 0;
        upBtn.title = 'Monter dans l’ordre de lecture';
        upBtn.addEventListener('click', () => {
          const arr = [...current.tracks];
          [arr[idx - 1], arr[idx]] = [arr[idx]!, arr[idx - 1]!];
          void commitReorder(arr, 'Ordre de lecture mis à jour');
        });

        const downBtn = el(
          'button',
          'px-2 py-1.5 rounded-lg border border-white/[0.12] text-[11px] text-[#CBD5E1] hover:border-[#D4AF37]/50 cursor-pointer disabled:opacity-30',
          '▼',
        );
        downBtn.type = 'button';
        downBtn.disabled = busy || idx === current.tracks.length - 1;
        downBtn.title = 'Descendre dans l’ordre de lecture';
        downBtn.addEventListener('click', () => {
          const arr = [...current.tracks];
          [arr[idx], arr[idx + 1]] = [arr[idx + 1]!, arr[idx]!];
          void commitReorder(arr, 'Ordre de lecture mis à jour');
        });
        actions.append(upBtn, downBtn);

        // Enable / Disable toggle
        const enBtn = el(
          'button',
          `px-2.5 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer ${
            tr.enabled
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : 'border-white/[0.12] bg-white/[0.04] text-[#94A3B8]'
          }`,
          tr.enabled ? 'Actif' : 'Désactivé',
        );
        enBtn.type = 'button';
        enBtn.disabled = busy;
        enBtn.addEventListener('click', async () => {
          busy = true;
          try {
            await ensureCloudTracksSeededIfEmpty();
            const res = await updateMusicTrackFieldsVerified(tr.id, { enabled: !tr.enabled });
            if (!res.ok) {
              showStatus('err', res.error.userMessageFr);
              render();
              return;
            }
            await reloadFromFirebase();
            notifyMusicUpdated();
            showStatus(
              'ok',
              !tr.enabled
                ? `« ${tr.title} » activé et confirmé dans Firebase Firestore.`
                : `« ${tr.title} » désactivé et confirmé dans Firebase Firestore.`,
            );
            render();
          } finally {
            busy = false;
          }
        });
        actions.appendChild(enBtn);

        // Inline Delete confirmation (Firestore + Firebase Storage)
        if (confirmDeleteId === tr.id) {
          const confirmBtn = el(
            'button',
            'px-2.5 py-1.5 rounded-lg bg-red-600 text-white text-[11px] font-extrabold cursor-pointer',
            'Confirmer',
          );
          confirmBtn.type = 'button';
          confirmBtn.disabled = busy;
          confirmBtn.addEventListener('click', async () => {
            busy = true;
            try {
              if (previewTrackId === tr.id) stopPreview();
              const sp = storagePathById.get(tr.id);
              const res = await deleteMusicTrackVerified(tr.id, sp);
              if (!res.ok) {
                showStatus('err', res.error.userMessageFr);
                render();
                return;
              }
              confirmDeleteId = null;
              await reloadFromFirebase();
              notifyMusicUpdated();
              showStatus('ok', `Morceau « ${tr.title} » supprimé définitivement de Firebase.`);
              render();
            } finally {
              busy = false;
            }
          });
          const cancelBtn = el(
            'button',
            'px-2.5 py-1.5 rounded-lg border border-white/[0.12] text-[11px] text-[#CBD5E1] cursor-pointer',
            'Annuler',
          );
          cancelBtn.type = 'button';
          cancelBtn.addEventListener('click', () => {
            confirmDeleteId = null;
            render();
          });
          actions.append(confirmBtn, cancelBtn);
        } else {
          const delBtn = el(
            'button',
            'px-2.5 py-1.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-200 text-[11px] font-bold cursor-pointer hover:bg-red-500/20',
            'Supprimer',
          );
          delBtn.type = 'button';
          delBtn.disabled = busy;
          delBtn.addEventListener('click', () => {
            confirmDeleteId = tr.id;
            render();
          });
          actions.appendChild(delBtn);
        }

        topRow.append(left, actions);
        row.appendChild(topRow);
        list.appendChild(row);
      });
      listCard.appendChild(list);
    }

    wrap.appendChild(listCard);
    host.appendChild(wrap);
  };

  render();
  try {
    await reloadFromFirebase();
    render();
  } catch (err) {
    showStatus('err', err instanceof Error ? err.message : 'Impossible de charger MUSIC MANAGER.');
    render();
  }
}
