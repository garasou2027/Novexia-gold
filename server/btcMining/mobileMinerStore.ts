import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface MobileMinerSafetySettings {
  threads: number; // default 1, hard cap 1..2
  dutyCyclePct: number; // default 25%, hard cap 10..70
  maxSessionSec: number; // default 600s (10 min), hard cap 30..1800
  maxBatteryTempC: number; // default 40°C, hard cap 34..44
  minBatteryPct: number; // default 25%, hard cap 15..80
  autoStopOnThermalSevere: boolean; // always true (cannot be disabled)
  allowAutoStartOnBoot: false; // strictly forbidden
  workerName: string;
}

export interface MobileMinerTelemetry {
  engineState: 'RUNNING' | 'PAUSED' | 'ENGINE OFFLINE' | 'STOPPED_SAFETY';
  stratumState: string;
  poolUrl: string;
  workerName: string;
  hashrateHps: number | null;
  hashesDone: number;
  sharesSubmitted: number;
  sharesAccepted: number;
  sharesRejected: number;
  batteryTempC: number | null;
  batteryPct: number | null;
  thermalStatus: string;
  cpuLoadPct: number | null;
  threads: number;
  dutyCyclePct: number;
  sessionSeconds: number;
  stopReason: string | null;
  receivedAtUtc: string;
}

interface MobileMinerDiskState {
  tokenHash: string | null;
  tokenCreatedAtUtc: string | null;
  stopRequested: boolean;
  settings: MobileMinerSafetySettings;
  telemetry: MobileMinerTelemetry | null;
}

const HEARTBEAT_TTL_MS = 15_000;

export const OFFLINE_CPP_BENCHMARK_REFERENCE = {
  arch: 'x86_64 (serveur hôte — NON représentatif d’un smartphone ARM64)',
  compiler: 'g++ -std=c++17 -O3 -Wall -Wextra',
  fipsSha256AbcPassed: true,
  genesisBlock0Passed: true,
  genesisBlockHash: '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
  genesisNonceFound: 2083236893,
  stopFlagImmediatePassed: true,
  hashesMeasured: 1_671_168,
  elapsedSeconds: 2.00922,
  hashrateHps: 831_749,
  androidArm64BinaryCompiled: false,
  note: 'Android SDK/NDK/Gradle absents de cet environnement serveur : le projet compagnon ARM64 est prêt dans android-mobile-miner/ mais doit être compilé dans Android Studio.',
};

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function defaultState(): MobileMinerDiskState {
  return {
    tokenHash: null,
    tokenCreatedAtUtc: null,
    stopRequested: false,
    settings: {
      threads: 1,
      dutyCyclePct: 25,
      maxSessionSec: 600,
      maxBatteryTempC: 40,
      minBatteryPct: 25,
      autoStopOnThermalSevere: true,
      allowAutoStartOnBoot: false,
      workerName: 'android01',
    },
    telemetry: null,
  };
}

export class MobileMinerStore {
  private readonly filePath: string;
  private readonly diskDisabled: boolean;
  private state: MobileMinerDiskState;

  constructor(filePath?: string) {
    this.diskDisabled = process.env.NOVEXIA_DISABLE_DISK_STORE === '1';
    this.filePath = filePath ?? path.resolve(process.cwd(), 'data', 'btc-mobile-miner.json');
    this.state = defaultState();
    this.load();
  }

  private load(): void {
    if (this.diskDisabled) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<MobileMinerDiskState>;
      const def = defaultState();
      this.state = {
        ...def,
        ...parsed,
        settings: {
          ...def.settings,
          ...(parsed.settings ?? {}),
          autoStopOnThermalSevere: true,
          allowAutoStartOnBoot: false,
        },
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
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Ignore read-only environments
    }
  }

  generatePairingToken(): { token: string; createdAtUtc: string } {
    const token = `nxm_${crypto.randomBytes(24).toString('base64url')}`;
    const now = new Date().toISOString();
    this.state.tokenHash = hashToken(token);
    this.state.tokenCreatedAtUtc = now;
    this.state.stopRequested = false;
    this.save();
    return { token, createdAtUtc: now };
  }

  revokePairingToken(): void {
    this.state.tokenHash = null;
    this.state.tokenCreatedAtUtc = null;
    this.state.stopRequested = true;
    this.state.telemetry = null;
    this.save();
  }

  verifyToken(rawToken: string): boolean {
    if (!this.state.tokenHash || !rawToken) return false;
    const candidate = Buffer.from(hashToken(rawToken), 'hex');
    const stored = Buffer.from(this.state.tokenHash, 'hex');
    if (candidate.length !== stored.length) return false;
    return crypto.timingSafeEqual(candidate, stored);
  }

  updateSettings(patch: Partial<MobileMinerSafetySettings>): MobileMinerSafetySettings {
    const s = this.state.settings;
    if (typeof patch.threads === 'number' && Number.isFinite(patch.threads)) {
      s.threads = Math.min(2, Math.max(1, Math.round(patch.threads)));
    }
    if (typeof patch.dutyCyclePct === 'number' && Number.isFinite(patch.dutyCyclePct)) {
      s.dutyCyclePct = Math.min(70, Math.max(10, Math.round(patch.dutyCyclePct)));
    }
    if (typeof patch.maxSessionSec === 'number' && Number.isFinite(patch.maxSessionSec)) {
      s.maxSessionSec = Math.min(1800, Math.max(30, Math.round(patch.maxSessionSec)));
    }
    if (typeof patch.maxBatteryTempC === 'number' && Number.isFinite(patch.maxBatteryTempC)) {
      s.maxBatteryTempC = Math.min(44, Math.max(34, patch.maxBatteryTempC));
    }
    if (typeof patch.minBatteryPct === 'number' && Number.isFinite(patch.minBatteryPct)) {
      s.minBatteryPct = Math.min(80, Math.max(15, Math.round(patch.minBatteryPct)));
    }
    if (typeof patch.workerName === 'string' && patch.workerName.trim()) {
      s.workerName = patch.workerName.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'android01';
    }
    // Hard-locked safety rules (cannot be disabled)
    s.autoStopOnThermalSevere = true;
    s.allowAutoStartOnBoot = false;
    this.save();
    return { ...s };
  }

  requestStop(): void {
    this.state.stopRequested = true;
    if (this.state.telemetry) {
      this.state.telemetry.engineState = 'ENGINE OFFLINE';
      this.state.telemetry.stratumState = 'DISCONNECTED';
      this.state.telemetry.hashrateHps = 0;
      this.state.telemetry.stopReason = 'ADMIN_STOP: arrêt demandé depuis le tableau de bord NOVEXIA.';
      this.state.telemetry.receivedAtUtc = new Date().toISOString();
    }
    this.save();
  }

  recordTelemetry(input: Omit<MobileMinerTelemetry, 'receivedAtUtc'>): { stopRequested: boolean } {
    const cleanNum = (v: unknown, fallback = 0): number =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
    const cleanOpt = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? v : null;

    this.state.telemetry = {
      engineState:
        input.engineState === 'RUNNING' ||
        input.engineState === 'PAUSED' ||
        input.engineState === 'STOPPED_SAFETY'
          ? input.engineState
          : 'ENGINE OFFLINE',
      stratumState: String(input.stratumState ?? 'DISCONNECTED').slice(0, 40),
      poolUrl: 'stratum+tls://public-pool.io:4333',
      workerName: String(input.workerName ?? this.state.settings.workerName).slice(0, 32),
      hashrateHps: cleanOpt(input.hashrateHps),
      hashesDone: Math.floor(cleanNum(input.hashesDone)),
      sharesSubmitted: Math.floor(cleanNum(input.sharesSubmitted)),
      sharesAccepted: Math.floor(cleanNum(input.sharesAccepted)),
      sharesRejected: Math.floor(cleanNum(input.sharesRejected)),
      batteryTempC: cleanOpt(input.batteryTempC),
      batteryPct: cleanOpt(input.batteryPct),
      thermalStatus: String(input.thermalStatus ?? 'UNKNOWN').slice(0, 24),
      cpuLoadPct: cleanOpt(input.cpuLoadPct),
      threads: Math.min(2, Math.max(1, Math.floor(cleanNum(input.threads, 1)))),
      dutyCyclePct: Math.min(100, Math.max(0, Math.floor(cleanNum(input.dutyCyclePct, 0)))),
      sessionSeconds: Math.floor(cleanNum(input.sessionSeconds)),
      stopReason: input.stopReason ? String(input.stopReason).slice(0, 200) : null,
      receivedAtUtc: new Date().toISOString(),
    };
    if (this.state.telemetry.engineState !== 'RUNNING') {
      this.state.stopRequested = false;
    }
    this.save();
    return { stopRequested: this.state.stopRequested };
  }

  getView(nowMs = Date.now()): {
    pairingConfigured: boolean;
    tokenCreatedAtUtc: string | null;
    stopRequested: boolean;
    poolEndpoint: {
      url: string;
      mode: 'SOLO';
      password: 'x';
      usernameTemplate: string;
    };
    settings: MobileMinerSafetySettings;
    online: boolean;
    engineState: 'RUNNING' | 'PAUSED' | 'ENGINE OFFLINE' | 'STOPPED_SAFETY';
    telemetry: MobileMinerTelemetry | null;
    benchmarkReference: typeof OFFLINE_CPP_BENCHMARK_REFERENCE;
  } {
    const t = this.state.telemetry;
    const ageMs = t ? nowMs - Date.parse(t.receivedAtUtc) : Infinity;
    const fresh = Boolean(t && Number.isFinite(ageMs) && ageMs <= HEARTBEAT_TTL_MS);
    const engineState =
      fresh && t ? t.engineState : 'ENGINE OFFLINE';

    return {
      pairingConfigured: Boolean(this.state.tokenHash),
      tokenCreatedAtUtc: this.state.tokenCreatedAtUtc,
      stopRequested: this.state.stopRequested,
      poolEndpoint: {
        url: 'stratum+tls://public-pool.io:4333',
        mode: 'SOLO',
        password: 'x',
        usernameTemplate: `BTC_ADDRESS.${this.state.settings.workerName}`,
      },
      settings: { ...this.state.settings },
      online: fresh && engineState === 'RUNNING',
      engineState,
      telemetry: fresh && t ? { ...t } : null,
      benchmarkReference: OFFLINE_CPP_BENCHMARK_REFERENCE,
    };
  }
}

export const mobileMinerStore = new MobileMinerStore();
