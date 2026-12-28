import { apiUrl, getFetchCredentials, parseJsonResponseSafely } from '../config/apiConfig.ts';
import { NOVEXIA_BRAND } from '../config/brand.ts';
import { getAuthHeaders } from './saasApi.ts';
import { subscribeAppConfig, type ExtendedCloudAppConfig } from './firebasePersistence.ts';
import { isPermanentPublicUrl } from './persistenceCore.ts';
import type {
  AdminUpdateOverviewDto,
  ClientUpdateCheckResult,
  PublicUpdateManifestDto,
  UpdateChannel,
} from '../updates/types.ts';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const DEVICE_ID_KEY = 'novexia_device_id';
const CHECK_INTERVAL_MS = 15 * 60 * 1000;

function compareClientSemver(a: string, b: string): -1 | 0 | 1 {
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

function getOrCreateAnonymousDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const id =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `dev-${Math.random().toString(36).slice(2, 12)}`;
    window.localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return 'ephemeral';
  }
}

export interface UpdateManagerState {
  installedVersion: string;
  manifest: PublicUpdateManifestDto | null;
  swUpdateReady: boolean;
  webCheck: ClientUpdateCheckResult | null;
  apkCheck: ClientUpdateCheckResult | null;
  postponed: boolean;
  activeFinancialTxCount: number;
  installAvailable: boolean;
  isStandalone: boolean;
  isIOS: boolean;
}

type StateListener = (state: UpdateManagerState) => void;

class NovexiaUpdateManager {
  private listeners = new Set<StateListener>();
  private swRegistration: ServiceWorkerRegistration | null = null;
  private waitingWorker: ServiceWorker | null = null;
  private checkTimer: number | null = null;
  private deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
  private reloading = false;
  private started = false;
  private unsubCloudConfig: (() => void) | null = null;
  private cloudActiveApk: ExtendedCloudAppConfig['activeApk'] | null = null;
  private cloudActiveWeb: ExtendedCloudAppConfig['activeWeb'] | null = null;

  private state: UpdateManagerState = {
    installedVersion: NOVEXIA_BRAND.appVersion,
    manifest: null,
    swUpdateReady: false,
    webCheck: null,
    apkCheck: null,
    postponed: false,
    activeFinancialTxCount: 0,
    installAvailable: false,
    isStandalone: false,
    isIOS: false,
  };

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  getState(): UpdateManagerState {
    return { ...this.state };
  }

  private emit(): void {
    const snap = this.getState();
    for (const l of this.listeners) l(snap);
  }

  /**
   * Prevents updates from reloading while a wallet signing, broadcast, or payment flow is active.
   */
  setFinancialOperationActive(active: boolean): void {
    this.state.activeFinancialTxCount = Math.max(
      0,
      this.state.activeFinancialTxCount + (active ? 1 : -1),
    );
    this.emit();
  }

  postponeUpdate(): void {
    this.state.postponed = true;
    this.emit();
  }

  start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;

    this.state.isStandalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    this.state.isIOS = /iphone|ipad|ipod/i.test(window.navigator.userAgent);

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e as BeforeInstallPromptEvent;
      this.state.installAvailable = true;
      this.emit();
    });
    window.addEventListener('appinstalled', () => {
      this.deferredInstallPrompt = null;
      this.state.installAvailable = false;
      this.state.isStandalone = true;
      this.emit();
    });

    this.registerServiceWorker();
    this.startFirestoreReleaseSync();
    void this.checkForUpdates();
    this.checkTimer = window.setInterval(() => void this.checkForUpdates(), CHECK_INTERVAL_MS);
  }

  private startFirestoreReleaseSync(): void {
    try {
      this.unsubCloudConfig = subscribeAppConfig((cfg) => {
        if (!cfg) return;
        this.cloudActiveApk = cfg.activeApk ?? null;
        this.cloudActiveWeb = cfg.activeWeb ?? null;
        this.applyCloudOverrides();
      });
    } catch {
      // Non-fatal fallback to backend manifest
    }
  }

  private applyCloudOverrides(): void {
    const installed = NOVEXIA_BRAND.appVersion;
    const baseManifest: PublicUpdateManifestDto = this.state.manifest ?? {
      serverTimeUtc: new Date().toISOString(),
      activeWeb: {
        version: installed,
        buildNumber: 1,
        releaseNotes: '',
        minSupportedVersion: '1.0.0',
        mandatory: false,
        status: 'ACTIVE',
        publishedAtUtc: '',
        publishedBy: 'firebase',
        rollbackTargetVersion: null,
      },
      activeApk: {
        version: installed,
        versionCode: 1,
        releaseNotes: '',
        minSupportedVersion: '1.0.0',
        mandatory: false,
        status: 'ACTIVE',
        publishedAtUtc: '',
        publishedBy: 'firebase',
        downloadUrl: '',
        fileName: '',
        sha256Signature: '',
        packageNameHint: 'com.novexia.gold',
      },
      previousStableWebVersion: null,
      latestNotification: null,
      updatePolicyNote: 'Firebase Cloud synced',
      apkSecurityNote: 'User-approved official installation required.',
    };

    let changed = false;
    const nextWeb = { ...baseManifest.activeWeb };
    const nextApk = { ...baseManifest.activeApk };

    if (this.cloudActiveWeb && typeof this.cloudActiveWeb.version === 'string' && this.cloudActiveWeb.version) {
      nextWeb.version = this.cloudActiveWeb.version;
      nextWeb.minSupportedVersion = this.cloudActiveWeb.minSupportedVersion || nextWeb.minSupportedVersion;
      nextWeb.releaseNotes = this.cloudActiveWeb.releaseNotes ?? nextWeb.releaseNotes;
      nextWeb.mandatory = Boolean(this.cloudActiveWeb.mandatory);
      nextWeb.status = this.cloudActiveWeb.status || 'ACTIVE';
      nextWeb.publishedAtUtc = this.cloudActiveWeb.publishedAtUtc || nextWeb.publishedAtUtc;
      changed = true;
    }

    if (
      this.cloudActiveApk &&
      typeof this.cloudActiveApk.downloadUrl === 'string' &&
      isPermanentPublicUrl(this.cloudActiveApk.downloadUrl, false)
    ) {
      nextApk.version = this.cloudActiveApk.version || nextApk.version;
      nextApk.versionCode = Number(this.cloudActiveApk.versionCode || nextApk.versionCode || 1);
      nextApk.minSupportedVersion = this.cloudActiveApk.minSupportedVersion || nextApk.minSupportedVersion;
      nextApk.downloadUrl = this.cloudActiveApk.downloadUrl;
      nextApk.fileName = this.cloudActiveApk.fileName || nextApk.fileName;
      nextApk.sha256Signature = this.cloudActiveApk.sha256Signature || '';
      nextApk.releaseNotes = this.cloudActiveApk.releaseNotes ?? nextApk.releaseNotes;
      nextApk.mandatory = Boolean(this.cloudActiveApk.mandatory);
      nextApk.status = this.cloudActiveApk.status || 'ACTIVE';
      nextApk.publishedAtUtc = this.cloudActiveApk.publishedAtUtc || nextApk.publishedAtUtc;
      changed = true;
    }

    if (!changed) return;

    this.state.manifest = {
      ...baseManifest,
      activeWeb: nextWeb,
      activeApk: nextApk,
    };

    this.state.webCheck = {
      installedVersion: installed,
      latestVersion: nextWeb.version,
      minSupportedVersion: nextWeb.minSupportedVersion,
      updateAvailable:
        nextWeb.status === 'ACTIVE' && compareClientSemver(installed, nextWeb.version) < 0,
      forceUpdateRequired:
        nextWeb.status === 'ACTIVE' &&
        (nextWeb.mandatory || compareClientSemver(installed, nextWeb.minSupportedVersion) < 0),
      disabledOrRolledBack: nextWeb.status !== 'ACTIVE',
      releaseNotes: nextWeb.releaseNotes,
      channel: 'web',
    };

    this.state.apkCheck = {
      installedVersion: installed,
      latestVersion: nextApk.version,
      minSupportedVersion: nextApk.minSupportedVersion,
      updateAvailable:
        nextApk.status === 'ACTIVE' && compareClientSemver(installed, nextApk.version) < 0,
      forceUpdateRequired:
        nextApk.status === 'ACTIVE' &&
        (nextApk.mandatory || compareClientSemver(installed, nextApk.minSupportedVersion) < 0),
      disabledOrRolledBack: nextApk.status !== 'ACTIVE',
      releaseNotes: nextApk.releaseNotes,
      channel: 'apk',
    };

    this.emit();
  }

  dispose(): void {
    this.unsubCloudConfig?.();
    this.unsubCloudConfig = null;
    if (this.checkTimer !== null) {
      window.clearInterval(this.checkTimer);
      this.checkTimer = null;
    }
  }

  async promptInstall(): Promise<boolean> {
    if (!this.deferredInstallPrompt) return false;
    await this.deferredInstallPrompt.prompt();
    const { outcome } = await this.deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      this.deferredInstallPrompt = null;
      this.state.installAvailable = false;
      this.state.isStandalone = true;
      this.emit();
      return true;
    }
    return false;
  }

  private registerServiceWorker(): void {
    if (!('serviceWorker' in navigator)) return;

    const host = window.location.hostname;
    const isDevOrPreview =
      Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV) ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.startsWith('ais-dev-');

    if (isDevOrPreview) {
      // Never cache Vite dev modules in a Service Worker; actively purge stale SW caches
      // so returning browsers never crash on mixed old/new ES module exports.
      void navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => undefined);
      if ('caches' in window) {
        void caches
          .keys()
          .then((keys) =>
            Promise.all(keys.filter((k) => k.startsWith('novexia-')).map((k) => caches.delete(k))),
          )
          .catch(() => undefined);
      }
      return;
    }

    // Register versioned safe SW without blocking app render.
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        this.swRegistration = reg;
        void reg.update().catch(() => undefined);
        if (reg.waiting) {
          this.waitingWorker = reg.waiting;
          this.state.swUpdateReady = true;
          this.emit();
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              this.waitingWorker = installing;
              this.state.swUpdateReady = true;
              this.state.postponed = false;
              this.emit();
            }
          });
        });
      })
      .catch(() => {
        // Non-fatal in preview environments that disallow SW registration
      });

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (this.reloading || this.state.activeFinancialTxCount > 0) return;
      this.reloading = true;
      window.location.reload();
    });

    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'CACHES_CLEARED' && this.state.activeFinancialTxCount === 0) {
        window.location.reload();
      }
    });
  }

  async checkForUpdates(): Promise<void> {
    try {
      void this.swRegistration?.update().catch(() => undefined);
      const res = await fetch(apiUrl('/api/updates/manifest'), {
        credentials: getFetchCredentials(),
        cache: 'no-store',
      });
      if (!res.ok) return;
      const manifest = await parseJsonResponseSafely<PublicUpdateManifestDto>(res);
      this.state.manifest = manifest;

      const installed = NOVEXIA_BRAND.appVersion;
      const web = manifest.activeWeb;
      const apk = manifest.activeApk;

      this.state.webCheck = {
        installedVersion: installed,
        latestVersion: web.version,
        minSupportedVersion: web.minSupportedVersion,
        updateAvailable:
          web.status === 'ACTIVE' && compareClientSemver(installed, web.version) < 0,
        forceUpdateRequired:
          web.status === 'ACTIVE' &&
          (web.mandatory || compareClientSemver(installed, web.minSupportedVersion) < 0),
        disabledOrRolledBack: web.status !== 'ACTIVE',
        releaseNotes: web.releaseNotes,
        channel: 'web',
      };

      this.state.apkCheck = {
        installedVersion: installed,
        latestVersion: apk.version,
        minSupportedVersion: apk.minSupportedVersion,
        updateAvailable:
          apk.status === 'ACTIVE' && compareClientSemver(installed, apk.version) < 0,
        forceUpdateRequired:
          apk.status === 'ACTIVE' &&
          (apk.mandatory || compareClientSemver(installed, apk.minSupportedVersion) < 0),
        disabledOrRolledBack: apk.status !== 'ACTIVE',
        releaseNotes: apk.releaseNotes,
        channel: 'apk',
      };

      // Always keep Firebase Cloud activeApk/activeWeb as authoritative override if present
      if (this.cloudActiveApk || this.cloudActiveWeb) {
        this.applyCloudOverrides();
      } else {
        this.emit();
      }

      // Anonymous version adoption heartbeat (no PII, no wallet data)
      void fetch(apiUrl('/api/updates/heartbeat'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: getFetchCredentials(),
        body: JSON.stringify({
          channel: this.state.isStandalone ? 'apk' : 'web',
          version: installed,
          deviceId: getOrCreateAnonymousDeviceId(),
        }),
      }).catch(() => undefined);
    } catch {
      // Offline / unreachable — stay on current safe version
    }
  }

  /**
   * Activates waiting Service Worker or reloads safely ONLY when no financial transaction is active.
   * Preserves localStorage, cookies, IndexedDB, login sessions, and wallet backups.
   */
  applyUpdateNow(): { applied: boolean; reason?: string } {
    if (this.state.activeFinancialTxCount > 0) {
      return {
        applied: false,
        reason: 'Finish the active financial transaction before updating.',
      };
    }
    if (this.waitingWorker) {
      this.waitingWorker.postMessage({ type: 'UPDATE_NOW' });
      return { applied: true };
    }
    this.reloading = true;
    window.location.reload();
    return { applied: true };
  }

  /**
   * Rollback / recovery action: clears ONLY static app-shell caches (never credentials or wallet data).
   */
  async clearStaticCachesAndRecover(): Promise<void> {
    if (this.state.activeFinancialTxCount > 0) return;
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(
          keys.filter((k) => k.startsWith('novexia-static-')).map((k) => caches.delete(k)),
        );
      }
      if (navigator.serviceWorker?.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_CACHES_AND_RELOAD' });
      } else {
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  }

  // --- Admin API helpers ---
  async getAdminOverview(): Promise<AdminUpdateOverviewDto> {
    const res = await fetch(apiUrl('/api/updates/admin/overview'), {
      credentials: getFetchCredentials(),
      headers: { Accept: 'application/json', ...getAuthHeaders() },
    });
    const data = await parseJsonResponseSafely<AdminUpdateOverviewDto & { message?: string }>(res);
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    return data;
  }

  async publishWebRelease(payload: {
    version: string;
    releaseNotes: string;
    minSupportedVersion: string;
    mandatory: boolean;
  }): Promise<AdminUpdateOverviewDto> {
    const res = await fetch(apiUrl('/api/updates/admin/web'), {
      method: 'POST',
      credentials: getFetchCredentials(),
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify(payload),
    });
    const data = await parseJsonResponseSafely<{ overview: AdminUpdateOverviewDto; message?: string }>(res);
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    await this.checkForUpdates();
    return data.overview;
  }

  async publishApkRelease(payload: {
    version: string;
    versionCode: number;
    releaseNotes: string;
    minSupportedVersion: string;
    downloadUrl: string;
    fileName: string;
    sha256Signature: string;
    mandatory: boolean;
  }): Promise<AdminUpdateOverviewDto> {
    const res = await fetch(apiUrl('/api/updates/admin/apk'), {
      method: 'POST',
      credentials: getFetchCredentials(),
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify(payload),
    });
    const data = await parseJsonResponseSafely<{ overview: AdminUpdateOverviewDto; message?: string }>(res);
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    await this.checkForUpdates();
    return data.overview;
  }

  async rollbackWeb(targetVersion?: string): Promise<AdminUpdateOverviewDto> {
    const res = await fetch(apiUrl('/api/updates/admin/rollback'), {
      method: 'POST',
      credentials: getFetchCredentials(),
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ targetVersion }),
    });
    const data = await parseJsonResponseSafely<{ overview: AdminUpdateOverviewDto; message?: string }>(res);
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    await this.checkForUpdates();
    return data.overview;
  }

  async disableRelease(channel: UpdateChannel, version: string): Promise<AdminUpdateOverviewDto> {
    const res = await fetch(apiUrl('/api/updates/admin/disable'), {
      method: 'POST',
      credentials: getFetchCredentials(),
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ channel, version }),
    });
    const data = await parseJsonResponseSafely<{ overview: AdminUpdateOverviewDto; message?: string }>(res);
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    await this.checkForUpdates();
    return data.overview;
  }

  async notifyAllUsers(payload: {
    channel: UpdateChannel | 'all';
    version: string;
    title: string;
    message: string;
  }): Promise<AdminUpdateOverviewDto> {
    const res = await fetch(apiUrl('/api/updates/admin/notify'), {
      method: 'POST',
      credentials: getFetchCredentials(),
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify(payload),
    });
    const data = await parseJsonResponseSafely<{ overview: AdminUpdateOverviewDto; message?: string }>(res);
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    await this.checkForUpdates();
    return data.overview;
  }
}

export const updateManager = new NovexiaUpdateManager();
