import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateBitcoinAddress } from '../btcRecovery/btcValidator.ts';
import type { FreePoolId } from './freePoolService.ts';

export type AsicConnectionStatus = 'DISCONNECTED' | 'CONFIGURED_UNVERIFIED' | 'REACHABLE' | 'UNREACHABLE';

export interface AsicMinerRecord {
  id: string;
  minerName: string;
  minerModel: string;
  minerIpAddress: string;
  hashrateThs: number | null;
  miningAlgorithm: string;
  poolProvider: string;
  poolServerUrl: string;
  workerName: string;
  powerWatts: number | null;
  efficiencyJth: number | null;
  connectionStatus: AsicConnectionStatus;
  lastCheckedAtUtc: string | null;
  lastError: string | null;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface BtcMiningConfig {
  moduleEnabled: boolean;
  clientAccessEnabled: boolean;
  notificationsEnabled: boolean;
  adminPayoutAddress: string | null;
  adminPayoutAddressType: string | null;
  adminPayoutVerifiedAtUtc: string | null;
  defaultCurrency: string;
  defaultKwhPrice: number;
  defaultPoolFeePct: number;
  minPayoutBtc: number | null;
  connectedPoolId: FreePoolId | null;
  connectedPoolAtUtc: string | null;
  miners: AsicMinerRecord[];
  apiErrors: Array<{ atUtc: string; source: string; message: string }>;
  updatedBy: string;
  updatedAtUtc: string;
}

const MAX_ERRORS = 30;

const DEFAULT_CONFIG = (): BtcMiningConfig => ({
  moduleEnabled: true,
  clientAccessEnabled: false,
  notificationsEnabled: true,
  adminPayoutAddress: null,
  adminPayoutAddressType: null,
  adminPayoutVerifiedAtUtc: null,
  defaultCurrency: 'USD',
  defaultKwhPrice: 0.12,
  defaultPoolFeePct: 0.0,
  minPayoutBtc: null,
  connectedPoolId: 'public-pool',
  connectedPoolAtUtc: new Date().toISOString(),
  miners: [],
  apiErrors: [],
  updatedBy: 'system',
  updatedAtUtc: new Date().toISOString(),
});

export class BtcMiningStore {
  private readonly filePath: string;
  private readonly diskDisabled: boolean;
  private config: BtcMiningConfig;

  constructor(filePath?: string) {
    this.diskDisabled = process.env.NOVEXIA_DISABLE_DISK_STORE === '1';
    this.filePath =
      filePath ?? path.resolve(process.cwd(), 'data', 'btc-mining-config.json');
    this.config = DEFAULT_CONFIG();
    this.load();
  }

  private load(): void {
    if (this.diskDisabled) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<BtcMiningConfig>;
      this.config = {
        ...DEFAULT_CONFIG(),
        ...parsed,
        miners: Array.isArray(parsed.miners) ? parsed.miners : [],
        apiErrors: Array.isArray(parsed.apiErrors) ? parsed.apiErrors.slice(0, MAX_ERRORS) : [],
      };
    } catch {
      // Safe defaults
    }
  }

  private save(): void {
    if (this.diskDisabled) return;
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Ignore read-only environments
    }
  }

  /**
   * Admin-only full configuration (includes private payout address).
   */
  getAdminConfig(): BtcMiningConfig {
    return {
      ...this.config,
      miners: this.config.miners.map((m) => ({ ...m })),
      apiErrors: this.config.apiErrors.map((e) => ({ ...e })),
    };
  }

  /**
   * Client-safe view: STRICTLY strips adminPayoutAddress, miner IP addresses,
   * and error internals so clients can never see or modify the admin wallet.
   */
  getClientView(): {
    moduleEnabled: boolean;
    clientAccessEnabled: boolean;
    activeMinerCount: number;
    connectedMinerCount: number;
    totalConfiguredHashrateThs: number;
    defaultCurrency: string;
    defaultKwhPrice: number;
    defaultPoolFeePct: number;
    minPayoutBtc: number | null;
    connectedPoolId: FreePoolId | null;
  } {
    const connected = this.config.miners.filter((m) => m.connectionStatus === 'REACHABLE');
    const totalHashrate = connected.reduce(
      (acc, m) => acc + (typeof m.hashrateThs === 'number' && Number.isFinite(m.hashrateThs) ? m.hashrateThs : 0),
      0,
    );
    return {
      moduleEnabled: this.config.moduleEnabled,
      clientAccessEnabled: this.config.clientAccessEnabled,
      activeMinerCount: this.config.miners.length,
      connectedMinerCount: connected.length,
      totalConfiguredHashrateThs: totalHashrate,
      defaultCurrency: this.config.defaultCurrency,
      defaultKwhPrice: this.config.defaultKwhPrice,
      defaultPoolFeePct: this.config.defaultPoolFeePct,
      minPayoutBtc: this.config.minPayoutBtc,
      connectedPoolId: this.config.connectedPoolId,
    };
  }

  setAdminPayoutAddress(address: string, updatedBy: string): {
    ok: boolean;
    error?: string;
    config?: BtcMiningConfig;
  } {
    const trimmed = (address ?? '').trim();
    if (/^(tb1|m|n|2|bcrt1)/i.test(trimmed)) {
      return {
        ok: false,
        error: 'Adresse Testnet / Regtest refusée. Veuillez saisir uniquement une adresse Bitcoin Mainnet (1..., 3..., bc1q..., bc1p...).',
      };
    }
    const validation = validateBitcoinAddress(trimmed);
    if (!validation.valid) {
      return {
        ok: false,
        error: validation.error ?? 'Format d’adresse Bitcoin Mainnet invalide.',
      };
    }
    const now = new Date().toISOString();
    this.config.adminPayoutAddress = validation.normalized;
    this.config.adminPayoutAddressType = validation.addressType;
    this.config.adminPayoutVerifiedAtUtc = now;
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = now;
    this.save();
    return { ok: true, config: this.getAdminConfig() };
  }

  deleteAdminPayoutAddress(updatedBy: string): BtcMiningConfig {
    this.config.adminPayoutAddress = null;
    this.config.adminPayoutAddressType = null;
    this.config.adminPayoutVerifiedAtUtc = null;
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = new Date().toISOString();
    this.save();
    return this.getAdminConfig();
  }

  updateSettings(
    patch: Partial<{
      moduleEnabled: boolean;
      clientAccessEnabled: boolean;
      notificationsEnabled: boolean;
      defaultCurrency: string;
      defaultKwhPrice: number;
      defaultPoolFeePct: number;
      minPayoutBtc: number | null;
    }>,
    updatedBy: string,
  ): BtcMiningConfig {
    if (typeof patch.moduleEnabled === 'boolean') this.config.moduleEnabled = patch.moduleEnabled;
    if (typeof patch.clientAccessEnabled === 'boolean') {
      this.config.clientAccessEnabled = patch.clientAccessEnabled;
    }
    if (typeof patch.notificationsEnabled === 'boolean') {
      this.config.notificationsEnabled = patch.notificationsEnabled;
    }
    if (typeof patch.defaultCurrency === 'string' && /^[A-Z]{3}$/.test(patch.defaultCurrency.trim().toUpperCase())) {
      this.config.defaultCurrency = patch.defaultCurrency.trim().toUpperCase();
    }
    if (typeof patch.defaultKwhPrice === 'number' && Number.isFinite(patch.defaultKwhPrice) && patch.defaultKwhPrice >= 0) {
      this.config.defaultKwhPrice = Math.min(10, patch.defaultKwhPrice);
    }
    if (typeof patch.defaultPoolFeePct === 'number' && Number.isFinite(patch.defaultPoolFeePct) && patch.defaultPoolFeePct >= 0 && patch.defaultPoolFeePct <= 25) {
      this.config.defaultPoolFeePct = patch.defaultPoolFeePct;
    }
    if (patch.minPayoutBtc === null) {
      this.config.minPayoutBtc = null;
    } else if (typeof patch.minPayoutBtc === 'number' && Number.isFinite(patch.minPayoutBtc) && patch.minPayoutBtc >= 0) {
      this.config.minPayoutBtc = patch.minPayoutBtc;
    }
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = new Date().toISOString();
    this.save();
    return this.getAdminConfig();
  }

  setConnectedPool(poolId: FreePoolId | null, feePct: number | null, updatedBy: string): BtcMiningConfig {
    const now = new Date().toISOString();
    this.config.connectedPoolId = poolId;
    this.config.connectedPoolAtUtc = poolId ? now : null;
    if (feePct !== null && Number.isFinite(feePct) && feePct >= 0 && feePct <= 25) {
      this.config.defaultPoolFeePct = feePct;
    }
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = now;
    this.save();
    return this.getAdminConfig();
  }

  addMiner(
    input: {
      minerName: string;
      minerModel?: string;
      minerIpAddress?: string;
      hashrateThs?: number | null;
      miningAlgorithm?: string;
      poolProvider?: string;
      poolServerUrl?: string;
      workerName?: string;
      powerWatts?: number | null;
      efficiencyJth?: number | null;
    },
    updatedBy: string,
  ): AsicMinerRecord {
    const now = new Date().toISOString();
    const record: AsicMinerRecord = {
      id: crypto.randomUUID(),
      minerName: String(input.minerName ?? '').trim().slice(0, 64) || 'ASIC Miner',
      minerModel: String(input.minerModel ?? '').trim().slice(0, 64),
      minerIpAddress: String(input.minerIpAddress ?? '').trim().slice(0, 64),
      hashrateThs:
        typeof input.hashrateThs === 'number' && Number.isFinite(input.hashrateThs) && input.hashrateThs >= 0
          ? input.hashrateThs
          : null,
      miningAlgorithm: String(input.miningAlgorithm ?? 'SHA-256').trim().slice(0, 24) || 'SHA-256',
      poolProvider: String(input.poolProvider ?? '').trim().slice(0, 64),
      poolServerUrl: String(input.poolServerUrl ?? '').trim().slice(0, 160),
      workerName: String(input.workerName ?? '').trim().slice(0, 64),
      powerWatts:
        typeof input.powerWatts === 'number' && Number.isFinite(input.powerWatts) && input.powerWatts >= 0
          ? input.powerWatts
          : null,
      efficiencyJth:
        typeof input.efficiencyJth === 'number' && Number.isFinite(input.efficiencyJth) && input.efficiencyJth >= 0
          ? input.efficiencyJth
          : null,
      // Never claim connected until an actual device/pool endpoint responds.
      connectionStatus: 'CONFIGURED_UNVERIFIED',
      lastCheckedAtUtc: null,
      lastError: null,
      createdAtUtc: now,
      updatedAtUtc: now,
    };
    this.config.miners.unshift(record);
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = now;
    this.save();
    return { ...record };
  }

  deleteMiner(id: string, updatedBy: string): boolean {
    const before = this.config.miners.length;
    this.config.miners = this.config.miners.filter((m) => m.id !== id);
    if (this.config.miners.length === before) return false;
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = new Date().toISOString();
    this.save();
    return true;
  }

  updateMinerStatus(
    id: string,
    status: AsicConnectionStatus,
    error: string | null,
  ): AsicMinerRecord | null {
    const m = this.config.miners.find((x) => x.id === id);
    if (!m) return null;
    const now = new Date().toISOString();
    m.connectionStatus = status;
    m.lastCheckedAtUtc = now;
    m.lastError = error ? error.slice(0, 220) : null;
    m.updatedAtUtc = now;
    if (error) {
      this.recordError('asic-probe', `${m.minerName}: ${error}`);
    } else {
      this.save();
    }
    return { ...m };
  }

  recordError(source: string, message: string): void {
    this.config.apiErrors.unshift({
      atUtc: new Date().toISOString(),
      source: source.slice(0, 40),
      message: message.slice(0, 260),
    });
    if (this.config.apiErrors.length > MAX_ERRORS) {
      this.config.apiErrors.length = MAX_ERRORS;
    }
    this.save();
  }
}

export const btcMiningStore = new BtcMiningStore();
