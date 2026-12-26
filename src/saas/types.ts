export type UserRole = 'USER' | 'ADMIN';
export type AccountStatus = 'ACTIVE' | 'SUSPENDED';

export type SubscriptionStatus =
  | 'FREE'
  | 'PENDING_PAYMENT'
  | 'PREMIUM'
  | 'AD_FREE' // Legacy migrated read-only status (never granted for new purchases)
  | 'ACTIVE' // Active 30-day PREMIUM or legacy active subscription
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'PAYMENT_REVIEW';

export type EntitlementType = 'free' | 'premium' | 'lifetime' | 'legacy_subscription';

export type UsdtNetwork = 'TRC20' | 'BEP20' | 'ERC20';

export type InvoiceStatus =
  | 'PENDING'
  | 'VERIFYING'
  | 'CONFIRMED'
  | 'UNDERPAID'
  | 'REJECTED'
  | 'EXPIRED'
  | 'PAYMENT_REVIEW';

export type TxVerificationStatus =
  | 'CONFIRMED'
  | 'UNDERPAID'
  | 'REJECTED'
  | 'PENDING_VERIFICATION';

export const PREMIUM_PRICE_USD = 25;
export const AD_FREE_PRICE_USD = PREMIUM_PRICE_USD;
export const SUBSCRIPTION_PRICE_USD = AD_FREE_PRICE_USD; // Alias kept for compatibility with existing modules
export const SUBSCRIPTION_DURATION_DAYS = 30; // Legacy only (never applied to AD_FREE lifetime)
export const SUBSCRIPTION_DURATION_MS = SUBSCRIPTION_DURATION_DAYS * 24 * 60 * 60 * 1000;
export const DAILY_FREE_SIGNAL_ATTEMPTS = 10;
export const MAX_DAILY_AD_REWARDS = 10;
export const QUOTA_TIMEZONE = 'Africa/Algiers';
export const INVOICE_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours
export const RESET_TOKEN_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes

export interface PaymentSettingsDto {
  paymentsEnabled: boolean;
  updatedBy: string;
  updatedAtUtc: string;
}

export const OFFICIAL_USDT_CONTRACTS: Record<
  UsdtNetwork,
  {
    network: UsdtNetwork;
    label: string;
    chainName: string;
    tokenContract: string;
    decimals: number;
    defaultMinConfirmations: number;
    explorerTxPrefix: string;
  }
> = {
  TRC20: {
    network: 'TRC20',
    label: 'USDT TRC20',
    chainName: 'TRON (TRC20)',
    tokenContract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    decimals: 6,
    defaultMinConfirmations: 19,
    explorerTxPrefix: 'https://tronscan.org/#/transaction/',
  },
  BEP20: {
    network: 'BEP20',
    label: 'USDT BEP20',
    chainName: 'BNB Smart Chain (BEP20)',
    tokenContract: '0x55d398326f99059fF775485246999027B3197955',
    decimals: 18,
    defaultMinConfirmations: 15,
    explorerTxPrefix: 'https://bscscan.com/tx/',
  },
  ERC20: {
    network: 'ERC20',
    label: 'USDT ERC20',
    chainName: 'Ethereum (ERC20)',
    tokenContract: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    decimals: 6,
    defaultMinConfirmations: 12,
    explorerTxPrefix: 'https://etherscan.io/tx/',
  },
};

export const USDT_NETWORKS: readonly UsdtNetwork[] = ['TRC20', 'BEP20', 'ERC20'];

export interface PublicUserDto {
  id: string;
  email: string;
  fullName: string;
  emailVerified: boolean;
  role: UserRole;
  accountStatus: AccountStatus;
  createdAtUtc: string;
  authProvider: 'email' | 'google';
}

export interface ProfileDto {
  userId: string;
  displayName: string;
  preferredTimeframe: 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';
  timezone: string;
  updatedAtUtc: string;
}

export interface SubscriptionDto {
  id: string;
  userId: string;
  status: SubscriptionStatus;
  entitlementType: EntitlementType;
  planName: string;
  priceUsd: number;
  adsEnabled: boolean;
  isAdFreeLifetime: boolean;
  adminAdsDisabled?: boolean;
  adminAdsDisabledAtUtc?: string | null;
  adminAdsDisabledBy?: string | null;
  adminAdsDisabledById?: string | null;
  purchasedAtMs: number | null;
  purchasedAtUtc: string | null;
  paymentId: string | null;
  network: UsdtNetwork | null;
  txId: string | null;
  amountPaidUsdt: number | null;
  // Legacy subscription fields (kept read-only for migration history — never auto-converted)
  legacyStatus?: string | null;
  legacyExpiresAtUtc?: string | null;
  startAtMs: number | null;
  startAtUtc: string | null;
  expiresAtMs: number | null;
  expiresAtUtc: string | null;
  daysRemaining: number;
  isPremiumActive: boolean;
  isExpiringSoon: boolean;
  lastRenewedAtUtc: string | null;
  adminNote: string;
  updatedAtUtc: string;
}

export const ADMIN_ONLY_NOTIFICATION_KINDS = [
  'PAYMENT_REQUEST_SUBMITTED',
  'DELETION_REQUEST_SUBMITTED',
] as const;

export type AdminOnlyNotificationKind = (typeof ADMIN_ONLY_NOTIFICATION_KINDS)[number];

export function isAdminOnlyNotificationKind(kind: NotificationDto['kind'] | string): boolean {
  return (ADMIN_ONLY_NOTIFICATION_KINDS as readonly string[]).includes(kind);
}

export interface NotificationDto {
  id: string;
  kind:
    | 'PAYMENT_REQUEST_SUBMITTED'
    | 'DELETION_REQUEST_SUBMITTED'
    | 'PAYMENT_APPROVED'
    | 'PAYMENT_REJECTED'
    | 'PAYMENT_RECEIVED'
    | 'PAYMENT_CONFIRMED'
    | 'AD_FREE_ACTIVATED'
    | 'ADS_STATUS_UPDATED'
    | 'GOLD_COINS_UPDATED'
    | 'QUOTA_UPDATED'
    | 'SUBSCRIPTION_ACTIVATED'
    | 'SUBSCRIPTION_EXPIRING'
    | 'SUBSCRIPTION_EXPIRED'
    | 'SECURITY';
  title: string;
  message: string;
  read: boolean;
  createdAtUtc: string;
  relatedRequestId?: string | null;
}

export type DeletionRequestStatus = 'PENDING' | 'COMPLETED' | 'REJECTED';
export type DeletionRequestSource = 'IN_APP' | 'WEB_FORM';

export interface AccountDeletionRequestDto {
  id: string;
  email: string;
  userId: string | null;
  reason: string;
  status: DeletionRequestStatus;
  source: DeletionRequestSource;
  createdAtUtc: string;
  resolvedAtUtc: string | null;
  resolvedBy: string | null;
  resolutionNote: string;
}

export type SupportedAssistantLang = 'fr' | 'en' | 'ar' | 'es' | 'de' | 'ru' | 'zh';

export interface TradingAssistantMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface TradingAssistantSnapshotInput {
  symbol?: string;
  timeframe?: string;
  price?: number | null;
  direction?: 'BUY' | 'SELL' | 'NO TRADE' | string;
  entryZone?: string | null;
  stopLoss?: number | null;
  tp1?: number | null;
  tp2?: number | null;
  tp3?: number | null;
  riskReward?: number | null;
  confluenceScore?: number | null;
  trendSummary?: string | null;
  newsRisk?: string | null;
  invalidation?: string | null;
}

export interface TradingAssistantResponseDto {
  ok: boolean;
  status: 'OK' | 'NOT_CONFIGURED' | 'ERROR' | 'INVALID_INPUT';
  lang: SupportedAssistantLang;
  reply: string;
  model: string;
  disclaimer: string;
  error?: string;
}

export type ManualPaymentStatus = 'PENDING_VALIDATION' | 'APPROVED' | 'REJECTED';

export interface ManualPaymentRequestDto {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  network: UsdtNetwork;
  chainName: string;
  walletAddress: string;
  senderWalletAddress?: string | null;
  submittedAmountUsdt?: number | null;
  amountUsdt: number;
  txId: string;
  explorerTxUrl: string;
  status: ManualPaymentStatus;
  chainVerified: boolean;
  chainCheckStatus: TxVerificationStatus | 'NOT_CHECKED';
  chainCheckSummary: string;
  chainConfirmations: number;
  chainAmountUsdt: number | null;
  rejectionReason: string;
  reviewNote: string;
  reviewedBy: string | null;
  reviewedAtUtc: string | null;
  entitlementType?: EntitlementType;
  subscriptionStartAtUtc: string | null;
  subscriptionExpiresAtUtc: string | null;
  createdAtMs: number;
  createdAtUtc: string;
}

export function buildExplorerTxUrl(network: UsdtNetwork, txId: string): string {
  const clean = txId.trim();
  if (!clean) return '';
  return `${OFFICIAL_USDT_CONTRACTS[network].explorerTxPrefix}${encodeURIComponent(clean)}`;
}

export interface PaymentInvoiceDto {
  id: string;
  userId: string;
  userEmail?: string;
  network: UsdtNetwork;
  chainName: string;
  tokenContract: string;
  destinationAddress: string;
  expectedAmountUsdt: number;
  status: InvoiceStatus;
  submittedTxHash: string | null;
  qrCodeDataUrl: string | null;
  createdAtUtc: string;
  expiresAtUtc: string;
  confirmedAtUtc: string | null;
  lastError: string | null;
  explorerTxUrl: string | null;
}

export interface WalletSettingDto {
  network: UsdtNetwork;
  chainName: string;
  enabled: boolean;
  configured: boolean;
  address: string;
  tokenContract: string;
  decimals: number;
  minConfirmations: number;
  updatedBy: string;
  updatedAtUtc: string;
}

export type ExtraCryptoAsset = 'BTC' | 'ETH';

export const EXTRA_CRYPTO_ASSETS: readonly ExtraCryptoAsset[] = ['BTC', 'ETH'] as const;

export interface ExtraCryptoWalletDto {
  asset: ExtraCryptoAsset;
  displayName: string;
  networkLabel: string;
  address: string;
  configured: boolean;
  enabled: boolean;
  publicCheckoutAllowed: false;
  updatedBy: string;
  updatedAtUtc: string;
}

export interface PaymentTransactionDto {
  id: string;
  invoiceId: string;
  userId: string;
  userEmail?: string;
  network: UsdtNetwork;
  txHash: string;
  tokenContract: string;
  fromAddress: string;
  toAddress: string;
  amountUsdt: number;
  confirmations: number;
  blockNumber: number | null;
  status: TxVerificationStatus;
  summary: string;
  verifiedAtUtc: string;
}

export interface AdminAuditLogDto {
  id: string;
  adminUserId: string;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  beforeValue: string;
  afterValue: string;
  createdAtUtc: string;
}

export type ClientAdStatus = 'ADS_ACTIVE' | 'ADS_DISABLED';

export interface AdminClientAdsStatusDto {
  userId: string;
  username: string;
  email: string;
  accountStatus: AccountStatus;
  adStatus: ClientAdStatus;
  adminAdsDisabled: boolean;
  isAdFreeLifetime: boolean;
  adsEnabled: boolean;
  lastModifiedUtc: string | null;
  modifiedByEmail: string | null;
  modifiedById: string | null;
}

export type GoldTransactionType = 'ADMIN_BONUS' | 'ADMIN_DEDUCTION' | 'REWARDED_AD';

export interface GoldTransactionDto {
  id: string;
  idempotencyKey: string | null;
  userId: string;
  username: string;
  email: string;
  type: GoldTransactionType;
  amount: number; // Signed integer: +N for ADMIN_BONUS / REWARDED_AD, -N for ADMIN_DEDUCTION
  balanceBefore: number;
  balanceAfter: number;
  adminUserId: string | null;
  adminEmail: string | null;
  description: string;
  createdAtUtc: string;
}

export interface AdminClientGoldDto {
  userId: string;
  username: string;
  email: string;
  accountStatus: AccountStatus;
  isAdFreeLifetime: boolean;
  adminAdsDisabled: boolean;
  bonusBalance: number;
  dailyFreeAvailable: number;
  dailyFreeLimit: number;
  totalAvailableToday: number;
  dailyRewardsEarned: number;
  dailyRewardsLimit: number;
  lastModifiedUtc: string | null;
  modifiedByEmail: string | null;
}

export interface AdminGoldSummaryDto {
  adminUnlimited: true;
  totalClients: number;
  totalClientGoldBalance: number;
  totalAdminGranted: number;
  totalAdminDeducted: number;
  totalRewardedAds: number;
}

export interface DailyQuotaDto {
  userId: string;
  timezone: 'Africa/Algiers';
  dailyDateAlgiers: string; // YYYY-MM-DD in Africa/Algiers
  freeLimit: number; // 10
  freeUsed: number;
  freeRemaining: number;
  bonusAttempts: number; // Separate from GOLD coins!
  bonusCapFromAds: number; // 10 max rewarded ads per day
  adsUsedToday: number;
  adsRemainingToday: number;
  totalRemaining: number; // freeRemaining + bonusAttempts (9999 sentinel when isUnlimited)
  isUnlimited: boolean; // ADMIN or admin-granted unlimitedAccess
  unlimitedGrantedByAdmin: boolean;
  unlimitedGrantedBy: string | null;
  unlimitedGrantedAtUtc: string | null;
  isAdFreeLifetime: boolean;
  adminAdsDisabled: boolean;
  adsEnabled: boolean;
  lastResetAtUtc: string | null;
  lastResetBy: string | null;
  updatedAtUtc: string;
}

export interface AdminClientQuotaDto extends DailyQuotaDto {
  username: string;
  email: string;
  accountStatus: AccountStatus;
  goldCoinBalance: number;
}

export interface SavedSignalDto {
  id: string;
  userId: string;
  snapshotId: string;
  symbol: 'XAUUSD';
  timeframe: string;
  direction: 'BUY' | 'SELL' | 'NO TRADE';
  entryPrice: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  riskReward: number | null;
  confluenceScore: number;
  generatedAtUtc: string;
}

export interface AuthSessionPayload {
  user: PublicUserDto;
  profile: ProfileDto;
  subscription: SubscriptionDto;
  notifications: NotificationDto[];
  invoices: PaymentInvoiceDto[];
  token?: string;
}

export interface AppDistributionSettingsDto {
  officialSiteUrl: string;
  apkEnabled: boolean;
  apkSource: 'none' | 'external' | 'uploaded';
  apkUrl: string;
  apkUploadedFileName: string;
  apkOfficialFileName: string;
  apkVersion: string;
  apkSizeBytes: number;
  apkSizeLabel: string;
  apkUpdatedAt: string;
  apkChangelog: string;
  apkSha256: string;
  apkVerified: boolean;
  apkVerifiedAtUtc: string | null;
  apkVerificationNote: string;
  updatedBy: string;
  updatedAtUtc: string;
}

export interface PublicAppDistributionDto {
  officialSiteUrl: string;
  officialSiteConfigured: boolean;
  apkAvailable: boolean;
  apkEnabled: boolean;
  apkVerified: boolean;
  apkDownloadUrl: string;
  apkOfficialFileName: string;
  apkVersion: string;
  apkSizeLabel: string;
  apkUpdatedAt: string;
  apkChangelog: string;
  apkSha256: string;
  apkStatusMessage: string;
}

// ── Google AdMob Monetization (Native Android APK only — never fakes web ads) ──

export type AdMobMode = 'test' | 'production';
export type AdConsentChoice = 'UNKNOWN' | 'GRANTED' | 'DECLINED';

/**
 * Official Google AdMob Android sample/test identifiers from:
 * https://developers.google.com/admob/android/test-ads
 * Used ONLY in 'test' mode during development to avoid invalid traffic flags.
 * Never invent publisher IDs for production.
 */
export const GOOGLE_ADMOB_TEST_IDS = {
  androidAppId: 'ca-app-pub-3940256099942544~3347511713',
  bannerUnitId: 'ca-app-pub-3940256099942544/9214589741',
  interstitialUnitId: 'ca-app-pub-3940256099942544/1033173712',
  rewardedUnitId: 'ca-app-pub-3940256099942544/5224354917',
} as const;

export interface AdMobSettingsDto {
  enabled: boolean;
  mode: AdMobMode;
  hideForPremium: boolean;
  bannerEnabled: boolean;
  interstitialEnabled: boolean;
  rewardedEnabled: boolean;
  requireConsent: boolean;
  androidAppId: string;
  bannerUnitId: string;
  interstitialUnitId: string;
  rewardedUnitId: string;
  interstitialCooldownSec: number;
  minNavTransitionsBeforeInterstitial: number;
  maxInterstitialsPerSession: number;
  updatedBy: string;
  updatedAtUtc: string;
}

export interface PublicAdMobConfigDto {
  enabled: boolean;
  mode: AdMobMode;
  hideForPremium: boolean;
  bannerEnabled: boolean;
  interstitialEnabled: boolean;
  rewardedEnabled: boolean;
  requireConsent: boolean;
  androidAppId: string;
  bannerUnitId: string;
  interstitialUnitId: string;
  rewardedUnitId: string;
  interstitialCooldownSec: number;
  minNavTransitionsBeforeInterstitial: number;
  maxInterstitialsPerSession: number;
  configured: boolean;
  usingTestIds: boolean;
  webSupported: false;
}

// ── Rewarded Ad Signal Credits (Official AdMob SSV only — never client-minted) ──

export interface SignalCreditsDto {
  userId: string;
  available: number;
  adsWatched: number;
  earned: number;
  used: number;
  dailyDateUtc: string;
  dailyFreeLimit: number;
  dailyFreeUsed: number;
  dailyFreeAvailable: number;
  dailyRewardsEarned: number;
  dailyRewardsLimit: number;
  totalAvailableToday: number;
  isAdFreeLifetime: boolean;
  adminAdsDisabled?: boolean;
  adsEnabled: boolean;
  isUnlimited: boolean;
  updatedAtUtc: string;
}

export type AdRewardEventStatus = 'CREDITED' | 'DUPLICATE' | 'REJECTED' | 'REJECTED_CAP';

export interface AdRewardEventDto {
  id: string; // Official AdMob transaction_id (unique, idempotent)
  userId: string;
  adUnitId: string;
  network: string;
  source: 'ADMOB_SSV';
  status: AdRewardEventStatus;
  rewardAmount: number;
  rewardItem: string;
  createdAtUtc: string;
}

export interface SignalCreditConsumeResult {
  allowed: boolean;
  consumed: boolean;
  source?: 'DAILY_FREE' | 'BONUS_ATTEMPT' | 'REWARDED_CREDIT' | 'ADMIN' | 'UNLIMITED_GRANT';
  isUnlimited: boolean;
  remaining: number | null;
  dailyFreeAvailable: number;
  bonusAttempts?: number;
  totalRemaining?: number | null;
  reservationId: string | null;
  reason?: 'NO_CREDITS' | 'GENERATION_IN_PROGRESS' | 'AUTH_REQUIRED';
}

