import { el } from './dom.ts';
import {
  deleteMediaAssetVerified,
  getFirebaseAdminStatus,
  listMediaAssetsFresh,
  saveMediaAssetVerified,
  type PersistentMediaAsset,
} from '../services/firebasePersistence.ts';
import { uploadFileToFirebaseStorage } from '../services/firebaseStorageService.ts';
import { sanitizeFirestoreId, type MediaCategory } from '../services/persistenceCore.ts';

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
  return `${Math.round(bytes / 1024)} Ko`;
}

export function createAdminMediaAssetsCard(): HTMLElement {
  const card = el('div', 'rounded-xl border border-white/[0.1] bg-[#06080D]/60 p-5 space-y-3 mt-4');
  let assets: PersistentMediaAsset[] = [];
  let loaded = false;
  let busy = false;
  let msg: { kind: 'ok' | 'err'; text: string } | null = null;
  let progressText = '';
  let progressPct = 0;

  const render = () => {
    card.replaceChildren();
    const head = el('div', 'flex flex-wrap items-center justify-between gap-2');
    head.append(
      el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Médias permanents (Logos, Images, Bannières, Documents)'),
      el('span', 'text-[10px] font-mono px-2 py-0.5 rounded bg-[#D4AF37]/15 text-[#F0D98A]', 'FIREBASE STORAGE'),
    );
    card.append(
      head,
      el(
        'p',
        'text-[11px] text-[#94A3B8]',
        'Tous les fichiers importés ici sont enregistrés définitivement dans Firebase Storage (max 15 Mo) et référencés dans Firestore media_assets.',
      ),
    );

    const fbStatus = getFirebaseAdminStatus();
    if (!fbStatus.isAdmin) {
      card.appendChild(
        el(
          'div',
          'px-3 py-2 rounded-lg border border-amber-500/35 bg-amber-500/10 text-[11px] text-amber-200',
          `⚠ ${fbStatus.messageFr}`,
        ),
      );
    }

    if (msg) {
      card.appendChild(
        el(
          'div',
          `px-3 py-2 rounded-lg border text-[11px] ${
            msg.kind === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : 'border-red-500/35 bg-red-500/10 text-red-200'
          }`,
          msg.text,
        ),
      );
    }

    const form = document.createElement('form');
    form.className = 'grid grid-cols-1 md:grid-cols-3 gap-2.5 items-end';

    const nameIn = document.createElement('input');
    nameIn.type = 'text';
    nameIn.placeholder = 'Nom du média (ex: Logo principal)';
    nameIn.required = true;
    nameIn.className = 'w-full px-3 py-2 rounded-lg bg-[#0D1119] border border-white/[0.14] text-xs text-white';

    const catSel = document.createElement('select');
    catSel.className = 'w-full px-3 py-2 rounded-lg bg-[#0D1119] border border-white/[0.14] text-xs text-white';
    for (const [val, lbl] of [
      ['logo', 'Logo'],
      ['image', 'Image'],
      ['banner', 'Bannière'],
      ['document', 'Document (PDF/TXT/JSON)'],
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      catSel.appendChild(opt);
    }

    const fileIn = document.createElement('input');
    fileIn.type = 'file';
    fileIn.accept = 'image/*,.pdf,.txt,.json';
    fileIn.required = true;
    fileIn.className = 'w-full text-[11px] text-[#CBD5E1] file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-[#D4AF37]/20 file:text-[#F0D98A] file:text-[11px] file:font-bold file:cursor-pointer';

    const submitBtn = el(
      'button',
      'md:col-span-3 w-full sm:w-auto px-4 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer disabled:opacity-60',
      busy && progressText ? `${progressText} ${progressPct}%` : 'Téléverser vers Firebase Storage',
    );
    submitBtn.type = 'submit';
    submitBtn.disabled = busy;

    form.append(nameIn, catSel, fileIn, submitBtn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const file = fileIn.files?.[0];
      if (!file) return;
      const check = getFirebaseAdminStatus();
      if (!check.isAdmin) {
        msg = { kind: 'err', text: check.messageFr };
        render();
        return;
      }
      busy = true;
      progressText = `Envoi ${file.name}`;
      progressPct = 0;
      render();

      const assetId = sanitizeFirestoreId(`med-${Date.now().toString(36)}`);
      const category = (catSel.value as MediaCategory) || 'image';
      const upRes = await uploadFileToFirebaseStorage({
        file,
        kind: 'media',
        category,
        idOrVersion: assetId,
        onProgress: (pct) => {
          progressPct = pct;
          submitBtn.textContent = `Envoi ${file.name} ${pct}%`;
        },
      });
      if (!upRes.ok) {
        busy = false;
        progressText = '';
        msg = { kind: 'err', text: upRes.error.userMessageFr };
        render();
        return;
      }
      const saveRes = await saveMediaAssetVerified({
        id: assetId,
        name: nameIn.value.trim(),
        category,
        url: upRes.downloadUrl,
        storagePath: upRes.storagePath,
        fileName: upRes.fileName,
        mimeType: upRes.mimeType,
        sizeBytes: upRes.sizeBytes,
        uploadedBy: check.email || 'admin',
        createdAtUtc: new Date().toISOString(),
      });
      busy = false;
      progressText = '';
      if (!saveRes.ok) {
        msg = { kind: 'err', text: saveRes.error.userMessageFr };
        render();
        return;
      }
      assets = await listMediaAssetsFresh();
      msg = { kind: 'ok', text: `Média « ${saveRes.data.name} » enregistré définitivement dans Firebase Storage & Firestore.` };
      render();
    });
    card.appendChild(form);

    if (!loaded) {
      card.appendChild(el('div', 'text-[11px] text-[#94A3B8]', 'Chargement des médias Firebase...'));
      return;
    }

    if (assets.length === 0) {
      card.appendChild(el('div', 'text-[11px] text-[#94A3B8] pt-1', 'Aucun média enregistré pour le moment.'));
      return;
    }

    const list = el('div', 'space-y-2 pt-2 border-t border-white/[0.08]');
    for (const a of assets) {
      const row = el('div', 'flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0D1119] border border-white/[0.08] px-3 py-2 text-[11px]');
      const left = el('div', 'min-w-0 flex-1');
      left.append(
        el('div', 'font-bold text-white truncate', `${a.name} (${a.category})`),
        el('div', 'font-mono text-[10px] text-[#94A3B8] truncate', `${a.fileName} · ${formatBytes(a.sizeBytes)}`),
      );
      const right = el('div', 'flex items-center gap-2 shrink-0');
      const link = document.createElement('a');
      link.href = a.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'px-2.5 py-1 rounded border border-[#10B981]/40 text-[#6EE7B7] font-bold hover:bg-[#10B981]/10';
      link.textContent = 'Ouvrir';

      const del = el('button', 'px-2.5 py-1 rounded border border-red-500/40 text-red-200 font-bold cursor-pointer hover:bg-red-500/15', 'Supprimer');
      del.type = 'button';
      del.disabled = busy;
      del.addEventListener('click', async () => {
        busy = true;
        const dRes = await deleteMediaAssetVerified(a.id, a.storagePath);
        busy = false;
        if (!dRes.ok) {
          msg = { kind: 'err', text: dRes.error.userMessageFr };
        } else {
          assets = assets.filter((x) => x.id !== a.id);
          msg = { kind: 'ok', text: `Média « ${a.name} » supprimé définitivement.` };
        }
        render();
      });
      right.append(link, del);
      row.append(left, right);
      list.appendChild(row);
    }
    card.appendChild(list);
  };

  render();
  void listMediaAssetsFresh()
    .then((rows) => {
      assets = rows;
      loaded = true;
      render();
    })
    .catch(() => {
      loaded = true;
      render();
    });

  return card;
}
