import { el } from './dom.ts';
import { t } from '../i18n/index.ts';
import { adMobService } from '../services/adMobService.ts';
import { saasApi } from '../services/saasApi.ts';
import type { PublicAdMobConfigDto, SignalCreditsDto } from '../saas/types.ts';

export type GoldCoinSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

const SIZE_SPECS: Record<GoldCoinSize, { px: number; depth: number; gSize: string; subSize: string }> = {
  xs: { px: 20, depth: 1.5, gSize: '10px', subSize: '0px' },
  sm: { px: 28, depth: 2, gSize: '13px', subSize: '0px' },
  md: { px: 48, depth: 3, gSize: '20px', subSize: '6px' },
  lg: { px: 82, depth: 4.5, gSize: '33px', subSize: '9px' },
  xl: { px: 124, depth: 6.5, gSize: '48px', subSize: '12px' },
};

/**
 * Pure CSS 3D layered metallic GOLD Coin — 60fps on desktop and Android WebView
 * with zero extra WebGL context overhead.
 */
export function createGoldCoin3D(
  size: GoldCoinSize = 'md',
  options?: { spinning?: boolean; celebrate?: boolean; label?: string },
): HTMLElement {
  const spec = SIZE_SPECS[size];
  const scene = el('span', 'gold-coin-scene shrink-0');
  scene.style.width = `${spec.px}px`;
  scene.style.height = `${spec.px}px`;

  const coin = el(
    'span',
    `gold-coin-3d ${options?.celebrate ? 'is-celebrate' : options?.spinning !== false ? 'is-spinning' : ''}`,
  );
  coin.style.width = `${spec.px}px`;
  coin.style.height = `${spec.px}px`;
  coin.style.setProperty('--coin-depth', `${spec.depth}px`);

  // Metallic thickness rim
  const edge = el('span', 'gold-coin-edge');
  coin.appendChild(edge);

  const makeFace = (cls: string) => {
    const face = el('span', `gold-coin-face ${cls}`);
    const mark = el('span', 'gold-coin-mark', 'G');
    mark.style.fontSize = spec.gSize;
    face.appendChild(mark);
    if (spec.subSize !== '0px') {
      const sub = el('span', 'gold-coin-sub', options?.label ?? 'GOLD');
      sub.style.fontSize = spec.subSize;
      face.appendChild(sub);
    }
    return face;
  };

  coin.append(makeFace('gold-coin-face-front'), makeFace('gold-coin-face-back'));
  scene.appendChild(coin);
  scene.setAttribute('aria-hidden', 'true');
  return scene;
}

/**
 * Compact header counter badge displaying the live GOLD coin balance.
 * Plays a metallic glow bump when `bumped` is true.
 */
export function createGoldCoinBadge(options: {
  balance: number;
  isAdmin?: boolean;
  bumped?: boolean;
  onClick?: () => void;
}): HTMLElement {
  const btn = el(
    'button',
    `inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[#D4AF37]/50 bg-gradient-to-r from-[#1A1406] via-[#0D1119] to-[#1A1406] text-[#F0D98A] text-[11px] font-mono font-bold hover:border-[#F0D98A] transition cursor-pointer whitespace-nowrap ${
      options.bumped ? 'gold-balance-bump' : ''
    }`,
  );
  btn.type = 'button';
  btn.setAttribute('data-gold-coin-badge', '1');
  btn.setAttribute('aria-label', t('gold.badgeAria', { count: options.isAdmin ? '∞' : String(options.balance) }));

  btn.appendChild(createGoldCoin3D('xs', { spinning: true }));
  btn.appendChild(
    el('span', 'tabular-nums tracking-tight', options.isAdmin ? '∞ GOLD' : `${options.balance} GOLD`),
  );

  if (options.onClick) {
    btn.addEventListener('click', options.onClick);
  }
  return btn;
}

/**
 * Appends radial flying gold particles & mini coin sparks inside a relative container.
 */
function spawnGoldBurstParticles(host: HTMLElement, count = 18): void {
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.25;
    const dist = 78 + Math.random() * 96;
    const dx = Math.round(Math.cos(angle) * dist);
    const dy = Math.round(Math.sin(angle) * dist - 14);
    const isCoin = i % 3 === 0;
    const p = el(
      'span',
      isCoin
        ? 'gold-particle w-4 h-4 bg-gradient-to-br from-[#FFF3C4] via-[#D4AF37] to-[#8F680F] border border-[#FFE999] shadow-[0_0_12px_rgba(240,217,138,0.85)]'
        : 'gold-particle w-2 h-2 bg-[#FFF6D1] shadow-[0_0_10px_rgba(240,217,138,0.95)]',
    );
    p.style.setProperty('--nx-dx', `${dx}px`);
    p.style.setProperty('--nx-dy', `${dy}px`);
    p.style.setProperty('--nx-rot', `${(Math.random() > 0.5 ? 1 : -1) * (180 + Math.round(Math.random() * 360))}deg`);
    p.style.setProperty('--nx-dur', `${(1.0 + Math.random() * 0.55).toFixed(2)}s`);
    p.style.setProperty('--nx-delay', `${(Math.random() * 0.14).toFixed(2)}s`);
    host.appendChild(p);
  }
}

/**
 * Full-screen celebration overlay triggered STRICTLY after official backend
 * Google AdMob SSV reward confirmation (never on premature close or browser click).
 */
export function showGoldRewardCelebration(options: {
  newBalance: number;
  onClose?: () => void;
}): void {
  const existing = document.querySelector('[data-gold-celebration]');
  if (existing) existing.remove();

  const overlay = el(
    'div',
    'fixed inset-0 z-[90] flex items-center justify-center p-4 bg-[#030508]/88 backdrop-blur-md',
  );
  overlay.setAttribute('data-gold-celebration', '1');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  const panel = el(
    'div',
    'relative w-full max-w-sm rounded-3xl border border-[#D4AF37]/55 bg-gradient-to-b from-[#171207] via-[#0B0E14] to-[#06080D] p-7 text-center shadow-[0_0_80px_rgba(212,175,55,0.28)] overflow-hidden space-y-4',
  );

  // Luminous golden aura
  const aura = el(
    'div',
    'gold-aura-bg pointer-events-none absolute -top-12 left-1/2 -translate-x-1/2 w-64 h-64 rounded-full bg-[radial-gradient(circle,rgba(240,217,138,0.42)_0%,rgba(212,175,55,0.12)_42%,transparent_72%)]',
  );
  panel.appendChild(aura);

  const stage = el('div', 'relative mx-auto w-40 h-40 flex items-center justify-center');
  spawnGoldBurstParticles(stage, 20);
  stage.appendChild(createGoldCoin3D('xl', { celebrate: true, label: 'GOLD' }));
  panel.appendChild(stage);

  const plusOne = el(
    'div',
    'gold-plus-one-badge relative z-10 inline-flex items-center gap-1.5 px-4 py-1 rounded-full bg-[#D4AF37] text-[#06080D] font-[Manrope] text-lg font-black shadow-[0_0_24px_rgba(240,217,138,0.65)]',
    t('gold.plusOne'),
  );
  panel.appendChild(plusOne);

  panel.append(
    el('h2', 'relative z-10 font-[Manrope] text-xl font-extrabold text-white', t('gold.rewardSuccessTitle')),
    el(
      'p',
      'relative z-10 text-xs text-[#CBD5E1] font-mono',
      t('gold.newBalance', { count: String(options.newBalance) }),
    ),
  );

  const closeBtn = el(
    'button',
    'relative z-10 w-full mt-2 px-5 py-3 rounded-xl bg-gradient-to-r from-[#C89D24] via-[#F0D98A] to-[#C89D24] text-[#06080D] font-[Manrope] text-sm font-black hover:brightness-110 transition cursor-pointer',
    t('gold.continueBtn'),
  );
  closeBtn.type = 'button';

  const close = () => {
    overlay.remove();
    options.onClose?.();
  };
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  panel.appendChild(closeBtn);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
}

export interface UnlockSignalModalOptions {
  userId: string;
  currentCredits: SignalCreditsDto | null;
  adMobConfig: PublicAdMobConfigDto | null;
  onCreditsUpdated: (credits: SignalCreditsDto) => void;
  onRewardValidated?: (credits: SignalCreditsDto) => void;
}

/**
 * Elegant pre-reward modal asking the user to watch a complete AdMob rewarded ad
 * in exchange for 1 GOLD coin (credited STRICTLY after official backend SSV).
 */
export function openUnlockSignalModal(options: UnlockSignalModalOptions): void {
  const existing = document.querySelector('[data-gold-unlock-modal]');
  if (existing) existing.remove();

  const overlay = el(
    'div',
    'fixed inset-0 z-[85] flex items-center justify-center p-4 bg-[#030508]/82 backdrop-blur-sm',
  );
  overlay.setAttribute('data-gold-unlock-modal', '1');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  const panel = el(
    'div',
    'novexia-confirm-card relative w-full max-w-md rounded-3xl border border-[#D4AF37]/45 bg-gradient-to-b from-[#13100A] via-[#0B0E14] to-[#06080D] p-6 sm:p-7 text-center shadow-[0_24px_80px_rgba(0,0,0,0.75)] overflow-hidden space-y-5',
  );

  // Subtle top glow
  panel.appendChild(
    el(
      'div',
      'pointer-events-none absolute -top-20 left-1/2 -translate-x-1/2 w-60 h-44 rounded-full bg-[radial-gradient(circle,rgba(212,175,55,0.28)_0%,transparent_70%)]',
    ),
  );

  const coinHost = el('div', 'relative z-10 flex justify-center pt-1');
  coinHost.appendChild(createGoldCoin3D('lg', { spinning: true, label: 'GOLD' }));
  panel.appendChild(coinHost);

  const textGroup = el('div', 'relative z-10 space-y-2');
  textGroup.append(
    el('h2', 'font-[Manrope] text-xl sm:text-2xl font-extrabold text-white', t('gold.unlockTitle')),
    el('p', 'text-sm text-[#CBD5E1] leading-relaxed', t('gold.unlockDesc')),
  );
  panel.appendChild(textGroup);

  const feedback = el('div', 'relative z-10 hidden px-3.5 py-2.5 rounded-xl text-xs border leading-relaxed');
  const showMsg = (kind: 'ok' | 'warn' | 'err', text: string) => {
    feedback.className =
      kind === 'ok'
        ? 'relative z-10 px-3.5 py-2.5 rounded-xl text-xs border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7] leading-relaxed'
        : kind === 'warn'
          ? 'relative z-10 px-3.5 py-2.5 rounded-xl text-xs border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D] leading-relaxed'
          : 'relative z-10 px-3.5 py-2.5 rounded-xl text-xs border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5] leading-relaxed';
    feedback.textContent = text;
  };
  panel.appendChild(feedback);

  const isNative = adMobService.detectRuntime() === 'android_native';
  const cfg = options.adMobConfig;
  const consentOk = !cfg?.requireConsent || adMobService.getConsent() === 'GRANTED';
  const rewardedEnabled = Boolean(cfg?.enabled && cfg.rewardedEnabled);
  const dailyRewardsEarned = options.currentCredits?.dailyRewardsEarned ?? 0;
  const dailyRewardsLimit = options.currentCredits?.dailyRewardsLimit ?? 10;
  const capReached = dailyRewardsEarned >= dailyRewardsLimit;
  const adReady = isNative && rewardedEnabled && consentOk && !capReached && adMobService.canShowRewarded();

  if (capReached) {
    showMsg('warn', t('credits.dailyCap', { max: dailyRewardsLimit }));
  } else if (!isNative) {
    showMsg('warn', t('credits.webUnavailable'));
  } else if (!rewardedEnabled) {
    showMsg('warn', t('credits.noAdAvailable'));
  } else if (!consentOk) {
    showMsg('warn', t('credits.consentNeeded'));
  } else if (!adReady) {
    showMsg('warn', t('credits.noAdAvailable'));
  }

  const actions = el('div', 'relative z-10 flex flex-col gap-2.5 pt-1');

  const watchBtn = el(
    'button',
    'w-full px-5 py-3.5 rounded-xl bg-gradient-to-r from-[#C89D24] via-[#F0D98A] to-[#C89D24] text-[#06080D] font-[Manrope] text-xs sm:text-sm font-black tracking-wide uppercase hover:brightness-110 disabled:opacity-45 disabled:cursor-not-allowed transition cursor-pointer',
    t('gold.watchAdCta'),
  );
  watchBtn.type = 'button';
  watchBtn.disabled = !adReady || adMobService.isAnalysisActive();

  const cancelBtn = el(
    'button',
    'w-full px-5 py-2.5 rounded-xl border border-white/[0.14] text-[#CBD5E1] text-xs font-bold uppercase tracking-wider hover:border-white/[0.3] hover:text-white transition cursor-pointer',
    t('gold.cancelCta'),
  );
  cancelBtn.type = 'button';

  const closeModal = () => overlay.remove();
  cancelBtn.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && !watchBtn.textContent?.includes('…')) closeModal();
  });

  watchBtn.addEventListener('click', async () => {
    if (watchBtn.disabled) return;
    watchBtn.disabled = true;
    cancelBtn.disabled = true;
    watchBtn.textContent = t('credits.watchLoading');
    const prevEarned = options.currentCredits?.earned ?? 0;

    try {
      const outcome = await adMobService.showOptionalRewarded({
        userId: options.userId,
        customData: `novexia_gold_${Date.now()}`,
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
      for (let attempt = 0; attempt < 6; attempt++) {
        await new Promise((r) => window.setTimeout(r, 1500));
        const refreshed = await saasApi.getRewardCredits();
        if (refreshed.credits.earned > prevEarned) {
          options.onCreditsUpdated(refreshed.credits);
          options.onRewardValidated?.(refreshed.credits);
          closeModal();
          const newTotal =
            refreshed.credits.totalAvailableToday ??
            ((refreshed.credits.dailyFreeAvailable ?? 0) + refreshed.credits.available);
          showGoldRewardCelebration({ newBalance: newTotal });
          return;
        }
      }
      const latest = await saasApi.getRewardCredits();
      options.onCreditsUpdated(latest.credits);
      showMsg('warn', t('credits.rewardPendingSsv'));
    } catch {
      showMsg('err', t('credits.noAdAvailable'));
    } finally {
      cancelBtn.disabled = false;
      watchBtn.textContent = t('gold.watchAdCta');
      watchBtn.disabled = !(
        isNative &&
        rewardedEnabled &&
        consentOk &&
        !capReached &&
        adMobService.canShowRewarded()
      );
    }
  });

  actions.append(watchBtn, cancelBtn);
  panel.appendChild(actions);

  panel.appendChild(
    el('p', 'relative z-10 text-[10px] text-[#64748B] leading-relaxed', t('gold.securityNote')),
  );

  overlay.appendChild(panel);
  document.body.appendChild(overlay);
}
