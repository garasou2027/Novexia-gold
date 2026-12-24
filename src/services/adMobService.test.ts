import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GOOGLE_ADMOB_TEST_IDS, type PublicAdMobConfigDto } from '../saas/types.ts';
import { evaluateAdEligibility } from './adMobService.ts';

function enabledTestConfig(overrides: Partial<PublicAdMobConfigDto> = {}): PublicAdMobConfigDto {
  return {
    enabled: true,
    mode: 'test',
    hideForPremium: true,
    bannerEnabled: true,
    interstitialEnabled: true,
    rewardedEnabled: true,
    requireConsent: true,
    androidAppId: GOOGLE_ADMOB_TEST_IDS.androidAppId,
    bannerUnitId: GOOGLE_ADMOB_TEST_IDS.bannerUnitId,
    interstitialUnitId: GOOGLE_ADMOB_TEST_IDS.interstitialUnitId,
    rewardedUnitId: GOOGLE_ADMOB_TEST_IDS.rewardedUnitId,
    interstitialCooldownSec: 180,
    minNavTransitionsBeforeInterstitial: 3,
    maxInterstitialsPerSession: 2,
    configured: true,
    usingTestIds: true,
    webSupported: false,
    ...overrides,
  };
}

describe('AdMob client eligibility guardrails', () => {
  it('blocks all ads on web browsers (never fakes ads)', () => {
    const res = evaluateAdEligibility({
      config: enabledTestConfig(),
      platform: 'web',
      format: 'banner',
      isPremiumActive: false,
      isAnalyzingXauusd: false,
      consent: 'GRANTED',
      nowMs: 1_000_000,
      navTransitionsSinceLastInterstitial: 10,
      lastInterstitialShownAtMs: null,
      interstitialsShownThisSession: 0,
    });
    assert.deepEqual(res, { allowed: false, reason: 'UNSUPPORTED_WEB_RUNTIME' });
  });

  it('blocks ads for Premium subscribers when hideForPremium is true', () => {
    const res = evaluateAdEligibility({
      config: enabledTestConfig({ hideForPremium: true }),
      platform: 'android_native',
      format: 'banner',
      isPremiumActive: true,
      isAnalyzingXauusd: false,
      consent: 'GRANTED',
      nowMs: 1_000_000,
      navTransitionsSinceLastInterstitial: 5,
      lastInterstitialShownAtMs: null,
      interstitialsShownThisSession: 0,
    });
    assert.deepEqual(res, { allowed: false, reason: 'PREMIUM_AD_FREE' });
  });

  it('unconditionally blocks ALL ad formats for lifetime AD_FREE even if hideForPremium is false', () => {
    for (const format of ['banner', 'interstitial', 'rewarded'] as const) {
      const res = evaluateAdEligibility({
        config: enabledTestConfig({ hideForPremium: false }),
        platform: 'android_native',
        format,
        isPremiumActive: false,
        isAdFreeLifetime: true,
        isAnalyzingXauusd: false,
        consent: 'GRANTED',
        nowMs: 1_000_000,
        navTransitionsSinceLastInterstitial: 10,
        lastInterstitialShownAtMs: null,
        interstitialsShownThisSession: 0,
      });
      assert.deepEqual(res, { allowed: false, reason: 'PREMIUM_AD_FREE' });
    }
  });

  it('unconditionally blocks ALL ad formats when adminAdsDisabled is true (highest priority override)', () => {
    for (const format of ['banner', 'interstitial', 'rewarded'] as const) {
      const res = evaluateAdEligibility({
        config: enabledTestConfig({ hideForPremium: false }),
        platform: 'android_native',
        format,
        isPremiumActive: false,
        isAdFreeLifetime: false,
        adminAdsDisabled: true,
        isAnalyzingXauusd: false,
        consent: 'GRANTED',
        nowMs: 1_000_000,
        navTransitionsSinceLastInterstitial: 10,
        lastInterstitialShownAtMs: null,
        interstitialsShownThisSession: 0,
      });
      assert.deepEqual(res, { allowed: false, reason: 'ADMIN_ADS_DISABLED' });
    }
  });

  it('blocks all ad formats while an XAUUSD analysis is running', () => {
    for (const format of ['banner', 'interstitial', 'rewarded'] as const) {
      const res = evaluateAdEligibility({
        config: enabledTestConfig(),
        platform: 'android_native',
        format,
        isPremiumActive: false,
        isAnalyzingXauusd: true,
        consent: 'GRANTED',
        nowMs: 1_000_000,
        navTransitionsSinceLastInterstitial: 10,
        lastInterstitialShownAtMs: null,
        interstitialsShownThisSession: 0,
      });
      assert.deepEqual(res, { allowed: false, reason: 'ANALYSIS_IN_PROGRESS' });
    }
  });

  it('blocks ads until consent is GRANTED when requireConsent is true', () => {
    for (const consent of ['UNKNOWN', 'DECLINED'] as const) {
      const res = evaluateAdEligibility({
        config: enabledTestConfig({ requireConsent: true }),
        platform: 'android_native',
        format: 'banner',
        isPremiumActive: false,
        isAnalyzingXauusd: false,
        consent,
        nowMs: 1_000_000,
        navTransitionsSinceLastInterstitial: 10,
        lastInterstitialShownAtMs: null,
        interstitialsShownThisSession: 0,
      });
      assert.deepEqual(res, { allowed: false, reason: 'CONSENT_REQUIRED' });
    }
  });

  it('enforces interstitial transitions, cooldown, and session cap', () => {
    const base = {
      config: enabledTestConfig(),
      platform: 'android_native' as const,
      format: 'interstitial' as const,
      isPremiumActive: false,
      isAnalyzingXauusd: false,
      consent: 'GRANTED' as const,
    };

    assert.equal(
      evaluateAdEligibility({
        ...base,
        nowMs: 1_000_000,
        navTransitionsSinceLastInterstitial: 2,
        lastInterstitialShownAtMs: null,
        interstitialsShownThisSession: 0,
      }).reason,
      'INTERSTITIAL_MIN_TRANSITIONS',
    );

    assert.equal(
      evaluateAdEligibility({
        ...base,
        nowMs: 1_100_000,
        navTransitionsSinceLastInterstitial: 5,
        lastInterstitialShownAtMs: 1_000_000,
        interstitialsShownThisSession: 1,
      }).reason,
      'INTERSTITIAL_COOLDOWN',
    );

    assert.equal(
      evaluateAdEligibility({
        ...base,
        nowMs: 1_300_000,
        navTransitionsSinceLastInterstitial: 5,
        lastInterstitialShownAtMs: 1_000_000,
        interstitialsShownThisSession: 2,
      }).reason,
      'INTERSTITIAL_SESSION_CAP',
    );

    assert.deepEqual(
      evaluateAdEligibility({
        ...base,
        nowMs: 1_300_000,
        navTransitionsSinceLastInterstitial: 3,
        lastInterstitialShownAtMs: 1_000_000,
        interstitialsShownThisSession: 1,
      }),
      { allowed: true, reason: 'OK' },
    );
  });
});
