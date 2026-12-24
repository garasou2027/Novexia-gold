import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { explorerTxUrl } from '../../src/wallet/config.ts';
import type {
  RegisteredPublicWalletDto,
  TronNetworkId,
  TronTxDirection,
  TronTxRecordDto,
  TronTxStatus,
  WalletAdminOverviewDto,
  WalletAlertSeverity,
  WalletCommissionConfigDto,
  WalletProviderHealthDto,
  WalletSecurityAlertDto,
} from '../../src/wallet/types.ts';

const FORBIDDEN_SECRET_KEY_PATTERN =
  /(private[_-]?key|mnemonic|seed[_-]?phrase|^seed$|recovery[_-]?phrase|passphrase|^wif$|^xprv$|secret[_-]?key|encrypted[_-]?mnemonic)/i;

export class SecretUploadBlockedError extends Error {
  readonly code = 'SECRET_UPLOAD_BLOCKED';
  readonly matchedField: string;

  constructor(matchedField: string) {
    super(
      `Security policy blocked request containing sensitive field "${matchedField}". Private keys and recovery phrases must NEVER leave your device.`,
    );
    this.matchedField = matchedField;
  }
}

/**
 * Recursively blocks any payload containing private keys, mnemonics, seeds, or recovery phrases.
 */
export function assertNoSecretPayload(value: unknown, depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoSecretPayload(item, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_SECRET_KEY_PATTERN.test(k)) {
        throw new SecretUploadBlockedError(k);
      }
      assertNoSecretPayload(v, depth + 1);
    }
  }
}

interface WalletStoreShape {
  wallets: RegisteredPublicWalletDto[];
  transactions: TronTxRecordDto[];
  alerts: WalletSecurityAlertDto[];
  commission: WalletCommissionConfigDto;
}

const DEFAULT_COMMISSION: WalletCommissionConfigDto = {
  enabled: false,
  percent: 0,
  minFeeUsdt: 0,
  feeRecipientAddress: '',
  legalAuthorizationConfirmed: false,
  updatedBy: 'system-default',
  updatedAtUtc: new Date().toISOString(),
  depositAutoDeductionSupported: false,
  policyNote:
    'Commissions are disabled by default. Direct on-chain TRC20 deposits to a non-custodial wallet CANNOT automatically have a percentage deducted.',
};

const STORE_FILE = path.resolve(process.cwd(), 'data', 'wallet-store.json');

export class NonCustodialWalletStore {
  private state: WalletStoreShape;
  private readonly persistToDisk: boolean;

  constructor(options: { persistToDisk?: boolean } = {}) {
    this.persistToDisk =
      options.persistToDisk ?? process.env.NOVEXIA_DISABLE_DISK_STORE !== '1';
    this.state = {
      wallets: [],
      transactions: [],
      alerts: [],
      commission: { ...DEFAULT_COMMISSION },
    };
    if (this.persistToDisk) {
      this.load();
    }
  }

  private load(): void {
    try {
      if (!fs.existsSync(STORE_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')) as Partial<WalletStoreShape>;
      this.state = {
        wallets: Array.isArray(raw.wallets) ? raw.wallets : [],
        transactions: Array.isArray(raw.transactions) ? raw.transactions : [],
        alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
        commission: {
          ...DEFAULT_COMMISSION,
          ...(raw.commission ?? {}),
          depositAutoDeductionSupported: false,
        },
      };
    } catch {
      // Fall back to clean in-memory state if store file is unreadable
    }
  }

  private save(): void {
    if (!this.persistToDisk) return;
    try {
      const dir = path.dirname(STORE_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(STORE_FILE, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {
      // Non-fatal persistence failure in ephemeral preview containers
    }
  }

  registerPublicWallet(params: {
    userId: string;
    userEmail: string;
    address: string;
    network: TronNetworkId;
    label?: string;
  }): { wallet: RegisteredPublicWalletDto; created: boolean } {
    const cleanAddr = params.address.trim();
    const existing = this.state.wallets.find(
      (w) => w.userId === params.userId && w.address === cleanAddr && w.network === params.network,
    );
    if (existing) {
      return { wallet: existing, created: false };
    }
    const wallet: RegisteredPublicWalletDto = {
      id: crypto.randomUUID(),
      userId: params.userId,
      userEmail: params.userEmail,
      address: cleanAddr,
      network: params.network,
      label: (params.label || 'Main TRC20 Wallet').trim().slice(0, 48),
      createdAtUtc: new Date().toISOString(),
    };
    this.state.wallets.unshift(wallet);
    this.save();
    return { wallet, created: true };
  }

  listUserWallets(userId: string, network?: TronNetworkId): RegisteredPublicWalletDto[] {
    return this.state.wallets.filter(
      (w) => w.userId === userId && (!network || w.network === network),
    );
  }

  getKnownTxIds(network: TronNetworkId): Set<string> {
    const set = new Set<string>();
    for (const tx of this.state.transactions) {
      if (tx.network === network) set.add(tx.txId);
    }
    return set;
  }

  recordTransaction(params: {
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
    errorMessage?: string | null;
  }): { record: TronTxRecordDto; duplicate: boolean } {
    const cleanTxId = params.txId.trim().toLowerCase();
    const existing = this.state.transactions.find(
      (t) => t.txId.toLowerCase() === cleanTxId && t.network === params.network,
    );
    if (existing) {
      this.addAlert({
        code: 'DUPLICATE_TX_DETECTED',
        severity: 'WARN',
        message: `Duplicate transaction detected for txID ${cleanTxId.slice(0, 12)}...`,
        userId: params.userId,
        txId: cleanTxId,
      });
      return { record: { ...existing, duplicate: true }, duplicate: true };
    }
    const now = new Date().toISOString();
    const record: TronTxRecordDto = {
      id: crypto.randomUUID(),
      txId: cleanTxId,
      userId: params.userId,
      userEmail: params.userEmail,
      network: params.network,
      direction: params.direction,
      from: params.from,
      to: params.to,
      amountUsdt: params.amountUsdt,
      amountUnits: params.amountUnits,
      contractAddress: params.contractAddress,
      contractVerified: params.contractVerified,
      feeTrxEstimated: params.feeTrxEstimated,
      status: params.status,
      duplicate: false,
      errorMessage: params.errorMessage ?? null,
      createdAtUtc: now,
      updatedAtUtc: now,
      explorerUrl: explorerTxUrl(params.network, cleanTxId),
    };
    this.state.transactions.unshift(record);
    if (this.state.transactions.length > 500) {
      this.state.transactions.length = 500;
    }
    if (!params.contractVerified) {
      this.addAlert({
        code: 'UNVERIFIED_CONTRACT',
        severity: 'CRITICAL',
        message: `Transaction ${cleanTxId.slice(0, 12)}... used an unverified contract (${params.contractAddress}).`,
        userId: params.userId,
        txId: cleanTxId,
      });
    }
    if (params.status === 'FAILED') {
      this.addAlert({
        code: 'TX_FAILED',
        severity: 'WARN',
        message: `Transaction ${cleanTxId.slice(0, 12)}... failed: ${params.errorMessage || 'unknown error'}`,
        userId: params.userId,
        txId: cleanTxId,
      });
    }
    this.save();
    return { record, duplicate: false };
  }

  updateTransactionStatus(
    txId: string,
    network: TronNetworkId,
    status: TronTxStatus,
    errorMessage: string | null = null,
  ): TronTxRecordDto | null {
    const clean = txId.trim().toLowerCase();
    const tx = this.state.transactions.find(
      (t) => t.txId.toLowerCase() === clean && t.network === network,
    );
    if (!tx) return null;
    tx.status = status;
    tx.errorMessage = errorMessage;
    tx.updatedAtUtc = new Date().toISOString();
    this.save();
    return tx;
  }

  listUserTransactions(userId: string, network?: TronNetworkId): TronTxRecordDto[] {
    return this.state.transactions.filter(
      (t) => t.userId === userId && (!network || t.network === network),
    );
  }

  getTransactionByTxId(txId: string, network: TronNetworkId): TronTxRecordDto | null {
    const clean = txId.trim().toLowerCase();
    return (
      this.state.transactions.find(
        (t) => t.txId.toLowerCase() === clean && t.network === network,
      ) ?? null
    );
  }

  addAlert(params: {
    code: string;
    severity: WalletAlertSeverity;
    message: string;
    userId?: string | null;
    txId?: string | null;
  }): WalletSecurityAlertDto {
    const alert: WalletSecurityAlertDto = {
      id: crypto.randomUUID(),
      code: params.code,
      severity: params.severity,
      message: params.message.slice(0, 280),
      userId: params.userId ?? null,
      txId: params.txId ?? null,
      createdAtUtc: new Date().toISOString(),
      resolved: false,
      resolvedBy: null,
      resolvedAtUtc: null,
    };
    this.state.alerts.unshift(alert);
    if (this.state.alerts.length > 200) {
      this.state.alerts.length = 200;
    }
    this.save();
    return alert;
  }

  resolveAlert(alertId: string, resolvedBy: string): WalletSecurityAlertDto | null {
    const alert = this.state.alerts.find((a) => a.id === alertId);
    if (!alert) return null;
    alert.resolved = true;
    alert.resolvedBy = resolvedBy;
    alert.resolvedAtUtc = new Date().toISOString();
    this.save();
    return alert;
  }

  getCommissionConfig(): WalletCommissionConfigDto {
    return { ...this.state.commission, depositAutoDeductionSupported: false };
  }

  updateCommissionConfig(params: {
    enabled: boolean;
    percent: number;
    minFeeUsdt: number;
    feeRecipientAddress: string;
    legalAuthorizationConfirmed: boolean;
    updatedBy: string;
  }): WalletCommissionConfigDto {
    if (!Number.isFinite(params.percent) || params.percent < 0 || params.percent > 5) {
      throw new Error('Commission percentage must be between 0% and 5%.');
    }
    if (!Number.isFinite(params.minFeeUsdt) || params.minFeeUsdt < 0 || params.minFeeUsdt > 100) {
      throw new Error('Minimum fee must be between 0 and 100 USDT.');
    }
    if (params.enabled && !params.legalAuthorizationConfirmed) {
      throw new Error(
        'Cannot enable commissions without explicit legal authorization confirmation.',
      );
    }
    this.state.commission = {
      enabled: params.enabled,
      percent: Number(params.percent.toFixed(4)),
      minFeeUsdt: Number(params.minFeeUsdt.toFixed(6)),
      feeRecipientAddress: params.feeRecipientAddress.trim(),
      legalAuthorizationConfirmed: params.legalAuthorizationConfirmed,
      updatedBy: params.updatedBy,
      updatedAtUtc: new Date().toISOString(),
      depositAutoDeductionSupported: false,
      policyNote: DEFAULT_COMMISSION.policyNote,
    };
    this.addAlert({
      code: 'COMMISSION_CONFIG_UPDATED',
      severity: 'INFO',
      message: `Commission config updated by ${params.updatedBy}: enabled=${params.enabled}, percent=${this.state.commission.percent}%.`,
    });
    this.save();
    return this.getCommissionConfig();
  }

  getAdminOverview(
    network: TronNetworkId,
    isTestnet: boolean,
    providerHealth: WalletProviderHealthDto,
  ): WalletAdminOverviewDto {
    const netWallets = this.state.wallets.filter((w) => w.network === network);
    const netTxs = this.state.transactions.filter((t) => t.network === network);
    return {
      network,
      isTestnet,
      totalRegisteredWallets: netWallets.length,
      totalTransactions: netTxs.length,
      depositCount: netTxs.filter((t) => t.direction === 'DEPOSIT').length,
      withdrawalCount: netTxs.filter((t) => t.direction === 'WITHDRAWAL').length,
      pendingCount: netTxs.filter((t) => t.status === 'PENDING').length,
      confirmedCount: netTxs.filter((t) => t.status === 'CONFIRMED').length,
      failedCount: netTxs.filter((t) => t.status === 'FAILED').length,
      unresolvedAlertCount: this.state.alerts.filter((a) => !a.resolved).length,
      providerHealth,
      commission: this.getCommissionConfig(),
      recentTransactions: netTxs.slice(0, 40),
      securityAlerts: this.state.alerts.slice(0, 40),
      privateKeysStoredOnServer: 0,
      recoveryPhrasesStoredOnServer: 0,
      adminKeyAccess: false,
    };
  }
}

export const walletStore = new NonCustodialWalletStore();
