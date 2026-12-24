import { el } from './dom.ts';
import { t } from '../i18n/index.ts';
import { adMobService } from '../services/adMobService.ts';
import { createGoldCoin3D, openUnlockSignalModal } from './goldCoin.ts';
import {
  DAILY_FREE_SIGNAL_ATTEMPTS,
  MAX_DAILY_AD_REWARDS,
  QUOTA_TIMEZONE,
  type AdRewardEventDto,
  type DailyQuotaDto,
  type GoldTransactionDto,
  type PublicAdMobConfigDto,
  type SignalCreditsDto,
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

function badgeForGoldTxType(type: GoldTransactionDto['type']): { label: string; cls: string } {
  if (type === 'ADMIN_BONUS') {
    return {
      label: 'ADMIN BONUS',
      cls: 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]',
    };
  }
  if (type === 'ADMIN_DEDUCTION') {
    return {
      label: 'ADMIN DEDUCTION',
      cls: 'border-[#EF4444]/40 bg-[#EF4444]/12 text-[#FCA5A5]',
    };
  }
  return {
    label: 'REWARDED AD',
    cls: 'border-[#D4AF37]/40 bg-[#D4AF37]/12 text-[#F0D98A]',
  };
}

function buildGoldHistorySection(
  goldTransactions: GoldTransactionDto[],
  recentEvents: AdRewardEventDto[],
): HTMLElement {
  const histWrap = el('div', 'relative z-10 pt-3 border-t border-white/[0.08] space-y-2.5');
  histWrap.appendChild(
    el('h3', 'text-[11px] font-mono uppercase tracking-[0.16em] text-[#94A3B8]', 'GOLD COIN & REWARD HISTORY'),
  );

  if (goldTransactions.length > 0) {
    const list = el('div', 'space-y-1.5 max-h-56 overflow-y-auto pr-1');
    for (const tx of goldTransactions.slice(0, 20)) {
      const badge = badgeForGoldTxType(tx.type);
      const isAdBonusAttempt = tx.type === 'REWARDED_AD';
      const isPositive = tx.amount > 0;
      const amountLabel = isAdBonusAttempt
        ? '+1 BONUS ATTEMPT'
        : isPositive
          ? `+${tx.amount} GOLD`
          : `${tx.amount} GOLD`;
      const amountCls = isAdBonusAttempt
        ? 'text-[#F0D98A]'
        : isPositive
          ? 'text-[#6EE7B7]'
          : 'text-[#FCA5A5]';
      const balSuffix = isAdBonusAttempt
        ? ` · GOLD Bal: ${tx.balanceAfter}`
        : ` · Bal: ${tx.balanceAfter} GOLD`;

      const row = el(
        'div',
        'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#06080D]/80 px-3 py-2.5 text-[11px]',
      );
      const left = el('div', 'flex items-start gap-2.5 min-w-0 flex-1');
      left.appendChild(createGoldCoin3D('xs', { spinning: false }));
      const meta = el('div', 'min-w-0 space-y-0.5');
      meta.append(
        el('div', `font-mono font-extrabold tabular-nums ${amountCls}`, `${amountLabel}${balSuffix}`),
        el('div', 'text-[10px] text-[#CBD5E1] truncate', tx.description),
        el(
          'div',
          'text-[10px] font-mono text-[#64748B]',
          `${tx.createdAtUtc.slice(0, 19).replace('T', ' ')} UTC · ${tx.adminEmail ? `Admin: ${tx.adminEmail}` : 'Google AdMob SSV'}`,
        ),
      );
      left.appendChild(meta);
      row.append(
        left,
        el('span', `px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold shrink-0 ${badge.cls}`, badge.label),
      );
      list.appendChild(row);
    }
    histWrap.appendChild(list);
    return histWrap;
  }

  if (recentEvents.length === 0) {
    histWrap.appendChild(
      el('p', 'text-xs text-[#64748B]', t('gold.historyEmpty')),
    );
    return histWrap;
  }

  const list = el('div', 'space-y-1.5 max-h-44 overflow-y-auto pr-1');
  for (const ev of recentEvents.slice(0, 8)) {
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
        ev.status === 'CREDITED' ? '+1 BONUS ATTEMPT' : '0 ATTEMPT',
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
  return histWrap;
}

/**
 * Renders the Daily Signal Attempts card + strictly separated GOLD Coin wallet:
 * - ADMIN or admin-granted unlimited access: ∞ UNLIMITED attempts & zero ads.
 * - AD_FREE (lifetime) or admin ADS DISABLED: 10/10 daily free attempts (Africa/Algiers), ZERO ads or rewarded buttons.
 * - FREE: 10/10 daily free attempts + up to 10/10 SSV-verified bonus attempts per day (Africa/Algiers).
 * - GOLD coins are kept strictly SEPARATE from signal attempts and are never auto-converted.
 */
export function renderRewardedCreditsCard(options: {
  userId: string;
  isAdmin?: boolean;
  isAdFreeLifetime?: boolean;
  adminAdsDisabled?: boolean;
  quota?: DailyQuotaDto | null;
  credits: SignalCreditsDto | null;
  recentEvents?: AdRewardEventDto[];
  goldTransactions?: GoldTransactionDto[];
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
  const isAdminAdsDisabled = Boolean(options.adminAdsDisabled);
  const q = options.quota ?? null;
  const isUnlimited = isAdmin || Boolean(q?.isUnlimited || options.credits?.isUnlimited);
  const noAdsExperience = isAdFree || isAdminAdsDisabled;

  if (isAdmin || (q?.unlimitedGrantedByAdmin && isUnlimited)) {
    const row = el('div', 'relative z-10 flex flex-wrap items-center justify-between gap-4');
    const left = el('div', 'flex items-center gap-4');
    left.appendChild(createGoldCoin3D('md', { spinning: true, label: 'GOLD' }));
    const info = el('div', 'space-y-0.5');
    info.append(
      el(
        'h2',
        'font-[Manrope] text-lg font-extrabold text-white',
        isAdmin ? t('gold.walletTitle') : 'UNLIMITED SIGNAL ATTEMPTS',
      ),
      el(
        'p',
        'text-xs text-[#94A3B8]',
        isAdmin
          ? t('gold.adminUnlimitedDesc')
          : `An administrator granted unlimited signal generation access on your account. Separate GOLD balance: ${options.credits?.available ?? 0} GOLD.`,
      ),
    );
    left.appendChild(info);
    row.append(
      left,
      el(
        'span',
        'px-3.5 py-1.5 rounded-full text-xs font-extrabold border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]',
        '∞ UNLIMITED',
      ),
    );
    card.appendChild(row);
    if (!isAdmin) {
      const goldTxs = options.goldTransactions ?? [];
      if (goldTxs.length > 0) {
        card.appendChild(buildGoldHistorySection(goldTxs, options.recentEvents ?? []));
      }
    }
    return card;
  }

  const c: SignalCreditsDto = options.credits ?? {
    userId: options.userId,
    available: 0,
    adsWatched: 0,
    earned: 0,
    used: 0,
    dailyDateUtc: new Date().toISOString().slice(0, 10),
    dailyFreeAvailable: DAILY_FREE_SIGNAL_ATTEMPTS,
    dailyFreeUsed: 0,
    dailyFreeLimit: DAILY_FREE_SIGNAL_ATTEMPTS,
    dailyRewardsEarned: 0,
    dailyRewardsLimit: MAX_DAILY_AD_REWARDS,
    totalAvailableToday: DAILY_FREE_SIGNAL_ATTEMPTS,
    isUnlimited: false,
    isAdFreeLifetime: isAdFree,
    adminAdsDisabled: isAdminAdsDisabled,
    adsEnabled: !noAdsExperience,
    updatedAtUtc: '',
  };

  const freeLimit = q?.freeLimit ?? c.dailyFreeLimit ?? DAILY_FREE_SIGNAL_ATTEMPTS;
  const freeRemaining = q?.freeRemaining ?? c.dailyFreeAvailable ?? DAILY_FREE_SIGNAL_ATTEMPTS;
  const bonusCap = q?.bonusCapFromAds ?? c.dailyRewardsLimit ?? MAX_DAILY_AD_REWARDS;
  const bonusAttempts = q?.bonusAttempts ?? Math.max(0, (c.totalAvailableToday ?? freeRemaining) - freeRemaining);
  const adsUsedToday = q?.adsUsedToday ?? c.dailyRewardsEarned ?? 0;
  const adsRemainingToday = q?.adsRemainingToday ?? Math.max(0, bonusCap - adsUsedToday);
  const totalRemaining = q?.totalRemaining ?? freeRemaining + bonusAttempts;
  const capReached = adsUsedToday >= bonusCap;
  const bonusLabel = bonusAttempts > bonusCap ? `${bonusAttempts}` : `${bonusAttempts}/${bonusCap}`;
  const goldBalance = c.available ?? 0;

  // Hero balance bar: Total Remaining Attempts (with separate GOLD Coin badge)
  const hero = el('div', 'relative z-10 flex flex-wrap items-center justify-between gap-4');
  const heroLeft = el('div', 'flex items-center gap-4 min-w-0');
  heroLeft.appendChild(createGoldCoin3D('lg', { spinning: true, label: 'PRO' }));
  const heroText = el('div', 'space-y-1 min-w-0');
  heroText.append(
    el('p', 'text-[10px] font-mono uppercase tracking-[0.18em] text-[#F0D98A]', 'DAILY SIGNAL ATTEMPTS'),
  );
  const balanceRow = el('div', 'flex items-baseline gap-2.5 flex-wrap');
  const balanceNum = el(
    'span',
    `font-[Manrope] text-3xl sm:text-4xl font-black tabular-nums bg-gradient-to-r from-[#FFF3C4] via-[#F0D98A] to-[#C89D24] bg-clip-text text-transparent ${
      options.balanceBumped ? 'gold-balance-bump' : ''
    }`,
    String(totalRemaining),
  );
  balanceNum.setAttribute('data-total-remaining-attempts', String(totalRemaining));
  balanceRow.append(
    balanceNum,
    el('span', 'font-[Manrope] text-sm font-extrabold tracking-wider text-[#F0D98A]', 'TOTAL REMAINING ATTEMPTS'),
  );
  heroText.append(
    balanceRow,
    el(
      'p',
      'text-xs text-[#94A3B8] leading-relaxed',
      isAdFree
        ? `AD-FREE lifetime active — ${freeLimit} free attempts/day reset at 00:00 Algeria time (${QUOTA_TIMEZONE}). Zero ads shown.`
        : isAdminAdsDisabled
          ? `Advertisements are disabled on your account by an administrator. ${freeLimit} free attempts/day reset at 00:00 Algeria time (${QUOTA_TIMEZONE}).`
          : `${freeLimit} free signal attempts every day (resets at 00:00 ${QUOTA_TIMEZONE}) + up to ${bonusCap} bonus attempts/day via verified rewarded ads. Failed signals never consume an attempt.`,
    ),
  );
  heroLeft.appendChild(heroText);
  hero.appendChild(heroLeft);

  const rightBadges = el('div', 'flex flex-col items-end gap-2 shrink-0');
  if (isAdFree || isAdminAdsDisabled) {
    rightBadges.appendChild(
      el(
        'span',
        'px-3.5 py-1.5 rounded-full text-[11px] font-extrabold border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]',
        isAdFree ? t('credits.adFreeActive') : 'ADS DISABLED',
      ),
    );
  }
  const separateGoldBadge = el(
    'div',
    'inline-flex items-center gap-2 rounded-xl border border-[#D4AF37]/30 bg-[#06080D]/80 px-3 py-1.5 text-[11px] font-mono',
  );
  separateGoldBadge.setAttribute('data-separate-gold-balance', String(goldBalance));
  separateGoldBadge.append(
    createGoldCoin3D('xs', { spinning: false }),
    el('span', 'text-[#94A3B8]', 'GOLD WALLET:'),
    el('span', 'font-extrabold text-[#F0D98A] tabular-nums', `${goldBalance} GOLD`),
  );
  rightBadges.appendChild(separateGoldBadge);
  hero.appendChild(rightBadges);
  card.appendChild(hero);

  // Metric tiles
  const mkStat = (label: string, value: string, accentClass: string, sub?: string, attr?: string) => {
    const box = el(
      'div',
      'relative z-10 rounded-2xl border border-white/[0.08] bg-[#06080D]/85 p-3.5 backdrop-blur-sm',
    );
    if (attr) box.setAttribute(attr, value);
    box.append(
      el('div', 'text-[10px] font-mono uppercase tracking-[0.12em] text-[#94A3B8]', label),
      el('div', `font-[Manrope] text-xl sm:text-2xl font-extrabold tabular-nums mt-1 ${accentClass}`, value),
    );
    if (sub) {
      box.appendChild(el('div', 'text-[10px] text-[#64748B] mt-0.5', sub));
    }
    return box;
  };

  if (noAdsExperience) {
    // Lifetime AD_FREE or Admin manual ad removal: ZERO ads, ZERO rewarded ad buttons
    const grid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
    grid.append(
      mkStat(
        'FREE ATTEMPTS',
        `${freeRemaining}/${freeLimit}`,
        freeRemaining > 0 ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]',
        `Resets 00:00 ${QUOTA_TIMEZONE}`,
        'data-stat-free-attempts',
      ),
      mkStat(
        'BONUS ATTEMPTS',
        bonusLabel,
        bonusAttempts > 0 ? 'text-[#F0D98A]' : 'text-[#CBD5E1]',
        'Admin-granted bonus pool',
        'data-stat-bonus-attempts',
      ),
      mkStat(
        'TOTAL REMAINING',
        String(totalRemaining),
        totalRemaining > 0 ? 'text-[#F0D98A]' : 'text-[#FCA5A5]',
        'Available for signals now',
        'data-stat-total-remaining',
      ),
      mkStat(
        'GOLD COINS (SEPARATE)',
        String(goldBalance),
        goldBalance > 0 ? 'text-[#F0D98A]' : 'text-[#CBD5E1]',
        'Never auto-converted',
        'data-stat-gold-separate',
      ),
    );
    card.appendChild(grid);

    if (options.onGenerateSignalWithCredit) {
      const genBtn = el(
        'button',
        'relative z-10 px-5 py-3 rounded-xl bg-gradient-to-r from-[#C89D24] via-[#F0D98A] to-[#C89D24] text-[#06080D] text-xs font-black tracking-wide hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer',
        t('credits.useAttemptBtn'),
      );
      genBtn.type = 'button';
      genBtn.disabled = totalRemaining <= 0 || adMobService.isAnalysisActive();
      genBtn.addEventListener('click', () => {
        if (totalRemaining <= 0 || genBtn.disabled) return;
        genBtn.disabled = true;
        options.onGenerateSignalWithCredit?.();
      });
      card.appendChild(genBtn);
    }

    const goldTxs = options.goldTransactions ?? [];
    if (goldTxs.length > 0) {
      card.appendChild(buildGoldHistorySection(goldTxs, options.recentEvents ?? []));
    }
    return card;
  }

  // FREE users: 10 daily free attempts + up to 10/day SSV-verified bonus attempts + separate GOLD coin wallet
  const grid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
  grid.append(
    mkStat(
      'FREE ATTEMPTS',
      `${freeRemaining}/${freeLimit}`,
      freeRemaining > 0 ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]',
      `Resets 00:00 ${QUOTA_TIMEZONE}`,
      'data-stat-free-attempts',
    ),
    mkStat(
      'BONUS ATTEMPTS',
      bonusLabel,
      bonusAttempts > 0 ? 'text-[#F0D98A]' : 'text-[#CBD5E1]',
      'Earned via rewarded ads / admin',
      'data-stat-bonus-attempts',
    ),
    mkStat(
      'REWARDED ADS',
      `${adsUsedToday}/${bonusCap}`,
      capReached ? 'text-[#FCD34D]' : 'text-white',
      `${adsRemainingToday} available today`,
      'data-stat-rewarded-ads',
    ),
    mkStat(
      'TOTAL REMAINING',
      String(totalRemaining),
      totalRemaining > 0 ? 'text-[#F0D98A]' : 'text-[#FCA5A5]',
      `Separate GOLD: ${goldBalance}`,
      'data-stat-total-remaining',
    ),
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
    el(
      'span',
      '',
      capReached
        ? t('credits.dailyCap', { max: bonusCap })
        : `WATCH AD (+1 BONUS ATTEMPT · ${adsRemainingToday} LEFT)`,
    ),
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
      if (totalRemaining <= 0) {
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

  // Note clarifying GOLD coin separation
  card.appendChild(
    el(
      'p',
      'relative z-10 text-[11px] text-[#94A3B8]',
      `GOLD Coins (${goldBalance} GOLD) are tracked separately from signal-generation attempts and are never automatically converted.`,
    ),
  );

  // Subtle honest runtime/consent status note
  if (capReached) {
    card.appendChild(el('p', 'relative z-10 text-[11px] text-[#FCD34D]', t('credits.dailyCap', { max: bonusCap })));
  } else if (!isNative) {
    card.appendChild(el('p', 'relative z-10 text-[11px] text-[#94A3B8]', t('credits.webUnavailable')));
  } else if (!consentOk) {
    card.appendChild(el('p', 'relative z-10 text-[11px] text-[#FCD34D]', t('credits.consentNeeded')));
  } else if (!rewardedEnabled) {
    card.appendChild(el('p', 'relative z-10 text-[11px] text-[#94A3B8]', t('credits.noAdAvailable')));
  }

  // Unified GOLD Coin & Reward History
  card.appendChild(buildGoldHistorySection(options.goldTransactions ?? [], options.recentEvents ?? []));

  if (isNative && rewardedEnabled && consentOk && !capReached && !adMobService.canShowRewarded()) {
    void adMobService.preloadRewarded();
  }

  return card;
}
