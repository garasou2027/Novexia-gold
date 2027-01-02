import type {
  AccountDeletionRequestDto,
  AdminAuditLogDto,
  AdminClientAdsStatusDto,
  AdminClientGoldDto,
  AdminClientQuotaDto,
  AdminGoldSummaryDto,
  AdMobMode,
  AdMobSettingsDto,
  AdRewardEventDto,
  AppDistributionSettingsDto,
  AuthSessionPayload,
  DailyQuotaDto,
  ExtraCryptoAsset,
  ExtraCryptoWalletDto,
  GoldTransactionDto,
  GoldTransactionType,
  ManualPaymentRequestDto,
  NotificationDto,
  PaymentInvoiceDto,
  PaymentSettingsDto,
  PaymentTransactionDto,
  ProfileDto,
  PublicAdMobConfigDto,
  PublicAppDistributionDto,
  PublicUserDto,
  SavedSignalDto,
  SignalCreditsDto,
  SubscriptionDto,
  SupportedAssistantLang,
  TradingAssistantMessage,
  TradingAssistantResponseDto,
  TradingAssistantSnapshotInput,
  UsdtNetwork,
  WalletSettingDto,
} from '../saas/types.ts';
import {
  apiUrl,
  classifyFetchFailure,
  fetchWithRetry,
  getFetchCredentials,
  parseJsonResponseSafely,
} from '../config/apiConfig.ts';

// Strictly held in JS memory only (never stored in localStorage/sessionStorage)
let inMemoryToken: string | null = null;
let onSubscriptionBlockedCb: ((status: string, message: string) => void) | null = null;

export function setSessionToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'novexia-web',
  };
  if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
  }
  return headers;
}

export function registerSubscriptionBlockedHandler(cb: (status: string, message: string) => void): void {
  onSubscriptionBlockedCb = cb;
}

export function notifySubscriptionBlocked(status: string, message: string): void {
  onSubscriptionBlockedCb?.(status, message);
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function saasFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const fullUrl = apiUrl(url);
  let response: Response;
  try {
    response = await fetchWithRetry(
      fullUrl,
      {
        ...init,
        credentials: getFetchCredentials(),
        headers: {
          Accept: 'application/json',
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...getAuthHeaders(),
          ...(init?.headers ?? {}),
        },
      },
      {
        timeoutMs: url.includes('/assistant/chat') ? 22_000 : 15_000,
        retries: url === '/api/saas/overview' || url === '/api/saas/auth/session' ? 2 : 1,
      },
    );
  } catch (err) {
    throw classifyFetchFailure(err);
  }
  const data = await parseJsonResponseSafely<
    T & {
      error?: string;
      message?: string;
      subscriptionStatus?: string;
    }
  >(response);
  if (!response.ok) {
    if (response.status === 402) {
      notifySubscriptionBlocked(data.subscriptionStatus ?? 'EXPIRED', data.message ?? 'Abonnement requis.');
    }
    throw new ApiHttpError(
      response.status,
      data.error ?? `HTTP_${response.status}`,
      data.message ?? data.error ?? `Erreur HTTP ${response.status}`,
    );
  }
  return data;
}

export interface PublicOverviewDto {
  brand: string;
  instrument: string;
  priceUsd: number;
  billingType?: 'one_time_lifetime';
  durationDays: number | null;
  dailyFreeAttempts?: number;
  maxDailyAdRewards?: number;
  networks: Array<{
    network: UsdtNetwork;
    chainName: string;
    enabled: boolean;
    configured: boolean;
    tokenContract: string;
  }>;
  adminBootstrapRequired: boolean;
  smtpConfigured: boolean;
  appDistribution: PublicAppDistributionDto;
  adMob?: PublicAdMobConfigDto;
  paymentsEnabled?: boolean;
}

export interface AdminStatsDto {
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
  revenueHistory: Array<{
    dateUtc: string;
    network: UsdtNetwork;
    amountUsdt: number;
    userEmail: string;
    txHash: string | null;
  }>;
}

export const saasApi = {
  getOverview(): Promise<PublicOverviewDto> {
    return saasFetch('/api/saas/overview');
  },

  register(input: {
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
    website?: string;
  }): Promise<AuthSessionPayload & { emailVerificationNotice?: string }> {
    return saasFetch('/api/saas/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  login(email: string, password: string): Promise<AuthSessionPayload> {
    return saasFetch('/api/saas/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  loginWithGoogleIdToken(idToken: string): Promise<AuthSessionPayload> {
    return saasFetch('/api/saas/auth/google', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
    });
  },

  loginWithFirebaseIdToken(idToken: string, fullName?: string): Promise<AuthSessionPayload> {
    return saasFetch('/api/saas/auth/firebase', {
      method: 'POST',
      body: JSON.stringify({ idToken, fullName }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return saasFetch('/api/saas/auth/logout', { method: 'POST' });
  },

  getSession(): Promise<({ authenticated: true } & AuthSessionPayload) | { authenticated: false }> {
    return saasFetch('/api/saas/auth/session');
  },

  getMe(): Promise<AuthSessionPayload> {
    return saasFetch('/api/saas/auth/me');
  },

  verifyEmail(token: string): Promise<{ ok: boolean; user: PublicUserDto }> {
    return saasFetch('/api/saas/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  },

  forgotPassword(email: string): Promise<{ ok: boolean; smtpConfigured: boolean; message: string }> {
    return saasFetch('/api/saas/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  resetPassword(input: {
    token: string;
    newPassword: string;
    confirmPassword: string;
  }): Promise<{ ok: boolean; message: string }> {
    return saasFetch('/api/saas/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateProfile(patch: Partial<Pick<ProfileDto, 'displayName' | 'preferredTimeframe' | 'timezone'>>): Promise<{ profile: ProfileDto }> {
    return saasFetch('/api/saas/profile', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  getNotifications(): Promise<{ notifications: NotificationDto[]; unreadCount: number }> {
    return saasFetch('/api/saas/notifications');
  },

  markNotificationRead(id: string): Promise<{ ok: boolean }> {
    return saasFetch(`/api/saas/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
  },

  markAllNotificationsRead(): Promise<{ ok: boolean }> {
    return saasFetch('/api/saas/notifications/read-all', { method: 'POST' });
  },

  getUserSignals(): Promise<{ signals: SavedSignalDto[] }> {
    return saasFetch('/api/saas/signals');
  },

  getPaymentNetworks(): Promise<{
    paymentsEnabled?: boolean;
    priceUsd: number;
    billingType?: 'subscription_30d' | 'one_time_lifetime';
    durationDays: number | null;
    networks: Array<{
      network: UsdtNetwork;
      chainName: string;
      enabled: boolean;
      configured: boolean;
      address: string;
      tokenContract: string;
      minConfirmations: number;
    }>;
  }> {
    return saasFetch('/api/saas/payments/networks');
  },

  listManualRequests(): Promise<{ requests: ManualPaymentRequestDto[] }> {
    return saasFetch('/api/saas/payments/manual-requests');
  },

  submitManualPaymentRequest(
    network: UsdtNetwork,
    txId: string,
    extra?: { senderWalletAddress?: string; submittedAmountUsdt?: number },
  ): Promise<{ request: ManualPaymentRequestDto; subscription: SubscriptionDto; message: string }> {
    return saasFetch('/api/saas/payments/manual-requests', {
      method: 'POST',
      body: JSON.stringify({
        network,
        txId,
        ...(extra?.senderWalletAddress ? { senderWalletAddress: extra.senderWalletAddress } : {}),
        ...(typeof extra?.submittedAmountUsdt === 'number' ? { submittedAmountUsdt: extra.submittedAmountUsdt } : {}),
      }),
    });
  },

  createInvoice(network: UsdtNetwork): Promise<{ invoice: PaymentInvoiceDto; subscription: SubscriptionDto }> {
    return saasFetch('/api/saas/payments/invoices', {
      method: 'POST',
      body: JSON.stringify({ network }),
    });
  },

  listInvoices(): Promise<{ invoices: PaymentInvoiceDto[] }> {
    return saasFetch('/api/saas/payments/invoices');
  },

  verifyInvoicePayment(
    invoiceId: string,
    txHash: string,
  ): Promise<{
    ok: boolean;
    verificationStatus: string;
    message: string;
    confirmations: number;
    amountUsdt: number;
    invoice: PaymentInvoiceDto;
    subscription: SubscriptionDto;
  }> {
    return saasFetch(`/api/saas/payments/invoices/${encodeURIComponent(invoiceId)}/verify`, {
      method: 'POST',
      body: JSON.stringify({ txHash }),
    });
  },

  // Admin
  getAdminBootstrapStatus(): Promise<{ claimRequired: boolean; envManaged: boolean }> {
    return saasFetch('/api/saas/admin/bootstrap-status');
  },

  claimFirstAdmin(input: {
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
  }): Promise<AuthSessionPayload> {
    return saasFetch('/api/saas/admin/claim', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getAdminStats(): Promise<AdminStatsDto> {
    return saasFetch('/api/saas/admin/stats');
  },

  getAdminUsers(q = ''): Promise<{ users: Array<{ user: PublicUserDto; subscription: SubscriptionDto }> }> {
    return saasFetch(`/api/saas/admin/users?q=${encodeURIComponent(q)}`);
  },

  setAdminUserStatus(userId: string, status: 'ACTIVE' | 'SUSPENDED'): Promise<{ user: PublicUserDto }> {
    return saasFetch(`/api/saas/admin/users/${encodeURIComponent(userId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
  },

  updateAdminSubscription(
    userId: string,
    patch: {
      action: 'GRANT_AD_FREE' | 'REVOKE_AD_FREE' | 'ACTIVATE' | 'EXTEND_DAYS' | 'SET_DATES' | 'SUSPEND' | 'REVOKE';
      days?: number;
      startAtIso?: string;
      expiresAtIso?: string;
      note?: string;
    },
  ): Promise<{ subscription: SubscriptionDto }> {
    return saasFetch(`/api/saas/admin/subscriptions/${encodeURIComponent(userId)}`, {
      method: 'POST',
      body: JSON.stringify(patch),
    });
  },

  getAdminPayments(): Promise<{ invoices: PaymentInvoiceDto[]; transactions: PaymentTransactionDto[] }> {
    return saasFetch('/api/saas/admin/payments');
  },

  getAdminManualRequests(): Promise<{ requests: ManualPaymentRequestDto[]; pendingCount: number }> {
    return saasFetch('/api/saas/admin/manual-requests');
  },

  getAdminPendingCount(): Promise<{ pendingCount: number }> {
    return saasFetch('/api/saas/admin/pending-count');
  },

  verifyAdminManualRequestChain(requestId: string): Promise<{
    ok: boolean;
    verificationStatus: string;
    summary: string;
    request: ManualPaymentRequestDto;
  }> {
    return saasFetch(`/api/saas/admin/manual-requests/${encodeURIComponent(requestId)}/verify-chain`, {
      method: 'POST',
    });
  },

  reviewAdminManualRequest(
    requestId: string,
    decision: 'APPROVE' | 'REJECT',
    reason = '',
  ): Promise<{ request: ManualPaymentRequestDto; subscription: SubscriptionDto }> {
    return saasFetch(`/api/saas/admin/manual-requests/${encodeURIComponent(requestId)}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision, reason }),
    });
  },

  reviewAdminPayment(
    invoiceId: string,
    decision: 'CONFIRM' | 'REJECT',
    note = '',
  ): Promise<{ invoice: PaymentInvoiceDto; subscription: SubscriptionDto }> {
    return saasFetch(`/api/saas/admin/payments/${encodeURIComponent(invoiceId)}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision, note }),
    });
  },

  getAdminWallets(): Promise<{ wallets: WalletSettingDto[] }> {
    return saasFetch('/api/saas/admin/wallets');
  },

  updateAdminWallet(
    network: UsdtNetwork,
    patch: { address?: string; enabled?: boolean; minConfirmations?: number },
  ): Promise<{ wallet: WalletSettingDto }> {
    return saasFetch(`/api/saas/admin/wallets/${encodeURIComponent(network)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  getAdminExtraWallets(): Promise<{ wallets: ExtraCryptoWalletDto[] }> {
    return saasFetch('/api/saas/admin/extra-wallets');
  },

  updateAdminExtraWallet(
    asset: ExtraCryptoAsset,
    patch: { address?: string; enabled?: boolean },
  ): Promise<{ wallet: ExtraCryptoWalletDto }> {
    return saasFetch(`/api/saas/admin/extra-wallets/${encodeURIComponent(asset)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  getAdminAuditLogs(): Promise<{ logs: AdminAuditLogDto[] }> {
    return saasFetch('/api/saas/admin/audit-logs');
  },

  getAdminAppSettings(): Promise<{
    settings: AppDistributionSettingsDto;
    publicDistribution: PublicAppDistributionDto;
  }> {
    return saasFetch('/api/saas/admin/app-settings');
  },

  updateAdminAppSettings(patch: {
    officialSiteUrl?: string;
    apkEnabled?: boolean;
    apkUrl?: string;
    apkOfficialFileName?: string;
    apkVersion?: string;
    apkSizeLabel?: string;
    apkUpdatedAt?: string;
    apkChangelog?: string;
    apkSha256?: string;
  }): Promise<{
    settings: AppDistributionSettingsDto;
    publicDistribution: PublicAppDistributionDto;
  }> {
    return saasFetch('/api/saas/admin/app-settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  verifyAdminApk(apkUrl?: string): Promise<{
    ok: boolean;
    summary: string;
    settings: AppDistributionSettingsDto;
    publicDistribution: PublicAppDistributionDto;
  }> {
    return saasFetch('/api/saas/admin/app-settings/verify-apk', {
      method: 'POST',
      body: JSON.stringify(apkUrl !== undefined ? { apkUrl } : {}),
    });
  },

  async uploadAdminApk(
    file: File,
    meta: { version?: string; updatedAt?: string; changelog?: string; enableNow?: boolean },
  ): Promise<{
    ok: boolean;
    message: string;
    settings: AppDistributionSettingsDto;
    publicDistribution: PublicAppDistributionDto;
  }> {
    const response = await fetchWithRetry(
      apiUrl('/api/saas/admin/app-settings/upload-apk'),
      {
        method: 'POST',
        credentials: getFetchCredentials(),
        headers: {
          ...getAuthHeaders(),
          'Content-Type': 'application/vnd.android.package-archive',
          'X-Apk-Filename': file.name,
          ...(meta.version ? { 'X-Apk-Version': meta.version } : {}),
          ...(meta.updatedAt ? { 'X-Apk-Updated-At': meta.updatedAt } : {}),
          ...(meta.changelog ? { 'X-Apk-Changelog': encodeURIComponent(meta.changelog) } : {}),
          'X-Apk-Enabled': meta.enableNow === false ? 'false' : 'true',
        },
        body: file,
      },
      { timeoutMs: 120_000, retries: 0 },
    );
    const data = await parseJsonResponseSafely<{
      ok?: boolean;
      message?: string;
      error?: string;
      settings: AppDistributionSettingsDto;
      publicDistribution: PublicAppDistributionDto;
    }>(response);
    if (!response.ok) {
      throw new ApiHttpError(
        response.status,
        data.error ?? `HTTP_${response.status}`,
        data.message ?? data.error ?? 'Échec de publication du fichier APK.',
      );
    }
    return {
      ok: Boolean(data.ok),
      message: data.message ?? 'APK publié.',
      settings: data.settings,
      publicDistribution: data.publicDistribution,
    };
  },

  deleteAdminUploadedApk(): Promise<{
    ok: boolean;
    settings: AppDistributionSettingsDto;
    publicDistribution: PublicAppDistributionDto;
  }> {
    return saasFetch('/api/saas/admin/app-settings/uploaded-apk', {
      method: 'DELETE',
    });
  },

  getPublicAdMobConfig(): Promise<{ adMob: PublicAdMobConfigDto }> {
    return saasFetch('/api/saas/admob/config');
  },

  getAdminAdMobSettings(): Promise<{
    settings: AdMobSettingsDto;
    publicConfig: PublicAdMobConfigDto;
  }> {
    return saasFetch('/api/saas/admin/admob');
  },

  updateAdminAdMobSettings(patch: {
    enabled?: boolean;
    mode?: AdMobMode;
    hideForPremium?: boolean;
    bannerEnabled?: boolean;
    interstitialEnabled?: boolean;
    rewardedEnabled?: boolean;
    requireConsent?: boolean;
    androidAppId?: string;
    bannerUnitId?: string;
    interstitialUnitId?: string;
    rewardedUnitId?: string;
    interstitialCooldownSec?: number;
    minNavTransitionsBeforeInterstitial?: number;
    maxInterstitialsPerSession?: number;
  }): Promise<{
    settings: AdMobSettingsDto;
    publicConfig: PublicAdMobConfigDto;
  }> {
    return saasFetch('/api/saas/admin/admob', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  getPublicPaymentStatus(): Promise<{ paymentsEnabled: boolean; updatedAtUtc: string }> {
    return saasFetch('/api/saas/payments/status');
  },

  getAdminPaymentSettings(): Promise<{ settings: PaymentSettingsDto }> {
    return saasFetch('/api/saas/admin/payment-settings');
  },

  updateAdminPaymentSettings(paymentsEnabled: boolean): Promise<{ ok: boolean; settings: PaymentSettingsDto }> {
    return saasFetch('/api/saas/admin/payment-settings', {
      method: 'PUT',
      body: JSON.stringify({ paymentsEnabled }),
    });
  },

  getAdminClientAds(search = ''): Promise<{
    clients: AdminClientAdsStatusDto[];
    total: number;
    disabledCount: number;
  }> {
    return saasFetch(`/api/saas/admin/client-ads?search=${encodeURIComponent(search)}`);
  },

  disableClientAds(userId: string): Promise<{ ok: boolean; client: AdminClientAdsStatusDto }> {
    return saasFetch(`/api/saas/admin/client-ads/${encodeURIComponent(userId)}/disable`, {
      method: 'POST',
    });
  },

  restoreClientAds(userId: string): Promise<{ ok: boolean; client: AdminClientAdsStatusDto }> {
    return saasFetch(`/api/saas/admin/client-ads/${encodeURIComponent(userId)}/restore`, {
      method: 'POST',
    });
  },

  getAdminClientGold(params?: {
    search?: string;
    txSearch?: string;
    type?: GoldTransactionType | '';
  }): Promise<{
    adminUnlimited: boolean;
    summary: AdminGoldSummaryDto;
    clients: AdminClientGoldDto[];
    transactions: GoldTransactionDto[];
  }> {
    const q = new URLSearchParams();
    if (params?.search) q.set('search', params.search);
    if (params?.txSearch) q.set('txSearch', params.txSearch);
    if (params?.type) q.set('type', params.type);
    const qs = q.toString();
    return saasFetch(`/api/saas/admin/client-gold${qs ? `?${qs}` : ''}`);
  },

  getAdminGoldTransactions(params?: {
    search?: string;
    userId?: string;
    type?: GoldTransactionType | '';
    limit?: number;
  }): Promise<{ transactions: GoldTransactionDto[]; total: number }> {
    const q = new URLSearchParams();
    if (params?.search) q.set('search', params.search);
    if (params?.userId) q.set('userId', params.userId);
    if (params?.type) q.set('type', params.type);
    if (params?.limit) q.set('limit', String(params.limit));
    const qs = q.toString();
    return saasFetch(`/api/saas/admin/gold-transactions${qs ? `?${qs}` : ''}`);
  },

  sendClientGold(
    userId: string,
    payload: { amount: number; description?: string; idempotencyKey: string },
  ): Promise<{
    ok: boolean;
    duplicate?: boolean;
    transaction: GoldTransactionDto;
    client: AdminClientGoldDto;
    credits: SignalCreditsDto;
  }> {
    return saasFetch(`/api/saas/admin/client-gold/${encodeURIComponent(userId)}/send`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deductClientGold(
    userId: string,
    payload: { amount: number; description?: string; idempotencyKey: string },
  ): Promise<{
    ok: boolean;
    duplicate?: boolean;
    transaction: GoldTransactionDto;
    client: AdminClientGoldDto;
    credits: SignalCreditsDto;
  }> {
    return saasFetch(`/api/saas/admin/client-gold/${encodeURIComponent(userId)}/deduct`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getQuota(): Promise<{
    quota: DailyQuotaDto;
    credits: SignalCreditsDto;
    adMob: PublicAdMobConfigDto;
  }> {
    return saasFetch('/api/saas/quota');
  },

  getAdminClientQuotas(search = ''): Promise<{
    timezone: 'Africa/Algiers';
    clients: AdminClientQuotaDto[];
    total: number;
    unlimitedCount: number;
  }> {
    return saasFetch(`/api/saas/admin/client-quotas?search=${encodeURIComponent(search)}`);
  },

  addClientBonusAttempts(
    userId: string,
    payload: { amount: number; note?: string },
  ): Promise<{ ok: boolean; client: AdminClientQuotaDto }> {
    return saasFetch(`/api/saas/admin/client-quotas/${encodeURIComponent(userId)}/bonus/add`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  removeClientBonusAttempts(
    userId: string,
    payload: { amount: number; note?: string },
  ): Promise<{ ok: boolean; client: AdminClientQuotaDto }> {
    return saasFetch(`/api/saas/admin/client-quotas/${encodeURIComponent(userId)}/bonus/remove`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  resetClientDailyQuota(userId: string): Promise<{ ok: boolean; client: AdminClientQuotaDto }> {
    return saasFetch(`/api/saas/admin/client-quotas/${encodeURIComponent(userId)}/reset`, {
      method: 'POST',
    });
  },

  setClientUnlimitedAccess(
    userId: string,
    enabled: boolean,
  ): Promise<{ ok: boolean; client: AdminClientQuotaDto }> {
    return saasFetch(`/api/saas/admin/client-quotas/${encodeURIComponent(userId)}/unlimited`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
  },

  getRewardCredits(): Promise<{
    credits: SignalCreditsDto;
    quota?: DailyQuotaDto;
    recentEvents: AdRewardEventDto[];
    goldTransactions?: GoldTransactionDto[];
    adMob: PublicAdMobConfigDto;
  }> {
    return saasFetch('/api/saas/rewards/credits');
  },

  deleteAccount(payload: { confirmation: string; reason?: string }): Promise<{
    ok: boolean;
    deleted: boolean;
    message: string;
  }> {
    return saasFetch('/api/saas/auth/account', {
      method: 'DELETE',
      body: JSON.stringify(payload),
    });
  },

  submitWebDeletionRequest(payload: {
    email: string;
    reason?: string;
    acknowledged: boolean;
    website?: string;
  }): Promise<{ ok: boolean; message: string }> {
    return saasFetch('/api/saas/privacy/deletion-request', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getAdminDeletionRequests(): Promise<{
    requests: AccountDeletionRequestDto[];
    pendingCount: number;
  }> {
    return saasFetch('/api/saas/admin/deletion-requests');
  },

  resolveAdminDeletionRequest(
    requestId: string,
    decision: 'COMPLETE' | 'REJECT',
    note: string,
  ): Promise<{ ok: boolean; request: AccountDeletionRequestDto }> {
    return saasFetch(`/api/saas/admin/deletion-requests/${encodeURIComponent(requestId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision, note }),
    });
  },

  askTradingAssistant(payload: {
    message: string;
    history: TradingAssistantMessage[];
    lang: SupportedAssistantLang;
    snapshot?: TradingAssistantSnapshotInput | null;
  }): Promise<TradingAssistantResponseDto> {
    return saasFetch('/api/saas/assistant/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
