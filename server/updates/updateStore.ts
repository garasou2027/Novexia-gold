import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NOVEXIA_BRAND } from '../../src/config/brand.ts';
import type {
  AdminUpdateOverviewDto,
  ApkReleaseDto,
  PublicUpdateManifestDto,
  UpdateAdoptionRecordDto,
  UpdateChannel,
  UpdateNotificationDto,
  WebReleaseDto,
} from '../../src/updates/types.ts';

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[0-9a-fA-F:]{32,128}$/;

export function isValidSemver(version: string): boolean {
  return SEMVER_RE.test(version.trim());
}

/**
 * Compares two semver strings (ignoring prerelease suffix for major.minor.patch ordering).
 * Returns -1 if a < b, 0 if equal, 1 if a > b.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const parse = (v: string) =>
    v
      .trim()
      .split('-')[0]!
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

interface StoreShape {
  activeWeb: WebReleaseDto;
  activeApk: ApkReleaseDto;
  webHistory: WebReleaseDto[];
  apkHistory: ApkReleaseDto[];
  adoptionDevices: Record<string, Record<string, number>>; // `${channel}:${version}` -> { deviceHash: ts }
  notifications: UpdateNotificationDto[];
}

const DEFAULT_WEB: WebReleaseDto = {
  version: NOVEXIA_BRAND.appVersion,
  buildNumber: NOVEXIA_BRAND.buildNumber,
  releaseNotes:
    'NOVEXIA v2.0.0 — Complete international fintech brand redesign, animated obsidian-and-gold login experience, welcome screen, versioned PWA auto-updates, and non-custodial TRON Nile wallet.',
  minSupportedVersion: '1.0.0',
  status: 'ACTIVE',
  mandatory: false,
  publishedAtUtc: new Date().toISOString(),
  publishedBy: 'system-default',
  rollbackTargetVersion: null,
};

const DEFAULT_APK: ApkReleaseDto = {
  version: NOVEXIA_BRAND.appVersion,
  versionCode: 200,
  releaseNotes:
    'NOVEXIA Android APK v2.0.0 — Updated display branding ("NOVEXIA"), icon, splash screen, and safe update check support. Native APK updates always require user approval.',
  minSupportedVersion: '1.0.0',
  downloadUrl: '',
  fileName: 'NOVEXIA-v2.0.0-signed.apk',
  sha256Signature: '',
  packageNameHint: 'Preserve existing Android applicationId and signing keystore',
  status: 'ACTIVE',
  mandatory: false,
  publishedAtUtc: new Date().toISOString(),
  publishedBy: 'system-default',
};

const STORE_FILE = path.resolve(process.cwd(), 'data', 'updates-store.json');

export class UpdateReleaseStore {
  private state: StoreShape;
  private readonly persistToDisk: boolean;

  constructor(options: { persistToDisk?: boolean } = {}) {
    this.persistToDisk =
      options.persistToDisk ?? process.env.NOVEXIA_DISABLE_DISK_STORE !== '1';
    this.state = {
      activeWeb: { ...DEFAULT_WEB },
      activeApk: { ...DEFAULT_APK },
      webHistory: [{ ...DEFAULT_WEB }],
      apkHistory: [{ ...DEFAULT_APK }],
      adoptionDevices: {},
      notifications: [],
    };
    if (this.persistToDisk) {
      this.load();
    }
  }

  private load(): void {
    try {
      if (!fs.existsSync(STORE_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')) as Partial<StoreShape>;
      if (raw.activeWeb && raw.activeApk) {
        this.state = {
          activeWeb: raw.activeWeb,
          activeApk: raw.activeApk,
          webHistory: Array.isArray(raw.webHistory) ? raw.webHistory : [raw.activeWeb],
          apkHistory: Array.isArray(raw.apkHistory) ? raw.apkHistory : [raw.activeApk],
          adoptionDevices: raw.adoptionDevices && typeof raw.adoptionDevices === 'object' ? raw.adoptionDevices : {},
          notifications: Array.isArray(raw.notifications) ? raw.notifications : [],
        };
      }
    } catch {
      // Safe fallback to defaults
    }
  }

  private save(): void {
    if (!this.persistToDisk) return;
    try {
      const dir = path.dirname(STORE_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(STORE_FILE, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {
      // Non-fatal in ephemeral containers
    }
  }

  private findPreviousStableWebVersion(): string | null {
    for (const r of this.state.webHistory) {
      if (r.version !== this.state.activeWeb.version && r.status === 'ACTIVE') {
        return r.version;
      }
    }
    return null;
  }

  getPublicManifest(): PublicUpdateManifestDto {
    return {
      serverTimeUtc: new Date().toISOString(),
      activeWeb: { ...this.state.activeWeb },
      activeApk: { ...this.state.activeApk },
      previousStableWebVersion: this.findPreviousStableWebVersion(),
      latestNotification: this.state.notifications[0] ?? null,
      updatePolicyNote:
        'Web updates download in the background via the versioned Service Worker and never interrupt active financial transactions, login sessions, or wallet data.',
      apkSecurityNote:
        'Android APK updates always require a newly built, validly signed APK and explicit user confirmation via Android’s official installer.',
    };
  }

  recordHeartbeat(channel: UpdateChannel, version: string, rawDeviceId: string): void {
    if (!isValidSemver(version)) return;
    const key = `${channel}:${version.trim()}`;
    const anonHash = crypto
      .createHash('sha256')
      .update(`${channel}:${rawDeviceId || 'anon'}`)
      .digest('hex')
      .slice(0, 16);
    if (!this.state.adoptionDevices[key]) {
      this.state.adoptionDevices[key] = {};
    }
    const bucket = this.state.adoptionDevices[key]!;
    // Cap tracked unique devices per version bucket to avoid unbounded memory growth
    if (Object.keys(bucket).length < 5000 || anonHash in bucket) {
      bucket[anonHash] = Date.now();
      this.save();
    }
  }

  getAdoptionSummary(): UpdateAdoptionRecordDto[] {
    const out: UpdateAdoptionRecordDto[] = [];
    for (const [key, devices] of Object.entries(this.state.adoptionDevices)) {
      const [channel, version] = key.split(':') as [UpdateChannel, string];
      const timestamps = Object.values(devices);
      if (timestamps.length === 0) continue;
      out.push({
        channel,
        version,
        deviceCount: timestamps.length,
        lastSeenAtUtc: new Date(Math.max(...timestamps)).toISOString(),
      });
    }
    return out.sort((a, b) => b.deviceCount - a.deviceCount);
  }

  publishWebRelease(params: {
    version: string;
    releaseNotes: string;
    minSupportedVersion?: string;
    mandatory?: boolean;
    publishedBy: string;
  }): WebReleaseDto {
    const version = params.version.trim();
    if (!isValidSemver(version)) {
      throw new Error('Web version must follow semantic versioning (e.g. 2.1.0).');
    }
    const minVer = (params.minSupportedVersion || this.state.activeWeb.minSupportedVersion).trim();
    if (!isValidSemver(minVer)) {
      throw new Error('Minimum supported version must follow semantic versioning.');
    }
    const release: WebReleaseDto = {
      version,
      buildNumber: this.state.activeWeb.buildNumber + 1,
      releaseNotes: params.releaseNotes.trim().slice(0, 1000) || `NOVEXIA Web v${version}`,
      minSupportedVersion: minVer,
      status: 'ACTIVE',
      mandatory: Boolean(params.mandatory),
      publishedAtUtc: new Date().toISOString(),
      publishedBy: params.publishedBy,
      rollbackTargetVersion: this.state.activeWeb.version,
    };
    this.state.activeWeb = release;
    this.state.webHistory.unshift(release);
    if (this.state.webHistory.length > 30) this.state.webHistory.length = 30;
    this.save();
    return release;
  }

  publishApkRelease(params: {
    version: string;
    versionCode: number;
    releaseNotes: string;
    minSupportedVersion?: string;
    downloadUrl: string;
    fileName?: string;
    sha256Signature?: string;
    packageNameHint?: string;
    mandatory?: boolean;
    publishedBy: string;
  }): ApkReleaseDto {
    const version = params.version.trim();
    if (!isValidSemver(version)) {
      throw new Error('APK version must follow semantic versioning (e.g. 2.1.0).');
    }
    const minVer = (params.minSupportedVersion || this.state.activeApk.minSupportedVersion).trim();
    if (!isValidSemver(minVer)) {
      throw new Error('Minimum supported APK version must follow semantic versioning.');
    }
    const url = params.downloadUrl.trim();
    if (url) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('APK download URL must be a valid HTTPS URL.');
      }
      if (parsed.protocol !== 'https:') {
        throw new Error('APK download URL must strictly use HTTPS.');
      }
    }
    const sig = (params.sha256Signature || '').trim();
    if (sig && !SHA256_RE.test(sig)) {
      throw new Error('APK SHA-256 signature fingerprint format is invalid.');
    }
    const code = Math.trunc(Number(params.versionCode));
    if (!Number.isFinite(code) || code <= 0) {
      throw new Error('APK versionCode must be a positive integer.');
    }

    const release: ApkReleaseDto = {
      version,
      versionCode: code,
      releaseNotes: params.releaseNotes.trim().slice(0, 1000) || `NOVEXIA APK v${version}`,
      minSupportedVersion: minVer,
      downloadUrl: url,
      fileName: (params.fileName || `NOVEXIA-v${version}-signed.apk`).trim().slice(0, 120),
      sha256Signature: sig,
      packageNameHint: (params.packageNameHint || DEFAULT_APK.packageNameHint).trim().slice(0, 160),
      status: 'ACTIVE',
      mandatory: Boolean(params.mandatory),
      publishedAtUtc: new Date().toISOString(),
      publishedBy: params.publishedBy,
    };
    this.state.activeApk = release;
    this.state.apkHistory.unshift(release);
    if (this.state.apkHistory.length > 30) this.state.apkHistory.length = 30;
    this.save();
    return release;
  }

  rollbackWebRelease(targetVersion: string | undefined, adminEmail: string): WebReleaseDto {
    const faultyVersion = this.state.activeWeb.version;
    const candidate = targetVersion
      ? this.state.webHistory.find((r) => r.version === targetVersion.trim())
      : this.state.webHistory.find((r) => r.version !== faultyVersion && r.status === 'ACTIVE');
    if (!candidate) {
      throw new Error('No previous stable web release available to roll back to.');
    }
    // Mark faulty release as ROLLED_BACK in history
    for (const r of this.state.webHistory) {
      if (r.version === faultyVersion) r.status = 'ROLLED_BACK';
    }
    this.state.activeWeb = {
      ...candidate,
      status: 'ACTIVE',
      rollbackTargetVersion: null,
      publishedAtUtc: new Date().toISOString(),
      publishedBy: `${adminEmail} (rollback from v${faultyVersion})`,
    };
    this.addNotification({
      channel: 'web',
      version: candidate.version,
      title: 'Web Update Rolled Back',
      message: `Release v${faultyVersion} was rolled back to stable v${candidate.version}. Safe cache recovery is recommended.`,
      createdBy: adminEmail,
    });
    this.save();
    return this.state.activeWeb;
  }

  disableRelease(channel: UpdateChannel, version: string, adminEmail: string): void {
    const clean = version.trim();
    if (channel === 'web') {
      const found = this.state.webHistory.find((r) => r.version === clean);
      if (!found) throw new Error(`Web release v${clean} not found.`);
      found.status = 'DISABLED';
      if (this.state.activeWeb.version === clean) {
        this.state.activeWeb = { ...this.state.activeWeb, status: 'DISABLED', mandatory: false };
      }
    } else {
      const found = this.state.apkHistory.find((r) => r.version === clean);
      if (!found) throw new Error(`APK release v${clean} not found.`);
      found.status = 'DISABLED';
      if (this.state.activeApk.version === clean) {
        this.state.activeApk = { ...this.state.activeApk, status: 'DISABLED', mandatory: false };
      }
    }
    this.addNotification({
      channel,
      version: clean,
      title: `Release v${clean} Disabled`,
      message: `Administrator disabled ${channel.toUpperCase()} release v${clean}.`,
      createdBy: adminEmail,
    });
    this.save();
  }

  addNotification(params: {
    channel: UpdateChannel | 'all';
    version: string;
    title: string;
    message: string;
    createdBy: string;
  }): UpdateNotificationDto {
    const notif: UpdateNotificationDto = {
      id: crypto.randomUUID(),
      channel: params.channel,
      version: params.version.trim(),
      title: params.title.trim().slice(0, 120),
      message: params.message.trim().slice(0, 500),
      createdAtUtc: new Date().toISOString(),
      createdBy: params.createdBy,
    };
    this.state.notifications.unshift(notif);
    if (this.state.notifications.length > 40) this.state.notifications.length = 40;
    this.save();
    return notif;
  }

  getAdminOverview(): AdminUpdateOverviewDto {
    return {
      activeWeb: { ...this.state.activeWeb },
      activeApk: { ...this.state.activeApk },
      webHistory: [...this.state.webHistory],
      apkHistory: [...this.state.apkHistory],
      adoption: this.getAdoptionSummary(),
      notifications: [...this.state.notifications],
    };
  }
}

export const updateStore = new UpdateReleaseStore();
