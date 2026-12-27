import { el } from './dom.ts';
import { updateManager, type UpdateManagerState } from '../services/updateManager.ts';
import type { AdminUpdateOverviewDto } from '../updates/types.ts';

/**
 * Mounts the floating PWA Update Notification banner & safe install control.
 * Never interrupts active financial transactions; preserves credentials and wallet data.
 */
export function createUpdateNotificationBanner(): { element: HTMLElement; dispose: () => void } {
  const host = el('div', 'fixed bottom-4 right-4 z-[90] max-w-sm w-[calc(100vw-2rem)] pointer-events-none');

  const renderState = (st: UpdateManagerState) => {
    host.replaceChildren();
    const showWebUpdate = (st.swUpdateReady || st.webCheck?.updateAvailable) && (!st.postponed || st.webCheck?.forceUpdateRequired);
    const showApkUpdate = Boolean(st.apkCheck?.updateAvailable) && !st.postponed;
    if (!showWebUpdate && !showApkUpdate) return;

    const card = el('div', 'pointer-events-auto rounded-2xl p-4 nx-glass-panel nx-anim-panel space-y-2.5 text-xs');
    const isTxActive = st.activeFinancialTxCount > 0;
    const latestVer = showWebUpdate
      ? st.webCheck?.latestVersion || 'New'
      : st.apkCheck?.latestVersion || 'New';

    card.append(
      el(
        'div',
        'flex items-center justify-between gap-2',
      ),
    );
    const hdr = card.firstChild as HTMLElement;
    hdr.append(
      el('span', 'font-[Manrope] text-sm font-extrabold nx-gold-text', showWebUpdate ? 'Update Ready' : 'New APK Available'),
      el('span', 'font-mono text-[10px] px-2 py-0.5 rounded-full bg-[#D4AF37]/15 text-[#F0D98A] border border-[#D4AF37]/30', `v${st.installedVersion} → v${latestVer}`),
    );

    const notes = showWebUpdate ? st.webCheck?.releaseNotes : st.apkCheck?.releaseNotes;
    if (notes) {
      card.append(el('p', 'text-[#CBD5E1] leading-snug', notes));
    }

    if (isTxActive) {
      card.append(
        el(
          'p',
          'text-[11px] text-[#FCD34D]',
          'Waiting for your active financial transaction to finish before reloading.',
        ),
      );
    }

    const btns = el('div', 'flex flex-wrap items-center gap-2 pt-1');
    if (showWebUpdate) {
      const nowBtn = el(
        'button',
        'px-3.5 py-2 rounded-lg nx-gold-btn text-[11px] font-extrabold cursor-pointer disabled:opacity-45',
        'UPDATE NOW',
      );
      nowBtn.type = 'button';
      nowBtn.disabled = isTxActive;
      nowBtn.addEventListener('click', () => {
        updateManager.applyUpdateNow();
      });
      btns.appendChild(nowBtn);
    }

    if (showApkUpdate && st.manifest?.activeApk.downloadUrl) {
      const apkLink = document.createElement('a');
      apkLink.href = st.manifest.activeApk.downloadUrl;
      apkLink.target = '_blank';
      apkLink.rel = 'noopener noreferrer';
      apkLink.className = 'px-3.5 py-2 rounded-lg nx-gold-btn text-[11px] font-extrabold';
      apkLink.textContent = 'Download Signed APK';
      btns.appendChild(apkLink);
    }

    if (!st.webCheck?.forceUpdateRequired) {
      const laterBtn = el(
        'button',
        'px-3 py-2 rounded-lg border border-white/[0.14] text-[#CBD5E1] text-[11px] font-semibold hover:bg-white/[0.06] cursor-pointer',
        'Later',
      );
      laterBtn.type = 'button';
      laterBtn.addEventListener('click', () => updateManager.postponeUpdate());
      btns.appendChild(laterBtn);
    }

    card.appendChild(btns);
    host.appendChild(card);
  };

  const unsub = updateManager.subscribe(renderState);
  return { element: host, dispose: unsub };
}

/**
 * Compact in-app PWA Install button (mandatory for PWA compliance).
 * Hides automatically when already running in standalone mode; shows iOS guide when needed.
 */
export function createPwaInstallButton(): { element: HTMLElement; dispose: () => void } {
  const host = el('div', 'inline-flex items-center');
  let showIosModal = false;

  const render = (st: UpdateManagerState) => {
    host.replaceChildren();
    if (st.isStandalone) return;
    if (!st.installAvailable && !st.isIOS) return;

    const btn = el(
      'button',
      'px-2.5 py-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A] text-[11px] font-bold hover:bg-[#D4AF37]/20 transition cursor-pointer whitespace-nowrap',
      st.installAvailable ? 'Install App' : 'Install on iOS',
    );
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      if (st.installAvailable) {
        await updateManager.promptInstall();
      } else {
        showIosModal = !showIosModal;
        render(updateManager.getState());
      }
    });
    host.appendChild(btn);

    if (showIosModal && st.isIOS) {
      const modal = el('div', 'fixed inset-0 z-[100] bg-black/70 flex items-center justify-center p-4');
      const box = el('div', 'w-full max-w-sm rounded-2xl p-6 nx-glass-panel space-y-3 text-xs');
      box.append(
        el('h3', 'font-[Manrope] text-base font-extrabold text-[#F0D98A]', 'Install CRYPTOSCAN IA SIGNAL TRADING on iPhone / iPad'),
        el('p', 'text-[#CBD5E1] leading-relaxed', '1. Tap the Share button in Safari.'),
        el('p', 'text-[#CBD5E1] leading-relaxed', '2. Scroll down and select "Add to Home Screen".'),
      );
      const close = el('button', 'w-full py-2.5 rounded-xl nx-gold-btn font-bold cursor-pointer', 'Close');
      close.type = 'button';
      close.addEventListener('click', () => {
        showIosModal = false;
        render(updateManager.getState());
      });
      box.appendChild(close);
      modal.appendChild(box);
      host.appendChild(modal);
    }
  };

  const unsub = updateManager.subscribe(render);
  return { element: host, dispose: unsub };
}

/**
 * Reusable Admin Update Management Dashboard panel.
 */
export async function mountAdminUpdatesPanel(container: HTMLElement): Promise<void> {
  container.replaceChildren(
    el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-6 text-xs text-[#94A3B8]', 'Loading update release manager...'),
  );

  let overview: AdminUpdateOverviewDto;
  try {
    overview = await updateManager.getAdminOverview();
  } catch (err) {
    container.replaceChildren(
      el(
        'div',
        'rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-5 text-xs text-[#FCA5A5]',
        err instanceof Error ? err.message : 'Unable to load update dashboard.',
      ),
    );
    return;
  }

  const wrap = el('div', 'space-y-5');
  const feedback = el('div', 'hidden px-3.5 py-2.5 rounded-xl text-xs border');
  const showMsg = (ok: boolean, msg: string) => {
    feedback.className = ok
      ? 'px-3.5 py-2.5 rounded-xl text-xs border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
      : 'px-3.5 py-2.5 rounded-xl text-xs border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]';
    feedback.textContent = msg;
    feedback.classList.remove('hidden');
  };
  wrap.appendChild(feedback);

  // KPIs
  const kGrid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
  const kpi = (lbl: string, val: string, sub: string, cls = 'text-white') => {
    const c = el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-4 space-y-0.5');
    c.append(
      el('div', 'text-[10px] uppercase tracking-wider text-[#94A3B8]', lbl),
      el('div', `font-[Manrope] text-xl font-extrabold tabular-nums ${cls}`, val),
      el('div', 'text-[10px] font-mono text-[#94A3B8]', sub),
    );
    return c;
  };
  const totalAdoption = overview.adoption.reduce((acc, a) => acc + a.deviceCount, 0);
  kGrid.append(
    kpi('Active Web Version', `v${overview.activeWeb.version}`, `Min: v${overview.activeWeb.minSupportedVersion} · ${overview.activeWeb.status}`, 'text-[#F0D98A]'),
    kpi('Active APK Version', `v${overview.activeApk.version}`, `Code ${overview.activeApk.versionCode} · ${overview.activeApk.status}`, 'text-[#6EE7B7]'),
    kpi('Total Active Devices', String(totalAdoption), `${overview.adoption.length} version bucket(s)`),
    kpi('Update Alerts Sent', String(overview.notifications.length), 'Admin broadcast log'),
  );
  wrap.appendChild(kGrid);

  const mkInput = (lbl: string, placeholder: string, value = '', type = 'text') => {
    const l = el('label', 'flex flex-col gap-1 text-[#CBD5E1] text-xs');
    l.appendChild(el('span', 'text-[11px] text-[#94A3B8]', lbl));
    const i = document.createElement('input');
    i.type = type;
    i.placeholder = placeholder;
    i.value = value;
    i.className = 'px-3 py-2 rounded-lg bg-[#05070B] border border-white/[0.14] text-white font-mono text-xs';
    l.appendChild(i);
    return { l, i };
  };

  // Publish Web & APK Release forms side by side
  const formsGrid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');

  // 1) Publish Web Release
  const webCard = el('section', 'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] p-4 space-y-3');
  webCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-[#F0D98A]', 'Publish Web Application Release (PWA)'));
  const wForm = document.createElement('form');
  wForm.className = 'space-y-2.5';
  const wVer = mkInput('New Web Version (semver)', '2.1.0');
  const wMin = mkInput('Minimum Supported Version', '1.0.0', overview.activeWeb.minSupportedVersion);
  const wNotes = mkInput('Release Notes', 'Performance improvements and bug fixes');
  const wMandLbl = el('label', 'flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer');
  const wMandCb = document.createElement('input');
  wMandCb.type = 'checkbox';
  wMandCb.className = 'accent-[#D4AF37]';
  wMandLbl.append(wMandCb, el('span', '', 'Mark as mandatory update'));
  const wBtn = el('button', 'w-full py-2.5 rounded-lg nx-gold-btn text-xs font-extrabold cursor-pointer', 'Publish Web Release');
  wBtn.type = 'submit';
  wForm.append(wVer.l, wMin.l, wNotes.l, wMandLbl, wBtn);
  wForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    wBtn.disabled = true;
    try {
      await updateManager.publishWebRelease({
        version: wVer.i.value.trim(),
        minSupportedVersion: wMin.i.value.trim(),
        releaseNotes: wNotes.i.value.trim(),
        mandatory: wMandCb.checked,
      });
      await mountAdminUpdatesPanel(container);
    } catch (err) {
      showMsg(false, err instanceof Error ? err.message : 'Failed to publish web release.');
      wBtn.disabled = false;
    }
  });
  const rollbackBtn = el(
    'button',
    'w-full py-2 rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D] text-xs font-semibold hover:bg-[#F59E0B]/20 cursor-pointer',
    'Rollback Faulty Web Release',
  );
  rollbackBtn.type = 'button';
  rollbackBtn.addEventListener('click', async () => {
    rollbackBtn.disabled = true;
    try {
      await updateManager.rollbackWeb();
      await mountAdminUpdatesPanel(container);
    } catch (err) {
      showMsg(false, err instanceof Error ? err.message : 'Rollback unavailable.');
      rollbackBtn.disabled = false;
    }
  });
  webCard.append(wForm, rollbackBtn);

  // 2) Publish APK Release
  const apkCard = el('section', 'rounded-xl border border-white/[0.1] bg-[#0D1119] p-4 space-y-3');
  apkCard.append(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Publish Signed Android APK Release'));
  const aForm = document.createElement('form');
  aForm.className = 'space-y-2.5';
  const aVer = mkInput('APK Version (semver)', '2.1.0');
  const aCode = mkInput('Android versionCode', String(overview.activeApk.versionCode + 1), String(overview.activeApk.versionCode + 1), 'number');
  const aMin = mkInput('Minimum Supported Version', '1.0.0', overview.activeApk.minSupportedVersion);
  const aUrl = mkInput('HTTPS Download URL', 'https://cdn.example.com/NOVEXIA-v2.1.0.apk', overview.activeApk.downloadUrl);
  const aSig = mkInput('SHA-256 Signing Cert Fingerprint', 'Optional hex fingerprint for verification', overview.activeApk.sha256Signature);
  const aNotes = mkInput('Release Notes', 'Android signed release notes');
  const aBtn = el('button', 'w-full py-2.5 rounded-lg bg-[#10B981] text-[#05070B] text-xs font-extrabold cursor-pointer', 'Publish APK Release');
  aBtn.type = 'submit';
  aForm.append(aVer.l, aCode.l, aMin.l, aUrl.l, aSig.l, aNotes.l, aBtn);
  aForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    aBtn.disabled = true;
    try {
      await updateManager.publishApkRelease({
        version: aVer.i.value.trim(),
        versionCode: Number(aCode.i.value || 1),
        minSupportedVersion: aMin.i.value.trim(),
        downloadUrl: aUrl.i.value.trim(),
        fileName: `NOVEXIA-v${aVer.i.value.trim()}-signed.apk`,
        sha256Signature: aSig.i.value.trim(),
        releaseNotes: aNotes.i.value.trim(),
        mandatory: false,
      });
      await mountAdminUpdatesPanel(container);
    } catch (err) {
      showMsg(false, err instanceof Error ? err.message : 'Failed to publish APK release.');
      aBtn.disabled = false;
    }
  });
  apkCard.append(
    aForm,
    el('p', 'text-[10px] text-[#94A3B8]', 'Android APK updates always require official user-approved installation. Never silently install an APK.'),
  );
  formsGrid.append(webCard, apkCard);
  wrap.appendChild(formsGrid);

  // Notify all users + Adoption + Disable faulty updates
  const opsGrid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');
  const notifCard = el('section', 'rounded-xl border border-white/[0.1] bg-[#0D1119] p-4 space-y-3');
  notifCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Broadcast Update Notification to Users'));
  const nTitle = mkInput('Title', 'CRYPTOSCAN IA SIGNAL TRADING Update Available');
  const nMsg = mkInput('Message', 'A new update is ready with improvements.');
  const nBtn = el('button', 'px-4 py-2 rounded-lg border border-[#D4AF37]/40 text-[#F0D98A] text-xs font-bold hover:bg-[#D4AF37]/10 cursor-pointer', 'Notify All Users');
  nBtn.type = 'button';
  nBtn.addEventListener('click', async () => {
    nBtn.disabled = true;
    try {
      await updateManager.notifyAllUsers({
        channel: 'all',
        version: overview.activeWeb.version,
        title: nTitle.i.value.trim(),
        message: nMsg.i.value.trim(),
      });
      await mountAdminUpdatesPanel(container);
    } catch (err) {
      showMsg(false, err instanceof Error ? err.message : 'Unable to send notification.');
      nBtn.disabled = false;
    }
  });
  notifCard.append(nTitle.l, nMsg.l, nBtn);

  const histCard = el('section', 'rounded-xl border border-white/[0.1] bg-[#0D1119] p-4 space-y-2');
  histCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Release History & Emergency Disable'));
  const hList = el('div', 'space-y-2 max-h-56 overflow-y-auto');
  for (const r of overview.webHistory) {
    const row = el('div', 'rounded-lg bg-[#05070B] border border-white/[0.08] px-3 py-2 flex items-center justify-between gap-2 text-xs font-mono');
    row.append(
      el('span', 'text-[#CBD5E1]', `WEB v${r.version} · ${r.status}`),
    );
    if (r.status === 'ACTIVE') {
      const disBtn = el('button', 'px-2 py-1 rounded bg-[#EF4444]/15 text-[#FCA5A5] border border-[#EF4444]/30 text-[10px] cursor-pointer', 'Disable');
      disBtn.type = 'button';
      disBtn.addEventListener('click', async () => {
        try {
          await updateManager.disableRelease('web', r.version);
          await mountAdminUpdatesPanel(container);
        } catch (err) {
          showMsg(false, err instanceof Error ? err.message : 'Unable to disable.');
        }
      });
      row.appendChild(disBtn);
    }
    hList.appendChild(row);
  }
  for (const r of overview.apkHistory) {
    const row = el('div', 'rounded-lg bg-[#05070B] border border-white/[0.08] px-3 py-2 flex items-center justify-between gap-2 text-xs font-mono');
    row.append(el('span', 'text-[#6EE7B7]', `APK v${r.version} (#${r.versionCode}) · ${r.status}`));
    if (r.status === 'ACTIVE') {
      const disBtn = el('button', 'px-2 py-1 rounded bg-[#EF4444]/15 text-[#FCA5A5] border border-[#EF4444]/30 text-[10px] cursor-pointer', 'Disable');
      disBtn.type = 'button';
      disBtn.addEventListener('click', async () => {
        try {
          await updateManager.disableRelease('apk', r.version);
          await mountAdminUpdatesPanel(container);
        } catch (err) {
          showMsg(false, err instanceof Error ? err.message : 'Unable to disable.');
        }
      });
      row.appendChild(disBtn);
    }
    hList.appendChild(row);
  }
  histCard.appendChild(hList);
  opsGrid.append(notifCard, histCard);
  wrap.appendChild(opsGrid);

  // Adoption metrics
  const adoptCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-4 space-y-2');
  adoptCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Update Adoption Metrics'));
  if (overview.adoption.length === 0) {
    adoptCard.appendChild(el('p', 'text-xs text-[#94A3B8]', 'No device heartbeats recorded yet.'));
  } else {
    for (const a of overview.adoption) {
      adoptCard.appendChild(
        el(
          'div',
          'flex items-center justify-between text-xs font-mono border-b border-white/[0.06] py-1.5',
          `${a.channel.toUpperCase()} v${a.version} — ${a.deviceCount} device(s) · last seen ${a.lastSeenAtUtc.slice(0, 19).replace('T', ' ')} UTC`,
        ),
      );
    }
  }
  wrap.appendChild(adoptCard);

  container.replaceChildren(wrap);
}
