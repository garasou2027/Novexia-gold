import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AD_FREE_PRICE_USD,
  DAILY_FREE_SIGNAL_ATTEMPTS,
  EXTRA_CRYPTO_ASSETS,
  INVOICE_EXPIRY_MS,
  MAX_DAILY_AD_REWARDS,
  OFFICIAL_USDT_CONTRACTS,
  PREMIUM_PRICE_USD,
  QUOTA_TIMEZONE,
  RESET_TOKEN_EXPIRY_MS,
  SUBSCRIPTION_DURATION_MS,
  SUBSCRIPTION_PRICE_USD,
  USDT_NETWORKS,
  type AccountStatus,
  type AccountDeletionRequestDto,
  type AdminAuditLogDto,
  type AdminClientAdsStatusDto,
  type AdminClientGoldDto,
  type AdminClientQuotaDto,
  type AdminGoldSummaryDto,
  type AdMobSettingsDto,
  type AdRewardEventDto,
  type AppDistributionSettingsDto,
  type DailyQuotaDto,
  type DeletionRequestSource,
  type DeletionRequestStatus,
  type EntitlementType,
  type ExtraCryptoAsset,
  type ExtraCryptoWalletDto,
  type GoldTransactionDto,
  type GoldTransactionType,
  type InvoiceStatus,
  type ManualPaymentRequestDto,
  type NotificationDto,
  type PaymentInvoiceDto,
  type PaymentSettingsDto,
  type PaymentTransactionDto,
  type ProfileDto,
  type PublicAdMobConfigDto,
  type PublicAppDistributionDto,
  type PublicUserDto,
  type SavedSignalDto,
  type SignalCreditConsumeResult,
  type SignalCreditsDto,
  type SubscriptionDto,
  type SubscriptionStatus,
  type TxVerificationStatus,
  type UsdtNetwork,
  type UserRole,
  type WalletSettingDto,
  buildExplorerTxUrl,
  isAdminOnlyNotificationKind,
} from '../../src/saas/types.ts';
import { buildPublicAdMobConfig, defaultAdMobSettings } from './admob.ts';
import { computeSha256Hex, formatFileSize, sanitizeApkFilename } from './appRelease.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';
import {
  generateOpaqueToken,
  hashPassword,
  normalizeEmail,
  sha256,
  verifyPassword,
} from './security.ts';

interface StoredUser {
  id: string;
  email: string;
  fullName: string;
  passwordHash: string;
  emailVerified: boolean;
  emailVerifyTokenHash: string | null;
  role: UserRole;
  accountStatus: AccountStatus;
  authProvider: 'email' | 'google';
  googleSub: string | null;
  createdAtUtc: string;
  updatedAtUtc: string;
}

interface StoredSession {
  tokenHash: string;
  userId: string;
  expiresAtMs: number;
  createdAtUtc: string;
  userAgent: string;
}

interface StoredResetToken {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAtMs: number;
  usedAtUtc: string | null;
  createdAtUtc: string;
}

interface StoredSubscription {
  id: string;
  userId: string;
  status: SubscriptionStatus;
  entitlementType: EntitlementType;
  planName: string;
  priceUsd: number;
  adsEnabled: boolean;
  adminAdsDisabled?: boolean;
  adminAdsDisabledAtUtc?: string | null;
  adminAdsDisabledById?: string | null;
  adminAdsDisabledByEmail?: string | null;
  purchasedAtMs: number | null;
  purchasedAtUtc: string | null;
  paymentId: string | null;
  network: UsdtNetwork | null;
  txId: string | null;
  amountPaidUsdt: number | null;
  legacyStatus?: string | null;
  legacyExpiresAtUtc?: string | null;
  startAtMs: number | null;
  startAtUtc: string | null;
  expiresAtMs: number | null;
  expiresAtUtc: string | null;
  lastRenewedAtUtc: string | null;
  adminNote: string;
  updatedAtUtc: string;
}

interface StoredInvoice {
  id: string;
  userId: string;
  network: UsdtNetwork;
  chainName: string;
  tokenContract: string;
  destinationAddress: string;
  expectedAmountUsdt: number;
  status: InvoiceStatus;
  submittedTxHash: string | null;
  createdAtMs: number;
  createdAtUtc: string;
  expiresAtMs: number;
  expiresAtUtc: string;
  confirmedAtUtc: string | null;
  lastError: string | null;
}

interface StoredTransaction {
  id: string;
  invoiceId: string;
  userId: string;
  network: UsdtNetwork;
  txHash: string;
  uniqueKey: string; // `${network}:${txHash.toLowerCase()}`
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

interface StoredNotification {
  id: string;
  userId: string;
  kind: NotificationDto['kind'];
  title: string;
  message: string;
  read: boolean;
  createdAtUtc: string;
  relatedRequestId?: string | null;
}

interface SaasDatabase {
  version: number;
  users: StoredUser[];
  profiles: ProfileDto[];
  subscriptions: StoredSubscription[];
  paymentInvoices: StoredInvoice[];
  paymentTransactions: StoredTransaction[];
  walletSettings: WalletSettingDto[];
  extraCryptoWallets: ExtraCryptoWalletDto[];
  adminUsers: Array<{ userId: string; grantedBy: string; createdAtUtc: string }>;
  adminAuditLogs: AdminAuditLogDto[];
  passwordResetTokens: StoredResetToken[];
  signalHistory: SavedSignalDto[];
  sessions: StoredSession[];
  notifications: StoredNotification[];
  bootstrapAdminHash: string | null;
  appSettings: AppDistributionSettingsDto;
  adMobSettings: AdMobSettingsDto;
  paymentSettings: PaymentSettingsDto;
  manualPaymentRequests: ManualPaymentRequestDto[];
  signalCredits: Record<
    string,
    {
      available: number;
      adsWatched: number;
      earned: number;
      used: number;
      dailyDateUtc?: string;
      dailyFreeUsed?: number;
      dailyRewardsEarned?: number;
      goldLastModifiedUtc?: string | null;
      goldModifiedByEmail?: string | null;
      updatedAtUtc: string;
    }
  >;
  adRewardEvents: AdRewardEventDto[];
  goldTransactions: GoldTransactionDto[];
  dailyQuotas: Record<
    string,
    {
      dailyDateAlgiers: string;
      dailyFreeUsed: number;
      bonusAttempts: number;
      dailyRewardsEarned: number;
      unlimitedAccess: boolean;
      unlimitedGrantedBy: string | null;
      unlimitedGrantedAtUtc: string | null;
      lastResetAtUtc: string | null;
      lastResetBy: string | null;
      updatedAtUtc: string;
    }
  >;
  deletionRequests: AccountDeletionRequestDto[];
}

const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const STORE_PATH = path.resolve(process.cwd(), 'data', 'novexia-saas.json');
const BACKUP_DIR = path.resolve(process.cwd(), 'data', 'backups');
const RELEASES_DIR = path.resolve(process.cwd(), 'data', 'releases');
const MAX_BACKUPS = 5;

const ALGIERS_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: QUOTA_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function nowUtc(nowMs = Date.now()): string {
  return formatDualTimestamp(nowMs).utc;
}

function utcDateKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Returns the calendar date key `YYYY-MM-DD` in `Africa/Algiers` timezone.
 * Used for automatic daily quota resets at 00:00 Algeria time.
 */
export function algiersDateKey(nowMs = Date.now()): string {
  return ALGIERS_DATE_FORMATTER.format(new Date(nowMs));
}

function defaultWallets(): WalletSettingDto[] {
  const utc = nowUtc();
  return USDT_NETWORKS.map((network) => {
    const meta = OFFICIAL_USDT_CONTRACTS[network];
    const envAddr = (process.env[`USDT_${network}_ADDRESS`] ?? '').trim();
    return {
      network,
      chainName: meta.chainName,
      enabled: envAddr.length > 0,
      configured: envAddr.length > 0,
      address: envAddr,
      tokenContract: meta.tokenContract,
      decimals: meta.decimals,
      minConfirmations: meta.defaultMinConfirmations,
      updatedBy: envAddr ? 'env' : 'system',
      updatedAtUtc: utc,
    };
  });
}

function defaultAppSettings(): AppDistributionSettingsDto {
  return {
    officialSiteUrl: '',
    apkEnabled: false,
    apkSource: 'none',
    apkUrl: '',
    apkUploadedFileName: '',
    apkOfficialFileName: '',
    apkVersion: '',
    apkSizeBytes: 0,
    apkSizeLabel: '',
    apkUpdatedAt: '',
    apkChangelog: '',
    apkSha256: '',
    apkVerified: false,
    apkVerifiedAtUtc: null,
    apkVerificationNote: 'Aucun fichier APK officiel publié pour le moment.',
    updatedBy: 'system',
    updatedAtUtc: nowUtc(),
  };
}

function defaultExtraWallets(): ExtraCryptoWalletDto[] {
  const utc = nowUtc();
  return [
    {
      asset: 'BTC',
      displayName: 'Bitcoin (BTC)',
      networkLabel: 'Réseau natif Bitcoin (Bech32 bc1... ou Base58 1.../3...)',
      address: '',
      configured: false,
      enabled: false,
      publicCheckoutAllowed: false,
      updatedBy: 'system',
      updatedAtUtc: utc,
    },
    {
      asset: 'ETH',
      displayName: 'Ethereum (ETH)',
      networkLabel: 'Réseau principal Ethereum (ERC-20 / 0x...)',
      address: '',
      configured: false,
      enabled: false,
      publicCheckoutAllowed: false,
      updatedBy: 'system',
      updatedAtUtc: utc,
    },
  ];
}

function normalizeExtraWallets(raw: unknown): ExtraCryptoWalletDto[] {
  const defaults = defaultExtraWallets();
  if (!Array.isArray(raw)) return defaults;
  return EXTRA_CRYPTO_ASSETS.map((asset) => {
    const def = defaults.find((d) => d.asset === asset)!;
    const found = raw.find((item) => item && typeof item === 'object' && (item as ExtraCryptoWalletDto).asset === asset) as
      | Partial<ExtraCryptoWalletDto>
      | undefined;
    if (!found) return def;
    const address = typeof found.address === 'string' ? found.address.trim() : '';
    const configured = address.length > 0;
    return {
      asset,
      displayName: def.displayName,
      networkLabel: def.networkLabel,
      address,
      configured,
      enabled: Boolean(found.enabled) && configured,
      publicCheckoutAllowed: false,
      updatedBy: typeof found.updatedBy === 'string' ? found.updatedBy : def.updatedBy,
      updatedAtUtc: typeof found.updatedAtUtc === 'string' ? found.updatedAtUtc : def.updatedAtUtc,
    };
  });
}

function defaultPaymentSettings(utc = nowUtc()): PaymentSettingsDto {
  return {
    paymentsEnabled: true,
    updatedBy: 'system',
    updatedAtUtc: utc,
  };
}

function emptyDb(): SaasDatabase {
  return {
    version: 1,
    users: [],
    profiles: [],
    subscriptions: [],
    paymentInvoices: [],
    paymentTransactions: [],
    walletSettings: defaultWallets(),
    extraCryptoWallets: defaultExtraWallets(),
    adminUsers: [],
    adminAuditLogs: [],
    passwordResetTokens: [],
    signalHistory: [],
    sessions: [],
    notifications: [],
    bootstrapAdminHash: null,
    appSettings: defaultAppSettings(),
    adMobSettings: defaultAdMobSettings(nowUtc()),
    paymentSettings: defaultPaymentSettings(nowUtc()),
    manualPaymentRequests: [],
    signalCredits: {},
    adRewardEvents: [],
    goldTransactions: [],
    dailyQuotas: {},
    deletionRequests: [],
  };
}

export class SaasStore {
  private db: SaasDatabase;
  private readonly diskDisabled: boolean;
  private memUploadedApk: Buffer | null = null;
  private readonly activeSignalGenerations = new Map<
    string,
    { reservationId: string; source: 'DAILY_FREE' | 'BONUS_ATTEMPT' | 'REWARDED_CREDIT' | 'ADMIN' | 'UNLIMITED_GRANT' }
  >();

  constructor(options?: { disableDisk?: boolean }) {
    this.diskDisabled = options?.disableDisk ?? process.env.NOVEXIA_DISABLE_DISK_STORE === '1';
    this.db = this.loadFromDisk();
    this.syncEnvWalletDefaults();
  }

  private normalizeStoredSubscription(raw: Partial<StoredSubscription> & { userId: string }): StoredSubscription {
    const isLifetime = raw.entitlementType === 'lifetime' || raw.status === 'AD_FREE';
    const isLegacySub = !isLifetime && (raw.status === 'ACTIVE' || raw.status === 'EXPIRED' || raw.entitlementType === 'legacy_subscription');
    const status: SubscriptionStatus = isLifetime
      ? 'AD_FREE'
      : raw.status ?? 'FREE';
    return {
      id: raw.id ?? `sub_${crypto.randomUUID()}`,
      userId: raw.userId,
      status,
      entitlementType: isLifetime ? 'lifetime' : isLegacySub ? 'legacy_subscription' : 'free',
      planName: isLifetime ? 'NOVEXIA AD-FREE' : raw.planName || 'NOVEXIA AD-FREE',
      priceUsd: typeof raw.priceUsd === 'number' ? raw.priceUsd : AD_FREE_PRICE_USD,
      adsEnabled: !isLifetime && !Boolean(raw.adminAdsDisabled),
      adminAdsDisabled: Boolean(raw.adminAdsDisabled),
      adminAdsDisabledAtUtc: typeof raw.adminAdsDisabledAtUtc === 'string' ? raw.adminAdsDisabledAtUtc : null,
      adminAdsDisabledById: typeof raw.adminAdsDisabledById === 'string' ? raw.adminAdsDisabledById : null,
      adminAdsDisabledByEmail: typeof raw.adminAdsDisabledByEmail === 'string' ? raw.adminAdsDisabledByEmail : null,
      purchasedAtMs: typeof raw.purchasedAtMs === 'number' ? raw.purchasedAtMs : null,
      purchasedAtUtc: typeof raw.purchasedAtUtc === 'string' ? raw.purchasedAtUtc : null,
      paymentId: typeof raw.paymentId === 'string' ? raw.paymentId : null,
      network: raw.network === 'TRC20' || raw.network === 'BEP20' || raw.network === 'ERC20' ? raw.network : null,
      txId: typeof raw.txId === 'string' ? raw.txId : null,
      amountPaidUsdt: typeof raw.amountPaidUsdt === 'number' ? raw.amountPaidUsdt : null,
      legacyStatus: raw.legacyStatus ?? (isLegacySub ? raw.status ?? null : null),
      legacyExpiresAtUtc: raw.legacyExpiresAtUtc ?? (isLegacySub ? raw.expiresAtUtc ?? null : null),
      startAtMs: typeof raw.startAtMs === 'number' ? raw.startAtMs : null,
      startAtUtc: typeof raw.startAtUtc === 'string' ? raw.startAtUtc : null,
      expiresAtMs: isLifetime ? null : typeof raw.expiresAtMs === 'number' ? raw.expiresAtMs : null,
      expiresAtUtc: isLifetime ? null : typeof raw.expiresAtUtc === 'string' ? raw.expiresAtUtc : null,
      lastRenewedAtUtc: typeof raw.lastRenewedAtUtc === 'string' ? raw.lastRenewedAtUtc : null,
      adminNote: typeof raw.adminNote === 'string' ? raw.adminNote : '',
      updatedAtUtc: typeof raw.updatedAtUtc === 'string' ? raw.updatedAtUtc : nowUtc(),
    };
  }

  private loadFromDisk(): SaasDatabase {
    if (this.diskDisabled) return emptyDb();
    const fallbackPath = path.join(BACKUP_DIR, 'latest-state.json');
    const candidates = [STORE_PATH, fallbackPath];
    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const raw = fs.readFileSync(candidate, 'utf8');
        if (!raw.trim()) continue;
        const parsed = JSON.parse(raw) as Partial<SaasDatabase>;
        const base = emptyDb();
        return {
        ...base,
        ...parsed,
        users: Array.isArray(parsed.users) ? parsed.users : [],
        profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
        subscriptions: Array.isArray(parsed.subscriptions)
          ? parsed.subscriptions.map((s) => this.normalizeStoredSubscription(s))
          : [],
        paymentInvoices: Array.isArray(parsed.paymentInvoices) ? parsed.paymentInvoices : [],
        paymentTransactions: Array.isArray(parsed.paymentTransactions) ? parsed.paymentTransactions : [],
        walletSettings:
          Array.isArray(parsed.walletSettings) && parsed.walletSettings.length === 3
            ? parsed.walletSettings
            : base.walletSettings,
        adminUsers: Array.isArray(parsed.adminUsers) ? parsed.adminUsers : [],
        adminAuditLogs: Array.isArray(parsed.adminAuditLogs) ? parsed.adminAuditLogs : [],
        passwordResetTokens: Array.isArray(parsed.passwordResetTokens) ? parsed.passwordResetTokens : [],
        signalHistory: Array.isArray(parsed.signalHistory) ? parsed.signalHistory : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
        bootstrapAdminHash: typeof parsed.bootstrapAdminHash === 'string' ? parsed.bootstrapAdminHash : null,
        appSettings:
          parsed.appSettings && typeof parsed.appSettings === 'object'
            ? { ...defaultAppSettings(), ...parsed.appSettings }
            : defaultAppSettings(),
        adMobSettings:
          parsed.adMobSettings && typeof parsed.adMobSettings === 'object'
            ? { ...defaultAdMobSettings(nowUtc()), ...parsed.adMobSettings }
            : defaultAdMobSettings(nowUtc()),
        paymentSettings:
          parsed.paymentSettings && typeof parsed.paymentSettings === 'object'
            ? {
                paymentsEnabled:
                  typeof parsed.paymentSettings.paymentsEnabled === 'boolean'
                    ? parsed.paymentSettings.paymentsEnabled
                    : true,
                updatedBy:
                  typeof parsed.paymentSettings.updatedBy === 'string'
                    ? parsed.paymentSettings.updatedBy
                    : 'system',
                updatedAtUtc:
                  typeof parsed.paymentSettings.updatedAtUtc === 'string'
                    ? parsed.paymentSettings.updatedAtUtc
                    : nowUtc(),
              }
            : defaultPaymentSettings(nowUtc()),
        manualPaymentRequests: Array.isArray(parsed.manualPaymentRequests)
          ? parsed.manualPaymentRequests
          : [],
        signalCredits:
          parsed.signalCredits && typeof parsed.signalCredits === 'object' && !Array.isArray(parsed.signalCredits)
            ? parsed.signalCredits
            : {},
        adRewardEvents: Array.isArray(parsed.adRewardEvents) ? parsed.adRewardEvents : [],
        goldTransactions: Array.isArray(parsed.goldTransactions) ? parsed.goldTransactions : [],
        dailyQuotas:
          parsed.dailyQuotas && typeof parsed.dailyQuotas === 'object' && !Array.isArray(parsed.dailyQuotas)
            ? parsed.dailyQuotas
            : {},
        deletionRequests: Array.isArray(parsed.deletionRequests) ? parsed.deletionRequests : [],
        extraCryptoWallets: normalizeExtraWallets(parsed.extraCryptoWallets),
      };
      } catch {
        // Try fallback mirror backup before ever falling back to emptyDb
      }
    }
    return emptyDb();
  }

  private syncEnvWalletDefaults(): void {
    for (const network of USDT_NETWORKS) {
      const existing = this.db.walletSettings.find((w) => w.network === network);
      const meta = OFFICIAL_USDT_CONTRACTS[network];
      const envAddr = (process.env[`USDT_${network}_ADDRESS`] ?? '').trim();
      if (!existing) {
        this.db.walletSettings.push({
          network,
          chainName: meta.chainName,
          enabled: envAddr.length > 0,
          configured: envAddr.length > 0,
          address: envAddr,
          tokenContract: meta.tokenContract,
          decimals: meta.decimals,
          minConfirmations: meta.defaultMinConfirmations,
          updatedBy: envAddr ? 'env' : 'system',
          updatedAtUtc: nowUtc(),
        });
      } else {
        // Enforce official USDT contract always
        existing.tokenContract = meta.tokenContract;
        existing.decimals = meta.decimals;
        if (!existing.address && envAddr) {
          existing.address = envAddr;
          existing.configured = true;
          existing.enabled = true;
          existing.updatedBy = 'env';
        } else {
          existing.configured = existing.address.trim().length > 0;
        }
      }
    }
  }

  private persist(): void {
    if (this.diskDisabled) return;
    try {
      const dir = path.dirname(STORE_PATH);
      fs.mkdirSync(dir, { recursive: true });
      const serialized = JSON.stringify(this.db, null, 2);
      const tmp = `${STORE_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, serialized, 'utf8');
      fs.renameSync(tmp, STORE_PATH);
      // Maintain rolling atomic mirror backup so a corrupted/missing primary file never resets state
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const mirrorPath = path.join(BACKUP_DIR, 'latest-state.json');
      const mirrorTmp = `${mirrorPath}.${process.pid}.tmp`;
      fs.writeFileSync(mirrorTmp, serialized, 'utf8');
      fs.renameSync(mirrorTmp, mirrorPath);
    } catch {
      // Never crash request handlers on read-only containers
    }
  }

  createBackup(): { ok: boolean; filename?: string; snapshot: SaasDatabase } {
    const safeSnapshot: SaasDatabase = {
      ...structuredClone(this.db),
      users: this.db.users.map((u) => ({ ...u, passwordHash: '[REDACTED]', emailVerifyTokenHash: null })),
      sessions: [],
      passwordResetTokens: [],
      bootstrapAdminHash: null,
    };
    if (!this.diskDisabled) {
      try {
        fs.mkdirSync(BACKUP_DIR, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `novexia-backup-${stamp}.json`;
        const full = path.join(BACKUP_DIR, filename);
        fs.writeFileSync(full, JSON.stringify(safeSnapshot, null, 2), 'utf8');
        const files = fs
          .readdirSync(BACKUP_DIR)
          .filter((f) => f.startsWith('novexia-backup-'))
          .sort()
          .reverse();
        for (const old of files.slice(MAX_BACKUPS)) {
          fs.unlinkSync(path.join(BACKUP_DIR, old));
        }
        return { ok: true, filename, snapshot: safeSnapshot };
      } catch {
        return { ok: false, snapshot: safeSnapshot };
      }
    }
    return { ok: true, snapshot: safeSnapshot };
  }

  // ── DTO helpers ──────────────────────────────────────────────────
  toPublicUser(u: StoredUser): PublicUserDto {
    return {
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      emailVerified: u.emailVerified,
      role: u.role,
      accountStatus: u.accountStatus,
      createdAtUtc: u.createdAtUtc,
      authProvider: u.authProvider,
    };
  }

  toSubscriptionDto(sub: StoredSubscription, nowMs = Date.now()): SubscriptionDto {
    const effective = this.evaluateAndPersistExpiry(sub, nowMs);
    const isLegacyLifetime =
      effective.entitlementType === 'lifetime' || effective.status === 'AD_FREE';
    const isTimedActive =
      !isLegacyLifetime &&
      (effective.status === 'ACTIVE' || effective.status === 'PREMIUM') &&
      effective.expiresAtMs !== null &&
      effective.expiresAtMs > nowMs;
    const isPremiumActive = isLegacyLifetime || isTimedActive;
    const daysRemaining =
      !isLegacyLifetime && isTimedActive && effective.expiresAtMs !== null
        ? Math.max(0, Math.ceil((effective.expiresAtMs - nowMs) / (24 * 60 * 60 * 1000)))
        : 0;
    const isExpiringSoon = !isLegacyLifetime && isTimedActive && daysRemaining > 0 && daysRemaining <= 5;
    return {
      id: effective.id,
      userId: effective.userId,
      status: isLegacyLifetime
        ? 'AD_FREE'
        : isTimedActive
          ? 'PREMIUM'
          : effective.status,
      entitlementType: isLegacyLifetime
        ? 'lifetime'
        : isTimedActive
          ? effective.entitlementType === 'legacy_subscription'
            ? 'legacy_subscription'
            : 'premium'
          : effective.entitlementType === 'legacy_subscription'
            ? 'legacy_subscription'
            : 'free',
      planName: isLegacyLifetime
        ? effective.planName || 'NOVEXIA GOLD IA (LEGACY)'
        : 'NOVEXIA GOLD IA PREMIUM',
      priceUsd: PREMIUM_PRICE_USD,
      adsEnabled: !isPremiumActive && !Boolean(effective.adminAdsDisabled),
      isAdFreeLifetime: isLegacyLifetime,
      adminAdsDisabled: Boolean(effective.adminAdsDisabled),
      adminAdsDisabledAtUtc: effective.adminAdsDisabledAtUtc ?? null,
      adminAdsDisabledBy: effective.adminAdsDisabledByEmail ?? null,
      adminAdsDisabledById: effective.adminAdsDisabledById ?? null,
      purchasedAtMs: effective.purchasedAtMs ?? null,
      purchasedAtUtc: effective.purchasedAtUtc ?? null,
      paymentId: effective.paymentId ?? null,
      network: effective.network ?? null,
      txId: effective.txId ?? null,
      amountPaidUsdt: effective.amountPaidUsdt ?? null,
      legacyStatus: effective.legacyStatus ?? null,
      legacyExpiresAtUtc: effective.legacyExpiresAtUtc ?? null,
      startAtMs: effective.startAtMs,
      startAtUtc: effective.startAtUtc,
      expiresAtMs: isLegacyLifetime ? null : effective.expiresAtMs,
      expiresAtUtc: isLegacyLifetime ? null : effective.expiresAtUtc,
      daysRemaining,
      isPremiumActive,
      isExpiringSoon,
      lastRenewedAtUtc: effective.lastRenewedAtUtc,
      adminNote: effective.adminNote,
      updatedAtUtc: effective.updatedAtUtc,
    };
  }

  toInvoiceDto(inv: StoredInvoice): PaymentInvoiceDto {
    const meta = OFFICIAL_USDT_CONTRACTS[inv.network];
    const user = this.db.users.find((u) => u.id === inv.userId);
    return {
      id: inv.id,
      userId: inv.userId,
      userEmail: user?.email,
      network: inv.network,
      chainName: inv.chainName,
      tokenContract: inv.tokenContract,
      destinationAddress: inv.destinationAddress,
      expectedAmountUsdt: inv.expectedAmountUsdt,
      status: inv.status,
      submittedTxHash: inv.submittedTxHash,
      qrCodeDataUrl: null,
      createdAtUtc: inv.createdAtUtc,
      expiresAtUtc: inv.expiresAtUtc,
      confirmedAtUtc: inv.confirmedAtUtc,
      lastError: inv.lastError,
      explorerTxUrl: inv.submittedTxHash ? `${meta.explorerTxPrefix}${inv.submittedTxHash}` : null,
    };
  }

  private evaluateAndPersistExpiry(sub: StoredSubscription, nowMs: number): StoredSubscription {
    // Existing historical lifetime accounts are preserved safely (no accidental revocation)
    if (sub.entitlementType === 'lifetime' || sub.status === 'AD_FREE') {
      sub.adsEnabled = false;
      sub.expiresAtMs = null;
      sub.expiresAtUtc = null;
      return sub;
    }
    // 30-day PREMIUM subscriptions (and legacy timed subscriptions) automatically lose access when expired
    if (
      (sub.status === 'ACTIVE' || sub.status === 'PREMIUM') &&
      sub.expiresAtMs !== null &&
      sub.expiresAtMs <= nowMs
    ) {
      sub.status = 'EXPIRED';
      sub.adsEnabled = !Boolean(sub.adminAdsDisabled);
      sub.updatedAtUtc = nowUtc(nowMs);
      this.pushNotification(
        sub.userId,
        'SUBSCRIPTION_EXPIRED',
        'PREMIUM Subscription Expired',
        'Your NOVEXIA GOLD IA PREMIUM subscription has expired. Renew for 25 USDT (30 days) to restore access to XAUUSD AI signals.',
        nowMs,
      );
      this.persist();
    }
    return sub;
  }

  // ── Notifications ────────────────────────────────────────────────
  pushNotification(
    userId: string,
    kind: NotificationDto['kind'],
    title: string,
    message: string,
    nowMs = Date.now(),
    relatedRequestId: string | null = null,
  ): NotificationDto {
    const item: StoredNotification = {
      id: `notif_${crypto.randomUUID()}`,
      userId,
      kind,
      title,
      message,
      read: false,
      createdAtUtc: nowUtc(nowMs),
      relatedRequestId,
    };
    this.db.notifications.unshift(item);
    if (this.db.notifications.length > 1000) {
      this.db.notifications = this.db.notifications.slice(0, 1000);
    }
    return {
      id: item.id,
      kind: item.kind,
      title: item.title,
      message: item.message,
      read: item.read,
      createdAtUtc: item.createdAtUtc,
      relatedRequestId: item.relatedRequestId ?? null,
    };
  }

  listNotifications(userId: string, limit = 50, includeAdminOnly = false): NotificationDto[] {
    return this.db.notifications
      .filter((n) => {
        if (n.userId !== userId) return false;
        if (!includeAdminOnly && isAdminOnlyNotificationKind(n.kind)) return false;
        return true;
      })
      .slice(0, limit)
      .map((n) => ({
        id: n.id,
        kind: n.kind,
        title: n.title,
        message: n.message,
        read: n.read,
        createdAtUtc: n.createdAtUtc,
        relatedRequestId: n.relatedRequestId ?? null,
      }));
  }

  markNotificationRead(userId: string, notifId: string): boolean {
    const n = this.db.notifications.find((x) => x.id === notifId && x.userId === userId);
    if (!n) return false;
    n.read = true;
    this.persist();
    return true;
  }

  markAllNotificationsRead(userId: string): void {
    for (const n of this.db.notifications) {
      if (n.userId === userId) n.read = true;
    }
    this.persist();
  }

  // ── Users & Auth ─────────────────────────────────────────────────
  findUserByEmail(email: string): StoredUser | undefined {
    const norm = normalizeEmail(email);
    return this.db.users.find((u) => u.email === norm);
  }

  findUserById(id: string): StoredUser | undefined {
    return this.db.users.find((u) => u.id === id);
  }

  registerUser(input: {
    email: string;
    fullName: string;
    password: string;
    nowMs?: number;
  }): { user: PublicUserDto; verifyToken: string } | { error: 'EMAIL_EXISTS' } {
    const normEmail = normalizeEmail(input.email);
    if (this.findUserByEmail(normEmail)) {
      return { error: 'EMAIL_EXISTS' };
    }
    const nowMs = input.nowMs ?? Date.now();
    const utc = nowUtc(nowMs);
    const id = `usr_${crypto.randomUUID()}`;
    const verifyToken = generateOpaqueToken(24);

    const user: StoredUser = {
      id,
      email: normEmail,
      fullName: input.fullName.trim(),
      passwordHash: hashPassword(input.password),
      emailVerified: false,
      emailVerifyTokenHash: sha256(verifyToken),
      role: 'USER',
      accountStatus: 'ACTIVE',
      authProvider: 'email',
      googleSub: null,
      createdAtUtc: utc,
      updatedAtUtc: utc,
    };

    const profile: ProfileDto = {
      userId: id,
      displayName: user.fullName,
      preferredTimeframe: 'M15',
      timezone: 'Africa/Algiers',
      updatedAtUtc: utc,
    };

    const sub: StoredSubscription = {
      id: `sub_${crypto.randomUUID()}`,
      userId: id,
      status: 'FREE',
      entitlementType: 'free',
      planName: 'NOVEXIA AD-FREE',
      priceUsd: AD_FREE_PRICE_USD,
      adsEnabled: true,
      purchasedAtMs: null,
      purchasedAtUtc: null,
      paymentId: null,
      network: null,
      txId: null,
      amountPaidUsdt: null,
      startAtMs: null,
      startAtUtc: null,
      expiresAtMs: null,
      expiresAtUtc: null,
      lastRenewedAtUtc: null,
      adminNote: '',
      updatedAtUtc: utc,
    };

    this.db.users.push(user);
    this.db.profiles.push(profile);
    this.db.subscriptions.push(sub);
    this.pushNotification(
      id,
      'SECURITY',
      'Bienvenue sur NOVEXIA GOLD IA',
      'Votre compte FREE est prêt avec 1 tentative quotidienne gratuite de signal XAUUSD. Supprimez définitivement les publicités avec NOVEXIA AD-FREE (15 USD paiement unique à vie).',
      nowMs,
    );
    this.persist();
    return { user: this.toPublicUser(user), verifyToken };
  }

  upsertGoogleUser(input: { email: string; fullName: string; sub: string; emailVerified: boolean; nowMs?: number }): StoredUser {
    const nowMs = input.nowMs ?? Date.now();
    const utc = nowUtc(nowMs);
    const normEmail = normalizeEmail(input.email);
    let user = this.findUserByEmail(normEmail);
    if (user) {
      if (!user.googleSub) user.googleSub = input.sub;
      if (input.emailVerified) user.emailVerified = true;
      user.updatedAtUtc = utc;
      this.persist();
      return user;
    }
    const id = `usr_${crypto.randomUUID()}`;
    user = {
      id,
      email: normEmail,
      fullName: input.fullName.trim() || normEmail.split('@')[0],
      passwordHash: '',
      emailVerified: input.emailVerified,
      emailVerifyTokenHash: null,
      role: 'USER',
      accountStatus: 'ACTIVE',
      authProvider: 'google',
      googleSub: input.sub,
      createdAtUtc: utc,
      updatedAtUtc: utc,
    };
    this.db.users.push(user);
    this.db.profiles.push({
      userId: id,
      displayName: user.fullName,
      preferredTimeframe: 'M15',
      timezone: 'Africa/Algiers',
      updatedAtUtc: utc,
    });
    this.db.subscriptions.push({
      id: `sub_${crypto.randomUUID()}`,
      userId: id,
      status: 'FREE',
      entitlementType: 'free',
      planName: 'NOVEXIA AD-FREE',
      priceUsd: AD_FREE_PRICE_USD,
      adsEnabled: true,
      purchasedAtMs: null,
      purchasedAtUtc: null,
      paymentId: null,
      network: null,
      txId: null,
      amountPaidUsdt: null,
      startAtMs: null,
      startAtUtc: null,
      expiresAtMs: null,
      expiresAtUtc: null,
      lastRenewedAtUtc: null,
      adminNote: '',
      updatedAtUtc: utc,
    });
    this.persist();
    return user;
  }

  verifyCredentials(email: string, password: string): { user: StoredUser } | { error: 'INVALID_CREDENTIALS' | 'SUSPENDED' } {
    const user = this.findUserByEmail(email);
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return { error: 'INVALID_CREDENTIALS' };
    }
    if (user.accountStatus === 'SUSPENDED') {
      return { error: 'SUSPENDED' };
    }
    return { user };
  }

  verifyEmailByToken(token: string): PublicUserDto | null {
    const hash = sha256(token.trim());
    const user = this.db.users.find((u) => u.emailVerifyTokenHash === hash);
    if (!user) return null;
    user.emailVerified = true;
    user.emailVerifyTokenHash = null;
    user.updatedAtUtc = nowUtc();
    this.persist();
    return this.toPublicUser(user);
  }

  createPasswordResetToken(email: string, nowMs = Date.now()): { token: string; user: PublicUserDto } | null {
    const user = this.findUserByEmail(email);
    if (!user || user.accountStatus === 'SUSPENDED') return null;
    const token = generateOpaqueToken(24);
    this.db.passwordResetTokens.push({
      id: `rst_${crypto.randomUUID()}`,
      userId: user.id,
      tokenHash: sha256(token),
      expiresAtMs: nowMs + RESET_TOKEN_EXPIRY_MS,
      usedAtUtc: null,
      createdAtUtc: nowUtc(nowMs),
    });
    this.persist();
    return { token, user: this.toPublicUser(user) };
  }

  consumePasswordResetToken(token: string, newPassword: string, nowMs = Date.now()): { ok: true; user: PublicUserDto } | { error: 'INVALID_OR_EXPIRED' } {
    const hash = sha256(token.trim());
    const entry = this.db.passwordResetTokens.find((t) => t.tokenHash === hash);
    if (!entry || entry.usedAtUtc !== null || entry.expiresAtMs <= nowMs) {
      return { error: 'INVALID_OR_EXPIRED' };
    }
    const user = this.findUserById(entry.userId);
    if (!user) return { error: 'INVALID_OR_EXPIRED' };
    entry.usedAtUtc = nowUtc(nowMs);
    user.passwordHash = hashPassword(newPassword);
    user.updatedAtUtc = nowUtc(nowMs);
    // Revoke existing sessions after password change
    this.db.sessions = this.db.sessions.filter((s) => s.userId !== user.id);
    this.pushNotification(
      user.id,
      'SECURITY',
      'Mot de passe modifié',
      'Votre mot de passe a été réinitialisé avec succès. Toutes les sessions précédentes ont été déconnectées.',
      nowMs,
    );
    this.persist();
    return { ok: true, user: this.toPublicUser(user) };
  }

  // ── Sessions ─────────────────────────────────────────────────────
  createSession(userId: string, userAgent: string, nowMs = Date.now()): string {
    const token = generateOpaqueToken(32);
    this.db.sessions.push({
      tokenHash: sha256(token),
      userId,
      expiresAtMs: nowMs + SESSION_TTL_MS,
      createdAtUtc: nowUtc(nowMs),
      userAgent: userAgent.slice(0, 180),
    });
    // Prune expired sessions
    this.db.sessions = this.db.sessions.filter((s) => s.expiresAtMs > nowMs);
    this.persist();
    return token;
  }

  resolveSession(token: string, nowMs = Date.now()): StoredUser | null {
    if (!token) return null;
    const hash = sha256(token);
    const session = this.db.sessions.find((s) => s.tokenHash === hash);
    if (!session || session.expiresAtMs <= nowMs) return null;
    const user = this.findUserById(session.userId);
    if (!user || user.accountStatus === 'SUSPENDED') return null;
    return user;
  }

  revokeSession(token: string): void {
    const hash = sha256(token);
    this.db.sessions = this.db.sessions.filter((s) => s.tokenHash !== hash);
    this.persist();
  }

  // ── Profiles ─────────────────────────────────────────────────────
  hasProfile(userId: string): boolean {
    return this.db.profiles.some((x) => x.userId === userId);
  }

  getProfile(userId: string): ProfileDto {
    let p = this.db.profiles.find((x) => x.userId === userId);
    if (!p) {
      const u = this.findUserById(userId);
      p = {
        userId,
        displayName: u?.fullName ?? 'Membre NOVEXIA',
        preferredTimeframe: 'M15',
        timezone: 'Africa/Algiers',
        updatedAtUtc: nowUtc(),
      };
      if (u) {
        this.db.profiles.push(p);
        this.persist();
      }
    }
    return p;
  }

  updateProfile(userId: string, patch: Partial<Pick<ProfileDto, 'displayName' | 'preferredTimeframe' | 'timezone'>>): ProfileDto {
    const p = this.getProfile(userId);
    if (patch.displayName) p.displayName = patch.displayName.trim().slice(0, 120);
    if (patch.preferredTimeframe) p.preferredTimeframe = patch.preferredTimeframe;
    if (patch.timezone) p.timezone = patch.timezone.trim().slice(0, 64);
    p.updatedAtUtc = nowUtc();
    const u = this.findUserById(userId);
    if (u && patch.displayName) {
      u.fullName = p.displayName;
      u.updatedAtUtc = p.updatedAtUtc;
    }
    this.persist();
    return p;
  }

  // ── Subscriptions & 30-Day PREMIUM Entitlement (25 USDT) ────────
  getSubscription(userId: string, nowMs = Date.now()): SubscriptionDto {
    let sub = this.db.subscriptions.find((s) => s.userId === userId);
    if (!sub) {
      sub = {
        id: `sub_${crypto.randomUUID()}`,
        userId,
        status: 'FREE',
        entitlementType: 'free',
        planName: 'NOVEXIA GOLD IA PREMIUM',
        priceUsd: PREMIUM_PRICE_USD,
        adsEnabled: true,
        purchasedAtMs: null,
        purchasedAtUtc: null,
        paymentId: null,
        network: null,
        txId: null,
        amountPaidUsdt: null,
        startAtMs: null,
        startAtUtc: null,
        expiresAtMs: null,
        expiresAtUtc: null,
        lastRenewedAtUtc: null,
        adminNote: '',
        updatedAtUtc: nowUtc(nowMs),
      };
      this.db.subscriptions.push(sub);
      this.persist();
    }
    return this.toSubscriptionDto(sub, nowMs);
  }

  hasAdFreeLifetime(userId: string, nowMs = Date.now()): boolean {
    const user = this.findUserById(userId);
    if (!user || user.accountStatus === 'SUSPENDED') return false;
    return this.getSubscription(userId, nowMs).isAdFreeLifetime;
  }

  hasActivePremium(userId: string, nowMs = Date.now()): boolean {
    const user = this.findUserById(userId);
    if (!user || user.accountStatus === 'SUSPENDED') return false;
    if (user.role === 'ADMIN') return true;
    return this.getSubscription(userId, nowMs).isPremiumActive;
  }

  private activatePremiumSubscriptionInternal(
    userId: string,
    meta: {
      paymentId?: string | null;
      network?: UsdtNetwork | null;
      txId?: string | null;
      amountPaidUsdt?: number;
      durationMs?: number;
      note?: string;
    },
    nowMs: number,
  ): StoredSubscription {
    let sub = this.db.subscriptions.find((s) => s.userId === userId);
    if (!sub) {
      this.getSubscription(userId, nowMs);
      sub = this.db.subscriptions.find((s) => s.userId === userId)!;
    }
    const utc = nowUtc(nowMs);
    const duration = meta.durationMs ?? SUBSCRIPTION_DURATION_MS;
    const isCurrentlyActive =
      (sub.status === 'ACTIVE' || sub.status === 'PREMIUM') &&
      sub.expiresAtMs !== null &&
      sub.expiresAtMs > nowMs;
    const baseMs = isCurrentlyActive ? sub.expiresAtMs! : nowMs;
    const startMs = isCurrentlyActive && sub.startAtMs !== null ? sub.startAtMs : nowMs;
    const expiryMs = baseMs + duration;

    sub.status = 'PREMIUM';
    sub.entitlementType = 'premium';
    sub.planName = 'NOVEXIA GOLD IA PREMIUM';
    sub.priceUsd = PREMIUM_PRICE_USD;
    sub.adsEnabled = false;
    sub.purchasedAtMs = nowMs;
    sub.purchasedAtUtc = utc;
    sub.paymentId = meta.paymentId ?? sub.paymentId ?? null;
    sub.network = meta.network ?? sub.network ?? null;
    sub.txId = meta.txId ?? sub.txId ?? null;
    sub.amountPaidUsdt = meta.amountPaidUsdt ?? PREMIUM_PRICE_USD;
    sub.startAtMs = startMs;
    sub.startAtUtc = nowUtc(startMs);
    sub.expiresAtMs = expiryMs;
    sub.expiresAtUtc = nowUtc(expiryMs);
    sub.lastRenewedAtUtc = utc;
    if (meta.note !== undefined) sub.adminNote = meta.note;
    sub.updatedAtUtc = utc;
    return sub;
  }

  private activateAdFreeLifetimeInternal(
    userId: string,
    meta: {
      paymentId?: string | null;
      network?: UsdtNetwork | null;
      txId?: string | null;
      amountPaidUsdt?: number;
      note?: string;
    },
    nowMs: number,
  ): StoredSubscription {
    // Redirected to 30-day PREMIUM subscription for all new activations;
    // existing historical lifetime accounts remain intact via toSubscriptionDto.
    return this.activatePremiumSubscriptionInternal(userId, meta, nowMs);
  }

  private activateOrExtendSubscriptionInternal(userId: string, durationMs: number, nowMs: number, note?: string): StoredSubscription {
    // Legacy helper preserved for backwards-compatible admin actions only
    let sub = this.db.subscriptions.find((s) => s.userId === userId);
    if (!sub) {
      this.getSubscription(userId, nowMs);
      sub = this.db.subscriptions.find((s) => s.userId === userId)!;
    }
    const baseMs =
      sub.status === 'ACTIVE' && sub.expiresAtMs !== null && sub.expiresAtMs > nowMs
        ? sub.expiresAtMs
        : nowMs;
    const newStartMs = sub.status === 'ACTIVE' && sub.startAtMs !== null && sub.expiresAtMs !== null && sub.expiresAtMs > nowMs
      ? sub.startAtMs
      : nowMs;
    const newExpiryMs = baseMs + durationMs;

    sub.status = 'ACTIVE';
    sub.entitlementType = 'legacy_subscription';
    sub.startAtMs = newStartMs;
    sub.startAtUtc = nowUtc(newStartMs);
    sub.expiresAtMs = newExpiryMs;
    sub.expiresAtUtc = nowUtc(newExpiryMs);
    sub.lastRenewedAtUtc = nowUtc(nowMs);
    if (note !== undefined) sub.adminNote = note;
    sub.updatedAtUtc = nowUtc(nowMs);
    return sub;
  }

  // ── Wallets ──────────────────────────────────────────────────────
  getWallets(): WalletSettingDto[] {
    this.syncEnvWalletDefaults();
    return this.db.walletSettings.map((w) => ({ ...w }));
  }

  getWallet(network: UsdtNetwork): WalletSettingDto {
    this.syncEnvWalletDefaults();
    return { ...this.db.walletSettings.find((w) => w.network === network)! };
  }

  updateWallet(
    network: UsdtNetwork,
    patch: { address?: string; enabled?: boolean; minConfirmations?: number },
    admin: PublicUserDto,
  ): WalletSettingDto {
    const wallet = this.db.walletSettings.find((w) => w.network === network)!;
    const before = JSON.stringify({ address: wallet.address, enabled: wallet.enabled, minConfirmations: wallet.minConfirmations });
    if (patch.address !== undefined) {
      wallet.address = patch.address.trim();
      wallet.configured = wallet.address.length > 0;
      if (!wallet.configured) wallet.enabled = false;
    }
    if (patch.enabled !== undefined) {
      wallet.enabled = patch.enabled && wallet.configured;
    }
    if (patch.minConfirmations !== undefined) {
      wallet.minConfirmations = Math.max(1, Math.min(200, Math.round(patch.minConfirmations)));
    }
    wallet.updatedBy = admin.email;
    wallet.updatedAtUtc = nowUtc();
    const after = JSON.stringify({ address: wallet.address, enabled: wallet.enabled, minConfirmations: wallet.minConfirmations });
    this.logAdminAction(admin, 'WALLET_UPDATED', 'wallet_settings', network, before, after);
    this.persist();
    return { ...wallet };
  }

  getExtraWallets(): ExtraCryptoWalletDto[] {
    if (!Array.isArray(this.db.extraCryptoWallets) || this.db.extraCryptoWallets.length === 0) {
      this.db.extraCryptoWallets = defaultExtraWallets();
    }
    return this.db.extraCryptoWallets.map((w) => ({ ...w, publicCheckoutAllowed: false as const }));
  }

  updateExtraWallet(
    asset: ExtraCryptoAsset,
    patch: { address?: string; enabled?: boolean },
    admin: PublicUserDto,
  ): ExtraCryptoWalletDto {
    if (!Array.isArray(this.db.extraCryptoWallets) || this.db.extraCryptoWallets.length === 0) {
      this.db.extraCryptoWallets = defaultExtraWallets();
    }
    const wallet = this.db.extraCryptoWallets.find((w) => w.asset === asset)!;
    const before = JSON.stringify({ address: wallet.address, enabled: wallet.enabled });
    if (patch.address !== undefined) {
      wallet.address = patch.address.trim();
      wallet.configured = wallet.address.length > 0;
      if (!wallet.configured) wallet.enabled = false;
    }
    if (patch.enabled !== undefined) {
      wallet.enabled = patch.enabled && wallet.configured;
    }
    wallet.publicCheckoutAllowed = false;
    wallet.updatedBy = admin.email;
    wallet.updatedAtUtc = nowUtc();
    const after = JSON.stringify({ address: wallet.address, enabled: wallet.enabled });
    this.logAdminAction(admin, 'EXTRA_WALLET_UPDATED', 'extra_crypto_wallets', asset, before, after);
    this.persist();
    return { ...wallet };
  }

  // ── Payments (Transactional & Idempotent) ────────────────────────
  createInvoice(userId: string, network: UsdtNetwork, nowMs = Date.now()): { invoice: PaymentInvoiceDto } | { error: 'NETWORK_UNAVAILABLE' } {
    const wallet = this.getWallet(network);
    if (!wallet.enabled || !wallet.configured || !wallet.address) {
      return { error: 'NETWORK_UNAVAILABLE' };
    }
    const meta = OFFICIAL_USDT_CONTRACTS[network];
    const inv: StoredInvoice = {
      id: `inv_${crypto.randomUUID()}`,
      userId,
      network,
      chainName: meta.chainName,
      tokenContract: meta.tokenContract,
      destinationAddress: wallet.address,
      expectedAmountUsdt: SUBSCRIPTION_PRICE_USD,
      status: 'PENDING',
      submittedTxHash: null,
      createdAtMs: nowMs,
      createdAtUtc: nowUtc(nowMs),
      expiresAtMs: nowMs + INVOICE_EXPIRY_MS,
      expiresAtUtc: nowUtc(nowMs + INVOICE_EXPIRY_MS),
      confirmedAtUtc: null,
      lastError: null,
    };
    this.db.paymentInvoices.unshift(inv);
    const sub = this.db.subscriptions.find((s) => s.userId === userId);
    if (sub && (sub.status === 'FREE' || sub.status === 'EXPIRED')) {
      sub.status = 'PENDING_PAYMENT';
      sub.updatedAtUtc = nowUtc(nowMs);
    }
    this.persist();
    return { invoice: this.toInvoiceDto(inv) };
  }

  listUserInvoices(userId: string): PaymentInvoiceDto[] {
    return this.db.paymentInvoices
      .filter((i) => i.userId === userId)
      .slice(0, 30)
      .map((i) => this.toInvoiceDto(i));
  }

  getInvoiceById(id: string): StoredInvoice | undefined {
    return this.db.paymentInvoices.find((i) => i.id === id);
  }

  isTxAlreadyUsed(network: UsdtNetwork, txHash: string): boolean {
    const key = `${network}:${txHash.toLowerCase()}`;
    return this.db.paymentTransactions.some((t) => t.uniqueKey === key && t.status === 'CONFIRMED');
  }

  recordPaymentVerification(input: {
    invoiceId: string;
    network: UsdtNetwork;
    txHash: string;
    fromAddress: string;
    toAddress: string;
    amountUsdt: number;
    confirmations: number;
    blockNumber: number | null;
    status: TxVerificationStatus;
    summary: string;
    nowMs?: number;
  }): {
    ok: boolean;
    invoice: PaymentInvoiceDto;
    subscription: SubscriptionDto;
    duplicate?: boolean;
  } {
    const nowMs = input.nowMs ?? Date.now();
    const inv = this.getInvoiceById(input.invoiceId);
    if (!inv) {
      throw new Error('Invoice not found');
    }
    const txLower = input.txHash.toLowerCase();
    const uniqueKey = `${input.network}:${txLower}`;

    // Idempotency: if this invoice is already confirmed with this exact txHash, return safely without granting extra 30 days
    if (inv.status === 'CONFIRMED' && inv.submittedTxHash?.toLowerCase() === txLower) {
      return {
        ok: true,
        invoice: this.toInvoiceDto(inv),
        subscription: this.getSubscription(inv.userId, nowMs),
      };
    }

    // Double-spend guard: reject any txHash already confirmed on this network
    if (this.isTxAlreadyUsed(input.network, txLower)) {
      inv.status = 'REJECTED';
      inv.lastError = 'Cette transaction a déjà été utilisée pour un autre paiement.';
      this.persist();
      return {
        ok: false,
        duplicate: true,
        invoice: this.toInvoiceDto(inv),
        subscription: this.getSubscription(inv.userId, nowMs),
      };
    }

    inv.submittedTxHash = txLower;
    const utc = nowUtc(nowMs);

    const txRecord: StoredTransaction = {
      id: `tx_${crypto.randomUUID()}`,
      invoiceId: inv.id,
      userId: inv.userId,
      network: input.network,
      txHash: txLower,
      uniqueKey,
      tokenContract: inv.tokenContract,
      fromAddress: input.fromAddress,
      toAddress: input.toAddress,
      amountUsdt: input.amountUsdt,
      confirmations: input.confirmations,
      blockNumber: input.blockNumber,
      status: input.status,
      summary: input.summary,
      verifiedAtUtc: utc,
    };
    this.db.paymentTransactions.unshift(txRecord);

    if (input.status === 'CONFIRMED') {
      inv.status = 'CONFIRMED';
      inv.confirmedAtUtc = utc;
      inv.lastError = null;
      const sub = this.activatePremiumSubscriptionInternal(
        inv.userId,
        {
          paymentId: inv.id,
          network: input.network,
          txId: txLower,
          amountPaidUsdt: input.amountUsdt,
          note: `NOVEXIA GOLD IA PREMIUM (30 days) verified on-chain (${input.network})`,
        },
        nowMs,
      );
      this.pushNotification(
        inv.userId,
        'PAYMENT_CONFIRMED',
        'USDT Payment Confirmed',
        `${input.amountUsdt.toFixed(2)} USDT (${input.network}) confirmed on-chain (${input.confirmations} confirmations).`,
        nowMs,
      );
      this.pushNotification(
        inv.userId,
        'SUBSCRIPTION_ACTIVATED',
        'NOVEXIA GOLD IA PREMIUM Activated',
        `Your 30-day PREMIUM subscription is now active until ${sub.expiresAtUtc?.slice(0, 10) ?? '—'}.`,
        nowMs,
      );
      this.persist();
      return {
        ok: true,
        invoice: this.toInvoiceDto(inv),
        subscription: this.toSubscriptionDto(sub, nowMs),
      };
    }

    if (input.status === 'UNDERPAID') {
      inv.status = 'UNDERPAID';
      inv.lastError = input.summary;
      const sub = this.db.subscriptions.find((s) => s.userId === inv.userId);
      if (sub && sub.status !== 'ACTIVE') sub.status = 'PAYMENT_REVIEW';
    } else if (input.status === 'PENDING_VERIFICATION') {
      inv.status = 'VERIFYING';
      inv.lastError = input.summary;
      this.pushNotification(
        inv.userId,
        'PAYMENT_RECEIVED',
        'Transaction en cours de vérification',
        input.summary,
        nowMs,
      );
    } else {
      inv.status = 'REJECTED';
      inv.lastError = input.summary;
    }

    this.persist();
    return {
      ok: false,
      invoice: this.toInvoiceDto(inv),
      subscription: this.getSubscription(inv.userId, nowMs),
    };
  }

  // ── Signal History ───────────────────────────────────────────────
  saveSignalSnapshot(userId: string, signal: Omit<SavedSignalDto, 'id' | 'userId'>): SavedSignalDto {
    const rec: SavedSignalDto = {
      id: `sig_${crypto.randomUUID()}`,
      userId,
      ...signal,
    };
    this.db.signalHistory.unshift(rec);
    if (this.db.signalHistory.length > 500) {
      this.db.signalHistory = this.db.signalHistory.slice(0, 500);
    }
    this.persist();
    return rec;
  }

  listUserSignals(userId: string, limit = 50): SavedSignalDto[] {
    return this.db.signalHistory.filter((s) => s.userId === userId).slice(0, limit);
  }

  // ── Admin Bootstrap & Operations ─────────────────────────────────
  hasAdminAccount(): boolean {
    return this.db.users.some((u) => u.role === 'ADMIN') || Boolean(this.db.bootstrapAdminHash);
  }

  getBootstrapAdminHash(): string | null {
    return this.db.bootstrapAdminHash;
  }

  claimFirstAdmin(input: { email: string; fullName: string; password: string }): { user: PublicUserDto } | { error: 'ALREADY_CLAIMED' } {
    if (this.hasAdminAccount()) {
      return { error: 'ALREADY_CLAIMED' };
    }
    const normEmail = normalizeEmail(input.email);
    const utc = nowUtc();
    const pwHash = hashPassword(input.password);
    this.db.bootstrapAdminHash = pwHash;

    let user = this.findUserByEmail(normEmail);
    if (user) {
      user.role = 'ADMIN';
      user.emailVerified = true;
      user.passwordHash = pwHash;
      user.accountStatus = 'ACTIVE';
      user.updatedAtUtc = utc;
    } else {
      const id = `adm_${crypto.randomUUID()}`;
      user = {
        id,
        email: normEmail,
        fullName: input.fullName.trim() || 'Administrateur NOVEXIA',
        passwordHash: pwHash,
        emailVerified: true,
        emailVerifyTokenHash: null,
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
        authProvider: 'email',
        googleSub: null,
        createdAtUtc: utc,
        updatedAtUtc: utc,
      };
      this.db.users.push(user);
      this.db.profiles.push({
        userId: id,
        displayName: user.fullName,
        preferredTimeframe: 'M15',
        timezone: 'Africa/Algiers',
        updatedAtUtc: utc,
      });
      this.db.subscriptions.push({
        id: `sub_${crypto.randomUUID()}`,
        userId: id,
        status: 'AD_FREE',
        entitlementType: 'lifetime',
        planName: 'Admin Access',
        priceUsd: 0,
        adsEnabled: false,
        purchasedAtMs: Date.now(),
        purchasedAtUtc: utc,
        paymentId: null,
        network: null,
        txId: null,
        amountPaidUsdt: 0,
        startAtMs: Date.now(),
        startAtUtc: utc,
        expiresAtMs: null,
        expiresAtUtc: null,
        lastRenewedAtUtc: utc,
        adminNote: 'Compte administrateur principal',
        updatedAtUtc: utc,
      });
    }

    this.db.adminUsers.push({ userId: user.id, grantedBy: 'first-run-claim', createdAtUtc: utc });
    this.logAdminAction(this.toPublicUser(user), 'ADMIN_CLAIMED', 'admin_users', user.id, 'none', user.email);
    this.persist();
    return { user: this.toPublicUser(user) };
  }

  grantOrEnsureEnvAdmin(email: string, passcode: string): StoredUser {
    const normEmail = normalizeEmail(email);
    let user = this.findUserByEmail(normEmail);
    const utc = nowUtc();
    if (!user) {
      const id = `adm_${crypto.randomUUID()}`;
      user = {
        id,
        email: normEmail,
        fullName: 'Administrateur NOVEXIA',
        passwordHash: hashPassword(passcode),
        emailVerified: true,
        emailVerifyTokenHash: null,
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
        authProvider: 'email',
        googleSub: null,
        createdAtUtc: utc,
        updatedAtUtc: utc,
      };
      this.db.users.push(user);
      this.db.profiles.push({
        userId: id,
        displayName: user.fullName,
        preferredTimeframe: 'M15',
        timezone: 'Africa/Algiers',
        updatedAtUtc: utc,
      });
    } else {
      // Un compte créé avant la configuration admin ne doit pas hériter du rôle avec son mot de passe.
      if (user.role !== 'ADMIN') {
        user.passwordHash = hashPassword(passcode);
        this.db.sessions = this.db.sessions.filter((s) => s.userId !== user!.id);
      }
      user.role = 'ADMIN';
      user.accountStatus = 'ACTIVE';
    }
    if (!this.db.adminUsers.some((a) => a.userId === user!.id)) {
      this.db.adminUsers.push({ userId: user.id, grantedBy: 'env', createdAtUtc: utc });
    }
    this.persist();
    return user;
  }

  logAdminAction(
    admin: PublicUserDto,
    action: string,
    targetType: string,
    targetId: string,
    beforeValue: string,
    afterValue: string,
  ): void {
    this.db.adminAuditLogs.unshift({
      id: `aud_${crypto.randomUUID()}`,
      adminUserId: admin.id,
      adminEmail: admin.email,
      action,
      targetType,
      targetId,
      beforeValue: beforeValue.slice(0, 500),
      afterValue: afterValue.slice(0, 500),
      createdAtUtc: nowUtc(),
    });
    if (this.db.adminAuditLogs.length > 1000) {
      this.db.adminAuditLogs = this.db.adminAuditLogs.slice(0, 1000);
    }
  }

  adminListUsers(search = ''): Array<{ user: PublicUserDto; subscription: SubscriptionDto }> {
    const q = search.trim().toLowerCase();
    return this.db.users
      .filter((u) => !q || u.email.toLowerCase().includes(q) || u.fullName.toLowerCase().includes(q))
      .map((u) => ({
        user: this.toPublicUser(u),
        subscription: this.getSubscription(u.id),
      }));
  }

  private toClientAdsStatusDto(user: StoredUser, nowMs = Date.now()): AdminClientAdsStatusDto {
    const sub = this.getSubscription(user.id, nowMs);
    const adminAdsDisabled = Boolean(sub.adminAdsDisabled);
    const isPremium = Boolean(sub.isPremiumActive);
    const adsEnabled = !isPremium && !adminAdsDisabled;
    return {
      userId: user.id,
      username: user.fullName,
      email: user.email,
      accountStatus: user.accountStatus,
      adStatus: adsEnabled ? 'ADS_ACTIVE' : 'ADS_DISABLED',
      adminAdsDisabled,
      isAdFreeLifetime: Boolean(sub.isAdFreeLifetime),
      adsEnabled,
      lastModifiedUtc: sub.adminAdsDisabledAtUtc ?? sub.updatedAtUtc ?? null,
      modifiedByEmail: sub.adminAdsDisabledBy ?? null,
      modifiedById: sub.adminAdsDisabledById ?? null,
    };
  }

  listClientsForAdsManagement(search = '', nowMs = Date.now()): AdminClientAdsStatusDto[] {
    const q = search.trim().toLowerCase();
    return this.db.users
      .filter((u) => u.role === 'USER')
      .filter((u) => !q || u.email.toLowerCase().includes(q) || u.fullName.toLowerCase().includes(q))
      .map((u) => this.toClientAdsStatusDto(u, nowMs))
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  setClientAdsDisabled(
    admin: PublicUserDto,
    targetUserId: string,
    disabled: boolean,
    nowMs = Date.now(),
  ): AdminClientAdsStatusDto | null {
    const target = this.findUserById(targetUserId);
    if (!target || target.role !== 'USER') return null;

    this.getSubscription(targetUserId, nowMs);
    const sub = this.db.subscriptions.find((s) => s.userId === targetUserId)!;
    const subDto = this.toSubscriptionDto(sub, nowMs);
    const isAdFreeLifetime = subDto.isAdFreeLifetime;
    const isPremium = subDto.isPremiumActive;
    const utc = nowUtc(nowMs);

    const before = JSON.stringify({
      adminAdsDisabled: Boolean(sub.adminAdsDisabled),
      adsEnabled: !isPremium && !Boolean(sub.adminAdsDisabled),
      isAdFreeLifetime,
      modifiedBy: sub.adminAdsDisabledByEmail ?? null,
    });

    // Strictly separate from paid subscription state (never mutate status/txId/expiry)
    sub.adminAdsDisabled = disabled;
    sub.adminAdsDisabledAtUtc = utc;
    sub.adminAdsDisabledById = admin.id;
    sub.adminAdsDisabledByEmail = admin.email;
    sub.adsEnabled = !isPremium && !disabled;
    sub.updatedAtUtc = utc;

    const after = JSON.stringify({
      adminAdsDisabled: disabled,
      adsEnabled: sub.adsEnabled,
      isAdFreeLifetime,
      modifiedBy: admin.email,
    });

    this.logAdminAction(
      admin,
      disabled ? 'CLIENT_ADS_DISABLED' : 'CLIENT_ADS_RESTORED',
      'client_ads',
      targetUserId,
      before,
      after,
    );

    this.pushNotification(
      targetUserId,
      'ADS_STATUS_UPDATED',
      disabled ? 'Advertising disabled' : 'Advertising restored',
      disabled
        ? 'An administrator has disabled all advertisements on your account. You now have an ad-free experience.'
        : 'An administrator has restored standard advertisements on your account.',
      nowMs,
    );

    this.persist();
    return this.toClientAdsStatusDto(target, nowMs);
  }

  adminSetUserAccountStatus(
    admin: PublicUserDto,
    targetUserId: string,
    status: AccountStatus,
  ): PublicUserDto | null {
    const target = this.findUserById(targetUserId);
    if (!target) return null;
    const before = target.accountStatus;
    target.accountStatus = status;
    target.updatedAtUtc = nowUtc();
    if (status === 'SUSPENDED') {
      this.db.sessions = this.db.sessions.filter((s) => s.userId !== targetUserId);
      const sub = this.db.subscriptions.find((s) => s.userId === targetUserId);
      if (sub) {
        sub.status = 'SUSPENDED';
        sub.updatedAtUtc = nowUtc();
      }
    }
    this.logAdminAction(admin, status === 'SUSPENDED' ? 'USER_SUSPENDED' : 'USER_REACTIVATED', 'users', targetUserId, before, status);
    this.persist();
    return this.toPublicUser(target);
  }

  adminUpdateSubscription(
    admin: PublicUserDto,
    targetUserId: string,
    patch: {
      action: 'GRANT_AD_FREE' | 'REVOKE_AD_FREE' | 'ACTIVATE' | 'EXTEND_DAYS' | 'SET_DATES' | 'SUSPEND' | 'REVOKE';
      days?: number;
      startAtIso?: string;
      expiresAtIso?: string;
      note?: string;
    },
    nowMs = Date.now(),
  ): SubscriptionDto | null {
    const target = this.findUserById(targetUserId);
    if (!target) return null;
    this.getSubscription(targetUserId, nowMs);
    const sub = this.db.subscriptions.find((s) => s.userId === targetUserId)!;
    const before = JSON.stringify({
      status: sub.status,
      entitlementType: sub.entitlementType,
      adsEnabled: sub.adsEnabled,
      startAtUtc: sub.startAtUtc,
      expiresAtUtc: sub.expiresAtUtc,
      adminNote: sub.adminNote,
    });

    if (patch.action === 'GRANT_AD_FREE') {
      const subUpdated = this.activatePremiumSubscriptionInternal(
        targetUserId,
        {
          paymentId: sub.paymentId ?? `adm_grant_${crypto.randomUUID()}`,
          network: sub.network,
          txId: sub.txId,
          amountPaidUsdt: sub.amountPaidUsdt ?? PREMIUM_PRICE_USD,
          durationMs: (patch.days ? Math.max(1, Math.min(3650, patch.days)) : 30) * 24 * 60 * 60 * 1000,
          note: patch.note || `PREMIUM granted by ${admin.email}`,
        },
        nowMs,
      );
      this.pushNotification(
        targetUserId,
        'SUBSCRIPTION_ACTIVATED',
        'NOVEXIA GOLD IA PREMIUM Activated',
        `Your PREMIUM subscription was granted by admin until ${subUpdated.expiresAtUtc?.slice(0, 10) ?? '—'}.`,
        nowMs,
      );
    } else if (patch.action === 'REVOKE_AD_FREE') {
      sub.status = 'FREE';
      sub.entitlementType = 'free';
      sub.adsEnabled = !Boolean(sub.adminAdsDisabled);
      sub.expiresAtMs = null;
      sub.expiresAtUtc = null;
      if (patch.note !== undefined) sub.adminNote = patch.note;
      sub.updatedAtUtc = nowUtc(nowMs);
    } else if (patch.action === 'ACTIVATE') {
      const days = Math.max(1, Math.min(3650, patch.days ?? 30));
      this.activateOrExtendSubscriptionInternal(targetUserId, days * 24 * 60 * 60 * 1000, nowMs, patch.note);
    } else if (patch.action === 'EXTEND_DAYS') {
      const days = Math.max(1, Math.min(3650, patch.days ?? 30));
      this.activateOrExtendSubscriptionInternal(targetUserId, days * 24 * 60 * 60 * 1000, nowMs, patch.note);
    } else if (patch.action === 'SET_DATES') {
      const startMs = patch.startAtIso ? Date.parse(patch.startAtIso) : sub.startAtMs ?? nowMs;
      const expMs = patch.expiresAtIso ? Date.parse(patch.expiresAtIso) : sub.expiresAtMs ?? nowMs + SUBSCRIPTION_DURATION_MS;
      if (Number.isFinite(startMs) && Number.isFinite(expMs)) {
        sub.startAtMs = startMs;
        sub.startAtUtc = nowUtc(startMs);
        sub.expiresAtMs = expMs;
        sub.expiresAtUtc = nowUtc(expMs);
        sub.status = expMs > nowMs ? 'ACTIVE' : 'EXPIRED';
      }
      if (patch.note !== undefined) sub.adminNote = patch.note;
      sub.updatedAtUtc = nowUtc(nowMs);
    } else if (patch.action === 'SUSPEND') {
      sub.status = 'SUSPENDED';
      if (patch.note !== undefined) sub.adminNote = patch.note;
      sub.updatedAtUtc = nowUtc(nowMs);
    } else if (patch.action === 'REVOKE') {
      sub.status = 'FREE';
      sub.entitlementType = 'free';
      sub.adsEnabled = !Boolean(sub.adminAdsDisabled);
      sub.expiresAtMs = null;
      sub.expiresAtUtc = null;
      if (patch.note !== undefined) sub.adminNote = patch.note;
      sub.updatedAtUtc = nowUtc(nowMs);
    }

    const after = JSON.stringify({
      status: sub.status,
      entitlementType: sub.entitlementType,
      adsEnabled: sub.adsEnabled,
      startAtUtc: sub.startAtUtc,
      expiresAtUtc: sub.expiresAtUtc,
      adminNote: sub.adminNote,
    });
    this.logAdminAction(admin, `SUB_${patch.action}`, 'subscriptions', targetUserId, before, after);
    this.persist();
    return this.toSubscriptionDto(sub, nowMs);
  }

  adminReviewPayment(
    admin: PublicUserDto,
    invoiceId: string,
    decision: 'CONFIRM' | 'REJECT',
    note = '',
    nowMs = Date.now(),
  ): { invoice: PaymentInvoiceDto; subscription: SubscriptionDto } | null {
    const inv = this.getInvoiceById(invoiceId);
    if (!inv) return null;
    const before = JSON.stringify({ status: inv.status, lastError: inv.lastError });
    if (decision === 'CONFIRM' && inv.status !== 'CONFIRMED') {
      inv.status = 'CONFIRMED';
      inv.confirmedAtUtc = nowUtc(nowMs);
      inv.lastError = null;
      const subUpdated = this.activatePremiumSubscriptionInternal(
        inv.userId,
        {
          paymentId: inv.id,
          network: inv.network,
          txId: inv.submittedTxHash,
          amountPaidUsdt: inv.expectedAmountUsdt,
          note: note || `Confirmed manually by admin (${admin.email})`,
        },
        nowMs,
      );
      this.pushNotification(
        inv.userId,
        'PAYMENT_CONFIRMED',
        'Payment Confirmed by Admin',
        `Your ${inv.expectedAmountUsdt.toFixed(2)} USDT (${inv.network}) payment was validated. NOVEXIA GOLD IA PREMIUM is active until ${subUpdated.expiresAtUtc?.slice(0, 10) ?? '—'}.`,
        nowMs,
      );
    } else if (decision === 'REJECT' && inv.status !== 'CONFIRMED') {
      inv.status = 'REJECTED';
      inv.lastError = note || 'Refusé après vérification administrative.';
    }
    const after = JSON.stringify({ status: inv.status, lastError: inv.lastError });
    this.logAdminAction(admin, `PAYMENT_${decision}`, 'payment_invoices', invoiceId, before, after);
    this.persist();
    return {
      invoice: this.toInvoiceDto(inv),
      subscription: this.getSubscription(inv.userId, nowMs),
    };
  }

  adminListPayments(): { invoices: PaymentInvoiceDto[]; transactions: PaymentTransactionDto[] } {
    return {
      invoices: this.db.paymentInvoices.slice(0, 200).map((i) => this.toInvoiceDto(i)),
      transactions: this.db.paymentTransactions.slice(0, 200).map((t) => {
        const user = this.db.users.find((u) => u.id === t.userId);
        return {
          id: t.id,
          invoiceId: t.invoiceId,
          userId: t.userId,
          userEmail: user?.email,
          network: t.network,
          txHash: t.txHash,
          tokenContract: t.tokenContract,
          fromAddress: t.fromAddress,
          toAddress: t.toAddress,
          amountUsdt: t.amountUsdt,
          confirmations: t.confirmations,
          blockNumber: t.blockNumber,
          status: t.status,
          summary: t.summary,
          verifiedAtUtc: t.verifiedAtUtc,
        };
      }),
    };
  }

  adminGetStats(nowMs = Date.now()): {
    totalClients: number;
    freeClients: number;
    adFreeClients: number;
    premiumClients: number;
    legacyActiveSubscriptions: number;
    activePremium: number;
    expiredSubscriptions: number;
    totalPaymentRequests: number;
    pendingPayments: number;
    approvedPayments: number;
    rejectedPayments: number;
    confirmedPayments: number;
    totalAdFreeRevenueUsdt: number;
    totalPremiumRevenueUsdt: number;
    totalRevenueUsdt: number;
    revenueHistory: Array<{ dateUtc: string; network: UsdtNetwork; amountUsdt: number; userEmail: string; txHash: string | null }>;
  } {
    const clients = this.db.users.filter((u) => u.role === 'USER');
    let adFreeClients = 0;
    let premiumClients = 0;
    let freeClients = 0;
    let legacyActiveSubscriptions = 0;
    let expiredSubscriptions = 0;
    for (const u of clients) {
      const s = this.getSubscription(u.id, nowMs);
      if (s.isAdFreeLifetime) {
        adFreeClients += 1;
        premiumClients += 1;
      } else if (s.isPremiumActive) {
        premiumClients += 1;
        if (s.entitlementType === 'legacy_subscription') legacyActiveSubscriptions += 1;
      } else {
        freeClients += 1;
        if (s.status === 'EXPIRED') expiredSubscriptions += 1;
      }
    }
    const pendingInvoices = this.db.paymentInvoices.filter(
      (i) => i.status === 'PENDING' || i.status === 'VERIFYING' || i.status === 'PAYMENT_REVIEW',
    ).length;
    const pendingManual = this.getPendingManualRequestCount();
    const pendingPayments = pendingInvoices + pendingManual;

    const approvedManual = this.db.manualPaymentRequests.filter((r) => r.status === 'APPROVED');
    const rejectedManual = this.db.manualPaymentRequests.filter((r) => r.status === 'REJECTED');
    const confirmedInvoices = this.db.paymentInvoices.filter((i) => i.status === 'CONFIRMED');
    const rejectedInvoices = this.db.paymentInvoices.filter((i) => i.status === 'REJECTED');

    const totalPaymentRequests = this.db.manualPaymentRequests.length + this.db.paymentInvoices.length;
    const approvedPayments = approvedManual.length + confirmedInvoices.length;
    const rejectedPayments = rejectedManual.length + rejectedInvoices.length;

    const revManual = approvedManual.reduce((acc, r) => acc + (r.chainAmountUsdt ?? r.amountUsdt), 0);
    const revInvoices = confirmedInvoices.reduce((acc, i) => acc + i.expectedAmountUsdt, 0);
    const totalPremiumRevenueUsdt = Math.round((revManual + revInvoices) * 100) / 100;
    const totalAdFreeRevenueUsdt = totalPremiumRevenueUsdt;

    const manualHistory = approvedManual.map((r) => ({
      dateUtc: r.reviewedAtUtc ?? r.createdAtUtc,
      network: r.network,
      amountUsdt: r.amountUsdt,
      userEmail: r.userEmail,
      txHash: r.txId,
    }));
    const invoiceHistory = confirmedInvoices.map((i) => ({
      dateUtc: i.confirmedAtUtc ?? i.createdAtUtc,
      network: i.network,
      amountUsdt: i.expectedAmountUsdt,
      userEmail: this.db.users.find((u) => u.id === i.userId)?.email ?? '—',
      txHash: i.submittedTxHash,
    }));
    const revenueHistory = [...manualHistory, ...invoiceHistory]
      .sort((a, b) => (a.dateUtc < b.dateUtc ? 1 : -1))
      .slice(0, 50);

    return {
      totalClients: clients.length,
      freeClients,
      adFreeClients,
      premiumClients,
      legacyActiveSubscriptions,
      activePremium: premiumClients,
      expiredSubscriptions,
      totalPaymentRequests,
      pendingPayments,
      approvedPayments,
      rejectedPayments,
      confirmedPayments: approvedPayments,
      totalAdFreeRevenueUsdt,
      totalPremiumRevenueUsdt,
      totalRevenueUsdt: totalPremiumRevenueUsdt,
      revenueHistory,
    };
  }

  adminListAuditLogs(limit = 100): AdminAuditLogDto[] {
    return this.db.adminAuditLogs.slice(0, limit);
  }

  // ── Official Site & Android APK Distribution ────────────────────
  getAppSettings(): AppDistributionSettingsDto {
    const s = this.db.appSettings ?? defaultAppSettings();
    return { ...s };
  }

  getUploadedApkPath(): string | null {
    const s = this.db.appSettings;
    if (!s || s.apkSource !== 'uploaded' || !s.apkUploadedFileName) return null;
    const safe = sanitizeApkFilename(s.apkUploadedFileName);
    return path.join(RELEASES_DIR, safe);
  }

  getUploadedApkBuffer(): { buffer: Buffer; fileName: string; sha256: string } | null {
    const s = this.db.appSettings;
    if (!s || s.apkSource !== 'uploaded' || !s.apkUploadedFileName) return null;
    const fileName = sanitizeApkFilename(s.apkOfficialFileName || s.apkUploadedFileName);
    if (this.diskDisabled) {
      if (!this.memUploadedApk) return null;
      return {
        buffer: this.memUploadedApk,
        fileName,
        sha256: computeSha256Hex(this.memUploadedApk),
      };
    }
    const full = this.getUploadedApkPath();
    if (!full || !fs.existsSync(full)) return null;
    try {
      const buf = fs.readFileSync(full);
      if (buf.length === 0) return null;
      return { buffer: buf, fileName, sha256: computeSha256Hex(buf) };
    } catch {
      return null;
    }
  }

  private uploadedFileActuallyExists(): boolean {
    const s = this.db.appSettings;
    if (!s || s.apkSource !== 'uploaded' || !s.apkUploadedFileName) return false;
    if (this.diskDisabled) {
      return this.memUploadedApk !== null && this.memUploadedApk.length > 0;
    }
    const full = this.getUploadedApkPath();
    if (!full) return false;
    try {
      return fs.existsSync(full) && fs.statSync(full).size > 0;
    } catch {
      return false;
    }
  }

  getPublicAppDistribution(): PublicAppDistributionDto {
    const s = this.db.appSettings ?? defaultAppSettings();
    const officialSiteConfigured = Boolean(s.officialSiteUrl && s.officialSiteUrl.startsWith('https://'));

    let apkVerified = s.apkVerified;
    let apkDownloadUrl = '';
    let statusMessage = '';

    if (s.apkSource === 'uploaded') {
      const exists = this.uploadedFileActuallyExists();
      if (!exists) {
        apkVerified = false;
        statusMessage = 'Fichier APK introuvable sur le serveur. Veuillez republier une version officielle.';
      } else if (!s.apkEnabled) {
        statusMessage = 'Téléchargement temporairement désactivé par l’administrateur.';
      } else if (!s.apkVerified) {
        statusMessage = s.apkVerificationNote || 'Fichier APK en attente de validation.';
      } else {
        apkDownloadUrl = '/api/saas/app/download';
        statusMessage = 'Application officielle Android vérifiée et prête au téléchargement.';
      }
    } else if (s.apkSource === 'external' && s.apkUrl.startsWith('https://')) {
      if (!s.apkEnabled) {
        statusMessage = 'Téléchargement temporairement désactivé par l’administrateur.';
      } else if (!s.apkVerified) {
        statusMessage = s.apkVerificationNote || 'Fichier APK externe non vérifié. Cliquez sur Vérifier dans le panneau Admin.';
      } else {
        apkDownloadUrl = s.apkUrl;
        statusMessage = 'Lien HTTPS officiel vérifié et prêt au téléchargement.';
      }
    } else {
      apkVerified = false;
      statusMessage = s.apkEnabled
        ? 'Aucun fichier APK officiel n’a encore été publié par l’administrateur.'
        : 'APK officiel en attente de publication par l’administrateur.';
    }

    return {
      officialSiteUrl: officialSiteConfigured ? s.officialSiteUrl : '',
      officialSiteConfigured,
      apkAvailable: Boolean(s.apkEnabled && apkVerified && apkDownloadUrl),
      apkEnabled: s.apkEnabled,
      apkVerified,
      apkDownloadUrl,
      apkOfficialFileName: s.apkOfficialFileName,
      apkVersion: s.apkVersion,
      apkSizeLabel: s.apkSizeLabel,
      apkUpdatedAt: s.apkUpdatedAt,
      apkChangelog: s.apkChangelog,
      apkSha256: s.apkSha256,
      apkStatusMessage: statusMessage,
    };
  }

  updateAppSettings(
    admin: PublicUserDto,
    patch: {
      officialSiteUrl?: string;
      apkEnabled?: boolean;
      apkUrl?: string;
      apkOfficialFileName?: string;
      apkVersion?: string;
      apkSizeLabel?: string;
      apkUpdatedAt?: string;
      apkChangelog?: string;
      apkSha256?: string;
      apkVerified?: boolean;
      apkVerificationNote?: string;
      apkVerifiedAtUtc?: string | null;
    },
  ): AppDistributionSettingsDto {
    const s = this.db.appSettings;
    const before = JSON.stringify({
      officialSiteUrl: s.officialSiteUrl,
      apkEnabled: s.apkEnabled,
      apkSource: s.apkSource,
      apkUrl: s.apkUrl,
      apkVersion: s.apkVersion,
      apkVerified: s.apkVerified,
    });

    if (patch.officialSiteUrl !== undefined) {
      s.officialSiteUrl = patch.officialSiteUrl.trim();
    }
    if (patch.apkEnabled !== undefined) {
      s.apkEnabled = patch.apkEnabled;
    }
    if (patch.apkVersion !== undefined) {
      s.apkVersion = patch.apkVersion.trim().slice(0, 40);
    }
    if (patch.apkSizeLabel !== undefined) {
      s.apkSizeLabel = patch.apkSizeLabel.trim().slice(0, 40);
    }
    if (patch.apkUpdatedAt !== undefined) {
      s.apkUpdatedAt = patch.apkUpdatedAt.trim().slice(0, 40);
    }
    if (patch.apkChangelog !== undefined) {
      s.apkChangelog = patch.apkChangelog.trim().slice(0, 1000);
    }
    if (patch.apkOfficialFileName !== undefined) {
      s.apkOfficialFileName = patch.apkOfficialFileName ? sanitizeApkFilename(patch.apkOfficialFileName) : '';
    }

    if (patch.apkUrl !== undefined) {
      const nextUrl = patch.apkUrl.trim();
      if (!nextUrl) {
        if (s.apkSource === 'external') {
          s.apkUrl = '';
          s.apkSource = 'none';
          s.apkVerified = false;
          s.apkVerifiedAtUtc = null;
          s.apkVerificationNote = 'Aucun fichier APK officiel publié pour le moment.';
        }
      } else {
        // Switching to external URL removes any prior uploaded file safely
        const urlChanged = s.apkSource !== 'external' || s.apkUrl !== nextUrl;
        if (urlChanged) {
          this.deleteUploadedApkFileOnDisk();
          s.apkUploadedFileName = '';
          s.apkSource = 'external';
          s.apkUrl = nextUrl;
          s.apkVerified = false;
          s.apkVerifiedAtUtc = null;
          s.apkVerificationNote = 'URL enregistrée. Cliquez sur « Vérifier le fichier APK » pour confirmer sa disponibilité.';
          if (!patch.apkOfficialFileName) {
            try {
              s.apkOfficialFileName = sanitizeApkFilename(path.basename(new URL(nextUrl).pathname));
            } catch {
              s.apkOfficialFileName = 'novexia-gold-ia-official.apk';
            }
          }
          if (!patch.apkSha256) {
            s.apkSha256 = '';
          }
        }
      }
    }

    if (patch.apkSha256 !== undefined) {
      s.apkSha256 = patch.apkSha256.trim().toLowerCase().slice(0, 64);
    }
    if (patch.apkVerified !== undefined) {
      s.apkVerified = patch.apkVerified;
    }
    if (patch.apkVerifiedAtUtc !== undefined) {
      s.apkVerifiedAtUtc = patch.apkVerifiedAtUtc;
    }
    if (patch.apkVerificationNote !== undefined) {
      s.apkVerificationNote = patch.apkVerificationNote.slice(0, 300);
    }

    s.updatedBy = admin.email;
    s.updatedAtUtc = nowUtc();

    const after = JSON.stringify({
      officialSiteUrl: s.officialSiteUrl,
      apkEnabled: s.apkEnabled,
      apkSource: s.apkSource,
      apkUrl: s.apkUrl,
      apkVersion: s.apkVersion,
      apkVerified: s.apkVerified,
    });
    this.logAdminAction(admin, 'APP_SETTINGS_UPDATED', 'app_settings', 'global', before, after);
    this.persist();
    return { ...s };
  }

  private deleteUploadedApkFileOnDisk(): void {
    this.memUploadedApk = null;
    if (this.diskDisabled) return;
    const oldPath = this.getUploadedApkPath();
    if (oldPath && fs.existsSync(oldPath)) {
      try {
        fs.unlinkSync(oldPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  saveUploadedApk(
    admin: PublicUserDto,
    input: {
      buffer: Buffer;
      originalFileName: string;
      version?: string;
      changelog?: string;
      updatedAt?: string;
      enableNow?: boolean;
    },
  ): AppDistributionSettingsDto {
    const s = this.db.appSettings;
    const before = JSON.stringify({
      apkSource: s.apkSource,
      apkOfficialFileName: s.apkOfficialFileName,
      apkVersion: s.apkVersion,
      apkSha256: s.apkSha256,
    });

    const safeFileName = sanitizeApkFilename(input.originalFileName);
    const sha256 = computeSha256Hex(input.buffer);
    const sizeBytes = input.buffer.length;
    const sizeLabel = formatFileSize(sizeBytes);
    const storedName = `official-${Date.now()}-${safeFileName}`;

    // Write new file first before removing old one
    if (this.diskDisabled) {
      this.memUploadedApk = Buffer.from(input.buffer);
    } else {
      fs.mkdirSync(RELEASES_DIR, { recursive: true });
      const targetPath = path.join(RELEASES_DIR, storedName);
      const tmpPath = `${targetPath}.tmp`;
      fs.writeFileSync(tmpPath, input.buffer);
      fs.renameSync(tmpPath, targetPath);
      // Cleanup prior file if different
      const prevPath = this.getUploadedApkPath();
      if (prevPath && prevPath !== targetPath && fs.existsSync(prevPath)) {
        try {
          fs.unlinkSync(prevPath);
        } catch {
          // Ignore old cleanup failure
        }
      }
    }

    const utc = nowUtc();
    s.apkSource = 'uploaded';
    s.apkUrl = '';
    s.apkUploadedFileName = storedName;
    s.apkOfficialFileName = safeFileName;
    s.apkSizeBytes = sizeBytes;
    s.apkSizeLabel = sizeLabel;
    s.apkSha256 = sha256;
    s.apkVerified = true;
    s.apkVerifiedAtUtc = utc;
    s.apkVerificationNote = `Fichier officiel vérifié (${sizeLabel}, SHA-256 calculé automatiquement).`;
    if (input.version && input.version.trim()) s.apkVersion = input.version.trim().slice(0, 40);
    if (input.changelog !== undefined) s.apkChangelog = input.changelog.trim().slice(0, 1000);
    s.apkUpdatedAt = (input.updatedAt && input.updatedAt.trim()) || utc.slice(0, 10);
    if (input.enableNow !== undefined) s.apkEnabled = input.enableNow;
    s.updatedBy = admin.email;
    s.updatedAtUtc = utc;

    const after = JSON.stringify({
      apkSource: s.apkSource,
      apkOfficialFileName: s.apkOfficialFileName,
      apkVersion: s.apkVersion,
      apkSha256: s.apkSha256,
    });
    this.logAdminAction(admin, 'APK_PUBLISHED', 'app_settings', safeFileName, before, after);
    this.persist();
    return { ...s };
  }

  removeUploadedApk(admin: PublicUserDto): AppDistributionSettingsDto {
    const s = this.db.appSettings;
    const before = JSON.stringify({
      apkSource: s.apkSource,
      apkOfficialFileName: s.apkOfficialFileName,
      apkSha256: s.apkSha256,
    });
    this.deleteUploadedApkFileOnDisk();
    s.apkSource = 'none';
    s.apkUrl = '';
    s.apkUploadedFileName = '';
    s.apkOfficialFileName = '';
    s.apkSizeBytes = 0;
    s.apkSizeLabel = '';
    s.apkSha256 = '';
    s.apkVerified = false;
    s.apkVerifiedAtUtc = null;
    s.apkEnabled = false;
    s.apkVerificationNote = 'Fichier APK supprimé par l’administrateur.';
    s.updatedBy = admin.email;
    s.updatedAtUtc = nowUtc();
    this.logAdminAction(admin, 'APK_REMOVED', 'app_settings', 'global', before, '{"apkSource":"none"}');
    this.persist();
    return { ...s };
  }

  // ── Manual Payment Proof Requests & Real-Time Admin Notifications ─
  getPendingManualRequestCount(): number {
    return this.db.manualPaymentRequests.filter((r) => r.status === 'PENDING_VALIDATION').length;
  }

  getManualPaymentRequestById(id: string): ManualPaymentRequestDto | undefined {
    const found = this.db.manualPaymentRequests.find((r) => r.id === id);
    return found ? { ...found } : undefined;
  }

  listUserManualRequests(userId: string): ManualPaymentRequestDto[] {
    return this.db.manualPaymentRequests
      .filter((r) => r.userId === userId)
      .slice(0, 50)
      .map((r) => ({ ...r }));
  }

  adminListManualRequests(): { requests: ManualPaymentRequestDto[]; pendingCount: number } {
    const requests = this.db.manualPaymentRequests
      .slice(0, 200)
      .map((r) => ({ ...r }));
    const pendingCount = this.getPendingManualRequestCount();
    return { requests, pendingCount };
  }

  createManualPaymentRequest(input: {
    userId: string;
    network: UsdtNetwork;
    txId: string;
    senderWalletAddress?: string | null;
    submittedAmountUsdt?: number | null;
    nowMs?: number;
  }):
    | { request: ManualPaymentRequestDto; subscription: SubscriptionDto }
    | { error: 'NETWORK_UNAVAILABLE' | 'USER_NOT_FOUND' | 'TX_ALREADY_USED' | 'DUPLICATE_PENDING' | 'UNDERPAYMENT' } {
    const nowMs = input.nowMs ?? Date.now();
    const user = this.findUserById(input.userId);
    if (!user) return { error: 'USER_NOT_FOUND' };

    const wallet = this.getWallet(input.network);
    if (!wallet.enabled || !wallet.configured || !wallet.address) {
      return { error: 'NETWORK_UNAVAILABLE' };
    }

    if (
      typeof input.submittedAmountUsdt === 'number' &&
      (!Number.isFinite(input.submittedAmountUsdt) || input.submittedAmountUsdt < PREMIUM_PRICE_USD)
    ) {
      return { error: 'UNDERPAYMENT' };
    }

    const txLower = input.txId.trim().toLowerCase();
    // Anti-double-spend across confirmed blockchain transactions AND approved manual requests (any network for same tx hash)
    if (
      this.isTxAlreadyUsed(input.network, txLower) ||
      this.db.manualPaymentRequests.some(
        (r) => r.txId.toLowerCase() === txLower && r.status === 'APPROVED',
      )
    ) {
      return { error: 'TX_ALREADY_USED' };
    }
    if (
      this.db.manualPaymentRequests.some(
        (r) => r.txId.toLowerCase() === txLower && r.status === 'PENDING_VALIDATION',
      )
    ) {
      return { error: 'DUPLICATE_PENDING' };
    }

    const meta = OFFICIAL_USDT_CONTRACTS[input.network];
    const utc = nowUtc(nowMs);
    const reqDto: ManualPaymentRequestDto = {
      id: `mpr_${crypto.randomUUID()}`,
      userId: user.id,
      userName: user.fullName,
      userEmail: user.email,
      network: input.network,
      chainName: meta.chainName,
      walletAddress: wallet.address,
      senderWalletAddress: input.senderWalletAddress?.trim() || null,
      submittedAmountUsdt:
        typeof input.submittedAmountUsdt === 'number' && Number.isFinite(input.submittedAmountUsdt)
          ? Math.round(input.submittedAmountUsdt * 100) / 100
          : PREMIUM_PRICE_USD,
      amountUsdt: PREMIUM_PRICE_USD,
      txId: txLower,
      explorerTxUrl: buildExplorerTxUrl(input.network, txLower),
      status: 'PENDING_VALIDATION',
      chainVerified: false,
      chainCheckStatus: 'NOT_CHECKED',
      chainCheckSummary: 'Pending on-chain verification — subscription is never activated from TXID alone.',
      chainConfirmations: 0,
      chainAmountUsdt: null,
      rejectionReason: '',
      reviewNote: '',
      reviewedBy: null,
      reviewedAtUtc: null,
      entitlementType: 'premium',
      subscriptionStartAtUtc: null,
      subscriptionExpiresAtUtc: null,
      createdAtMs: nowMs,
      createdAtUtc: utc,
    };

    // Never auto-activate PREMIUM on TXID submission!
    this.db.manualPaymentRequests.unshift(reqDto);
    if (this.db.manualPaymentRequests.length > 500) {
      this.db.manualPaymentRequests = this.db.manualPaymentRequests.slice(0, 500);
    }

    const sub = this.db.subscriptions.find((s) => s.userId === user.id);
    if (sub && sub.entitlementType !== 'lifetime' && sub.status !== 'AD_FREE' && !(sub.status === 'PREMIUM' && sub.expiresAtMs && sub.expiresAtMs > nowMs)) {
      sub.status = 'PENDING_PAYMENT';
      sub.updatedAtUtc = utc;
    }

    // Notify client that request was recorded as pending verification & admin approval
    this.pushNotification(
      user.id,
      'PAYMENT_RECEIVED',
      'Payment Proof Submitted',
      `Your ${input.network} TXID (${PREMIUM_PRICE_USD.toFixed(2)} USDT — PREMIUM 30 days) is pending on-chain verification and admin validation.`,
      nowMs,
      reqDto.id,
    );

    // Notify ALL administrators immediately
    const admins = this.db.users.filter((u) => u.role === 'ADMIN' && u.accountStatus === 'ACTIVE');
    for (const adm of admins) {
      this.pushNotification(
        adm.id,
        'PAYMENT_REQUEST_SUBMITTED',
        'New PREMIUM Subscription Request (25 USDT)',
        `${user.fullName} (${user.email}) — ${PREMIUM_PRICE_USD.toFixed(2)} USDT on ${meta.chainName} · TXID: ${txLower.slice(0, 14)}…`,
        nowMs,
        reqDto.id,
      );
    }

    this.persist();
    return {
      request: { ...reqDto },
      subscription: this.getSubscription(user.id, nowMs),
    };
  }

  recordManualRequestChainCheck(
    requestId: string,
    check: {
      status: TxVerificationStatus;
      summary: string;
      confirmations: number;
      amountUsdt: number;
    },
  ): ManualPaymentRequestDto | null {
    const req = this.db.manualPaymentRequests.find((r) => r.id === requestId);
    if (!req) return null;
    req.chainVerified = check.status === 'CONFIRMED';
    req.chainCheckStatus = check.status;
    req.chainCheckSummary = check.summary;
    req.chainConfirmations = check.confirmations;
    req.chainAmountUsdt = check.amountUsdt > 0 ? check.amountUsdt : null;
    // IMPORTANT: chain check alone does NOT approve or auto-activate; admin must explicitly approve!
    this.persist();
    return { ...req };
  }

  adminReviewManualRequest(
    admin: PublicUserDto,
    requestId: string,
    decision: 'APPROVE' | 'REJECT',
    reason = '',
    nowMs = Date.now(),
  ):
    | { request: ManualPaymentRequestDto; subscription: SubscriptionDto }
    | { error: 'NOT_FOUND' | 'ALREADY_PROCESSED' | 'TX_ALREADY_USED' | 'REASON_REQUIRED' | 'CHAIN_VERIFICATION_REQUIRED' | 'UNDERPAYMENT' } {
    const req = this.db.manualPaymentRequests.find((r) => r.id === requestId);
    if (!req) return { error: 'NOT_FOUND' };
    if (req.status !== 'PENDING_VALIDATION') {
      return { error: 'ALREADY_PROCESSED' };
    }

    const cleanReason = reason.trim().slice(0, 400);
    const utc = nowUtc(nowMs);
    const before = JSON.stringify({ status: req.status, txId: req.txId, network: req.network });

    if (decision === 'REJECT') {
      if (cleanReason.length < 3) {
        return { error: 'REASON_REQUIRED' };
      }
      req.status = 'REJECTED';
      req.rejectionReason = cleanReason;
      req.reviewNote = cleanReason;
      req.reviewedBy = admin.email;
      req.reviewedAtUtc = utc;

      const sub = this.db.subscriptions.find((s) => s.userId === req.userId);
      if (sub && sub.status === 'PENDING_PAYMENT') {
        sub.status = sub.expiresAtMs && sub.expiresAtMs <= nowMs ? 'EXPIRED' : 'FREE';
        sub.updatedAtUtc = utc;
      }

      this.pushNotification(
        req.userId,
        'PAYMENT_REJECTED',
        'Payment Rejected',
        `Your ${req.amountUsdt.toFixed(2)} USDT (${req.network}) request was rejected. Reason: ${cleanReason}`,
        nowMs,
        req.id,
      );
      this.logAdminAction(
        admin,
        'MANUAL_PAYMENT_REJECTED',
        'manual_payment_requests',
        req.id,
        before,
        JSON.stringify({ status: req.status, rejectionReason: cleanReason }),
      );
      this.persist();
      return {
        request: { ...req },
        subscription: this.getSubscription(req.userId, nowMs),
      };
    }

    // APPROVE path — STRICT on-chain verification gate! Never grant subscription from TXID alone.
    if (!req.chainVerified || req.chainCheckStatus !== 'CONFIRMED') {
      return { error: 'CHAIN_VERIFICATION_REQUIRED' };
    }
    const verifiedAmount = req.chainAmountUsdt ?? 0;
    if (verifiedAmount < PREMIUM_PRICE_USD) {
      return { error: 'UNDERPAYMENT' };
    }

    // Strict anti-double-spend check across all networks
    if (
      this.isTxAlreadyUsed(req.network, req.txId) ||
      this.db.manualPaymentRequests.some(
        (r) =>
          r.id !== req.id &&
          r.txId.toLowerCase() === req.txId.toLowerCase() &&
          r.status === 'APPROVED',
      )
    ) {
      return { error: 'TX_ALREADY_USED' };
    }

    // Record unique confirmed transaction key so the TXID can never be reused later
    this.db.paymentTransactions.unshift({
      id: `tx_${crypto.randomUUID()}`,
      invoiceId: req.id,
      userId: req.userId,
      network: req.network,
      txHash: req.txId.toLowerCase(),
      uniqueKey: `${req.network}:${req.txId.toLowerCase()}`,
      tokenContract: OFFICIAL_USDT_CONTRACTS[req.network].tokenContract,
      fromAddress: req.senderWalletAddress || 'verified-on-chain',
      toAddress: req.walletAddress,
      amountUsdt: verifiedAmount,
      confirmations: req.chainConfirmations,
      blockNumber: null,
      status: 'CONFIRMED',
      summary: `Verified on-chain (${verifiedAmount.toFixed(2)} USDT, ${req.chainConfirmations} conf.) and approved by ${admin.email}`,
      verifiedAtUtc: utc,
    });

    const sub = this.activatePremiumSubscriptionInternal(
      req.userId,
      {
        paymentId: req.id,
        network: req.network,
        txId: req.txId.toLowerCase(),
        amountPaidUsdt: verifiedAmount,
        note: cleanReason || `NOVEXIA GOLD IA PREMIUM (30d, ${req.network}) approved by ${admin.email}`,
      },
      nowMs,
    );

    req.status = 'APPROVED';
    req.entitlementType = 'premium';
    req.reviewNote = cleanReason;
    req.reviewedBy = admin.email;
    req.reviewedAtUtc = utc;
    req.subscriptionStartAtUtc = sub.startAtUtc;
    req.subscriptionExpiresAtUtc = sub.expiresAtUtc;

    this.pushNotification(
      req.userId,
      'PAYMENT_APPROVED',
      'PREMIUM Payment Approved',
      `Your ${verifiedAmount.toFixed(2)} USDT (${req.chainName}) payment was verified on-chain and approved.`,
      nowMs,
      req.id,
    );
    this.pushNotification(
      req.userId,
      'SUBSCRIPTION_ACTIVATED',
      'NOVEXIA GOLD IA PREMIUM Activated',
      `Your 30-day PREMIUM subscription is active until ${sub.expiresAtUtc?.slice(0, 10) ?? '—'}.`,
      nowMs,
      req.id,
    );
    this.logAdminAction(
      admin,
      'MANUAL_PAYMENT_APPROVED',
      'manual_payment_requests',
      req.id,
      before,
      JSON.stringify({
        status: req.status,
        chainVerified: req.chainVerified,
        verifiedAmountUsdt: verifiedAmount,
        entitlementType: 'premium',
        expiresAtUtc: sub.expiresAtUtc,
        adsEnabled: false,
      }),
    );

    this.persist();
    return {
      request: { ...req },
      subscription: this.toSubscriptionDto(sub, nowMs),
    };
  }

  // ── Google AdMob Settings (Native Android APK only) ───────────────
  getAdMobSettings(): AdMobSettingsDto {
    return { ...this.db.adMobSettings };
  }

  getPublicAdMobConfig(): PublicAdMobConfigDto {
    return buildPublicAdMobConfig(this.db.adMobSettings);
  }

  updateAdMobSettings(admin: PublicUserDto, next: AdMobSettingsDto): AdMobSettingsDto {
    const before = JSON.stringify({
      enabled: this.db.adMobSettings.enabled,
      mode: this.db.adMobSettings.mode,
      hideForPremium: this.db.adMobSettings.hideForPremium,
      bannerEnabled: this.db.adMobSettings.bannerEnabled,
      interstitialEnabled: this.db.adMobSettings.interstitialEnabled,
      rewardedEnabled: this.db.adMobSettings.rewardedEnabled,
      requireConsent: this.db.adMobSettings.requireConsent,
    });
    const updated: AdMobSettingsDto = {
      ...next,
      updatedBy: admin.email,
      updatedAtUtc: nowUtc(),
    };
    this.db.adMobSettings = updated;
    this.logAdminAction(
      admin,
      'ADMOB_SETTINGS_UPDATED',
      'admob_settings',
      'global',
      before,
      JSON.stringify({
        enabled: updated.enabled,
        mode: updated.mode,
        hideForPremium: updated.hideForPremium,
        bannerEnabled: updated.bannerEnabled,
        interstitialEnabled: updated.interstitialEnabled,
        rewardedEnabled: updated.rewardedEnabled,
        requireConsent: updated.requireConsent,
        interstitialCooldownSec: updated.interstitialCooldownSec,
        minNavTransitionsBeforeInterstitial: updated.minNavTransitionsBeforeInterstitial,
        maxInterstitialsPerSession: updated.maxInterstitialsPerSession,
      }),
    );
    this.persist();
    return { ...updated };
  }

  // ── Global Payment System Master Switch (Paid / Free Mode) ────────
  isPaymentsEnabled(): boolean {
    return this.db.paymentSettings?.paymentsEnabled !== false;
  }

  getPaymentSettings(): PaymentSettingsDto {
    const cur = this.db.paymentSettings ?? defaultPaymentSettings(nowUtc());
    return {
      paymentsEnabled: cur.paymentsEnabled !== false,
      updatedBy: cur.updatedBy,
      updatedAtUtc: cur.updatedAtUtc,
    };
  }

  updatePaymentSettings(admin: PublicUserDto, paymentsEnabled: boolean): PaymentSettingsDto {
    const current = this.getPaymentSettings();
    const updated: PaymentSettingsDto = {
      paymentsEnabled: Boolean(paymentsEnabled),
      updatedBy: admin.email,
      updatedAtUtc: nowUtc(),
    };
    this.db.paymentSettings = updated;
    this.logAdminAction(
      admin,
      updated.paymentsEnabled ? 'PAYMENT_SYSTEM_ENABLED' : 'PAYMENT_SYSTEM_DISABLED',
      'payment_settings',
      'global',
      JSON.stringify({ paymentsEnabled: current.paymentsEnabled }),
      JSON.stringify({ paymentsEnabled: updated.paymentsEnabled }),
    );
    this.persist();
    return { ...updated };
  }

  // ── Daily Free Attempts (10/day Africa/Algiers) & Rewarded Ad Quotas ──
  private ensureDailyQuotaRow(userId: string, nowMs = Date.now()) {
    const today = algiersDateKey(nowMs);
    const utc = nowUtc(nowMs);
    const existing = this.db.dailyQuotas[userId];
    if (!existing) {
      const legacy = this.db.signalCredits[userId];
      const legacySameDay = legacy?.dailyDateUtc === today || legacy?.dailyDateUtc === utcDateKey(nowMs);
      const fresh = {
        dailyDateAlgiers: today,
        dailyFreeUsed: legacySameDay ? Math.max(0, Math.floor(legacy?.dailyFreeUsed ?? 0)) : 0,
        bonusAttempts: 0,
        dailyRewardsEarned: legacySameDay ? Math.max(0, Math.floor(legacy?.dailyRewardsEarned ?? 0)) : 0,
        unlimitedAccess: false,
        unlimitedGrantedBy: null as string | null,
        unlimitedGrantedAtUtc: null as string | null,
        lastResetAtUtc: null as string | null,
        lastResetBy: null as string | null,
        updatedAtUtc: utc,
      };
      this.db.dailyQuotas[userId] = fresh;
      return fresh;
    }
    if (existing.dailyDateAlgiers !== today) {
      existing.dailyDateAlgiers = today;
      existing.dailyFreeUsed = 0;
      existing.dailyRewardsEarned = 0;
      existing.updatedAtUtc = utc;
    } else {
      existing.dailyFreeUsed = Math.max(0, Math.floor(existing.dailyFreeUsed ?? 0));
      existing.dailyRewardsEarned = Math.max(0, Math.floor(existing.dailyRewardsEarned ?? 0));
      existing.bonusAttempts = Math.max(0, Math.floor(existing.bonusAttempts ?? 0));
    }
    return existing;
  }

  getDailyQuota(userId: string, nowMs = Date.now()): DailyQuotaDto {
    const user = this.db.users.find((u) => u.id === userId);
    const sub = this.getSubscription(userId, nowMs);
    const isAdmin = user?.role === 'ADMIN';
    const isAdFreeLifetime = sub.isAdFreeLifetime;
    const adminAdsDisabled = Boolean(sub.adminAdsDisabled);
    const row = this.ensureDailyQuotaRow(userId, nowMs);
    const freeUsed = Math.min(DAILY_FREE_SIGNAL_ATTEMPTS, Math.max(0, Math.floor(row.dailyFreeUsed)));
    const freeRemaining = Math.max(0, DAILY_FREE_SIGNAL_ATTEMPTS - freeUsed);
    const bonusAttempts = Math.max(0, Math.floor(row.bonusAttempts));
    const adsUsedToday = Math.min(MAX_DAILY_AD_REWARDS, Math.max(0, Math.floor(row.dailyRewardsEarned)));
    const adsRemainingToday = Math.max(0, MAX_DAILY_AD_REWARDS - adsUsedToday);
    const unlimitedGrantedByAdmin = Boolean(row.unlimitedAccess);
    const paymentsEnabled = this.isPaymentsEnabled();
    const isUnlimited = isAdmin || unlimitedGrantedByAdmin || !paymentsEnabled;
    return {
      userId,
      timezone: QUOTA_TIMEZONE,
      dailyDateAlgiers: row.dailyDateAlgiers,
      freeLimit: DAILY_FREE_SIGNAL_ATTEMPTS,
      freeUsed,
      freeRemaining,
      bonusAttempts,
      bonusCapFromAds: MAX_DAILY_AD_REWARDS,
      adsUsedToday,
      adsRemainingToday,
      totalRemaining: isUnlimited ? 9999 : freeRemaining + bonusAttempts,
      isUnlimited,
      unlimitedGrantedByAdmin,
      unlimitedGrantedBy: row.unlimitedGrantedBy,
      unlimitedGrantedAtUtc: row.unlimitedGrantedAtUtc,
      isAdFreeLifetime,
      adminAdsDisabled,
      adsEnabled: paymentsEnabled && !sub.isPremiumActive && !adminAdsDisabled && !isAdmin,
      lastResetAtUtc: row.lastResetAtUtc,
      lastResetBy: row.lastResetBy,
      updatedAtUtc: row.updatedAtUtc,
    };
  }

  listClientsForQuotaManagement(search = '', nowMs = Date.now()): AdminClientQuotaDto[] {
    const q = search.trim().toLowerCase();
    return this.db.users
      .filter((u) => u.role === 'USER')
      .map((u) => {
        const profile = this.db.profiles.find((p) => p.userId === u.id);
        const quota = this.getDailyQuota(u.id, nowMs);
        const goldCoinBalance = Math.max(0, Math.floor(this.db.signalCredits[u.id]?.available ?? 0));
        return {
          ...quota,
          username: profile?.displayName || u.fullName || u.email.split('@')[0],
          email: u.email,
          accountStatus: u.accountStatus,
          goldCoinBalance,
        };
      })
      .filter((c) => {
        if (!q) return true;
        return c.email.toLowerCase().includes(q) || c.username.toLowerCase().includes(q);
      })
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  adminAdjustClientBonusAttempts(
    admin: PublicUserDto,
    userId: string,
    mode: 'ADD' | 'REMOVE',
    amount: number,
    note = '',
    nowMs = Date.now(),
  ): {
    ok: boolean;
    error?: 'INVALID_AMOUNT' | 'CLIENT_NOT_FOUND' | 'FORBIDDEN_TARGET' | 'INSUFFICIENT_BONUS';
    quota?: AdminClientQuotaDto;
  } {
    const rawAmount = Number(amount);
    if (!Number.isFinite(rawAmount) || !Number.isInteger(rawAmount) || rawAmount <= 0 || rawAmount > 100_000) {
      return { ok: false, error: 'INVALID_AMOUNT' };
    }
    const target = this.db.users.find((u) => u.id === userId);
    if (!target) return { ok: false, error: 'CLIENT_NOT_FOUND' };
    if (target.role !== 'USER') return { ok: false, error: 'FORBIDDEN_TARGET' };

    const row = this.ensureDailyQuotaRow(target.id, nowMs);
    const before = Math.max(0, Math.floor(row.bonusAttempts));
    if (mode === 'REMOVE' && before < rawAmount) {
      return { ok: false, error: 'INSUFFICIENT_BONUS' };
    }
    const after = mode === 'ADD' ? before + rawAmount : before - rawAmount;
    const utc = nowUtc(nowMs);
    row.bonusAttempts = after;
    row.updatedAtUtc = utc;

    const cleanNote = note.trim().slice(0, 200);
    this.logAdminAction(
      admin,
      mode === 'ADD' ? 'QUOTA_BONUS_ADDED' : 'QUOTA_BONUS_REMOVED',
      'daily_quotas',
      target.id,
      JSON.stringify({ email: target.email, bonusAttempts: before }),
      JSON.stringify({ email: target.email, bonusAttempts: after, delta: mode === 'ADD' ? rawAmount : -rawAmount, note: cleanNote }),
    );
    this.pushNotification(
      target.id,
      'QUOTA_UPDATED',
      mode === 'ADD' ? `+${rawAmount} bonus attempt(s) granted` : `-${rawAmount} bonus attempt(s) removed`,
      mode === 'ADD'
        ? `Administrator added ${rawAmount} bonus signal attempt(s). Bonus attempts available: ${after}.${cleanNote ? ` Note: ${cleanNote}` : ''}`
        : `Administrator removed ${rawAmount} bonus signal attempt(s). Bonus attempts available: ${after}.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
      nowMs,
    );
    this.persist();
    const profile = this.db.profiles.find((p) => p.userId === target.id);
    return {
      ok: true,
      quota: {
        ...this.getDailyQuota(target.id, nowMs),
        username: profile?.displayName || target.fullName || target.email.split('@')[0],
        email: target.email,
        accountStatus: target.accountStatus,
        goldCoinBalance: Math.max(0, Math.floor(this.db.signalCredits[target.id]?.available ?? 0)),
      },
    };
  }

  adminResetClientDailyQuota(
    admin: PublicUserDto,
    userId: string,
    nowMs = Date.now(),
  ): AdminClientQuotaDto | null {
    const target = this.db.users.find((u) => u.id === userId);
    if (!target || target.role !== 'USER') return null;

    const row = this.ensureDailyQuotaRow(target.id, nowMs);
    const before = JSON.stringify({
      dailyDateAlgiers: row.dailyDateAlgiers,
      dailyFreeUsed: row.dailyFreeUsed,
      dailyRewardsEarned: row.dailyRewardsEarned,
    });
    const utc = nowUtc(nowMs);
    row.dailyDateAlgiers = algiersDateKey(nowMs);
    row.dailyFreeUsed = 0;
    row.dailyRewardsEarned = 0;
    row.lastResetAtUtc = utc;
    row.lastResetBy = admin.email;
    row.updatedAtUtc = utc;

    // Also keep legacy daily fields in sync
    const legacy = this.ensureDailyCreditRow(target.id, nowMs);
    legacy.dailyDateUtc = row.dailyDateAlgiers;
    legacy.dailyFreeUsed = 0;
    legacy.dailyRewardsEarned = 0;
    legacy.updatedAtUtc = utc;

    this.logAdminAction(
      admin,
      'QUOTA_DAILY_RESET',
      'daily_quotas',
      target.id,
      before,
      JSON.stringify({ email: target.email, dailyFreeUsed: 0, dailyRewardsEarned: 0, dailyDateAlgiers: row.dailyDateAlgiers }),
    );
    this.pushNotification(
      target.id,
      'QUOTA_UPDATED',
      'Daily attempts reset',
      `Administrator reset your daily signal counter. You now have ${DAILY_FREE_SIGNAL_ATTEMPTS}/${DAILY_FREE_SIGNAL_ATTEMPTS} free attempts available today.`,
      nowMs,
    );
    this.persist();
    const profile = this.db.profiles.find((p) => p.userId === target.id);
    return {
      ...this.getDailyQuota(target.id, nowMs),
      username: profile?.displayName || target.fullName || target.email.split('@')[0],
      email: target.email,
      accountStatus: target.accountStatus,
      goldCoinBalance: Math.max(0, Math.floor(this.db.signalCredits[target.id]?.available ?? 0)),
    };
  }

  adminSetClientUnlimitedAccess(
    admin: PublicUserDto,
    userId: string,
    enabled: boolean,
    nowMs = Date.now(),
  ): AdminClientQuotaDto | null {
    const target = this.db.users.find((u) => u.id === userId);
    if (!target || target.role !== 'USER') return null;

    const row = this.ensureDailyQuotaRow(target.id, nowMs);
    const before = Boolean(row.unlimitedAccess);
    const utc = nowUtc(nowMs);
    row.unlimitedAccess = enabled;
    row.unlimitedGrantedBy = enabled ? admin.email : null;
    row.unlimitedGrantedAtUtc = enabled ? utc : null;
    row.updatedAtUtc = utc;

    this.logAdminAction(
      admin,
      enabled ? 'QUOTA_UNLIMITED_GRANTED' : 'QUOTA_UNLIMITED_REVOKED',
      'daily_quotas',
      target.id,
      JSON.stringify({ email: target.email, unlimitedAccess: before }),
      JSON.stringify({ email: target.email, unlimitedAccess: enabled }),
    );
    this.pushNotification(
      target.id,
      'QUOTA_UPDATED',
      enabled ? 'Unlimited signal access granted' : 'Unlimited signal access revoked',
      enabled
        ? 'Administrator granted you unlimited signal-generation access with no daily restrictions.'
        : `Administrator restored the standard daily quota (${DAILY_FREE_SIGNAL_ATTEMPTS}/day + rewarded ad bonuses) on your account.`,
      nowMs,
    );
    this.persist();
    const profile = this.db.profiles.find((p) => p.userId === target.id);
    return {
      ...this.getDailyQuota(target.id, nowMs),
      username: profile?.displayName || target.fullName || target.email.split('@')[0],
      email: target.email,
      accountStatus: target.accountStatus,
      goldCoinBalance: Math.max(0, Math.floor(this.db.signalCredits[target.id]?.available ?? 0)),
    };
  }

  // ── Rewarded Ad Signal Credits (GOLD Coin Wallet — Separate from Attempts) ──
  private ensureDailyCreditRow(userId: string, nowMs = Date.now()) {
    const today = algiersDateKey(nowMs);
    const utc = nowUtc(nowMs);
    const existing = this.db.signalCredits[userId];
    if (!existing) {
      const fresh = {
        available: 0,
        adsWatched: 0,
        earned: 0,
        used: 0,
        dailyDateUtc: today,
        dailyFreeUsed: 0,
        dailyRewardsEarned: 0,
        updatedAtUtc: utc,
      };
      this.db.signalCredits[userId] = fresh;
      return fresh;
    }
    if (existing.dailyDateUtc !== today) {
      existing.dailyDateUtc = today;
      existing.dailyFreeUsed = 0;
      existing.dailyRewardsEarned = 0;
      existing.updatedAtUtc = utc;
    } else {
      existing.dailyFreeUsed = Math.max(0, Math.floor(existing.dailyFreeUsed ?? 0));
      existing.dailyRewardsEarned = Math.max(0, Math.floor(existing.dailyRewardsEarned ?? 0));
    }
    return existing;
  }

  getSignalCredits(userId: string, nowMs = Date.now()): SignalCreditsDto {
    const quota = this.getDailyQuota(userId, nowMs);
    const row = this.ensureDailyCreditRow(userId, nowMs);
    const available = Math.max(0, Math.floor(row.available));
    return {
      userId,
      available, // Separate GOLD coin balance (never auto-converted into signal attempts)
      adsWatched: Math.max(0, Math.floor(row.adsWatched)),
      earned: Math.max(0, Math.floor(row.earned)),
      used: Math.max(0, Math.floor(row.used)),
      dailyDateUtc: quota.dailyDateAlgiers,
      dailyFreeLimit: quota.freeLimit,
      dailyFreeUsed: quota.freeUsed,
      dailyFreeAvailable: quota.freeRemaining,
      dailyRewardsEarned: quota.adsUsedToday,
      dailyRewardsLimit: quota.bonusCapFromAds,
      totalAvailableToday: quota.totalRemaining,
      isAdFreeLifetime: quota.isAdFreeLifetime,
      adminAdsDisabled: quota.adminAdsDisabled,
      adsEnabled: quota.adsEnabled,
      isUnlimited: quota.isUnlimited,
      updatedAtUtc: quota.updatedAtUtc,
    };
  }

  listUserAdRewardEvents(userId: string, limit = 20): AdRewardEventDto[] {
    return this.db.adRewardEvents.filter((e) => e.userId === userId).slice(0, limit);
  }

  isSignalGenerationInFlight(userId: string): boolean {
    return this.activeSignalGenerations.has(userId);
  }

  /**
   * Credits EXACTLY +1 signal attempt for a verified official Google AdMob SSV event.
   * - Strictly idempotent on unique `transactionId`.
   * - Refuses AD_FREE users (zero ads policy).
   * - Enforces MAX_DAILY_AD_REWARDS (10 per UTC day per user).
   */
  creditRewardFromVerifiedSsv(
    input: {
      transactionId: string;
      userId: string;
      adUnitId: string;
      network: string;
      rewardItem: string;
    },
    nowMs = Date.now(),
  ): {
    ok: boolean;
    status: 'CREDITED' | 'DUPLICATE' | 'REJECTED' | 'REJECTED_CAP';
    alreadyCredited: boolean;
    event: AdRewardEventDto;
    credits: SignalCreditsDto | null;
    reason?: string;
  } {
    const txId = input.transactionId.trim();
    const existing = this.db.adRewardEvents.find((e) => e.id === txId);
    if (existing) {
      return {
        ok: true,
        status: 'DUPLICATE',
        alreadyCredited: true,
        event: { ...existing },
        credits: this.db.users.some((u) => u.id === input.userId)
          ? this.getSignalCredits(input.userId, nowMs)
          : null,
      };
    }

    const user = this.db.users.find((u) => u.id === input.userId);
    const utc = nowUtc(nowMs);
    if (!user) {
      const rejectedEvent: AdRewardEventDto = {
        id: txId,
        userId: input.userId,
        adUnitId: input.adUnitId,
        network: input.network,
        source: 'ADMOB_SSV',
        status: 'REJECTED',
        rewardAmount: 0,
        rewardItem: input.rewardItem || 'signal_credit',
        createdAtUtc: utc,
      };
      this.db.adRewardEvents.unshift(rejectedEvent);
      if (this.db.adRewardEvents.length > 2000) {
        this.db.adRewardEvents = this.db.adRewardEvents.slice(0, 2000);
      }
      this.persist();
      return {
        ok: false,
        status: 'REJECTED',
        alreadyCredited: false,
        event: rejectedEvent,
        credits: null,
        reason: 'Utilisateur introuvable.',
      };
    }

    // Enforce zero-ads policy for active PREMIUM subscribers, legacy lifetime accounts, AND admin-disabled ad accounts
    const sub = this.getSubscription(user.id, nowMs);
    if (sub.isPremiumActive || sub.isAdFreeLifetime || sub.adminAdsDisabled) {
      const blockedEvent: AdRewardEventDto = {
        id: txId,
        userId: user.id,
        adUnitId: input.adUnitId,
        network: input.network,
        source: 'ADMOB_SSV',
        status: 'REJECTED',
        rewardAmount: 0,
        rewardItem: input.rewardItem || 'signal_credit',
        createdAtUtc: utc,
      };
      this.db.adRewardEvents.unshift(blockedEvent);
      this.persist();
      return {
        ok: true,
        status: 'REJECTED',
        alreadyCredited: true,
        event: blockedEvent,
        credits: this.getSignalCredits(user.id, nowMs),
        reason: sub.adminAdsDisabled ? 'ADMIN_ADS_DISABLED' : 'AD_FREE_NO_ADS',
      };
    }

    const quotaRow = this.ensureDailyQuotaRow(user.id, nowMs);
    const current = this.ensureDailyCreditRow(user.id, nowMs);
    const dailyRewardsEarned = Math.max(0, Math.floor(quotaRow.dailyRewardsEarned));
    if (dailyRewardsEarned >= MAX_DAILY_AD_REWARDS) {
      const capEvent: AdRewardEventDto = {
        id: txId,
        userId: user.id,
        adUnitId: input.adUnitId,
        network: input.network,
        source: 'ADMOB_SSV',
        status: 'REJECTED_CAP',
        rewardAmount: 0,
        rewardItem: input.rewardItem || 'signal_credit',
        createdAtUtc: utc,
      };
      this.db.adRewardEvents.unshift(capEvent);
      if (this.db.adRewardEvents.length > 2000) {
        this.db.adRewardEvents = this.db.adRewardEvents.slice(0, 2000);
      }
      this.persist();
      return {
        ok: true,
        status: 'REJECTED_CAP',
        alreadyCredited: true,
        event: capEvent,
        credits: this.getSignalCredits(user.id, nowMs),
        reason: `DAILY_CAP_REACHED (${MAX_DAILY_AD_REWARDS}/jour)`,
      };
    }

    // Grant EXACTLY +1 bonus attempt in dailyQuotas (kept strictly separate from GOLD coins)
    quotaRow.bonusAttempts = Math.max(0, Math.floor(quotaRow.bonusAttempts)) + 1;
    quotaRow.dailyRewardsEarned = dailyRewardsEarned + 1;
    quotaRow.updatedAtUtc = utc;

    // Keep ad-watch counter & audit history synced without converting GOLD coins to attempts
    this.db.signalCredits[user.id] = {
      ...current,
      adsWatched: Math.max(0, Math.floor(current.adsWatched)) + 1,
      earned: Math.max(0, Math.floor(current.earned)) + 1,
      dailyDateUtc: quotaRow.dailyDateAlgiers,
      dailyFreeUsed: quotaRow.dailyFreeUsed,
      dailyRewardsEarned: quotaRow.dailyRewardsEarned,
      updatedAtUtc: utc,
    };

    const event: AdRewardEventDto = {
      id: txId,
      userId: user.id,
      adUnitId: input.adUnitId,
      network: input.network,
      source: 'ADMOB_SSV',
      status: 'CREDITED',
      rewardAmount: 1,
      rewardItem: input.rewardItem || 'signal_credit',
      createdAtUtc: utc,
    };
    this.db.adRewardEvents.unshift(event);
    if (this.db.adRewardEvents.length > 2000) {
      this.db.adRewardEvents = this.db.adRewardEvents.slice(0, 2000);
    }

    const goldBalance = Math.max(0, Math.floor(current.available));
    const profile = this.db.profiles.find((p) => p.userId === user.id);
    this.appendGoldTransaction({
      idempotencyKey: `ssv:${txId}`,
      userId: user.id,
      username: profile?.displayName || user.fullName || user.email.split('@')[0],
      email: user.email,
      type: 'REWARDED_AD',
      amount: 1,
      balanceBefore: goldBalance,
      balanceAfter: goldBalance,
      adminUserId: null,
      adminEmail: null,
      description: `Rewarded ad verified (+1 bonus attempt, ${dailyRewardsEarned + 1}/${MAX_DAILY_AD_REWARDS} today)`,
      createdAtUtc: utc,
    });

    this.pushNotification(
      user.id,
      'QUOTA_UPDATED',
      '+1 bonus signal attempt',
      `Verified rewarded ad (${dailyRewardsEarned + 1}/${MAX_DAILY_AD_REWARDS} today). Bonus attempts available: ${quotaRow.bonusAttempts}.`,
      nowMs,
      txId,
    );

    this.persist();
    return {
      ok: true,
      status: 'CREDITED',
      alreadyCredited: false,
      event,
      credits: this.getSignalCredits(user.id, nowMs),
    };
  }

  // ── Admin GOLD Coins Management (Server-Authoritative & Atomic) ───
  private appendGoldTransaction(input: Omit<GoldTransactionDto, 'id'>): GoldTransactionDto {
    const tx: GoldTransactionDto = {
      id: `gold_${crypto.randomUUID()}`,
      ...input,
    };
    this.db.goldTransactions.unshift(tx);
    if (this.db.goldTransactions.length > 5000) {
      this.db.goldTransactions = this.db.goldTransactions.slice(0, 5000);
    }
    return tx;
  }

  private toClientGoldDto(user: StoredUser, nowMs = Date.now()): AdminClientGoldDto {
    const profile = this.db.profiles.find((p) => p.userId === user.id);
    const credits = this.getSignalCredits(user.id, nowMs);
    const row = this.db.signalCredits[user.id];
    return {
      userId: user.id,
      username: profile?.displayName || user.fullName || user.email.split('@')[0],
      email: user.email,
      accountStatus: user.accountStatus,
      isAdFreeLifetime: credits.isAdFreeLifetime,
      adminAdsDisabled: Boolean(credits.adminAdsDisabled),
      bonusBalance: credits.available,
      dailyFreeAvailable: credits.dailyFreeAvailable,
      dailyFreeLimit: credits.dailyFreeLimit,
      totalAvailableToday: credits.totalAvailableToday,
      dailyRewardsEarned: credits.dailyRewardsEarned,
      dailyRewardsLimit: credits.dailyRewardsLimit,
      lastModifiedUtc: row?.goldLastModifiedUtc ?? row?.updatedAtUtc ?? null,
      modifiedByEmail: row?.goldModifiedByEmail ?? null,
    };
  }

  listClientsForGoldManagement(search = '', nowMs = Date.now()): AdminClientGoldDto[] {
    const q = search.trim().toLowerCase();
    return this.db.users
      .filter((u) => u.role === 'USER')
      .map((u) => this.toClientGoldDto(u, nowMs))
      .filter((c) => {
        if (!q) return true;
        return (
          c.email.toLowerCase().includes(q) ||
          c.username.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  getAdminGoldSummary(nowMs = Date.now()): AdminGoldSummaryDto {
    const clients = this.db.users.filter((u) => u.role === 'USER');
    let totalClientGoldBalance = 0;
    for (const u of clients) {
      const credits = this.getSignalCredits(u.id, nowMs);
      totalClientGoldBalance += credits.available;
    }
    let totalAdminGranted = 0;
    let totalAdminDeducted = 0;
    let totalRewardedAds = 0;
    for (const tx of this.db.goldTransactions) {
      if (tx.type === 'ADMIN_BONUS' && tx.amount > 0) totalAdminGranted += tx.amount;
      else if (tx.type === 'ADMIN_DEDUCTION' && tx.amount < 0) totalAdminDeducted += Math.abs(tx.amount);
      else if (tx.type === 'REWARDED_AD' && tx.amount > 0) totalRewardedAds += tx.amount;
    }
    return {
      adminUnlimited: true,
      totalClients: clients.length,
      totalClientGoldBalance,
      totalAdminGranted,
      totalAdminDeducted,
      totalRewardedAds,
    };
  }

  listGoldTransactions(options?: {
    userId?: string;
    search?: string;
    type?: GoldTransactionType;
    limit?: number;
  }): GoldTransactionDto[] {
    const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 100)));
    const q = (options?.search ?? '').trim().toLowerCase();
    const filterUserId = options?.userId?.trim();
    const filterType = options?.type;
    const result: GoldTransactionDto[] = [];
    for (const tx of this.db.goldTransactions) {
      if (filterUserId && tx.userId !== filterUserId) continue;
      if (filterType && tx.type !== filterType) continue;
      if (q) {
        const hay = `${tx.username} ${tx.email} ${tx.description} ${tx.adminEmail ?? ''} ${tx.type}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      result.push({ ...tx });
      if (result.length >= limit) break;
    }
    return result;
  }

  /**
   * Atomically credits or deducts GOLD coins for a registered client account.
   * - Admin-generated coins are unlimited (never restricted by daily limits, ads, or payment).
   * - NEVER modifies `dailyRewardsEarned`, `adsWatched`, `dailyFreeUsed`, `isAdFreeLifetime`, or `adminAdsDisabled`.
   * - Enforces idempotency via `idempotencyKey` to prevent duplicate credits/deductions.
   * - Rejects deductions that would make balance negative (`INSUFFICIENT_BALANCE`).
   */
  adminAdjustClientGold(
    admin: PublicUserDto,
    input: {
      userId: string;
      mode: 'ADD' | 'DEDUCT';
      amount: number;
      description?: string;
      idempotencyKey?: string | null;
    },
    nowMs = Date.now(),
  ): {
    ok: boolean;
    error?: 'INVALID_AMOUNT' | 'CLIENT_NOT_FOUND' | 'INSUFFICIENT_BALANCE' | 'FORBIDDEN_TARGET';
    duplicate?: boolean;
    transaction?: GoldTransactionDto;
    client?: AdminClientGoldDto;
    credits?: SignalCreditsDto;
  } {
    const rawAmount = Number(input.amount);
    if (!Number.isFinite(rawAmount) || !Number.isInteger(rawAmount) || rawAmount <= 0 || rawAmount > 1_000_000_000) {
      return { ok: false, error: 'INVALID_AMOUNT' };
    }

    const cleanIdempotencyKey =
      typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim().length > 0
        ? input.idempotencyKey.trim().slice(0, 128)
        : null;

    if (cleanIdempotencyKey) {
      const existingTx = this.db.goldTransactions.find((t) => t.idempotencyKey === cleanIdempotencyKey);
      if (existingTx) {
        const existingUser = this.db.users.find((u) => u.id === existingTx.userId);
        return {
          ok: true,
          duplicate: true,
          transaction: { ...existingTx },
          ...(existingUser
            ? {
                client: this.toClientGoldDto(existingUser, nowMs),
                credits: this.getSignalCredits(existingUser.id, nowMs),
              }
            : {}),
        };
      }
    }

    const target = this.db.users.find((u) => u.id === input.userId);
    if (!target) return { ok: false, error: 'CLIENT_NOT_FOUND' };
    if (target.role !== 'USER') return { ok: false, error: 'FORBIDDEN_TARGET' };

    const utc = nowUtc(nowMs);
    const current = this.ensureDailyCreditRow(target.id, nowMs);
    const balanceBefore = Math.max(0, Math.floor(current.available));
    const isAdd = input.mode === 'ADD';

    if (!isAdd && balanceBefore < rawAmount) {
      return {
        ok: false,
        error: 'INSUFFICIENT_BALANCE',
        client: this.toClientGoldDto(target, nowMs),
        credits: this.getSignalCredits(target.id, nowMs),
      };
    }

    const balanceAfter = isAdd ? balanceBefore + rawAmount : balanceBefore - rawAmount;
    const signedAmount = isAdd ? rawAmount : -rawAmount;
    const txType: GoldTransactionType = isAdd ? 'ADMIN_BONUS' : 'ADMIN_DEDUCTION';
    const profile = this.db.profiles.find((p) => p.userId === target.id);
    const username = profile?.displayName || target.fullName || target.email.split('@')[0];
    const cleanDesc = (input.description ?? '').trim().slice(0, 240);
    const description =
      cleanDesc ||
      (isAdd
        ? `Admin bonus granted by ${admin.email}`
        : `Admin deduction applied by ${admin.email}`);

    // Update bonus GOLD balance ONLY — never touch dailyRewardsEarned, adsWatched, dailyFreeUsed, or AD-FREE flags
    this.db.signalCredits[target.id] = {
      ...current,
      available: balanceAfter,
      earned: isAdd ? Math.max(0, Math.floor(current.earned)) + rawAmount : Math.max(0, Math.floor(current.earned)),
      goldLastModifiedUtc: utc,
      goldModifiedByEmail: admin.email,
      updatedAtUtc: utc,
    };

    const tx = this.appendGoldTransaction({
      idempotencyKey: cleanIdempotencyKey,
      userId: target.id,
      username,
      email: target.email,
      type: txType,
      amount: signedAmount,
      balanceBefore,
      balanceAfter,
      adminUserId: admin.id,
      adminEmail: admin.email,
      description,
      createdAtUtc: utc,
    });

    this.logAdminAction(
      admin,
      isAdd ? 'ADMIN_GOLD_BONUS' : 'ADMIN_GOLD_DEDUCTION',
      'signal_credits',
      target.id,
      JSON.stringify({ email: target.email, available: balanceBefore }),
      JSON.stringify({
        email: target.email,
        available: balanceAfter,
        delta: signedAmount,
        txId: tx.id,
        description,
      }),
    );

    this.pushNotification(
      target.id,
      'GOLD_COINS_UPDATED',
      isAdd ? `+${rawAmount} GOLD coins received!` : `-${rawAmount} GOLD coins deducted`,
      isAdd
        ? `Administrator added ${rawAmount} GOLD coin(s) to your account. New GOLD balance: ${balanceAfter}.${cleanDesc ? ` Note: ${cleanDesc}` : ''}`
        : `Administrator deducted ${rawAmount} GOLD coin(s) from your account. New GOLD balance: ${balanceAfter}.${cleanDesc ? ` Note: ${cleanDesc}` : ''}`,
      nowMs,
      tx.id,
    );

    this.persist();
    return {
      ok: true,
      duplicate: false,
      transaction: { ...tx },
      client: this.toClientGoldDto(target, nowMs),
      credits: this.getSignalCredits(target.id, nowMs),
    };
  }

  /**
   * Atomically reserves & deducts EXACTLY 1 signal attempt when a generation is accepted.
   * - ADMIN or admin-granted unlimitedAccess: unlimited, 0 deduction.
   * - Clients: consumes 10 daily free attempts (reset 00:00 Africa/Algiers) first, then bonusAttempts.
   * - NEVER deducts GOLD coins (`signalCredits.available`).
   * - Concurrent double-click: blocked with GENERATION_IN_PROGRESS.
   * - Failed generation: caller MUST pass `refund = true` to `releaseSignalGenerationLock`.
   */
  reserveSignalCreditForGeneration(userId: string, nowMs = Date.now()): SignalCreditConsumeResult {
    const user = this.db.users.find((u) => u.id === userId);
    if (!user) {
      return {
        allowed: false,
        consumed: false,
        isUnlimited: false,
        remaining: 0,
        dailyFreeAvailable: 0,
        bonusAttempts: 0,
        totalRemaining: 0,
        reservationId: null,
        reason: 'AUTH_REQUIRED',
      };
    }

    const quotaRow = this.ensureDailyQuotaRow(userId, nowMs);

    if (user.role === 'ADMIN' || quotaRow.unlimitedAccess) {
      return {
        allowed: true,
        consumed: false,
        source: user.role === 'ADMIN' ? 'ADMIN' : 'UNLIMITED_GRANT',
        isUnlimited: true,
        remaining: null,
        dailyFreeAvailable: DAILY_FREE_SIGNAL_ATTEMPTS,
        bonusAttempts: quotaRow.bonusAttempts,
        totalRemaining: null,
        reservationId: null,
      };
    }

    const freeUsed = Math.max(0, Math.floor(quotaRow.dailyFreeUsed));
    const freeRemaining = Math.max(0, DAILY_FREE_SIGNAL_ATTEMPTS - freeUsed);
    const bonusAttempts = Math.max(0, Math.floor(quotaRow.bonusAttempts));

    if (this.activeSignalGenerations.has(userId)) {
      return {
        allowed: false,
        consumed: false,
        isUnlimited: false,
        remaining: bonusAttempts,
        dailyFreeAvailable: freeRemaining,
        bonusAttempts,
        totalRemaining: freeRemaining + bonusAttempts,
        reservationId: null,
        reason: 'GENERATION_IN_PROGRESS',
      };
    }

    const utc = nowUtc(nowMs);
    const creditRow = this.ensureDailyCreditRow(userId, nowMs);

    // 1. Always consume daily free attempts (10/day Africa/Algiers) first
    if (freeRemaining > 0) {
      const reservationId = crypto.randomUUID();
      this.activeSignalGenerations.set(userId, { reservationId, source: 'DAILY_FREE' });
      quotaRow.dailyFreeUsed = freeUsed + 1;
      quotaRow.updatedAtUtc = utc;
      this.db.signalCredits[userId] = {
        ...creditRow,
        dailyDateUtc: quotaRow.dailyDateAlgiers,
        dailyFreeUsed: quotaRow.dailyFreeUsed,
        used: Math.max(0, Math.floor(creditRow.used)) + 1,
        updatedAtUtc: utc,
      };
      this.persist();
      const nextFree = freeRemaining - 1;
      return {
        allowed: true,
        consumed: true,
        source: 'DAILY_FREE',
        isUnlimited: false,
        remaining: bonusAttempts,
        dailyFreeAvailable: nextFree,
        bonusAttempts,
        totalRemaining: nextFree + bonusAttempts,
        reservationId,
      };
    }

    // 2. Fall back to bonus attempts (from verified AdMob SSV or admin grant) — NEVER touches GOLD coins!
    if (bonusAttempts > 0) {
      const reservationId = crypto.randomUUID();
      this.activeSignalGenerations.set(userId, { reservationId, source: 'BONUS_ATTEMPT' });
      quotaRow.bonusAttempts = bonusAttempts - 1;
      quotaRow.updatedAtUtc = utc;
      this.db.signalCredits[userId] = {
        ...creditRow,
        used: Math.max(0, Math.floor(creditRow.used)) + 1,
        updatedAtUtc: utc,
      };
      this.persist();
      const nextBonus = bonusAttempts - 1;
      return {
        allowed: true,
        consumed: true,
        source: 'BONUS_ATTEMPT',
        isUnlimited: false,
        remaining: nextBonus,
        dailyFreeAvailable: 0,
        bonusAttempts: nextBonus,
        totalRemaining: nextBonus,
        reservationId,
      };
    }

    return {
      allowed: false,
      consumed: false,
      isUnlimited: false,
      remaining: 0,
      dailyFreeAvailable: 0,
      bonusAttempts: 0,
      totalRemaining: 0,
      reservationId: null,
      reason: 'NO_CREDITS',
    };
  }

  /**
   * Releases the double-click generation lock for a user.
   * When `refund === true` (API error, server failure, or dropped connection), restores the exact reserved attempt.
   */
  releaseSignalGenerationLock(userId: string, reservationId: string | null, refund = false): void {
    if (!reservationId) return;
    const lock = this.activeSignalGenerations.get(userId);
    if (!lock || lock.reservationId !== reservationId) return;
    this.activeSignalGenerations.delete(userId);
    if (refund) {
      const utc = nowUtc();
      const quotaRow = this.db.dailyQuotas[userId];
      const creditRow = this.db.signalCredits[userId];
      if (quotaRow) {
        if (lock.source === 'DAILY_FREE') {
          quotaRow.dailyFreeUsed = Math.max(0, Math.floor(quotaRow.dailyFreeUsed) - 1);
          quotaRow.updatedAtUtc = utc;
        } else if (lock.source === 'BONUS_ATTEMPT' || lock.source === 'REWARDED_CREDIT') {
          quotaRow.bonusAttempts = Math.max(0, Math.floor(quotaRow.bonusAttempts) + 1);
          quotaRow.updatedAtUtc = utc;
        }
      }
      if (creditRow) {
        this.db.signalCredits[userId] = {
          ...creditRow,
          ...(quotaRow ? { dailyFreeUsed: quotaRow.dailyFreeUsed } : {}),
          used: Math.max(0, Math.floor(creditRow.used) - 1),
          updatedAtUtc: utc,
        };
      }
      this.persist();
    }
  }

  // ── Account Deletion & Privacy Requests (Google Play Readiness) ─────────
  private hashEmailMarker(email: string): string {
    return `deleted-${sha256(normalizeEmail(email)).slice(0, 12)}@redacted.invalid`;
  }

  deleteUserAccount(
    userId: string,
    reason = '',
    nowMs = Date.now(),
    source: DeletionRequestSource = 'IN_APP',
  ): { ok: boolean; error?: string; redactedEmail?: string; record?: AccountDeletionRequestDto } {
    const user = this.db.users.find((u) => u.id === userId);
    if (!user) return { ok: false, error: 'USER_NOT_FOUND' };
    if (user.role === 'ADMIN') {
      const activeAdmins = this.db.users.filter((u) => u.role === 'ADMIN' && u.accountStatus === 'ACTIVE');
      if (activeAdmins.length <= 1) {
        return { ok: false, error: 'CANNOT_DELETE_LAST_ADMIN' };
      }
    }

    const utc = nowUtc(nowMs);
    const emailHashMarker = this.hashEmailMarker(user.email);

    // 1. Delete user identity, profile, credentials, sessions, reset tokens, notifications, signal history & credits
    this.db.users = this.db.users.filter((u) => u.id !== userId);
    this.db.profiles = this.db.profiles.filter((p) => p.userId !== userId);
    this.db.subscriptions = this.db.subscriptions.filter((s) => s.userId !== userId);
    this.db.sessions = this.db.sessions.filter((s) => s.userId !== userId);
    this.db.passwordResetTokens = this.db.passwordResetTokens.filter((t) => t.userId !== userId);
    this.db.notifications = this.db.notifications.filter((n) => n.userId !== userId);
    this.db.signalHistory = this.db.signalHistory.filter((h) => h.userId !== userId);
    this.db.adminUsers = this.db.adminUsers.filter((a) => a.userId !== userId);
    this.activeSignalGenerations.delete(userId);
    delete this.db.signalCredits[userId];
    delete this.db.dailyQuotas[userId];
    this.db.adRewardEvents = this.db.adRewardEvents.filter((e) => e.userId !== userId);

    // 2. Redact PII on accounting / anti-double-spend records (keep TXID hash/amount integrity for fraud prevention)
    for (const req of this.db.manualPaymentRequests) {
      if (req.userId === userId) {
        req.userId = emailHashMarker;
        req.userName = 'Compte supprimé';
        req.userEmail = emailHashMarker;
      }
    }
    for (const inv of this.db.paymentInvoices) {
      if (inv.userId === userId) {
        inv.userId = emailHashMarker;
      }
    }
    for (const tx of this.db.paymentTransactions) {
      if (tx.userId === userId) {
        tx.userId = emailHashMarker;
      }
    }
    for (const gtx of this.db.goldTransactions) {
      if (gtx.userId === userId) {
        gtx.userId = emailHashMarker;
        gtx.username = 'Deleted account';
        gtx.email = emailHashMarker;
      }
    }

    // 3. Mark any pending deletion requests for this user as completed & redact email
    for (const dr of this.db.deletionRequests) {
      if (dr.userId === userId || normalizeEmail(dr.email) === normalizeEmail(user.email)) {
        dr.userId = null;
        dr.email = emailHashMarker;
        if (dr.status === 'PENDING') {
          dr.status = 'COMPLETED';
          dr.resolvedAtUtc = utc;
          dr.resolvedBy = source === 'IN_APP' ? 'self-service' : 'admin';
          dr.resolutionNote = 'Compte et données personnelles supprimés.';
        }
      }
    }

    // 4. Append minimal anonymized completion record
    const record: AccountDeletionRequestDto = {
      id: `del_${crypto.randomUUID()}`,
      email: emailHashMarker,
      userId: null,
      reason: reason.trim().slice(0, 400),
      status: 'COMPLETED',
      source,
      createdAtUtc: utc,
      resolvedAtUtc: utc,
      resolvedBy: source === 'IN_APP' ? 'self-service' : 'admin',
      resolutionNote: 'Compte supprimé définitivement.',
    };
    this.db.deletionRequests.unshift(record);
    if (this.db.deletionRequests.length > 500) {
      this.db.deletionRequests = this.db.deletionRequests.slice(0, 500);
    }

    this.persist();
    return { ok: true, redactedEmail: emailHashMarker, record };
  }

  createDeletionRequest(input: {
    email: string;
    reason?: string;
    source: DeletionRequestSource;
    nowMs?: number;
  }): AccountDeletionRequestDto {
    const nowMs = input.nowMs ?? Date.now();
    const utc = nowUtc(nowMs);
    const email = normalizeEmail(input.email);
    const user = this.db.users.find((u) => u.email === email) ?? null;

    const reqDto: AccountDeletionRequestDto = {
      id: `del_${crypto.randomUUID()}`,
      email,
      userId: user?.id ?? null,
      reason: (input.reason ?? '').trim().slice(0, 500),
      status: 'PENDING',
      source: input.source,
      createdAtUtc: utc,
      resolvedAtUtc: null,
      resolvedBy: null,
      resolutionNote: '',
    };

    this.db.deletionRequests.unshift(reqDto);
    if (this.db.deletionRequests.length > 500) {
      this.db.deletionRequests = this.db.deletionRequests.slice(0, 500);
    }

    // Notify ONLY active administrators (strictly isolated via ADMIN_ONLY_NOTIFICATION_KINDS)
    const admins = this.db.users.filter((u) => u.role === 'ADMIN' && u.accountStatus === 'ACTIVE');
    for (const adm of admins) {
      this.pushNotification(
        adm.id,
        'DELETION_REQUEST_SUBMITTED',
        'Demande de suppression de compte',
        `Demande web reçue (${input.source}) pour ${email}. À traiter dans l’onglet Suppressions.`,
        nowMs,
        reqDto.id,
      );
    }

    this.persist();
    return { ...reqDto };
  }

  listDeletionRequests(): AccountDeletionRequestDto[] {
    return this.db.deletionRequests.map((d) => ({ ...d }));
  }

  adminResolveDeletionRequest(
    admin: PublicUserDto,
    requestId: string,
    decision: 'COMPLETE' | 'REJECT',
    note: string,
    nowMs = Date.now(),
  ): { ok: boolean; error?: string; request?: AccountDeletionRequestDto } {
    const target = this.db.deletionRequests.find((r) => r.id === requestId);
    if (!target) return { ok: false, error: 'REQUEST_NOT_FOUND' };
    if (target.status !== 'PENDING') return { ok: false, error: 'ALREADY_RESOLVED' };

    const utc = nowUtc(nowMs);
    if (decision === 'COMPLETE') {
      const matchedUser =
        (target.userId ? this.db.users.find((u) => u.id === target.userId) : undefined) ??
        this.db.users.find((u) => u.email === normalizeEmail(target.email));

      if (matchedUser) {
        const deleted = this.deleteUserAccount(matchedUser.id, target.reason, nowMs, 'WEB_FORM');
        if (!deleted.ok) {
          return { ok: false, error: deleted.error };
        }
      } else {
        target.email = this.hashEmailMarker(target.email);
        target.userId = null;
        target.status = 'COMPLETED';
        target.resolvedAtUtc = utc;
        target.resolvedBy = admin.email;
        target.resolutionNote = note.trim().slice(0, 300) || 'Aucun compte actif trouvé ; demande clôturée et e-mail anonymisé.';
      }
      this.logAdminAction(
        admin,
        'DELETION_REQUEST_COMPLETED',
        'deletion_request',
        requestId,
        'PENDING',
        `COMPLETED (${note.trim().slice(0, 120)})`,
      );
      this.persist();
      return { ok: true, request: { ...target } };
    }

    target.status = 'REJECTED' as DeletionRequestStatus;
    target.resolvedAtUtc = utc;
    target.resolvedBy = admin.email;
    target.resolutionNote = note.trim().slice(0, 300) || 'Refusée par l’administrateur.';
    this.logAdminAction(
      admin,
      'DELETION_REQUEST_REJECTED',
      'deletion_request',
      requestId,
      'PENDING',
      `REJECTED (${target.resolutionNote})`,
    );
    this.persist();
    return { ok: true, request: { ...target } };
  }
}

export const saasStore = new SaasStore();
