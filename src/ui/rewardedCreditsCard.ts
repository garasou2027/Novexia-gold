import { el } from './dom.ts';
import { t } from '../i18n/index.ts';
import { adMobService } from '../services/adMobService.ts';
import { createGoldCoin3D, openUnlockSignalModal } from './goldCoin.ts';
import type {
  AdRewardEventDto,
  PublicAdMobConfigDto,
  SignalCreditsDto,
} from '../saas/types.ts';

function statusBadgeForRewardEvent(status: AdRewardEventDto['status']): { label: string; cls: string } {
  if (status === 'CREDITED') {
    return {
      label: t('gold.histCredited'),
      cls: 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]',
    };
  }
  if (status === 'DUPLICATE') {
    return {
      label: t('gold.histDuplicate'),
      cls: 'border-[#F59E0B]/40 bg-[#F59E0B]/12 text-[#FCD34D]',
    };
  }
  if (status === 'REJECTED_CAP') {
    return {
      label: t('gold.histCap'),
      cls: 'border-[#F59E0B]/40 bg-[#F59E0B]/12 text-[#FCD34D]',
    };
  }
  return {
    label: t('gold.histRejected'),
    cls: 'border-[#EF4444]/40 bg-[#EF4444]/12 text-[#FCA5A5]',
  };
}

/**
 * Renders the luxury 3D GOLD Coin wallet & rewarded ad unlocks panel:
 * - ADMIN: unlimited ∞ GOLD badge, zero ads.
 * - AD_FREE (lifetime): permanent ad-free badge (ZERO ads or rewarded buttons ever shown),
 *   retains 1 free daily signal attempt (UTC).
 * - FREE: 1 free daily attempt + SSV-verified GOLD coins from rewarded ads (max 10/day UTC).
 * - NEVER mints coins client-side; refreshes strictly from server/Firestore after official SSV.
 */
export function renderRewardedCreditsCard(options: {
  userId: string;
  isAdmin?: boolean;
  isAdFreeLifetime?: boolean;
  credits: SignalCreditsDto | null;
  recentEvents?: AdRewardEventDto[];
  adMobConfig: PublicAdMobConfigDto | null;
  balanceBumped?: boolean;
  onCreditsUpdated: (credits: SignalCreditsDto) => void;
  onGenerateSignalWithCredit?: () => void;
  onOpenAdFreeModal?: () => void;
}): HTMLElement {
  const card = el(
    'section',
    'relative overflow-hidden rounded-3xl border border-[#D4AF37]/35 bg-gradient-to-br from-[#141008] via-[#0B0E14] to-[#06080D] p-6 space-y-5 shadow-[0_18px_60px_rgba(0,0,0,0.45)]',
  );
  card.setAttribute('data-rewarded-credits-card', '1');

  // Subtle metallic corner glow
  card.appendChild(
    el(
      'div',
      'pointer-events-none absolute -top-24 -right-24 w-64 h-64 rounded-full bg-[radial-gradient(circle,rgba(212,175,55,0.18)_0%,transparent_70%)]',
    ),
  );

  const isAdmin = Boolean(options.isAdmin);
  const isAdFree = Boolean(options.isAdFreeLifetime);

  if (isAdmin) {
    const row = el('div', 'relative z-10 flex flex-wrap items-center justify-between gap-4');
    const left = el('div', 'flex items-center gap-4');
    left.appendChild(createGoldCoin3D('md', { spinning: true, label: 'GOLD' }));
    const info = el('div', 'space-y-0.5');
    info.append(
      el('h2', 'font-[Manrope] text-lg font-extrabold text-white', t('gold.walletTitle')),
      el('p', 'text-xs text-[#94A3B8]', t('gold.adminUnlimitedDesc')),
    );
    left.appendChild(info);
    row.append(
      left,
      el(
        'span',
        'px-3.5 py-1.5 rounded-full text-xs font-extrabold border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]',
        t('credits.unlimitedBadge'),
      ),
    );
    card.appendChild(row);
    return card;
  }

  const c: SignalCreditsDto = options.credits ?? {
    userId: options.userId,
    available: 0,
    adsWatched: 0,
    earned: 0,
    used: 0,
    dailyDateUtc: new Date().toISOString().slice(0, 10),
    dailyFreeAvailable: 1,
    dailyFreeUsed: 0,
    dailyFreeLimit: 1,
    dailyRewardsEarned: 0,
    dailyRewardsLimit: 10,
    totalAvailableToday: 1,
    isUnlimited: false,
    isAdFreeLifetime: isAdFree,
    adsEnabled: !isAdFree,
    updatedAtUtc: '',
  };

  const dailyFreeLeft = c.dailyFreeAvailable ?? 0;
  const dailyFreeLimit = c.dailyFreeLimit ?? 1;
  const dailyRewardsEarned = c.dailyRewardsEarned ?? 0;
  const dailyRewardLimit = c.dailyRewardsLimit ?? 10;
  const totalAvailable = isAdFree
    ? dailyFreeLeft
    : (c.totalAvailableToday ?? (dailyFreeLeft + c.available));
  const capReached = dailyRewardsEarned >= dailyRewardLimit;

  // Hero balance bar with spinning 3D GOLD coin
  const hero = el('div', 'relative z-10 flex flex-wrap items-center justify-between gap-4');
  const heroLeft = el('div', 'flex items-center gap-4 min-w-0');
  heroLeft.appendChild(createGoldCoin3D('lg', { spinning: true, label: 'GOLD' }));
  const heroText = el('div', 'space-y-1 min-w-0');
  heroText.append(
    el('p', 'text-[10px] font-mono uppercase tracking-[0.18em] text-[#F0D98A]', t('gold.walletTitle')),
  );
  const balanceRow = el('div', 'flex items-baseline gap-2 flex-wrap');
  const balanceNum = el(
    'span',
    `font-[Manrope] text-3xl sm:text-4xl font-black tabular-nums bg-gradient-to-r from-[#FFF3C4] via-[#F0D98A] to-[#C89D24] bg-clip-text text-transparent ${
      options.balanceBumped ? 'gold-balance-bump' : ''
    }`,
    String(totalAvailable),
  );
  balanceNum.setAttribute('data-gold-balance-value', String(totalAvailable));
  balanceRow.append(
    balanceNum,
    el('span', 'font-[Manrope] text-sm font-extrabold tracking-wider text-[#F0D98A]', t('gold.coinUnit')),
  );
  heroText.append(
    balanceRow,
    el(
      'p',
      'text-xs text-[#94A3B8] leading-relaxed',
      isAdFree ? t('adfree.note') : t('gold.walletSubtitle'),
    ),
  );
  heroLeft.appendChild(heroText);
  hero.appendChild(heroLeft);

  if (isAdFree) {
    hero.appendChild(
      el(
        'span',
        'px-3.5 py-1.5 rounded-full text-[11px] font-extrabold border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]',
        t('credits.adFreeActive'),
      ),
    );
  }
  card.appendChild(hero);

  // Metric tiles
  const mkStat = (label: string, value: string, accentClass: string) => {
    const box = el(
      'div',
      'relative z-10 rounded-2xl border border-white/[0.08] bg-[#06080D]/85 p-3.5 backdrop-blur-sm',
    );
    box.append(
      el('div', 'text-[11px] text-[#94A3B8]', label),
      el('div', `font-[Manrope] text-xl sm:text-2xl font-extrabold tabular-nums mt-1 ${accentClass}`, value),
    );
    return box;
  };

  if (isAdFree) {
    // Lifetime AD_FREE: ZERO ads, ZERO rewarded ad buttons, keeps 1 daily free attempt
    const grid = el('div', 'grid grid-cols-2 gap-3');
    grid.append(
      mkStat(t('credits.dailyFree'), `${dailyFreeLeft}/${dailyFreeLimit}`, dailyFreeLeft > 0 ? 'text-[#F0D98A]' : 'text-[#FCA5A5]'),
      mkStat(t('credits.used'), String(c.used), 'text-[#CBD5E1]'),
    );
    card.appendChild(grid);

    if (options.onGenerateSignalWithCredit) {
      const genBtn = el(
        'button',
        'relative z-10 px-5 py-3 rounded-xl bg-gradient-to-r from-[#C89D24] via-[#F0D98A] to-[#C89D24] text-[#06080D] text-xs font-black tracking-wide hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer',
        t('credits.useAttemptBtn'),
      );
      genBtn.type = 'button';
      genBtn.disabled = totalAvailable <= 0 || adMobService.isAnalysisActive();
      genBtn.addEventListener('click', () => {
        if (totalAvailable <= 0 || genBtn.disabled) return;
        genBtn.disabled = true;
        options.onGenerateSignalWithCredit?.();
      });
      card.appendChild(genBtn);
    }
    return card;
  }

  // FREE users: 1 daily free attempt + SSV-verified GOLD coins (max 10/day)
  const grid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
  grid.append(
    mkStat(t('credits.dailyFree'), `${dailyFreeLeft}/${dailyFreeLimit}`, dailyFreeLeft > 0 ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'),
    mkStat(t('gold.bonusCoins'), String(c.available), c.available > 0 ? 'text-[#F0D98A]' : 'text-[#CBD5E1]'),
    mkStat(t('credits.adsWatched'), `${dailyRewardsEarned}/${dailyRewardLimit}`, capReached ? 'text-[#FCD34D]' : 'text-white'),
    mkStat(t('credits.used'), String(c.used), 'text-[#CBD5E1]'),
  );
  card.appendChild(grid);

  const isNative = adMobService.detectRuntime() === 'android_native';
  const cfg = options.adMobConfig;
  const consentOk = !cfg?.requireConsent || adMobService.getConsent() === 'GRANTED';
  const rewardedEnabled = Boolean(cfg?.enabled && cfg.rewardedEnabled);

  const openUnlock = () => {
    openUnlockSignalModal({
      userId: options.userId,
      currentCredits: c,
      adMobConfig: cfg,
      onCreditsUpdated: options.onCreditsUpdated,
      onRewardValidated: options.onCreditsUpdated,
    });
  };

  // Actions
  const actions = el('div', 'relative z-10 flex flex-wrap items-center gap-3 pt-1');

  const watchBtn = el(
    'button',
    'inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-[#C89D24] via-[#F0D98A] to-[#C89D24] text-[#06080D] text-xs font-black tracking-wide uppercase hover:brightness-110 disabled:opacity-45 disabled:cursor-not-allowed transition cursor-pointer shadow-[0_0_24px_rgba(212,175,55,0.28)]',
    undefined,
  );
  watchBtn.type = 'button';
  watchBtn.setAttribute('data-open-gold-unlock', '1');
  watchBtn.append(
    createGoldCoin3D('xs', { spinning: true }),
    el('span', '', capReached ? t('credits.dailyCap', { max: dailyRewardLimit }) : t('gold.watchAdCta')),
  );
  watchBtn.disabled = capReached || adMobService.isAnalysisActive();
  watchBtn.addEventListener('click', () => {
    if (!watchBtn.disabled) openUnlock();
  });
  actions.appendChild(watchBtn);

  if (options.onGenerateSignalWithCredit) {
    const genBtn = el(
      'button',
      'px-4 py-3 rounded-xl border border-[#D4AF37]/50 text-[#F0D98A] text-xs font-bold hover:bg-[#D4AF37]/10 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer',
      t('gold.generateWithCoin'),
    );
    genBtn.type = 'button';
    genBtn.disabled = adMobService.isAnalysisActive();
    genBtn.addEventListener('click', () => {
      if (adMobService.isAnalysisActive()) return;
      if (totalAvailable <= 0) {
        openUnlock();
        return;
      }
      genBtn.disabled = true;
      options.onGenerateSignalWithCredit?.();
    });
    actions.appendChild(genBtn);
  }

  if (options.onOpenAdFreeModal) {
    const adFreeBtn = el(
      'button',
      'px-4 py-3 rounded-xl border border-[#10B981]/45 bg-[#10B981]/10 text-[#6EE7B7] text-xs font-bold hover:bg-[#10B981]/20 transition cursor-pointer',
      `${t('adfree.cta')} · ${t('adfree.price')}`,
    );
    adFreeBtn.type = 'button';
    adFreeBtn.addEventListener('click', options.onOpenAdFreeModal);
    actions.appendChild(adFreeBtn);
  }
  card.appendChild(actions);

  // Subtle honest runtime/consent status note
  if (capReached) {
    card.appendChild(el('p', 'relative z-10 text-[11px] text-[#FCD34D]', t('credits.dailyCap', { max: dailyRewardLimit })));
  } else if (!isNative) {
    card.appendChild(el('p', 'relative z-10 text-[11px] text-[#94A3B8]', t('credits.webUnavailable')));
  } else if (!consentOk) {
    card.appendChild(el('p', 'relative z-10 text-[11px] text-[#FCD34D]', t('credits.consentNeeded')));
  } else if (!rewardedEnabled) {
    card.appendChild(el('p', 'relative z-10 text-[11px] text-[#94A3B8]', t('credits.noAdAvailable')));
  }

  // Real backend SSV reward history (never fake entries)
  const events = options.recentEvents ?? [];
  const histWrap = el('div', 'relative z-10 pt-3 border-t border-white/[0.08] space-y-2.5');
  histWrap.appendChild(
    el('h3', 'text-[11px] font-mono uppercase tracking-[0.16em] text-[#94A3B8]', t('gold.historyTitle')),
  );
  if (events.length === 0) {
    histWrap.appendChild(
      el('p', 'text-xs text-[#64748B]', t('gold.historyEmpty')),
    );
  } else {
    const list = el('div', 'space-y-1.5 max-h-44 overflow-y-auto pr-1');
    for (const ev of events.slice(0, 8)) {
      const badge = statusBadgeForRewardEvent(ev.status);
      const row = el(
        'div',
        'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#06080D]/80 px-3 py-2 text-[11px]',
      );
      const l = el('div', 'flex items-center gap-2 min-w-0');
      l.append(
        createGoldCoin3D('xs', { spinning: false }),
        el(
          'span',
          'font-mono text-[#E2E8F0] truncate',
          ev.status === 'CREDITED' ? '+1 GOLD' : '0 GOLD',
        ),
        el('span', 'text-[#64748B] truncate', ev.createdAtUtc.slice(0, 16).replace('T', ' ')),
      );
      row.append(
        l,
        el('span', `px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold ${badge.cls}`, badge.label),
      );
      list.appendChild(row);
    }
    histWrap.appendChild(list);
  }
  card.appendChild(histWrap);

  if (isNative && rewardedEnabled && consentOk && !capReached && !adMobService.canShowRewarded()) {
    void adMobService.preloadRewarded();
  }

  return card;
}
