import { el } from './dom.ts';
import { saasApi } from '../services/saasApi.ts';
import {
  SUBSCRIPTION_DURATION_DAYS,
  SUBSCRIPTION_PRICE_USD,
  type PaymentInvoiceDto,
  type SubscriptionDto,
  type UsdtNetwork,
} from '../saas/types.ts';

function statusBadgeClass(status: string): string {
  if (status === 'CONFIRMED') return 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]';
  if (status === 'VERIFYING' || status === 'PENDING') return 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]';
  if (status === 'UNDERPAID' || status === 'PAYMENT_REVIEW') return 'border-[#F97316]/40 bg-[#F97316]/10 text-[#FDBA74]';
  return 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]';
}

export function renderPaymentView(options: {
  subscription: SubscriptionDto;
  networks: Array<{
    network: UsdtNetwork;
    chainName: string;
    enabled: boolean;
    configured: boolean;
    tokenContract: string;
    minConfirmations: number;
  }>;
  activeInvoice: PaymentInvoiceDto | null;
  invoices: PaymentInvoiceDto[];
  onInvoiceCreated: (invoice: PaymentInvoiceDto, sub: SubscriptionDto) => void;
  onPaymentConfirmed: (sub: SubscriptionDto) => void;
  onBackDashboard?: () => void;
}): HTMLElement {
  const wrap = el('div', 'max-w-5xl mx-auto space-y-6');

  // Header
  const head = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-gradient-to-r from-[#11151E] to-[#0B0E14] p-6 flex flex-wrap items-center justify-between gap-4');
  const hLeft = el('div', 'space-y-1');
  hLeft.append(
    el('p', 'text-[11px] font-semibold uppercase tracking-[0.16em] text-[#F0D98A]', 'Abonnement Premium USDT'),
    el('h1', 'font-[Manrope] text-2xl font-extrabold text-white', `NOVEXIA GOLD IA — ${SUBSCRIPTION_PRICE_USD} USD / ${SUBSCRIPTION_DURATION_DAYS} jours`),
    el('p', 'text-xs text-[#94A3B8]', 'Paiement direct vers le portefeuille administrateur. Vérification blockchain côté serveur avant activation. Aucun prélèvement automatique.'),
  );
  const hRight = el('div', 'flex flex-col items-end gap-1');
  hRight.append(
    el(
      'span',
      `px-3 py-1 rounded-full text-xs font-semibold border ${options.subscription.isPremiumActive ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]' : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]'}`,
      options.subscription.isPremiumActive
        ? `ACTIF · ${options.subscription.daysRemaining}j restants`
        : options.subscription.status,
    ),
  );
  if (options.subscription.expiresAtUtc) {
    hRight.append(el('span', 'text-[11px] font-mono text-[#94A3B8]', `Expire : ${options.subscription.expiresAtUtc}`));
  }
  head.append(hLeft, hRight);
  wrap.appendChild(head);

  const feedback = el('div', 'hidden px-4 py-3 rounded-xl text-xs border');
  const showFeedback = (kind: 'ok' | 'warn' | 'err', msg: string) => {
    feedback.className =
      kind === 'ok'
        ? 'px-4 py-3 rounded-xl text-xs border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
        : kind === 'warn'
          ? 'px-4 py-3 rounded-xl text-xs border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]'
          : 'px-4 py-3 rounded-xl text-xs border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]';
    feedback.textContent = msg;
  };
  wrap.appendChild(feedback);

  // 3 Network Selection Buttons
  const netSec = el('section', 'space-y-3');
  netSec.appendChild(el('h2', 'font-[Manrope] text-sm font-bold text-white uppercase tracking-wider', '1. Choisissez votre réseau USDT'));
  const netGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-4');

  const labels: Record<UsdtNetwork, { cta: string; speed: string }> = {
    TRC20: { cta: 'PAYER EN USDT TRC20', speed: 'Réseau TRON · Frais réduits' },
    BEP20: { cta: 'PAYER EN USDT BEP20', speed: 'BNB Smart Chain · Rapide' },
    ERC20: { cta: 'PAYER EN USDT ERC20', speed: 'Ethereum Mainnet · Standard' },
  };

  for (const n of options.networks) {
    const card = el(
      'div',
      `rounded-2xl border p-5 flex flex-col justify-between gap-4 ${n.enabled && n.configured ? 'border-[#D4AF37]/30 bg-[#0D1119]' : 'border-white/[0.08] bg-[#0B0E14]/80 opacity-85'}`,
    );
    const top = el('div', 'space-y-1.5');
    top.append(
      el('div', 'flex items-center justify-between gap-2', undefined),
    );
    const tHead = top.lastChild as HTMLElement;
    tHead.append(
      el('span', 'font-[Manrope] text-base font-extrabold text-white', n.chainName),
      el(
        'span',
        `px-2 py-0.5 rounded text-[10px] font-semibold ${n.enabled && n.configured ? 'bg-[#10B981]/15 text-[#6EE7B7]' : 'bg-white/[0.06] text-[#94A3B8]'}`,
        n.enabled && n.configured ? 'DISPONIBLE' : 'NON CONFIGURÉ',
      ),
    );
    top.append(
      el('p', 'text-xs text-[#94A3B8]', labels[n.network].speed),
      el('p', 'text-[10px] font-mono text-[#64748B] break-all', `Contrat officiel : ${n.tokenContract}`),
      el('p', 'text-[10px] text-[#94A3B8]', `Confirmations requises : ${n.minConfirmations}`),
    );

    const btn = el(
      'button',
      'w-full py-2.5 px-3 rounded-lg text-xs font-extrabold tracking-wide bg-[#D4AF37] text-[#06080D] hover:bg-[#E5C65C] transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer',
      n.enabled && n.configured ? labels[n.network].cta : 'En attente de configuration admin',
    );
    btn.type = 'button';
    btn.disabled = !n.enabled || !n.configured;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Génération de la facture…';
      try {
        const res = await saasApi.createInvoice(n.network);
        options.onInvoiceCreated(res.invoice, res.subscription);
      } catch (err) {
        showFeedback('err', err instanceof Error ? err.message : 'Impossible de créer la facture.');
        btn.disabled = !n.enabled || !n.configured;
        btn.textContent = labels[n.network].cta;
      }
    });

    card.append(top, btn);
    netGrid.appendChild(card);
  }
  netSec.appendChild(netGrid);
  wrap.appendChild(netSec);

  // Active Invoice Card with REAL Scannable QR Code
  if (options.activeInvoice) {
    const inv = options.activeInvoice;
    const invCard = el('section', 'rounded-2xl border border-[#D4AF37]/40 bg-[#0D1119] p-6 space-y-5');

    const invHead = el('div', 'flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/[0.08]');
    const iLeft = el('div', 'space-y-1');
    iLeft.append(
      el('h2', 'font-[Manrope] text-lg font-extrabold text-white', `2. Facture active — ${inv.chainName}`),
      el('p', 'text-[11px] font-mono text-[#94A3B8]', `ID Facture : ${inv.id} · Expire : ${inv.expiresAtUtc}`),
    );
    invHead.append(
      iLeft,
      el('span', `px-3 py-1 rounded-full text-xs font-bold border ${statusBadgeClass(inv.status)}`, inv.status),
    );
    invCard.appendChild(invHead);

    const grid = el('div', 'grid grid-cols-1 md:grid-cols-[240px_1fr] gap-6 items-start');

    const qrCol = el('div', 'flex flex-col items-center gap-2 bg-white rounded-xl p-3 mx-auto md:mx-0');
    if (inv.qrCodeDataUrl) {
      const img = document.createElement('img');
      img.src = inv.qrCodeDataUrl;
      img.alt = `QR Code USDT ${inv.network}`;
      img.width = 216;
      img.height = 216;
      img.className = 'rounded';
      qrCol.appendChild(img);
    } else {
      qrCol.appendChild(el('div', 'w-52 h-52 flex items-center justify-center text-xs text-slate-600 text-center p-4', 'QR code indisponible'));
    }
    qrCol.appendChild(el('span', 'text-[11px] font-mono font-bold text-[#0B0E14]', `${inv.expectedAmountUsdt.toFixed(2)} USDT · ${inv.network}`));

    const infoCol = el('div', 'space-y-4');
    const amtBox = el('div', 'rounded-xl bg-[#06080D] border border-[#D4AF37]/30 px-4 py-3 flex items-center justify-between');
    amtBox.append(
      el('span', 'text-xs text-[#94A3B8]', 'Montant exact à envoyer'),
      el('span', 'font-[Manrope] text-xl font-extrabold text-[#F0D98A] tabular-nums', `${inv.expectedAmountUsdt.toFixed(2)} USDT`),
    );

    const addrWrap = el('div', 'space-y-1.5');
    addrWrap.appendChild(el('label', 'text-xs font-medium text-[#CBD5E1]', `Adresse du portefeuille (${inv.chainName})`));
    const addrRow = el('div', 'flex flex-wrap sm:flex-nowrap gap-2');
    const addrInput = document.createElement('input');
    addrInput.type = 'text';
    addrInput.readOnly = true;
    addrInput.value = inv.destinationAddress;
    addrInput.className = 'flex-1 min-w-0 px-3 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs font-mono text-white';

    const copyBtn = el(
      'button',
      'px-4 py-2.5 rounded-lg border border-[#D4AF37]/50 text-[#F0D98A] text-xs font-bold hover:bg-[#D4AF37]/10 cursor-pointer whitespace-nowrap',
      "COPIER L'ADRESSE",
    );
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(inv.destinationAddress);
        copyBtn.textContent = 'ADRESSE COPIÉE ✓';
        setTimeout(() => (copyBtn.textContent = "COPIER L'ADRESSE"), 2000);
      } catch {
        addrInput.select();
      }
    });
    addrRow.append(addrInput, copyBtn);
    addrWrap.appendChild(addrRow);
    addrWrap.appendChild(
      el('p', 'text-[10px] font-mono text-[#64748B] break-all', `Contrat officiel USDT : ${inv.tokenContract}`),
    );

    const instr = el('ul', 'text-xs text-[#CBD5E1] space-y-1 list-disc list-inside bg-[#06080D]/60 border border-white/[0.06] rounded-lg p-3');
    for (const line of [
      `Envoyez uniquement le token officiel USDT sur le réseau ${inv.chainName}.`,
      'Tout autre token ou mauvais réseau ne sera pas validé.',
      'Collez ci-dessous l’identifiant unique (txHash) après votre envoi.',
      'Votre abonnement de 30 jours s’active automatiquement dès confirmation blockchain.',
    ]) {
      instr.appendChild(el('li', '', line));
    }

    const txForm = document.createElement('form');
    txForm.className = 'space-y-2.5 pt-2';
    txForm.appendChild(el('label', 'block text-xs font-semibold text-white', '3. Vérifier votre transaction blockchain (txHash)'));
    const txRow = el('div', 'flex flex-col sm:flex-row gap-2');
    const txInput = document.createElement('input');
    txInput.type = 'text';
    txInput.value = inv.submittedTxHash ?? '';
    txInput.placeholder = inv.network === 'TRC20' ? 'Ex: 64 caractères hex TRON...' : 'Ex: 0x... (66 caractères)';
    txInput.className = 'flex-1 min-w-0 px-3 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs font-mono text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37]';

    const verifyBtn = el(
      'button',
      'px-5 py-2.5 rounded-lg bg-[#10B981] text-[#06080D] text-xs font-extrabold hover:bg-[#34D399] transition cursor-pointer whitespace-nowrap disabled:opacity-50',
      'VÉRIFIER LA TRANSACTION',
    );
    verifyBtn.type = 'submit';
    txRow.append(txInput, verifyBtn);
    txForm.appendChild(txRow);

    if (inv.lastError) {
      txForm.appendChild(el('p', 'text-xs text-[#FCA5A5]', inv.lastError));
    }

    txForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!txInput.value.trim()) {
        showFeedback('err', 'Veuillez coller l’identifiant unique de votre transaction (txHash).');
        return;
      }
      verifyBtn.disabled = true;
      verifyBtn.textContent = 'Vérification blockchain…';
      try {
        const res = await saasApi.verifyInvoicePayment(inv.id, txInput.value.trim());
        if (res.ok) {
          showFeedback('ok', `${res.message} Redirection vers le tableau de bord Premium…`);
          setTimeout(() => options.onPaymentConfirmed(res.subscription), 1000);
        } else if (res.verificationStatus === 'PENDING_VERIFICATION') {
          showFeedback('warn', `EN ATTENTE DE VÉRIFICATION — ${res.message}`);
          options.onInvoiceCreated(res.invoice, res.subscription);
        } else {
          showFeedback('err', res.message);
          options.onInvoiceCreated(res.invoice, res.subscription);
        }
      } catch (err) {
        showFeedback('err', err instanceof Error ? err.message : 'Erreur de vérification blockchain.');
      } finally {
        verifyBtn.disabled = false;
        verifyBtn.textContent = 'VÉRIFIER LA TRANSACTION';
      }
    });

    infoCol.append(amtBox, addrWrap, instr, txForm);
    grid.append(qrCol, infoCol);
    invCard.appendChild(grid);
    wrap.appendChild(invCard);
  }

  // Recent Invoices History
  if (options.invoices.length > 0) {
    const hist = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0D1119] p-5');
    hist.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white mb-3', 'Historique des factures'));
    const tblWrap = el('div', 'overflow-x-auto');
    const tbl = el('table', 'w-full text-xs text-left');
    const thead = el('thead', 'text-[#94A3B8] border-b border-white/[0.08]');
    const tr = el('tr', '');
    for (const h of ['Date (UTC)', 'Réseau', 'Montant', 'Statut', 'Transaction']) {
      tr.appendChild(el('th', 'py-2 pr-4 font-medium', h));
    }
    thead.appendChild(tr);
    const tbody = el('tbody', 'divide-y divide-white/[0.05]');
    for (const i of options.invoices) {
      const row = el('tr', '');
      row.append(
        el('td', 'py-2.5 pr-4 font-mono text-[#CBD5E1] whitespace-nowrap', i.createdAtUtc),
        el('td', 'py-2.5 pr-4 font-semibold text-white', i.network),
        el('td', 'py-2.5 pr-4 font-mono text-[#F0D98A]', `${i.expectedAmountUsdt.toFixed(2)} USDT`),
        el('td', 'py-2.5 pr-4', undefined),
        el('td', 'py-2.5 pr-4 font-mono text-[#94A3B8]', i.submittedTxHash ? `${i.submittedTxHash.slice(0, 12)}…` : '—'),
      );
      (row.children[3] as HTMLElement).appendChild(
        el('span', `px-2 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(i.status)}`, i.status),
      );
      tbody.appendChild(row);
    }
    tbl.append(thead, tbody);
    tblWrap.appendChild(tbl);
    hist.appendChild(tblWrap);
    wrap.appendChild(hist);
  }

  return wrap;
}
