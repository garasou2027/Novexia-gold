import { apiUrl, getFetchCredentials } from '../config/apiConfig.ts';
import { getAuthHeaders } from '../services/saasApi.ts';
import { el } from './dom.ts';

export type MiniWalletNetwork = 'TRC20' | 'BEP20' | 'ERC20' | 'INTERNAL';
export type MiniWalletTxType = 'DEPOSIT' | 'WITHDRAWAL' | 'ADMIN_CREDIT' | 'ADMIN_DEBIT';
export type MiniWalletTxStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface MiniWalletBalanceDto {
  userId: string;
  userEmail: string;
  userName: string;
  balanceUsdt: number;
  pendingWithdrawalUsdt: number;
  totalDepositedUsdt: number;
  totalWithdrawnUsdt: number;
  updatedAtUtc: string;
}

export interface MiniWalletTransactionDto {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  type: MiniWalletTxType;
  amountUsdt: number;
  network: MiniWalletNetwork;
  address: string;
  txRef: string;
  status: MiniWalletTxStatus;
  balanceBeforeUsdt: number;
  balanceAfterUsdt: number;
  note: string;
  reviewedBy: string | null;
  reviewedAtUtc: string | null;
  createdAtUtc: string;
}

interface DepositAddressOption {
  network: 'TRC20' | 'BEP20' | 'ERC20';
  enabled: boolean;
  address: string;
}

interface MeResponse {
  ok: boolean;
  wallet: MiniWalletBalanceDto;
  transactions: MiniWalletTransactionDto[];
  depositAddresses: DepositAddressOption[];
}

interface AdminOverviewResponse {
  ok: boolean;
  wallets: MiniWalletBalanceDto[];
  pendingTransactions: MiniWalletTransactionDto[];
  recentTransactions: MiniWalletTransactionDto[];
}

async function fetchJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const resp = await fetch(apiUrl(path), {
    ...init,
    cache: 'no-store',
    credentials: getFetchCredentials(),
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
      ...(init.headers ?? {}),
    },
  });
  const data = (await resp.json().catch(() => ({}))) as { message?: string } & T;
  if (!resp.ok) {
    throw new Error(data.message || `Erreur serveur (${resp.status}).`);
  }
  return data;
}

function fmtUsdt(amount: number): string {
  return `${amount.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '—';
  return d.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function txTypeLabel(t: MiniWalletTxType): string {
  switch (t) {
    case 'DEPOSIT':
      return 'DÉPÔT';
    case 'WITHDRAWAL':
      return 'RETRAIT';
    case 'ADMIN_CREDIT':
      return 'CRÉDIT ADMIN';
    case 'ADMIN_DEBIT':
      return 'DÉBIT ADMIN';
  }
}

function txStatusStyle(s: MiniWalletTxStatus): { label: string; cls: string } {
  if (s === 'APPROVED') {
    return { label: 'VALIDÉ', cls: 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300' };
  }
  if (s === 'REJECTED') {
    return { label: 'REFUSÉ', cls: 'border-rose-400/50 bg-rose-500/15 text-rose-300' };
  }
  return { label: 'EN ATTENTE', cls: 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F0D98A]' };
}

/**
 * Opens the sleek NOVEXIA black & gold Mini-Wallet modal (Overview / Deposit / Withdraw).
 */
export function openMiniWalletModal(options: {
  initialTab?: 'overview' | 'deposit' | 'withdraw';
  onBalanceUpdated?: (balanceUsdt: number) => void;
} = {}): void {
  document.querySelector('[data-mini-wallet-modal="1"]')?.remove();

  let activeTab: 'overview' | 'deposit' | 'withdraw' = options.initialTab ?? 'overview';
  let data: MeResponse | null = null;
  let loading = true;
  let submitting = false;
  let feedback: { tone: 'ok' | 'err'; text: string } | null = null;
  let selectedNet: 'TRC20' | 'BEP20' | 'ERC20' = 'TRC20';
  let depositAmount = '';
  let depositRef = '';
  let withdrawAmount = '';
  let withdrawAddr = '';

  const backdrop = el(
    'div',
    'fixed inset-0 z-[9990] flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-5',
  );
  backdrop.setAttribute('data-mini-wallet-modal', '1');

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') closeModal();
  };
  const closeModal = () => {
    window.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
  };
  window.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });

  const panel = el(
    'div',
    'w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[#D4AF37]/60 bg-[#06080D] text-white shadow-[0_0_50px_rgba(212,175,55,0.22)]',
  );
  backdrop.appendChild(panel);
  document.body.appendChild(backdrop);

  const loadMe = async () => {
    loading = true;
    render();
    try {
      const resp = await fetchJson<MeResponse>('/api/mini-wallet/me');
      data = resp;
      options.onBalanceUpdated?.(resp.wallet.balanceUsdt);
      const firstEnabled = resp.depositAddresses.find((a) => a.enabled && a.address);
      if (firstEnabled) selectedNet = firstEnabled.network;
    } catch (err) {
      feedback = { tone: 'err', text: err instanceof Error ? err.message : 'Impossible de charger le portefeuille.' };
    } finally {
      loading = false;
      render();
    }
  };

  const render = () => {
    panel.innerHTML = '';

    // Header
    const head = el(
      'div',
      'flex items-center justify-between gap-3 border-b border-[#D4AF37]/30 bg-gradient-to-r from-[#0B0E14] via-[#151107] to-[#0B0E14] px-5 py-4',
    );
    const hLeft = el('div', 'min-w-0');
    hLeft.append(
      el('div', 'text-[10px] font-black uppercase tracking-[0.18em] text-[#D4AF37]', 'PORTEFEUILLE NOVEXIA'),
      el(
        'div',
        'mt-0.5 font-[Manrope] text-lg font-black text-[#F0D98A] tabular-nums',
        data ? fmtUsdt(data.wallet.balanceUsdt) : '—',
      ),
    );
    if (data && data.wallet.pendingWithdrawalUsdt > 0) {
      hLeft.appendChild(
        el(
          'div',
          'text-[10px] font-mono text-amber-300',
          `En attente de retrait : ${fmtUsdt(data.wallet.pendingWithdrawalUsdt)}`,
        ),
      );
    }

    const closeBtn = el(
      'button',
      'h-8 w-8 rounded-lg border border-white/15 bg-white/5 text-sm text-[#CBD5E1] hover:border-[#D4AF37]/60 hover:text-[#F0D98A] cursor-pointer',
      '✕',
    );
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Fermer le portefeuille');
    closeBtn.addEventListener('click', closeModal);
    head.append(hLeft, closeBtn);
    panel.appendChild(head);

    // Tabs
    const tabBar = el('div', 'grid grid-cols-3 gap-1.5 border-b border-white/[0.08] bg-[#0A0D14] p-2.5');
    const mkTab = (id: 'overview' | 'deposit' | 'withdraw', label: string) => {
      const b = el(
        'button',
        `rounded-lg py-2 text-[11px] font-black uppercase tracking-wider transition cursor-pointer ${
          activeTab === id
            ? 'bg-gradient-to-r from-[#B88A1E] via-[#D4AF37] to-[#F0D98A] text-[#06080D] shadow-[0_0_12px_rgba(212,175,55,0.3)]'
            : 'border border-white/[0.08] bg-black/50 text-[#CBD5E1] hover:border-[#D4AF37]/50 hover:text-[#F0D98A]'
        }`,
        label,
      );
      b.type = 'button';
      b.addEventListener('click', () => {
        activeTab = id;
        feedback = null;
        render();
      });
      return b;
    };
    tabBar.append(mkTab('overview', 'Solde'), mkTab('deposit', 'Dépôt'), mkTab('withdraw', 'Retrait'));
    panel.appendChild(tabBar);

    const body = el('div', 'p-5 space-y-4');
    if (feedback) {
      body.appendChild(
        el(
          'div',
          `rounded-xl border px-3.5 py-2.5 text-xs ${
            feedback.tone === 'ok'
              ? 'border-emerald-400/50 bg-emerald-500/12 text-emerald-200'
              : 'border-rose-400/50 bg-rose-500/12 text-rose-200'
          }`,
          feedback.text,
        ),
      );
    }

    if (loading && !data) {
      body.appendChild(el('p', 'text-xs text-[#F0D98A] animate-pulse', 'Chargement du solde…'));
      panel.appendChild(body);
      return;
    }

    if (activeTab === 'overview' && data) {
      const stats = el('div', 'grid grid-cols-2 gap-2.5');
      const statCard = (lbl: string, val: string, colorCls: string) => {
        const c = el('div', 'rounded-xl border border-[#D4AF37]/25 bg-[#0D1119] p-3');
        c.append(el('div', 'text-[10px] uppercase tracking-wider text-[#94A3B8]', lbl), el('div', `mt-1 font-mono text-sm font-bold ${colorCls}`, val));
        return c;
      };
      stats.append(
        statCard('Total déposé', fmtUsdt(data.wallet.totalDepositedUsdt), 'text-emerald-300'),
        statCard('Total retiré', fmtUsdt(data.wallet.totalWithdrawnUsdt), 'text-[#F0D98A]'),
      );
      body.appendChild(stats);

      const quickBtns = el('div', 'grid grid-cols-2 gap-2.5');
      const depBtn = el(
        'button',
        'rounded-xl border border-[#D4AF37] bg-gradient-to-r from-[#B88A1E] to-[#D4AF37] py-2.5 text-xs font-black uppercase tracking-wider text-[#06080D] hover:brightness-110 cursor-pointer',
        '+ Dépôt',
      );
      depBtn.type = 'button';
      depBtn.addEventListener('click', () => {
        activeTab = 'deposit';
        feedback = null;
        render();
      });
      const wdBtn = el(
        'button',
        'rounded-xl border border-[#D4AF37]/55 bg-[#0D1119] py-2.5 text-xs font-black uppercase tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/15 cursor-pointer',
        '− Retrait',
      );
      wdBtn.type = 'button';
      wdBtn.addEventListener('click', () => {
        activeTab = 'withdraw';
        feedback = null;
        render();
      });
      quickBtns.append(depBtn, wdBtn);
      body.appendChild(quickBtns);

      // Recent personal transactions
      const histTitle = el('div', 'text-[10px] font-black uppercase tracking-[0.14em] text-[#D4AF37] pt-1', 'Historique récent');
      body.appendChild(histTitle);
      if (data.transactions.length === 0) {
        body.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucune opération enregistrée pour le moment.'));
      } else {
        const list = el('div', 'space-y-2 max-h-56 overflow-y-auto pr-1');
        for (const tx of data.transactions) {
          const st = txStatusStyle(tx.status);
          const row = el('div', 'rounded-xl border border-white/[0.08] bg-[#0B0E14] px-3 py-2.5 flex items-center justify-between gap-2');
          const l = el('div', 'min-w-0');
          l.append(
            el('div', 'text-[11px] font-bold text-white', `${txTypeLabel(tx.type)} · ${tx.network}`),
            el('div', 'text-[10px] font-mono text-[#94A3B8]', fmtDate(tx.createdAtUtc)),
          );
          const r = el('div', 'text-right shrink-0 space-y-0.5');
          const sign = tx.type === 'DEPOSIT' || tx.type === 'ADMIN_CREDIT' ? '+' : '−';
          const amtCls = sign === '+' ? 'text-emerald-300' : 'text-[#F0D98A]';
          r.append(
            el('div', `font-mono text-xs font-bold ${amtCls}`, `${sign}${fmtUsdt(tx.amountUsdt)}`),
            el('span', `inline-block rounded border px-1.5 py-0.5 text-[9px] font-bold ${st.cls}`, st.label),
          );
          row.append(l, r);
          list.appendChild(row);
        }
        body.appendChild(list);
      }
    }

    if (activeTab === 'deposit' && data) {
      const netRow = el('div', 'flex gap-2');
      for (const n of ['TRC20', 'BEP20', 'ERC20'] as const) {
        const nb = el(
          'button',
          `flex-1 rounded-lg py-2 text-[11px] font-black border cursor-pointer transition ${
            selectedNet === n
              ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F0D98A]'
              : 'border-white/[0.1] bg-black/50 text-[#CBD5E1] hover:border-[#D4AF37]/40'
          }`,
          n,
        );
        nb.type = 'button';
        nb.addEventListener('click', () => {
          selectedNet = n;
          render();
        });
        netRow.appendChild(nb);
      }
      body.appendChild(netRow);

      const addrInfo = data.depositAddresses.find((a) => a.network === selectedNet);
      const addrBox = el('div', 'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] p-3 space-y-1.5');
      addrBox.appendChild(el('div', 'text-[10px] font-bold uppercase tracking-wider text-[#94A3B8]', `Adresse de dépôt (${selectedNet})`));
      if (addrInfo?.address) {
        addrBox.appendChild(el('div', 'font-mono text-[11px] text-[#F0D98A] break-all', addrInfo.address));
        const copyBtn = el(
          'button',
          'rounded-md border border-[#D4AF37]/45 bg-[#D4AF37]/15 px-2.5 py-1 text-[10px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer',
          'Copier l’adresse',
        );
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', () => {
          void navigator.clipboard?.writeText(addrInfo.address);
          copyBtn.textContent = 'Copiée ✓';
          setTimeout(() => {
            copyBtn.textContent = 'Copier l’adresse';
          }, 1400);
        });
        addrBox.appendChild(copyBtn);
      } else {
        addrBox.appendChild(
          el('div', 'text-[11px] text-amber-200', 'Adresse non configurée pour ce réseau (configurable dans Admin → Wallets).'),
        );
      }
      body.appendChild(addrBox);

      const amtInput = document.createElement('input');
      amtInput.type = 'number';
      amtInput.step = '0.01';
      amtInput.min = '0.01';
      amtInput.placeholder = 'Montant déposé (USDT)';
      amtInput.value = depositAmount;
      amtInput.className = 'w-full rounded-xl border border-[#D4AF37]/35 bg-[#0B0E14] px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#D4AF37]';
      amtInput.addEventListener('input', () => {
        depositAmount = amtInput.value;
      });

      const refInput = document.createElement('input');
      refInput.type = 'text';
      refInput.placeholder = 'TXID / Référence de transfert (optionnel mais recommandé)';
      refInput.value = depositRef;
      refInput.className = 'w-full rounded-xl border border-white/[0.12] bg-[#0B0E14] px-3 py-2.5 font-mono text-[11px] text-white focus:outline-none focus:border-[#D4AF37]';
      refInput.addEventListener('input', () => {
        depositRef = refInput.value;
      });

      const submitBtn = el(
        'button',
        'w-full rounded-xl border border-[#F0D98A] bg-gradient-to-r from-[#B88A1E] via-[#D4AF37] to-[#F0D98A] py-3 text-xs font-black uppercase tracking-[0.14em] text-[#06080D] hover:brightness-110 cursor-pointer disabled:opacity-50',
        submitting ? 'Envoi…' : 'Soumettre la demande de dépôt',
      );
      submitBtn.type = 'button';
      submitBtn.disabled = submitting;
      submitBtn.addEventListener('click', () => {
        void (async () => {
          submitting = true;
          feedback = null;
          render();
          try {
            const resp = await fetchJson<{ wallet: MiniWalletBalanceDto }>('/api/mini-wallet/deposit', {
              method: 'POST',
              body: JSON.stringify({
                amountUsdt: Number(depositAmount),
                network: selectedNet,
                txRef: depositRef,
              }),
            });
            depositAmount = '';
            depositRef = '';
            feedback = { tone: 'ok', text: 'Demande de dépôt enregistrée (en attente de validation admin).' };
            options.onBalanceUpdated?.(resp.wallet.balanceUsdt);
            await loadMe();
            activeTab = 'overview';
          } catch (err) {
            feedback = { tone: 'err', text: err instanceof Error ? err.message : 'Erreur dépôt.' };
          } finally {
            submitting = false;
            render();
          }
        })();
      });

      body.append(amtInput, refInput, submitBtn);
    }

    if (activeTab === 'withdraw' && data) {
      const avail = el(
        'div',
        'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] px-3.5 py-2.5 flex items-center justify-between text-xs',
      );
      avail.append(
        el('span', 'text-[#94A3B8]', 'Solde disponible au retrait'),
        el('span', 'font-mono font-black text-[#F0D98A]', fmtUsdt(data.wallet.balanceUsdt)),
      );
      body.appendChild(avail);

      const netRow = el('div', 'flex gap-2');
      for (const n of ['TRC20', 'BEP20', 'ERC20'] as const) {
        const nb = el(
          'button',
          `flex-1 rounded-lg py-2 text-[11px] font-black border cursor-pointer transition ${
            selectedNet === n
              ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F0D98A]'
              : 'border-white/[0.1] bg-black/50 text-[#CBD5E1] hover:border-[#D4AF37]/40'
          }`,
          n,
        );
        nb.type = 'button';
        nb.addEventListener('click', () => {
          selectedNet = n;
          render();
        });
        netRow.appendChild(nb);
      }
      body.appendChild(netRow);

      const amtRow = el('div', 'flex gap-2');
      const amtInput = document.createElement('input');
      amtInput.type = 'number';
      amtInput.step = '0.01';
      amtInput.min = '0.01';
      amtInput.placeholder = 'Montant à retirer (USDT)';
      amtInput.value = withdrawAmount;
      amtInput.className = 'flex-1 rounded-xl border border-[#D4AF37]/35 bg-[#0B0E14] px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#D4AF37]';
      amtInput.addEventListener('input', () => {
        withdrawAmount = amtInput.value;
      });
      const maxBtn = el(
        'button',
        'rounded-xl border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-3 text-[11px] font-black text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer',
        'MAX',
      );
      maxBtn.type = 'button';
      maxBtn.addEventListener('click', () => {
        withdrawAmount = data ? String(data.wallet.balanceUsdt) : '0';
        amtInput.value = withdrawAmount;
      });
      amtRow.append(amtInput, maxBtn);

      const addrInput = document.createElement('input');
      addrInput.type = 'text';
      addrInput.placeholder = `Adresse de réception (${selectedNet})`;
      addrInput.value = withdrawAddr;
      addrInput.className = 'w-full rounded-xl border border-white/[0.12] bg-[#0B0E14] px-3 py-2.5 font-mono text-[11px] text-white focus:outline-none focus:border-[#D4AF37]';
      addrInput.addEventListener('input', () => {
        withdrawAddr = addrInput.value;
      });

      const submitBtn = el(
        'button',
        'w-full rounded-xl border border-[#D4AF37] bg-[#14110A] py-3 text-xs font-black uppercase tracking-[0.14em] text-[#F0D98A] hover:bg-[#D4AF37] hover:text-[#06080D] transition cursor-pointer disabled:opacity-50',
        submitting ? 'Envoi…' : 'Demander le retrait',
      );
      submitBtn.type = 'button';
      submitBtn.disabled = submitting;
      submitBtn.addEventListener('click', () => {
        void (async () => {
          submitting = true;
          feedback = null;
          render();
          try {
            const resp = await fetchJson<{ wallet: MiniWalletBalanceDto }>('/api/mini-wallet/withdraw', {
              method: 'POST',
              body: JSON.stringify({
                amountUsdt: Number(withdrawAmount),
                network: selectedNet,
                destinationAddress: withdrawAddr,
              }),
            });
            withdrawAmount = '';
            withdrawAddr = '';
            feedback = { tone: 'ok', text: 'Demande de retrait soumise (montant réservé en attente de validation admin).' };
            options.onBalanceUpdated?.(resp.wallet.balanceUsdt);
            await loadMe();
            activeTab = 'overview';
          } catch (err) {
            feedback = { tone: 'err', text: err instanceof Error ? err.message : 'Erreur retrait.' };
          } finally {
            submitting = false;
            render();
          }
        })();
      });

      body.append(amtRow, addrInput, submitBtn);
    }

    panel.appendChild(body);
  };

  void loadMe();
}

/**
 * Compact NOVEXIA black & gold Mini-Wallet pill displayed in the member top bar.
 * Shows the authenticated user's individual USDT balance + Deposit & Withdraw quick buttons.
 */
export function createMiniWalletWidget(options: {
  initialBalanceUsdt?: number;
  onBalanceChange?: (balanceUsdt: number) => void;
} = {}): HTMLElement {
  let balance = options.initialBalanceUsdt ?? 0;

  const box = el(
    'div',
    'inline-flex items-center gap-1.5 rounded-full border border-[#D4AF37]/50 bg-[#0D1119] pl-2.5 pr-1 py-0.5 shadow-[0_0_12px_rgba(212,175,55,0.16)]',
  );
  box.setAttribute('data-mini-wallet-widget', '1');

  const balBtn = el(
    'button',
    'inline-flex items-center gap-1.5 text-[11px] font-mono font-bold text-[#F0D98A] hover:text-white transition cursor-pointer whitespace-nowrap',
    fmtUsdt(balance),
  );
  balBtn.type = 'button';
  balBtn.title = 'Ouvrir mon portefeuille';

  const setBal = (next: number) => {
    balance = next;
    balBtn.textContent = fmtUsdt(balance);
    options.onBalanceChange?.(balance);
  };

  balBtn.addEventListener('click', () => {
    openMiniWalletModal({ initialTab: 'overview', onBalanceUpdated: setBal });
  });

  const depBtn = el(
    'button',
    'rounded-full bg-[#D4AF37] px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-[#06080D] hover:bg-[#F0D98A] transition cursor-pointer whitespace-nowrap',
    'Dépôt',
  );
  depBtn.type = 'button';
  depBtn.addEventListener('click', () => {
    openMiniWalletModal({ initialTab: 'deposit', onBalanceUpdated: setBal });
  });

  const wdBtn = el(
    'button',
    'rounded-full border border-[#D4AF37]/45 bg-black/60 px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-[#F0D98A] hover:border-[#D4AF37] hover:bg-[#D4AF37]/15 transition cursor-pointer whitespace-nowrap',
    'Retrait',
  );
  wdBtn.type = 'button';
  wdBtn.addEventListener('click', () => {
    openMiniWalletModal({ initialTab: 'withdraw', onBalanceUpdated: setBal });
  });

  box.append(balBtn, depBtn, wdBtn);

  // Best-effort sync of the real server balance
  void fetchJson<MeResponse>('/api/mini-wallet/me')
    .then((resp) => {
      if (resp.wallet && Number.isFinite(resp.wallet.balanceUsdt)) {
        setBal(resp.wallet.balanceUsdt);
      }
    })
    .catch(() => {
      // Keep displayed fallback until user opens modal or refreshes
    });

  return box;
}

/**
 * Admin panel view showing every user's individual wallet balance, pending deposit/withdrawal queue,
 * and instant credit/debit controls.
 */
export function mountAdminMiniWalletsPanel(host: HTMLElement): void {
  let overview: AdminOverviewResponse | null = null;
  let loading = true;
  let message: { tone: 'ok' | 'err'; text: string } | null = null;

  const load = async () => {
    loading = true;
    render();
    try {
      overview = await fetchJson<AdminOverviewResponse>('/api/mini-wallet/admin/overview');
    } catch (err) {
      message = { tone: 'err', text: err instanceof Error ? err.message : 'Erreur de chargement.' };
    } finally {
      loading = false;
      render();
    }
  };

  const render = () => {
    host.innerHTML = '';
    const wrap = el('div', 'space-y-5');

    const head = el('div', 'flex flex-wrap items-center justify-between gap-2');
    const titleBox = el('div', '');
    titleBox.append(
      el('h3', 'font-[Manrope] text-base font-black uppercase tracking-[0.14em] text-[#F0D98A]', 'PORTEFEUILLES CLIENTS (USDT)'),
      el('p', 'text-xs text-[#94A3B8]', 'Soldes individuels, validation des dépôts/retraits et ajustements manuels.'),
    );
    const refreshBtn = el(
      'button',
      'rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-3 py-1.5 text-[11px] font-bold text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer',
      loading ? 'Chargement…' : 'Actualiser',
    );
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => void load());
    head.replaceChildren(titleBox, refreshBtn);
    wrap.appendChild(head);

    if (message) {
      wrap.appendChild(
        el(
          'div',
          `rounded-xl border px-3.5 py-2.5 text-xs ${
            message.tone === 'ok'
              ? 'border-emerald-400/50 bg-emerald-500/12 text-emerald-200'
              : 'border-rose-400/50 bg-rose-500/12 text-rose-200'
          }`,
          message.text,
        ),
      );
    }

    if (!overview) {
      wrap.appendChild(el('p', 'text-xs text-[#F0D98A] animate-pulse', 'Chargement des soldes clients…'));
      host.appendChild(wrap);
      return;
    }

    // Pending deposit/withdrawal queue
    const pendingBox = el('section', 'rounded-2xl border border-[#D4AF37]/35 bg-[#0D1119] p-4 space-y-3');
    pendingBox.appendChild(
      el('div', 'text-xs font-black uppercase tracking-[0.14em] text-[#F0D98A]', `Demandes en attente (${overview.pendingTransactions.length})`),
    );
    if (overview.pendingTransactions.length === 0) {
      pendingBox.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucune demande de dépôt ou de retrait en attente.'));
    } else {
      for (const tx of overview.pendingTransactions) {
        const card = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-3 flex flex-wrap items-center justify-between gap-3');
        const info = el('div', 'min-w-0 space-y-0.5');
        info.append(
          el('div', 'text-xs font-bold text-white', `${txTypeLabel(tx.type)} · ${fmtUsdt(tx.amountUsdt)} (${tx.network})`),
          el('div', 'text-[11px] text-[#CBD5E1]', `${tx.userName} · ${tx.userEmail}`),
          el('div', 'text-[10px] font-mono text-[#94A3B8] break-all', `${fmtDate(tx.createdAtUtc)}${tx.address ? ` · ${tx.address}` : ''}${tx.txRef ? ` · Ref: ${tx.txRef}` : ''}`),
        );
        const btns = el('div', 'flex gap-2 shrink-0');
        const approveBtn = el(
          'button',
          'rounded-lg bg-emerald-500/20 border border-emerald-400/50 px-3 py-1.5 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/35 cursor-pointer',
          'Approuver',
        );
        approveBtn.type = 'button';
        approveBtn.addEventListener('click', () => {
          void (async () => {
            try {
              await fetchJson(`/api/mini-wallet/admin/transactions/${encodeURIComponent(tx.id)}/review`, {
                method: 'POST',
                body: JSON.stringify({ decision: 'APPROVE' }),
              });
              message = { tone: 'ok', text: `Transaction ${tx.id} approuvée.` };
              await load();
            } catch (err) {
              message = { tone: 'err', text: err instanceof Error ? err.message : 'Erreur.' };
              render();
            }
          })();
        });
        const rejectBtn = el(
          'button',
          'rounded-lg bg-rose-500/15 border border-rose-400/50 px-3 py-1.5 text-[11px] font-bold text-rose-200 hover:bg-rose-500/30 cursor-pointer',
          'Refuser',
        );
        rejectBtn.type = 'button';
        rejectBtn.addEventListener('click', () => {
          void (async () => {
            try {
              await fetchJson(`/api/mini-wallet/admin/transactions/${encodeURIComponent(tx.id)}/review`, {
                method: 'POST',
                body: JSON.stringify({ decision: 'REJECT' }),
              });
              message = { tone: 'ok', text: `Transaction ${tx.id} refusée.` };
              await load();
            } catch (err) {
              message = { tone: 'err', text: err instanceof Error ? err.message : 'Erreur.' };
              render();
            }
          })();
        });
        btns.append(approveBtn, rejectBtn);
        card.append(info, btns);
        pendingBox.appendChild(card);
      }
    }
    wrap.appendChild(pendingBox);

    // Every user balance table
    const usersBox = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0D1119] p-4 space-y-3');
    usersBox.appendChild(
      el('div', 'text-xs font-black uppercase tracking-[0.14em] text-[#F0D98A]', `Soldes de chaque personne (${overview.wallets.length})`),
    );

    for (const w of overview.wallets) {
      const row = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-3 flex flex-wrap items-center justify-between gap-3');
      const left = el('div', 'min-w-0');
      left.append(
        el('div', 'text-xs font-bold text-white', w.userName || w.userEmail),
        el('div', 'text-[10px] font-mono text-[#94A3B8]', w.userEmail),
      );

      const mid = el('div', 'text-right sm:text-left');
      mid.append(
        el('div', 'font-mono text-sm font-black text-[#F0D98A]', fmtUsdt(w.balanceUsdt)),
        el(
          'div',
          'text-[10px] font-mono text-[#94A3B8]',
          `Retrait en attente : ${fmtUsdt(w.pendingWithdrawalUsdt)}`,
        ),
      );

      const adjust = el('div', 'flex items-center gap-1.5');
      const amt = document.createElement('input');
      amt.type = 'number';
      amt.step = '0.01';
      amt.min = '0.01';
      amt.placeholder = 'USDT';
      amt.className = 'w-24 rounded-lg border border-[#D4AF37]/35 bg-[#0B0E14] px-2 py-1 text-[11px] font-mono text-white focus:outline-none focus:border-[#D4AF37]';

      const doAdjust = async (direction: 'CREDIT' | 'DEBIT') => {
        const val = Number(amt.value);
        if (!Number.isFinite(val) || val <= 0) {
          message = { tone: 'err', text: 'Saisissez un montant USDT valide (> 0).' };
          render();
          return;
        }
        try {
          await fetchJson('/api/mini-wallet/admin/adjust', {
            method: 'POST',
            body: JSON.stringify({
              userId: w.userId,
              userEmail: w.userEmail,
              userName: w.userName,
              direction,
              amountUsdt: val,
            }),
          });
          message = {
            tone: 'ok',
            text: `${direction === 'CREDIT' ? 'Crédit' : 'Débit'} de ${fmtUsdt(val)} effectué pour ${w.userEmail}.`,
          };
          await load();
        } catch (err) {
          message = { tone: 'err', text: err instanceof Error ? err.message : 'Erreur d’ajustement.' };
          render();
        }
      };

      const addBtn = el(
        'button',
        'rounded-lg bg-[#D4AF37] px-2.5 py-1 text-[10px] font-black text-[#06080D] hover:bg-[#F0D98A] cursor-pointer',
        '+ Créditer',
      );
      addBtn.type = 'button';
      addBtn.addEventListener('click', () => void doAdjust('CREDIT'));

      const subBtn = el(
        'button',
        'rounded-lg border border-rose-400/45 bg-rose-500/15 px-2.5 py-1 text-[10px] font-black text-rose-200 hover:bg-rose-500/25 cursor-pointer',
        '− Débiter',
      );
      subBtn.type = 'button';
      subBtn.addEventListener('click', () => void doAdjust('DEBIT'));

      adjust.append(amt, addBtn, subBtn);
      row.append(left, mid, adjust);
      usersBox.appendChild(row);
    }

    wrap.appendChild(usersBox);
    host.appendChild(wrap);
  };

  void load();
}
