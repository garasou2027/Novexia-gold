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
  RESET_TOKEN_EXPIRY_MS,
  SUBSCRIPTION_DURATION_MS,
  SUBSCRIPTION_PRICE_USD,
  USDT_NETWORKS,
  type AccountStatus,
  type AccountDeletionRequestDto,
  type AdminAuditLogDto,
  type AdMobSettingsDto,
  type AdRewardEventDto,
  type AppDistributionSettingsDto,
  type DeletionRequestSource,
  type DeletionRequestStatus,
  type EntitlementType,
  type ExtraCryptoAsset,
  type ExtraCryptoWalletDto,
  type InvoiceStatus,
  type ManualPaymentRequestDto,
  type NotificationDto,
  type PaymentInvoiceDto,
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
      updatedAtUtc: string;
    }
  >;
  adRewardEvents: AdRewardEventDto[];
  deletionRequests: AccountDeletionRequestDto[];
}

const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const STORE_PATH = path.resolve(process.cwd(), 'data', 'novexia-saas.json');
const BACKUP_DIR = path.resolve(process.cwd(), 'data', 'backups');
const RELEASES_DIR = path.resolve(process.cwd(), 'data', 'releases');
const MAX_BACKUPS = 5;

function nowUtc(nowMs = Date.now()): string {
  return formatDualTimestamp(nowMs).utc;
}

function utcDateKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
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
    manualPaymentRequests: [],
    signalCredits: {},
    adRewardEvents: [],
    deletionRequests: [],
  };
}

export class SaasStore {
  private db: SaasDatabase;
  private readonly diskDisabled: boolean;
  private memUploadedApk: Buffer | null = null;
  private readonly activeSignalGenerations = new Map<
    string,
    { reservationId: string; source: 'DAILY_FREE' | 'REWARDED_CREDIT' | 'ADMIN' }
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
      adsEnabled: !isLifetime,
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
    try {
      if (!fs.existsSync(STORE_PATH)) return emptyDb();
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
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
        manualPaymentRequests: Array.isArray(parsed.manualPaymentRequests)
          ? parsed.manualPaymentRequests
          : [],
        signalCredits:
          parsed.signalCredits && typeof parsed.signalCredits === 'object' && !Array.isArray(parsed.signalCredits)
            ? parsed.signalCredits
            : {},
        adRewardEvents: Array.isArray(parsed.adRewardEvents) ? parsed.adRewardEvents : [],
        deletionRequests: Array.isArray(parsed.deletionRequests) ? parsed.deletionRequests : [],
        extraCryptoWallets: normalizeExtraWallets(parsed.extraCryptoWallets),
      };
    } catch {
      return emptyDb();
    }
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
      const tmp = `${STORE_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2), 'utf8');
      fs.renameSync(tmp, STORE_PATH);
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
    const isAdFreeLifetime =
      effective.entitlementType === 'lifetime' || effective.status === 'AD_FREE';
    const isLegacyActive =
      !isAdFreeLifetime &&
      effective.status === 'ACTIVE' &&
      effective.expiresAtMs !== null &&
      effective.expiresAtMs > nowMs;
    const daysRemaining =
      !isAdFreeLifetime && isLegacyActive && effective.expiresAtMs !== null
        ? Math.max(0, Math.ceil((effective.expiresAtMs - nowMs) / (24 * 60 * 60 * 1000)))
        : 0;
    return {
      id: effective.id,
      userId: effective.userId,
      status: isAdFreeLifetime ? 'AD_FREE' : effective.status,
      entitlementType: isAdFreeLifetime
        ? 'lifetime'
        : effective.entitlementType === 'legacy_subscription'
          ? 'legacy_subscription'
          : 'free',
      planName: isAdFreeLifetime ? 'NOVEXIA AD-FREE' : effective.planName,
      priceUsd: isAdFreeLifetime ? AD_FREE_PRICE_USD : AD_FREE_PRICE_USD,
      adsEnabled: !isAdFreeLifetime,
      isAdFreeLifetime,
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
      expiresAtMs: isAdFreeLifetime ? null : effective.expiresAtMs,
      expiresAtUtc: isAdFreeLifetime ? null : effective.expiresAtUtc,
      daysRemaining,
      // Strict new rule: never treat legacy active as lifetime AD-FREE automatically
      isPremiumActive: isAdFreeLifetime,
      isExpiringSoon: false,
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
    // Lifetime AD-FREE entitlements NEVER expire under any circumstance
    if (sub.entitlementType === 'lifetime' || sub.status === 'AD_FREE') {
      sub.adsEnabled = false;
      sub.expiresAtMs = null;
      sub.expiresAtUtc = null;
      return sub;
    }
    // Legacy migrated subscriptions are kept read-only (never auto-converted to AD-FREE)
    if (sub.status === 'ACTIVE' && sub.expiresAtMs !== null && sub.expiresAtMs <= nowMs) {
      sub.legacyStatus = 'EXPIRED';
      sub.status = 'FREE';
      sub.entitlementType = 'free';
      sub.updatedAtUtc = nowUtc(nowMs);
      this.pushNotification(
        sub.userId,
        'SUBSCRIPTION_EXPIRED',
        'Ancien abonnement expiré',
        'Votre ancien accès mensuel a expiré. Votre compte est désormais au statut FREE (1 tentative quotidienne gratuite). Option disponible : NOVEXIA AD-FREE à vie (15 USD paiement unique).',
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

  // ── Subscriptions & Lifetime AD-FREE Entitlement ────────────────
  getSubscription(userId: string, nowMs = Date.now()): SubscriptionDto {
    let sub = this.db.subscriptions.find((s) => s.userId === userId);
    if (!sub) {
      sub = {
        id: `sub_${crypto.randomUUID()}`,
        userId,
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
    return this.getSubscription(userId, nowMs).isAdFreeLifetime;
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
    let sub = this.db.subscriptions.find((s) => s.userId === userId);
    if (!sub) {
      this.getSubscription(userId, nowMs);
      sub = this.db.subscriptions.find((s) => s.userId === userId)!;
    }
    const utc = nowUtc(nowMs);
    sub.status = 'AD_FREE';
    sub.entitlementType = 'lifetime';
    sub.planName = 'NOVEXIA AD-FREE';
    sub.priceUsd = AD_FREE_PRICE_USD;
    sub.adsEnabled = false;
    sub.purchasedAtMs = nowMs;
    sub.purchasedAtUtc = utc;
    sub.paymentId = meta.paymentId ?? sub.paymentId ?? null;
    sub.network = meta.network ?? sub.network ?? null;
    sub.txId = meta.txId ?? sub.txId ?? null;
    sub.amountPaidUsdt = meta.amountPaidUsdt ?? AD_FREE_PRICE_USD;
    sub.startAtMs = nowMs;
    sub.startAtUtc = utc;
    sub.expiresAtMs = null;
    sub.expiresAtUtc = null;
    sub.lastRenewedAtUtc = utc;
    if (meta.note !== undefined) sub.adminNote = meta.note;
    sub.updatedAtUtc = utc;
    return sub;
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
      const sub = this.activateAdFreeLifetimeInternal(
        inv.userId,
        {
          paymentId: inv.id,
          network: input.network,
          txId: txLower,
          amountPaidUsdt: input.amountUsdt,
          note: `AD-FREE activé via blockchain (${input.network})`,
        },
        nowMs,
      );
      this.pushNotification(
        inv.userId,
        'PAYMENT_CONFIRMED',
        'Paiement USDT confirmé',
        `${input.amountUsdt.toFixed(2)} USDT (${input.network}) confirmé sur la blockchain (${input.confirmations} confirmations).`,
        nowMs,
      );
      this.pushNotification(
        inv.userId,
        'AD_FREE_ACTIVATED',
        'NOVEXIA AD-FREE activé à vie',
        'Toutes les publicités sont définitivement supprimées sur votre compte. Vous conservez votre tentative quotidienne gratuite.',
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
      this.activateAdFreeLifetimeInternal(
        targetUserId,
        {
          paymentId: sub.paymentId ?? `adm_grant_${crypto.randomUUID()}`,
          network: sub.network,
          txId: sub.txId,
          amountPaidUsdt: sub.amountPaidUsdt ?? AD_FREE_PRICE_USD,
          note: patch.note || `AD-FREE à vie accordé par ${admin.email}`,
        },
        nowMs,
      );
      this.pushNotification(
        targetUserId,
        'AD_FREE_ACTIVATED',
        'NOVEXIA AD-FREE activé à vie',
        'L’administrateur a activé votre accès AD-FREE permanent. Toutes les publicités sont désactivées.',
        nowMs,
      );
    } else if (patch.action === 'REVOKE_AD_FREE') {
      sub.status = 'FREE';
      sub.entitlementType = 'free';
      sub.adsEnabled = true;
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
      sub.adsEnabled = true;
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
      this.activateAdFreeLifetimeInternal(
        inv.userId,
        {
          paymentId: inv.id,
          network: inv.network,
          txId: inv.submittedTxHash,
          amountPaidUsdt: inv.expectedAmountUsdt,
          note: note || 'Confirmé manuellement par admin',
        },
        nowMs,
      );
      this.pushNotification(
        inv.userId,
        'PAYMENT_CONFIRMED',
        'Paiement confirmé par l’administrateur',
        `Votre paiement ${inv.expectedAmountUsdt.toFixed(2)} USDT (${inv.network}) a été vérifié et validé. NOVEXIA AD-FREE est activé à vie.`,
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
    legacyActiveSubscriptions: number;
    activePremium: number;
    expiredSubscriptions: number;
    totalPaymentRequests: number;
    pendingPayments: number;
    approvedPayments: number;
    rejectedPayments: number;
    confirmedPayments: number;
    totalAdFreeRevenueUsdt: number;
    totalRevenueUsdt: number;
    revenueHistory: Array<{ dateUtc: string; network: UsdtNetwork; amountUsdt: number; userEmail: string; txHash: string | null }>;
  } {
    const clients = this.db.users.filter((u) => u.role === 'USER');
    let adFreeClients = 0;
    let freeClients = 0;
    let legacyActiveSubscriptions = 0;
    let expiredSubscriptions = 0;
    for (const u of clients) {
      const s = this.getSubscription(u.id, nowMs);
      if (s.isAdFreeLifetime) {
        adFreeClients += 1;
      } else {
        freeClients += 1;
        if (s.status === 'ACTIVE') legacyActiveSubscriptions += 1;
        else if (s.status === 'EXPIRED') expiredSubscriptions += 1;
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

    const adFreeRevenueManual = approvedManual.reduce((acc, r) => acc + r.amountUsdt, 0);
    const adFreeRevenueInvoices = confirmedInvoices.reduce((acc, i) => acc + i.expectedAmountUsdt, 0);
    const totalAdFreeRevenueUsdt = Math.round((adFreeRevenueManual + adFreeRevenueInvoices) * 100) / 100;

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
      legacyActiveSubscriptions,
      activePremium: adFreeClients,
      expiredSubscriptions,
      totalPaymentRequests,
      pendingPayments,
      approvedPayments,
      rejectedPayments,
      confirmedPayments: approvedPayments,
      totalAdFreeRevenueUsdt,
      totalRevenueUsdt: totalAdFreeRevenueUsdt,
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
    nowMs?: number;
  }):
    | { request: ManualPaymentRequestDto; subscription: SubscriptionDto }
    | { error: 'NETWORK_UNAVAILABLE' | 'USER_NOT_FOUND' | 'TX_ALREADY_USED' | 'DUPLICATE_PENDING' } {
    const nowMs = input.nowMs ?? Date.now();
    const user = this.findUserById(input.userId);
    if (!user) return { error: 'USER_NOT_FOUND' };

    const wallet = this.getWallet(input.network);
    if (!wallet.enabled || !wallet.configured || !wallet.address) {
      return { error: 'NETWORK_UNAVAILABLE' };
    }

    const txLower = input.txId.trim().toLowerCase();
    // Anti-double-spend across confirmed blockchain transactions AND approved manual requests
    if (
      this.isTxAlreadyUsed(input.network, txLower) ||
      this.db.manualPaymentRequests.some(
        (r) => r.network === input.network && r.txId.toLowerCase() === txLower && r.status === 'APPROVED',
      )
    ) {
      return { error: 'TX_ALREADY_USED' };
    }
    if (
      this.db.manualPaymentRequests.some(
        (r) => r.network === input.network && r.txId.toLowerCase() === txLower && r.status === 'PENDING_VALIDATION',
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
      amountUsdt: AD_FREE_PRICE_USD,
      txId: txLower,
      explorerTxUrl: buildExplorerTxUrl(input.network, txLower),
      status: 'PENDING_VALIDATION',
      chainVerified: false,
      chainCheckStatus: 'NOT_CHECKED',
      chainCheckSummary: 'Non vérifié sur la blockchain — validation administrateur requise.',
      chainConfirmations: 0,
      chainAmountUsdt: null,
      rejectionReason: '',
      reviewNote: '',
      reviewedBy: null,
      reviewedAtUtc: null,
      entitlementType: 'lifetime',
      subscriptionStartAtUtc: null,
      subscriptionExpiresAtUtc: null,
      createdAtMs: nowMs,
      createdAtUtc: utc,
    };

    // Never auto-activate AD-FREE on TXID submission!
    this.db.manualPaymentRequests.unshift(reqDto);
    if (this.db.manualPaymentRequests.length > 500) {
      this.db.manualPaymentRequests = this.db.manualPaymentRequests.slice(0, 500);
    }

    const sub = this.db.subscriptions.find((s) => s.userId === user.id);
    if (sub && sub.entitlementType !== 'lifetime' && sub.status !== 'AD_FREE') {
      sub.status = 'PENDING_PAYMENT';
      sub.updatedAtUtc = utc;
    }

    // Notify client that request was recorded as pending validation
    this.pushNotification(
      user.id,
      'PAYMENT_RECEIVED',
      'Preuve de paiement envoyée',
      `Votre TXID ${input.network} (${AD_FREE_PRICE_USD.toFixed(2)} USDT — AD-FREE à vie) est EN ATTENTE de validation par l’administrateur.`,
      nowMs,
      reqDto.id,
    );

    // Notify ALL administrators immediately
    const admins = this.db.users.filter((u) => u.role === 'ADMIN' && u.accountStatus === 'ACTIVE');
    for (const adm of admins) {
      this.pushNotification(
        adm.id,
        'PAYMENT_REQUEST_SUBMITTED',
        'Nouvelle demande AD-FREE (15 USDT)',
        `${user.fullName} (${user.email}) — ${AD_FREE_PRICE_USD.toFixed(2)} USDT sur ${meta.chainName} · TXID: ${txLower.slice(0, 14)}…`,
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
    | { error: 'NOT_FOUND' | 'ALREADY_PROCESSED' | 'TX_ALREADY_USED' | 'REASON_REQUIRED' } {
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
        'Paiement refusé',
        `Votre demande ${req.amountUsdt.toFixed(2)} USDT (${req.network}) a été refusée. Motif : ${cleanReason}`,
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

    // APPROVE path — strict anti-double-spend check!
    if (
      this.isTxAlreadyUsed(req.network, req.txId) ||
      this.db.manualPaymentRequests.some(
        (r) =>
          r.id !== req.id &&
          r.network === req.network &&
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
      fromAddress: 'manual-admin-approved',
      toAddress: req.walletAddress,
      amountUsdt: req.amountUsdt,
      confirmations: req.chainConfirmations,
      blockNumber: null,
      status: 'CONFIRMED',
      summary: req.chainVerified
        ? `Vérifié sur la blockchain (${req.chainConfirmations} conf.) et approuvé par ${admin.email}`
        : `Approuvé manuellement après contrôle par ${admin.email}`,
      verifiedAtUtc: utc,
    });

    const sub = this.activateAdFreeLifetimeInternal(
      req.userId,
      {
        paymentId: req.id,
        network: req.network,
        txId: req.txId.toLowerCase(),
        amountPaidUsdt: req.amountUsdt,
        note: cleanReason || `NOVEXIA AD-FREE à vie (${req.network}) approuvé par ${admin.email}`,
      },
      nowMs,
    );

    req.status = 'APPROVED';
    req.entitlementType = 'lifetime';
    req.reviewNote = cleanReason;
    req.reviewedBy = admin.email;
    req.reviewedAtUtc = utc;
    req.subscriptionStartAtUtc = sub.purchasedAtUtc;
    req.subscriptionExpiresAtUtc = null;

    this.pushNotification(
      req.userId,
      'PAYMENT_APPROVED',
      'Paiement AD-FREE approuvé',
      `Votre paiement unique de ${req.amountUsdt.toFixed(2)} USDT (${req.chainName}) a été validé par l’administrateur.`,
      nowMs,
      req.id,
    );
    this.pushNotification(
      req.userId,
      'AD_FREE_ACTIVATED',
      'NOVEXIA AD-FREE activé à vie',
      'Toutes les publicités sont définitivement supprimées sur votre compte. Vous conservez 1 tentative quotidienne gratuite.',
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
        entitlementType: 'lifetime',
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

  // ── Rewarded Ad Signal Credits & Daily Free Attempt ──────────────
  private ensureDailyCreditRow(userId: string, nowMs = Date.now()) {
    const today = utcDateKey(nowMs);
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
    const user = this.db.users.find((u) => u.id === userId);
    const sub = this.getSubscription(userId, nowMs);
    const isAdmin = user?.role === 'ADMIN';
    const isAdFreeLifetime = sub.isAdFreeLifetime;
    const row = this.ensureDailyCreditRow(userId, nowMs);
    const dailyFreeUsed = Math.max(0, Math.floor(row.dailyFreeUsed ?? 0));
    const dailyFreeAvailable = Math.max(0, DAILY_FREE_SIGNAL_ATTEMPTS - dailyFreeUsed);
    const available = Math.max(0, Math.floor(row.available));
    return {
      userId,
      available,
      adsWatched: Math.max(0, Math.floor(row.adsWatched)),
      earned: Math.max(0, Math.floor(row.earned)),
      used: Math.max(0, Math.floor(row.used)),
      dailyDateUtc: row.dailyDateUtc ?? utcDateKey(nowMs),
      dailyFreeLimit: DAILY_FREE_SIGNAL_ATTEMPTS,
      dailyFreeUsed,
      dailyFreeAvailable,
      dailyRewardsEarned: Math.max(0, Math.floor(row.dailyRewardsEarned ?? 0)),
      dailyRewardsLimit: MAX_DAILY_AD_REWARDS,
      totalAvailableToday: isAdmin ? 9999 : dailyFreeAvailable + available,
      isAdFreeLifetime,
      adsEnabled: !isAdFreeLifetime && !isAdmin,
      // Strict new rule: ONLY ADMIN is unlimited; AD_FREE keeps 1 daily free attempt
      isUnlimited: Boolean(isAdmin),
      updatedAtUtc: row.updatedAtUtc,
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

    // Enforce zero-ads policy for AD_FREE lifetime accounts
    const sub = this.getSubscription(user.id, nowMs);
    if (sub.isAdFreeLifetime) {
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
        reason: 'AD_FREE_NO_ADS',
      };
    }

    const current = this.ensureDailyCreditRow(user.id, nowMs);
    const dailyRewardsEarned = Math.max(0, Math.floor(current.dailyRewardsEarned ?? 0));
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

    // Grant EXACTLY +1 attempt per verified rewarded ad completion
    this.db.signalCredits[user.id] = {
      available: Math.max(0, Math.floor(current.available)) + 1,
      adsWatched: Math.max(0, Math.floor(current.adsWatched)) + 1,
      earned: Math.max(0, Math.floor(current.earned)) + 1,
      used: Math.max(0, Math.floor(current.used)),
      dailyDateUtc: utcDateKey(nowMs),
      dailyFreeUsed: Math.max(0, Math.floor(current.dailyFreeUsed ?? 0)),
      dailyRewardsEarned: dailyRewardsEarned + 1,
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

    this.pushNotification(
      user.id,
      'SUBSCRIPTION_ACTIVATED',
      '+1 tentative de signal XAUUSD',
      `Publicité récompensée vérifiée (${dailyRewardsEarned + 1}/${MAX_DAILY_AD_REWARDS} aujourd’hui). 1 tentative ajoutée à votre solde.`,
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

  /**
   * Atomically reserves & deducts EXACTLY 1 signal attempt when a generation is accepted.
   * - ADMIN: unlimited, 0 deduction.
   * - FREE & AD_FREE: consumes the 1 daily free attempt first; FREE may also consume SSV rewarded credits.
   * - AD_FREE does NOT grant unlimited signals.
   * - Concurrent double-click: blocked with GENERATION_IN_PROGRESS.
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
        reservationId: null,
        reason: 'AUTH_REQUIRED',
      };
    }
    if (user.role === 'ADMIN') {
      return {
        allowed: true,
        consumed: false,
        source: 'ADMIN',
        isUnlimited: true,
        remaining: null,
        dailyFreeAvailable: DAILY_FREE_SIGNAL_ATTEMPTS,
        reservationId: null,
      };
    }

    const row = this.ensureDailyCreditRow(userId, nowMs);
    const dailyFreeUsed = Math.max(0, Math.floor(row.dailyFreeUsed ?? 0));
    const dailyFreeAvailable = Math.max(0, DAILY_FREE_SIGNAL_ATTEMPTS - dailyFreeUsed);
    const available = Math.max(0, Math.floor(row.available));

    if (this.activeSignalGenerations.has(userId)) {
      return {
        allowed: false,
        consumed: false,
        isUnlimited: false,
        remaining: available,
        dailyFreeAvailable,
        reservationId: null,
        reason: 'GENERATION_IN_PROGRESS',
      };
    }

    // 1. Always use the 1 free daily attempt first (both FREE & AD_FREE)
    if (dailyFreeAvailable > 0) {
      const reservationId = crypto.randomUUID();
      this.activeSignalGenerations.set(userId, { reservationId, source: 'DAILY_FREE' });
      this.db.signalCredits[userId] = {
        ...row,
        dailyDateUtc: utcDateKey(nowMs),
        dailyFreeUsed: dailyFreeUsed + 1,
        used: Math.max(0, Math.floor(row.used)) + 1,
        updatedAtUtc: nowUtc(nowMs),
      };
      this.persist();
      return {
        allowed: true,
        consumed: true,
        source: 'DAILY_FREE',
        isUnlimited: false,
        remaining: available,
        dailyFreeAvailable: dailyFreeAvailable - 1,
        reservationId,
      };
    }

    // 2. Fall back to SSV-verified rewarded credits (earned while FREE)
    if (available > 0) {
      const reservationId = crypto.randomUUID();
      this.activeSignalGenerations.set(userId, { reservationId, source: 'REWARDED_CREDIT' });
      this.db.signalCredits[userId] = {
        ...row,
        available: available - 1,
        used: Math.max(0, Math.floor(row.used)) + 1,
        updatedAtUtc: nowUtc(nowMs),
      };
      this.persist();
      return {
        allowed: true,
        consumed: true,
        source: 'REWARDED_CREDIT',
        isUnlimited: false,
        remaining: available - 1,
        dailyFreeAvailable: 0,
        reservationId,
      };
    }

    return {
      allowed: false,
      consumed: false,
      isUnlimited: false,
      remaining: 0,
      dailyFreeAvailable: 0,
      reservationId: null,
      reason: 'NO_CREDITS',
    };
  }

  /**
   * Releases the double-click generation lock for a user.
   * Only refunds if `refund === true` (e.g., validation failed BEFORE pipeline actually started).
   */
  releaseSignalGenerationLock(userId: string, reservationId: string | null, refund = false): void {
    if (!reservationId) return;
    const lock = this.activeSignalGenerations.get(userId);
    if (!lock || lock.reservationId !== reservationId) return;
    this.activeSignalGenerations.delete(userId);
    if (refund) {
      const row = this.db.signalCredits[userId];
      if (row) {
        if (lock.source === 'DAILY_FREE') {
          this.db.signalCredits[userId] = {
            ...row,
            dailyFreeUsed: Math.max(0, Math.floor(row.dailyFreeUsed ?? 0) - 1),
            used: Math.max(0, Math.floor(row.used) - 1),
            updatedAtUtc: nowUtc(),
          };
        } else if (lock.source === 'REWARDED_CREDIT') {
          this.db.signalCredits[userId] = {
            ...row,
            available: Math.max(0, Math.floor(row.available)) + 1,
            used: Math.max(0, Math.floor(row.used) - 1),
            updatedAtUtc: nowUtc(),
          };
        }
        this.persist();
      }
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
