import { el } from './dom.ts';
import { getAuthHeaders, saasApi, type AdminStatsDto } from '../services/saasApi.ts';
import type {
  AdminAuditLogDto,
  AppDistributionSettingsDto,
  AuthSessionPayload,
  ManualPaymentRequestDto,
  PaymentInvoiceDto,
  PaymentTransactionDto,
  PublicUserDto,
  SubscriptionDto,
  UsdtNetwork,
  WalletSettingDto,
} from '../saas/types.ts';

type AdminSubTab = 'stats' | 'users' | 'payments' | 'wallets' | 'app' | 'audit';

export function renderAdminClaimView(options: {
  onClaimed: (payload: AuthSessionPayload) => void;
  onCancel: () => void;
}): HTMLElement {
  const wrap = el('div', 'max-w-lg mx-auto rounded-2xl border border-[#D4AF37]/40 bg-[#0D1119] p-7 space-y-5');
  wrap.append(
    el('p', 'text-[11px] font-semibold uppercase tracking-[0.16em] text-[#F0D98A]', 'Configuration initiale sécurisée'),
    el('h1', 'font-[Manrope] text-2xl font-extrabold text-white', 'Créer le compte Administrateur'),
    el(
      'p',
      'text-xs text-[#94A3B8] leading-relaxed',
      'Aucun mot de passe administrateur serveur n’est encore configuré. Cette étape unique verrouille définitivement le rôle ADMIN après création.',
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
  const nameIn = mk('text', 'Nom complet');
  const emailIn = mk('email', 'admin@votredomaine.com');
  const pw1 = mk('password', 'Mot de passe (8+ caractères, lettre + chiffre)');
  const pw2 = mk('password', 'Confirmer le mot de passe');

  const btnRow = el('div', 'flex gap-2 pt-2');
  const submit = el('button', 'flex-1 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer', 'ACTIVER L’ADMINISTRATEUR');
  submit.type = 'submit';
  const cancel = el('button', 'px-4 py-2.5 rounded-lg border border-white/[0.14] text-xs text-[#CBD5E1] cursor-pointer', 'Retour');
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
  private appSettings: AppDistributionSettingsDto | null = null;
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
      const [stats, usersRes, payRes, mprRes, walRes, appRes, logRes] = await Promise.all([
        saasApi.getAdminStats(),
        saasApi.getAdminUsers(this.search),
        saasApi.getAdminPayments(),
        saasApi.getAdminManualRequests(),
        saasApi.getAdminWallets(),
        saasApi.getAdminAppSettings(),
        saasApi.getAdminAuditLogs(),
      ]);
      this.stats = stats;
      this.users = usersRes.users;
      this.payments = payRes;
      this.manualRequests = mprRes.requests;
      this.pendingManualCount = mprRes.pendingCount;
      this.onPendingCountChanged?.(this.pendingManualCount);
      this.wallets = walRes.wallets;
      this.appSettings = appRes.settings;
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
      el('p', 'text-[11px] font-semibold uppercase tracking-[0.16em] text-[#F0D98A]', 'Administration Sécurisée'),
      el('h1', 'font-[Manrope] text-2xl font-extrabold text-white', 'Panneau Administrateur NOVEXIA GOLD IA'),
    );
    const backupBtn = el(
      'button',
      'px-3.5 py-2 rounded-lg border border-[#D4AF37]/40 text-[#F0D98A] text-xs font-semibold hover:bg-[#D4AF37]/10 cursor-pointer',
      'Exporter sauvegarde JSON',
    );
    backupBtn.type = 'button';
    backupBtn.addEventListener('click', async () => {
      try {
        const resp = await fetch('/api/saas/admin/backup', {
          credentials: 'same-origin',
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
          `● ${this.pendingManualCount} demande(s) de paiement manuel en attente de validation`,
        ),
      );
      if (this.subTab !== 'payments') {
        const goBtn = el(
          'button',
          'px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-[11px] font-extrabold cursor-pointer whitespace-nowrap',
          'Traiter maintenant →',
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
      { id: 'stats', label: 'Statistiques & Revenus' },
      { id: 'users', label: 'Utilisateurs & Abonnements' },
      { id: 'payments', label: 'Paiements & Demandes USDT', badge: this.pendingManualCount },
      { id: 'wallets', label: 'Portefeuilles TRC20/BEP20/ERC20' },
      { id: 'app', label: 'Application & Site Officiel' },
      { id: 'audit', label: 'Journal d’audit' },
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
      const kGrid = el('div', 'grid grid-cols-2 lg:grid-cols-3 gap-4');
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
        kpi('Clients Premium actifs', String(this.stats.activePremium), 'text-[#6EE7B7]'),
        kpi('Abonnements expirés', String(this.stats.expiredSubscriptions), 'text-[#FCA5A5]'),
        kpi('Paiements en attente', String(this.stats.pendingPayments), 'text-[#FCD34D]'),
        kpi('Paiements confirmés', String(this.stats.confirmedPayments), 'text-[#6EE7B7]'),
        kpi('Revenus confirmés', `${this.stats.totalRevenueUsdt.toFixed(2)} USDT`, 'text-[#F0D98A]'),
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
        const card = el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-4 space-y-3');
        const top = el('div', 'flex flex-wrap items-center justify-between gap-2');
        const left = el('div', 'text-xs');
        left.append(
          el('div', 'font-bold text-white', `${u.fullName} (${u.email}) — ${u.role}`),
          el('div', 'font-mono text-[#94A3B8] mt-0.5', `Compte: ${u.accountStatus} · Abonnement: ${s.status} · Expire: ${s.expiresAtUtc ?? '—'}`),
        );
        top.appendChild(left);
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

        const daysInput = document.createElement('input');
        daysInput.type = 'number';
        daysInput.min = '1';
        daysInput.max = '365';
        daysInput.value = '30';
        daysInput.className = 'w-16 px-2 py-1 rounded bg-[#06080D] border border-white/[0.14] text-xs text-white';

        const expInput = document.createElement('input');
        expInput.type = 'date';
        expInput.className = 'px-2 py-1 rounded bg-[#06080D] border border-white/[0.14] text-xs text-white';

        const noteInput = document.createElement('input');
        noteInput.type = 'text';
        noteInput.placeholder = 'Note admin…';
        noteInput.value = s.adminNote;
        noteInput.className = 'flex-1 min-w-[140px] px-2 py-1 rounded bg-[#06080D] border border-white/[0.14] text-xs text-white';

        actions.append(
          daysInput,
          actBtn('Activer / +Jours', 'border-[#10B981]/40 text-[#6EE7B7]', async () => {
            await saasApi.updateAdminSubscription(u.id, {
              action: 'ACTIVATE',
              days: Number.parseInt(daysInput.value, 10) || 30,
              note: noteInput.value,
            });
            this.message = { kind: 'ok', text: `Abonnement mis à jour pour ${u.email}.` };
          }),
          expInput,
          actBtn('Fixer expiration', 'border-[#D4AF37]/40 text-[#F0D98A]', async () => {
            if (!expInput.value) return;
            await saasApi.updateAdminSubscription(u.id, {
              action: 'SET_DATES',
              expiresAtIso: `${expInput.value}T23:59:59.000Z`,
              note: noteInput.value,
            });
            this.message = { kind: 'ok', text: `Date d’expiration modifiée pour ${u.email}.` };
          }),
          actBtn('Révoquer', 'border-[#F59E0B]/40 text-[#FCD34D]', async () => {
            await saasApi.updateAdminSubscription(u.id, { action: 'REVOKE', note: noteInput.value });
            this.message = { kind: 'ok', text: `Accès Premium révoqué pour ${u.email}.` };
          }),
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
              'Approuver le paiement',
            );
            approveBtn.type = 'button';
            approveBtn.addEventListener('click', async () => {
              approveBtn.disabled = true;
              try {
                const res = await saasApi.reviewAdminManualRequest(r.id, 'APPROVE', reasonIn.value.trim());
                this.message = {
                  kind: 'ok',
                  text: `Paiement approuvé. Abonnement de ${r.userEmail} activé jusqu’au ${res.subscription.expiresAtUtc ?? '—'}.`,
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
                ? `Approuvé par ${r.reviewedBy ?? '—'} le ${r.reviewedAtUtc ?? '—'} · Actif du ${r.subscriptionStartAtUtc ?? '—'} au ${r.subscriptionExpiresAtUtc ?? '—'}`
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
