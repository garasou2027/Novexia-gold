import { el } from './dom.ts';
import { createLanguageSelector, t } from '../i18n/index.ts';
import { getAuthHeaders, saasApi, type AdminStatsDto } from '../services/saasApi.ts';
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
  type AdMobMode,
  type AdMobSettingsDto,
  type AppDistributionSettingsDto,
  type AuthSessionPayload,
  type ExtraCryptoAsset,
  type ExtraCryptoWalletDto,
  type ManualPaymentRequestDto,
  type PaymentInvoiceDto,
  type PaymentTransactionDto,
  type PublicUserDto,
  type SubscriptionDto,
  type UsdtNetwork,
  type WalletSettingDto,
} from '../saas/types.ts';

type AdminSubTab = 'stats' | 'users' | 'payments' | 'wallets' | 'app' | 'admob' | 'deletions' | 'audit';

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
  private wallets: WalletSettingDto[] = [];
  private extraWallets: ExtraCryptoWalletDto[] = [];
  private appSettings: AppDistributionSettingsDto | null = null;
  private adMobSettings: AdMobSettingsDto | null = null;
  private deletionRequests: AccountDeletionRequestDto[] = [];
  private pendingDeletionCount = 0;
  private logs: AdminAuditLogDto[] = [];
  private message: { kind: 'ok' | 'err'; text: string } | null = null;
  private host: HTMLElement | null = null;

  async loadAndRender(
    host: HTMLElement,
    options?: { onPendingCountChanged?: (count: number) => void },
  ): Promise<void> {
    this.host = host;
    this.onPendingCountChanged = options?.onPendingCountChanged ?? null;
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
      const [stats, usersRes, payRes, mprRes, walRes, extraWalRes, appRes, adMobRes, delRes, logRes] = await Promise.all([
        saasApi.getAdminStats(),
        saasApi.getAdminUsers(this.search),
        saasApi.getAdminPayments(),
        saasApi.getAdminManualRequests(),
        saasApi.getAdminWallets(),
        saasApi.getAdminExtraWallets(),
        saasApi.getAdminAppSettings(),
        saasApi.getAdminAdMobSettings(),
        saasApi.getAdminDeletionRequests(),
        saasApi.getAdminAuditLogs(),
      ]);
      this.stats = stats;
      this.users = usersRes.users;
      this.payments = payRes;
      this.manualRequests = mprRes.requests;
      this.pendingManualCount = mprRes.pendingCount;
      this.onPendingCountChanged?.(this.pendingManualCount + delRes.pendingCount);
      this.wallets = walRes.wallets;
      this.extraWallets = extraWalRes.wallets;
      this.appSettings = appRes.settings;
      this.adMobSettings = adMobRes.settings;
      this.deletionRequests = delRes.requests;
      this.pendingDeletionCount = delRes.pendingCount;
      this.logs = logRes.logs;
    } catch (err) {
      this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Accès administrateur refusé.' };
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
      { id: 'payments', label: t('adm.tabPayments'), badge: this.pendingManualCount },
      { id: 'wallets', label: t('adm.tabWallets') },
      { id: 'app', label: t('adm.tabApp') },
      { id: 'admob', label: t('adm.tabAdMob') },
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
        kpi('Clients FREE', String(this.stats.freeClients), 'text-[#CBD5E1]'),
        kpi('AD-FREE à vie', String(this.stats.adFreeClients), 'text-[#6EE7B7]'),
        kpi('Demandes de paiement', String(this.stats.totalPaymentRequests)),
        kpi('En attente', String(this.stats.pendingPayments), 'text-[#FCD34D]'),
        kpi('Paiements validés', String(this.stats.approvedPayments), 'text-[#6EE7B7]'),
        kpi('Paiements refusés', String(this.stats.rejectedPayments), 'text-[#FCA5A5]'),
        kpi('Revenus totaux AD-FREE', `${this.stats.totalAdFreeRevenueUsdt.toFixed(2)} USDT`, 'text-[#F0D98A]'),
      );
      if (this.stats.legacyActiveSubscriptions > 0) {
        kGrid.append(
          kpi('Anciens abonnements actifs (migration)', String(this.stats.legacyActiveSubscriptions), 'text-[#7DD3FC]'),
        );
      }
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
        const left = el('div', 'text-xs');
        left.append(
          el('div', 'font-bold text-white', `${u.fullName} (${u.email}) — ${u.role}`),
          el(
            'div',
            'font-mono text-[#94A3B8] mt-0.5',
            `Compte: ${u.accountStatus} · Statut: ${isAdFree ? 'AD-FREE À VIE' : isLegacyActive ? 'FREE (ancien ACTIVE — à vérifier)' : 'FREE'}${s.purchasedAtUtc ? ` · Acheté: ${s.purchasedAtUtc}` : ''}`,
          ),
        );
        top.append(
          left,
          el(
            'span',
            `px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
              isAdFree
                ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
                : isLegacyActive
                  ? 'border-[#38BDF8]/40 bg-[#38BDF8]/10 text-[#7DD3FC]'
                  : 'border-white/[0.14] bg-white/[0.04] text-[#CBD5E1]'
            }`,
            isAdFree ? 'AD-FREE À VIE' : isLegacyActive ? 'LEGACY ACTIVE' : 'FREE',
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
        noteInput.placeholder = 'Note admin…';
        noteInput.value = s.adminNote;
        noteInput.className = 'flex-1 min-w-[140px] px-2 py-1 rounded bg-[#06080D] border border-white/[0.14] text-xs text-white';

        if (!isAdFree) {
          actions.appendChild(
            actBtn('Accorder AD-FREE à vie', 'border-[#10B981]/50 bg-[#10B981]/10 text-[#6EE7B7]', async () => {
              await saasApi.updateAdminSubscription(u.id, {
                action: 'GRANT_AD_FREE',
                note: noteInput.value || 'Accordé manuellement par administrateur',
              });
              this.message = { kind: 'ok', text: `AD-FREE à vie accordé à ${u.email}.` };
            }),
          );
        } else {
          actions.appendChild(
            actBtn('Révoquer AD-FREE', 'border-[#F59E0B]/50 text-[#FCD34D]', async () => {
              await saasApi.updateAdminSubscription(u.id, {
                action: 'REVOKE_AD_FREE',
                note: noteInput.value || 'Révoqué par administrateur',
              });
              this.message = { kind: 'ok', text: `AD-FREE révoqué pour ${u.email} (retour FREE).` };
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
    } else if (this.subTab === 'payments') {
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
            el('div', 'text-[#F0D98A] font-semibold', `${r.amountUsdt.toFixed(2)} USDT · ${r.chainName}`),
            el('div', 'font-mono text-[11px] text-[#94A3B8] break-all', `TXID : ${r.txId}`),
            el('div', 'font-mono text-[10px] text-[#64748B]', `Soumise le : ${r.createdAtUtc}`),
          );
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

            const btnRow = el('div', 'flex flex-wrap gap-2');
            const approveBtn = el(
              'button',
              'px-4 py-2 rounded-lg bg-[#10B981] text-[#06080D] text-xs font-extrabold hover:bg-[#34D399] cursor-pointer',
              'Approuver & activer AD-FREE à vie',
            );
            approveBtn.type = 'button';
            approveBtn.addEventListener('click', async () => {
              approveBtn.disabled = true;
              try {
                await saasApi.reviewAdminManualRequest(r.id, 'APPROVE', reasonIn.value.trim());
                this.message = {
                  kind: 'ok',
                  text: `Paiement approuvé. NOVEXIA AD-FREE activé à vie (sans expiration) pour ${r.userEmail}.`,
                };
                await this.refreshData();
                this.render();
              } catch (err) {
                this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur d’approbation.' };
                this.render();
              }
            });

            const rejectBtn = el(
              'button',
              'px-4 py-2 rounded-lg border border-[#EF4444]/50 text-[#FCA5A5] text-xs font-bold hover:bg-[#EF4444]/10 cursor-pointer',
              'Refuser le paiement',
            );
            rejectBtn.type = 'button';
            rejectBtn.addEventListener('click', async () => {
              const motif = reasonIn.value.trim();
              if (motif.length < 3) {
                this.message = { kind: 'err', text: 'Veuillez saisir un motif de refus (minimum 3 caractères).' };
                this.render();
                return;
              }
              rejectBtn.disabled = true;
              try {
                await saasApi.reviewAdminManualRequest(r.id, 'REJECT', motif);
                this.message = { kind: 'ok', text: `Paiement de ${r.userEmail} refusé et client notifié.` };
                await this.refreshData();
                this.render();
              } catch (err) {
                this.message = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur de refus.' };
                this.render();
              }
            });

            btnRow.append(approveBtn, rejectBtn);
            card.append(reasonIn, btnRow);
          } else {
            const detail =
              r.status === 'APPROVED'
                ? `Approuvé par ${r.reviewedBy ?? '—'} le ${r.reviewedAtUtc ?? '—'} · AD-FREE à vie activé (sans expiration)`
                : `Refusé par ${r.reviewedBy ?? '—'} le ${r.reviewedAtUtc ?? '—'} · Motif : ${r.rejectionReason}`;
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
            this.message = { kind: 'ok', text: `Portefeuille ${w.network} enregistré.` };
            await this.refreshData();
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
            this.message = { kind: 'ok', text: `Portefeuille ${ew.asset} enregistré (mode administrateur uniquement).` };
            await this.refreshData();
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
          this.message = { kind: 'ok', text: 'Paramètres enregistrés et mis à jour sur la page d’accueil.' };
          await this.refreshData();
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
        uploadBtn.textContent = 'Envoi & calcul SHA-256…';
        try {
          const res = await saasApi.uploadAdminApk(file, {
            version: verIn.value.trim(),
            updatedAt: dateIn.value.trim(),
            changelog: logIn.value.trim(),
            enableNow: enabledCb.checked,
          });
          this.appSettings = res.settings;
          this.message = { kind: 'ok', text: res.message };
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
      wrap.appendChild(box);
    } else if (this.subTab === 'admob' && this.adMobSettings) {
      const s = this.adMobSettings;
      const box = el('section', 'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] p-5 space-y-5');

      const header = el('div', 'space-y-1');
      header.append(
        el('h3', 'font-[Manrope] text-base font-extrabold text-white', t('admob.title')),
        el('p', 'text-[11px] text-[#94A3B8]', `${s.updatedBy} · ${s.updatedAtUtc}`),
      );
      box.appendChild(header);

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
          this.message = { kind: 'ok', text: t('admob.savedOk') };
          await this.refreshData();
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
}
