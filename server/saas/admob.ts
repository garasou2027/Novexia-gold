import {
  GOOGLE_ADMOB_TEST_IDS,
  type AdMobMode,
  type AdMobSettingsDto,
  type PublicAdMobConfigDto,
} from '../../src/saas/types.ts';

export const ADMOB_APP_ID_REGEX = /^ca-app-pub-\d{16}~\d{10}$/;
export const ADMOB_UNIT_ID_REGEX = /^ca-app-pub-\d{16}\/\d{10}$/;
const GOOGLE_TEST_PUBLISHER_PREFIX = 'ca-app-pub-3940256099942544';

export function isGoogleTestAdId(id: string): boolean {
  return id.trim().startsWith(GOOGLE_TEST_PUBLISHER_PREFIX);
}

export function validateAdMobAppId(raw: string): { valid: true; normalized: string } | { valid: false; reason: string } {
  const normalized = raw.trim();
  if (!normalized) return { valid: true, normalized: '' };
  if (!ADMOB_APP_ID_REGEX.test(normalized)) {
    return {
      valid: false,
      reason: 'Format App ID AdMob invalide. Attendu : ca-app-pub-XXXXXXXXXXXXXXXX~YYYYYYYYYY.',
    };
  }
  return { valid: true, normalized };
}

export function validateAdMobUnitId(
  raw: string,
  label: string,
): { valid: true; normalized: string } | { valid: false; reason: string } {
  const normalized = raw.trim();
  if (!normalized) return { valid: true, normalized: '' };
  if (!ADMOB_UNIT_ID_REGEX.test(normalized)) {
    return {
      valid: false,
      reason: `Format d’identifiant ${label} invalide. Attendu : ca-app-pub-XXXXXXXXXXXXXXXX/YYYYYYYYYY.`,
    };
  }
  return { valid: true, normalized };
}

export function isValidAdMobMode(raw: unknown): raw is AdMobMode {
  return raw === 'test' || raw === 'production';
}

export function clampAdFrequency(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function defaultAdMobSettings(updatedAtUtc: string): AdMobSettingsDto {
  return {
    enabled: false,
    mode: 'test',
    hideForPremium: true,
    bannerEnabled: true,
    interstitialEnabled: true,
    rewardedEnabled: false,
    requireConsent: true,
    androidAppId: '',
    bannerUnitId: '',
    interstitialUnitId: '',
    rewardedUnitId: '',
    interstitialCooldownSec: 180,
    minNavTransitionsBeforeInterstitial: 3,
    maxInterstitialsPerSession: 4,
    updatedBy: 'system',
    updatedAtUtc,
  };
}

/**
 * Validates a production configuration update.
 * In production mode, Google's sample/test IDs are rejected so accidental test IDs
 * never ship in a release APK.
 */
export function validateProductionAdMobPatch(next: AdMobSettingsDto): { ok: true } | { ok: false; reason: string } {
  if (next.mode !== 'production') {
    return { ok: true };
  }
  const fields: Array<{ label: string; value: string; required: boolean }> = [
    { label: 'App ID Android', value: next.androidAppId, required: next.enabled },
    { label: 'Unité Bannière', value: next.bannerUnitId, required: next.enabled && next.bannerEnabled },
    { label: 'Unité Interstitiel', value: next.interstitialUnitId, required: next.enabled && next.interstitialEnabled },
    { label: 'Unité Récompensée', value: next.rewardedUnitId, required: next.enabled && next.rewardedEnabled },
  ];
  for (const f of fields) {
    if (f.value && isGoogleTestAdId(f.value)) {
      return {
        ok: false,
        reason: `En mode Production, vous ne pouvez pas utiliser un identifiant de test Google pour « ${f.label} ».`,
      };
    }
    if (f.required && !f.value) {
      return {
        ok: false,
        reason: `En mode Production, l’identifiant « ${f.label} » est obligatoire lorsque ce format est activé.`,
      };
    }
  }
  return { ok: true };
}

/**
 * Resolves the safe public AdMob config exposed to the client & native Android bridge.
 * - In 'test' mode, returns Google's official publicly documented Android test IDs.
 * - In 'production' mode, returns ONLY admin-configured real IDs (never invents IDs).
 * - Always reports webSupported: false because Google Mobile Ads SDK is native Android/iOS only.
 */
export function buildPublicAdMobConfig(s: AdMobSettingsDto): PublicAdMobConfigDto {
  const usingTestIds = s.mode === 'test';
  const androidAppId = usingTestIds ? GOOGLE_ADMOB_TEST_IDS.androidAppId : s.androidAppId.trim();
  const bannerUnitId = usingTestIds ? GOOGLE_ADMOB_TEST_IDS.bannerUnitId : s.bannerUnitId.trim();
  const interstitialUnitId = usingTestIds ? GOOGLE_ADMOB_TEST_IDS.interstitialUnitId : s.interstitialUnitId.trim();
  const rewardedUnitId = usingTestIds ? GOOGLE_ADMOB_TEST_IDS.rewardedUnitId : s.rewardedUnitId.trim();

  const hasAnyActiveFormat =
    (s.bannerEnabled && Boolean(bannerUnitId)) ||
    (s.interstitialEnabled && Boolean(interstitialUnitId)) ||
    (s.rewardedEnabled && Boolean(rewardedUnitId));

  const configured = Boolean(androidAppId) && hasAnyActiveFormat && (usingTestIds || !isGoogleTestAdId(androidAppId));

  return {
    enabled: s.enabled && configured,
    mode: s.mode,
    hideForPremium: s.hideForPremium,
    bannerEnabled: s.bannerEnabled && Boolean(bannerUnitId),
    interstitialEnabled: s.interstitialEnabled && Boolean(interstitialUnitId),
    rewardedEnabled: s.rewardedEnabled && Boolean(rewardedUnitId),
    requireConsent: s.requireConsent,
    androidAppId,
    bannerUnitId,
    interstitialUnitId,
    rewardedUnitId,
    interstitialCooldownSec: s.interstitialCooldownSec,
    minNavTransitionsBeforeInterstitial: s.minNavTransitionsBeforeInterstitial,
    maxInterstitialsPerSession: s.maxInterstitialsPerSession,
    configured,
    usingTestIds,
    webSupported: false,
  };
}
