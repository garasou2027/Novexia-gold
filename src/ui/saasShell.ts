import { el } from './dom.ts';
import { NovexiaTerminalApp } from './app.ts';
import { renderLandingPage } from './landingPage.ts';
import { renderAuthView, type AuthMode } from './authViews.ts';
import { renderPaymentView } from './paymentView.ts';
import { renderProfileView } from './profileView.ts';
import { AdminPanelController, renderAdminClaimView } from './adminPanel.ts';
import { renderNotificationCenterPanel } from './notificationCenter.ts';
import { renderRewardedCreditsCard } from './rewardedCreditsCard.ts';
import { createGoldCoinBadge, openUnlockSignalModal } from './goldCoin.ts';
import { openAdFreeModal } from './adFreeModal.ts';
import { renderAccountDeletionRequestView, renderPrivacyPolicyView } from './privacyAndDeletion.ts';
import { renderNetworkErrorScreen } from './networkErrorScreen.ts';
import {
  isBrowserOffline,
  isConnectivityError,
  type NetworkErrorKind,
} from '../config/apiConfig.ts';
import {
  subscribeAdminPendingManualRequests,
  subscribeOwnFirestoreNotifications,
  subscribeOwnSignalCredits,
} from '../services/firestoreSync.ts';
import {
  registerSubscriptionBlockedHandler,
  saasApi,
  setSessionToken,
  type PublicOverviewDto,
} from '../services/saasApi.ts';
import { xauusdApi } from '../services/xauusdApi.ts';
import { adMobService } from '../services/adMobService.ts';
import {
  applyDocumentLanguage,
  createLanguageSelector,
  onLanguageChange,
  t,
} from '../i18n/index.ts';
import {
  isAdminOnlyNotificationKind,
  type AdRewardEventDto,
  type AuthSessionPayload,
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
  | 'premium'
  | 'payment'
  | 'profile'
  | 'admin'
  | 'admin-claim'
  | 'privacy'
  | 'delete-account';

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
  private rewardEvents: AdRewardEventDto[] = [];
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
  private activeInvoice: PaymentInvoiceDto | null = null;
  private banner: { kind: 'ok' | 'warn' | 'err'; text: string } | null = null;
  private terminalApp: NovexiaTerminalApp | null = null;
  private readonly adminCtrl = new AdminPanelController();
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

  private async bootstrapConnection(verifyTok: string | null): Promise<void> {
    try {
      this.overview = await saasApi.getOverview();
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

  private isAdFreeOrAdmin(): boolean {
    if (!this.session) return false;
    return this.session.user.role === 'ADMIN' || Boolean(this.session.subscription.isAdFreeLifetime);
  }

  private canAccessPremium(): boolean {
    return Boolean(this.session);
  }

  private showAdFreeModal(): void {
    openAdFreeModal({
      onProceedToPayment: () => {
        this.disposeTerminal();
        this.banner = null;
        this.route = 'payment';
        void this.loadPaymentState().then(() => this.render());
      },
    });
  }

  private disposeTerminal(): void {
    if (this.terminalApp) {
      this.terminalApp.dispose();
      this.terminalApp = null;
    }
  }

  dispose(): void {
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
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
            newTop.kind === 'SUBSCRIPTION_ACTIVATED' ||
            newTop.kind === 'SUBSCRIPTION_EXPIRED')
        ) {
          const fresh = await saasApi.getSession();
          if (fresh.authenticated) {
            this.session = fresh;
            this.syncAdPolicy();
            if (this.route === 'payment') {
              await this.loadPaymentState();
              this.render();
            }
          }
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
      const dailyFreeUsed = c.dailyFreeUsed ?? 0;
      const dailyFreeLimit = 1;
      const dailyFreeAvailable = Math.max(0, dailyFreeLimit - dailyFreeUsed);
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
        dailyRewardsEarned: c.dailyRewardsEarned ?? 0,
        dailyRewardsLimit: 10,
        totalAvailableToday: isAdFreeLifetime ? dailyFreeAvailable : dailyFreeAvailable + c.available,
        isUnlimited: isAdmin,
        isAdFreeLifetime,
        adsEnabled: !isAdFreeLifetime && !isAdmin,
        updatedAtUtc: new Date().toISOString(),
      };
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
        this.applyCreditsUpdate(credRes.credits, credRes.recentEvents);
        if (this.overview) {
          this.overview = { ...this.overview, adMob: credRes.adMob };
        }
      }
      this.session = { ...this.session, invoices: invRes.invoices };
      if (!this.activeInvoice) {
        this.activeInvoice = invRes.invoices.find((i) => i.status !== 'CONFIRMED') ?? null;
      }
    } catch {
      // Keep UI responsive even if network list call fails momentarily
    }
  }

  private syncAdPolicy(): void {
    const adFree = this.isAdFreeOrAdmin();
    adMobService.configure(this.overview?.adMob ?? null, {
      isPremiumActive: adFree,
      isAdFreeLifetime: adFree,
    });
    if (adFree) {
      adMobService.hideBanner();
    }
  }

  private getTotalGoldBalance(): number {
    if (!this.signalCredits) return 0;
    const isAdFree = Boolean(this.session?.subscription.isAdFreeLifetime);
    if (isAdFree) return this.signalCredits.dailyFreeAvailable ?? 0;
    return (
      this.signalCredits.totalAvailableToday ??
      ((this.signalCredits.dailyFreeAvailable ?? 0) + (this.signalCredits.available ?? 0))
    );
  }

  private applyCreditsUpdate(next: SignalCreditsDto, recentEvents?: AdRewardEventDto[]): void {
    const nextTotal = Boolean(this.session?.subscription.isAdFreeLifetime)
      ? (next.dailyFreeAvailable ?? 0)
      : (next.totalAvailableToday ?? ((next.dailyFreeAvailable ?? 0) + next.available));
    if (this.prevGoldBalance !== null && nextTotal > this.prevGoldBalance) {
      this.goldBalanceBumped = true;
      if (this.goldBumpTimer !== null) window.clearTimeout(this.goldBumpTimer);
      this.goldBumpTimer = window.setTimeout(() => {
        this.goldBalanceBumped = false;
      }, 900);
    }
    this.prevGoldBalance = nextTotal;
    this.signalCredits = next;
    if (Array.isArray(recentEvents)) {
      this.rewardEvents = recentEvents;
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
    const totalLeft = this.getTotalGoldBalance();
    const isAdFree = Boolean(this.session.subscription.isAdFreeLifetime);
    if (!this.signalCredits || totalLeft <= 0) {
      if (!isAdFree && this.session.user.role !== 'ADMIN') {
        openUnlockSignalModal({
          userId: this.session.user.id,
          currentCredits: this.signalCredits,
          adMobConfig: this.overview?.adMob ?? null,
          onCreditsUpdated: (next) => {
            this.applyCreditsUpdate(next);
            this.render();
          },
          onRewardValidated: (next) => {
            this.applyCreditsUpdate(next);
            this.render();
          },
        });
        return;
      }
      this.banner = { kind: 'warn', text: t('credits.zeroBlocked') };
      this.render();
      return;
    }
    this.freeSignalRunning = true;
    this.freeSignalStatus = 'Analyse XAUUSD en cours (1 tentative consommée)…';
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
          void saasApi.getRewardCredits().then((cr) => {
            this.applyCreditsUpdate(cr.credits, cr.recentEvents);
            this.render();
          }).catch(() => this.render());
        },
        onError: (msg) => {
          this.freeSignalRunning = false;
          adMobService.setAnalysisInProgress(false);
          this.freeSignalStatus = `Erreur : ${msg}`;
          this.startFreeSignalCooldown(10);
          void saasApi.getRewardCredits().then((cr) => {
            this.applyCreditsUpdate(cr.credits, cr.recentEvents);
            this.render();
          }).catch(() => this.render());
        },
      },
    );
  }

  private async handleAuthSuccess(payload: AuthSessionPayload, notice?: string): Promise<void> {
    if (payload.token) {
      setSessionToken(payload.token);
    }
    this.session = payload;
    this.activeInvoice = payload.invoices.find((i) => i.status !== 'CONFIRMED') ?? null;
    await this.loadPaymentState();
    this.startRealtimeListeners();
    this.banner = notice ? { kind: 'ok', text: notice } : null;
    this.route = this.canAccessPremium() ? 'premium' : 'payment';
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
    this.manualRequests = [];
    this.pendingAdminCount = 0;
    this.networks = [];
    this.banner = null;
    this.route = 'landing';
    adMobService.hideBanner();
    adMobService.configure(this.overview?.adMob ?? null, {
      isPremiumActive: false,
      isAdFreeLifetime: false,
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
    left.append(
      el('span', 'font-[Manrope] font-extrabold tracking-[0.06em] text-[#F0D98A] whitespace-nowrap', 'NOVEXIA GOLD IA'),
      el('span', 'hidden sm:inline text-white/[0.2]', '|'),
      el('span', 'text-[#E2E8F0] truncate max-w-[180px]', t('bar.welcome', { name: s.profile.displayName || s.user.fullName })),
    );

    const badgeText = isAdmin ? 'ADMIN' : isAdFree ? t('bar.premiumActive') : t('bar.expired');
    const badgeCls = isAdmin
      ? 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A]'
      : isAdFree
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

    nav.appendChild(navBtn(t('bar.dashboard'), 'premium'));
    if (!isAdmin && !isAdFree) {
      const upgradeBtn = el(
        'button',
        'px-2.5 py-1 rounded-md text-[11px] font-bold bg-[#D4AF37]/15 border border-[#D4AF37]/60 text-[#F0D98A] hover:bg-[#D4AF37] hover:text-[#06080D] transition cursor-pointer whitespace-nowrap',
        t('bar.subscribe'),
      );
      upgradeBtn.type = 'button';
      upgradeBtn.addEventListener('click', () => this.showAdFreeModal());
      nav.appendChild(upgradeBtn);
    } else {
      nav.appendChild(navBtn(t('bar.renew'), 'payment'));
    }
    nav.appendChild(navBtn(t('bar.profile'), 'profile'));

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
    nav.appendChild(logoutBtn);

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

  private render(): void {
    if (this.route !== 'premium') {
      this.disposeTerminal();
    }

    if (this.loading) {
      this.root.replaceChildren();
      const loader = el('div', 'min-h-screen bg-[#06080D] flex flex-col items-center justify-center gap-3 text-[#F0D98A]');
      loader.append(
        el('div', 'w-12 h-12 rounded-full border-2 border-[#D4AF37]/30 border-t-[#D4AF37] animate-spin'),
        el('p', 'font-[Manrope] text-xs font-bold tracking-[0.2em] uppercase', 'NOVEXIA GOLD IA'),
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
    if (!this.session && (this.route === 'premium' || this.route === 'payment' || this.route === 'profile' || this.route === 'admin')) {
      this.route = 'auth';
      this.authMode = 'login';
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

    if (this.route === 'landing') {
      this.root.replaceChildren(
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
        }),
      );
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

    // Authenticated member shell (FREE, AD_FREE lifetime, ADMIN all access dashboard)
    if (this.route === 'premium' && this.canAccessPremium()) {
      if (!this.terminalApp) {
        this.root.replaceChildren();
        const shell = el('div', 'min-h-screen flex flex-col bg-[#0B0E14]');
        shell.appendChild(this.renderMemberBar('premium'));
        const b = this.renderBanner();
        if (b) shell.appendChild(b);

        const appHost = el('div', 'flex-1 min-h-0');
        shell.appendChild(appHost);
        this.root.appendChild(shell);

        this.terminalApp = new NovexiaTerminalApp(appHost);
        void this.terminalApp.mount();
        this.syncAdPolicy();
        if (!this.isAdFreeOrAdmin()) {
          adMobService.syncBanner('dashboard_bottom');
        }
      }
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

      const creditsHost = el('div', 'max-w-5xl mx-auto mb-6 space-y-3');
      creditsHost.appendChild(
        renderRewardedCreditsCard({
          userId: this.session!.user.id,
          isAdmin,
          isAdFreeLifetime: isAdFree,
          credits: this.signalCredits,
          recentEvents: this.rewardEvents,
          adMobConfig: this.overview?.adMob ?? null,
          balanceBumped: this.goldBalanceBumped,
          onCreditsUpdated: (next) => {
            this.applyCreditsUpdate(next);
            void saasApi.getRewardCredits().then((cr) => {
              this.applyCreditsUpdate(cr.credits, cr.recentEvents);
              this.render();
            }).catch(() => this.render());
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
              text: 'Paiement USDT confirmé ! NOVEXIA AD-FREE est activé à vie sur votre compte.',
            };
            this.route = 'premium';
            this.render();
          },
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
      });
      return;
    }

    // Fallback for non-admin attempting admin route
    this.route = this.canAccessPremium() ? 'premium' : 'payment';
    this.render();
  }
}
