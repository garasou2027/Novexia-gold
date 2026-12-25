import type { AdConsentChoice, PublicAdMobConfigDto } from '../saas/types.ts';

export type AdRuntimePlatform = 'web' | 'android_native';
export type AdFormat = 'banner' | 'interstitial' | 'rewarded';

export interface NovexiaAdMobBridge {
  /** Initializes the real Google Mobile Ads SDK on Android. */
  init(appId: string, useTestMode: boolean): Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
  /** Requests GDPR/UMP consent via com.google.android.ump.UserMessagingPlatform. */
  requestConsent?(): Promise<{ choice: AdConsentChoice }> | { choice: AdConsentChoice };
  /** Shows an anchored adaptive banner strictly at the bottom of the screen. */
  showBanner(adUnitId: string, placement: string): void;
  /** Hides and removes any visible native banner. */
  hideBanner(): void;
  /** Shows an interstitial ad if loaded. Resolves true only when genuinely displayed. */
  showInterstitial(adUnitId: string): Promise<boolean>;
  /** Optional preload for rewarded ads so availability is verified before enabling the button. */
  preloadRewarded?(adUnitId: string): Promise<{ available: boolean }> | { available: boolean };
  /** Returns true ONLY when a genuine rewarded ad is loaded and ready to display. */
  isRewardedAvailable?(): boolean;
  /** Shows an optional rewarded ad upon explicit user action with official SSV user_id metadata. */
  showRewarded(
    adUnitId: string,
    ssvOptions?: { userId?: string; customData?: string },
  ): Promise<{ rewarded: boolean; error?: string }>;
}

declare global {
  interface Window {
    NovexiaAdMobBridge?: NovexiaAdMobBridge;
  }
}

export interface AdEligibilityInput {
  config: PublicAdMobConfigDto | null;
  platform: AdRuntimePlatform;
  format: AdFormat;
  isPremiumActive: boolean;
  isAdFreeLifetime?: boolean;
  adminAdsDisabled?: boolean;
  isAnalyzingXauusd: boolean;
  consent: AdConsentChoice;
  nowMs: number;
  navTransitionsSinceLastInterstitial: number;
  lastInterstitialShownAtMs: number | null;
  interstitialsShownThisSession: number;
}

export interface AdEligibilityResult {
  allowed: boolean;
  reason:
    | 'OK'
    | 'NOT_CONFIGURED'
    | 'DISABLED'
    | 'UNSUPPORTED_WEB_RUNTIME'
    | 'ADMIN_ADS_DISABLED'
    | 'PREMIUM_AD_FREE'
    | 'ANALYSIS_IN_PROGRESS'
    | 'CONSENT_REQUIRED'
    | 'FORMAT_DISABLED'
    | 'MISSING_UNIT_ID'
    | 'INTERSTITIAL_MIN_TRANSITIONS'
    | 'INTERSTITIAL_COOLDOWN'
    | 'INTERSTITIAL_SESSION_CAP';
}

/**
 * Pure, deterministic policy evaluator shared by tests and runtime.
 * Guarantees:
 * - Zero fake ads in web browsers (requires native Android bridge).
 * - Zero ads during an active XAUUSD analysis.
 * - Premium subscribers are ad-free when hideForPremium is true.
 * - Consent is enforced when requireConsent is true.
 * - Interstitials obey minimum navigation transitions, cooldown, and session cap.
 */
export function evaluateAdEligibility(input: AdEligibilityInput): AdEligibilityResult {
  const { config } = input;
  if (!config || !config.configured) {
    return { allowed: false, reason: 'NOT_CONFIGURED' };
  }
  if (!config.enabled) {
    return { allowed: false, reason: 'DISABLED' };
  }
  if (input.platform !== 'android_native') {
    return { allowed: false, reason: 'UNSUPPORTED_WEB_RUNTIME' };
  }
  if (input.adminAdsDisabled) {
    return { allowed: false, reason: 'ADMIN_ADS_DISABLED' };
  }
  const isAdFree = Boolean(input.isAdFreeLifetime || input.isPremiumActive);
  if (isAdFree) {
    return { allowed: false, reason: 'PREMIUM_AD_FREE' };
  }
  if (input.isAnalyzingXauusd) {
    return { allowed: false, reason: 'ANALYSIS_IN_PROGRESS' };
  }
  if (config.requireConsent && input.consent !== 'GRANTED') {
    return { allowed: false, reason: 'CONSENT_REQUIRED' };
  }

  if (input.format === 'banner') {
    if (!config.bannerEnabled) return { allowed: false, reason: 'FORMAT_DISABLED' };
    if (!config.bannerUnitId.trim()) return { allowed: false, reason: 'MISSING_UNIT_ID' };
    return { allowed: true, reason: 'OK' };
  }

  if (input.format === 'rewarded') {
    if (!config.rewardedEnabled) return { allowed: false, reason: 'FORMAT_DISABLED' };
    if (!config.rewardedUnitId.trim()) return { allowed: false, reason: 'MISSING_UNIT_ID' };
    return { allowed: true, reason: 'OK' };
  }

  // Interstitial rules
  if (!config.interstitialEnabled) return { allowed: false, reason: 'FORMAT_DISABLED' };
  if (!config.interstitialUnitId.trim()) return { allowed: false, reason: 'MISSING_UNIT_ID' };
  if (input.interstitialsShownThisSession >= config.maxInterstitialsPerSession) {
    return { allowed: false, reason: 'INTERSTITIAL_SESSION_CAP' };
  }
  if (input.navTransitionsSinceLastInterstitial < config.minNavTransitionsBeforeInterstitial) {
    return { allowed: false, reason: 'INTERSTITIAL_MIN_TRANSITIONS' };
  }
  if (input.lastInterstitialShownAtMs !== null) {
    const elapsedMs = input.nowMs - input.lastInterstitialShownAtMs;
    if (elapsedMs < config.interstitialCooldownSec * 1000) {
      return { allowed: false, reason: 'INTERSTITIAL_COOLDOWN' };
    }
  }
  return { allowed: true, reason: 'OK' };
}

const CONSENT_STORAGE_KEY = 'novexia_ad_consent_v1';

function readStoredConsent(): AdConsentChoice {
  try {
    const val = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    if (val === 'GRANTED' || val === 'DECLINED') return val;
  } catch {
    // Ignore storage restriction errors
  }
  return 'UNKNOWN';
}

function writeStoredConsent(choice: AdConsentChoice): void {
  try {
    if (choice === 'UNKNOWN') {
      window.localStorage.removeItem(CONSENT_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CONSENT_STORAGE_KEY, choice);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

class AdMobController {
  private config: PublicAdMobConfigDto | null = null;
  private isPremiumActive = false;
  private adminAdsDisabled = false;
  private isAnalyzingXauusd = false;
  private initializedAppId: string | null = null;
  private bannerVisible = false;
  private activePlacement: string | null = null;
  private consent: AdConsentChoice = typeof window !== 'undefined' ? readStoredConsent() : 'UNKNOWN';
  private navTransitionsSinceLastInterstitial = 0;
  private lastInterstitialShownAtMs: number | null = null;
  private interstitialsShownThisSession = 0;
  private readonly listeners = new Set<() => void>();

  detectRuntime(): AdRuntimePlatform {
    if (typeof window === 'undefined') return 'web';
    return window.NovexiaAdMobBridge ? 'android_native' : 'web';
  }

  getConsent(): AdConsentChoice {
    return this.consent;
  }

  getConfig(): PublicAdMobConfigDto | null {
    return this.config;
  }

  isAnalysisActive(): boolean {
    return this.isAnalyzingXauusd;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  setConsent(choice: AdConsentChoice): void {
    this.consent = choice;
    if (typeof window !== 'undefined') {
      writeStoredConsent(choice);
    }
    this.syncCurrentBanner();
    this.emit();
  }

  async requestNativeConsent(): Promise<AdConsentChoice> {
    const bridge = typeof window !== 'undefined' ? window.NovexiaAdMobBridge : undefined;
    if (!bridge?.requestConsent) return this.consent;
    try {
      const res = await bridge.requestConsent();
      if (res.choice === 'GRANTED' || res.choice === 'DECLINED' || res.choice === 'UNKNOWN') {
        this.setConsent(res.choice);
      }
    } catch {
      // Never block user experience if UMP form fails
    }
    return this.consent;
  }

  configure(
    config: PublicAdMobConfigDto | null | undefined,
    userState: { isPremiumActive?: boolean; isAdFreeLifetime?: boolean; adminAdsDisabled?: boolean },
  ): void {
    this.config = config ?? null;
    this.adminAdsDisabled = Boolean(userState.adminAdsDisabled);
    this.isPremiumActive = Boolean(userState.isAdFreeLifetime || userState.isPremiumActive);
    if (!this.config || !this.config.enabled || this.adminAdsDisabled || this.isPremiumActive) {
      // Master switch DISABLED or zero-ads entitlement: NEVER initialize AdMob SDK or request/display ads
      this.hideBannerInternal();
      this.emit();
      return;
    }
    void this.ensureNativeInit();
    this.syncCurrentBanner();
    this.emit();
  }

  private async ensureNativeInit(): Promise<void> {
    if (this.adminAdsDisabled || this.isPremiumActive) return;
    const bridge = typeof window !== 'undefined' ? window.NovexiaAdMobBridge : undefined;
    if (!bridge || !this.config || !this.config.enabled || !this.config.androidAppId) return;
    if (this.initializedAppId === this.config.androidAppId) return;
    if (this.config.requireConsent && this.consent !== 'GRANTED') return;

    this.initializedAppId = this.config.androidAppId;
    try {
      const res = await bridge.init(this.config.androidAppId, this.config.usingTestIds);
      if (!res.ok) {
        this.initializedAppId = null;
      }
    } catch {
      this.initializedAppId = null;
    }
  }

  setAnalysisInProgress(active: boolean): void {
    if (this.isAnalyzingXauusd === active) return;
    this.isAnalyzingXauusd = active;
    if (active) {
      // Immediately remove any banner during an active XAUUSD analysis
      this.hideBannerInternal();
    } else {
      this.syncCurrentBanner();
    }
    this.emit();
  }

  syncBanner(placement: string): void {
    this.activePlacement = placement;
    this.syncCurrentBanner();
  }

  hideBanner(): void {
    this.activePlacement = null;
    this.hideBannerInternal();
  }

  private hideBannerInternal(): void {
    if (typeof window !== 'undefined' && window.NovexiaAdMobBridge && this.bannerVisible) {
      try {
        window.NovexiaAdMobBridge.hideBanner();
      } catch {
        // Ignore bridge errors
      }
    }
    this.bannerVisible = false;
  }

  private syncCurrentBanner(): void {
    if (!this.activePlacement) {
      this.hideBannerInternal();
      return;
    }
    const check = evaluateAdEligibility({
      config: this.config,
      platform: this.detectRuntime(),
      format: 'banner',
      isPremiumActive: this.isPremiumActive,
      adminAdsDisabled: this.adminAdsDisabled,
      isAnalyzingXauusd: this.isAnalyzingXauusd,
      consent: this.consent,
      nowMs: Date.now(),
      navTransitionsSinceLastInterstitial: this.navTransitionsSinceLastInterstitial,
      lastInterstitialShownAtMs: this.lastInterstitialShownAtMs,
      interstitialsShownThisSession: this.interstitialsShownThisSession,
    });
    if (!check.allowed || !this.config) {
      this.hideBannerInternal();
      return;
    }
    const bridge = typeof window !== 'undefined' ? window.NovexiaAdMobBridge : undefined;
    if (!bridge) return;
    void this.ensureNativeInit();
    try {
      bridge.showBanner(this.config.bannerUnitId, this.activePlacement);
      this.bannerVisible = true;
    } catch {
      this.bannerVisible = false;
    }
  }

  /**
   * Called strictly at natural navigation boundaries (e.g. moving between top-level views).
   * Never triggers during an active XAUUSD analysis, on web, or for ad-free Premium users.
   */
  async recordNaturalNavigation(): Promise<boolean> {
    this.navTransitionsSinceLastInterstitial += 1;
    const nowMs = Date.now();
    const check = evaluateAdEligibility({
      config: this.config,
      platform: this.detectRuntime(),
      format: 'interstitial',
      isPremiumActive: this.isPremiumActive,
      adminAdsDisabled: this.adminAdsDisabled,
      isAnalyzingXauusd: this.isAnalyzingXauusd,
      consent: this.consent,
      nowMs,
      navTransitionsSinceLastInterstitial: this.navTransitionsSinceLastInterstitial,
      lastInterstitialShownAtMs: this.lastInterstitialShownAtMs,
      interstitialsShownThisSession: this.interstitialsShownThisSession,
    });
    if (!check.allowed || !this.config) return false;
    const bridge = typeof window !== 'undefined' ? window.NovexiaAdMobBridge : undefined;
    if (!bridge) return false;
    try {
      const shown = await bridge.showInterstitial(this.config.interstitialUnitId);
      if (shown) {
        this.navTransitionsSinceLastInterstitial = 0;
        this.lastInterstitialShownAtMs = nowMs;
        this.interstitialsShownThisSession += 1;
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  canShowRewarded(): boolean {
    const eligible = evaluateAdEligibility({
      config: this.config,
      platform: this.detectRuntime(),
      format: 'rewarded',
      isPremiumActive: this.isPremiumActive,
      adminAdsDisabled: this.adminAdsDisabled,
      isAnalyzingXauusd: this.isAnalyzingXauusd,
      consent: this.consent,
      nowMs: Date.now(),
      navTransitionsSinceLastInterstitial: this.navTransitionsSinceLastInterstitial,
      lastInterstitialShownAtMs: this.lastInterstitialShownAtMs,
      interstitialsShownThisSession: this.interstitialsShownThisSession,
    }).allowed;
    if (!eligible) return false;
    const bridge = typeof window !== 'undefined' ? window.NovexiaAdMobBridge : undefined;
    if (!bridge) return false;
    if (typeof bridge.isRewardedAvailable === 'function') {
      return Boolean(bridge.isRewardedAvailable());
    }
    return true;
  }

  async preloadRewarded(): Promise<boolean> {
    if (this.adminAdsDisabled || this.isPremiumActive) return false;
    if (!this.config?.rewardedEnabled || !this.config.rewardedUnitId) return false;
    if (this.detectRuntime() !== 'android_native') return false;
    if (this.config.requireConsent && this.consent !== 'GRANTED') return false;
    const bridge = typeof window !== 'undefined' ? window.NovexiaAdMobBridge : undefined;
    if (!bridge?.preloadRewarded) return this.canShowRewarded();
    try {
      const res = await bridge.preloadRewarded(this.config.rewardedUnitId);
      this.emit();
      return Boolean(res.available);
    } catch {
      return false;
    }
  }

  async showOptionalRewarded(ssvOptions?: { userId?: string; customData?: string }): Promise<{ rewarded: boolean; reason: string }> {
    const check = evaluateAdEligibility({
      config: this.config,
      platform: this.detectRuntime(),
      format: 'rewarded',
      isPremiumActive: this.isPremiumActive,
      adminAdsDisabled: this.adminAdsDisabled,
      isAnalyzingXauusd: this.isAnalyzingXauusd,
      consent: this.consent,
      nowMs: Date.now(),
      navTransitionsSinceLastInterstitial: this.navTransitionsSinceLastInterstitial,
      lastInterstitialShownAtMs: this.lastInterstitialShownAtMs,
      interstitialsShownThisSession: this.interstitialsShownThisSession,
    });
    if (!check.allowed || !this.config) {
      return { rewarded: false, reason: check.reason };
    }
    const bridge = typeof window !== 'undefined' ? window.NovexiaAdMobBridge : undefined;
    if (!bridge) return { rewarded: false, reason: 'UNSUPPORTED_WEB_RUNTIME' };
    try {
      const res = await bridge.showRewarded(this.config.rewardedUnitId, ssvOptions);
      return { rewarded: Boolean(res.rewarded), reason: res.rewarded ? 'OK' : res.error ?? 'DISMISSED' };
    } catch {
      return { rewarded: false, reason: 'BRIDGE_ERROR' };
    }
  }
}

export const adMobService = new AdMobController();
