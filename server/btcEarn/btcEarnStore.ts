import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateBitcoinAddress } from '../btcRecovery/btcValidator.ts';

export interface BtcEarningSource {
  id: string;
  name: string;
  category: 'MISSIONS' | 'SURVEYS' | 'ADS_REWARDS' | 'LOYALTY' | 'LIGHTNING_FAUCET' | 'OTHER';
  officialUrl: string;
  documentationUrl: string;
  payoutMethod: string;
  minWithdrawal: string;
  fees: string;
  conditions: string;
  enabled: boolean;
  verifiedByAdmin: boolean;
  createdAtUtc: string;
}

export interface BtcPendingRewardClaim {
  id: string;
  sourceId: string;
  sourceName: string;
  expectedSats: string; // integer satoshis declared by provider (NOT confirmed until on-chain!)
  note: string;
  status: 'PENDING' | 'MATCHED_ON_CHAIN' | 'CANCELLED';
  matchedTxid: string | null;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface BtcEarnConfig {
  moduleEnabled: boolean;
  clientAccessEnabled: boolean;
  adminBtcAddress: string | null;
  adminBtcAddressType: string | null;
  adminAddressVerifiedAtUtc: string | null;
  sources: BtcEarningSource[];
  pendingClaims: BtcPendingRewardClaim[];
  apiErrors: Array<{ atUtc: string; source: string; message: string }>;
  updatedBy: string;
  updatedAtUtc: string;
}

const MAX_ERRORS = 25;

// Only well-documented, verifiable real-world platforms with official docs & terms —
// zero invented payouts, zero automated click/survey bots.
const INITIAL_VERIFIED_SOURCES: BtcEarningSource[] = [
  {
    id: 'src-satsback',
    name: 'Satsback',
    category: 'LOYALTY',
    officialUrl: 'https://satsback.com',
    documentationUrl: 'https://satsback.com/faq',
    payoutMethod: 'Bitcoin Lightning / On-chain (selon montant)',
    minWithdrawal: 'Vérifier conditions actuelles sur satsback.com',
    fees: 'Frais réseau selon méthode',
    conditions: 'Programme de cashback légal sur achats marchands partenaires (sans bot ni automatisation).',
    enabled: true,
    verifiedByAdmin: true,
    createdAtUtc: new Date().toISOString(),
  },
  {
    id: 'src-fold',
    name: 'Fold',
    category: 'LOYALTY',
    officialUrl: 'https://foldapp.com',
    documentationUrl: 'https://support.foldapp.com',
    payoutMethod: 'Bitcoin On-chain (vérifier disponibilité régionale)',
    minWithdrawal: 'Vérifier conditions actuelles sur foldapp.com',
    fees: 'Variable selon retrait',
    conditions: 'Programme de récompenses en satoshis soumis à éligibilité pays et conditions officielles.',
    enabled: true,
    verifiedByAdmin: true,
    createdAtUtc: new Date().toISOString(),
  },
  {
    id: 'src-lolli',
    name: 'Lolli',
    category: 'LOYALTY',
    officialUrl: 'https://www.lolli.com',
    documentationUrl: 'https://www.lolli.com/terms',
    payoutMethod: 'Bitcoin On-chain',
    minWithdrawal: 'Vérifier conditions actuelles sur lolli.com',
    fees: 'Voir grille officielle',
    conditions: 'Cashback en BTC chez marchands participants. Aucune garantie de revenu.',
    enabled: true,
    verifiedByAdmin: true,
    createdAtUtc: new Date().toISOString(),
  },
];

const DEFAULT_CONFIG = (): BtcEarnConfig => ({
  moduleEnabled: true,
  clientAccessEnabled: false,
  adminBtcAddress: null,
  adminBtcAddressType: null,
  adminAddressVerifiedAtUtc: null,
  sources: INITIAL_VERIFIED_SOURCES,
  pendingClaims: [],
  apiErrors: [],
  updatedBy: 'system',
  updatedAtUtc: new Date().toISOString(),
});

export class BtcEarnStore {
  private readonly filePath: string;
  private readonly diskDisabled: boolean;
  private config: BtcEarnConfig;

  constructor(filePath?: string) {
    this.diskDisabled = process.env.NOVEXIA_DISABLE_DISK_STORE === '1';
    this.filePath =
      filePath ?? path.resolve(process.cwd(), 'data', 'btc-earn-config.json');
    this.config = DEFAULT_CONFIG();
    this.load();
  }

  private load(): void {
    if (this.diskDisabled) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<BtcEarnConfig>;
      this.config = {
        ...DEFAULT_CONFIG(),
        ...parsed,
        sources: Array.isArray(parsed.sources) ? parsed.sources : INITIAL_VERIFIED_SOURCES,
        pendingClaims: Array.isArray(parsed.pendingClaims) ? parsed.pendingClaims : [],
        apiErrors: Array.isArray(parsed.apiErrors) ? parsed.apiErrors.slice(0, MAX_ERRORS) : [],
      };
    } catch {
      // Keep defaults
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

  getAdminConfig(): BtcEarnConfig {
    return {
      ...this.config,
      sources: this.config.sources.map((s) => ({ ...s })),
      pendingClaims: this.config.pendingClaims.map((c) => ({ ...c })),
      apiErrors: this.config.apiErrors.map((e) => ({ ...e })),
    };
  }

  getClientView(): {
    moduleEnabled: boolean;
    clientAccessEnabled: boolean;
    sources: BtcEarningSource[];
  } {
    return {
      moduleEnabled: this.config.moduleEnabled,
      clientAccessEnabled: this.config.clientAccessEnabled,
      sources: this.config.sources.filter((s) => s.enabled).map((s) => ({ ...s })),
    };
  }

  setAdminAddress(address: string, updatedBy: string): {
    ok: boolean;
    error?: string;
    config?: BtcEarnConfig;
  } {
    const trimmed = (address ?? '').trim();
    if (/^(tb1|m|n|2|bcrt1)/i.test(trimmed)) {
      return {
        ok: false,
        error: 'Adresse Testnet / Regtest refusée. Utilisez uniquement une adresse Bitcoin Mainnet.',
      };
    }
    const v = validateBitcoinAddress(trimmed);
    if (!v.valid) {
      return { ok: false, error: v.error ?? 'Adresse Bitcoin Mainnet invalide.' };
    }
    const now = new Date().toISOString();
    this.config.adminBtcAddress = v.normalized;
    this.config.adminBtcAddressType = v.addressType;
    this.config.adminAddressVerifiedAtUtc = now;
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = now;
    this.save();
    return { ok: true, config: this.getAdminConfig() };
  }

  deleteAdminAddress(updatedBy: string): BtcEarnConfig {
    this.config.adminBtcAddress = null;
    this.config.adminBtcAddressType = null;
    this.config.adminAddressVerifiedAtUtc = null;
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = new Date().toISOString();
    this.save();
    return this.getAdminConfig();
  }

  updateSettings(
    patch: Partial<{ moduleEnabled: boolean; clientAccessEnabled: boolean }>,
    updatedBy: string,
  ): BtcEarnConfig {
    if (typeof patch.moduleEnabled === 'boolean') this.config.moduleEnabled = patch.moduleEnabled;
    if (typeof patch.clientAccessEnabled === 'boolean') {
      this.config.clientAccessEnabled = patch.clientAccessEnabled;
    }
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = new Date().toISOString();
    this.save();
    return this.getAdminConfig();
  }

  addSource(
    input: Omit<BtcEarningSource, 'id' | 'createdAtUtc'>,
    updatedBy: string,
  ): BtcEarningSource {
    const safeUrl = (u: string) => {
      const t = (u ?? '').trim();
      return /^https:\/\//i.test(t) ? t.slice(0, 260) : '';
    };
    const item: BtcEarningSource = {
      id: crypto.randomUUID(),
      name: String(input.name ?? '').trim().slice(0, 64) || 'Source BTC',
      category: input.category ?? 'MISSIONS',
      officialUrl: safeUrl(input.officialUrl),
      documentationUrl: safeUrl(input.documentationUrl),
      payoutMethod: String(input.payoutMethod ?? '').trim().slice(0, 120),
      minWithdrawal: String(input.minWithdrawal ?? '').trim().slice(0, 120),
      fees: String(input.fees ?? '').trim().slice(0, 120),
      conditions: String(input.conditions ?? '').trim().slice(0, 260),
      enabled: input.enabled !== false,
      verifiedByAdmin: Boolean(input.verifiedByAdmin),
      createdAtUtc: new Date().toISOString(),
    };
    this.config.sources.unshift(item);
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = new Date().toISOString();
    this.save();
    return { ...item };
  }

  toggleSource(id: string, enabled: boolean, updatedBy: string): BtcEarningSource | null {
    const s = this.config.sources.find((x) => x.id === id);
    if (!s) return null;
    s.enabled = enabled;
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = new Date().toISOString();
    this.save();
    return { ...s };
  }

  deleteSource(id: string, updatedBy: string): boolean {
    const before = this.config.sources.length;
    this.config.sources = this.config.sources.filter((x) => x.id !== id);
    if (this.config.sources.length === before) return false;
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = new Date().toISOString();
    this.save();
    return true;
  }

  addPendingClaim(
    input: { sourceId: string; sourceName: string; expectedSats: string; note?: string },
    updatedBy: string,
  ): BtcPendingRewardClaim {
    const cleanSats = /^\d+$/.test(String(input.expectedSats ?? '').trim())
      ? String(input.expectedSats).trim()
      : '0';
    const now = new Date().toISOString();
    const claim: BtcPendingRewardClaim = {
      id: crypto.randomUUID(),
      sourceId: String(input.sourceId ?? '').slice(0, 64),
      sourceName: String(input.sourceName ?? 'Source externe').trim().slice(0, 80),
      expectedSats: cleanSats,
      note: String(input.note ?? '').trim().slice(0, 200),
      // NEVER mark confirmed until verified on-chain with a real txid
      status: 'PENDING',
      matchedTxid: null,
      createdAtUtc: now,
      updatedAtUtc: now,
    };
    this.config.pendingClaims.unshift(claim);
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = now;
    this.save();
    return { ...claim };
  }

  deletePendingClaim(id: string, updatedBy: string): boolean {
    const before = this.config.pendingClaims.length;
    this.config.pendingClaims = this.config.pendingClaims.filter((c) => c.id !== id);
    if (this.config.pendingClaims.length === before) return false;
    this.config.updatedBy = updatedBy || 'admin';
    this.config.updatedAtUtc = new Date().toISOString();
    this.save();
    return true;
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

export const btcEarnStore = new BtcEarnStore();
