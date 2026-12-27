import fs from 'node:fs';
import path from 'node:path';
import type {
  BtcAdminStats,
  BtcApiHealthSnapshot,
  BtcRecoveryConfig,
} from '../../src/btcRecovery/types.ts';

interface PersistedBtcState {
  config: BtcRecoveryConfig;
  stats: BtcAdminStats;
}

const MAX_RECENT_ERRORS = 25;

const DEFAULT_CONFIG = (): BtcRecoveryConfig => ({
  moduleEnabled: true,
  scannerEnabled: true,
  recoveryAssistantEnabled: true,
  clientAccessEnabled: true,
  rateLimitPerMinute: 12,
  maxPaginationPages: 4,
  updatedBy: 'system',
  updatedAtUtc: new Date().toISOString(),
});

const DEFAULT_STATS = (): BtcAdminStats => ({
  totalScans: 0,
  totalAiQueries: 0,
  totalTxLookups: 0,
  apiErrors: 0,
  lastErrorMessage: null,
  lastErrorAtUtc: null,
  lastScanAtUtc: null,
  apiHealth: {
    blockstream: null,
    mempool: null,
  },
  recentErrors: [],
});

export class BtcConfigStore {
  private readonly filePath: string;
  private state: PersistedBtcState;
  private readonly diskDisabled: boolean;

  constructor(filePath?: string) {
    this.diskDisabled = process.env.NOVEXIA_DISABLE_DISK_STORE === '1';
    this.filePath =
      filePath ?? path.resolve(process.cwd(), 'data', 'btc-recovery-config.json');
    this.state = {
      config: DEFAULT_CONFIG(),
      stats: DEFAULT_STATS(),
    };
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (this.diskDisabled) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedBtcState>;
      if (parsed.config && typeof parsed.config === 'object') {
        this.state.config = {
          ...DEFAULT_CONFIG(),
          ...parsed.config,
          rateLimitPerMinute: clampInt(parsed.config.rateLimitPerMinute, 2, 120, 12),
          maxPaginationPages: clampInt(parsed.config.maxPaginationPages, 1, 10, 4),
        };
      }
      if (parsed.stats && typeof parsed.stats === 'object') {
        this.state.stats = {
          ...DEFAULT_STATS(),
          ...parsed.stats,
          apiHealth: {
            blockstream: parsed.stats.apiHealth?.blockstream ?? null,
            mempool: parsed.stats.apiHealth?.mempool ?? null,
          },
          recentErrors: Array.isArray(parsed.stats.recentErrors)
            ? parsed.stats.recentErrors.slice(0, MAX_RECENT_ERRORS)
            : [],
        };
      }
    } catch {
      // Keep safe defaults if file is missing or unreadable.
    }
  }

  private saveToDisk(): void {
    if (this.diskDisabled) return;
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Ignore write failures in read-only environments.
    }
  }

  getConfig(): BtcRecoveryConfig {
    return { ...this.state.config };
  }

  getStats(): BtcAdminStats {
    return {
      ...this.state.stats,
      apiHealth: {
        blockstream: this.state.stats.apiHealth.blockstream
          ? { ...this.state.stats.apiHealth.blockstream }
          : null,
        mempool: this.state.stats.apiHealth.mempool
          ? { ...this.state.stats.apiHealth.mempool }
          : null,
      },
      recentErrors: this.state.stats.recentErrors.map((e) => ({ ...e })),
    };
  }

  updateConfig(
    patch: Partial<
      Pick<
        BtcRecoveryConfig,
        | 'moduleEnabled'
        | 'scannerEnabled'
        | 'recoveryAssistantEnabled'
        | 'clientAccessEnabled'
        | 'rateLimitPerMinute'
        | 'maxPaginationPages'
      >
    >,
    updatedBy: string,
  ): BtcRecoveryConfig {
    const next: BtcRecoveryConfig = {
      ...this.state.config,
      moduleEnabled:
        typeof patch.moduleEnabled === 'boolean'
          ? patch.moduleEnabled
          : this.state.config.moduleEnabled,
      scannerEnabled:
        typeof patch.scannerEnabled === 'boolean'
          ? patch.scannerEnabled
          : this.state.config.scannerEnabled,
      recoveryAssistantEnabled:
        typeof patch.recoveryAssistantEnabled === 'boolean'
          ? patch.recoveryAssistantEnabled
          : this.state.config.recoveryAssistantEnabled,
      clientAccessEnabled:
        typeof patch.clientAccessEnabled === 'boolean'
          ? patch.clientAccessEnabled
          : this.state.config.clientAccessEnabled,
      rateLimitPerMinute:
        patch.rateLimitPerMinute !== undefined
          ? clampInt(patch.rateLimitPerMinute, 2, 120, this.state.config.rateLimitPerMinute)
          : this.state.config.rateLimitPerMinute,
      maxPaginationPages:
        patch.maxPaginationPages !== undefined
          ? clampInt(patch.maxPaginationPages, 1, 10, this.state.config.maxPaginationPages)
          : this.state.config.maxPaginationPages,
      updatedBy: updatedBy || 'admin',
      updatedAtUtc: new Date().toISOString(),
    };
    this.state.config = next;
    this.saveToDisk();
    return this.getConfig();
  }

  recordScan(): void {
    this.state.stats.totalScans += 1;
    this.state.stats.lastScanAtUtc = new Date().toISOString();
    this.saveToDisk();
  }

  recordAiQuery(): void {
    this.state.stats.totalAiQueries += 1;
    this.saveToDisk();
  }

  recordTxLookup(): void {
    this.state.stats.totalTxLookups += 1;
    this.saveToDisk();
  }

  recordApiHealth(snapshot: BtcApiHealthSnapshot): void {
    this.state.stats.apiHealth[snapshot.provider] = { ...snapshot };
    if (!snapshot.ok && snapshot.error) {
      this.recordApiError(snapshot.provider, snapshot.error);
      return;
    }
    this.saveToDisk();
  }

  recordApiError(provider: string, message: string): void {
    const now = new Date().toISOString();
    const clean = message.slice(0, 260);
    this.state.stats.apiErrors += 1;
    this.state.stats.lastErrorMessage = clean;
    this.state.stats.lastErrorAtUtc = now;
    this.state.stats.recentErrors.unshift({
      atUtc: now,
      provider: provider.slice(0, 40),
      message: clean,
    });
    if (this.state.stats.recentErrors.length > MAX_RECENT_ERRORS) {
      this.state.stats.recentErrors.length = MAX_RECENT_ERRORS;
    }
    this.saveToDisk();
  }

  resetStats(): BtcAdminStats {
    this.state.stats = {
      ...DEFAULT_STATS(),
      apiHealth: this.state.stats.apiHealth,
    };
    this.saveToDisk();
    return this.getStats();
  }
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export const btcConfigStore = new BtcConfigStore();
