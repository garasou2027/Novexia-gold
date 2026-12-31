import { el } from './dom.ts';
import { mountWalletAdminMonitorPanel } from './walletView.ts';
import { mountAdminUpdatesPanel } from './updateUi.ts';
import { mountAdminMusicPanel } from './adminMusicPanel.ts';
import { mountAdminVpsConfigPanel } from './adminVpsConfigPanel.ts';
import { ImportedModulesPanel } from './importedModulesPanel.ts';
import { mountAdminMiniWalletsPanel } from './miniWalletWidget.ts';
import { DataExecutionCenterPanel } from '../dataExecution/DataExecutionCenterPanel.ts';
import { QuantDashboardController } from './quantDashboard.ts';
import { BTCAdminPanel } from '../btcRecovery/BTCAdminPanel.ts';
import { BtcMiningAdminTab } from '../btcMining/BtcMiningAdminTab.ts';
import { BtcEarnAdminTab } from '../btcEarn/BtcEarnAdminTab.ts';
import { createLanguageSelector, t } from '../i18n/index.ts';
import { getAuthHeaders, saasApi, type AdminStatsDto } from '../services/saasApi.ts';
import { signInWithGoogle } from '../firebase.ts';
import {
  isFirebaseAdminSignedIn,
  listCloudRegisteredClients,
  loadPublicAppConfigFromFirestore,
  saveAdminAppConfigToFirestore,
  syncClientLoginToFirestore,
  type CloudClientRecord,
} from '../services/firestoreSync.ts';
import {
  getFirebaseAdminStatus,
  publishApkReleaseVerified,
} from '../services/firebasePersistence.ts';
import { uploadFileToFirebaseStorage } from '../services/firebaseStorageService.ts';
import { createAdminMediaAssetsCard } from './adminMediaCard.ts';
import {
  API_ENDPOINTS,
  apiUrl,
  getFetchCredentials,
  isPreviewProxyUrl,
} from '../config/apiConfig.ts';
import {
  GOOGLE_ADMOB_TEST_IDS,
  type AccountDeletionRequestDto,
  type AdminAuditLogDto,
  type AdminClientAdsStatusDto,
  type AdminClientGoldDto,
  type AdminClientQuotaDto,
  type AdminGoldSummaryDto,
  type AdMobMode,
  type AdMobSettingsDto,
  type AppDistributionSettingsDto,
  type AuthSessionPayload,
  type ExtraCryptoAsset,
  type ExtraCryptoWalletDto,
  type GoldTransactionDto,
  type GoldTransactionType,
  type ManualPaymentRequestDto,
  type PaymentInvoiceDto,
  type PaymentSettingsDto,
  type PaymentTransactionDto,
  type PublicUserDto,
  type SubscriptionDto,
  type UsdtNetwork,
  type WalletSettingDto,
} from '../saas/types.ts';

type AdminSubTab = 'stats' | 'users' | 'clientAds' | 'clientGold' | 'miniWallets' | 'clientQuotas' | 'payments' | 'wallets' | 'walletMonitor' | 'quant' | 'btcRecovery' | 'btcMining' | 'btcEarn' | 'updates' | 'music' | 'vpsConfig' | 'importedModules' | 'dataExecution' | 'app' | 'admob' | 'deletions' | 'audit';

export function renderAdminClaimView(options: {
  onClaimed: (payload: AuthSessionPayload) => void;
  onCancel: () => void;
}): HTMLElement {
  const wrap = el('div', 'max-w-lg mx-auto rounded-2xl border border-[#D4AF37]/40 bg-[#0D1119] p-7 space-y-5');
  const topRow = el('div', 'flex items-center justify-between gap-3');
  topRow.append(
    el('p', 'text-[11px] font-semibold uppercase tracking-[0.16em] text-[#F0D98A]', t('adm.claimEyebrow')),
    createLanguageSelector({ compact: true }),
  );
  wrap.append(
    topRow,
    el('h1', 'font-[Manrope] text-2xl font-extrabold text-white', t('adm.claimTitle')),
    el(
      'p',
      'text-xs text-[#94A3B8] leading-relaxed',
      t('adm.claimDesc'),
    ),
  );
  const errBox = el('div', 'hidden px-3 py-2 rounded-lg text-xs border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]');
  wrap.appendChild(errBox);

  const form = document.createElement('form');
  form.className = 'space-y-3.5';
  const mk = (type: string, ph: string) => {
    const i = document.createElement('input');
    i.type = type;
    i.placeholder = ph;
    i.className = 'w-full px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white';
    return i;
  };
  const nameIn = mk('text', t('auth.fullName'));
  const emailIn = mk('email', 'admin@votredomaine.com');
  const pw1 = mk('password', t('auth.passwordMinPh'));
  const pw2 = mk('password', t('auth.confirmPasswordPh'));

  const btnRow = el('div', 'flex gap-2 pt-2');
  const submit = el('button', 'flex-1 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer', t('adm.claimSubmit'));
  submit.type = 'submit';
  const cancel = el('button', 'px-4 py-2.5 rounded-lg border border-white/[0.14] text-xs text-[#CBD5E1] cursor-pointer', t('common.back'));
  cancel.type = 'button';
  cancel.addEventListener('click', options.onCancel);
  btnRow.append(submit, cancel);

  form.append(nameIn, emailIn, pw1, pw2, btnRow);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      const payload = await saasApi.claimFirstAdmin({
        fullName: nameIn.value.trim(),
        email: emailIn.value.trim(),
        password: pw1.value,
        confirmPassword: pw2.value,
      });
      options.onClaimed(payload);
    } catch (err) {
      errBox.classList.remove('hidden');
      errBox.textContent = err instanceof Error ? err.message : 'Erreur de configuration.';
      submit.disabled = false;
    }
  });
  wrap.appendChild(form);
  return wrap;
}

export class AdminPanelController {
  private subTab: AdminSubTab = 'stats';
  private search = '';
  private stats: AdminStatsDto | null = null;
  private users: Array<{ user: PublicUserDto; subscription: SubscriptionDto }> = [];
  private payments: { invoices: PaymentInvoiceDto[]; transactions: PaymentTransactionDto[] } = {
    invoices: [],
    transactions: [],
  };
  private manualRequests: ManualPaymentRequestDto[] = [];
  private pendingManualCount = 0;
  private onPendingCountChanged: ((count: number) => void) | null = null;
  private onPaymentSettingsChanged: ((paymentsEnabled: boolean) => void) | null = null;
  private onOpenAutoTrader: (() => void) | null = null;
  private wallets: WalletSettingDto[] = [];
  private extraWallets: ExtraCryptoWalletDto[] = [];
  private appSettings: AppDistributionSettingsDto | null = null;
  private adMobSettings: AdMobSettingsDto | null = null;
  private paymentSettings: PaymentSettingsDto | null = null;
  private clientAds: AdminClientAdsStatusDto[] = [];
  private clientAdsSearch = '';
  private selectedClientAdsUserId: string | null = null;
  private clientAdsBusy = false;
  private clientGold: AdminClientGoldDto[] = [];
  private goldSummary: AdminGoldSummaryDto | null = null;
  private goldTransactions: GoldTransactionDto[] = [];
  private clientGoldSearch = '';
  private goldTxTypeFilter: GoldTransactionType | '' = '';
  private goldTxSearch = '';
  private selectedClientGoldUserId: string | null = null;
  private clientGoldBusy = false;
  private clientQuotas: AdminClientQuotaDto[] = [];
  private clientQuotasSearch = '';
  private selectedClientQuotaUserId: string | null = null;
  private clientQuotaBusy = false;
  private deletionRequests: AccountDeletionRequestDto[] = [];
  private pendingDeletionCount = 0;
  private logs: AdminAuditLogDto[] = [];
  private cloudClients: CloudClientRecord[] = [];
  private cloudRestoreAttempted = false;
  private message: { kind: 'ok' | 'err'; text: string } | null = null;
  private host: HTMLElement | null = null;

  async loadAndRender(
    host: HTMLElement,
    options?: {
      onPendingCountChanged?: (count: number) => void;
      onPaymentSettingsChanged?: (paymentsEnabled: boolean) => void;
      onOpenAutoTrader?: () => void;
    },
  ): Promise<void> {
    this.host = host;
    this.onPendingCountChanged = options?.onPendingCountChanged ?? null;
    this.onPaymentSettingsChanged = options?.onPaymentSettingsChanged ?? null;
    this.onOpenAutoTrader = options?.onOpenAutoTrader ?? null;
    await this.refreshData();
    this.render();
  }

  async refreshIfMounted(): Promise<void> {
    if (!this.host || !this.host.isConnected) return;
    await this.refreshData();
    this.render();
  }

  private async refreshData(): Promise<void> {
    try {
      const [stats, usersRes, clientAdsRes, clientGoldRes, clientQuotasRes, payRes, mprRes, walRes, extraWalRes, appRes, adMobRes, paySetRes, delRes, logRes] = await Promise.all([
        saasApi.getAdminStats(),
        saasApi.getAdminUsers(this.search),
        saasApi.getAdminClientAds(this.clientAdsSearch),
        saasApi.getAdminClientGold({
          search: this.clientGoldSearch,
          txSearch: this.goldTxSearch,
          type: this.goldTxTypeFilter,
        }),
        saasApi.getAdminClientQuotas(this.clientQuotasSearch),
        saasApi.getAdminPayments(),
        saasApi.getAdminManualRequests(),
        saasApi.getAdminWallets(),
        saasApi.getAdminExtraWallets(),
        saasApi.getAdminAppSettings(),
        saasApi.getAdminAdMobSettings(),
        saasApi.getAdminPaymentSettings(),
        saasApi.getAdminDeletionRequests(),
        saasApi.getAdminAuditLogs(),
      ]);
      this.stats = stats;
      this.users = usersRes.users;
      this.clientAds = clientAdsRes.clients;
      if (this.selectedClientAdsUserId && !this.clientAds.some((c) => c.userId === this.selectedClientAdsUserId)) {
        this.selectedClientAdsUserId = this.clientAds[0]?.userId ?? null;
      } else if (!this.selectedClientAdsUserId && this.clientAds.length > 0) {
        this.selectedClientAdsUserId = this.clientAds[0].userId;
      }
      this.clientGold = clientGoldRes.clients;
      this.goldSummary = clientGoldRes.summary;
      this.goldTransactions = clientGoldRes.transactions;
      if (this.selectedClientGoldUserId && !this.clientGold.some((c) => c.userId === this.selectedClientGoldUserId)) {
        this.selectedClientGoldUserId = this.clientGold[0]?.userId ?? null;
      } else if (!this.selectedClientGoldUserId && this.clientGold.length > 0) {
        this.selectedClientGoldUserId = this.clientGold[0].userId;
      }
      this.clientQuotas = clientQuotasRes.clients;
      if (this.selectedClientQuotaUserId && !this.clientQuotas.some((c) => c.userId === this.selectedClientQuotaUserId)) {
        this.selectedClientQuotaUserId = this.clientQuotas[0]?.userId ?? null;
      } else if (!this.selectedClientQuotaUserId && this.clientQuotas.length > 0) {
        this.selectedClientQuotaUserId = this.clientQuotas[0].userId;
      }
      this.payments = payRes;
      this.manualRequests = mprRes.requests;
      this.pendingManualCount = mprRes.pendingCount;
      this.onPendingCountChanged?.(this.pendingManualCount + delRes.pendingCount);
      this.wallets = walRes.wallets;
      this.extraWallets = extraWalRes.wallets;
      this.appSettings = appRes.settings;
      this.adMobSettings = adMobRes.settings;
      this.paymentSettings = paySetRes.settings;
      this.deletionRequests = delRes.requests;
      this.pendingDeletionCount = delRes.pendingCount;
      this.logs = logRes.logs;

      // Sync permanent Cloud Firebase state (clients + admin settings auto-restore after container restarts)
      if (isFirebaseAdminSignedIn()) {
        try {
          if (!this.cloudRestoreAttempted) {
            this.cloudRestoreAttempted = true;
            await this.restoreFromCloudIfBackendReset();
          }
          this.cloudClients = await listCloudRegisteredClients();
        } catch {
          // Non-fatal: keep backend admin data visible even if Firestore is momentarily unreachable
        }
      }
    } catch (err) {
      this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Accès administrateur refusé.' };
    }
  }

  private buildCloudConfigPayload() {
    const wallets: Record<string, { enabled: boolean; address: string; minConfirmations: number }> = {};
    for (const w of this.wallets) {
      wallets[w.network] = {
        enabled: Boolean(w.enabled),
        address: String(w.address ?? ''),
        minConfirmations: Number(w.minConfirmations ?? 1),
      };
    }
    const extraWallets: Record<string, { enabled: boolean; address: string; label?: string; networkLabel?: string }> = {};
    for (const ew of this.extraWallets) {
      extraWallets[ew.asset] = {
        enabled: Boolean(ew.enabled),
        address: String(ew.address ?? ''),
        label: ew.displayName,
        networkLabel: ew.networkLabel,
      };
    }
    return {
      paymentsEnabled: this.paymentSettings ? this.paymentSettings.paymentsEnabled !== false : true,
      paymentUpdatedBy: this.paymentSettings?.updatedBy,
      adMob: this.adMobSettings ? { ...this.adMobSettings } : undefined,
      wallets,
      extraWallets,
      appSettings: this.appSettings ? { ...this.appSettings } : undefined,
    };
  }

  private lastCloudErrorFr: string | null = null;

  private async syncCurrentAdminConfigToCloud(): Promise<{ synced: boolean; errorFr?: string }> {
    const fb = getFirebaseAdminStatus();
    if (!fb.isAdmin) {
      this.lastCloudErrorFr = fb.messageFr;
      return { synced: false, errorFr: fb.messageFr };
    }
    const res = await saveAdminAppConfigToFirestore(this.buildCloudConfigPayload());
    if (!res.synced) {
      this.lastCloudErrorFr = res.userMessageFr || 'Échec de sauvegarde dans Firebase Firestore.';
      return { synced: false, errorFr: this.lastCloudErrorFr };
    }
    this.lastCloudErrorFr = null;
    return { synced: true };
  }

  private async restoreFromCloudIfBackendReset(): Promise<void> {
    const cloudCfg = await loadPublicAppConfigFromFirestore();
    if (!cloudCfg) {
      // Seed cloud config once from current backend state if empty
      await this.syncCurrentAdminConfigToCloud();
      return;
    }
    let restoredAny = false;
    // If backend payment settings reverted to system default, restore saved admin choice
    if (
      this.paymentSettings &&
      this.paymentSettings.updatedBy === 'system' &&
      this.paymentSettings.paymentsEnabled !== cloudCfg.paymentsEnabled
    ) {
      try {
        const res = await saasApi.updateAdminPaymentSettings(cloudCfg.paymentsEnabled);
        this.paymentSettings = res.settings;
        this.onPaymentSettingsChanged?.(res.settings.paymentsEnabled);
        restoredAny = true;
      } catch {
        // Non-fatal
      }
    }
    // Restore AdMob settings if backend reverted to system default
    if (
      cloudCfg.adMob &&
      this.adMobSettings &&
      this.adMobSettings.updatedBy === 'system'
    ) {
      try {
        const adm = cloudCfg.adMob as Partial<AdMobSettingsDto>;
        const res = await saasApi.updateAdminAdMobSettings({
          enabled: typeof adm.enabled === 'boolean' ? adm.enabled : undefined,
          mode: adm.mode === 'production' || adm.mode === 'test' ? adm.mode : undefined,
          hideForPremium: typeof adm.hideForPremium === 'boolean' ? adm.hideForPremium : undefined,
          requireConsent: typeof adm.requireConsent === 'boolean' ? adm.requireConsent : undefined,
          bannerEnabled: typeof adm.bannerEnabled === 'boolean' ? adm.bannerEnabled : undefined,
          interstitialEnabled: typeof adm.interstitialEnabled === 'boolean' ? adm.interstitialEnabled : undefined,
          rewardedEnabled: typeof adm.rewardedEnabled === 'boolean' ? adm.rewardedEnabled : undefined,
          androidAppId: typeof adm.androidAppId === 'string' ? adm.androidAppId : undefined,
          bannerUnitId: typeof adm.bannerUnitId === 'string' ? adm.bannerUnitId : undefined,
          interstitialUnitId: typeof adm.interstitialUnitId === 'string' ? adm.interstitialUnitId : undefined,
          rewardedUnitId: typeof adm.rewardedUnitId === 'string' ? adm.rewardedUnitId : undefined,
          interstitialCooldownSec: typeof adm.interstitialCooldownSec === 'number' ? adm.interstitialCooldownSec : undefined,
          minNavTransitionsBeforeInterstitial: typeof adm.minNavTransitionsBeforeInterstitial === 'number' ? adm.minNavTransitionsBeforeInterstitial : undefined,
          maxInterstitialsPerSession: typeof adm.maxInterstitialsPerSession === 'number' ? adm.maxInterstitialsPerSession : undefined,
        });
        this.adMobSettings = res.settings;
        restoredAny = true;
      } catch {
        // Non-fatal
      }
    }
    // Restore wallets if backend wallet address is blank while cloud has a saved address
    if (cloudCfg.wallets) {
      for (const w of this.wallets) {
        const cw = cloudCfg.wallets[w.network];
        if (cw && cw.address && (!w.address || w.updatedBy === 'system')) {
          try {
            await saasApi.updateAdminWallet(w.network as UsdtNetwork, {
              address: cw.address,
              enabled: Boolean(cw.enabled),
              minConfirmations: Number(cw.minConfirmations ?? w.minConfirmations),
            });
            restoredAny = true;
          } catch {
            // Non-fatal
          }
        }
      }
    }
    if (restoredAny) {
      this.message = {
        kind: 'ok',
        text: 'Configuration admin restaurée automatiquement depuis Firebase Cloud Firestore.',
      };
    }
  }

  private render(): void {
    if (!this.host) return;
    this.host.replaceChildren();

    const wrap = el('div', 'space-y-5');
    const head = el('div', 'flex flex-wrap items-center justify-between gap-3');
    head.append(
      el('div', '', undefined),
    );
    const hl = head.lastChild as HTMLElement;
    hl.append(
      el('p', 'text-[11px] font-semibold uppercase tracking-[0.16em] text-[#F0D98A]', t('adm.eyebrow')),
      el('h1', 'font-[Manrope] text-2xl font-extrabold text-white', t('adm.title')),
    );
    const backupBtn = el(
      'button',
      'px-3.5 py-2 rounded-lg border border-[#D4AF37]/40 text-[#F0D98A] text-xs font-semibold hover:bg-[#D4AF37]/10 cursor-pointer',
      t('adm.exportJson'),
    );
    backupBtn.type = 'button';
    backupBtn.addEventListener('click', async () => {
      try {
        const resp = await fetch(apiUrl(API_ENDPOINTS.adminBackup), {
          credentials: getFetchCredentials(),
          headers: getAuthHeaders(),
        });
        if (!resp.ok) {
          throw new Error(`Export refusé (HTTP ${resp.status}).`);
        }
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `novexia-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        this.message = { kind: 'ok', text: 'Sauvegarde JSON téléchargée.' };
        this.render();
      } catch (err) {
        this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur export.' };
        this.render();
      }
    });
    head.appendChild(backupBtn);
    wrap.appendChild(head);

    // Cloud Persistence Status Bar (Firebase Firestore)
    const cloudConnected = isFirebaseAdminSignedIn();
    const cloudBar = el(
      'div',
      `rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
        cloudConnected
          ? 'border-[#10B981]/40 bg-[#0D1E18]/80'
          : 'border-[#D4AF37]/40 bg-[#1A1508]/80'
      }`,
    );
    const cbLeft = el('div', 'space-y-0.5 min-w-0');
    cbLeft.append(
      el(
        'div',
        `text-xs font-extrabold ${cloudConnected ? 'text-[#6EE7B7]' : 'text-[#F0D98A]'}`,
        cloudConnected
          ? `Sauvegarde permanente Firebase Cloud ACTIVE (${this.cloudClients.length} client(s) cloud)`
          : 'Sauvegarde permanente Firebase Cloud NON CONNECTÉE',
      ),
      el(
        'p',
        'text-[11px] text-[#CBD5E1]/85',
        cloudConnected
          ? 'Chaque modification admin (Mode Gratuit/Payant, AdMob, Portefeuilles, Site/APK) et chaque connexion client Google sont enregistrées définitivement dans Firestore.'
          : 'Connectez votre compte Google administrateur (garasou2008@hotmail.fr) pour enregistrer vos réglages et vos clients de façon permanente entre les redémarrages.',
      ),
    );
    const cbBtn = el(
      'button',
      `px-3.5 py-2 rounded-lg text-[11px] font-extrabold tracking-wide cursor-pointer shrink-0 ${
        cloudConnected
          ? 'bg-[#10B981] text-[#06080D] hover:bg-[#34D399]'
          : 'bg-[#D4AF37] text-[#06080D] hover:bg-[#E5C65C]'
      }`,
      cloudConnected ? 'Synchroniser maintenant' : 'Connecter Google Cloud',
    );
    cbBtn.type = 'button';
    cbBtn.addEventListener('click', async () => {
      cbBtn.disabled = true;
      try {
        if (!cloudConnected) {
          await signInWithGoogle();
          await syncClientLoginToFirestore();
          this.cloudRestoreAttempted = false;
          await this.refreshData();
        }
        const cloudRes = await this.syncCurrentAdminConfigToCloud();
        this.cloudClients = await listCloudRegisteredClients();
        this.message = {
          kind: cloudRes.synced ? 'ok' : 'err',
          text: cloudRes.synced
            ? 'Tous les réglages admin ont été enregistrés et confirmés dans Firebase Cloud Firestore.'
            : (cloudRes.errorFr || 'Connexion Firebase vérifiée requise avec garasou2008@hotmail.fr pour écrire dans Firestore.'),
        };
      } catch (err) {
        this.message = {
          kind: 'err',
          text: err instanceof Error ? err.message : 'Erreur de synchronisation Firebase Cloud.',
        };
      }
      this.render();
    });
    cloudBar.append(cbLeft, cbBtn);
    wrap.appendChild(cloudBar);

    // Dedicated Admin-Only Launch Bar for NOVEXIA AUTO TRADER AI (independent full page)
    if (this.onOpenAutoTrader) {
      const atBar = el(
        'div',
        'rounded-xl border border-[#D4AF37]/45 bg-gradient-to-r from-[#0B0E14] via-[#15120A] to-[#0B0E14] px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-[0_0_24px_rgba(212,175,55,0.08)]',
      );
      const atLeft = el('div', 'space-y-0.5 min-w-0');
      const atTitleRow = el('div', 'flex flex-wrap items-center gap-2');
      atTitleRow.append(
        el('span', 'text-xs font-extrabold tracking-wide text-[#F0D98A]', 'NOVEXIA AUTO TRADER AI'),
        el(
          'span',
          'px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-[#D4AF37]/20 text-[#F0D98A] border border-[#D4AF37]/40',
          'ADMIN ONLY',
        ),
        el(
          'span',
          'px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-[#F59E0B]/15 text-[#FCD34D] border border-[#F59E0B]/35',
          'SIMULATION / VPS EN ATTENTE',
        ),
      );
      atLeft.append(
        atTitleRow,
        el(
          'p',
          'text-[11px] text-[#CBD5E1]/85',
          'Terminal dédié XAUUSD M5 — contrôle du risque, analyse IA NOVEXIA, simulation et pont Exness MT5 / VPS Windows (caché des clients).',
        ),
      );
      const atBtn = el(
        'button',
        'px-4 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-[11px] font-extrabold tracking-wider uppercase cursor-pointer hover:bg-[#E5C65C] transition-colors shrink-0',
        'NOVEXIA AUTO TRADER AI →',
      );
      atBtn.type = 'button';
      atBtn.setAttribute('data-open-auto-trader', 'true');
      atBtn.addEventListener('click', () => {
        this.onOpenAutoTrader?.();
      });
      atBar.append(atLeft, atBtn);
      wrap.appendChild(atBar);
    }

    if (this.message) {
      wrap.appendChild(
        el(
          'div',
          `px-4 py-2.5 rounded-lg text-xs border ${this.message.kind === 'ok' ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]' : 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]'}`,
          this.message.text,
        ),
      );
    }

    // Instant visual alert banner when manual payment requests await admin validation
    if (this.pendingManualCount > 0) {
      const alertBar = el(
        'div',
        'rounded-xl border border-[#F59E0B]/50 bg-[#F59E0B]/12 px-4 py-3 flex flex-wrap items-center justify-between gap-3',
      );
      alertBar.append(
        el(
          'div',
          'text-xs font-bold text-[#FCD34D] flex items-center gap-2',
          t('adm.pendingAlert', { count: this.pendingManualCount }),
        ),
      );
      if (this.subTab !== 'payments') {
        const goBtn = el(
          'button',
          'px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-[11px] font-extrabold cursor-pointer whitespace-nowrap',
          t('adm.processNow'),
        );
        goBtn.type = 'button';
        goBtn.addEventListener('click', () => {
          this.subTab = 'payments';
          this.render();
        });
        alertBar.appendChild(goBtn);
      }
      wrap.appendChild(alertBar);
    }

    // Sub-tabs
    const nav = el('div', 'flex flex-wrap gap-2 border-b border-white/[0.08] pb-3');
    const tabs: Array<{ id: AdminSubTab; label: string; badge?: number }> = [
      { id: 'stats', label: t('adm.tabStats') },
      { id: 'users', label: t('adm.tabUsers') },
      { id: 'clientAds', label: 'MANAGE CLIENT ADS' },
      { id: 'clientGold', label: 'CLIENT GOLD MANAGEMENT' },
      { id: 'miniWallets', label: 'PORTEFEUILLES CLIENTS' },
      { id: 'clientQuotas', label: 'DAILY ATTEMPTS & QUOTAS' },
      { id: 'payments', label: t('adm.tabPayments'), badge: this.pendingManualCount },
      { id: 'wallets', label: t('adm.tabWallets') },
      { id: 'walletMonitor', label: 'TRON WALLET MONITOR' },
      { id: 'quant', label: 'QUANT INTELLIGENCE V2' },
      { id: 'btcRecovery', label: 'BTC RECOVERY CONTROL CENTER' },
      { id: 'btcMining', label: 'MINING ADMIN CENTER' },
      { id: 'btcEarn', label: 'BTC EARN CONTROL' },
      { id: 'updates', label: 'UPDATES MANAGER' },
      { id: 'music', label: '♪ MUSIC MANAGER' },
      { id: 'vpsConfig', label: 'NOVEXIA VPS & MT5 CONFIGURATION' },
      { id: 'dataExecution', label: 'DATA EXECUTION CENTER' },
      { id: 'importedModules', label: 'MODULES IMPORTÉS' },
      { id: 'app', label: t('adm.tabApp') },
      { id: 'admob', label: 'MONETIZATION' },
      { id: 'deletions', label: t('adm.tabDeletions'), badge: this.pendingDeletionCount },
      { id: 'audit', label: t('adm.tabAudit') },
    ];
    for (const t of tabs) {
      const btn = el(
        'button',
        `inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer ${this.subTab === t.id ? 'bg-[#D4AF37] text-[#06080D]' : 'bg-[#0D1119] text-[#CBD5E1] border border-white/[0.08] hover:border-[#D4AF37]/40'}`,
        t.label,
      );
      if (t.badge && t.badge > 0) {
        btn.appendChild(
          el(
            'span',
            `px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${
              this.subTab === t.id ? 'bg-[#06080D] text-[#F0D98A]' : 'bg-[#EF4444] text-white'
            }`,
            String(t.badge),
          ),
        );
      }
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.subTab = t.id;
        this.message = null;
        this.render();
      });
      nav.appendChild(btn);
    }
    wrap.appendChild(nav);

    if (this.subTab === 'stats' && this.stats) {
      const kGrid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-4');
      const kpi = (lbl: string, val: string, cls = 'text-white') => {
        const c = el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-4');
        c.append(
          el('div', 'text-[11px] text-[#94A3B8]', lbl),
          el('div', `font-[Manrope] text-2xl font-extrabold mt-1 tabular-nums ${cls}`, val),
        );
        return c;
      };
      kGrid.append(
        kpi('Total clients', String(this.stats.totalClients)),
        kpi('Non-subscribed / Expired', String(this.stats.freeClients), 'text-[#CBD5E1]'),
        kpi('PREMIUM Active (incl. legacy)', String((this.stats as { premiumClients?: number }).premiumClients ?? this.stats.adFreeClients), 'text-[#6EE7B7]'),
        kpi('Payment Requests', String(this.stats.totalPaymentRequests)),
        kpi('Pending Review', String(this.stats.pendingPayments), 'text-[#FCD34D]'),
        kpi('Approved Payments', String(this.stats.approvedPayments), 'text-[#6EE7B7]'),
        kpi('Rejected Payments', String(this.stats.rejectedPayments), 'text-[#FCA5A5]'),
        kpi('Total PREMIUM Revenue', `${((this.stats as { totalPremiumRevenueUsdt?: number }).totalPremiumRevenueUsdt ?? this.stats.totalAdFreeRevenueUsdt).toFixed(2)} USDT`, 'text-[#F0D98A]'),
      );
      wrap.appendChild(kGrid);

      const revCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-5');
      revCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white mb-3', 'Historique des revenus confirmés'));
      if (this.stats.revenueHistory.length === 0) {
        revCard.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucun paiement USDT confirmé pour le moment.'));
      } else {
        const list = el('div', 'space-y-2 text-xs font-mono');
        for (const r of this.stats.revenueHistory) {
          const row = el('div', 'flex flex-wrap items-center justify-between gap-2 py-2 border-b border-white/[0.06]');
          row.append(
            el('span', 'text-[#CBD5E1]', `${r.dateUtc} · ${r.userEmail}`),
            el('span', 'text-[#F0D98A] font-semibold', `+${r.amountUsdt.toFixed(2)} USDT (${r.network})`),
          );
          list.appendChild(row);
        }
        revCard.appendChild(list);
      }
      wrap.appendChild(revCard);
    } else if (this.subTab === 'users') {
      const searchRow = el('div', 'flex gap-2');
      const sInput = document.createElement('input');
      sInput.type = 'search';
      sInput.value = this.search;
      sInput.placeholder = 'Rechercher par email ou nom…';
      sInput.className = 'flex-1 px-3 py-2 rounded-lg bg-[#0D1119] border border-white/[0.12] text-xs text-white';
      const sBtn = el('button', 'px-4 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-bold cursor-pointer', 'Rechercher');
      sBtn.type = 'button';
      sBtn.addEventListener('click', async () => {
        this.search = sInput.value.trim();
        await this.refreshData();
        this.render();
      });
      searchRow.append(sInput, sBtn);
      wrap.appendChild(searchRow);

      const list = el('div', 'space-y-3');
      for (const entry of this.users) {
        const u = entry.user;
        const s = entry.subscription;
        const isAdFree = Boolean(s.isAdFreeLifetime);
        const isLegacyActive = s.legacyStatus === 'ACTIVE' && !isAdFree;
        const card = el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-4 space-y-3');
        const top = el('div', 'flex flex-wrap items-center justify-between gap-2');
        const isPremium = Boolean(s.isPremiumActive);
        const left = el('div', 'text-xs');
        left.append(
          el('div', 'font-bold text-white', `${u.fullName} (${u.email}) — ${u.role}`),
          el(
            'div',
            'font-mono text-[#94A3B8] mt-0.5',
            `Account: ${u.accountStatus} · Status: ${
              isAdFree
                ? 'ACTIVE (LEGACY)'
                : isPremium
                  ? `PREMIUM (${s.daysRemaining}d left)`
                  : s.status === 'EXPIRED'
                    ? 'EXPIRED'
                    : 'UNSUBSCRIBED'
            }${s.expiresAtUtc ? ` · Expires: ${s.expiresAtUtc.slice(0, 10)}` : ''}`,
          ),
        );
        top.append(
          left,
          el(
            'span',
            `px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
              isPremium
                ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
                : s.status === 'EXPIRED'
                  ? 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]'
                  : 'border-white/[0.14] bg-white/[0.04] text-[#CBD5E1]'
            }`,
            isAdFree ? 'LEGACY ACTIVE' : isPremium ? 'PREMIUM ACTIVE' : s.status === 'EXPIRED' ? 'EXPIRED' : 'UNSUBSCRIBED',
          ),
        );
        card.appendChild(top);

        const actions = el('div', 'flex flex-wrap items-center gap-2 text-[11px]');
        const actBtn = (label: string, cls: string, fn: () => Promise<void>) => {
          const b = el('button', `px-2.5 py-1.5 rounded border font-semibold cursor-pointer ${cls}`, label);
          b.type = 'button';
          b.addEventListener('click', async () => {
            await fn();
            await this.refreshData();
            this.render();
          });
          return b;
        };

        const noteInput = document.createElement('input');
        noteInput.type = 'text';
        noteInput.placeholder = 'Admin note…';
        noteInput.value = s.adminNote;
        noteInput.className = 'flex-1 min-w-[140px] px-2 py-1 rounded bg-[#06080D] border border-white/[0.14] text-xs text-white';

        if (!isPremium) {
          actions.appendChild(
            actBtn('Grant 30-Day PREMIUM', 'border-[#10B981]/50 bg-[#10B981]/10 text-[#6EE7B7]', async () => {
              await saasApi.updateAdminSubscription(u.id, {
                action: 'GRANT_AD_FREE',
                days: 30,
                note: noteInput.value || '30-day PREMIUM granted manually by admin',
              });
              this.message = { kind: 'ok', text: `30-day PREMIUM granted to ${u.email}.` };
            }),
          );
        } else {
          actions.appendChild(
            actBtn('Revoke PREMIUM', 'border-[#F59E0B]/50 text-[#FCD34D]', async () => {
              await saasApi.updateAdminSubscription(u.id, {
                action: 'REVOKE_AD_FREE',
                note: noteInput.value || 'Revoked by admin',
              });
              this.message = { kind: 'ok', text: `PREMIUM revoked for ${u.email}.` };
            }),
          );
        }

        actions.append(
          actBtn(
            u.accountStatus === 'ACTIVE' ? 'Suspendre compte' : 'Réactiver compte',
            'border-[#EF4444]/40 text-[#FCA5A5]',
            async () => {
              await saasApi.setAdminUserStatus(u.id, u.accountStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE');
              this.message = { kind: 'ok', text: `Statut du compte ${u.email} modifié.` };
            },
          ),
          noteInput,
        );
        card.appendChild(actions);
        list.appendChild(card);
      }
      wrap.appendChild(list);

      // Permanent Cloud Client Directory (Firestore)
      const cloudBox = el('section', 'mt-5 rounded-xl border border-[#10B981]/30 bg-[#0D1119] p-4 space-y-3');
      cloudBox.append(
        el(
          'div',
          'flex flex-wrap items-center justify-between gap-2',
        ),
      );
      const cHead = cloudBox.lastChild as HTMLElement;
      cHead.append(
        el('h3', 'text-xs font-extrabold uppercase tracking-wider text-[#6EE7B7]', `Clients enregistrés définitivement (Firebase Cloud) — ${this.cloudClients.length}`),
        el('span', 'text-[10px] font-mono text-[#94A3B8]', 'Conservés même après redémarrage serveur'),
      );
      if (this.cloudClients.length === 0) {
        cloudBox.appendChild(
          el(
            'p',
            'text-xs text-[#94A3B8]',
            isFirebaseAdminSignedIn()
              ? 'Aucun client Google enregistré dans Firestore pour le moment.'
              : 'Connectez Google Cloud en haut de cette page pour afficher le registre permanent des clients.',
          ),
        );
      } else {
        const sc = el('div', 'w-full overflow-x-auto');
        const tbl = el('table', 'w-full text-left text-xs border-collapse');
        const thead = el('thead', '');
        const hr = el('tr', 'border-b border-white/[0.08] text-[10px] uppercase tracking-wider text-[#94A3B8]');
        ['Nom', 'Email', 'Connexions', 'Inscrit le', 'Dernière connexion'].forEach((lbl) => {
          hr.appendChild(el('th', 'py-2 pr-3 font-bold', lbl));
        });
        thead.appendChild(hr);
        const tbody = el('tbody', '');
        for (const cc of this.cloudClients) {
          const tr = el('tr', 'border-b border-white/[0.05]');
          tr.append(
            el('td', 'py-2 pr-3 font-semibold text-white whitespace-nowrap', cc.fullName),
            el('td', 'py-2 pr-3 font-mono text-[#CBD5E1] whitespace-nowrap', cc.email),
            el('td', 'py-2 pr-3 font-mono text-[#6EE7B7] font-bold whitespace-nowrap', String(cc.loginCount)),
            el('td', 'py-2 pr-3 font-mono text-[#94A3B8] whitespace-nowrap', cc.createdAtIso ? cc.createdAtIso.replace('T', ' ').slice(0, 16) : '—'),
            el('td', 'py-2 font-mono text-[#F0D98A] whitespace-nowrap', cc.lastLoginAtIso ? cc.lastLoginAtIso.replace('T', ' ').slice(0, 16) : '—'),
          );
          tbody.appendChild(tr);
        }
        tbl.append(thead, tbody);
        sc.appendChild(tbl);
        cloudBox.appendChild(sc);
      }
      wrap.appendChild(cloudBox);
    } else if (this.subTab === 'clientAds') {
      const section = el('section', 'rounded-2xl border border-[#D4AF37]/35 bg-[#0D1119] p-5 sm:p-6 space-y-5');
      section.setAttribute('data-manage-client-ads', '1');

      const header = el('div', 'flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.08] pb-4');
      const hLeft = el('div', 'space-y-1');
      hLeft.append(
        el('p', 'text-[10px] font-mono uppercase tracking-[0.18em] text-[#F0D98A]', 'Admin Override Control'),
        el('h2', 'font-[Manrope] text-lg font-extrabold text-white', 'MANAGE CLIENT ADS'),
        el(
          'p',
          'text-xs text-[#94A3B8] leading-relaxed max-w-2xl',
          'Manually disable or restore all AdMob formats (banner, interstitial, rewarded) for any registered client. Does not alter existing legacy paid accounts or the global AdMob master switch.',
        ),
      );
      const disabledCount = this.clientAds.filter((c) => c.adStatus === 'ADS_DISABLED').length;
      header.append(
        hLeft,
        el(
          'span',
          'px-3 py-1 rounded-full text-[11px] font-mono font-bold border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A] whitespace-nowrap',
          `${disabledCount} / ${this.clientAds.length} ADS DISABLED`,
        ),
      );
      section.appendChild(header);

      // Search bar
      const searchForm = document.createElement('form');
      searchForm.className = 'flex flex-wrap gap-2';
      const sInput = document.createElement('input');
      sInput.type = 'search';
      sInput.value = this.clientAdsSearch;
      sInput.placeholder = 'Search client by username or email…';
      sInput.className = 'flex-1 min-w-[220px] px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs text-white focus:border-[#D4AF37]/60 focus:outline-none';
      const sBtn = el('button', 'px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer whitespace-nowrap', 'SEARCH');
      sBtn.type = 'submit';
      searchForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        this.clientAdsSearch = sInput.value.trim();
        await this.refreshData();
        this.render();
      });
      searchForm.append(sInput, sBtn);
      section.appendChild(searchForm);

      // Selected client action bar
      const selected = this.clientAds.find((c) => c.userId === this.selectedClientAdsUserId) ?? null;
      const actionPanel = el('div', 'rounded-xl border border-[#D4AF37]/30 bg-[#06080D] p-4 flex flex-wrap items-center justify-between gap-4');
      const selInfo = el('div', 'space-y-1 min-w-[220px]');
      if (selected) {
        selInfo.append(
          el('div', 'text-[10px] font-mono uppercase tracking-[0.16em] text-[#94A3B8]', 'Selected Client Account'),
          el('div', 'text-sm font-extrabold text-white', `${selected.username} · ${selected.email}`),
          el(
            'div',
            'text-[11px] font-mono text-[#CBD5E1]',
            `Status: ${selected.adStatus === 'ADS_DISABLED' ? 'ADS DISABLED' : 'ADS ACTIVE'}${selected.adminAdsDisabled ? ' (Admin override)' : ''}${selected.isAdFreeLifetime ? ' · Legacy paid account' : ''}`,
          ),
        );
      } else {
        selInfo.append(
          el('div', 'text-xs text-[#94A3B8]', 'Select a client account below to manage advertising access.'),
        );
      }

      const btnGroup = el('div', 'flex flex-wrap gap-2.5');
      const disableBtn = el(
        'button',
        'px-4 py-2.5 rounded-lg border border-[#EF4444]/55 bg-[#EF4444]/15 text-[#FCA5A5] text-xs font-extrabold tracking-wide hover:bg-[#EF4444]/25 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap',
        'DISABLE ADS',
      );
      disableBtn.type = 'button';
      disableBtn.setAttribute('data-btn-disable-ads', '1');
      disableBtn.disabled = !selected || this.clientAdsBusy || selected.adminAdsDisabled;
      disableBtn.addEventListener('click', async () => {
        if (!selected || this.clientAdsBusy) return;
        this.clientAdsBusy = true;
        this.render();
        try {
          await saasApi.disableClientAds(selected.userId);
          this.message = { kind: 'ok', text: `ADS DISABLED for ${selected.username} (${selected.email}).` };
          await this.refreshData();
        } catch (err) {
          this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Failed to disable ads.' };
        } finally {
          this.clientAdsBusy = false;
          this.render();
        }
      });

      const restoreBtn = el(
        'button',
        'px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold tracking-wide hover:bg-[#E5C65C] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap',
        'RESTORE ADS',
      );
      restoreBtn.type = 'button';
      restoreBtn.setAttribute('data-btn-restore-ads', '1');
      restoreBtn.disabled = !selected || this.clientAdsBusy || !selected.adminAdsDisabled;
      restoreBtn.addEventListener('click', async () => {
        if (!selected || this.clientAdsBusy) return;
        this.clientAdsBusy = true;
        this.render();
        try {
          await saasApi.restoreClientAds(selected.userId);
          this.message = {
            kind: 'ok',
            text: selected.isAdFreeLifetime
              ? `Manual override cleared for ${selected.email}. Note: legacy paid account remains preserved.`
              : `ADS RESTORED for ${selected.username} (${selected.email}).`,
          };
          await this.refreshData();
        } catch (err) {
          this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Failed to restore ads.' };
        } finally {
          this.clientAdsBusy = false;
          this.render();
        }
      });

      btnGroup.append(disableBtn, restoreBtn);
      actionPanel.append(selInfo, btnGroup);
      section.appendChild(actionPanel);

      // Clients table/list
      if (this.clientAds.length === 0) {
        section.appendChild(
          el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D]/70 p-6 text-center text-xs text-[#94A3B8]', 'No registered clients match this search.'),
        );
      } else {
        const tableWrap = el('div', 'overflow-x-auto rounded-xl border border-white/[0.08] bg-[#06080D]');
        const table = document.createElement('table');
        table.className = 'w-full text-left border-collapse text-xs';
        const thead = document.createElement('thead');
        const headRow = el('tr', 'border-b border-white/[0.08] text-[10px] font-mono uppercase tracking-[0.14em] text-[#94A3B8] bg-[#0D1119]');
        for (const col of ['Username', 'Email', 'Ad Status', 'Last Modified', 'Modified By']) {
          headRow.appendChild(el('th', 'px-4 py-3 whitespace-nowrap', col));
        }
        thead.appendChild(headRow);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        for (const c of this.clientAds) {
          const isSelected = c.userId === this.selectedClientAdsUserId;
          const tr = el(
            'tr',
            `border-b border-white/[0.06] cursor-pointer transition ${
              isSelected ? 'bg-[#D4AF37]/12' : 'hover:bg-white/[0.03]'
            }`,
          );
          tr.setAttribute('data-client-ads-row', c.userId);
          tr.addEventListener('click', () => {
            this.selectedClientAdsUserId = c.userId;
            this.render();
          });

          const userCell = el('td', 'px-4 py-3 font-bold text-white whitespace-nowrap', c.username);
          const emailCell = el('td', 'px-4 py-3 font-mono text-[#CBD5E1] whitespace-nowrap', c.email);
          const statusCell = el('td', 'px-4 py-3 whitespace-nowrap');
          const statusLabel = c.adStatus === 'ADS_DISABLED' ? 'ADS DISABLED' : 'ADS ACTIVE';
          const statusCls =
            c.adStatus === 'ADS_DISABLED'
              ? 'border-[#10B981]/45 bg-[#10B981]/12 text-[#6EE7B7]'
              : 'border-[#F59E0B]/45 bg-[#F59E0B]/12 text-[#FCD34D]';
          statusCell.appendChild(
            el('span', `inline-block px-2.5 py-0.5 rounded-full border font-mono text-[10px] font-bold ${statusCls}`, statusLabel),
          );
          if (c.adminAdsDisabled) {
            statusCell.appendChild(el('span', 'ms-2 text-[10px] font-mono text-[#F0D98A]', 'Manual'));
          } else if (c.isAdFreeLifetime) {
            statusCell.appendChild(el('span', 'ms-2 text-[10px] font-mono text-[#94A3B8]', 'Legacy Lifetime'));
          }

          const dateText = c.lastModifiedUtc ? c.lastModifiedUtc.replace('T', ' ').slice(0, 19) + ' UTC' : '—';
          const dateCell = el('td', 'px-4 py-3 font-mono text-[#94A3B8] whitespace-nowrap', dateText);
          const modByCell = el('td', 'px-4 py-3 font-mono text-[#94A3B8] whitespace-nowrap', c.modifiedByEmail ?? '—');

          tr.append(userCell, emailCell, statusCell, dateCell, modByCell);
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        section.appendChild(tableWrap);
      }

      wrap.appendChild(section);
    } else if (this.subTab === 'clientGold') {
      const section = el('section', 'space-y-5');

      // 1. Header + Unlimited Admin Balance Banner
      const hero = el(
        'div',
        'rounded-2xl border border-[#D4AF37]/40 bg-gradient-to-br from-[#1A1408] via-[#0D1119] to-[#06080D] p-5 flex flex-wrap items-center justify-between gap-4',
      );
      const heroLeft = el('div', 'space-y-1');
      heroLeft.append(
        el('p', 'text-[10px] font-mono uppercase tracking-[0.2em] text-[#F0D98A]', 'ADMIN GOLD WALLET'),
        el('h2', 'font-[Manrope] text-lg font-extrabold text-white', 'CLIENT GOLD MANAGEMENT'),
        el(
          'p',
          'text-xs text-[#94A3B8] max-w-2xl leading-relaxed',
          'Generate and send unlimited GOLD coins to any registered client, or deduct coins manually. Admin-granted coins never count toward the 10/day rewarded-ad cap and never require ads or payments.',
        ),
      );
      const heroBadge = el(
        'div',
        'rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 px-4 py-2.5 text-right shrink-0',
      );
      heroBadge.append(
        el('div', 'text-[10px] font-mono uppercase tracking-wider text-[#6EE7B7]', 'ADMIN BALANCE'),
        el('div', 'font-[Manrope] text-xl font-black text-white', '∞ UNLIMITED GOLD'),
      );
      hero.append(heroLeft, heroBadge);
      section.appendChild(hero);

      // Summary KPI row
      if (this.goldSummary) {
        const kRow = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
        const mkGoldKpi = (lbl: string, val: string, cls: string) => {
          const card = el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-3.5');
          card.append(
            el('div', 'text-[11px] text-[#94A3B8]', lbl),
            el('div', `font-[Manrope] text-xl font-extrabold tabular-nums mt-1 ${cls}`, val),
          );
          return card;
        };
        kRow.append(
          mkGoldKpi('Client GOLD Balances', String(this.goldSummary.totalClientGoldBalance), 'text-[#F0D98A]'),
          mkGoldKpi('Total Admin Granted', `+${this.goldSummary.totalAdminGranted}`, 'text-[#6EE7B7]'),
          mkGoldKpi('Total Admin Deducted', `-${this.goldSummary.totalAdminDeducted}`, 'text-[#FCA5A5]'),
          mkGoldKpi('Rewarded Ads Credited', String(this.goldSummary.totalRewardedAds), 'text-white'),
        );
        section.appendChild(kRow);
      }

      // 2. Client search & selection + Send/Deduct controls
      const mgmtCard = el('div', 'rounded-xl border border-[#D4AF37]/25 bg-[#0D1119] p-5 space-y-4');
      const searchForm = document.createElement('form');
      searchForm.className = 'flex flex-wrap gap-2';
      const sInput = document.createElement('input');
      sInput.type = 'search';
      sInput.value = this.clientGoldSearch;
      sInput.placeholder = 'Search client by username or email...';
      sInput.className =
        'flex-1 min-w-[220px] px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.12] text-sm text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#D4AF37]/60';
      const sBtn = el(
        'button',
        'px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer hover:bg-[#F0D98A] transition',
        'SEARCH',
      );
      sBtn.type = 'submit';
      searchForm.append(sInput, sBtn);
      searchForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        this.clientGoldSearch = sInput.value.trim();
        await this.refreshData();
        this.render();
      });
      mgmtCard.appendChild(searchForm);

      const selected = this.clientGold.find((c) => c.userId === this.selectedClientGoldUserId) ?? null;
      const actionPanel = el(
        'div',
        'rounded-xl border border-white/[0.08] bg-[#06080D] p-4 space-y-4',
      );

      if (!selected) {
        actionPanel.appendChild(
          el('p', 'text-xs text-[#94A3B8]', 'Select a registered client account below to send or deduct GOLD coins.'),
        );
      } else {
        const selHeader = el('div', 'flex flex-wrap items-center justify-between gap-3');
        const selMeta = el('div', 'space-y-0.5 min-w-0');
        selMeta.append(
          el('div', 'text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]', 'Selected Client'),
          el('div', 'text-sm font-bold text-white truncate', `${selected.username} · ${selected.email}`),
          el(
            'div',
            'text-[11px] text-[#94A3B8]',
            `Daily Free: ${selected.dailyFreeAvailable}/${selected.dailyFreeLimit} · Rewarded Ads Today: ${selected.dailyRewardsEarned}/${selected.dailyRewardsLimit}${selected.isAdFreeLifetime ? ' · LEGACY PAID' : ''}`,
          ),
        );
        const balBadge = el(
          'div',
          'rounded-xl border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-4 py-2 text-right shrink-0',
        );
        balBadge.append(
          el('div', 'text-[10px] font-mono uppercase tracking-wider text-[#F0D98A]', 'CURRENT GOLD BALANCE'),
          el('div', 'font-[Manrope] text-2xl font-black tabular-nums text-white', `${selected.bonusBalance} GOLD`),
        );
        selHeader.append(selMeta, balBadge);
        actionPanel.appendChild(selHeader);

        const inputsRow = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
        const qtyWrap = el('div', 'space-y-1');
        qtyWrap.appendChild(el('label', 'text-[11px] font-semibold text-[#CBD5E1]', 'Quantity (GOLD coins)'));
        const qtyInput = document.createElement('input');
        qtyInput.type = 'number';
        qtyInput.min = '1';
        qtyInput.step = '1';
        qtyInput.value = '10';
        qtyInput.placeholder = 'e.g. 50';
        qtyInput.className =
          'w-full px-3.5 py-2.5 rounded-lg bg-[#0D1119] border border-white/[0.12] text-sm font-bold tabular-nums text-white focus:outline-none focus:border-[#D4AF37]/60';
        qtyWrap.appendChild(qtyInput);

        const descWrap = el('div', 'space-y-1 md:col-span-2');
        descWrap.appendChild(el('label', 'text-[11px] font-semibold text-[#CBD5E1]', 'Transaction description (optional)'));
        const descInput = document.createElement('input');
        descInput.type = 'text';
        descInput.maxLength = 240;
        descInput.placeholder = 'e.g. VIP welcome bonus / Manual correction';
        descInput.className =
          'w-full px-3.5 py-2.5 rounded-lg bg-[#0D1119] border border-white/[0.12] text-sm text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#D4AF37]/60';
        descWrap.appendChild(descInput);
        inputsRow.append(qtyWrap, descWrap);
        actionPanel.appendChild(inputsRow);

        const btnRow = el('div', 'flex flex-wrap gap-2.5');
        const makeIdempotencyKey = () =>
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `gold-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

        const runMutation = async (mode: 'ADD' | 'DEDUCT') => {
          if (this.clientGoldBusy) return;
          const amount = Number(qtyInput.value);
          if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
            this.message = { kind: 'err', text: 'Please enter a valid positive whole number of GOLD coins.' };
            this.render();
            return;
          }
          if (mode === 'DEDUCT' && amount > selected.bonusBalance) {
            this.message = {
              kind: 'err',
              text: `Cannot deduct ${amount} GOLD coins. Client only has ${selected.bonusBalance} bonus GOLD coin(s).`,
            };
            this.render();
            return;
          }
          this.clientGoldBusy = true;
          sendBtn.disabled = true;
          deductBtn.disabled = true;
          try {
            const payload = {
              amount,
              description: descInput.value.trim(),
              idempotencyKey: makeIdempotencyKey(),
            };
            const res =
              mode === 'ADD'
                ? await saasApi.sendClientGold(selected.userId, payload)
                : await saasApi.deductClientGold(selected.userId, payload);
            this.message = {
              kind: 'ok',
              text: res.duplicate
                ? `Duplicate request ignored safely. Current balance: ${res.client.bonusBalance} GOLD.`
                : mode === 'ADD'
                  ? `Sent +${amount} GOLD coins to ${selected.email}. New balance: ${res.client.bonusBalance} GOLD.`
                  : `Deducted -${amount} GOLD coins from ${selected.email}. New balance: ${res.client.bonusBalance} GOLD.`,
            };
            await this.refreshData();
          } catch (err) {
            this.message = {
              kind: 'err',
              text: err instanceof Error ? err.message : 'Unable to update client GOLD balance.',
            };
          } finally {
            this.clientGoldBusy = false;
            this.render();
          }
        };

        const sendBtn = el(
          'button',
          'px-5 py-2.5 rounded-lg bg-gradient-to-r from-[#C89D24] via-[#F0D98A] to-[#C89D24] text-[#06080D] text-xs font-black tracking-wide hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer',
          'SEND GOLD COINS',
        );
        sendBtn.type = 'button';
        sendBtn.disabled = this.clientGoldBusy;
        sendBtn.addEventListener('click', () => void runMutation('ADD'));

        const deductBtn = el(
          'button',
          'px-5 py-2.5 rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/10 text-[#FCA5A5] text-xs font-extrabold tracking-wide hover:bg-[#EF4444]/20 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer',
          'DEDUCT GOLD COINS',
        );
        deductBtn.type = 'button';
        deductBtn.disabled = this.clientGoldBusy || selected.bonusBalance <= 0;
        deductBtn.addEventListener('click', () => void runMutation('DEDUCT'));

        btnRow.append(sendBtn, deductBtn);
        actionPanel.appendChild(btnRow);
      }
      mgmtCard.appendChild(actionPanel);

      // Registered clients table
      if (this.clientGold.length === 0) {
        mgmtCard.appendChild(
          el('p', 'text-xs text-[#94A3B8] py-4 text-center', 'No registered client accounts match this search.'),
        );
      } else {
        const tableWrap = el('div', 'overflow-x-auto rounded-xl border border-white/[0.08]');
        const table = el('table', 'w-full text-left border-collapse text-xs');
        const thead = el('thead', 'bg-[#06080D] text-[#94A3B8] uppercase text-[10px] tracking-wider');
        const hr = el('tr');
        for (const h of ['Username', 'Email', 'GOLD Balance', 'Daily Free', 'Ads Today', 'Last Modified', 'Modified By']) {
          hr.appendChild(el('th', 'px-4 py-3 font-semibold whitespace-nowrap', h));
        }
        thead.appendChild(hr);
        table.appendChild(thead);

        const tbody = el('tbody', 'divide-y divide-white/[0.06] bg-[#0D1119]');
        for (const c of this.clientGold) {
          const isSel = c.userId === this.selectedClientGoldUserId;
          const tr = el(
            'tr',
            `cursor-pointer transition ${isSel ? 'bg-[#D4AF37]/12' : 'hover:bg-white/[0.03]'}`,
          );
          tr.addEventListener('click', () => {
            this.selectedClientGoldUserId = c.userId;
            this.render();
          });

          const dateText = c.lastModifiedUtc ? c.lastModifiedUtc.replace('T', ' ').slice(0, 19) + ' UTC' : '—';
          tr.append(
            el('td', 'px-4 py-3 font-semibold text-white whitespace-nowrap', c.username),
            el('td', 'px-4 py-3 font-mono text-[#CBD5E1] whitespace-nowrap', c.email),
            el('td', 'px-4 py-3 font-mono font-extrabold text-[#F0D98A] tabular-nums whitespace-nowrap', `${c.bonusBalance} GOLD`),
            el('td', 'px-4 py-3 font-mono text-[#94A3B8] tabular-nums whitespace-nowrap', `${c.dailyFreeAvailable}/${c.dailyFreeLimit}`),
            el('td', 'px-4 py-3 font-mono text-[#94A3B8] tabular-nums whitespace-nowrap', `${c.dailyRewardsEarned}/${c.dailyRewardsLimit}`),
            el('td', 'px-4 py-3 font-mono text-[#94A3B8] whitespace-nowrap', dateText),
            el('td', 'px-4 py-3 font-mono text-[#94A3B8] whitespace-nowrap', c.modifiedByEmail ?? '—'),
          );
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        mgmtCard.appendChild(tableWrap);
      }
      section.appendChild(mgmtCard);

      // 3. GOLD Coin Transaction History Ledger
      const histCard = el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-5 space-y-4');
      const histHead = el('div', 'flex flex-wrap items-center justify-between gap-3');
      histHead.append(
        el('h3', 'font-[Manrope] text-sm font-extrabold text-white', 'GOLD COIN TRANSACTION HISTORY'),
      );
      const filterRow = el('form', 'flex flex-wrap items-center gap-2');
      const typeSelect = document.createElement('select');
      typeSelect.className =
        'px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white focus:outline-none focus:border-[#D4AF37]/60';
      for (const opt of [
        { value: '', label: 'ALL TYPES' },
        { value: 'ADMIN_BONUS', label: 'ADMIN BONUS' },
        { value: 'ADMIN_DEDUCTION', label: 'ADMIN DEDUCTION' },
        { value: 'REWARDED_AD', label: 'REWARDED AD' },
      ]) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        if (this.goldTxTypeFilter === opt.value) o.selected = true;
        typeSelect.appendChild(o);
      }
      typeSelect.addEventListener('change', async () => {
        this.goldTxTypeFilter = typeSelect.value as GoldTransactionType | '';
        await this.refreshData();
        this.render();
      });

      const txSearchIn = document.createElement('input');
      txSearchIn.type = 'search';
      txSearchIn.value = this.goldTxSearch;
      txSearchIn.placeholder = 'Filter by client, admin, or note...';
      txSearchIn.className =
        'px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#D4AF37]/60';
      const txFilterBtn = el(
        'button',
        'px-3 py-2 rounded-lg border border-[#D4AF37]/40 text-[#F0D98A] text-xs font-bold cursor-pointer hover:bg-[#D4AF37]/10',
        'FILTER',
      );
      txFilterBtn.type = 'submit';
      filterRow.append(typeSelect, txSearchIn, txFilterBtn);
      filterRow.addEventListener('submit', async (e) => {
        e.preventDefault();
        this.goldTxSearch = txSearchIn.value.trim();
        await this.refreshData();
        this.render();
      });
      histHead.appendChild(filterRow);
      histCard.appendChild(histHead);

      if (this.goldTransactions.length === 0) {
        histCard.appendChild(
          el('p', 'text-xs text-[#94A3B8] py-4 text-center', 'No GOLD coin transactions recorded yet.'),
        );
      } else {
        const tWrap = el('div', 'overflow-x-auto rounded-xl border border-white/[0.08]');
        const t = el('table', 'w-full text-left border-collapse text-xs');
        const th = el('thead', 'bg-[#06080D] text-[#94A3B8] uppercase text-[10px] tracking-wider');
        const trH = el('tr');
        for (const h of ['Date / Time (UTC)', 'Client', 'Type', 'Coins', 'Balance After', 'Admin / Source', 'Description']) {
          trH.appendChild(el('th', 'px-4 py-3 font-semibold whitespace-nowrap', h));
        }
        th.appendChild(trH);
        t.appendChild(th);

        const tb = el('tbody', 'divide-y divide-white/[0.06] bg-[#0D1119]');
        for (const tx of this.goldTransactions) {
          const tr = el('tr');
          const typeLabel =
            tx.type === 'ADMIN_BONUS'
              ? 'ADMIN BONUS'
              : tx.type === 'ADMIN_DEDUCTION'
                ? 'ADMIN DEDUCTION'
                : 'REWARDED AD';
          const badgeCls =
            tx.type === 'ADMIN_BONUS'
              ? 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]'
              : tx.type === 'ADMIN_DEDUCTION'
                ? 'border-[#EF4444]/40 bg-[#EF4444]/12 text-[#FCA5A5]'
                : 'border-[#D4AF37]/40 bg-[#D4AF37]/12 text-[#F0D98A]';
          const amountText = tx.amount > 0 ? `+${tx.amount} GOLD` : `${tx.amount} GOLD`;
          const amountCls = tx.amount > 0 ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]';

          const clientCell = el('td', 'px-4 py-3 whitespace-nowrap');
          clientCell.append(
            el('div', 'font-semibold text-white', tx.username),
            el('div', 'font-mono text-[10px] text-[#94A3B8]', tx.email),
          );

          const typeCell = el('td', 'px-4 py-3 whitespace-nowrap');
          typeCell.appendChild(el('span', `px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold ${badgeCls}`, typeLabel));

          tr.append(
            el('td', 'px-4 py-3 font-mono text-[#94A3B8] whitespace-nowrap', tx.createdAtUtc.replace('T', ' ').slice(0, 19)),
            clientCell,
            typeCell,
            el('td', `px-4 py-3 font-mono font-extrabold tabular-nums whitespace-nowrap ${amountCls}`, amountText),
            el('td', 'px-4 py-3 font-mono text-[#F0D98A] tabular-nums whitespace-nowrap', `${tx.balanceAfter} GOLD`),
            el('td', 'px-4 py-3 font-mono text-[#94A3B8] whitespace-nowrap', tx.adminEmail ?? 'Google AdMob SSV'),
            el('td', 'px-4 py-3 text-[#CBD5E1] min-w-[180px]', tx.description),
          );
          tb.appendChild(tr);
        }
        t.appendChild(tb);
        tWrap.appendChild(t);
        histCard.appendChild(tWrap);
      }
      section.appendChild(histCard);

      wrap.appendChild(section);
    } else if (this.subTab === 'clientQuotas') {
      const section = el('section', 'space-y-5');

      const hero = el(
        'div',
        'rounded-2xl border border-[#D4AF37]/40 bg-gradient-to-br from-[#1A1408] via-[#0D1119] to-[#06080D] p-5 flex flex-wrap items-center justify-between gap-4',
      );
      const heroLeft = el('div', 'space-y-1');
      heroLeft.append(
        el('p', 'text-[10px] font-mono uppercase tracking-[0.2em] text-[#F0D98A]', 'RESET 00:00 AFRICA/ALGIERS'),
        el('h2', 'font-[Manrope] text-lg font-extrabold text-white', 'DAILY ATTEMPTS & QUOTAS'),
        el(
          'p',
          'text-xs text-[#94A3B8] max-w-2xl leading-relaxed',
          'Every registered client gets 10 free attempts/day (auto-reset 00:00 Algeria time) plus up to 10 bonus attempts/day from rewarded ads. GOLD coins remain completely separate from signal attempts.',
        ),
      );
      const heroBadge = el(
        'div',
        'rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 px-4 py-2.5 text-right shrink-0',
      );
      heroBadge.append(
        el('div', 'text-[10px] font-mono uppercase tracking-wider text-[#6EE7B7]', 'ADMIN ACCESS'),
        el('div', 'font-[Manrope] text-xl font-black text-white', '∞ UNLIMITED'),
      );
      hero.append(heroLeft, heroBadge);
      section.appendChild(hero);

      const card = el('div', 'rounded-xl border border-[#D4AF37]/25 bg-[#0D1119] p-5 space-y-4');
      const searchForm = document.createElement('form');
      searchForm.className = 'flex flex-wrap gap-2';
      const sInput = document.createElement('input');
      sInput.type = 'search';
      sInput.value = this.clientQuotasSearch;
      sInput.placeholder = 'Search client by username or email...';
      sInput.className =
        'flex-1 min-w-[220px] px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.12] text-sm text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#D4AF37]/60';
      const sBtn = el(
        'button',
        'px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer hover:bg-[#F0D98A] transition',
        'SEARCH',
      );
      sBtn.type = 'submit';
      searchForm.append(sInput, sBtn);
      searchForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        this.clientQuotasSearch = sInput.value.trim();
        await this.refreshData();
        this.render();
      });
      card.appendChild(searchForm);

      const selected = this.clientQuotas.find((c) => c.userId === this.selectedClientQuotaUserId) ?? null;
      const actionPanel = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-4 space-y-4');

      if (!selected) {
        actionPanel.appendChild(
          el('p', 'text-xs text-[#94A3B8]', 'Select a registered client below to manage daily attempts, bonuses, or unlimited access.'),
        );
      } else {
        const selTop = el('div', 'flex flex-wrap items-center justify-between gap-3');
        const selInfo = el('div', 'space-y-0.5 min-w-0');
        selInfo.append(
          el('div', 'text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]', 'Selected Client'),
          el('div', 'text-sm font-bold text-white truncate', `${selected.username} · ${selected.email}`),
          el(
            'div',
            'text-[11px] font-mono text-[#94A3B8]',
            `Date (Algiers): ${selected.dailyDateAlgiers} · Separate GOLD coins: ${selected.goldCoinBalance}`,
          ),
        );
        const modeBadge = el(
          'span',
          `px-3 py-1.5 rounded-full text-[11px] font-extrabold border shrink-0 ${
            selected.unlimitedGrantedByAdmin
              ? 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]'
              : 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A]'
          }`,
          selected.unlimitedGrantedByAdmin ? '∞ UNLIMITED GRANTED' : 'STANDARD QUOTA',
        );
        selTop.append(selInfo, modeBadge);
        actionPanel.appendChild(selTop);

        const qGrid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
        const mkBox = (label: string, val: string, cls: string) => {
          const b = el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-3');
          b.append(
            el('div', 'text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]', label),
            el('div', `font-[Manrope] text-lg font-black tabular-nums mt-0.5 ${cls}`, val),
          );
          return b;
        };
        qGrid.append(
          mkBox('FREE ATTEMPTS', `${selected.freeRemaining}/${selected.freeLimit}`, selected.freeRemaining > 0 ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'),
          mkBox('BONUS ATTEMPTS', `${selected.bonusAttempts}`, 'text-[#F0D98A]'),
          mkBox('REWARDED ADS TODAY', `${selected.adsUsedToday}/${selected.bonusCapFromAds}`, 'text-white'),
          mkBox('TOTAL REMAINING', selected.unlimitedGrantedByAdmin ? '∞' : `${selected.totalRemaining}`, 'text-[#F0D98A]'),
        );
        actionPanel.appendChild(qGrid);

        const inputsRow = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
        const qtyWrap = el('div', 'space-y-1');
        qtyWrap.appendChild(el('label', 'text-[11px] font-semibold text-[#CBD5E1]', 'Bonus attempts quantity'));
        const qtyInput = document.createElement('input');
        qtyInput.type = 'number';
        qtyInput.min = '1';
        qtyInput.step = '1';
        qtyInput.value = '5';
        qtyInput.className =
          'w-full px-3.5 py-2.5 rounded-lg bg-[#0D1119] border border-white/[0.12] text-sm font-bold tabular-nums text-white focus:outline-none focus:border-[#D4AF37]/60';
        qtyWrap.appendChild(qtyInput);

        const noteWrap = el('div', 'space-y-1 md:col-span-2');
        noteWrap.appendChild(el('label', 'text-[11px] font-semibold text-[#CBD5E1]', 'Admin note (optional)'));
        const noteInput = document.createElement('input');
        noteInput.type = 'text';
        noteInput.maxLength = 200;
        noteInput.placeholder = 'e.g. Support compensation / VIP quota boost';
        noteInput.className =
          'w-full px-3.5 py-2.5 rounded-lg bg-[#0D1119] border border-white/[0.12] text-sm text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#D4AF37]/60';
        noteWrap.appendChild(noteInput);
        inputsRow.append(qtyWrap, noteWrap);
        actionPanel.appendChild(inputsRow);

        const btnRow = el('div', 'flex flex-wrap gap-2.5');
        const runAction = async (fn: () => Promise<void>) => {
          if (this.clientQuotaBusy) return;
          this.clientQuotaBusy = true;
          try {
            await fn();
            await this.refreshData();
          } catch (err) {
            this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Unable to update client quota.' };
          } finally {
            this.clientQuotaBusy = false;
            this.render();
          }
        };

        const addBtn = el(
          'button',
          'px-4 py-2.5 rounded-lg bg-gradient-to-r from-[#C89D24] via-[#F0D98A] to-[#C89D24] text-[#06080D] text-xs font-black hover:brightness-110 disabled:opacity-40 transition cursor-pointer',
          'ADD BONUS ATTEMPTS',
        );
        addBtn.type = 'button';
        addBtn.disabled = this.clientQuotaBusy;
        addBtn.addEventListener('click', () => {
          const amount = Number(qtyInput.value);
          if (!Number.isInteger(amount) || amount <= 0) {
            this.message = { kind: 'err', text: 'Enter a valid positive whole number of attempts.' };
            this.render();
            return;
          }
          void runAction(async () => {
            const res = await saasApi.addClientBonusAttempts(selected.userId, { amount, note: noteInput.value.trim() });
            this.message = { kind: 'ok', text: `Added +${amount} bonus attempt(s) for ${selected.email}. Bonus: ${res.client.bonusAttempts}.` };
          });
        });

        const remBtn = el(
          'button',
          'px-4 py-2.5 rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/10 text-[#FCA5A5] text-xs font-extrabold hover:bg-[#EF4444]/20 disabled:opacity-40 transition cursor-pointer',
          'REMOVE BONUS ATTEMPTS',
        );
        remBtn.type = 'button';
        remBtn.disabled = this.clientQuotaBusy || selected.bonusAttempts <= 0;
        remBtn.addEventListener('click', () => {
          const amount = Number(qtyInput.value);
          if (!Number.isInteger(amount) || amount <= 0) {
            this.message = { kind: 'err', text: 'Enter a valid positive whole number of attempts.' };
            this.render();
            return;
          }
          void runAction(async () => {
            const res = await saasApi.removeClientBonusAttempts(selected.userId, { amount, note: noteInput.value.trim() });
            this.message = { kind: 'ok', text: `Removed -${amount} bonus attempt(s) from ${selected.email}. Bonus: ${res.client.bonusAttempts}.` };
          });
        });

        const resetBtn = el(
          'button',
          'px-4 py-2.5 rounded-lg border border-[#D4AF37]/50 text-[#F0D98A] text-xs font-extrabold hover:bg-[#D4AF37]/10 disabled:opacity-40 transition cursor-pointer',
          'RESET DAILY COUNTER',
        );
        resetBtn.type = 'button';
        resetBtn.disabled = this.clientQuotaBusy;
        resetBtn.addEventListener('click', () => {
          void runAction(async () => {
            await saasApi.resetClientDailyQuota(selected.userId);
            this.message = { kind: 'ok', text: `Daily counter reset to 10/10 free attempts (and 0/10 ads) for ${selected.email}.` };
          });
        });

        const unlimBtn = el(
          'button',
          `px-4 py-2.5 rounded-lg border text-xs font-extrabold disabled:opacity-40 transition cursor-pointer ${
            selected.unlimitedGrantedByAdmin
              ? 'border-[#F59E0B]/50 bg-[#F59E0B]/10 text-[#FCD34D] hover:bg-[#F59E0B]/20'
              : 'border-[#10B981]/50 bg-[#10B981]/12 text-[#6EE7B7] hover:bg-[#10B981]/20'
          }`,
          selected.unlimitedGrantedByAdmin ? 'REVOKE UNLIMITED ACCESS' : 'GRANT UNLIMITED ACCESS',
        );
        unlimBtn.type = 'button';
        unlimBtn.disabled = this.clientQuotaBusy;
        unlimBtn.addEventListener('click', () => {
          const next = !selected.unlimitedGrantedByAdmin;
          void runAction(async () => {
            await saasApi.setClientUnlimitedAccess(selected.userId, next);
            this.message = {
              kind: 'ok',
              text: next
                ? `Granted unlimited signal access to ${selected.email}.`
                : `Restored standard 10/day quota for ${selected.email}.`,
            };
          });
        });

        btnRow.append(addBtn, remBtn, resetBtn, unlimBtn);
        actionPanel.appendChild(btnRow);
      }
      card.appendChild(actionPanel);

      if (this.clientQuotas.length === 0) {
        card.appendChild(el('p', 'text-xs text-[#94A3B8] py-4 text-center', 'No registered client accounts match this search.'));
      } else {
        const tableWrap = el('div', 'overflow-x-auto rounded-xl border border-white/[0.08]');
        const table = el('table', 'w-full text-left border-collapse text-xs');
        const thead = el('thead', 'bg-[#06080D] text-[#94A3B8] uppercase text-[10px] tracking-wider');
        const hr = el('tr');
        for (const h of ['Client', 'Free Attempts', 'Bonus Attempts', 'Ads Used Today', 'Total Left', 'Access Mode', 'GOLD Coins']) {
          hr.appendChild(el('th', 'px-4 py-3 font-semibold whitespace-nowrap', h));
        }
        thead.appendChild(hr);
        table.appendChild(thead);

        const tbody = el('tbody', 'divide-y divide-white/[0.06] bg-[#0D1119]');
        for (const c of this.clientQuotas) {
          const isSel = c.userId === this.selectedClientQuotaUserId;
          const tr = el('tr', `cursor-pointer transition ${isSel ? 'bg-[#D4AF37]/12' : 'hover:bg-white/[0.03]'}`);
          tr.addEventListener('click', () => {
            this.selectedClientQuotaUserId = c.userId;
            this.render();
          });

          const cCell = el('td', 'px-4 py-3 whitespace-nowrap');
          cCell.append(
            el('div', 'font-semibold text-white', c.username),
            el('div', 'font-mono text-[10px] text-[#94A3B8]', c.email),
          );

          const mCell = el('td', 'px-4 py-3 whitespace-nowrap');
          mCell.appendChild(
            el(
              'span',
              `px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold ${
                c.unlimitedGrantedByAdmin
                  ? 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]'
                  : 'border-white/[0.14] bg-white/[0.04] text-[#CBD5E1]'
              }`,
              c.unlimitedGrantedByAdmin ? 'UNLIMITED' : 'STANDARD',
            ),
          );

          tr.append(
            cCell,
            el('td', 'px-4 py-3 font-mono font-bold text-[#6EE7B7] tabular-nums whitespace-nowrap', `${c.freeRemaining}/${c.freeLimit}`),
            el('td', 'px-4 py-3 font-mono font-bold text-[#F0D98A] tabular-nums whitespace-nowrap', `${c.bonusAttempts}`),
            el('td', 'px-4 py-3 font-mono text-white tabular-nums whitespace-nowrap', `${c.adsUsedToday}/${c.bonusCapFromAds}`),
            el('td', 'px-4 py-3 font-mono font-extrabold text-[#F0D98A] tabular-nums whitespace-nowrap', c.unlimitedGrantedByAdmin ? '∞' : `${c.totalRemaining}`),
            mCell,
            el('td', 'px-4 py-3 font-mono text-[#94A3B8] tabular-nums whitespace-nowrap', `${c.goldCoinBalance} GOLD`),
          );
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        card.appendChild(tableWrap);
      }
      section.appendChild(card);

      wrap.appendChild(section);
    } else if (this.subTab === 'payments') {
      wrap.appendChild(this.buildPaymentMasterCard());
      // 1. Manual TXID Proof Validation Queue
      const mprBox = el('section', 'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] p-5 space-y-4');
      const mprHead = el('div', 'flex flex-wrap items-center justify-between gap-2');
      mprHead.append(
        el('h3', 'font-[Manrope] text-sm font-extrabold text-white', 'Demandes de paiement manuel (TXID)'),
        el(
          'span',
          `px-2.5 py-1 rounded-full text-[11px] font-bold border ${
            this.pendingManualCount > 0
              ? 'border-[#F59E0B]/40 bg-[#F59E0B]/12 text-[#FCD34D]'
              : 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
          }`,
          `${this.pendingManualCount} en attente`,
        ),
      );
      mprBox.appendChild(mprHead);

      if (this.manualRequests.length === 0) {
        mprBox.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucune demande manuelle soumise pour le moment.'));
      } else {
        for (const r of this.manualRequests) {
          const isPending = r.status === 'PENDING_VALIDATION';
          const card = el(
            'div',
            `rounded-xl p-4 space-y-3 border text-xs ${
              isPending ? 'bg-[#06080D] border-[#F59E0B]/40' : 'bg-[#06080D]/60 border-white/[0.08]'
            }`,
          );
          const top = el('div', 'flex flex-wrap items-start justify-between gap-2');
          const info = el('div', 'space-y-1 min-w-0');
          info.append(
            el('div', 'font-bold text-white text-sm', `${r.userName} (${r.userEmail})`),
            el('div', 'text-[#F0D98A] font-semibold', `${(r.submittedAmountUsdt ?? r.amountUsdt).toFixed(2)} USDT (required: 25.00 USDT) · ${r.chainName}`),
            el('div', 'font-mono text-[11px] text-[#94A3B8] break-all', `TXID: ${r.txId}`),
          );
          if (r.senderWalletAddress) {
            info.append(el('div', 'font-mono text-[11px] text-[#7DD3FC] break-all', `Sender wallet: ${r.senderWalletAddress}`));
          }
          info.append(el('div', 'font-mono text-[10px] text-[#64748B]', `Submitted: ${r.createdAtUtc}`));
          top.append(
            info,
            el(
              'span',
              `px-2.5 py-1 rounded-full text-[10px] font-bold border whitespace-nowrap ${
                r.status === 'APPROVED'
                  ? 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]'
                  : r.status === 'REJECTED'
                    ? 'border-[#EF4444]/40 bg-[#EF4444]/12 text-[#FCA5A5]'
                    : 'border-[#F59E0B]/40 bg-[#F59E0B]/12 text-[#FCD34D]'
              }`,
              r.status === 'APPROVED' ? 'APPROUVÉ' : r.status === 'REJECTED' ? 'REFUSÉ' : 'EN ATTENTE',
            ),
          );
          card.appendChild(top);

          // Blockchain check status & Explorer button
          const chainBox = el(
            'div',
            `rounded-lg px-3 py-2 text-[11px] border flex flex-wrap items-center justify-between gap-2 ${
              r.chainVerified
                ? 'border-[#10B981]/35 bg-[#10B981]/10 text-[#6EE7B7]'
                : r.chainCheckStatus === 'REJECTED' || r.chainCheckStatus === 'UNDERPAID'
                  ? 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#FCA5A5]'
                  : 'border-white/[0.1] bg-white/[0.03] text-[#CBD5E1]'
            }`,
          );
          chainBox.appendChild(el('span', 'flex-1 min-w-[200px]', `Blockchain : ${r.chainCheckSummary}`));
          const chainLinks = el('div', 'flex flex-wrap gap-2');
          if (r.explorerTxUrl) {
            const exLink = el(
              'a',
              'px-2.5 py-1 rounded border border-[#D4AF37]/40 text-[#F0D98A] font-semibold hover:bg-[#D4AF37]/10 whitespace-nowrap',
              'Explorateur ↗',
            );
            exLink.setAttribute('href', r.explorerTxUrl);
            exLink.setAttribute('target', '_blank');
            exLink.setAttribute('rel', 'noopener noreferrer');
            chainLinks.appendChild(exLink);
          }
          if (isPending) {
            const chkBtn = el(
              'button',
              'px-2.5 py-1 rounded border border-[#38BDF8]/40 text-[#7DD3FC] font-semibold hover:bg-[#38BDF8]/10 cursor-pointer whitespace-nowrap',
              'Vérifier sur la blockchain',
            );
            chkBtn.type = 'button';
            chkBtn.addEventListener('click', async () => {
              chkBtn.disabled = true;
              chkBtn.textContent = 'Vérification…';
              try {
                const res = await saasApi.verifyAdminManualRequestChain(r.id);
                this.message = { kind: res.ok ? 'ok' : 'err', text: res.summary };
                await this.refreshData();
                this.render();
              } catch (err) {
                this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur blockchain.' };
                this.render();
              }
            });
            chainLinks.appendChild(chkBtn);
          }
          chainBox.appendChild(chainLinks);
          card.appendChild(chainBox);

          if (isPending) {
            const reasonIn = document.createElement('input');
            reasonIn.type = 'text';
            reasonIn.placeholder = 'Explication / motif en cas de refus (obligatoire pour refuser)…';
            reasonIn.className = 'w-full px-3 py-2 rounded-lg bg-[#0D1119] border border-white/[0.14] text-xs text-white';

            const canApprove = Boolean(
              r.chainVerified && r.chainCheckStatus === 'CONFIRMED' && (r.chainAmountUsdt ?? 0) >= 25,
            );
            const btnRow = el('div', 'flex flex-wrap gap-2');
            const approveBtn = el(
              'button',
              'px-4 py-2 rounded-lg bg-[#10B981] text-[#06080D] text-xs font-extrabold hover:bg-[#34D399] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
              canApprove
                ? 'Approve & Activate 30-Day PREMIUM (25 USDT)'
                : 'Verify On-Chain (>= 25 USDT) Before Approval',
            );
            approveBtn.type = 'button';
            approveBtn.disabled = !canApprove;
            approveBtn.addEventListener('click', async () => {
              approveBtn.disabled = true;
              try {
                await saasApi.reviewAdminManualRequest(r.id, 'APPROVE', reasonIn.value.trim());
                this.message = {
                  kind: 'ok',
                  text: `Payment approved. CRYPTOSCAN IA SIGNAL TRADING PREMIUM (30 days) activated for ${r.userEmail}.`,
                };
                await this.refreshData();
                this.render();
              } catch (err) {
                this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Approval error.' };
                this.render();
              }
            });

            const rejectBtn = el(
              'button',
              'px-4 py-2 rounded-lg border border-[#EF4444]/50 text-[#FCA5A5] text-xs font-bold hover:bg-[#EF4444]/10 cursor-pointer',
              'Reject Payment',
            );
            rejectBtn.type = 'button';
            rejectBtn.addEventListener('click', async () => {
              const motif = reasonIn.value.trim();
              if (motif.length < 3) {
                this.message = { kind: 'err', text: 'Please enter a rejection reason (minimum 3 characters).' };
                this.render();
                return;
              }
              rejectBtn.disabled = true;
              try {
                await saasApi.reviewAdminManualRequest(r.id, 'REJECT', motif);
                this.message = { kind: 'ok', text: `Payment for ${r.userEmail} rejected and user notified.` };
                await this.refreshData();
                this.render();
              } catch (err) {
                this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Rejection error.' };
                this.render();
              }
            });

            btnRow.append(approveBtn, rejectBtn);
            card.append(reasonIn, btnRow);
          } else {
            const detail =
              r.status === 'APPROVED'
                ? `Approved by ${r.reviewedBy ?? '—'} on ${r.reviewedAtUtc ?? '—'} · PREMIUM expires ${r.subscriptionExpiresAtUtc?.slice(0, 10) ?? 'legacy'}`
                : `Rejected by ${r.reviewedBy ?? '—'} on ${r.reviewedAtUtc ?? '—'} · Reason: ${r.rejectionReason}`;
            card.appendChild(el('p', 'text-[11px] font-mono text-[#94A3B8]', detail));
          }
          mprBox.appendChild(card);
        }
      }
      wrap.appendChild(mprBox);

      // 2. Existing Direct Invoices & On-Chain Verifications
      const box = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-5 space-y-3');
      box.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Factures & Vérifications USDT directes'));
      if (this.payments.invoices.length === 0) {
        box.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucune facture enregistrée.'));
      } else {
        for (const inv of this.payments.invoices) {
          const row = el('div', 'rounded-lg bg-[#06080D] border border-white/[0.06] p-3 flex flex-wrap items-center justify-between gap-3 text-xs');
          const info = el('div', 'space-y-0.5');
          info.append(
            el('div', 'font-bold text-white', `${inv.userEmail ?? inv.userId} — ${inv.expectedAmountUsdt.toFixed(2)} USDT (${inv.network})`),
            el('div', 'font-mono text-[#94A3B8] text-[11px] break-all', `Dest: ${inv.destinationAddress} · Tx: ${inv.submittedTxHash ?? '—'}`),
            el('div', 'text-[11px] text-[#CBD5E1]', `Statut: ${inv.status} · ${inv.createdAtUtc}`),
          );
          row.appendChild(info);
          if (inv.status !== 'CONFIRMED') {
            const btns = el('div', 'flex gap-2');
            const cBtn = el('button', 'px-3 py-1.5 rounded bg-[#10B981] text-[#06080D] text-[11px] font-bold cursor-pointer', 'Confirmer');
            cBtn.type = 'button';
            cBtn.addEventListener('click', async () => {
              await saasApi.reviewAdminPayment(inv.id, 'CONFIRM', 'Confirmé après vérification manuelle.');
              this.message = { kind: 'ok', text: `Facture ${inv.id} confirmée.` };
              await this.refreshData();
              this.render();
            });
            const rBtn = el('button', 'px-3 py-1.5 rounded border border-[#EF4444]/50 text-[#FCA5A5] text-[11px] font-bold cursor-pointer', 'Refuser');
            rBtn.type = 'button';
            rBtn.addEventListener('click', async () => {
              await saasApi.reviewAdminPayment(inv.id, 'REJECT', 'Paiement refusé après contrôle.');
              this.message = { kind: 'ok', text: `Facture ${inv.id} refusée.` };
              await this.refreshData();
              this.render();
            });
            btns.append(cBtn, rBtn);
            row.appendChild(btns);
          }
          box.appendChild(row);
        }
      }
      wrap.appendChild(box);
    } else if (this.subTab === 'wallets') {
      const grid = el('div', 'grid grid-cols-1 lg:grid-cols-3 gap-4');
      for (const w of this.wallets) {
        const card = el('div', 'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] p-5 space-y-3');
        card.append(
          el('h3', 'font-[Manrope] text-base font-extrabold text-white', w.chainName),
          el('p', 'text-[10px] font-mono text-[#64748B] break-all', `Contrat officiel : ${w.tokenContract}`),
        );
        const addrIn = document.createElement('input');
        addrIn.type = 'text';
        addrIn.value = w.address;
        addrIn.placeholder = w.network === 'TRC20' ? 'Adresse TRON (T...)' : 'Adresse 0x...';
        addrIn.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs font-mono text-white';

        const confIn = document.createElement('input');
        confIn.type = 'number';
        confIn.min = '1';
        confIn.max = '200';
        confIn.value = String(w.minConfirmations);
        confIn.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs text-white';

        const enLbl = el('label', 'flex items-center gap-2 text-xs text-[#E2E8F0] cursor-pointer');
        const enCb = document.createElement('input');
        enCb.type = 'checkbox';
        enCb.checked = w.enabled;
        enCb.className = 'accent-[#D4AF37]';
        enLbl.append(enCb, el('span', '', 'Activer ce réseau pour les paiements'));

        const saveBtn = el('button', 'w-full py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer', `Sauvegarder ${w.network}`);
        saveBtn.type = 'button';
        saveBtn.addEventListener('click', async () => {
          try {
            await saasApi.updateAdminWallet(w.network as UsdtNetwork, {
              address: addrIn.value.trim(),
              enabled: enCb.checked,
              minConfirmations: Number.parseInt(confIn.value, 10) || w.minConfirmations,
            });
            await this.refreshData();
            const cloudRes = await this.syncCurrentAdminConfigToCloud();
            this.message = {
              kind: cloudRes.synced ? 'ok' : 'err',
              text: cloudRes.synced
                ? `Portefeuille ${w.network} enregistré et confirmé dans Firebase Cloud.`
                : `Portefeuille ${w.network} envoyé au serveur mais NON confirmé dans Firebase Cloud : ${cloudRes.errorFr}`,
            };
            this.render();
          } catch (err) {
            this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Adresse invalide.' };
            this.render();
          }
        });

        card.append(
          el('label', 'block text-[11px] text-[#94A3B8]', 'Adresse destinataire'),
          addrIn,
          el('label', 'block text-[11px] text-[#94A3B8]', 'Confirmations minimales'),
          confIn,
          enLbl,
          saveBtn,
        );
        grid.appendChild(card);
      }
      wrap.appendChild(grid);

      const extraSection = el('div', 'mt-6 rounded-2xl border border-[#F59E0B]/30 bg-[#0D1119] p-5 space-y-4');
      const extraHead = el('div', 'space-y-1');
      extraHead.append(
        el('p', 'text-[10px] font-mono uppercase tracking-[0.16em] text-[#F59E0B]', 'Administration uniquement — Non exposé au paiement public'),
        el('h3', 'font-[Manrope] text-base font-extrabold text-white', 'Portefeuilles Bitcoin (BTC) & Ethereum (ETH)'),
        el(
          'p',
          'text-xs text-[#94A3B8] leading-relaxed',
          'Renseignez ici vos vraies adresses BTC et ETH (laissées vides par défaut). Conformément aux règles Google Play Billing, ces méthodes restent strictement désactivées côté client tant que la conformité boutique n’est pas validée.',
        ),
      );
      extraSection.appendChild(extraHead);

      const extraGrid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');
      for (const ew of this.extraWallets) {
        const card = el('div', 'rounded-xl border border-white/[0.12] bg-[#06080D]/80 p-4 space-y-3');
        const badgeClass = ew.configured
          ? 'text-[10px] font-mono px-2 py-0.5 rounded bg-[#10B981]/15 text-[#6EE7B7]'
          : 'text-[10px] font-mono px-2 py-0.5 rounded bg-white/[0.06] text-[#94A3B8]';
        const top = el('div', 'flex items-center justify-between gap-2');
        top.append(
          el('h4', 'font-[Manrope] text-sm font-extrabold text-white', ew.displayName),
          el('span', badgeClass, ew.configured ? 'Configuré (Admin)' : 'Non configuré'),
        );
        const addrIn = document.createElement('input');
        addrIn.type = 'text';
        addrIn.value = ew.address;
        addrIn.placeholder = ew.asset === 'BTC' ? 'Adresse BTC (bc1... ou 1.../3...)' : 'Adresse ETH (0x...)';
        addrIn.className = 'w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/[0.14] text-xs font-mono text-white';

        const enLbl = el('label', 'flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer');
        const enCb = document.createElement('input');
        enCb.type = 'checkbox';
        enCb.checked = ew.enabled;
        enCb.className = 'accent-[#D4AF37]';
        enLbl.append(enCb, el('span', '', 'Marquer comme prêt (réservé admin, hors checkout Google Play)'));

        const saveBtn = el(
          'button',
          'w-full py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer',
          `Sauvegarder ${ew.asset}`,
        );
        saveBtn.type = 'button';
        saveBtn.addEventListener('click', async () => {
          try {
            await saasApi.updateAdminExtraWallet(ew.asset as ExtraCryptoAsset, {
              address: addrIn.value.trim(),
              enabled: enCb.checked,
            });
            await this.refreshData();
            const cloudRes = await this.syncCurrentAdminConfigToCloud();
            this.message = {
              kind: cloudRes.synced ? 'ok' : 'err',
              text: cloudRes.synced
                ? `Portefeuille ${ew.asset} enregistré et confirmé dans Firebase Cloud.`
                : `Portefeuille ${ew.asset} envoyé au serveur mais NON confirmé dans Firebase Cloud : ${cloudRes.errorFr}`,
            };
            this.render();
          } catch (err) {
            this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Adresse invalide.' };
            this.render();
          }
        });

        card.append(
          top,
          el('p', 'text-[10px] font-mono text-[#64748B]', ew.networkLabel),
          el('label', 'block text-[11px] text-[#94A3B8]', 'Votre adresse de réception'),
          addrIn,
          enLbl,
          saveBtn,
        );
        extraGrid.appendChild(card);
      }
      extraSection.appendChild(extraGrid);
      wrap.appendChild(extraSection);
    } else if (this.subTab === 'app' && this.appSettings) {
      const s = this.appSettings;
      const box = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0D1119] p-6 space-y-6');
      const titleRow = el('div', 'flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/[0.08]');
      const tLeft = el('div', '');
      tLeft.append(
        el('p', 'text-[10px] font-semibold tracking-[0.16em] uppercase text-[#F0D98A]', 'Gestion Officielle'),
        el('h2', 'font-[Manrope] text-lg font-extrabold text-white', 'PARAMÈTRES — APPLICATION ET SITE OFFICIEL'),
      );
      titleRow.append(
        tLeft,
        el(
          'span',
          `px-3 py-1 rounded-full text-[11px] font-bold border ${
            s.apkEnabled && s.apkVerified
              ? 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]'
              : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]'
          }`,
          s.apkEnabled && s.apkVerified ? 'APK PUBLIÉ & VÉRIFIÉ' : s.apkEnabled ? 'APK NON VÉRIFIÉ' : 'APK DÉSACTIVÉ',
        ),
      );
      box.appendChild(titleRow);

      box.appendChild(
        el(
          'div',
          'rounded-xl bg-[#06080D]/80 border border-white/[0.08] px-4 py-3 text-xs text-[#CBD5E1] space-y-1',
          s.apkVerificationNote || 'Configurez vos liens officiels HTTPS ou publiez directement le fichier .apk signé.',
        ),
      );

      const inputCls = 'w-full px-3 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs font-mono text-white';
      const mkField = (lbl: string, node: HTMLElement, hint?: string) => {
        const f = el('div', 'space-y-1.5');
        f.append(el('label', 'block text-xs font-medium text-[#E2E8F0]', lbl), node);
        if (hint) f.appendChild(el('p', 'text-[10px] text-[#64748B]', hint));
        return f;
      };

      const siteIn = document.createElement('input');
      siteIn.type = 'url';
      siteIn.value = s.officialSiteUrl;
      siteIn.placeholder = 'https://votresite.com';
      siteIn.className = inputCls;

      if (s.officialSiteUrl && isPreviewProxyUrl(s.officialSiteUrl)) {
        const previewWarn = el(
          'div',
          'rounded-xl border border-[#F59E0B]/45 bg-[#F59E0B]/10 px-4 py-3 text-xs text-[#FDE68A] leading-relaxed',
          'Attention : l’URL officielle enregistrée est une adresse de prévisualisation AI Studio (ais-pre- / ais-dev-) qui redirige vers un contrôle de cookies navigateur et peut provoquer net::ERR_NAME_NOT_RESOLVED sur Android. Publiez l’application sur un domaine HTTPS public de production et mettez à jour cette URL avant de distribuer l’APK/AAB.',
        );
        box.appendChild(previewWarn);
      }

      const apkUrlIn = document.createElement('input');
      apkUrlIn.type = 'url';
      apkUrlIn.value = s.apkSource === 'external' ? s.apkUrl : '';
      apkUrlIn.placeholder = 'https://cdn.votresite.com/novexia-gold-ia.apk';
      apkUrlIn.className = inputCls;

      const fileNameIn = document.createElement('input');
      fileNameIn.type = 'text';
      fileNameIn.value = s.apkOfficialFileName;
      fileNameIn.placeholder = 'novexia-gold-ia-v1.0.apk';
      fileNameIn.className = inputCls;

      const verIn = document.createElement('input');
      verIn.type = 'text';
      verIn.value = s.apkVersion;
      verIn.placeholder = 'Ex: 1.0.0';
      verIn.className = inputCls;

      const sizeIn = document.createElement('input');
      sizeIn.type = 'text';
      sizeIn.value = s.apkSizeLabel;
      sizeIn.placeholder = 'Ex: 18.4 Mo';
      sizeIn.className = inputCls;

      const dateIn = document.createElement('input');
      dateIn.type = 'text';
      dateIn.value = s.apkUpdatedAt;
      dateIn.placeholder = 'Ex: 2026-12-22';
      dateIn.className = inputCls;

      const shaIn = document.createElement('input');
      shaIn.type = 'text';
      shaIn.value = s.apkSha256;
      shaIn.placeholder = '64 caractères hexadécimaux (calculé automatiquement si uploadé)';
      shaIn.className = inputCls;

      const logIn = document.createElement('textarea');
      logIn.rows = 3;
      logIn.value = s.apkChangelog;
      logIn.placeholder = 'Ex: Corrections graphiques, amélioration de la vitesse…';
      logIn.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs text-white';

      const enabledLbl = el('label', 'flex items-center gap-2.5 text-xs font-semibold text-white cursor-pointer');
      const enabledCb = document.createElement('input');
      enabledCb.type = 'checkbox';
      enabledCb.checked = s.apkEnabled;
      enabledCb.className = 'accent-[#D4AF37] w-4 h-4';
      enabledLbl.append(enabledCb, el('span', '', 'Activer le téléchargement public de l’APK sur la page d’accueil'));

      const metaGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-4');
      metaGrid.append(
        mkField('Numéro de version', verIn),
        mkField('Taille du fichier', sizeIn),
        mkField('Date de mise à jour', dateIn),
      );

      const urlGrid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-4');
      urlGrid.append(
        mkField('URL officielle du site (HTTPS)', siteIn, 'Obligatoirement en https:// — jamais http://.'),
        mkField('URL HTTPS directe du fichier .apk', apkUrlIn, 'Laissez vide si vous téléversez le fichier APK ci-dessous.'),
      );

      const fileMetaGrid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-4');
      fileMetaGrid.append(
        mkField('Nom officiel du fichier', fileNameIn),
        mkField('Empreinte SHA-256 (64 hex)', shaIn),
      );

      const actRow = el('div', 'flex flex-wrap gap-2.5 pt-1');
      const saveBtn = el(
        'button',
        'px-5 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold hover:bg-[#E5C65C] cursor-pointer',
        'Enregistrer les paramètres',
      );
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          const res = await saasApi.updateAdminAppSettings({
            officialSiteUrl: siteIn.value.trim(),
            apkUrl: apkUrlIn.value.trim() || (s.apkSource === 'uploaded' ? undefined : ''),
            apkOfficialFileName: fileNameIn.value.trim(),
            apkVersion: verIn.value.trim(),
            apkSizeLabel: sizeIn.value.trim(),
            apkUpdatedAt: dateIn.value.trim(),
            apkChangelog: logIn.value.trim(),
            apkSha256: shaIn.value.trim(),
            apkEnabled: enabledCb.checked,
          });
          this.appSettings = res.settings;
          await this.refreshData();
          const cloudRes = await this.syncCurrentAdminConfigToCloud();
          this.message = {
            kind: cloudRes.synced ? 'ok' : 'err',
            text: cloudRes.synced
              ? 'Paramètres enregistrés et confirmés dans Firebase Cloud Firestore.'
              : `Paramètres appliqués localement mais NON confirmés dans Firebase Cloud : ${cloudRes.errorFr}`,
          };
          this.render();
        } catch (err) {
          this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur de sauvegarde.' };
          this.render();
        }
      });

      const verifyBtn = el(
        'button',
        'px-4 py-2.5 rounded-lg border border-[#10B981]/50 text-[#6EE7B7] text-xs font-bold hover:bg-[#10B981]/10 cursor-pointer',
        'Vérifier l’existence du fichier APK',
      );
      verifyBtn.type = 'button';
      verifyBtn.addEventListener('click', async () => {
        verifyBtn.disabled = true;
        verifyBtn.textContent = 'Vérification en cours…';
        try {
          const res = await saasApi.verifyAdminApk(apkUrlIn.value.trim() || undefined);
          this.appSettings = res.settings;
          this.message = { kind: res.ok ? 'ok' : 'err', text: res.summary };
          await this.refreshData();
          this.render();
        } catch (err) {
          this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Vérification échouée.' };
          this.render();
        }
      });

      actRow.append(saveBtn, verifyBtn);
      box.append(urlGrid, metaGrid, fileMetaGrid, mkField('Note de mise à jour (changelog)', logIn), enabledLbl, actRow);

      // Direct APK Binary Upload / Replace Card
      const uploadBox = el('div', 'rounded-xl border border-dashed border-[#D4AF37]/40 bg-[#06080D]/60 p-5 space-y-3');
      uploadBox.append(
        el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Publier ou remplacer le fichier APK officiel (hébergement direct)'),
        el(
          'p',
          'text-[11px] text-[#94A3B8]',
          'Accepte uniquement les fichiers Android .apk valides (signature ZIP/APK vérifiée, SHA-256 et taille calculés automatiquement côté serveur, max 100 Mo).',
        ),
      );
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '.apk,application/vnd.android.package-archive';
      fileInput.className = 'block w-full text-xs text-[#CBD5E1] file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-[#D4AF37] file:text-[#06080D] hover:file:bg-[#E5C65C] cursor-pointer';

      const upRow = el('div', 'flex flex-wrap items-center gap-2.5');
      const uploadBtn = el(
        'button',
        'px-4 py-2 rounded-lg bg-[#10B981] text-[#06080D] text-xs font-extrabold hover:bg-[#34D399] cursor-pointer',
        'Publier le fichier .apk sélectionné',
      );
      uploadBtn.type = 'button';
      uploadBtn.addEventListener('click', async () => {
        const file = fileInput.files?.[0];
        if (!file) {
          this.message = { kind: 'err', text: 'Sélectionnez d’abord un fichier .apk officiel.' };
          this.render();
          return;
        }
        uploadBtn.disabled = true;
        uploadBtn.textContent = 'Envoi vers Firebase Storage…';
        try {
          const fbCheck = getFirebaseAdminStatus();
          if (!fbCheck.isAdmin) {
            this.message = { kind: 'err', text: fbCheck.messageFr };
            this.render();
            return;
          }
          const apkVersion = verIn.value.trim() || '1.0.0';
          const upRes = await uploadFileToFirebaseStorage({
            file,
            kind: 'apk',
            idOrVersion: `v${apkVersion}-${Date.now().toString(36)}`,
            onProgress: (pct) => {
              uploadBtn.textContent = `Firebase Storage ${pct}%…`;
            },
          });
          if (!upRes.ok) {
            this.message = { kind: 'err', text: upRes.error.userMessageFr };
            this.render();
            return;
          }
          const pubRes = await publishApkReleaseVerified({
            version: apkVersion,
            versionCode: Math.max(1, Math.floor(Date.now() / 1000)),
            minSupportedVersion: '1.0.0',
            downloadUrl: upRes.downloadUrl,
            fileName: upRes.fileName,
            storagePath: upRes.storagePath,
            sizeBytes: upRes.sizeBytes,
            sha256Signature: shaIn.value.trim() || undefined,
            releaseNotes: logIn.value.trim(),
            status: enabledCb.checked ? 'ACTIVE' : 'DISABLED',
            mandatory: false,
          });
          if (!pubRes.ok) {
            this.message = { kind: 'err', text: pubRes.error.userMessageFr };
            this.render();
            return;
          }
          // Best-effort mirror to backend API
          await saasApi.updateAdminAppSettings({
            apkUrl: upRes.downloadUrl,
            apkOfficialFileName: upRes.fileName,
            apkVersion,
            apkSizeLabel: `${(upRes.sizeBytes / (1024 * 1024)).toFixed(1)} Mo`,
            apkUpdatedAt: dateIn.value.trim(),
            apkChangelog: logIn.value.trim(),
            apkSha256: shaIn.value.trim(),
            apkEnabled: enabledCb.checked,
          }).catch(() => undefined);
          this.message = {
            kind: 'ok',
            text: `Fichier APK « ${upRes.fileName} » téléversé dans Firebase Storage et confirmé dans Firestore (v${apkVersion}).`,
          };
          await this.refreshData();
          this.render();
        } catch (err) {
          this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Échec de publication APK.' };
          this.render();
        }
      });
      upRow.appendChild(uploadBtn);

      if (s.apkSource === 'uploaded') {
        const delBtn = el(
          'button',
          'px-4 py-2 rounded-lg border border-[#EF4444]/40 text-[#FCA5A5] text-xs font-bold hover:bg-[#EF4444]/10 cursor-pointer',
          'Supprimer l’APK hébergé',
        );
        delBtn.type = 'button';
        delBtn.addEventListener('click', async () => {
          try {
            const res = await saasApi.deleteAdminUploadedApk();
            this.appSettings = res.settings;
            this.message = { kind: 'ok', text: 'APK hébergé supprimé.' };
            await this.refreshData();
            this.render();
          } catch (err) {
            this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur suppression.' };
            this.render();
          }
        });
        upRow.appendChild(delBtn);
      }

      uploadBox.append(fileInput, upRow);
      box.appendChild(uploadBox);
      box.appendChild(createAdminMediaAssetsCard());
      wrap.appendChild(box);
    } else if (this.subTab === 'admob' && this.adMobSettings) {
      wrap.appendChild(this.buildPaymentMasterCard());
      const s = this.adMobSettings;
      const box = el('section', 'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] p-5 space-y-5');

      const header = el('div', 'flex flex-wrap items-start justify-between gap-3');
      const hLeft = el('div', 'space-y-1');
      hLeft.append(
        el('p', 'text-[10px] font-bold uppercase tracking-[0.18em] text-[#F0D98A]', 'MONETIZATION'),
        el('h3', 'font-[Manrope] text-lg font-extrabold text-white', 'GOOGLE ADMOB CONTROL'),
        el('p', 'text-[11px] text-[#94A3B8]', `Last updated by ${s.updatedBy} · ${s.updatedAtUtc}`),
      );
      const statusBadge = el(
        'span',
        `px-3.5 py-1.5 rounded-full text-xs font-extrabold border tracking-wider ${
          s.enabled
            ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#6EE7B7]'
            : 'border-[#EF4444]/50 bg-[#EF4444]/15 text-[#FCA5A5]'
        }`,
        s.enabled ? 'ADMOB: ENABLED' : 'ADMOB: DISABLED',
      );
      header.append(hLeft, statusBadge);
      box.appendChild(header);

      // Prominent Master Switch Card — applies dynamically across all clients & Android APK without rebuild
      const masterCard = el('div', 'rounded-xl border border-[#D4AF37]/40 bg-[#06080D] p-4 flex flex-wrap items-center justify-between gap-4');
      const masterCopy = el('div', 'space-y-1 max-w-2xl');
      masterCopy.append(
        el('div', 'text-sm font-extrabold text-white', 'Global AdMob Master Switch (Default: DISABLED)'),
        el(
          'p',
          'text-xs text-[#94A3B8] leading-relaxed',
          s.enabled
            ? 'Google AdMob is currently ENABLED. Banner and rewarded ads operate under your saved rules. Disabling keeps all App ID & ad unit IDs safely stored.'
            : 'Google AdMob is currently DISABLED. All new ad requests are blocked, banners are hidden, and rewarded ads are paused across connected users and the Android APK without rebuilding. Saved IDs remain preserved.',
        ),
      );
      const masterBtnWrap = el('div', 'flex items-center gap-2 shrink-0');
      const enableMasterBtn = el(
        'button',
        `px-4 py-2.5 rounded-lg text-xs font-extrabold tracking-wide cursor-pointer transition ${
          s.enabled
            ? 'bg-[#10B981] text-[#06080D]'
            : 'bg-[#0D1119] border border-[#10B981]/50 text-[#6EE7B7] hover:bg-[#10B981]/15'
        }`,
        'ENABLE ADMOB',
      );
      enableMasterBtn.type = 'button';
      enableMasterBtn.disabled = s.enabled;
      const disableMasterBtn = el(
        'button',
        `px-4 py-2.5 rounded-lg text-xs font-extrabold tracking-wide cursor-pointer transition ${
          !s.enabled
            ? 'bg-[#EF4444] text-white'
            : 'bg-[#0D1119] border border-[#EF4444]/50 text-[#FCA5A5] hover:bg-[#EF4444]/15'
        }`,
        'DISABLE ADMOB',
      );
      disableMasterBtn.type = 'button';
      disableMasterBtn.disabled = !s.enabled;

      const applyMasterSwitch = async (nextEnabled: boolean) => {
        enableMasterBtn.disabled = true;
        disableMasterBtn.disabled = true;
        try {
          const res = await saasApi.updateAdminAdMobSettings({ enabled: nextEnabled });
          this.adMobSettings = res.settings;
          await this.refreshData();
          const cloudRes = await this.syncCurrentAdminConfigToCloud();
          this.message = {
            kind: cloudRes.synced ? 'ok' : 'err',
            text: cloudRes.synced
              ? (nextEnabled
                ? 'AdMob ACTIVÉ et confirmé dans Firebase Cloud Firestore.'
                : 'AdMob DÉSACTIVÉ et confirmé dans Firebase Cloud Firestore.')
              : `AdMob modifié localement mais NON confirmé dans Firebase Cloud : ${cloudRes.errorFr}`,
          };
          this.render();
        } catch (err) {
          this.message = { kind: 'err', text: err instanceof Error ? err.message : t('common.error') };
          this.render();
        }
      };
      enableMasterBtn.addEventListener('click', () => void applyMasterSwitch(true));
      disableMasterBtn.addEventListener('click', () => void applyMasterSwitch(false));
      masterBtnWrap.append(enableMasterBtn, disableMasterBtn);
      masterCard.append(masterCopy, masterBtnWrap);
      box.appendChild(masterCard);

      // Honest Web App vs. Native Android APK Notice
      const notice = el('div', 'rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-4 space-y-1');
      notice.append(
        el('div', 'text-xs font-extrabold text-[#FCD34D]', t('admob.webNoticeTitle')),
        el('p', 'text-xs text-[#FDE68A]/90 leading-relaxed', t('admob.webNoticeBody')),
      );
      box.appendChild(notice);

      const guardNote = el(
        'div',
        'rounded-lg border border-[#10B981]/30 bg-[#10B981]/10 px-3.5 py-2.5 text-xs text-[#6EE7B7]',
        t('admob.analysisGuardNote'),
      );
      box.appendChild(guardNote);

      const mkCheck = (labelText: string, checked: boolean) => {
        const lbl = el('label', 'flex items-center gap-2.5 text-xs text-[#E2E8F0] cursor-pointer select-none');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = checked;
        cb.className = 'w-4 h-4 accent-[#D4AF37]';
        lbl.append(cb, el('span', '', labelText));
        return { lbl, cb };
      };

      const enableToggle = mkCheck(t('admob.enableAds'), s.enabled);
      const premiumToggle = mkCheck(t('admob.hideForPremium'), s.hideForPremium);
      const consentToggle = mkCheck(t('admob.requireConsent'), s.requireConsent);
      const coreFlags = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3 rounded-xl border border-white/[0.08] bg-[#06080D] p-4');
      coreFlags.append(enableToggle.lbl, premiumToggle.lbl, consentToggle.lbl);
      box.appendChild(coreFlags);

      // Formats
      const fmtCard = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-4 space-y-3');
      fmtCard.appendChild(el('h4', 'text-xs font-bold text-[#F0D98A] uppercase tracking-wider', t('admob.formatsTitle')));
      const bannerToggle = mkCheck(t('admob.bannerLabel'), s.bannerEnabled);
      const interstitialToggle = mkCheck(t('admob.interstitialLabel'), s.interstitialEnabled);
      const rewardedToggle = mkCheck(t('admob.rewardedLabel'), s.rewardedEnabled);
      const fmtGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
      fmtGrid.append(bannerToggle.lbl, interstitialToggle.lbl, rewardedToggle.lbl);
      fmtCard.appendChild(fmtGrid);
      box.appendChild(fmtCard);

      // Environment Mode + IDs
      const modeCard = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-4 space-y-3');
      const modeSelect = document.createElement('select');
      modeSelect.className = 'w-full md:w-96 px-3 py-2 rounded-lg bg-[#0D1119] border border-white/[0.14] text-xs text-white';
      const optTest = document.createElement('option');
      optTest.value = 'test';
      optTest.textContent = t('admob.modeTest');
      optTest.selected = s.mode === 'test';
      const optProd = document.createElement('option');
      optProd.value = 'production';
      optProd.textContent = t('admob.modeProduction');
      optProd.selected = s.mode === 'production';
      modeSelect.append(optTest, optProd);

      const modeLbl = el('div', 'space-y-1.5');
      modeLbl.append(
        el('label', 'text-xs font-semibold text-[#CBD5E1]', t('admob.modeLabel')),
        modeSelect,
        el('p', 'text-[11px] text-[#94A3B8]', t('admob.testIdsNotice')),
      );
      modeCard.appendChild(modeLbl);

      const testRefBox = el('div', 'rounded-lg border border-white/[0.08] bg-[#0D1119] p-3 text-[11px] font-mono text-[#CBD5E1] space-y-1');
      testRefBox.append(
        el('div', 'text-[#F0D98A] font-sans font-semibold', 'Google Official Android Test IDs (developers.google.com/admob/android/test-ads)'),
        el('div', '', `App ID: ${GOOGLE_ADMOB_TEST_IDS.androidAppId}`),
        el('div', '', `Banner: ${GOOGLE_ADMOB_TEST_IDS.bannerUnitId}`),
        el('div', '', `Interstitial: ${GOOGLE_ADMOB_TEST_IDS.interstitialUnitId}`),
        el('div', '', `Rewarded: ${GOOGLE_ADMOB_TEST_IDS.rewardedUnitId}`),
      );
      modeCard.appendChild(testRefBox);

      const mkInput = (labelText: string, value: string, placeholder: string) => {
        const d = el('div', 'space-y-1');
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.value = value;
        inp.placeholder = placeholder;
        inp.className = 'w-full px-3 py-2 rounded-lg bg-[#0D1119] border border-white/[0.14] text-xs font-mono text-white';
        d.append(el('label', 'text-[11px] text-[#CBD5E1]', labelText), inp);
        return { d, inp };
      };
      const appIdField = mkInput(t('admob.appIdLabel'), s.androidAppId, 'ca-app-pub-XXXXXXXXXXXXXXXX~YYYYYYYYYY');
      const bannerField = mkInput(t('admob.bannerUnitLabel'), s.bannerUnitId, 'ca-app-pub-XXXXXXXXXXXXXXXX/YYYYYYYYYY');
      const interField = mkInput(t('admob.interstitialUnitLabel'), s.interstitialUnitId, 'ca-app-pub-XXXXXXXXXXXXXXXX/YYYYYYYYYY');
      const rewardField = mkInput(t('admob.rewardedUnitLabel'), s.rewardedUnitId, 'ca-app-pub-XXXXXXXXXXXXXXXX/YYYYYYYYYY');

      const prodGrid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-3 pt-1');
      prodGrid.append(appIdField.d, bannerField.d, interField.d, rewardField.d);
      modeCard.appendChild(prodGrid);
      box.appendChild(modeCard);

      // Frequency capping
      const freqCard = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-4 space-y-3');
      freqCard.appendChild(el('h4', 'text-xs font-bold text-[#F0D98A] uppercase tracking-wider', t('admob.freqTitle')));
      const mkNum = (labelText: string, value: number, min: number, max: number) => {
        const d = el('div', 'space-y-1');
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.min = String(min);
        inp.max = String(max);
        inp.value = String(value);
        inp.className = 'w-full px-3 py-2 rounded-lg bg-[#0D1119] border border-white/[0.14] text-xs font-mono text-white';
        d.append(el('label', 'text-[11px] text-[#CBD5E1]', labelText), inp);
        return { d, inp };
      };
      const cooldownField = mkNum(t('admob.cooldownSec'), s.interstitialCooldownSec, 30, 3600);
      const minTransField = mkNum(t('admob.minTransitions'), s.minNavTransitionsBeforeInterstitial, 1, 20);
      const maxSessField = mkNum(t('admob.maxPerSession'), s.maxInterstitialsPerSession, 1, 20);
      const freqGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
      freqGrid.append(cooldownField.d, minTransField.d, maxSessField.d);
      freqCard.appendChild(freqGrid);
      box.appendChild(freqCard);

      const saveBtn = el(
        'button',
        'px-5 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold hover:bg-[#E5C65C] cursor-pointer',
        t('admob.saveBtn'),
      );
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          const res = await saasApi.updateAdminAdMobSettings({
            enabled: enableToggle.cb.checked,
            mode: modeSelect.value as AdMobMode,
            hideForPremium: premiumToggle.cb.checked,
            requireConsent: consentToggle.cb.checked,
            bannerEnabled: bannerToggle.cb.checked,
            interstitialEnabled: interstitialToggle.cb.checked,
            rewardedEnabled: rewardedToggle.cb.checked,
            androidAppId: appIdField.inp.value.trim(),
            bannerUnitId: bannerField.inp.value.trim(),
            interstitialUnitId: interField.inp.value.trim(),
            rewardedUnitId: rewardField.inp.value.trim(),
            interstitialCooldownSec: Number(cooldownField.inp.value),
            minNavTransitionsBeforeInterstitial: Number(minTransField.inp.value),
            maxInterstitialsPerSession: Number(maxSessField.inp.value),
          });
          this.adMobSettings = res.settings;
          await this.refreshData();
          const cloudRes = await this.syncCurrentAdminConfigToCloud();
          this.message = {
            kind: cloudRes.synced ? 'ok' : 'err',
            text: cloudRes.synced
              ? t('admob.savedOk') + ' (confirmé Firebase Cloud)'
              : `${t('admob.savedOk')} — NON confirmé dans Firebase Cloud : ${cloudRes.errorFr}`,
          };
          this.render();
        } catch (err) {
          this.message = { kind: 'err', text: err instanceof Error ? err.message : t('common.error') };
          this.render();
        }
      });
      box.appendChild(saveBtn);
      wrap.appendChild(box);
    } else if (this.subTab === 'deletions') {
      const box = el('section', 'rounded-xl border border-[#EF4444]/30 bg-[#0D1119] p-5 space-y-4');
      box.append(
        el('h3', 'font-[Manrope] text-sm font-extrabold text-white', t('adm.tabDeletions')),
        el(
          'p',
          'text-xs text-[#94A3B8] leading-relaxed',
          'Demandes issues du formulaire web public ou suppressions directes effectuées dans l’application. Les adresses e-mail des comptes déjà supprimés sont automatiquement anonymisées.',
        ),
      );
      if (this.deletionRequests.length === 0) {
        box.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucune demande de suppression enregistrée.'));
      } else {
        for (const dr of this.deletionRequests) {
          const isPending = dr.status === 'PENDING';
          const card = el(
            'div',
            `rounded-xl p-4 border space-y-2.5 text-xs ${
              isPending ? 'bg-[#06080D] border-[#EF4444]/40' : 'bg-[#06080D]/60 border-white/[0.08]'
            }`,
          );
          const top = el('div', 'flex flex-wrap items-start justify-between gap-2');
          const info = el('div', 'space-y-0.5');
          info.append(
            el('div', 'font-mono font-bold text-white break-all', dr.email),
            el('div', 'text-[11px] text-[#94A3B8]', `Source : ${dr.source} · Créée : ${dr.createdAtUtc}`),
          );
          if (dr.reason) {
            info.append(el('div', 'text-[11px] text-[#CBD5E1]', `Motif : ${dr.reason}`));
          }
          top.append(
            info,
            el(
              'span',
              `px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                dr.status === 'COMPLETED'
                  ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
                  : dr.status === 'REJECTED'
                    ? 'border-white/[0.18] bg-white/[0.05] text-[#CBD5E1]'
                    : 'border-[#EF4444]/45 bg-[#EF4444]/12 text-[#FCA5A5]'
              }`,
              dr.status,
            ),
          );
          card.appendChild(top);

          if (isPending) {
            const noteIn = document.createElement('input');
            noteIn.type = 'text';
            noteIn.placeholder = 'Note de résolution (optionnel)…';
            noteIn.className = 'w-full px-3 py-2 rounded-lg bg-[#0D1119] border border-white/[0.14] text-xs text-white';

            const btns = el('div', 'flex flex-wrap gap-2');
            const doneBtn = el(
              'button',
              'px-3.5 py-2 rounded-lg bg-[#EF4444] text-white text-[11px] font-extrabold hover:bg-[#DC2626] cursor-pointer',
              'Supprimer le compte & clôturer',
            );
            doneBtn.type = 'button';
            doneBtn.addEventListener('click', async () => {
              doneBtn.disabled = true;
              try {
                await saasApi.resolveAdminDeletionRequest(dr.id, 'COMPLETE', noteIn.value.trim());
                this.message = { kind: 'ok', text: 'Demande traitée et compte/données supprimés.' };
                await this.refreshData();
                this.render();
              } catch (err) {
                this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur traitement.' };
                this.render();
              }
            });
            const rejBtn = el(
              'button',
              'px-3.5 py-2 rounded-lg border border-white/[0.16] text-[#CBD5E1] text-[11px] font-semibold hover:bg-white/[0.05] cursor-pointer',
              'Refuser la demande',
            );
            rejBtn.type = 'button';
            rejBtn.addEventListener('click', async () => {
              rejBtn.disabled = true;
              try {
                await saasApi.resolveAdminDeletionRequest(dr.id, 'REJECT', noteIn.value.trim());
                this.message = { kind: 'ok', text: 'Demande de suppression refusée.' };
                await this.refreshData();
                this.render();
              } catch (err) {
                this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur refus.' };
                this.render();
              }
            });
            btns.append(doneBtn, rejBtn);
            card.append(noteIn, btns);
          } else {
            card.appendChild(
              el('div', 'text-[11px] font-mono text-[#64748B]', `Clôturée par ${dr.resolvedBy ?? '—'} le ${dr.resolvedAtUtc ?? '—'} · ${dr.resolutionNote}`),
            );
          }
          box.appendChild(card);
        }
      }
      wrap.appendChild(box);
    } else if (this.subTab === 'walletMonitor') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      void mountWalletAdminMonitorPanel(host);
    } else if (this.subTab === 'quant') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      const quantCtrl = new QuantDashboardController(host, { initialSubTab: 'history' });
      void quantCtrl.load();
    } else if (this.subTab === 'btcRecovery') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      BTCAdminPanel.mount(host);
    } else if (this.subTab === 'btcMining') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      BtcMiningAdminTab.mount(host);
    } else if (this.subTab === 'btcEarn') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      BtcEarnAdminTab.mount(host);
    } else if (this.subTab === 'updates') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      void mountAdminUpdatesPanel(host);
    } else if (this.subTab === 'music') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      void mountAdminMusicPanel(host);
    } else if (this.subTab === 'vpsConfig') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      void mountAdminVpsConfigPanel(host, {
        onOpenAutoTrader: this.onOpenAutoTrader ?? undefined,
      });
    } else if (this.subTab === 'miniWallets') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      mountAdminMiniWalletsPanel(host);
    } else if (this.subTab === 'dataExecution') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      new DataExecutionCenterPanel(host);
    } else if (this.subTab === 'importedModules') {
      const host = el('div', 'w-full');
      wrap.appendChild(host);
      new ImportedModulesPanel(host);
    } else if (this.subTab === 'audit') {
      const box = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-5 space-y-2');
      box.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white mb-2', 'Journal d’audit administratif (immuable)'));
      if (this.logs.length === 0) {
        box.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucune action enregistrée.'));
      } else {
        for (const l of this.logs) {
          const item = el('div', 'py-2 border-b border-white/[0.06] text-[11px] font-mono');
          item.append(
            el('div', 'text-[#F0D98A]', `${l.createdAtUtc} · ${l.adminEmail} · ${l.action} (${l.targetType}:${l.targetId})`),
            el('div', 'text-[#94A3B8] break-all', `Avant: ${l.beforeValue || '—'} → Après: ${l.afterValue || '—'}`),
          );
          box.appendChild(item);
        }
      }
      wrap.appendChild(box);
    }

    this.host.appendChild(wrap);
  }

  private buildPaymentMasterCard(): HTMLElement {
    const ps = this.paymentSettings ?? {
      paymentsEnabled: true,
      updatedBy: 'system',
      updatedAtUtc: '',
    };
    const enabled = ps.paymentsEnabled !== false;
    const card = el(
      'section',
      `rounded-xl border p-5 space-y-4 ${
        enabled ? 'border-[#D4AF37]/40 bg-[#0D1119]' : 'border-[#10B981]/50 bg-[#0D1E18]/90'
      }`,
    );

    const header = el('div', 'flex flex-wrap items-start justify-between gap-3');
    const hLeft = el('div', 'space-y-1');
    hLeft.append(
      el('p', 'text-[10px] font-bold uppercase tracking-[0.18em] text-[#F0D98A]', 'CONTRÔLE DES PAIEMENTS'),
      el('h3', 'font-[Manrope] text-lg font-extrabold text-white', 'MODE GRATUIT / PAYANT'),
      el(
        'p',
        'text-[11px] text-[#94A3B8]',
        ps.updatedAtUtc
          ? `Dernière mise à jour par ${ps.updatedBy} · ${ps.updatedAtUtc}`
          : 'Par défaut : paiement actif (25 USDT / 30 jours)',
      ),
    );
    const badge = el(
      'span',
      `px-3.5 py-1.5 rounded-full text-xs font-extrabold border tracking-wider whitespace-nowrap ${
        enabled
          ? 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A]'
          : 'border-[#10B981]/50 bg-[#10B981]/15 text-[#6EE7B7]'
      }`,
      enabled ? 'PAIEMENT : ACTIF (25 USDT)' : 'PAIEMENT : DÉSACTIVÉ — GRATUIT',
    );
    header.append(hLeft, badge);
    card.appendChild(header);

    const row = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D]/80 p-4 flex flex-wrap items-center justify-between gap-4');
    const copy = el(
      'p',
      'text-xs text-[#CBD5E1] leading-relaxed max-w-2xl',
      enabled
        ? 'Le paiement est actuellement ACTIF. Les utilisateurs doivent disposer d’un abonnement PREMIUM (25 USDT / 30 jours) pour accéder aux signaux IA XAUUSD. Cliquez sur « Désactiver » pour tout rendre immédiatement gratuit.'
        : 'Le paiement est actuellement DÉSACTIVÉ. Tout est 100 % GRATUIT pour tous les utilisateurs (signaux illimités, tableau de bord ouvert, aucun mur de paiement). Les abonnements existants sont conservés et redeviendront normaux dès la réactivation.',
    );

    const btnWrap = el('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const enableBtn = el(
      'button',
      `px-4 py-2.5 rounded-lg text-xs font-extrabold tracking-wide cursor-pointer transition ${
        enabled
          ? 'bg-[#D4AF37] text-[#06080D]'
          : 'bg-[#0D1119] border border-[#D4AF37]/50 text-[#F0D98A] hover:bg-[#D4AF37]/15'
      }`,
      'ACTIVER LE PAIEMENT',
    );
    enableBtn.type = 'button';
    enableBtn.disabled = enabled;

    const disableBtn = el(
      'button',
      `px-4 py-2.5 rounded-lg text-xs font-extrabold tracking-wide cursor-pointer transition ${
        !enabled
          ? 'bg-[#10B981] text-[#06080D]'
          : 'bg-[#0D1119] border border-[#10B981]/50 text-[#6EE7B7] hover:bg-[#10B981]/15'
      }`,
      'DÉSACTIVER (TOUT GRATUIT)',
    );
    disableBtn.type = 'button';
    disableBtn.disabled = !enabled;

    const applyToggle = async (nextEnabled: boolean) => {
      enableBtn.disabled = true;
      disableBtn.disabled = true;
      try {
        const res = await saasApi.updateAdminPaymentSettings(nextEnabled);
        this.paymentSettings = res.settings;
        this.onPaymentSettingsChanged?.(res.settings.paymentsEnabled);
        await this.refreshData();
        const cloudRes = await this.syncCurrentAdminConfigToCloud();
        this.message = {
          kind: cloudRes.synced ? 'ok' : 'err',
          text: cloudRes.synced
            ? (nextEnabled
              ? 'Paiement RÉACTIVÉ et confirmé dans Firebase Cloud Firestore (abonnement requis).'
              : 'Paiement DÉSACTIVÉ et confirmé dans Firebase Cloud Firestore (tout est GRATUIT).')
            : `Paiement modifié localement mais NON confirmé dans Firebase Cloud : ${cloudRes.errorFr}`,
        };
        this.render();
      } catch (err) {
        this.message = { kind: 'err', text: err instanceof Error ? err.message : t('common.error') };
        this.render();
      }
    };
    enableBtn.addEventListener('click', () => void applyToggle(true));
    disableBtn.addEventListener('click', () => void applyToggle(false));
    btnWrap.append(enableBtn, disableBtn);

    row.append(copy, btnWrap);
    card.appendChild(row);
    return card;
  }
}
