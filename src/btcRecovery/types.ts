export type DormancyPeriodYears = 1 | 3 | 5 | 10;

export type DormancyClassification =
  | 'ACTIVE ADDRESS'
  | 'INACTIVE ADDRESS'
  | 'DORMANT ADDRESS'
  | 'HISTORIC ADDRESS'
  | 'UNKNOWN STATUS';

export type DataVerificationStatus = 'Verified' | 'Partial' | 'Unavailable';

export type BtcAddressType =
  | 'P2PKH (Legacy)'
  | 'P2SH (Script)'
  | 'P2WPKH/P2WSH (SegWit)'
  | 'P2TR (Taproot)'
  | 'UNKNOWN';

export interface BtcScanStepLog {
  step: string; // e.g. "[01]"
  stage: string;
  message: string;
  progress: number; // 0..100 tied to real completed work
  status: 'running' | 'ok' | 'warn' | 'error';
  timestampUtc: string;
}

export interface BtcTransactionSummary {
  txid: string;
  confirmed: boolean;
  blockHeight: number | null;
  blockTimeUnix: number | null;
  blockTimeUtc: string | null;
  feeSats: string;
  sizeBytes: number;
  receivedSats: string;
  sentSats: string;
  netChangeSats: string;
  netChangeBtc: string;
  direction: 'IN' | 'OUT' | 'SELF';
  explorerUrl: string;
}

export interface BtcUtxoSummary {
  txid: string;
  vout: number;
  valueSats: string;
  valueBtc: string;
  confirmed: boolean;
  blockHeight: number | null;
  blockTimeUtc: string | null;
}

export interface BtcAddressAnalysis {
  address: string;
  valid: boolean;
  addressType: BtcAddressType;
  validationError: string | null;
  txCount: number;
  mempoolTxCount: number;
  totalReceivedSats: string;
  totalReceivedBtc: string;
  totalSentSats: string;
  totalSentBtc: string;
  confirmedBalanceSats: string;
  confirmedBalanceBtc: string;
  mempoolBalanceDeltaSats: string;
  mempoolBalanceDeltaBtc: string;
  unspentUtxoCount: number;
  unspentUtxoTotalSats: string;
  unspentUtxoTotalBtc: string;
  unconfirmedUtxoCount: number;
  dustUtxoCount: number;
  largestUtxoSats: string;
  largestUtxoBtc: string;
  usdPrice: number | null;
  usdValue: number | null;
  lastActivityUnix: number | null;
  lastActivityUtc: string | null;
  firstObservedUnix: number | null;
  firstObservedUtc: string | null;
  addressAgeDays: number | null;
  dormancyDays: number | null;
  dormancyLabel: string;
  referenceYears: DormancyPeriodYears;
  classification: DormancyClassification;
  classificationReason: string;
}

export interface BtcCrossCheckSummary {
  blockstreamOk: boolean;
  mempoolOk: boolean;
  heightMatch: boolean | null;
  blockstreamHeight: number | null;
  mempoolHeight: number | null;
  blockstreamBalanceSats: string | null;
  mempoolBalanceSats: string | null;
  balanceMatch: boolean | null;
  blockstreamTxCount: number | null;
  mempoolTxCount: number | null;
  txCountMatch: boolean | null;
  tipHash: string | null;
  verification: DataVerificationStatus;
  sourcesUsed: string[];
  errors: string[];
}

export interface BtcScanResult {
  scanId: string;
  scannedAtUtc: string;
  analysis: BtcAddressAnalysis;
  transactions: BtcTransactionSummary[];
  fetchedTxCount: number;
  paginationTruncated: boolean;
  utxos: BtcUtxoSummary[];
  crossCheck: BtcCrossCheckSummary;
  steps: BtcScanStepLog[];
  explorerAddressUrl: string;
  explorerSecondaryUrl: string;
  fromCache: boolean;
}

export interface BtcScanHistoryItem {
  scanId: string;
  scannedAtUtc: string;
  address: string;
  balanceBtc: string;
  usdValue: number | null;
  txCount: number;
  lastActivityUtc: string | null;
  classification: DormancyClassification;
  verification: DataVerificationStatus;
  sourcesUsed: string[];
  explorerAddressUrl: string;
}

export interface BtcRecoveryConfig {
  moduleEnabled: boolean;
  scannerEnabled: boolean;
  recoveryAssistantEnabled: boolean;
  clientAccessEnabled: boolean;
  rateLimitPerMinute: number;
  maxPaginationPages: number;
  updatedBy: string;
  updatedAtUtc: string;
}

export interface BtcApiHealthSnapshot {
  provider: 'blockstream' | 'mempool';
  endpoint: string;
  ok: boolean;
  latencyMs: number | null;
  blockHeight: number | null;
  checkedAtUtc: string;
  error: string | null;
}

export interface BtcAdminStats {
  totalScans: number;
  totalAiQueries: number;
  totalTxLookups: number;
  apiErrors: number;
  lastErrorMessage: string | null;
  lastErrorAtUtc: string | null;
  lastScanAtUtc: string | null;
  apiHealth: {
    blockstream: BtcApiHealthSnapshot | null;
    mempool: BtcApiHealthSnapshot | null;
  };
  recentErrors: Array<{
    atUtc: string;
    provider: string;
    message: string;
  }>;
}

export interface BtcPublicStatusDto {
  moduleEnabled: boolean;
  scannerEnabled: boolean;
  recoveryAssistantEnabled: boolean;
  clientAccessEnabled: boolean;
  geminiConfigured: boolean;
  primaryApi: string;
  secondaryApi: string;
  apiHealth: {
    blockstream: BtcApiHealthSnapshot | null;
    mempool: BtcApiHealthSnapshot | null;
  };
}

export const SATS_PER_BTC = 100_000_000n;
