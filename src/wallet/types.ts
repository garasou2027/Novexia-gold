export type TronNetworkId = 'nile' | 'mainnet';

export type TronTxStatus = 'PENDING' | 'CONFIRMED' | 'FAILED';

export type TronTxDirection = 'DEPOSIT' | 'WITHDRAWAL';

export type ProviderAvailability = 'ONLINE' | 'RATE_LIMITED' | 'DEGRADED' | 'OFFLINE';

export type SecureStorageCapability = 'WEB_MEMORY_ONLY' | 'ANDROID_KEYSTORE';

export interface TronNetworkConfig {
  id: TronNetworkId;
  name: string;
  isTestnet: boolean;
  enabled: boolean;
  rpcBaseUrl: string;
  explorerBaseUrl: string;
  usdtContractAddress: string;
  usdtDecimals: number;
  chainLabel: string;
  warningBanner: string;
  disclaimer: string;
}

export interface SecureStorageInfo {
  capability: SecureStorageCapability;
  hardwareBacked: boolean;
  label: string;
  explanation: string;
}

export interface DerivedTronWallet {
  mnemonic?: string;
  privateKeyBytes: Uint8Array;
  publicKeyHex: string;
  hexAddress: string; // 41...
  base58Address: string; // T...
  derivationPath: string;
  createdAtUtc: string;
}

export interface EncryptedWalletBackup {
  format: 'novexia-tron-wallet-backup';
  version: 1;
  network: TronNetworkId;
  derivationPath: string;
  base58Address: string;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-256-GCM';
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  exportedAtUtc: string;
}

export interface RegisteredPublicWalletDto {
  id: string;
  userId: string;
  userEmail: string;
  address: string;
  network: TronNetworkId;
  label: string;
  createdAtUtc: string;
}

export interface TronAccountBalancesDto {
  address: string;
  network: TronNetworkId;
  isTestnet: boolean;
  usdtContractAddress: string;
  trxBalanceSun: string;
  trxBalance: number;
  usdtBalanceUnits: string;
  usdtBalance: number;
  accountActivated: boolean;
  energyAvailable: number;
  bandwidthAvailable: number;
  providerName: string;
  fetchedAtUtc: string;
  cached: boolean;
  availability: ProviderAvailability;
}

export interface TronDepositItemDto {
  txId: string;
  from: string;
  to: string;
  amountUnits: string;
  amountUsdt: number;
  contractAddress: string;
  contractVerified: boolean;
  recipientVerified: boolean;
  duplicate: boolean;
  status: TronTxStatus;
  blockTimestampMs: number;
  blockTimestampUtc: string;
  explorerUrl: string;
}

export interface TronDepositsResponseDto {
  address: string;
  network: TronNetworkId;
  isTestnet: boolean;
  officialContractAddress: string;
  transfers: TronDepositItemDto[];
  providerName: string;
  cached: boolean;
  fetchedAtUtc: string;
  availability: ProviderAvailability;
  note: string;
}

export interface TronFeeEstimateDto {
  estimatedBandwidth: number;
  estimatedEnergy: number;
  estimatedFeeSun: number;
  estimatedFeeTrx: number;
  recipientActivated: boolean;
  senderTrxBalance: number;
  senderUsdtBalance: number;
  hasEnoughTrxForFee: boolean;
  hasEnoughUsdt: boolean;
  feeNote: string;
}

export interface UnsignedTronTransactionPayload {
  txID: string;
  raw_data: Record<string, unknown>;
  raw_data_hex: string;
  visible?: boolean;
}

export interface WithdrawPrepareResponseDto {
  network: TronNetworkId;
  isTestnet: boolean;
  from: string;
  to: string;
  amountUsdt: number;
  amountUnits: string;
  contractAddress: string;
  contractVerified: boolean;
  feeEstimate: TronFeeEstimateDto;
  unsignedTx: UnsignedTronTransactionPayload;
  preparedAtUtc: string;
  warning: string;
}

export interface SignedTronTransactionPayload extends UnsignedTronTransactionPayload {
  signature: string[];
}

export interface TronTxRecordDto {
  id: string;
  txId: string;
  userId: string;
  userEmail: string;
  network: TronNetworkId;
  direction: TronTxDirection;
  from: string;
  to: string;
  amountUsdt: number;
  amountUnits: string;
  contractAddress: string;
  contractVerified: boolean;
  feeTrxEstimated: number;
  status: TronTxStatus;
  duplicate: boolean;
  errorMessage: string | null;
  createdAtUtc: string;
  updatedAtUtc: string;
  explorerUrl: string;
}

export interface WalletProviderHealthDto {
  providerName: string;
  network: TronNetworkId;
  isTestnet: boolean;
  endpointHost: string;
  availability: ProviderAvailability;
  latencyMs: number | null;
  latestBlockNumber: number | null;
  rateLimitedUntilUtc: string | null;
  cacheHits: number;
  cacheMisses: number;
  rateLimitHits: number;
  lastError: string | null;
  checkedAtUtc: string;
  uptimeGuarantee: false;
  note: string;
}

export interface WalletCommissionConfigDto {
  enabled: boolean;
  percent: number;
  minFeeUsdt: number;
  feeRecipientAddress: string;
  legalAuthorizationConfirmed: boolean;
  updatedBy: string;
  updatedAtUtc: string;
  depositAutoDeductionSupported: false;
  policyNote: string;
}

export type WalletAlertSeverity = 'INFO' | 'WARN' | 'CRITICAL';

export interface WalletSecurityAlertDto {
  id: string;
  code: string;
  severity: WalletAlertSeverity;
  message: string;
  userId: string | null;
  txId: string | null;
  createdAtUtc: string;
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAtUtc: string | null;
}

export interface WalletAdminOverviewDto {
  network: TronNetworkId;
  isTestnet: boolean;
  totalRegisteredWallets: number;
  totalTransactions: number;
  depositCount: number;
  withdrawalCount: number;
  pendingCount: number;
  confirmedCount: number;
  failedCount: number;
  unresolvedAlertCount: number;
  providerHealth: WalletProviderHealthDto;
  commission: WalletCommissionConfigDto;
  recentTransactions: TronTxRecordDto[];
  securityAlerts: WalletSecurityAlertDto[];
  privateKeysStoredOnServer: 0;
  recoveryPhrasesStoredOnServer: 0;
  adminKeyAccess: false;
}

export interface WalletPublicConfigDto {
  activeNetwork: TronNetworkConfig;
  mainnetTemplate: Pick<
    TronNetworkConfig,
    'id' | 'name' | 'isTestnet' | 'enabled' | 'usdtContractAddress' | 'disclaimer'
  >;
  storageRequirementNote: string;
  stageChecklist: Array<{
    stage: number;
    title: string;
    status: 'IMPLEMENTED' | 'PENDING_EXTERNAL' | 'DISABLED';
    detail: string;
  }>;
  costSummary: {
    activeTier: 'FREE_OPEN_SOURCE';
    mandatoryMonthlyCostUsd: 0;
    optionalFutureCosts: string[];
  };
  commission: WalletCommissionConfigDto;
  nonCustodialGuarantee: string;
}
