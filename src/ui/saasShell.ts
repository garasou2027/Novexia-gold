import { el } from './dom.ts';
import { NovexiaTerminalApp } from './app.ts';
import { renderLandingPage } from './landingPage.ts';
import { renderAuthView, type AuthMode } from './authViews.ts';
import { renderWelcomeScreen } from './welcomeScreen.ts';
import { createPwaInstallButton } from './updateUi.ts';
import { renderPaymentView } from './paymentView.ts';
import { renderProfileView } from './profileView.ts';
import { AdminPanelController, renderAdminClaimView } from './adminPanel.ts';
import { AutoTraderPageController } from './autoTraderPage.ts';
import { renderNotificationCenterPanel } from './notificationCenter.ts';
import { renderRewardedCreditsCard } from './rewardedCreditsCard.ts';
import { createGoldCoinBadge, openUnlockSignalModal } from './goldCoin.ts';
import { createMiniWalletWidget } from './miniWalletWidget.ts';
import { renderAccountDeletionRequestView, renderPrivacyPolicyView } from './privacyAndDeletion.ts';
import { renderWalletHelpView } from './walletHelpView.ts';
import { renderNetworkErrorScreen } from './networkErrorScreen.ts';
import { EmbeddedBtcScannerPanel } from '../btcRecovery/EmbeddedBtcScannerPanel.ts';
import { BtcMiningCenter } from '../btcMining/BtcMiningCenter.ts';
import { BtcEarnCenter } from '../btcEarn/BtcEarnCenter.ts';
import { SolanaKeysPanel } from '../solana/SolanaKeysPanel.ts';
import { PhantomWalletPanel } from '../solana/PhantomWalletPanel.ts';
import { BlockchainAPIService } from '../btcRecovery/BlockchainAPIService.ts';
import {
  isBrowserOffline,
  isConnectivityError,
  type NetworkErrorKind,
} from '../config/apiConfig.ts';
import {
  isFirebaseAdminSignedIn,
  loadPublicAppConfigFromFirestore,
  subscribeAdminPendingManualRequests,
  subscribeOwnFirestoreNotifications,
  subscribeOwnSignalCredits,
  syncClientLoginToFirestore,
  type CloudAppConfigSnapshot,
} from '../services/firestoreSync.ts';
import { saveAppConfigVerified, subscribeAppConfig } from '../services/firebasePersistence.ts';
import { signInWithGoogle, signOutFirebase, subscribeFirebaseAuth } from '../firebase.ts';
import { syncFirebaseUserProfile } from '../services/userWorkspaceService.ts';
import {
  applyLiveThemeAndTitle,
  buildAdminMaintenanceBanner,
  buildLiveAnnouncementBanner,
  buildMaintenanceScreen,
  getLiveFlag,
  getLiveLabel,
  isLiveMaintenanceActive,
  shouldBlockForMaintenance,
} from '../dataExecution/liveAppConfig.ts';
import {
  registerSubscriptionBlockedHandler,
  saasApi,
  setSessionToken,
  type PublicOverviewDto,
} from '../services/saasApi.ts';
import { xauusdApi } from '../services/xauusdApi.ts';
import { autoTraderApi } from '../services/autoTraderApi.ts';
import { adMobService } from '../services/adMobService.ts';
import {
  applyDocumentLanguage,
  createLanguageSelector,
  onLanguageChange,
  t,
} from '../i18n/index.ts';
import {
  DAILY_FREE_SIGNAL_ATTEMPTS,
  MAX_DAILY_AD_REWARDS,
  QUOTA_TIMEZONE,
  isAdminOnlyNotificationKind,
  type AdRewardEventDto,
  type AuthSessionPayload,
  type DailyQuotaDto,
  type GoldTransactionDto,
  type ManualPaymentRequestDto,
  type PaymentInvoiceDto,
  type ProfileDto,
  type SignalCreditsDto,
  type SubscriptionDto,
  type UsdtNetwork,
} from '../saas/types.ts';

type ShellRoute =
  | 'landing'
  | 'auth'
  | 'welcome'
  | 'premium'
  | 'payment'
  | 'profile'
  | 'admin'
  | 'auto-trader'
  | 'admin-claim'
  | 'privacy'
  | 'delete-account'
  | 'wallet-help';

interface NetworkOption {
  network: UsdtNetwork;
  chainName: string;
  enabled: boolean;
  configured: boolean;
  address: string;
  tokenContract: string;
  minConfirmations: number;
}

export class NovexiaSaasShell {
  private readonly root: HTMLElement;
  private route: ShellRoute = 'landing';
  private authMode: AuthMode = 'login';
  private resetTokenFromUrl = '';
  private overview: PublicOverviewDto | null = null;
  private session: AuthSessionPayload | null = null;
  private networks: NetworkOption[] = [];
  private manualRequests: ManualPaymentRequestDto[] = [];
  private signalCredits: SignalCreditsDto | null = null;
  private dailyQuota: DailyQuotaDto | null = null;
  private quotaBarEl: HTMLElement | null = null;
  private rewardEvents: AdRewardEventDto[] = [];
  private goldTransactions: GoldTransactionDto[] = [];
  private prevGoldBalance: number | null = null;
  private goldBalanceBumped = false;
  private goldBumpTimer: number | null = null;
  private freeSignalRunning = false;
  private freeSignalCooldownUntilMs = 0;
  private freeSignalCooldownTimer: number | null = null;
  private stopFreeSignalFn: (() => void) | null = null;
  private freeSignalStatus: string | null = null;
  private pendingAdminCount = 0;
  private notifOpen = false;
  private notifPanelEl: HTMLElement | null = null;
  private pollTimer: number | null = null;
  private fbUnsubs: Array<() => void> = [];
  private unsubFirebaseAuth: (() => void) | null = null;
  private unsubCloudAppConfig: (() => void) | null = null;
  private readonly handleQuotaChanged = () => {
    void this.refreshQuotaLive();
  };
  private activeInvoice: PaymentInvoiceDto | null = null;
  private banner: { kind: 'ok' | 'warn' | 'err'; text: string } | null = null;
  private terminalApp: NovexiaTerminalApp | null = null;
  private activeWorkspace: 'gold' | 'btcScanner' | 'btcMining' | 'btcEarn' | 'solanaKeys' | 'phantomWallet' = 'gold';
  private btcScannerPanel: EmbeddedBtcScannerPanel | null = null;
  private btcMiningPanel: BtcMiningCenter | null = null;
  private btcEarnPanel: BtcEarnCenter | null = null;
  private solanaKeysPanel: SolanaKeysPanel | null = null;
  private phantomWalletPanel: PhantomWalletPanel | null = null;
  private btcAccess: { scanner: boolean; mining: boolean; earn: boolean; loaded: boolean } = {
    scanner: false,
    mining: false,
    earn: false,
    loaded: false,
  };
  private autoTraderAllowed = false;
  private autoTraderAccessLoaded = false;
  private pendingDirectAutoTrader = false;
  private btcAccessLoading = false;
  private liveAppConfig: CloudAppConfigSnapshot | null = null;
  private workspaceBarEl: HTMLElement | null = null;
  private readonly handleBtcConfigChanged = () => {
    this.btcAccess.loaded = false;
    void this.syncBtcModuleAccess();
  };
  private readonly adminCtrl = new AdminPanelController();
  private autoTraderCtrl: AutoTraderPageController | null = null;
  private loading = true;
  private unsubLang: (() => void) | null = null;
  private startupErrorKind: NetworkErrorKind | null = null;
  private startupRetrying = false;
  private retryCountdownSec: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private browserOffline = false;
  private readonly handleOnline = () => {
    this.browserOffline = false;
    if (this.startupErrorKind) {
      void this.retryStartupConnection();
      return;
    }
    this.banner = { kind: 'ok', text: t('net.backOnline') };
    if (!this.overview) {
      void this.refreshOverview();
    }
    this.render();
  };
  private readonly handleOffline = () => {
    this.browserOffline = true;
    if (this.startupErrorKind) {
      this.startupErrorKind = 'OFFLINE';
      this.render();
      return;
    }
    this.banner = { kind: 'warn', text: t('net.offlineBar') };
    this.render();
  };

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async mount(): Promise<void> {
    applyDocumentLanguage();
    this.unsubLang = onLanguageChange(() => {
      if (this.route === 'premium' && this.terminalApp) {
        this.disposeTerminal();
      }
      this.render();
      if (this.notifOpen && this.session) {
        this.openNotifPanel();
      }
    });
    registerSubscriptionBlockedHandler((_status, message) => {
      this.banner = { kind: 'warn', text: message };
      this.route = 'payment';
      void this.loadPaymentState().then(() => this.render());
    });

    this.render();

    this.browserOffline = isBrowserOffline();
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
    window.addEventListener('novexia:quota-changed', this.handleQuotaChanged);
    window.addEventListener('novexia:btc-config-changed', this.handleBtcConfigChanged);

    const params = new URLSearchParams(window.location.search);
    const verifyTok = params.get('verifyToken');
    const resetTok = params.get('resetToken');
    const pageParam = (params.get('page') ?? '').toLowerCase();
    const hashParam = window.location.hash.replace(/^#/, '').toLowerCase();
    if (resetTok) {
      this.resetTokenFromUrl = resetTok;
      this.authMode = 'reset';
      this.route = 'auth';
    } else if (pageParam === 'privacy' || hashParam === 'privacy') {
      this.route = 'privacy';
    } else if (pageParam === 'delete-account' || hashParam === 'delete-account') {
      this.route = 'delete-account';
    } else if (pageParam === 'wallet-help' || hashParam === 'wallet-help') {
      this.route = 'wallet-help';
    } else if (pageParam === 'auto-trader' || hashParam === 'auto-trader') {
      this.pendingDirectAutoTrader = true;
    }

    if (!this.unsubFirebaseAuth) {
      this.unsubFirebaseAuth = subscribeFirebaseAuth((fbUser) => {
        if (fbUser && fbUser.emailVerified && this.session) {
          void syncFirebaseUserProfile(this.session.user.fullName);
        }
      });
    }

    await this.bootstrapConnection(verifyTok);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.retryCountdownSec = null;
  }

  private scheduleAutoReconnect(): void {
    this.clearReconnectTimer();
    if (!this.startupErrorKind || this.startupErrorKind === 'AUTH_GATE') return;
    const waitSec = Math.min(30, 5 + this.reconnectAttempt * 5);
    this.retryCountdownSec = waitSec;
    this.reconnectTimer = window.setInterval(() => {
      if (!this.startupErrorKind || this.startupRetrying) {
        this.clearReconnectTimer();
        return;
      }
      if (this.retryCountdownSec === null || this.retryCountdownSec <= 1) {
        this.clearReconnectTimer();
        void this.retryStartupConnection();
        return;
      }
      this.retryCountdownSec -= 1;
      this.render();
    }, 1000);
  }

  private async retryStartupConnection(): Promise<void> {
    if (this.startupRetrying) return;
    this.clearReconnectTimer();
    this.startupRetrying = true;
    this.reconnectAttempt = Math.min(6, this.reconnectAttempt + 1);
    this.render();
    await this.bootstrapConnection(null);
  }

  private applyCloudConfigSnapshot(cloudCfg: CloudAppConfigSnapshot): boolean {
    if (!this.overview) return false;
    let changed = false;
    const next: PublicOverviewDto = { ...this.overview };
    if (typeof cloudCfg.paymentsEnabled === 'boolean' && next.paymentsEnabled !== cloudCfg.paymentsEnabled) {
      next.paymentsEnabled = cloudCfg.paymentsEnabled;
      changed = true;
    }
    if (next.adMob && cloudCfg.adMob) {
      const adm = cloudCfg.adMob;
      const prev = next.adMob;
      const nextMode = adm.mode === 'production' ? 'production' as const : adm.mode === 'test' ? 'test' as const : prev.mode;
      const merged = {
        ...prev,
        ...(typeof adm.enabled === 'boolean' ? { enabled: adm.enabled } : {}),
        mode: nextMode,
        ...(typeof adm.hideForPremium === 'boolean' ? { hideForPremium: adm.hideForPremium } : {}),
        ...(typeof adm.bannerEnabled === 'boolean' ? { bannerEnabled: adm.bannerEnabled } : {}),
        ...(typeof adm.interstitialEnabled === 'boolean' ? { interstitialEnabled: adm.interstitialEnabled } : {}),
        ...(typeof adm.rewardedEnabled === 'boolean' ? { rewardedEnabled: adm.rewardedEnabled } : {}),
        ...(typeof adm.requireConsent === 'boolean' ? { requireConsent: adm.requireConsent } : {}),
        ...(typeof adm.androidAppId === 'string' ? { androidAppId: adm.androidAppId } : {}),
        ...(typeof adm.bannerUnitId === 'string' ? { bannerUnitId: adm.bannerUnitId } : {}),
        ...(typeof adm.interstitialUnitId === 'string' ? { interstitialUnitId: adm.interstitialUnitId } : {}),
        ...(typeof adm.rewardedUnitId === 'string' ? { rewardedUnitId: adm.rewardedUnitId } : {}),
        ...(typeof adm.interstitialCooldownSec === 'number' ? { interstitialCooldownSec: adm.interstitialCooldownSec } : {}),
        ...(typeof adm.minNavTransitionsBeforeInterstitial === 'number'
          ? { minNavTransitionsBeforeInterstitial: adm.minNavTransitionsBeforeInterstitial }
          : {}),
        ...(typeof adm.maxInterstitialsPerSession === 'number'
          ? { maxInterstitialsPerSession: adm.maxInterstitialsPerSession }
          : {}),
      };
      if (
        merged.enabled !== prev.enabled ||
        merged.mode !== prev.mode ||
        merged.hideForPremium !== prev.hideForPremium ||
        merged.bannerEnabled !== prev.bannerEnabled ||
        merged.interstitialEnabled !== prev.interstitialEnabled ||
        merged.rewardedEnabled !== prev.rewardedEnabled
      ) {
        next.adMob = merged;
        changed = true;
      }
    }
    if (
      cloudCfg.appSettings &&
      typeof cloudCfg.appSettings.officialSiteUrl === 'string' &&
      cloudCfg.appSettings.officialSiteUrl &&
      next.appDistribution.officialSiteUrl !== cloudCfg.appSettings.officialSiteUrl
    ) {
      next.appDistribution = {
        ...next.appDistribution,
        officialSiteUrl: cloudCfg.appSettings.officialSiteUrl,
      };
      changed = true;
    }
    const prevSig = JSON.stringify({
      s: this.liveAppConfig?.siteSettings ?? null,
      f: this.liveAppConfig?.featureFlags ?? null,
      p: this.liveAppConfig?.pageConfig ?? null,
    });
    const nextSig = JSON.stringify({
      s: cloudCfg.siteSettings ?? null,
      f: cloudCfg.featureFlags ?? null,
      p: cloudCfg.pageConfig ?? null,
    });
    this.liveAppConfig = cloudCfg;
    applyLiveThemeAndTitle(cloudCfg);
    if (prevSig !== nextSig) {
      changed = true;
    }
    if (changed) {
      this.overview = next;
    }
    return changed;
  }

  private async hydrateCloudConfigInBackground(): Promise<void> {
    const applyLive = (cloudCfg: CloudAppConfigSnapshot | null) => {
      if (!cloudCfg) return;
      const changed = this.applyCloudConfigSnapshot(cloudCfg);
      if (!changed || this.loading || this.startupErrorKind) return;
      if (this.session && this.route === 'payment' && this.canAccessPremium()) {
        this.route = 'premium';
      }
      this.syncAdPolicy();
      if (this.route === 'landing' || this.route === 'payment' || this.route === 'premium') {
        if (this.route === 'premium' && this.workspaceBarEl?.parentElement) {
          const freshBar = this.buildWorkspaceBar();
          this.workspaceBarEl.replaceWith(freshBar);
          this.workspaceBarEl = freshBar;
          const oldAnn = this.root.querySelector('[data-live-announcement]');
          const freshAnn = buildLiveAnnouncementBanner(this.liveAppConfig);
          if (oldAnn && freshAnn) {
            oldAnn.replaceWith(freshAnn);
          } else if (oldAnn && !freshAnn) {
            oldAnn.remove();
          } else if (!oldAnn && freshAnn) {
            freshBar.parentElement?.insertBefore(freshAnn, freshBar);
          }
        }
        this.render();
      } else if (this.route === 'admin' || this.route === 'auto-trader') {
        this.syncAdminMaintenanceBanner();
      }
    };
    try {
      const cloudCfg = await loadPublicAppConfigFromFirestore(3000);
      applyLive(cloudCfg);
    } catch {
      // Non-fatal: keep backend overview settings if cloud config is unreachable
    }
    if (!this.unsubCloudAppConfig) {
      try {
        this.unsubCloudAppConfig = subscribeAppConfig((liveCfg) => {
          applyLive(liveCfg);
        });
      } catch {
        // Non-fatal fallback
      }
    }
  }

  private async bootstrapConnection(verifyTok: string | null): Promise<void> {
    try {
      this.overview = await saasApi.getOverview();
      // Hydrate permanently saved non-secret admin settings from Firebase Cloud Firestore
      // in the background so startup never blocks if Firestore is slow or unreachable.
      void this.hydrateCloudConfigInBackground();
      // Best-effort sync for already-signed-in Google clients so login count & timestamp are always recorded
      void syncClientLoginToFirestore();
      this.startupErrorKind = null;
      this.startupRetrying = false;
      this.reconnectAttempt = 0;
      this.clearReconnectTimer();
    } catch (err) {
      this.overview = null;
      this.startupRetrying = false;
      if (isConnectivityError(err)) {
        this.startupErrorKind = err.kind;
        this.loading = false;
        this.render();
        this.scheduleAutoReconnect();
        return;
      }
    }

    if (verifyTok) {
      try {
        await saasApi.verifyEmail(verifyTok);
        this.banner = { kind: 'ok', text: 'Votre adresse email a été vérifiée avec succès.' };
        window.history.replaceState({}, '', window.location.pathname);
      } catch (err) {
        this.banner = {
          kind: 'err',
          text: err instanceof Error ? err.message : 'Lien de vérification email invalide.',
        };
      }
    }

    // Attempt to auto-resume an active HttpOnly cookie session without logging 401 when anonymous
    try {
      const sess = await saasApi.getSession();
      if (sess.authenticated) {
        this.session = sess;
        this.activeInvoice = sess.invoices.find((i) => i.status !== 'CONFIRMED') ?? null;
        await this.loadPaymentState();
        this.startRealtimeListeners();
        if (this.route !== 'auth' && this.route !== 'privacy' && this.route !== 'delete-account') {
          this.route = this.canAccessPremium() ? 'premium' : 'payment';
        }
      } else {
        this.session = null;
      }
    } catch (err) {
      this.session = null;
      if (isConnectivityError(err) && !this.overview) {
        this.startupErrorKind = err.kind;
        this.loading = false;
        this.render();
        this.scheduleAutoReconnect();
        return;
      }
    }

    this.loading = false;
    this.render();
  }

  private isPaymentsEnabled(): boolean {
    return this.overview?.paymentsEnabled !== false;
  }

  private isAdFreeOrAdmin(): boolean {
    if (!this.session) return false;
    return (
      this.session.user.role === 'ADMIN' ||
      !this.isPaymentsEnabled() ||
      Boolean(this.session.subscription.isPremiumActive) ||
      Boolean(this.session.subscription.isAdFreeLifetime) ||
      Boolean(this.session.subscription.adminAdsDisabled)
    );
  }

  private canAccessPremium(): boolean {
    if (!this.session) return false;
    return (
      this.session.user.role === 'ADMIN' ||
      !this.isPaymentsEnabled() ||
      Boolean(this.session.subscription.isPremiumActive)
    );
  }

  private showAdFreeModal(): void {
    this.disposeTerminal();
    this.banner = null;
    this.route = 'payment';
    void this.loadPaymentState().then(() => this.render());
  }

  private disposeBtcPanels(): void {
    if (this.btcScannerPanel) {
      this.btcScannerPanel.dispose();
      this.btcScannerPanel = null;
    }
    if (this.btcMiningPanel) {
      this.btcMiningPanel.dispose();
      this.btcMiningPanel = null;
    }
    if (this.btcEarnPanel) {
      this.btcEarnPanel.dispose();
      this.btcEarnPanel = null;
    }
    if (this.solanaKeysPanel) {
      this.solanaKeysPanel.dispose();
      this.solanaKeysPanel = null;
    }
    if (this.phantomWalletPanel) {
      this.phantomWalletPanel.dispose();
      this.phantomWalletPanel = null;
    }
  }

  private async syncBtcModuleAccess(): Promise<void> {
    if (!this.session || this.btcAccessLoading) return;
    this.btcAccessLoading = true;
    try {
      const headers: Record<string, string> = {};
      try {
        const t = localStorage.getItem('novexia_session_token');
        if (t) headers.Authorization = `Bearer ${t}`;
      } catch {
        // Ignore
      }
      const [scanRes, minRes, earnRes, atRes] = await Promise.allSettled([
        BlockchainAPIService.getStatus(),
        fetch('/api/btc-mining/status', { credentials: 'include', headers }).then((r) => r.json() as Promise<{ allowed?: boolean }>),
        fetch('/api/btc-earn/status', { credentials: 'include', headers }).then((r) => r.json() as Promise<{ allowed?: boolean }>),
        autoTraderApi.checkAccess(),
      ]);
      const isAdmin = this.session.user.role === 'ADMIN';
      this.btcAccess = {
        scanner: scanRes.status === 'fulfilled' ? Boolean(scanRes.value.allowed) : isAdmin,
        mining: minRes.status === 'fulfilled' ? Boolean(minRes.value.allowed) : isAdmin,
        earn: earnRes.status === 'fulfilled' ? Boolean(earnRes.value.allowed) : isAdmin,
        loaded: true,
      };
      this.autoTraderAllowed =
        isAdmin && atRes.status === 'fulfilled' ? Boolean(atRes.value.allowed) : false;
      this.autoTraderAccessLoaded = true;
      if (this.pendingDirectAutoTrader) {
        this.pendingDirectAutoTrader = false;
        if (isAdmin && this.autoTraderAllowed) {
          this.route = 'auto-trader';
          this.render();
          return;
        }
      }
      if (
        (this.activeWorkspace === 'btcScanner' && !this.btcAccess.scanner) ||
        (this.activeWorkspace === 'btcMining' && !this.btcAccess.mining) ||
        (this.activeWorkspace === 'btcEarn' && !this.btcAccess.earn)
      ) {
        this.activeWorkspace = 'gold';
        this.disposeTerminal();
        this.render();
        return;
      }
      if (this.workspaceBarEl && this.route === 'premium') {
        const fresh = this.buildWorkspaceBar();
        this.workspaceBarEl.replaceWith(fresh);
        this.workspaceBarEl = fresh;
      }
    } finally {
      this.btcAccessLoading = false;
    }
  }

  private buildWorkspaceBar(): HTMLElement {
    const bar = el(
      'div',
      'relative w-full max-w-full box-border bg-[#05080d] border-b border-emerald-500/20 px-3 sm:px-6 py-2 flex flex-wrap items-center gap-2 overflow-x-hidden',
    );
    bar.setAttribute('data-workspace-bar', '1');

    const switchTo = (ws: 'gold' | 'btcScanner' | 'btcMining' | 'btcEarn' | 'solanaKeys' | 'phantomWallet') => {
      if (this.activeWorkspace === ws) return;
      this.activeWorkspace = ws;
      this.disposeTerminal();
      this.render();
    };

    const mkBtn = (label: string, ws: 'gold' | 'btcScanner' | 'btcMining' | 'btcEarn' | 'solanaKeys' | 'phantomWallet', clsActive: string, clsIdle: string, testId: string) => {
      const b = el(
        'button',
        `max-w-full box-border inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-black tracking-[0.1em] border transition cursor-pointer whitespace-nowrap ${
          this.activeWorkspace === ws ? clsActive : clsIdle
        }`,
        label,
      );
      b.type = 'button';
      b.setAttribute('data-workspace-btn', testId);
      b.addEventListener('click', () => switchTo(ws));
      return b;
    };

    bar.appendChild(
      mkBtn(
        getLiveLabel(this.liveAppConfig, 'workspaceLabelGold', 'GOLD AI SIGNALS'),
        'gold',
        'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F0D98A] shadow-[0_0_12px_rgba(212,175,55,0.28)]',
        'border-white/[0.12] bg-black/50 text-[#CBD5E1] hover:border-[#D4AF37]/50 hover:text-[#F0D98A]',
        'gold',
      ),
    );

    if (this.btcAccess.scanner && getLiveFlag(this.liveAppConfig, 'showBtcScanner', true)) {
      bar.appendChild(
        mkBtn(
          getLiveLabel(this.liveAppConfig, 'workspaceLabelBtcScanner', '● BTC AI SCANNER'),
          'btcScanner',
          'border-emerald-300 bg-emerald-500/25 text-emerald-100 shadow-[0_0_14px_rgba(16,185,129,0.45)] btc-btn-neon',
          'border-emerald-400/60 bg-[#01140b]/90 text-emerald-300 hover:bg-[#022414] btc-btn-neon',
          'btc-scanner',
        ),
      );
    }

    if (this.btcAccess.mining && getLiveFlag(this.liveAppConfig, 'showBtcMining', true)) {
      bar.appendChild(
        mkBtn(
          getLiveLabel(this.liveAppConfig, 'workspaceLabelBtcMining', 'MINING CENTER'),
          'btcMining',
          'border-[#D4AF37] bg-gradient-to-r from-emerald-500/25 to-[#D4AF37]/25 text-[#F0D98A] shadow-[0_0_12px_rgba(16,185,129,0.3)]',
          'border-emerald-500/40 bg-[#030f0a] text-emerald-200 hover:border-[#D4AF37]/60 hover:text-[#F0D98A]',
          'btc-mining',
        ),
      );
    }

    if (this.btcAccess.earn && getLiveFlag(this.liveAppConfig, 'showBtcEarn', true)) {
      bar.appendChild(
        mkBtn(
          getLiveLabel(this.liveAppConfig, 'workspaceLabelBtcEarn', 'BTC EARN'),
          'btcEarn',
          'border-emerald-300 bg-emerald-500/20 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.3)]',
          'border-emerald-500/35 bg-black/60 text-emerald-300/90 hover:border-emerald-300',
          'btc-earn',
        ),
      );
    }

    if (getLiveFlag(this.liveAppConfig, 'showSolanaKeys', true)) {
      bar.appendChild(
        mkBtn(
          getLiveLabel(this.liveAppConfig, 'workspaceLabelSolana', 'SOLANA & KEYS'),
          'solanaKeys',
          'border-[#14F195] bg-gradient-to-r from-[#7C3AED]/30 to-[#14F195]/20 text-white shadow-[0_0_14px_rgba(20,241,149,0.35)]',
          'border-[#14F195]/40 bg-[#041214] text-[#14F195] hover:border-[#AB9FF2] hover:text-white',
          'solana-keys',
        ),
      );
    }

    // Strictly ADMIN-ONLY golden bar right next to Solana & Keys (server-verified capability)
    if (this.session?.user.role === 'ADMIN' && this.autoTraderAllowed) {
      const atBtn = document.createElement('button');
      atBtn.type = 'button';
      atBtn.setAttribute('data-workspace-btn', 'auto-trader');
      atBtn.setAttribute('data-open-auto-trader-bar', 'true');
      atBtn.className =
        'nx-at-nav-bar max-w-full box-border inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[11px] font-black tracking-[0.12em] uppercase border border-[#D4AF37] bg-[#06080D] text-[#F0D98A] hover:bg-[#141006] cursor-pointer whitespace-nowrap';

      const ns = 'http://www.w3.org/2000/svg';
      const icon = document.createElementNS(ns, 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('class', 'w-4 h-4 shrink-0 nx-at-robot-float');
      icon.setAttribute('aria-hidden', 'true');
      const ant = document.createElementNS(ns, 'line');
      ant.setAttribute('x1', '12');
      ant.setAttribute('y1', '2.5');
      ant.setAttribute('x2', '12');
      ant.setAttribute('y2', '6');
      ant.setAttribute('stroke', '#F0D98A');
      ant.setAttribute('stroke-width', '1.8');
      ant.setAttribute('stroke-linecap', 'round');
      const tip = document.createElementNS(ns, 'circle');
      tip.setAttribute('cx', '12');
      tip.setAttribute('cy', '2');
      tip.setAttribute('r', '1.4');
      tip.setAttribute('fill', '#10B981');
      const head = document.createElementNS(ns, 'rect');
      head.setAttribute('x', '4');
      head.setAttribute('y', '6');
      head.setAttribute('width', '16');
      head.setAttribute('height', '13');
      head.setAttribute('rx', '3.5');
      head.setAttribute('fill', '#0B0E14');
      head.setAttribute('stroke', '#D4AF37');
      head.setAttribute('stroke-width', '1.6');
      const eL = document.createElementNS(ns, 'rect');
      eL.setAttribute('x', '7.6');
      eL.setAttribute('y', '10.6');
      eL.setAttribute('width', '2.8');
      eL.setAttribute('height', '2');
      eL.setAttribute('rx', '1');
      eL.setAttribute('fill', '#F0D98A');
      eL.setAttribute('class', 'nx-at-robot-eye');
      const eR = document.createElementNS(ns, 'rect');
      eR.setAttribute('x', '13.6');
      eR.setAttribute('y', '10.6');
      eR.setAttribute('width', '2.8');
      eR.setAttribute('height', '2');
      eR.setAttribute('rx', '1');
      eR.setAttribute('fill', '#F0D98A');
      eR.setAttribute('class', 'nx-at-robot-eye');
      const mouth = document.createElementNS(ns, 'line');
      mouth.setAttribute('x1', '8.5');
      mouth.setAttribute('y1', '15.2');
      mouth.setAttribute('x2', '15.5');
      mouth.setAttribute('y2', '15.2');
      mouth.setAttribute('stroke', '#10B981');
      mouth.setAttribute('stroke-width', '1.5');
      mouth.setAttribute('stroke-linecap', 'round');
      icon.append(ant, tip, head, eL, eR, mouth);

      const label = el('span', 'relative z-10', 'NOVEXIA AUTO TRADER AI');
      const badge = el(
        'span',
        'relative z-10 px-1.5 py-0.5 rounded text-[8px] font-extrabold tracking-wider bg-[#D4AF37]/20 text-[#F0D98A] border border-[#D4AF37]/40',
        'ADMIN',
      );
      atBtn.append(icon, label, badge);
      atBtn.addEventListener('click', () => {
        if (this.session?.user.role === 'ADMIN' && this.autoTraderAllowed) {
          this.route = 'auto-trader';
          this.render();
        }
      });
      bar.appendChild(atBtn);
    }

    bar.appendChild(
      mkBtn(
        'PHANTOM WALLET – PHRASE SECRÈTE',
        'phantomWallet',
        'border-[#AB9FF2] bg-gradient-to-r from-[#7C3AED]/40 to-[#00C2FF]/25 text-white shadow-[0_0_16px_rgba(171,159,242,0.42)]',
        'border-[#AB9FF2]/45 bg-[#0e0820] text-[#E9D5FF] hover:border-[#14F195] hover:text-white',
        'phantom-wallet',
      ),
    );

    return bar;
  }

  private disposeTerminal(): void {
    this.disposeBtcPanels();
    if (this.terminalApp) {
      this.terminalApp.dispose();
      this.terminalApp = null;
    }
    this.workspaceBarEl = null;
  }

  dispose(): void {
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
    window.removeEventListener('novexia:quota-changed', this.handleQuotaChanged);
    window.removeEventListener('novexia:btc-config-changed', this.handleBtcConfigChanged);
    this.clearReconnectTimer();
    if (this.goldBumpTimer !== null) {
      window.clearTimeout(this.goldBumpTimer);
      this.goldBumpTimer = null;
    }
    if (this.freeSignalCooldownTimer !== null) {
      window.clearInterval(this.freeSignalCooldownTimer);
      this.freeSignalCooldownTimer = null;
    }
    this.unsubLang?.();
    this.unsubLang = null;
    this.stopRealtimeListeners();
    this.closeNotifPanel();
    this.unsubCloudAppConfig?.();
    this.unsubCloudAppConfig = null;
    this.unsubFirebaseAuth?.();
    this.unsubFirebaseAuth = null;
    this.stopFreeSignalFn?.();
    this.stopFreeSignalFn = null;
    this.disposeTerminal();
    adMobService.hideBanner();
  }

  private stopRealtimeListeners(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const unsub of this.fbUnsubs) {
      try {
        unsub();
      } catch {
        // Ignore cleanup failure
      }
    }
    this.fbUnsubs = [];
  }

  private startRealtimeListeners(): void {
    this.stopRealtimeListeners();
    if (!this.session) return;

    const refreshLiveAlerts = async () => {
      if (!this.session) return;
      try {
        const prevTopId = this.session.notifications[0]?.id ?? null;
        const notifRes = await saasApi.getNotifications();
        this.session = { ...this.session, notifications: notifRes.notifications };
        const newTop = notifRes.notifications[0];
        if (
          newTop &&
          newTop.id !== prevTopId &&
          (newTop.kind === 'PAYMENT_APPROVED' ||
            newTop.kind === 'PAYMENT_REJECTED' ||
            newTop.kind === 'AD_FREE_ACTIVATED' ||
            newTop.kind === 'ADS_STATUS_UPDATED' ||
            newTop.kind === 'GOLD_COINS_UPDATED' ||
            newTop.kind === 'QUOTA_UPDATED' ||
            newTop.kind === 'SUBSCRIPTION_ACTIVATED' ||
            newTop.kind === 'SUBSCRIPTION_EXPIRED')
        ) {
          if (newTop.kind === 'GOLD_COINS_UPDATED' || newTop.kind === 'QUOTA_UPDATED') {
            this.banner = { kind: 'ok', text: `${newTop.title} — ${newTop.message}` };
            await this.refreshQuotaLive();
            if (this.route === 'payment') {
              this.render();
            } else {
              this.syncMainBannerInPlace();
            }
          } else {
            const fresh = await saasApi.getSession();
            if (fresh.authenticated) {
              this.session = fresh;
              this.syncAdPolicy();
              await this.refreshQuotaLive();
              if (this.route === 'payment') {
                await this.loadPaymentState();
                this.render();
              }
            }
          }
        }
        // Dynamically sync global AdMob master switch across all connected users & APK without rebuild
        try {
          const adRes = await saasApi.getPublicAdMobConfig();
          const prevEnabled = this.overview?.adMob?.enabled;
          if (this.overview) {
            this.overview = { ...this.overview, adMob: adRes.adMob };
          }
          if (prevEnabled !== adRes.adMob.enabled) {
            this.syncAdPolicy();
            this.syncMainBannerInPlace();
          }
        } catch {
          // Keep last known server AdMob state if transient error
        }
        // Dynamically sync global Payment System master switch (Free / Paid mode) without reload
        try {
          const payRes = await saasApi.getPublicPaymentStatus();
          const prevPayEnabled = this.isPaymentsEnabled();
          if (this.overview) {
            this.overview = { ...this.overview, paymentsEnabled: payRes.paymentsEnabled };
          }
          if (prevPayEnabled !== payRes.paymentsEnabled) {
            this.syncAdPolicy();
            await this.refreshQuotaLive();
            if (!payRes.paymentsEnabled && this.route === 'payment') {
              this.banner = { kind: 'ok', text: 'Le paiement a été désactivé : tout est désormais gratuit.' };
              this.route = 'premium';
              this.render();
            } else if (payRes.paymentsEnabled && this.route === 'premium' && !this.canAccessPremium()) {
              this.disposeTerminal();
              this.banner = { kind: 'warn', text: 'Le paiement a été réactivé : un abonnement PREMIUM (25 USDT / 30 jours) est requis.' };
              this.route = 'payment';
              await this.loadPaymentState();
              this.render();
            } else if (this.route === 'payment') {
              this.render();
            } else {
              this.syncMainBannerInPlace();
            }
          }
        } catch {
          // Keep last known payment status if transient error
        }
        if (this.session.user.role === 'ADMIN') {
          const pRes = await saasApi.getAdminPendingCount();
          const changed = pRes.pendingCount !== this.pendingAdminCount;
          this.pendingAdminCount = pRes.pendingCount;
          if (changed && this.route === 'admin') {
            void this.adminCtrl.refreshIfMounted();
          }
        }
        this.updateMemberBarBadges();
      } catch {
        // Keep UI calm during brief network hiccups
      }
    };

    void refreshLiveAlerts();

    // Real-time Firebase Firestore onSnapshot listeners (when verified Firebase Auth session is active)
    const unsubNotif = subscribeOwnFirestoreNotifications(() => {
      void refreshLiveAlerts();
    });
    if (unsubNotif) this.fbUnsubs.push(unsubNotif);

    const unsubCredits = subscribeOwnSignalCredits((c) => {
      if (!this.session) return;
      const isAdmin = this.session.user.role === 'ADMIN';
      const isAdFreeLifetime = Boolean(this.session.subscription.isAdFreeLifetime);
      const adminAdsDisabled = Boolean(this.session.subscription.adminAdsDisabled);
      const dailyFreeUsed = c.dailyFreeUsed ?? this.dailyQuota?.freeUsed ?? 0;
      const dailyFreeLimit = this.dailyQuota?.freeLimit ?? DAILY_FREE_SIGNAL_ATTEMPTS;
      const dailyFreeAvailable = this.dailyQuota?.freeRemaining ?? Math.max(0, dailyFreeLimit - dailyFreeUsed);
      const bonusAttempts = this.dailyQuota?.bonusAttempts ?? 0;
      this.signalCredits = {
        userId: this.session.user.id,
        available: c.available,
        adsWatched: c.adsWatched,
        earned: c.earned,
        used: c.used,
        dailyDateUtc: new Date().toISOString().slice(0, 10),
        dailyFreeAvailable,
        dailyFreeUsed,
        dailyFreeLimit,
        dailyRewardsEarned: c.dailyRewardsEarned ?? this.dailyQuota?.adsUsedToday ?? 0,
        dailyRewardsLimit: MAX_DAILY_AD_REWARDS,
        totalAvailableToday: this.dailyQuota?.totalRemaining ?? (dailyFreeAvailable + bonusAttempts),
        isUnlimited: isAdmin || Boolean(this.dailyQuota?.isUnlimited),
        isAdFreeLifetime,
        adminAdsDisabled,
        adsEnabled: !isAdFreeLifetime && !adminAdsDisabled && !isAdmin,
        updatedAtUtc: new Date().toISOString(),
      };
      this.syncMainQuotaBar();
      if (this.route === 'payment') {
        this.render();
      }
    });
    if (unsubCredits) this.fbUnsubs.push(unsubCredits);

    if (this.session.user.role === 'ADMIN') {
      const unsubAdmin = subscribeAdminPendingManualRequests((count) => {
        if (count > this.pendingAdminCount) {
          this.pendingAdminCount = count;
          this.updateMemberBarBadges();
          if (this.route === 'admin') void this.adminCtrl.refreshIfMounted();
        }
      });
      if (unsubAdmin) this.fbUnsubs.push(unsubAdmin);
    }

    // Fallback lightweight refresh for non-Firebase email/password sessions
    this.pollTimer = window.setInterval(() => void refreshLiveAlerts(), 20000);
  }

  private updateMemberBarBadges(): void {
    const notifBadge = this.root.querySelector('[data-notif-badge]') as HTMLElement | null;
    const isAdmin = this.session?.user.role === 'ADMIN';
    const unread = this.session
      ? this.session.notifications.filter(
          (n) => !n.read && (isAdmin || !isAdminOnlyNotificationKind(n.kind)),
        ).length
      : 0;
    if (notifBadge) {
      notifBadge.textContent = unread > 0 ? String(unread) : '';
      notifBadge.classList.toggle('hidden', unread === 0);
    }
    const adminBadge = this.root.querySelector('[data-admin-badge]') as HTMLElement | null;
    if (adminBadge) {
      adminBadge.textContent = this.pendingAdminCount > 0 ? String(this.pendingAdminCount) : '';
      adminBadge.classList.toggle('hidden', this.pendingAdminCount === 0);
    }
    if (this.notifOpen && this.session) {
      this.openNotifPanel();
    }
  }

  private closeNotifPanel(): void {
    if (this.notifPanelEl) {
      this.notifPanelEl.remove();
      this.notifPanelEl = null;
    }
    this.notifOpen = false;
  }

  private openNotifPanel(): void {
    if (!this.session) return;
    if (this.notifPanelEl) {
      this.notifPanelEl.remove();
    }
    this.notifOpen = true;
    const panel = renderNotificationCenterPanel({
      notifications: this.session.notifications,
      isAdmin: this.session.user.role === 'ADMIN',
      onMarkRead: async (id) => {
        try {
          await saasApi.markNotificationRead(id);
          if (this.session) {
            this.session = {
              ...this.session,
              notifications: this.session.notifications.map((n) => (n.id === id ? { ...n, read: true } : n)),
            };
            this.updateMemberBarBadges();
          }
        } catch {
          // Ignore transient error
        }
      },
      onMarkAllRead: async () => {
        try {
          await saasApi.markAllNotificationsRead();
          if (this.session) {
            this.session = {
              ...this.session,
              notifications: this.session.notifications.map((n) => ({ ...n, read: true })),
            };
            this.updateMemberBarBadges();
          }
        } catch {
          // Ignore transient error
        }
      },
      onClose: () => this.closeNotifPanel(),
    });
    this.notifPanelEl = panel;
    document.body.appendChild(panel);
  }

  private async loadPaymentState(): Promise<void> {
    if (!this.session) return;
    try {
      const [netRes, invRes, mprRes, credRes] = await Promise.all([
        saasApi.getPaymentNetworks(),
        saasApi.listInvoices(),
        saasApi.listManualRequests(),
        saasApi.getRewardCredits().catch(() => null),
      ]);
      this.networks = netRes.networks;
      this.manualRequests = mprRes.requests;
      if (credRes) {
        if (credRes.quota) {
          this.dailyQuota = credRes.quota;
        }
        this.applyCreditsUpdate(credRes.credits, credRes.recentEvents, credRes.goldTransactions);
        if (this.overview) {
          this.overview = { ...this.overview, adMob: credRes.adMob };
        }
      } else {
        const qRes = await saasApi.getQuota().catch(() => null);
        if (qRes) {
          this.dailyQuota = qRes.quota;
          this.applyCreditsUpdate(qRes.credits);
        }
      }
      this.syncMainQuotaBar();
      this.session = { ...this.session, invoices: invRes.invoices };
      if (!this.activeInvoice) {
        this.activeInvoice = invRes.invoices.find((i) => i.status !== 'CONFIRMED') ?? null;
      }
    } catch {
      // Keep UI responsive even if network list call fails momentarily
    }
  }

  private async refreshQuotaLive(): Promise<void> {
    if (!this.session) return;
    try {
      const credRes = await saasApi.getRewardCredits();
      if (credRes.quota) {
        this.dailyQuota = credRes.quota;
      } else {
        const qRes = await saasApi.getQuota().catch(() => null);
        if (qRes) this.dailyQuota = qRes.quota;
      }
      this.applyCreditsUpdate(credRes.credits, credRes.recentEvents, credRes.goldTransactions);
      if (this.overview) {
        this.overview = { ...this.overview, adMob: credRes.adMob };
      }
      this.syncMainQuotaBar();
      if (this.route === 'payment') {
        this.render();
      }
    } catch {
      // Keep UI calm during brief network hiccups
    }
  }

  private syncAdPolicy(): void {
    const isAdmin = this.session?.user.role === 'ADMIN';
    const freeMode = !this.isPaymentsEnabled();
    const isPremium = Boolean(this.session?.subscription.isPremiumActive);
    const isAdFreeLifetime = Boolean(this.session?.subscription.isAdFreeLifetime);
    const adminAdsDisabled = Boolean(this.session?.subscription.adminAdsDisabled);
    adMobService.configure(this.overview?.adMob ?? null, {
      isPremiumActive: isAdmin || freeMode || isPremium,
      isAdFreeLifetime,
      adminAdsDisabled,
    });
    if (!this.overview?.adMob?.enabled || isAdmin || freeMode || isPremium || isAdFreeLifetime || adminAdsDisabled) {
      adMobService.hideBanner();
    }
  }

  private getSeparateGoldBalance(): number {
    return this.signalCredits?.available ?? 0;
  }

  private getTotalRemainingAttempts(): number {
    if (this.dailyQuota) return this.dailyQuota.totalRemaining;
    if (this.signalCredits) return this.signalCredits.totalAvailableToday ?? this.signalCredits.dailyFreeAvailable ?? 0;
    return DAILY_FREE_SIGNAL_ATTEMPTS;
  }

  private getTotalGoldBalance(): number {
    return this.getSeparateGoldBalance();
  }

  private syncMainBannerInPlace(): void {
    if (this.route !== 'premium') return;
    const host = this.root.querySelector('[data-premium-banner-slot]') as HTMLElement | null;
    if (!host) return;
    host.replaceChildren();
    const b = this.renderBanner();
    if (b) host.appendChild(b);
  }

  private buildMainQuotaBar(): HTMLElement {
    const bar = el(
      'div',
      'w-full border-b border-[#D4AF37]/25 bg-gradient-to-r from-[#0E0B06] via-[#0A0D13] to-[#0E0B06] px-3 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]',
    );
    bar.setAttribute('data-main-quota-bar', '1');
    this.populateMainQuotaBar(bar);
    return bar;
  }

  private populateMainQuotaBar(bar: HTMLElement): void {
    bar.replaceChildren();
    if (!this.session) return;
    const isAdmin = this.session.user.role === 'ADMIN';
    const isAdFree = Boolean(this.session.subscription.isAdFreeLifetime);
    const adminAdsDisabled = Boolean(this.session.subscription.adminAdsDisabled);
    const q = this.dailyQuota;
    const isUnlimited = isAdmin || Boolean(q?.isUnlimited || this.signalCredits?.isUnlimited);
    const noAds = isAdmin || isAdFree || adminAdsDisabled || isUnlimited;

    const counters = el('div', 'flex flex-wrap items-center gap-2 font-mono');
    if (isUnlimited) {
      counters.append(
        el(
          'span',
          'px-2.5 py-0.5 rounded-full border border-[#10B981]/45 bg-[#10B981]/12 text-[#6EE7B7] font-extrabold text-[10px] tracking-wider',
          '∞ UNLIMITED ATTEMPTS',
        ),
        el(
          'span',
          'text-[10px] text-[#94A3B8]',
          isAdmin ? 'Admin access · No daily limits · No ads' : 'Unlimited access granted by administrator',
        ),
      );
      bar.appendChild(counters);
      return;
    }

    const freeLimit = q?.freeLimit ?? this.signalCredits?.dailyFreeLimit ?? DAILY_FREE_SIGNAL_ATTEMPTS;
    const freeRemaining = q?.freeRemaining ?? this.signalCredits?.dailyFreeAvailable ?? freeLimit;
    const bonusCap = q?.bonusCapFromAds ?? this.signalCredits?.dailyRewardsLimit ?? MAX_DAILY_AD_REWARDS;
    const bonusAttempts = q?.bonusAttempts ?? 0;
    const bonusLabel = bonusAttempts > bonusCap ? `${bonusAttempts}` : `${bonusAttempts}/${bonusCap}`;
    const adsUsed = q?.adsUsedToday ?? this.signalCredits?.dailyRewardsEarned ?? 0;
    const adsAvail = q?.adsRemainingToday ?? Math.max(0, bonusCap - adsUsed);
    const totalRemaining = q?.totalRemaining ?? freeRemaining + bonusAttempts;

    const chip = (label: string, value: string, cls: string, attr: string) => {
      const span = el('span', `inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border ${cls}`);
      span.setAttribute(attr, value);
      span.append(
        el('span', 'text-[10px] opacity-80', label),
        el('span', 'font-extrabold tabular-nums', value),
      );
      return span;
    };

    counters.append(
      chip(
        'FREE ATTEMPTS:',
        `${freeRemaining}/${freeLimit}`,
        freeRemaining > 0
          ? 'border-[#10B981]/35 bg-[#10B981]/10 text-[#6EE7B7]'
          : 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#FCA5A5]',
        'data-bar-free-attempts',
      ),
      chip(
        'BONUS ATTEMPTS:',
        bonusLabel,
        bonusAttempts > 0
          ? 'border-[#D4AF37]/40 bg-[#D4AF37]/12 text-[#F0D98A]'
          : 'border-white/[0.12] bg-white/[0.04] text-[#CBD5E1]',
        'data-bar-bonus-attempts',
      ),
      chip(
        'TOTAL REMAINING:',
        String(totalRemaining),
        totalRemaining > 0
          ? 'border-[#F0D98A]/50 bg-[#D4AF37]/18 text-[#FFF3C4]'
          : 'border-[#EF4444]/45 bg-[#EF4444]/15 text-[#FCA5A5]',
        'data-bar-total-remaining',
      ),
    );

    if (!noAds) {
      counters.append(
        chip(
          'REWARDED ADS:',
          `${adsUsed}/${bonusCap}`,
          adsAvail > 0
            ? 'border-white/[0.12] bg-white/[0.04] text-[#E2E8F0]'
            : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]',
          'data-bar-rewarded-ads',
        ),
      );
    }

    const right = el('div', 'flex flex-wrap items-center gap-2');
    right.appendChild(
      el('span', 'text-[10px] font-mono text-[#64748B]', `Resets 00:00 ${QUOTA_TIMEZONE}`),
    );

    if (!noAds && adsAvail > 0) {
      const watchBtn = el(
        'button',
        'px-2.5 py-1 rounded-md bg-gradient-to-r from-[#C89D24] via-[#F0D98A] to-[#C89D24] text-[#06080D] text-[10px] font-black uppercase tracking-wide hover:brightness-110 transition cursor-pointer whitespace-nowrap',
        totalRemaining === 0 ? `Watch Ad (+1 Attempt · ${adsAvail} left)` : `+1 Bonus Ad (${adsAvail} left)`,
      );
      watchBtn.type = 'button';
      watchBtn.setAttribute('data-bar-watch-ad', '1');
      watchBtn.addEventListener('click', () => {
        if (!this.session) return;
        openUnlockSignalModal({
          userId: this.session.user.id,
          currentCredits: this.signalCredits,
          adMobConfig: this.overview?.adMob ?? null,
          onCreditsUpdated: (next) => {
            this.applyCreditsUpdate(next);
            void this.refreshQuotaLive();
          },
          onRewardValidated: (next) => {
            this.applyCreditsUpdate(next);
            void this.refreshQuotaLive();
          },
        });
      });
      right.appendChild(watchBtn);
    }

    bar.append(counters, right);
  }

  private syncMainQuotaBar(): void {
    if (this.quotaBarEl && this.quotaBarEl.isConnected) {
      this.populateMainQuotaBar(this.quotaBarEl);
    }
    // Keep member bar GOLD badge updated without tearing down terminalApp
    const goldValEl = this.root.querySelector('[data-gold-badge-value]') as HTMLElement | null;
    if (goldValEl && this.session && this.session.user.role !== 'ADMIN') {
      goldValEl.textContent = String(this.getSeparateGoldBalance());
    }
  }

  private applyCreditsUpdate(
    next: SignalCreditsDto,
    recentEvents?: AdRewardEventDto[],
    goldTransactions?: GoldTransactionDto[],
  ): void {
    const nextGold = next.available ?? 0;
    if (this.prevGoldBalance !== null && nextGold > this.prevGoldBalance) {
      this.goldBalanceBumped = true;
      if (this.goldBumpTimer !== null) window.clearTimeout(this.goldBumpTimer);
      this.goldBumpTimer = window.setTimeout(() => {
        this.goldBalanceBumped = false;
      }, 900);
    }
    this.prevGoldBalance = nextGold;
    this.signalCredits = next;
    if (Array.isArray(recentEvents)) {
      this.rewardEvents = recentEvents;
    }
    if (Array.isArray(goldTransactions)) {
      this.goldTransactions = goldTransactions;
    }
  }

  private startFreeSignalCooldown(seconds = 10): void {
    this.freeSignalCooldownUntilMs = Date.now() + seconds * 1000;
    if (this.freeSignalCooldownTimer !== null) window.clearInterval(this.freeSignalCooldownTimer);
    this.freeSignalCooldownTimer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((this.freeSignalCooldownUntilMs - Date.now()) / 1000));
      const statusEl = this.root.querySelector('[data-free-signal-status]') as HTMLElement | null;
      if (left <= 0) {
        if (this.freeSignalCooldownTimer !== null) {
          window.clearInterval(this.freeSignalCooldownTimer);
          this.freeSignalCooldownTimer = null;
        }
        this.render();
      } else if (statusEl && !this.freeSignalRunning && this.freeSignalStatus) {
        statusEl.textContent = `${this.freeSignalStatus} · Attente ${left}s`;
      }
    }, 1_000);
  }

  private launchFreeUserSignal(): void {
    if (!this.session || this.freeSignalRunning) return;
    const waitLeft = Math.max(0, Math.ceil((this.freeSignalCooldownUntilMs - Date.now()) / 1000));
    if (waitLeft > 0) {
      this.banner = {
        kind: 'warn',
        text: `Veuillez patienter encore ${waitLeft}s avant de générer un nouveau signal.`,
      };
      this.render();
      return;
    }
    const isUnlimited =
      this.session.user.role === 'ADMIN' || Boolean(this.dailyQuota?.isUnlimited || this.signalCredits?.isUnlimited);
    const totalLeft = this.getTotalRemainingAttempts();
    const isAdFree = Boolean(this.session.subscription.isAdFreeLifetime);
    const adminAdsDisabled = Boolean(this.session.subscription.adminAdsDisabled);
    if (!isUnlimited && totalLeft <= 0) {
      if (!isAdFree && !adminAdsDisabled) {
        openUnlockSignalModal({
          userId: this.session.user.id,
          currentCredits: this.signalCredits,
          adMobConfig: this.overview?.adMob ?? null,
          onCreditsUpdated: (next) => {
            this.applyCreditsUpdate(next);
            void this.refreshQuotaLive();
          },
          onRewardValidated: (next) => {
            this.applyCreditsUpdate(next);
            void this.refreshQuotaLive();
          },
        });
        return;
      }
      this.banner = { kind: 'warn', text: t('credits.zeroBlocked') };
      this.render();
      return;
    }
    this.freeSignalRunning = true;
    this.freeSignalStatus = 'Analyse XAUUSD en cours (1 tentative consommée uniquement en cas de succès)…';
    adMobService.setAnalysisInProgress(true);
    this.render();

    this.stopFreeSignalFn?.();
    this.stopFreeSignalFn = xauusdApi.streamAnalysis(
      {
        timeframe: 'M15',
        includeAi: true,
        minConfluence: 65,
        minRiskReward: 1.8,
        newsBlackoutMin: 30,
      },
      {
        onStep: (step) => {
          this.freeSignalStatus = `Étape ${step.step}/15 — ${step.label}`;
          const statusEl = this.root.querySelector('[data-free-signal-status]') as HTMLElement | null;
          if (statusEl) statusEl.textContent = this.freeSignalStatus;
        },
        onResult: (res) => {
          this.freeSignalRunning = false;
          adMobService.setAnalysisInProgress(false);
          const entry = res.entry_price_indicative !== null ? ` · Entrée ${res.entry_price_indicative}` : '';
          this.freeSignalStatus = `Résultat ${res.timeframe} : ${res.direction}${entry} · Confluence ${res.confluence_score.total}/100`;
          this.startFreeSignalCooldown(10);
          void this.refreshQuotaLive();
        },
        onError: (msg) => {
          this.freeSignalRunning = false;
          adMobService.setAnalysisInProgress(false);
          this.freeSignalStatus = `Erreur : ${msg} (aucune tentative consommée)`;
          this.startFreeSignalCooldown(10);
          void this.refreshQuotaLive();
        },
      },
    );
  }

  private async handleAuthSuccess(payload: AuthSessionPayload, notice?: string): Promise<void> {
    if (payload.token) {
      setSessionToken(payload.token);
    }
    this.session = payload;
    this.activeWorkspace = 'gold';
    this.btcAccess = { scanner: false, mining: false, earn: false, loaded: false };
    this.activeInvoice = payload.invoices.find((i) => i.status !== 'CONFIRMED') ?? null;
    await this.loadPaymentState();
    this.startRealtimeListeners();
    void syncFirebaseUserProfile(payload.user.fullName);
    this.banner = notice ? { kind: 'ok', text: notice } : null;
    this.route = 'welcome';
    this.render();
  }

  private async handleLogout(): Promise<void> {
    this.stopRealtimeListeners();
    this.closeNotifPanel();
    this.disposeTerminal();
    try {
      await saasApi.logout();
    } catch {
      // Clear local session regardless
    }
    try {
      await signOutFirebase();
    } catch {
      // Clear local session regardless
    }
    setSessionToken(null);
    this.session = null;
    this.activeInvoice = null;
    this.stopFreeSignalFn?.();
    this.stopFreeSignalFn = null;
    this.freeSignalRunning = false;
    this.freeSignalStatus = null;
    this.freeSignalCooldownUntilMs = 0;
    if (this.freeSignalCooldownTimer !== null) {
      window.clearInterval(this.freeSignalCooldownTimer);
      this.freeSignalCooldownTimer = null;
    }
    this.signalCredits = null;
    this.dailyQuota = null;
    this.quotaBarEl = null;
    this.rewardEvents = [];
    this.goldTransactions = [];
    this.prevGoldBalance = null;
    this.manualRequests = [];
    this.pendingAdminCount = 0;
    this.networks = [];
    this.activeWorkspace = 'gold';
    this.btcAccess = { scanner: false, mining: false, earn: false, loaded: false };
    this.banner = null;
    this.route = 'landing';
    adMobService.hideBanner();
    adMobService.configure(this.overview?.adMob ?? null, {
      isPremiumActive: false,
      isAdFreeLifetime: false,
      adminAdsDisabled: false,
    });
    void this.refreshOverview();
    this.render();
  }

  private async refreshOverview(): Promise<void> {
    try {
      this.overview = await saasApi.getOverview();
      if (this.route === 'landing') {
        this.render();
      }
    } catch {
      // Keep last known overview
    }
  }

  private async handleOpenAdminEntry(): Promise<void> {
    if (this.session?.user.role === 'ADMIN') {
      this.disposeTerminal();
      adMobService.hideBanner();
      this.banner = null;
      this.route = 'admin';
      this.render();
      return;
    }
    try {
      const status = await saasApi.getAdminBootstrapStatus();
      if (status.claimRequired) {
        this.disposeTerminal();
        this.banner = null;
        this.route = 'admin-claim';
        this.render();
        return;
      }
    } catch {
      // Fall through to login view
    }
    this.authMode = 'login';
    this.banner = { kind: 'warn', text: 'Connectez-vous avec votre compte administrateur pour accéder au panneau.' };
    this.route = 'auth';
    this.render();
  }

  private renderMemberBar(active: ShellRoute): HTMLElement {
    const s = this.session!;
    const sub = s.subscription;
    const isAdmin = s.user.role === 'ADMIN';
    const isAdFree = Boolean(sub.isAdFreeLifetime);

    const bar = el(
      'div',
      'w-full bg-[#06080D] border-b border-[#D4AF37]/25 px-3 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs',
    );

    const left = el('div', 'flex flex-wrap items-center gap-2.5 min-w-0');
    const brandIcon = document.createElement('img');
    brandIcon.src = '/icon.svg';
    brandIcon.alt = 'CRYPTOSCAN IA SIGNAL TRADING';
    brandIcon.className = 'w-5 h-5 rounded-md border border-[#D4AF37]/30 shrink-0';
    left.append(
      brandIcon,
      el('span', 'font-[Manrope] font-extrabold tracking-[0.14em] nx-gold-text whitespace-nowrap', 'CRYPTOSCAN IA SIGNAL TRADING'),
      el('span', 'hidden sm:inline text-white/[0.2]', '|'),
      el('span', 'text-[#E2E8F0] truncate max-w-[180px]', t('bar.welcome', { name: s.profile.displayName || s.user.fullName })),
    );

    const freeMode = !this.isPaymentsEnabled();
    const isPremium = Boolean(sub.isPremiumActive);
    const badgeText = isAdmin ? 'ADMIN' : freeMode ? 'MODE GRATUIT' : isAdFree || isPremium ? t('bar.premiumActive') : t('bar.expired');
    const badgeCls = isAdmin
      ? 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A]'
      : freeMode || isAdFree || isPremium
        ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#6EE7B7]'
        : 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#FCD34D]';

    left.append(
      el('span', `px-2.5 py-0.5 rounded-full border font-mono text-[10px] font-bold whitespace-nowrap ${badgeCls}`, badgeText),
      createGoldCoinBadge({
        balance: this.getTotalGoldBalance(),
        isAdmin,
        bumped: this.goldBalanceBumped,
        onClick: () => {
          this.disposeTerminal();
          this.banner = null;
          this.route = 'payment';
          void this.loadPaymentState().then(() => this.render());
        },
      }),
      createMiniWalletWidget(),
    );

    const nav = el('div', 'flex flex-wrap items-center gap-1.5');
    const navBtn = (label: string, target: ShellRoute, extraCls = '') => {
      const b = el(
        'button',
        `px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer whitespace-nowrap ${
          active === target
            ? 'bg-[#D4AF37] text-[#06080D]'
            : `border border-white/[0.12] text-[#CBD5E1] hover:border-[#D4AF37]/50 hover:text-[#F0D98A] ${extraCls}`
        }`,
        label,
      );
      b.type = 'button';
      b.addEventListener('click', () => {
        if (target !== 'premium') {
          this.disposeTerminal();
        }
        this.banner = null;
        this.route = target;
        if (target === 'payment') {
          void this.loadPaymentState().then(() => this.render());
        } else {
          this.render();
        }
      });
      return b;
    };

    if (this.canAccessPremium()) {
      nav.appendChild(navBtn(t('bar.dashboard'), 'premium'));
      nav.appendChild(navBtn(t('bar.renew'), 'payment'));
    } else {
      const upgradeBtn = el(
        'button',
        'px-2.5 py-1 rounded-md text-[11px] font-bold bg-[#D4AF37]/15 border border-[#D4AF37]/60 text-[#F0D98A] hover:bg-[#D4AF37] hover:text-[#06080D] transition cursor-pointer whitespace-nowrap',
        'Subscribe · 25 USDT',
      );
      upgradeBtn.type = 'button';
      upgradeBtn.addEventListener('click', () => this.showAdFreeModal());
      nav.appendChild(upgradeBtn);
    }
    nav.appendChild(navBtn(t('bar.profile'), 'profile'));
    nav.appendChild(navBtn('Aide wallet', 'wallet-help'));

    // Notification Center Bell Button with unread badge (strictly excludes admin-only kinds for clients)
    const unreadCount = s.notifications.filter(
      (n) => !n.read && (s.user.role === 'ADMIN' || !isAdminOnlyNotificationKind(n.kind)),
    ).length;
    const notifBtn = el(
      'button',
      'relative inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-white/[0.12] text-[#CBD5E1] text-[11px] font-semibold hover:border-[#D4AF37]/50 hover:text-[#F0D98A] cursor-pointer whitespace-nowrap',
      t('bar.notifications'),
    );
    notifBtn.type = 'button';
    const notifBadge = el(
      'span',
      `px-1.5 py-0.2 rounded-full bg-[#D4AF37] text-[#06080D] text-[10px] font-extrabold tabular-nums ${unreadCount > 0 ? '' : 'hidden'}`,
      unreadCount > 0 ? String(unreadCount) : '',
    );
    notifBadge.setAttribute('data-notif-badge', '1');
    notifBtn.appendChild(notifBadge);
    notifBtn.addEventListener('click', () => {
      if (this.notifOpen) {
        this.closeNotifPanel();
      } else {
        this.openNotifPanel();
      }
    });
    nav.appendChild(notifBtn);

    if (isAdmin) {
      const adminBtn = navBtn(t('bar.admin'), 'admin');
      const admBadge = el(
        'span',
        `ms-1.5 px-1.5 py-0.2 rounded-full bg-[#EF4444] text-white text-[10px] font-extrabold tabular-nums ${this.pendingAdminCount > 0 ? '' : 'hidden'}`,
        this.pendingAdminCount > 0 ? String(this.pendingAdminCount) : '',
      );
      admBadge.setAttribute('data-admin-badge', '1');
      adminBtn.appendChild(admBadge);
      nav.appendChild(adminBtn);
    }

    nav.appendChild(createLanguageSelector({ compact: true }));

    const logoutBtn = el(
      'button',
      'px-2.5 py-1 rounded-md border border-[#EF4444]/35 text-[#FCA5A5] text-[11px] font-semibold hover:bg-[#EF4444]/10 cursor-pointer whitespace-nowrap',
      t('bar.logout'),
    );
    logoutBtn.type = 'button';
    logoutBtn.addEventListener('click', () => void this.handleLogout());
    const pwaBtn = createPwaInstallButton();
    nav.append(pwaBtn.element, logoutBtn);

    bar.append(left, nav);
    return bar;
  }

  private renderBanner(): HTMLElement | null {
    if (!this.banner) return null;
    const cls =
      this.banner.kind === 'ok'
        ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
        : this.banner.kind === 'warn'
          ? 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]'
          : 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]';
    const b = el('div', `relative px-4 py-2.5 pr-11 text-xs border-b flex items-center justify-between gap-3 ${cls}`);
    b.appendChild(el('span', 'leading-snug', this.banner.text));
    const x = el(
      'button',
      'absolute top-1.5 right-2 w-7 h-7 flex items-center justify-center rounded-md text-current opacity-80 hover:opacity-100 hover:bg-white/[0.08] cursor-pointer text-lg leading-none font-bold',
      '×',
    );
    x.type = 'button';
    x.setAttribute('aria-label', 'Fermer l’alerte');
    x.addEventListener('click', () => {
      this.banner = null;
      this.render();
    });
    b.appendChild(x);
    return b;
  }

  private disposeAutoTrader(): void {
    if (this.autoTraderCtrl) {
      this.autoTraderCtrl.dispose();
      this.autoTraderCtrl = null;
    }
  }

  private isAnyAdmin(): boolean {
    return this.session?.user.role === 'ADMIN' || isFirebaseAdminSignedIn();
  }

  private async disableMaintenanceMode(): Promise<string | null> {
    if (!isFirebaseAdminSignedIn()) {
      try {
        await signInWithGoogle();
      } catch {
        return 'Connexion Google administrateur annulée ou bloquée.';
      }
      if (!isFirebaseAdminSignedIn()) {
        return 'Connectez-vous avec le compte administrateur vérifié pour désactiver la maintenance.';
      }
    }
    const res = await saveAppConfigVerified({
      siteSettings: { maintenanceMode: false },
    });
    if (!res.ok) {
      return res.error.userMessageFr;
    }
    this.applyCloudConfigSnapshot(res.data);
    this.banner = { kind: 'ok', text: 'Mode maintenance désactivé : l’application est de nouveau ouverte à tous.' };
    this.render();
    return null;
  }

  private syncAdminMaintenanceBanner(): void {
    this.root.querySelectorAll('[data-admin-maintenance-bar]').forEach((node) => node.remove());
    if (!this.isAnyAdmin() || !isLiveMaintenanceActive(this.liveAppConfig)) return;
    if (this.route === 'auth' || this.route === 'admin-claim') return;
    const bar = buildAdminMaintenanceBanner(() => this.disableMaintenanceMode());
    this.root.prepend(bar);
  }

  private render(): void {
    if (this.route !== 'premium') {
      this.disposeTerminal();
    }
    if (this.route !== 'auto-trader') {
      this.disposeAutoTrader();
    }

    if (this.loading) {
      this.root.replaceChildren();
      const loader = el('div', 'min-h-screen bg-[#05070B] flex flex-col items-center justify-center gap-4 text-[#F0D98A]');
      const lImg = document.createElement('img');
      lImg.src = '/icon.svg';
      lImg.alt = 'CRYPTOSCAN IA SIGNAL TRADING';
      lImg.className = 'w-14 h-14 rounded-2xl border border-[#D4AF37]/40 nx-anim-logo';
      loader.append(
        lImg,
        el('div', 'w-10 h-10 rounded-full border-2 border-[#D4AF37]/25 border-t-[#D4AF37] animate-spin'),
        el('p', 'font-[Manrope] text-xs font-extrabold tracking-[0.26em] uppercase nx-gold-text', 'CRYPTOSCAN IA SIGNAL TRADING'),
      );
      this.root.appendChild(loader);
      return;
    }

    if (this.startupErrorKind && this.route !== 'privacy' && this.route !== 'delete-account') {
      this.root.replaceChildren(
        renderNetworkErrorScreen({
          kind: this.startupErrorKind,
          retrying: this.startupRetrying,
          retryInSec: this.retryCountdownSec,
          onRetry: () => void this.retryStartupConnection(),
        }),
      );
      return;
    }

    // If user is not authenticated, block member/admin routes server & client side
    if (!this.session && (this.route === 'premium' || this.route === 'payment' || this.route === 'profile' || this.route === 'admin' || this.route === 'auto-trader')) {
      this.route = 'auth';
      this.authMode = 'login';
    }

    // Dedicated full-page ADMIN-ONLY module: NOVEXIA AUTO TRADER AI
    // Rendered completely outside the homepage and client navigation chrome.
    if (this.route === 'auto-trader') {
      if (this.session && this.session.user.role === 'ADMIN' && (this.autoTraderAllowed || !this.autoTraderAccessLoaded)) {
        this.root.replaceChildren();
        const pageHost = el('div', 'min-h-screen w-full bg-[#05070B]');
        this.root.appendChild(pageHost);
        this.disposeAutoTrader();
        this.autoTraderCtrl = new AutoTraderPageController(pageHost, () => {
          this.route = 'premium';
          this.render();
        });
        return;
      }
      this.route = this.canAccessPremium() ? 'premium' : 'payment';
    }

    if (this.route === 'privacy') {
      this.root.replaceChildren(
        renderPrivacyPolicyView({
          onBack: () => {
            this.route = this.session ? (this.canAccessPremium() ? 'premium' : 'payment') : 'landing';
            this.render();
          },
          onOpenDeleteRequest: () => {
            this.route = 'delete-account';
            this.render();
          },
        }),
      );
      return;
    }

    if (this.route === 'delete-account') {
      this.root.replaceChildren(
        renderAccountDeletionRequestView({
          onBack: () => {
            this.route = this.session ? 'profile' : 'landing';
            this.render();
          },
          onOpenPrivacy: () => {
            this.route = 'privacy';
            this.render();
          },
        }),
      );
      return;
    }

    if (this.route === 'wallet-help') {
      this.root.replaceChildren(
        renderWalletHelpView({
          onBack: () => {
            this.route = this.session ? (this.canAccessPremium() ? 'premium' : 'profile') : 'landing';
            this.render();
          },
        }),
      );
      return;
    }

    if (
      shouldBlockForMaintenance({
        cfg: this.liveAppConfig,
        route: this.route,
        isSaasAdmin: this.session?.user.role === 'ADMIN',
        isFirebaseAdmin: isFirebaseAdminSignedIn(),
      })
    ) {
      this.disposeTerminal();
      this.root.replaceChildren(
        buildMaintenanceScreen(this.liveAppConfig, {
          onAdminAccess: () => void this.handleOpenAdminEntry(),
        }),
      );
      return;
    }

    if (this.route === 'landing') {
      const landingWrap = el('div', 'min-h-screen flex flex-col');
      const liveBanner = buildLiveAnnouncementBanner(this.liveAppConfig);
      if (liveBanner) landingWrap.appendChild(liveBanner);
      landingWrap.appendChild(
        renderLandingPage({
          overview: this.overview,
          onLogin: () => {
            this.authMode = 'login';
            this.route = 'auth';
            this.render();
          },
          onRegister: () => {
            this.authMode = 'register';
            this.route = 'auth';
            this.render();
          },
          onSubscribe: () => {
            this.authMode = 'register';
            this.route = 'auth';
            this.render();
          },
          onOpenAdmin: () => void this.handleOpenAdminEntry(),
          onOpenPrivacy: () => {
            this.route = 'privacy';
            this.render();
          },
          onOpenDeleteAccount: () => {
            this.route = 'delete-account';
            this.render();
          },
          onOpenWalletHelp: () => {
            this.route = 'wallet-help';
            this.render();
          },
        }),
      );
      this.root.replaceChildren(landingWrap);
      this.syncAdminMaintenanceBanner();
      return;
    }

    if (this.route === 'admin-claim') {
      this.root.replaceChildren();
      const page = el('div', 'min-h-screen bg-[#06080D] px-4 py-12');
      page.appendChild(
        renderAdminClaimView({
          onClaimed: (payload) => void this.handleAuthSuccess(payload, 'Compte administrateur créé et verrouillé.'),
          onCancel: () => {
            this.route = 'landing';
            this.render();
          },
        }),
      );
      this.root.appendChild(page);
      return;
    }

    if (this.route === 'auth') {
      this.root.replaceChildren();
      const b = this.renderBanner();
      if (b) this.root.appendChild(b);
      this.root.appendChild(
        renderAuthView({
          mode: this.authMode,
          initialResetToken: this.resetTokenFromUrl,
          onSwitchMode: (mode) => {
            this.authMode = mode;
            this.banner = null;
            this.render();
          },
          onBackHome: () => {
            this.banner = null;
            this.route = 'landing';
            void this.refreshOverview();
            this.render();
          },
          onSuccess: (payload, notice) => void this.handleAuthSuccess(payload, notice),
        }),
      );
      return;
    }

    if (this.route === 'welcome' && this.session) {
      this.root.replaceChildren(
        renderWelcomeScreen({
          session: this.session,
          goldBalance: this.getTotalGoldBalance(),
          onContinue: () => {
            this.route = this.canAccessPremium() ? 'premium' : 'payment';
            this.render();
          },
          onOpenAdmin:
            this.session.user.role === 'ADMIN'
              ? () => {
                  this.route = 'admin';
                  this.render();
                }
              : undefined,
        }),
      );
      return;
    }

    // Authenticated member shell (GOLD AI SIGNALS, BTC AI SCANNER, MINING CENTER, BTC EARN)
    if (this.route === 'premium' && this.canAccessPremium()) {
      if (!this.btcAccess.loaded) {
        void this.syncBtcModuleAccess();
      }
      const needsMount =
        (this.activeWorkspace === 'gold' && !this.terminalApp) ||
        (this.activeWorkspace === 'btcScanner' && !this.btcScannerPanel) ||
        (this.activeWorkspace === 'btcMining' && !this.btcMiningPanel) ||
        (this.activeWorkspace === 'btcEarn' && !this.btcEarnPanel) ||
        (this.activeWorkspace === 'solanaKeys' && !this.solanaKeysPanel) ||
        (this.activeWorkspace === 'phantomWallet' && !this.phantomWalletPanel);

      if (needsMount) {
        this.disposeTerminal();
        this.root.replaceChildren();
        const shell = el('div', 'min-h-screen flex flex-col bg-[#0B0E14] w-full max-w-full box-border overflow-x-hidden');
        shell.appendChild(this.renderMemberBar('premium'));

        const liveAnn = buildLiveAnnouncementBanner(this.liveAppConfig);
        if (liveAnn) shell.appendChild(liveAnn);

        const workspaceBar = this.buildWorkspaceBar();
        this.workspaceBarEl = workspaceBar;
        shell.appendChild(workspaceBar);

        if (getLiveFlag(this.liveAppConfig, 'showQuotaBar', true)) {
          const quotaBar = this.buildMainQuotaBar();
          this.quotaBarEl = quotaBar;
          shell.appendChild(quotaBar);
        } else {
          this.quotaBarEl = null;
        }

        const bannerSlot = el('div', '');
        bannerSlot.setAttribute('data-premium-banner-slot', '1');
        const b = this.renderBanner();
        if (b) bannerSlot.appendChild(b);
        shell.appendChild(bannerSlot);

        const appHost = el('div', 'flex-1 min-h-0 w-full max-w-full box-border overflow-x-hidden');
        shell.appendChild(appHost);
        this.root.appendChild(shell);

        const backToGold = () => {
          this.activeWorkspace = 'gold';
          this.disposeTerminal();
          this.render();
        };

        if (this.activeWorkspace === 'btcScanner' && this.btcAccess.scanner) {
          this.btcScannerPanel = new EmbeddedBtcScannerPanel(appHost, { onClose: backToGold });
        } else if (this.activeWorkspace === 'btcMining' && this.btcAccess.mining) {
          this.btcMiningPanel = new BtcMiningCenter(appHost, {
            isAdmin: this.session!.user.role === 'ADMIN',
            onClose: backToGold,
          });
        } else if (this.activeWorkspace === 'btcEarn' && this.btcAccess.earn) {
          this.btcEarnPanel = new BtcEarnCenter(appHost, {
            isAdmin: this.session!.user.role === 'ADMIN',
            onClose: backToGold,
          });
        } else if (this.activeWorkspace === 'solanaKeys') {
          this.solanaKeysPanel = new SolanaKeysPanel(appHost, { onClose: backToGold });
        } else if (this.activeWorkspace === 'phantomWallet') {
          this.phantomWalletPanel = new PhantomWalletPanel(appHost, { onClose: backToGold });
        } else {
          this.activeWorkspace = 'gold';
          this.terminalApp = new NovexiaTerminalApp(appHost);
          void this.terminalApp.mount();
        }

        this.syncAdPolicy();
        if (!this.isAdFreeOrAdmin()) {
          adMobService.syncBanner('dashboard_bottom');
        }
      } else {
        this.syncMainQuotaBar();
        this.syncMainBannerInPlace();
      }
      this.syncAdminMaintenanceBanner();
      return;
    }

    // Payment, Profile or Admin page
    this.root.replaceChildren();
    const shell = el('div', 'min-h-screen flex flex-col bg-[#06080D]');
    shell.appendChild(this.renderMemberBar(this.route));
    const b = this.renderBanner();
    if (b) shell.appendChild(b);

    const content = el('main', 'flex-1 px-4 sm:px-6 py-8');
    shell.appendChild(content);
    this.root.appendChild(shell);
    this.syncAdminMaintenanceBanner();

    this.syncAdPolicy();
    if (this.route === 'admin') {
      adMobService.hideBanner();
    } else if (this.route === 'payment' || this.route === 'profile') {
      adMobService.hideBanner();
      if (!this.isAdFreeOrAdmin()) {
        void adMobService.recordNaturalNavigation();
      }
    }

    if (this.route === 'payment') {
      const isAdmin = this.session!.user.role === 'ADMIN';
      const isAdFree = Boolean(this.session!.subscription.isAdFreeLifetime);
      const adminAdsDisabled = Boolean(this.session!.subscription.adminAdsDisabled);

      const creditsHost = el('div', 'max-w-5xl mx-auto mb-6 space-y-3');
      creditsHost.appendChild(
        renderRewardedCreditsCard({
          userId: this.session!.user.id,
          isAdmin,
          isAdFreeLifetime: isAdFree,
          adminAdsDisabled,
          quota: this.dailyQuota,
          credits: this.signalCredits,
          recentEvents: this.rewardEvents,
          goldTransactions: this.goldTransactions,
          adMobConfig: this.overview?.adMob ?? null,
          balanceBumped: this.goldBalanceBumped,
          onCreditsUpdated: (next) => {
            this.applyCreditsUpdate(next);
            void this.refreshQuotaLive();
          },
          onGenerateSignalWithCredit: isAdmin ? undefined : () => this.launchFreeUserSignal(),
          onOpenAdFreeModal: !isAdmin && !isAdFree ? () => this.showAdFreeModal() : undefined,
        }),
      );
      if (this.freeSignalStatus) {
        const st = el(
          'div',
          'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] px-4 py-3 text-xs font-mono text-[#F0D98A]',
          this.freeSignalStatus,
        );
        st.setAttribute('data-free-signal-status', '1');
        creditsHost.appendChild(st);
      }
      content.appendChild(creditsHost);

      content.appendChild(
        renderPaymentView({
          userName: this.session!.user.fullName,
          subscription: this.session!.subscription,
          networks: this.networks,
          activeInvoice: this.activeInvoice,
          invoices: this.session!.invoices,
          manualRequests: this.manualRequests,
          onInvoiceCreated: (inv, sub) => {
            this.activeInvoice = inv;
            const others = this.session!.invoices.filter((i) => i.id !== inv.id);
            this.session = {
              ...this.session!,
              subscription: sub,
              invoices: [inv, ...others],
            };
            this.render();
          },
          onManualRequestSubmitted: (req, sub) => {
            this.manualRequests = [req, ...this.manualRequests.filter((r) => r.id !== req.id)];
            this.session = { ...this.session!, subscription: sub };
            this.render();
            void saasApi.getNotifications().then((notifRes) => {
              if (!this.session) return;
              this.session = { ...this.session, notifications: notifRes.notifications };
              this.updateMemberBarBadges();
            }).catch(() => {});
          },
          onPaymentConfirmed: (sub) => {
            this.session = { ...this.session!, subscription: sub };
            this.activeInvoice = null;
            this.syncAdPolicy();
            this.banner = {
              kind: 'ok',
              text: 'USDT payment verified! CRYPTOSCAN IA SIGNAL TRADING PREMIUM (30 days) is now active on your account.',
            };
            this.route = 'premium';
            this.render();
          },
          paymentsEnabled: this.isPaymentsEnabled(),
          onBackDashboard: this.canAccessPremium()
            ? () => {
                this.banner = null;
                this.route = 'premium';
                this.render();
              }
            : undefined,
        }),
      );
      return;
    }

    if (this.route === 'profile') {
      content.appendChild(
        renderProfileView({
          user: this.session!.user,
          profile: this.session!.profile,
          subscription: this.session!.subscription,
          invoices: this.session!.invoices,
          notifications: this.session!.notifications,
          onProfileUpdated: (profile: ProfileDto) => {
            this.session = { ...this.session!, profile };
            this.render();
          },
          onRenew: () => {
            this.route = 'payment';
            void this.loadPaymentState().then(() => this.render());
          },
          onLogout: () => void this.handleLogout(),
          onAccountDeleted: () => {
            this.banner = {
              kind: 'ok',
              text: 'Votre compte et vos données personnelles applicatives ont été supprimés définitivement.',
            };
            void this.handleLogout();
          },
          onOpenPrivacy: () => {
            this.route = 'privacy';
            this.render();
          },
        }),
      );
      return;
    }

    if (this.route === 'admin' && this.session!.user.role === 'ADMIN') {
      const host = el('div', 'max-w-7xl mx-auto');
      content.appendChild(host);
      void this.adminCtrl.loadAndRender(host, {
        onPendingCountChanged: (count) => {
          this.pendingAdminCount = count;
          this.updateMemberBarBadges();
        },
        onPaymentSettingsChanged: (paymentsEnabled) => {
          if (this.overview) {
            this.overview = { ...this.overview, paymentsEnabled };
          }
          this.syncAdPolicy();
          this.updateMemberBarBadges();
        },
        onOpenAutoTrader: () => {
          if (this.session?.user.role === 'ADMIN') {
            this.route = 'auto-trader';
            this.render();
          }
        },
      });
      return;
    }

    // Fallback for non-admin attempting admin route
    this.route = this.canAccessPremium() ? 'premium' : 'payment';
    this.render();
  }
}
