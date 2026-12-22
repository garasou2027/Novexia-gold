import { el } from './dom.ts';
import { NovexiaTerminalApp } from './app.ts';
import { renderLandingPage } from './landingPage.ts';
import { renderAuthView, type AuthMode } from './authViews.ts';
import { renderPaymentView } from './paymentView.ts';
import { renderProfileView } from './profileView.ts';
import { AdminPanelController, renderAdminClaimView } from './adminPanel.ts';
import { renderNotificationCenterPanel } from './notificationCenter.ts';
import {
  subscribeAdminPendingManualRequests,
  subscribeOwnFirestoreNotifications,
} from '../services/firestoreSync.ts';
import {
  registerSubscriptionBlockedHandler,
  saasApi,
  setSessionToken,
  type PublicOverviewDto,
} from '../services/saasApi.ts';
import {
  applyDocumentLanguage,
  createLanguageSelector,
  onLanguageChange,
  t,
} from '../i18n/index.ts';
import type {
  AuthSessionPayload,
  ManualPaymentRequestDto,
  PaymentInvoiceDto,
  ProfileDto,
  SubscriptionDto,
  UsdtNetwork,
} from '../saas/types.ts';

type ShellRoute = 'landing' | 'auth' | 'premium' | 'payment' | 'profile' | 'admin' | 'admin-claim';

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
    registerSubscriptionBlockedHandler((status, message) => {
      if (this.session) {
        this.session = {
          ...this.session,
          subscription: {
            ...this.session.subscription,
            isPremiumActive: false,
            status: (status as SubscriptionDto['status']) || 'EXPIRED',
          },
        };
      }
      this.disposeTerminal();
      this.banner = { kind: 'warn', text: message };
      this.route = 'payment';
      void this.loadPaymentState().then(() => this.render());
    });

    this.render();

    const params = new URLSearchParams(window.location.search);
    const verifyTok = params.get('verifyToken');
    const resetTok = params.get('resetToken');
    if (resetTok) {
      this.resetTokenFromUrl = resetTok;
      this.authMode = 'reset';
      this.route = 'auth';
    }

    try {
      this.overview = await saasApi.getOverview();
    } catch {
      this.overview = null;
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
        if (this.route !== 'auth') {
          this.route = this.canAccessPremium() ? 'premium' : 'payment';
        }
      } else {
        this.session = null;
      }
    } catch {
      this.session = null;
    }

    this.loading = false;
    this.render();
  }

  private canAccessPremium(): boolean {
    if (!this.session) return false;
    return this.session.user.role === 'ADMIN' || this.session.subscription.isPremiumActive;
  }

  private disposeTerminal(): void {
    if (this.terminalApp) {
      this.terminalApp.dispose();
      this.terminalApp = null;
    }
  }

  dispose(): void {
    this.unsubLang?.();
    this.unsubLang = null;
    this.stopRealtimeListeners();
    this.closeNotifPanel();
    this.disposeTerminal();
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
            newTop.kind === 'SUBSCRIPTION_ACTIVATED' ||
            newTop.kind === 'SUBSCRIPTION_EXPIRED')
        ) {
          const fresh = await saasApi.getSession();
          if (fresh.authenticated) {
            this.session = fresh;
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
    const unread = this.session ? this.session.notifications.filter((n) => !n.read).length : 0;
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
      const [netRes, invRes, mprRes] = await Promise.all([
        saasApi.getPaymentNetworks(),
        saasApi.listInvoices(),
        saasApi.listManualRequests(),
      ]);
      this.networks = netRes.networks;
      this.manualRequests = mprRes.requests;
      this.session = { ...this.session, invoices: invRes.invoices };
      if (!this.activeInvoice) {
        this.activeInvoice = invRes.invoices.find((i) => i.status !== 'CONFIRMED') ?? null;
      }
    } catch {
      // Keep UI responsive even if network list call fails momentarily
    }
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
    this.manualRequests = [];
    this.pendingAdminCount = 0;
    this.networks = [];
    this.banner = null;
    this.route = 'landing';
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
    const isActive = sub.isPremiumActive;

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

    const badgeText = isAdmin
      ? 'ADMIN'
      : isActive
        ? t('bar.premiumActive', { days: sub.daysRemaining })
        : sub.status === 'EXPIRED'
          ? t('bar.expired')
          : sub.status;
    const badgeCls = isAdmin
      ? 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A]'
      : isActive
        ? sub.isExpiringSoon
          ? 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#FCD34D]'
          : 'border-[#10B981]/50 bg-[#10B981]/15 text-[#6EE7B7]'
        : 'border-[#EF4444]/50 bg-[#EF4444]/15 text-[#FCA5A5]';

    left.append(
      el('span', `px-2.5 py-0.5 rounded-full border font-mono text-[10px] font-bold whitespace-nowrap ${badgeCls}`, badgeText),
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
        if (target === 'premium' && !this.canAccessPremium()) {
          this.banner = { kind: 'warn', text: t('bar.expiredAlert') };
          this.route = 'payment';
          this.render();
          return;
        }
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
    }
    nav.appendChild(
      navBtn(isActive ? t('bar.renew') : t('bar.subscribe'), 'payment', isActive ? '' : 'border-[#D4AF37]/60 text-[#F0D98A]'),
    );
    nav.appendChild(navBtn(t('bar.profile'), 'profile'));

    // Notification Center Bell Button with unread badge
    const unreadCount = s.notifications.filter((n) => !n.read).length;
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
    const b = el('div', `px-4 py-2.5 text-xs border-b flex items-center justify-between gap-3 ${cls}`);
    b.appendChild(el('span', '', this.banner.text));
    const x = el('button', 'text-current opacity-80 hover:opacity-100 cursor-pointer font-bold px-1', '×');
    x.type = 'button';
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

    // If user is not authenticated, block member/admin routes server & client side
    if (!this.session && (this.route === 'premium' || this.route === 'payment' || this.route === 'profile' || this.route === 'admin')) {
      this.route = 'auth';
      this.authMode = 'login';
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

    // Authenticated member shell
    if (this.route === 'premium' && this.canAccessPremium()) {
      if (!this.terminalApp) {
        this.root.replaceChildren();
        const shell = el('div', 'min-h-screen flex flex-col bg-[#0B0E14]');
        shell.appendChild(this.renderMemberBar('premium'));
        const b = this.renderBanner();
        if (b) shell.appendChild(b);

        if (this.session!.subscription.isExpiringSoon && this.session!.subscription.isPremiumActive) {
          const warnBar = el(
            'div',
            'px-4 py-2 bg-[#F59E0B]/12 border-b border-[#F59E0B]/35 text-xs text-[#FCD34D] flex flex-wrap items-center justify-between gap-2',
          );
          warnBar.appendChild(
            el(
              'span',
              '',
              t('bar.expiringSoon', {
                days: this.session!.subscription.daysRemaining,
                date: this.session!.subscription.expiresAtUtc ?? '',
              }),
            ),
          );
          const renewBtn = el(
            'button',
            'px-3 py-1 rounded bg-[#D4AF37] text-[#06080D] text-[11px] font-extrabold cursor-pointer',
            t('bar.renewNow'),
          );
          renewBtn.type = 'button';
          renewBtn.addEventListener('click', () => {
            this.disposeTerminal();
            this.route = 'payment';
            void this.loadPaymentState().then(() => this.render());
          });
          warnBar.appendChild(renewBtn);
          shell.appendChild(warnBar);
        }

        const appHost = el('div', 'flex-1 min-h-0');
        shell.appendChild(appHost);
        this.root.appendChild(shell);

        this.terminalApp = new NovexiaTerminalApp(appHost);
        void this.terminalApp.mount();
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

    if (this.route === 'payment') {
      if (this.session!.subscription.status === 'EXPIRED') {
        const expAlert = el(
          'div',
          'max-w-5xl mx-auto mb-5 rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-4 text-xs text-[#FCA5A5] flex flex-wrap items-center justify-between gap-2',
        );
        expAlert.appendChild(el('span', '', t('bar.expiredAlert')));
        content.appendChild(expAlert);
      }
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
            this.banner = {
              kind: 'ok',
              text: 'Paiement USDT confirmé sur la blockchain ! Votre accès Premium (30 jours) est actif.',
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
