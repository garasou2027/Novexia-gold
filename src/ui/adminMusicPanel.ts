import { el } from './dom.ts';
import { musicApi, notifyMusicUpdated } from '../services/musicApi.ts';
import {
  isFirebaseAdminSignedIn,
  saveAdminAppConfigToFirestore,
} from '../services/firestoreSync.ts';
import {
  formatAudioTime,
  type AdminMusicOverviewDto,
  type CloudMusicConfig,
  type MusicTrackDto,
} from '../music/types.ts';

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

function buildCloudMusicPayload(overview: AdminMusicOverviewDto): CloudMusicConfig {
  return {
    enabled: overview.enabled,
    defaultVolume: overview.defaultVolume,
    urlTracks: overview.tracks
      .filter((t) => t.source === 'url')
      .slice(0, 50)
      .map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        url: t.url,
        ...(typeof t.durationSec === 'number' && Number.isFinite(t.durationSec)
          ? { durationSec: t.durationSec }
          : {}),
        enabled: t.enabled,
        order: t.order,
        addedBy: t.addedBy,
        createdAtUtc: t.createdAtUtc,
      })),
  };
}

async function syncMusicToCloud(overview: AdminMusicOverviewDto): Promise<boolean> {
  if (!isFirebaseAdminSignedIn()) return false;
  const res = await saveAdminAppConfigToFirestore({
    musicConfig: buildCloudMusicPayload(overview),
  });
  return res.synced;
}

export async function mountAdminMusicPanel(host: HTMLElement): Promise<void> {
  let overview: AdminMusicOverviewDto | null = null;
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

  const applyAndNotify = async (next: AdminMusicOverviewDto, successText: string) => {
    overview = next;
    notifyMusicUpdated();
    const cloudSynced = await syncMusicToCloud(next);
    showStatus(
      'ok',
      cloudSynced ? `${successText} (synchronisé Firebase Cloud)` : successText,
    );
    render();
  };

  const ensureDurationProbed = (track: MusicTrackDto) => {
    if (typeof track.durationSec === 'number' && track.durationSec > 0) return;
    if (probedDurations.has(track.id)) return;
    probedDurations.set(track.id, -1); // mark in-flight
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    const cleanup = () => {
      audio.removeAttribute('src');
    };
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

  const render = () => {
    host.replaceChildren();
    const wrap = el('div', 'space-y-5');
    wrap.dataset.musicManager = '1';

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
          'Chargement du MUSIC MANAGER...',
        ),
      );
      host.appendChild(wrap);
      return;
    }

    const current = overview;
    const activeCount = current.tracks.filter((t) => t.enabled).length;

    // ── Header & Global Controls ────────────────────────────────────
    const settingsCard = el(
      'section',
      'rounded-xl border border-[#D4AF37]/35 bg-[#0D1119] p-5 space-y-4',
    );
    const sHead = el('div', 'flex flex-wrap items-start justify-between gap-4');
    const sTitle = el('div', 'space-y-1.5');
    const titleLine = el('div', 'flex flex-wrap items-center gap-2');
    titleLine.appendChild(
      el('h3', 'font-[Manrope] text-base font-extrabold text-[#F0D98A]', '♪ MUSIC MANAGER'),
    );
    titleLine.appendChild(
      el(
        'span',
        `px-2 py-0.5 rounded text-[10px] font-bold border ${
          current.storageReady
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
        }`,
        current.storageReady
          ? `Stockage prêt · ${current.storageDirHint || 'data/music'}`
          : 'Stockage indisponible',
      ),
    );
    titleLine.appendChild(
      el(
        'span',
        'px-2 py-0.5 rounded text-[10px] font-bold bg-white/[0.06] text-[#CBD5E1] tabular-nums',
        `${activeCount} actif${activeCount > 1 ? 's' : ''} / ${current.tracks.length} total`,
      ),
    );
    sTitle.append(
      titleLine,
      el(
        'p',
        'text-xs text-[#94A3B8]',
        'Gérez votre bibliothèque audio synchronisée en temps réel avec le lecteur permanent des utilisateurs (volume par défaut 60%, lecture en boucle continue).',
      ),
    );

    const headActions = el('div', 'flex flex-wrap items-center gap-2');
    const addTriggerBtn = el(
      'button',
      'px-4 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer hover:bg-[#E5C65C] transition',
      showAddPanel ? '▲ Masquer l’ajout' : '+ Ajouter un morceau',
    );
    addTriggerBtn.type = 'button';
    addTriggerBtn.dataset.musicAddTrigger = '1';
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
      try {
        const next = await musicApi.updateSettings({ enabled: !current.enabled });
        await applyAndNotify(
          next,
          next.enabled ? 'Musique d’ambiance activée.' : 'Musique d’ambiance désactivée.',
        );
      } catch (err) {
        showStatus('err', err instanceof Error ? err.message : 'Erreur de mise à jour.');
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
      try {
        const next = await musicApi.updateSettings({
          defaultVolume: Number(volSlider.value) / 100,
          loop: true,
        });
        await applyAndNotify(
          next,
          `Volume par défaut enregistré à ${Math.round(next.defaultVolume * 100)}%.`,
        );
      } catch (err) {
        showStatus('err', err instanceof Error ? err.message : 'Erreur lors de la sauvegarde.');
        render();
      } finally {
        busy = false;
      }
    });
    volRow.append(volSlider, volVal, saveVolBtn);
    settingsCard.appendChild(volRow);
    wrap.appendChild(settingsCard);

    // ── Add New Tracks Grid (Multi-Upload OR HTTPS URL) ─────────────
    if (showAddPanel) {
      const addGrid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');
      addGrid.dataset.musicUploadZone = '1';

      // Card 1: Direct Multi-File Audio Upload
      const uploadCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-5 space-y-3');
      uploadCard.append(
        el('h4', 'font-[Manrope] text-sm font-bold text-white', 'Importer un ou plusieurs fichiers MP3'),
        el(
          'p',
          'text-[11px] text-[#94A3B8]',
          'Import direct depuis téléphone ou ordinateur (MP3, WAV, OGG, M4A, AAC, WEBM, FLAC — max 25 Mo par fichier). Plusieurs fichiers autorisés.',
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
      upFile.accept = 'audio/*,.mp3,.wav,.ogg,.m4a,.aac,.webm,.flac';
      upFile.required = true;
      upFile.dataset.musicFileInput = '1';
      upFile.className = 'w-full text-xs text-[#CBD5E1] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-[#D4AF37]/20 file:text-[#F0D98A] file:text-xs file:font-bold file:cursor-pointer';

      const selectedInfo = el('div', 'text-[11px] text-[#94A3B8] min-h-[16px]');
      upFile.addEventListener('change', () => {
        const files = Array.from(upFile.files ?? []);
        if (files.length === 0) {
          selectedInfo.textContent = '';
        } else if (files.length === 1) {
          selectedInfo.textContent = `1 fichier prêt : ${files[0].name} (${formatBytes(files[0].size)})`;
        } else {
          selectedInfo.textContent = `${files.length} fichiers sélectionnés : ${files.map((f) => f.name).join(', ')}`;
        }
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
        busy && uploadProgress ? 'Envoi en cours...' : 'Importer vers la bibliothèque',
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
        busy = true;
        upSubmit.disabled = true;
        const customTitle = upTitle.value.trim();
        const customArtist = upArtist.value.trim() || 'CRYPTOSCAN Audio';
        const uploadedNames: string[] = [];
        let lastOverview: AdminMusicOverviewDto | null = null;
        const failedErrors: string[] = [];

        try {
          for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const baseTitle =
              files.length === 1 && customTitle
                ? customTitle
                : file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || file.name;
            const prefix = files.length > 1 ? `(${i + 1}/${files.length}) ` : '';
            const updateBar = (percent: number) => {
              uploadProgress = { label: `${prefix}${file.name}`, percent };
              progressWrap.className = 'space-y-1.5';
              progressLabel.children[0].textContent = uploadProgress.label;
              progressLabel.children[1].textContent = `${percent}%`;
              progressFill.style.width = `${percent}%`;
              upSubmit.textContent = `Envoi ${prefix}${percent}%...`;
            };
            updateBar(0);
            try {
              const res = await musicApi.uploadTrackFile({
                title: baseTitle,
                artist: customArtist,
                file,
                onProgress: updateBar,
              });
              lastOverview = res.overview;
              uploadedNames.push(res.track.title);
            } catch (err) {
              failedErrors.push(
                `${file.name} : ${err instanceof Error ? err.message : 'échec'}`,
              );
            }
          }

          uploadProgress = null;
          if (lastOverview) {
            const summary =
              uploadedNames.length === 1
                ? `Morceau « ${uploadedNames[0]} » importé et publié.`
                : `${uploadedNames.length} morceaux importés et publiés.`;
            const suffix = failedErrors.length > 0 ? ` Erreurs : ${failedErrors.join(' | ')}` : '';
            await applyAndNotify(lastOverview, summary + suffix);
          } else {
            showStatus('err', failedErrors.join(' | ') || 'Échec de l’envoi audio.');
            render();
          }
        } finally {
          uploadProgress = null;
          busy = false;
        }
      });
      uploadCard.appendChild(upForm);

      // Card 2: Add via HTTPS URL
      const urlCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-5 space-y-3');
      urlCard.append(
        el('h4', 'font-[Manrope] text-sm font-bold text-white', 'Ajouter par lien audio HTTPS'),
        el(
          'p',
          'text-[11px] text-[#94A3B8]',
          'Lien direct vers un fichier MP3/audio HTTPS. Synchronisé également dans Firebase Cloud si connecté.',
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
        'Ajouter via lien HTTPS',
      );
      urlSubmit.type = 'submit';
      urlSubmit.disabled = busy;
      urlForm.append(urlTitle, urlArtist, urlInput, urlSubmit);
      urlForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        busy = true;
        try {
          const res = await musicApi.addUrlTrack({
            title: urlTitle.value.trim(),
            artist: urlArtist.value.trim() || 'CRYPTOSCAN Audio',
            url: urlInput.value.trim(),
            enabled: true,
          });
          await applyAndNotify(res.overview, `Lien audio « ${res.track.title} » ajouté.`);
        } catch (err) {
          showStatus('err', err instanceof Error ? err.message : 'Lien audio invalide.');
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
      el(
        'h4',
        'font-[Manrope] text-sm font-bold text-white',
        `Bibliothèque musicale (${current.tracks.length} morceau${current.tracks.length > 1 ? 'x' : ''})`,
      ),
      el(
        'span',
        'text-[11px] text-[#94A3B8]',
        'Les morceaux actifs sont joués dans l’ordre ci-dessous puis en boucle continue.',
      ),
    );
    listCard.appendChild(listHead);

    if (current.tracks.length === 0) {
      listCard.appendChild(
        el(
          'p',
          'text-xs text-[#94A3B8] py-3',
          'Aucun morceau dans la bibliothèque. Utilisez « + Ajouter un morceau » ci-dessus pour importer un fichier MP3.',
        ),
      );
    } else {
      const list = el('div', 'space-y-2.5');
      current.tracks.forEach((tr: MusicTrackDto, idx: number) => {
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
          `rounded-xl border p-3.5 flex flex-col gap-3 ${
            tr.enabled
              ? 'border-white/[0.1] bg-[#06080D]/80'
              : 'border-white/[0.05] bg-[#06080D]/40 opacity-65'
          }`,
        );
        row.dataset.musicTrackId = tr.id;

        if (editingId === tr.id) {
          // Inline Edit Mode
          const editForm = document.createElement('form');
          editForm.className = 'flex flex-wrap items-center gap-2';
          const titleInp = document.createElement('input');
          titleInp.type = 'text';
          titleInp.required = true;
          titleInp.value = editingTitle;
          titleInp.placeholder = 'Titre du morceau';
          titleInp.className = 'flex-1 min-w-[160px] px-3 py-1.5 rounded-lg bg-[#0D1119] border border-[#D4AF37]/50 text-xs text-white';
          const artistInp = document.createElement('input');
          artistInp.type = 'text';
          artistInp.value = editingArtist;
          artistInp.placeholder = 'Artiste';
          artistInp.className = 'flex-1 min-w-[120px] px-3 py-1.5 rounded-lg bg-[#0D1119] border border-white/[0.15] text-xs text-white';
          const saveEditBtn = el(
            'button',
            'px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-[11px] font-extrabold cursor-pointer',
            'Enregistrer',
          );
          saveEditBtn.type = 'submit';
          saveEditBtn.disabled = busy;
          const cancelEditBtn = el(
            'button',
            'px-3 py-1.5 rounded-lg border border-white/[0.12] text-[11px] text-[#CBD5E1] cursor-pointer',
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
              const res = await musicApi.updateTrack(tr.id, {
                title: newTitle,
                artist: artistInp.value.trim() || 'CRYPTOSCAN Audio',
              });
              editingId = null;
              await applyAndNotify(res.overview, `Titre mis à jour : « ${res.track.title} ».`);
            } catch (err) {
              showStatus('err', err instanceof Error ? err.message : 'Erreur de modification.');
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
          el(
            'span',
            'text-xs font-mono font-bold text-[#F0D98A] w-5 shrink-0 tabular-nums',
            `${idx + 1}.`,
          ),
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

        const badgeText =
          tr.source === 'bundled' ? 'Intégré' : tr.source === 'upload' ? 'MP3 Serveur' : 'Lien HTTPS';
        titleRow.appendChild(
          el(
            'span',
            `px-1.5 py-0.5 rounded text-[10px] font-bold ${
              tr.source === 'bundled'
                ? 'bg-white/[0.1] text-[#E2E8F0]'
                : tr.source === 'upload'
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

        // Play First
        if (idx > 0) {
          const firstBtn = el(
            'button',
            'px-2.5 py-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[11px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/20 cursor-pointer',
            'Jouer en 1er',
          );
          firstBtn.type = 'button';
          firstBtn.disabled = busy;
          firstBtn.addEventListener('click', async () => {
            busy = true;
            try {
              const next = await musicApi.setTrackFirst(tr.id);
              await applyAndNotify(next, `« ${tr.title} » est désormais le premier morceau.`);
            } catch (err) {
              showStatus('err', err instanceof Error ? err.message : 'Erreur de mise à jour.');
              render();
            } finally {
              busy = false;
            }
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
        upBtn.addEventListener('click', async () => {
          busy = true;
          try {
            const next = await musicApi.moveTrack(tr.id, 'up');
            await applyAndNotify(next, 'Ordre de lecture mis à jour.');
          } catch (err) {
            showStatus('err', err instanceof Error ? err.message : 'Erreur de réorganisation.');
            render();
          } finally {
            busy = false;
          }
        });

        const downBtn = el(
          'button',
          'px-2 py-1.5 rounded-lg border border-white/[0.12] text-[11px] text-[#CBD5E1] hover:border-[#D4AF37]/50 cursor-pointer disabled:opacity-30',
          '▼',
        );
        downBtn.type = 'button';
        downBtn.disabled = busy || idx === current.tracks.length - 1;
        downBtn.title = 'Descendre dans l’ordre de lecture';
        downBtn.addEventListener('click', async () => {
          busy = true;
          try {
            const next = await musicApi.moveTrack(tr.id, 'down');
            await applyAndNotify(next, 'Ordre de lecture mis à jour.');
          } catch (err) {
            showStatus('err', err instanceof Error ? err.message : 'Erreur de réorganisation.');
            render();
          } finally {
            busy = false;
          }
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
            const res = await musicApi.updateTrack(tr.id, { enabled: !tr.enabled });
            await applyAndNotify(
              res.overview,
              tr.enabled
                ? `« ${tr.title} » désactivé (masqué aux utilisateurs).`
                : `« ${tr.title} » activé (visible aux utilisateurs).`,
            );
          } catch (err) {
            showStatus('err', err instanceof Error ? err.message : 'Erreur de mise à jour.');
            render();
          } finally {
            busy = false;
          }
        });
        actions.appendChild(enBtn);

        // Inline Delete confirmation (removes from DB & disk)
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
              const next = await musicApi.deleteTrack(tr.id);
              confirmDeleteId = null;
              await applyAndNotify(next, `Morceau « ${tr.title} » supprimé définitivement.`);
            } catch (err) {
              showStatus('err', err instanceof Error ? err.message : 'Erreur de suppression.');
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
    overview = await musicApi.getAdminOverview();
    render();
  } catch (err) {
    showStatus('err', err instanceof Error ? err.message : 'Impossible de charger MUSIC MANAGER.');
    render();
  }
}
