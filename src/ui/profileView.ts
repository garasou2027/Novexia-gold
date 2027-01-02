import { el } from './dom.ts';
import { t } from '../i18n/index.ts';
import { saasApi } from '../services/saasApi.ts';
import { adMobService } from '../services/adMobService.ts';
import { updateManager } from '../services/updateManager.ts';
import { TIMEFRAMES, type Timeframe } from '../xauusd/types.ts';
import { openDeleteAccountModal } from './privacyAndDeletion.ts';
import { mountUserWorkspacePanel } from './userWorkspacePanel.ts';
import { deleteOwnFirestoreWorkspace, exportUserDataJson } from '../services/userWorkspaceService.ts';
import {
  isAdminOnlyNotificationKind,
  type NotificationDto,
  type PaymentInvoiceDto,
  type ProfileDto,
  type PublicUserDto,
  type SubscriptionDto,
} from '../saas/types.ts';

export function renderProfileView(options: {
  user: PublicUserDto;
  profile: ProfileDto;
  subscription: SubscriptionDto;
  invoices: PaymentInvoiceDto[];
  notifications: NotificationDto[];
  onProfileUpdated: (profile: ProfileDto) => void;
  onRenew: () => void;
  onLogout: () => void;
  onAccountDeleted?: () => void;
  onOpenPrivacy?: () => void;
}): HTMLElement {
  const wrap = el('div', 'max-w-5xl mx-auto space-y-5');

  const grid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-5');

  // Account & Subscription Card
  const subCard = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0D1119] p-6 space-y-4');
  subCard.append(
    el('h2', 'font-[Manrope] text-lg font-extrabold text-white', t('prof.title')),
  );
  const kv = (k: string, v: string, cls = 'text-white') => {
    const row = el('div', 'flex items-center justify-between gap-3 py-2 border-b border-white/[0.06] text-xs');
    row.append(el('span', 'text-[#94A3B8]', k), el('span', `font-mono font-medium text-end ${cls}`, v));
    return row;
  };
  const s = options.subscription;
  const isAdFree = Boolean(s.isAdFreeLifetime);
  subCard.append(
    kv(t('prof.fullName'), options.user.fullName),
    kv(t('prof.email'), options.user.email),
    kv(t('prof.emailVerified'), options.user.emailVerified ? t('common.yes') : t('common.pending'), options.user.emailVerified ? 'text-[#6EE7B7]' : 'text-[#FCD34D]'),
    kv(t('prof.role'), options.user.role === 'ADMIN' ? t('prof.roleAdmin') : t('prof.roleClient')),
    kv(t('prof.joined'), options.user.createdAtUtc),
    kv(
      t('prof.subStatus'),
      isAdFree ? t('bar.premiumActive') : 'FREE',
      isAdFree ? 'text-[#6EE7B7]' : 'text-[#FCD34D]',
    ),
    kv(t('prof.daysLeft'), isAdFree ? t('prof.daysUnit') : 'FREE (1 / UTC)'),
  );
  if (isAdFree) {
    subCard.append(
      kv(t('prof.start'), s.purchasedAtUtc ?? s.startAtUtc ?? '—'),
      kv(t('prof.expires'), t('pay.expires'), 'text-[#6EE7B7]'),
    );
    if (s.network) subCard.append(kv(t('pay.networkLabel'), s.network));
    if (s.txId) subCard.append(kv('TXID', `${s.txId.slice(0, 16)}…`));
  }

  const btnRow = el('div', 'flex flex-wrap gap-2 pt-2');
  const renewBtn = el(
    'button',
    'px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold hover:bg-[#E5C65C] cursor-pointer',
    isAdFree ? t('prof.extendBtn') : t('prof.renewBtn'),
  );
  renewBtn.type = 'button';
  renewBtn.addEventListener('click', options.onRenew);

  const outBtn = el(
    'button',
    'px-4 py-2.5 rounded-lg border border-[#EF4444]/40 text-[#FCA5A5] text-xs font-semibold hover:bg-[#EF4444]/10 cursor-pointer',
    t('prof.logoutBtn'),
  );
  outBtn.type = 'button';
  outBtn.addEventListener('click', options.onLogout);

  const exportQuickBtn = el(
    'button',
    'px-4 py-2.5 rounded-lg border border-[#D4AF37]/45 text-[#F0D98A] text-xs font-semibold hover:bg-[#D4AF37]/10 cursor-pointer',
    'Exporter mes données (JSON)',
  );
  exportQuickBtn.type = 'button';
  exportQuickBtn.addEventListener('click', async () => {
    exportQuickBtn.disabled = true;
    try {
      await exportUserDataJson();
    } catch {
      // Detailed feedback shown inside workspace panel below
    } finally {
      exportQuickBtn.disabled = false;
    }
  });

  btnRow.append(renewBtn, exportQuickBtn, outBtn);
  subCard.appendChild(btnRow);

  // Edit Preferences Card
  const prefCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0D1119] p-6 space-y-4');
  prefCard.append(el('h2', 'font-[Manrope] text-lg font-bold text-white', t('prof.prefsTitle')));
  const msg = el('div', 'hidden text-xs px-3 py-2 rounded-lg border');

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.value = options.profile.displayName;
  nameInput.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white';

  const tfSelect = document.createElement('select');
  tfSelect.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white';
  for (const tf of TIMEFRAMES) {
    const opt = document.createElement('option');
    opt.value = tf;
    opt.textContent = tf;
    opt.selected = opt.value === options.profile.preferredTimeframe;
    tfSelect.appendChild(opt);
  }

  const tzInput = document.createElement('input');
  tzInput.type = 'text';
  tzInput.value = options.profile.timezone;
  tzInput.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white';

  const saveBtn = el(
    'button',
    'px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold hover:bg-[#E5C65C] cursor-pointer',
    t('prof.savePrefs'),
  );
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    try {
      const res = await saasApi.updateProfile({
        displayName: nameInput.value.trim(),
        preferredTimeframe: tfSelect.value as Timeframe,
        timezone: tzInput.value.trim(),
      });
      msg.className = 'text-xs px-3 py-2 rounded-lg border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]';
      msg.textContent = t('prof.prefsSaved');
      options.onProfileUpdated(res.profile);
    } catch (err) {
      msg.className = 'text-xs px-3 py-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]';
      msg.textContent = err instanceof Error ? err.message : t('common.error');
    } finally {
      saveBtn.disabled = false;
    }
  });

  const fld = (lbl: string, node: HTMLElement) => {
    const d = el('div', 'space-y-1');
    d.append(el('label', 'text-xs text-[#CBD5E1]', lbl), node);
    return d;
  };
  prefCard.append(msg, fld(t('prof.displayName'), nameInput), fld(t('prof.preferredTf'), tfSelect), fld(t('prof.timezone'), tzInput), saveBtn);

  grid.append(subCard, prefCard);
  wrap.appendChild(grid);
  wrap.appendChild(mountUserWorkspacePanel({ userFullName: options.user.fullName }));

  // Notifications (defense-in-depth: hide admin-only notifications from non-admin users)
  const visibleNotifs =
    options.user.role === 'ADMIN'
      ? options.notifications
      : options.notifications.filter((n) => !isAdminOnlyNotificationKind(n.kind));
  const notifCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0D1119] p-6 space-y-3');
  const nHead = el('div', 'flex items-center justify-between');
  nHead.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', t('prof.notifsTitle')));
  notifCard.appendChild(nHead);
  if (visibleNotifs.length === 0) {
    notifCard.appendChild(el('p', 'text-xs text-[#94A3B8]', t('prof.noNotifs')));
  } else {
    for (const n of visibleNotifs.slice(0, 12)) {
      const item = el('div', 'py-2 border-b border-white/[0.06] text-xs');
      item.append(
        el('div', 'flex items-center justify-between gap-2 font-semibold text-white', n.title),
        el('p', 'text-[#CBD5E1] mt-0.5', n.message),
        el('span', 'text-[10px] font-mono text-[#64748B]', n.createdAtUtc),
      );
      notifCard.appendChild(item);
    }
  }
  wrap.appendChild(notifCard);

  // Advertising Consent Preferences (Android APK / UMP) — hidden for active PREMIUM subscribers
  if (!isAdFree) {
    const consentCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0D1119] p-6 space-y-3');
    consentCard.append(
      el('h3', 'font-[Manrope] text-sm font-bold text-white', t('admob.consentTitle')),
      el('p', 'text-xs text-[#94A3B8] leading-relaxed', t('admob.consentDesc')),
    );
    const statusEl = el('div', 'text-xs font-mono text-[#F0D98A]');
    const syncConsentLabel = () => {
      const c = adMobService.getConsent();
      const label =
        c === 'GRANTED'
          ? t('admob.consentGranted')
          : c === 'DECLINED'
            ? t('admob.consentDeclined')
            : t('admob.consentUnknown');
      statusEl.textContent = `${t('admob.consentStatus')} ${label}`;
    };
    syncConsentLabel();

    const cBtns = el('div', 'flex flex-wrap gap-2 pt-1');
    const acceptBtn = el(
      'button',
      'px-3.5 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-bold hover:bg-[#E5C65C] cursor-pointer',
      t('admob.consentAccept'),
    );
    acceptBtn.type = 'button';
    acceptBtn.addEventListener('click', async () => {
      adMobService.setConsent('GRANTED');
      await adMobService.requestNativeConsent();
      syncConsentLabel();
    });
    const declineBtn = el(
      'button',
      'px-3.5 py-2 rounded-lg border border-white/[0.16] text-[#CBD5E1] text-xs font-semibold hover:bg-white/[0.06] cursor-pointer',
      t('admob.consentDecline'),
    );
    declineBtn.type = 'button';
    declineBtn.addEventListener('click', () => {
      adMobService.setConsent('DECLINED');
      syncConsentLabel();
    });
    cBtns.append(acceptBtn, declineBtn);
    consentCard.append(statusEl, cBtns);
    wrap.appendChild(consentCard);
  }

  // Privacy & Permanent Account Deletion (Google Play Readiness)
  const dangerCard = el('section', 'rounded-2xl border border-[#EF4444]/35 bg-[#0D1119] p-6 space-y-3');
  dangerCard.append(
    el(
      'span',
      'inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D] text-[10px] font-bold',
      t('privacy.playStatusBadge'),
    ),
    el('h3', 'font-[Manrope] text-sm font-bold text-white', t('del.title')),
    el('p', 'text-xs text-[#94A3B8] leading-relaxed', t('del.subtitle')),
  );
  const dBtns = el('div', 'flex flex-wrap items-center gap-2.5 pt-1');
  const deleteBtn = el(
    'button',
    'px-4 py-2 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/45 text-[#FCA5A5] text-xs font-extrabold hover:bg-[#EF4444]/25 cursor-pointer',
    t('del.openBtn'),
  );
  deleteBtn.type = 'button';
  deleteBtn.addEventListener('click', () => {
    openDeleteAccountModal({
      email: options.user.email,
      onDeleted: () => {
        void deleteOwnFirestoreWorkspace().finally(() => {
          if (options.onAccountDeleted) {
            options.onAccountDeleted();
          } else {
            options.onLogout();
          }
        });
      },
    });
  });
  dBtns.appendChild(deleteBtn);

  if (options.onOpenPrivacy) {
    const privBtn = el(
      'button',
      'px-4 py-2 rounded-lg border border-white/[0.14] text-[#CBD5E1] text-xs font-semibold hover:text-white hover:border-[#D4AF37]/45 cursor-pointer',
      t('privacy.link'),
    );
    privBtn.type = 'button';
    privBtn.addEventListener('click', options.onOpenPrivacy);
    dBtns.appendChild(privBtn);
  }
  dangerCard.appendChild(dBtns);

  // App Version & APK Update Status Card
  const updCard = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0D1119] p-6 space-y-3');
  const st = updateManager.getState();
  const webLatest = st.webCheck?.latestVersion ?? st.installedVersion;
  const apkLatest = st.apkCheck?.latestVersion ?? st.installedVersion;
  const apkSig = st.manifest?.activeApk.sha256Signature || '';
  const apkUrl = st.manifest?.activeApk.downloadUrl || '';
  updCard.append(
    el('h3', 'font-[Manrope] text-sm font-bold text-[#F0D98A]', 'CRYPTOSCAN IA SIGNAL TRADING Version & Updates'),
    kv('Installed Version', `v${st.installedVersion}`, 'text-white'),
    kv('Latest Web Version', `v${webLatest}${st.webCheck?.updateAvailable ? ' (Update available)' : ' (Up to date)'}`, st.webCheck?.updateAvailable ? 'text-[#FCD34D]' : 'text-[#6EE7B7]'),
    kv('Latest Android APK', `v${apkLatest}${st.apkCheck?.updateAvailable ? ' (Update available)' : ' (Up to date)'}`, st.apkCheck?.updateAvailable ? 'text-[#FCD34D]' : 'text-[#6EE7B7]'),
  );
  if (st.manifest?.activeWeb.releaseNotes) {
    updCard.append(el('p', 'text-xs text-[#94A3B8] leading-relaxed', `Notes: ${st.manifest.activeWeb.releaseNotes}`));
  }
  if (apkSig) {
    updCard.append(el('p', 'text-[10px] font-mono text-[#94A3B8] break-all', `APK SHA-256: ${apkSig}`));
  }
  updCard.append(
    el(
      'p',
      'text-[11px] text-[#94A3B8]',
      'Native Android APK updates always require official user-approved installation and verified package signatures.',
    ),
  );
  const uBtns = el('div', 'flex flex-wrap gap-2 pt-1');
  const checkBtn = el('button', 'px-3.5 py-2 rounded-lg nx-gold-btn text-xs font-bold cursor-pointer', 'Check for Updates');
  checkBtn.type = 'button';
  checkBtn.addEventListener('click', async () => {
    checkBtn.disabled = true;
    await updateManager.checkForUpdates();
    checkBtn.disabled = false;
  });
  const recoverBtn = el('button', 'px-3.5 py-2 rounded-lg border border-white/[0.14] text-xs font-semibold text-[#CBD5E1] hover:bg-white/[0.06] cursor-pointer', 'Safe Cache Recovery');
  recoverBtn.type = 'button';
  recoverBtn.addEventListener('click', () => {
    void updateManager.clearStaticCachesAndRecover();
  });
  uBtns.append(checkBtn, recoverBtn);
  if (apkUrl) {
    const dl = document.createElement('a');
    dl.href = apkUrl;
    dl.target = '_blank';
    dl.rel = 'noopener noreferrer';
    dl.className = 'px-3.5 py-2 rounded-lg border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7] text-xs font-bold';
    dl.textContent = 'Download Official APK';
    uBtns.appendChild(dl);
  }
  updCard.appendChild(uBtns);

  wrap.append(updCard, dangerCard);

  return wrap;
}
