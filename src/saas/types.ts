export type UserRole = 'USER' | 'ADMIN';
export type AccountStatus = 'ACTIVE' | 'SUSPENDED';

export type SubscriptionStatus =
  | 'FREE'
  | 'PENDING_PAYMENT'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'PAYMENT_REVIEW';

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

export const SUBSCRIPTION_PRICE_USD = 9;
export const SUBSCRIPTION_DURATION_DAYS = 30;
export const SUBSCRIPTION_DURATION_MS = SUBSCRIPTION_DURATION_DAYS * 24 * 60 * 60 * 1000;
export const INVOICE_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours
export const RESET_TOKEN_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes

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
  planName: string;
  priceUsd: number;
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

export interface NotificationDto {
  id: string;
  kind:
    | 'PAYMENT_REQUEST_SUBMITTED'
    | 'PAYMENT_APPROVED'
    | 'PAYMENT_REJECTED'
    | 'PAYMENT_RECEIVED'
    | 'PAYMENT_CONFIRMED'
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

export type ManualPaymentStatus = 'PENDING_VALIDATION' | 'APPROVED' | 'REJECTED';

export interface ManualPaymentRequestDto {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  network: UsdtNetwork;
  chainName: string;
  walletAddress: string;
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

