import { el } from './dom.ts';
import { t } from '../i18n/index.ts';
import { adMobService } from '../services/adMobService.ts';
import { saasApi } from '../services/saasApi.ts';
import type { PublicAdMobConfigDto, SignalCreditsDto } from '../saas/types.ts';

/**
 * Renders the XAUUSD signal attempts section:
 * - ADMIN: unlimited access badge, zero ads.
 * - AD_FREE (lifetime): permanent ad-free badge (ZERO ads or rewarded buttons ever shown),
 *   retains 1 free daily signal attempt (UTC).
 * - FREE: 1 free daily signal attempt + bonus SSV-verified rewarded ad credits (max 10/day UTC).
 * - NEVER mints credits client-side; refreshes strictly from server/Firestore after official SSV.
 */
export function renderRewardedCreditsCard(options: {
  userId: string;
  isAdmin?: boolean;
  isAdFreeLifetime?: boolean;
  credits: SignalCreditsDto | null;
  adMobConfig: PublicAdMobConfigDto | null;
  onCreditsUpdated: (credits: SignalCreditsDto) => void;
  onGenerateSignalWithCredit?: () => void;
  onOpenAdFreeModal?: () => void;
}): HTMLElement {
  const card = el(
    'section',
    'rounded-2xl border border-[#D4AF37]/30 bg-gradient-to-br from-[#0F131C] to-[#080B11] p-6 space-y-4',
  );
  card.setAttribute('data-rewarded-credits-card', '1');

  const isAdmin = Boolean(options.isAdmin);
  const isAdFree = Boolean(options.isAdFreeLifetime);

  if (isAdmin) {
    const row = el('div', 'flex flex-wrap items-center justify-between gap-3');
    const left = el('div', 'space-y-0.5');
    left.append(
      el('h2', 'font-[Manrope] text-base font-extrabold text-white', t('credits.sectionTitle')),
      el('p', 'text-xs text-[#94A3B8]', '∞'),
    );
    row.append(
      left,
      el(
        'span',
        'px-3 py-1 rounded-full text-xs font-extrabold border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]',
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
  const totalAvailable = isAdFree ? dailyFreeLeft : (c.totalAvailableToday ?? (dailyFreeLeft + c.available));
  const capReached = dailyRewardsEarned >= dailyRewardLimit;

  // Lifetime AD_FREE: ZERO ads, ZERO rewarded ad buttons, keeps 1 daily free attempt
  if (isAdFree) {
    const top = el('div', 'flex flex-wrap items-center justify-between gap-3');
    const left = el('div', 'space-y-0.5');
    left.append(
      el('h2', 'font-[Manrope] text-lg font-extrabold text-white', t('credits.sectionTitle')),
      el('p', 'text-xs text-[#94A3B8]', t('adfree.note')),
    );
    top.append(
      left,
      el(
        'span',
        'px-3 py-1 rounded-full text-[11px] font-extrabold border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]',
        t('credits.adFreeActive'),
      ),
    );
    card.appendChild(top);

    const grid = el('div', 'grid grid-cols-2 gap-3');
    const mkBox = (label: string, value: string, accent: string) => {
      const b = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-3.5');
      b.append(
        el('div', 'text-[11px] text-[#94A3B8]', label),
        el('div', `font-[Manrope] text-2xl font-extrabold tabular-nums mt-1 ${accent}`, value),
      );
      return b;
    };
    grid.append(
      mkBox(t('credits.dailyFree'), `${dailyFreeLeft}/${dailyFreeLimit}`, dailyFreeLeft > 0 ? 'text-[#F0D98A]' : 'text-[#FCA5A5]'),
      mkBox(t('credits.used'), String(c.used), 'text-[#CBD5E1]'),
    );
    card.appendChild(grid);

    if (options.onGenerateSignalWithCredit) {
      const genBtn = el(
        'button',
        'px-4 py-2.5 rounded-xl bg-[#D4AF37] text-[#06080D] text-xs font-extrabold hover:bg-[#E5C65C] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer',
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

  // FREE users: 1 daily free attempt + optional SSV-verified rewarded ads (max 10/day)
  card.append(
    el('h2', 'font-[Manrope] text-lg font-extrabold text-white', t('credits.sectionTitle')),
    el('p', 'text-xs text-[#94A3B8] leading-relaxed', t('credits.sectionDesc')),
  );

  const grid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
  const mkStat = (label: string, value: string, accentClass: string) => {
    const box = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-3.5');
    box.append(
      el('div', 'text-[11px] text-[#94A3B8]', label),
      el('div', `font-[Manrope] text-2xl font-extrabold tabular-nums mt-1 ${accentClass}`, value),
    );
    return box;
  };
  grid.append(
    mkStat(t('credits.dailyFree'), `${dailyFreeLeft}/${dailyFreeLimit}`, dailyFreeLeft > 0 ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'),
    mkStat(t('credits.available'), String(c.available), c.available > 0 ? 'text-[#F0D98A]' : 'text-[#CBD5E1]'),
    mkStat(t('credits.adsWatched'), `${dailyRewardsEarned}/${dailyRewardLimit}`, capReached ? 'text-[#FCD34D]' : 'text-white'),
    mkStat(t('credits.used'), String(c.used), 'text-[#CBD5E1]'),
  );
  card.appendChild(grid);

  const feedback = el('div', 'hidden px-3.5 py-2.5 rounded-xl text-xs border');
  const showMsg = (kind: 'ok' | 'warn' | 'err', text: string) => {
    feedback.className =
      kind === 'ok'
        ? 'px-3.5 py-2.5 rounded-xl text-xs border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
        : kind === 'warn'
          ? 'px-3.5 py-2.5 rounded-xl text-xs border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]'
          : 'px-3.5 py-2.5 rounded-xl text-xs border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]';
    feedback.textContent = text;
  };
  card.appendChild(feedback);

  const isNative = adMobService.detectRuntime() === 'android_native';
  const cfg = options.adMobConfig;
  const consentOk = !cfg?.requireConsent || adMobService.getConsent() === 'GRANTED';
  const rewardedEnabled = Boolean(cfg?.enabled && cfg.rewardedEnabled);
  const adReady = isNative && rewardedEnabled && consentOk && !capReached && adMobService.canShowRewarded();

  if (capReached) {
    showMsg('warn', t('credits.dailyCap', { max: dailyRewardLimit }));
  } else if (!isNative) {
    showMsg('warn', t('credits.webUnavailable'));
  } else if (!rewardedEnabled) {
    showMsg('warn', t('credits.noAdAvailable'));
  } else if (!consentOk) {
    showMsg('warn', t('credits.consentNeeded'));
  } else if (!adReady) {
    showMsg('warn', t('credits.noAdAvailable'));
  }

  const actions = el('div', 'flex flex-wrap items-center gap-3 pt-1');

  const watchBtn = el(
    'button',
    'px-4 py-2.5 rounded-xl bg-[#D4AF37] text-[#06080D] text-xs font-extrabold hover:bg-[#E5C65C] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer',
    capReached ? t('credits.dailyCap', { max: dailyRewardLimit }) : t('credits.watchBtn'),
  );
  watchBtn.type = 'button';
  watchBtn.disabled = !adReady || adMobService.isAnalysisActive();

  watchBtn.addEventListener('click', async () => {
    if (watchBtn.disabled) return;
    watchBtn.disabled = true;
    watchBtn.textContent = t('credits.watchLoading');
    const prevEarned = c.earned;
    try {
      const outcome = await adMobService.showOptionalRewarded({
        userId: options.userId,
        customData: `novexia_signal_${Date.now()}`,
      });
      if (!outcome.rewarded) {
        showMsg(
          'warn',
          outcome.reason === 'LOAD_FAILED' || outcome.reason === 'SHOW_FAILED'
            ? t('credits.noAdAvailable')
            : t('credits.rewardNotCompleted'),
        );
        return;
      }

      showMsg('warn', t('credits.rewardPendingSsv'));
      for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise((r) => window.setTimeout(r, 1500));
        const refreshed = await saasApi.getRewardCredits();
        if (refreshed.credits.earned > prevEarned) {
          showMsg('ok', t('credits.rewardConfirm'));
          options.onCreditsUpdated(refreshed.credits);
          return;
        }
      }
      const latest = await saasApi.getRewardCredits();
      options.onCreditsUpdated(latest.credits);
    } catch {
      showMsg('err', t('credits.noAdAvailable'));
    } finally {
      watchBtn.textContent = capReached ? t('credits.dailyCap', { max: dailyRewardLimit }) : t('credits.watchBtn');
      watchBtn.disabled = !(isNative && rewardedEnabled && consentOk && !capReached && adMobService.canShowRewarded());
    }
  });
  actions.appendChild(watchBtn);

  if (options.onGenerateSignalWithCredit) {
    const genBtn = el(
      'button',
      'px-4 py-2.5 rounded-xl border border-[#D4AF37]/50 text-[#F0D98A] text-xs font-bold hover:bg-[#D4AF37]/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer',
      t('credits.useAttemptBtn'),
    );
    genBtn.type = 'button';
    genBtn.disabled = totalAvailable <= 0 || adMobService.isAnalysisActive();
    genBtn.addEventListener('click', () => {
      if (totalAvailable <= 0 || genBtn.disabled) return;
      genBtn.disabled = true;
      options.onGenerateSignalWithCredit?.();
    });
    actions.appendChild(genBtn);
  }

  if (options.onOpenAdFreeModal) {
    const adFreeBtn = el(
      'button',
      'px-4 py-2.5 rounded-xl border border-[#10B981]/45 bg-[#10B981]/10 text-[#6EE7B7] text-xs font-bold hover:bg-[#10B981]/20 cursor-pointer',
      `${t('adfree.cta')} · ${t('adfree.price')}`,
    );
    adFreeBtn.type = 'button';
    adFreeBtn.addEventListener('click', options.onOpenAdFreeModal);
    actions.appendChild(adFreeBtn);
  }

  card.appendChild(actions);

  if (totalAvailable <= 0) {
    card.appendChild(el('p', 'text-[11px] text-[#94A3B8]', t('credits.zeroBlocked')));
  }

  if (isNative && rewardedEnabled && consentOk && !capReached && !adMobService.canShowRewarded()) {
    void adMobService.preloadRewarded().then((avail) => {
      if (avail) {
        watchBtn.disabled = adMobService.isAnalysisActive();
        feedback.classList.add('hidden');
      }
    });
  }

  return card;
}
