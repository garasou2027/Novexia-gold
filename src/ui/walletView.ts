import QRCode from 'qrcode';
import { el } from './dom.ts';
import { walletApi } from '../services/walletApi.ts';
import { saasApi } from '../services/saasApi.ts';
import { updateManager } from '../services/updateManager.ts';
import {
  attachLocalSignatureToTransaction,
  clearSecretBuffer,
  createLocalTronWallet,
  decryptWalletBackup,
  deriveTronWalletFromMnemonic,
  detectSecureStorageCapability,
  encryptWalletBackup,
  formatShortTronAddress,
  isValidTronAddress,
  validateLocalMnemonic,
} from '../wallet/cryptoEngine.ts';
import { explorerAddressUrl, explorerTxUrl } from '../wallet/config.ts';
import type {
  DerivedTronWallet,
  EncryptedWalletBackup,
  TronAccountBalancesDto,
  TronDepositsResponseDto,
  TronTxRecordDto,
  WalletAdminOverviewDto,
  WalletPublicConfigDto,
  WithdrawPrepareResponseDto,
} from '../wallet/types.ts';

type WalletSubTab = 'overview' | 'deposit' | 'withdraw' | 'security' | 'commissions' | 'admin';

/**
 * Reusable Admin Wallet Monitor panel — displays public wallet counts, transaction activity,
 * network availability, failed/pending counts, security alerts, and configurable commission
 * settings. NEVER displays, fetches, or stores customer private keys or recovery phrases.
 */
export async function mountWalletAdminMonitorPanel(
  container: HTMLElement,
  opts: { onUpdated?: () => void } = {},
): Promise<void> {
  container.replaceChildren(
    el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-6 text-xs text-[#94A3B8]', 'Loading TRON Nile wallet monitor...'),
  );

  let overview: WalletAdminOverviewDto;
  try {
    overview = await walletApi.getAdminOverview();
  } catch (err) {
    container.replaceChildren(
      el(
        'div',
        'rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-5 text-xs text-[#FCA5A5]',
        err instanceof Error ? err.message : 'Unable to load wallet admin monitor.',
      ),
    );
    return;
  }

  const wrap = el('div', 'space-y-5');

  // Zero-key guarantee header
  const guard = el(
    'div',
    'rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs',
  );
  guard.append(
    el(
      'span',
      'font-semibold text-[#6EE7B7]',
      'NON-CUSTODIAL ADMIN GUARANTEE · Private keys on server: 0 · Recovery phrases on server: 0 · Admin key access: DISABLED',
    ),
    el(
      'span',
      'font-mono text-[11px] px-2 py-0.5 rounded bg-[#0B0E14] text-[#F0D98A] border border-[#D4AF37]/30',
      overview.isTestnet ? 'TRON NILE TESTNET' : 'TRON MAINNET',
    ),
  );
  wrap.appendChild(guard);

  // KPIs
  const kGrid = el('div', 'grid grid-cols-2 lg:grid-cols-6 gap-3');
  const kpi = (lbl: string, val: string, cls = 'text-white') => {
    const c = el('div', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-4');
    c.append(
      el('div', 'text-[10px] uppercase tracking-wider text-[#94A3B8]', lbl),
      el('div', `font-[Manrope] text-xl font-extrabold mt-1 tabular-nums ${cls}`, val),
    );
    return c;
  };
  const hColor =
    overview.providerHealth.availability === 'ONLINE'
      ? 'text-[#6EE7B7]'
      : overview.providerHealth.availability === 'RATE_LIMITED'
        ? 'text-[#FCD34D]'
        : 'text-[#FCA5A5]';

  kGrid.append(
    kpi('Registered Wallets', String(overview.totalRegisteredWallets), 'text-[#F0D98A]'),
    kpi('Total Transactions', String(overview.totalTransactions)),
    kpi('Pending Tx', String(overview.pendingCount), 'text-[#FCD34D]'),
    kpi('Confirmed Tx', String(overview.confirmedCount), 'text-[#6EE7B7]'),
    kpi('Failed Tx', String(overview.failedCount), 'text-[#FCA5A5]'),
    kpi('Network Status', overview.providerHealth.availability, hColor),
  );
  wrap.appendChild(kGrid);

  // Provider Health Card
  const healthCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-4 space-y-2');
  const healthHdr = el('div', 'flex flex-wrap items-center justify-between gap-2');
  healthHdr.append(
    el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Blockchain Provider Availability'),
    el(
      'button',
      'px-3 py-1.5 rounded-md border border-white/[0.12] text-[11px] font-semibold text-[#CBD5E1] hover:bg-white/[0.06] cursor-pointer',
      'Refresh Health',
    ),
  );
  const refreshBtn = healthHdr.lastChild as HTMLButtonElement;
  refreshBtn.type = 'button';
  refreshBtn.addEventListener('click', () => {
    void mountWalletAdminMonitorPanel(container, opts);
  });
  healthCard.appendChild(healthHdr);

  const ph = overview.providerHealth;
  const meta = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-2 text-xs text-[#CBD5E1] font-mono');
  meta.append(
    el('div', '', `Provider: ${ph.providerName}`),
    el('div', '', `Host: ${ph.endpointHost}`),
    el('div', '', `Latency: ${ph.latencyMs !== null ? `${ph.latencyMs} ms` : '—'}`),
    el('div', '', `Latest Block: ${ph.latestBlockNumber ?? '—'}`),
    el('div', '', `Cache hits/misses: ${ph.cacheHits}/${ph.cacheMisses}`),
    el('div', '', `429 Rate-limit hits: ${ph.rateLimitHits}`),
  );
  healthCard.append(
    meta,
    el('p', 'text-[11px] text-[#94A3B8]', ph.note),
  );
  if (ph.lastError) {
    healthCard.append(el('p', 'text-[11px] text-[#FCA5A5] font-mono', `Last error: ${ph.lastError}`));
  }
  wrap.appendChild(healthCard);

  // Security Alerts
  const alertCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-4 space-y-3');
  alertCard.appendChild(
    el(
      'h3',
      'font-[Manrope] text-sm font-bold text-white',
      `Security Alerts (${overview.unresolvedAlertCount} unresolved)`,
    ),
  );
  if (overview.securityAlerts.length === 0) {
    alertCard.appendChild(el('p', 'text-xs text-[#94A3B8]', 'No wallet security alerts recorded.'));
  } else {
    const list = el('div', 'space-y-2 max-h-64 overflow-y-auto');
    for (const a of overview.securityAlerts) {
      const tone =
        a.severity === 'CRITICAL'
          ? 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]'
          : a.severity === 'WARN'
            ? 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]'
            : 'border-white/[0.1] bg-[#0B0E14] text-[#CBD5E1]';
      const row = el('div', `rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${tone}`);
      const left = el('div', 'space-y-0.5 min-w-0');
      left.append(
        el('div', 'font-mono font-semibold', `[${a.severity}] ${a.code} · ${a.createdAtUtc.slice(0, 19).replace('T', ' ')} UTC`),
        el('div', 'text-[11px] break-words', a.message),
      );
      row.appendChild(left);
      if (!a.resolved) {
        const resBtn = el('button', 'px-2.5 py-1 rounded bg-white/[0.08] hover:bg-white/[0.16] text-[10px] font-semibold text-white cursor-pointer shrink-0', 'Mark Resolved');
        resBtn.type = 'button';
        resBtn.addEventListener('click', async () => {
          resBtn.disabled = true;
          try {
            await walletApi.resolveAdminAlert(a.id);
            await mountWalletAdminMonitorPanel(container, opts);
          } catch {
            resBtn.disabled = false;
          }
        });
        row.appendChild(resBtn);
      } else {
        row.appendChild(el('span', 'text-[10px] font-mono text-[#6EE7B7]', 'RESOLVED'));
      }
      list.appendChild(row);
    }
    alertCard.appendChild(list);
  }
  wrap.appendChild(alertCard);

  // Recent Transactions (public metadata only)
  const txCard = el('section', 'rounded-xl border border-white/[0.08] bg-[#0D1119] p-4 space-y-3');
  txCard.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Recent Public Transaction Activity'));
  if (overview.recentTransactions.length === 0) {
    txCard.appendChild(el('p', 'text-xs text-[#94A3B8]', 'No transactions recorded on TRON Nile testnet yet.'));
  } else {
    const tableWrap = el('div', 'overflow-x-auto');
    const table = el('table', 'w-full text-left text-xs font-mono');
    const thead = el('thead', 'text-[10px] uppercase text-[#94A3B8] border-b border-white/[0.08]');
    const hRow = el('tr');
    for (const col of ['Type', 'Status', 'Amount (USDT)', 'User', 'From → To', 'Contract', 'TxID']) {
      hRow.appendChild(el('th', 'py-2 pr-3 font-semibold whitespace-nowrap', col));
    }
    thead.appendChild(hRow);
    const tbody = el('tbody', 'divide-y divide-white/[0.06]');
    for (const tx of overview.recentTransactions) {
      const tr = el('tr');
      const sCls =
        tx.status === 'CONFIRMED'
          ? 'text-[#6EE7B7]'
          : tx.status === 'FAILED'
            ? 'text-[#FCA5A5]'
            : 'text-[#FCD34D]';
      tr.append(
        el('td', 'py-2 pr-3 text-[#CBD5E1] whitespace-nowrap', tx.direction),
        el('td', `py-2 pr-3 font-bold whitespace-nowrap ${sCls}`, tx.duplicate ? `${tx.status} (DUP)` : tx.status),
        el('td', 'py-2 pr-3 text-[#F0D98A] tabular-nums whitespace-nowrap', tx.amountUsdt.toFixed(6)),
        el('td', 'py-2 pr-3 text-[#94A3B8] whitespace-nowrap', tx.userEmail),
        el('td', 'py-2 pr-3 text-[#CBD5E1] whitespace-nowrap', `${formatShortTronAddress(tx.from)} → ${formatShortTronAddress(tx.to)}`),
        el('td', `py-2 pr-3 whitespace-nowrap ${tx.contractVerified ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'}`, tx.contractVerified ? 'VERIFIED' : 'UNVERIFIED'),
        el('td', 'py-2 pr-3 whitespace-nowrap', formatShortTronAddress(tx.txId)),
      );
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    tableWrap.appendChild(table);
    txCard.appendChild(tableWrap);
  }
  wrap.appendChild(txCard);

  // Commission Config Card (Disabled by Default, Legal Guard)
  const commCard = el('section', 'rounded-xl border border-[#D4AF37]/30 bg-[#0D1119] p-4 space-y-3');
  commCard.append(
    el('h3', 'font-[Manrope] text-sm font-bold text-[#F0D98A]', 'Configurable Commission Module (Disabled by Default)'),
    el(
      'p',
      'text-xs text-[#94A3B8] leading-relaxed',
      'Important: Direct on-chain TRC20 deposits to a non-custodial wallet CANNOT automatically deduct a percentage. Do not enable commissions without explicit legal authorization.',
    ),
  );
  const cMsg = el('div', 'hidden px-3 py-2 rounded-lg text-xs border');
  const form = document.createElement('form');
  form.className = 'grid grid-cols-1 md:grid-cols-2 gap-3 text-xs';

  const makeInput = (labelText: string, type: string, value: string, placeholder = '') => {
    const label = el('label', 'flex flex-col gap-1 text-[#CBD5E1]');
    label.appendChild(el('span', 'text-[11px] text-[#94A3B8]', labelText));
    const input = document.createElement('input');
    input.type = type;
    input.value = value;
    input.placeholder = placeholder;
    if (type === 'number') input.step = 'any';
    input.className = 'px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-white font-mono text-xs';
    label.appendChild(input);
    return { label, input };
  };

  const pct = makeInput('Commission % (0–5%)', 'number', String(overview.commission.percent));
  const minFee = makeInput('Min Fee (USDT)', 'number', String(overview.commission.minFeeUsdt));
  const feeAddr = makeInput(
    'Future Fee Recipient (T...)',
    'text',
    overview.commission.feeRecipientAddress,
    'Optional valid TRON Base58Check address',
  );
  feeAddr.label.classList.add('md:col-span-2');

  const chkWrap = el('div', 'md:col-span-2 flex flex-col gap-2 pt-1');
  const makeCheck = (text: string, checked: boolean) => {
    const lbl = el('label', 'flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.className = 'accent-[#D4AF37]';
    lbl.append(cb, el('span', '', text));
    return { lbl, cb };
  };
  const enabledChk = makeCheck('Enable future authorized commission configuration', overview.commission.enabled);
  const legalChk = makeCheck(
    'I confirm legal & regulatory authorization has been explicitly obtained (required to enable)',
    overview.commission.legalAuthorizationConfirmed,
  );
  chkWrap.append(enabledChk.lbl, legalChk.lbl);

  const saveBtn = el('button', 'md:col-span-2 px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] font-bold text-xs cursor-pointer hover:bg-[#E5C65C]', 'Save Commission Settings');
  saveBtn.type = 'submit';
  form.append(pct.label, minFee.label, feeAddr.label, chkWrap, saveBtn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    saveBtn.disabled = true;
    cMsg.classList.add('hidden');
    try {
      await walletApi.updateAdminCommission({
        enabled: enabledChk.cb.checked,
        percent: Number(pct.input.value || 0),
        minFeeUsdt: Number(minFee.input.value || 0),
        feeRecipientAddress: feeAddr.input.value.trim(),
        legalAuthorizationConfirmed: legalChk.cb.checked,
      });
      cMsg.className = 'px-3 py-2 rounded-lg text-xs border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]';
      cMsg.textContent = 'Commission configuration saved.';
      cMsg.classList.remove('hidden');
      opts.onUpdated?.();
    } catch (err) {
      cMsg.className = 'px-3 py-2 rounded-lg text-xs border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]';
      cMsg.textContent = err instanceof Error ? err.message : 'Unable to save commission config.';
      cMsg.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
    }
  });
  commCard.append(cMsg, form);
  wrap.appendChild(commCard);

  container.replaceChildren(wrap);
}

export class NovexiaWalletViewController {
  private host: HTMLElement | null = null;
  private subTab: WalletSubTab = 'overview';
  private config: WalletPublicConfigDto | null = null;
  private activeWallet: DerivedTronWallet | null = null; // Strictly volatile JS memory ONLY
  private balances: TronAccountBalancesDto | null = null;
  private deposits: TronDepositsResponseDto | null = null;
  private txHistory: TronTxRecordDto[] = [];
  private isAdmin = false;
  private statusMsg: { kind: 'ok' | 'warn' | 'err'; text: string } | null = null;
  private preparedWithdraw: WithdrawPrepareResponseDto | null = null;
  private mnemonicAcknowledged = false;
  private showMnemonic = false;
  private disposed = false;

  async mount(container: HTMLElement): Promise<void> {
    this.host = container;
    this.disposed = false;
    container.replaceChildren(
      el('div', 'rounded-xl border border-white/[0.08] bg-[#11161F] p-8 text-sm text-[#94A3B8]', 'Loading CRYPTOSCAN IA Wallet (TRON Nile Testnet)...'),
    );
    try {
      const [cfg, me] = await Promise.all([
        walletApi.getConfig(),
        saasApi.getMe().catch(() => null),
      ]);
      if (this.disposed) return;
      this.config = cfg;
      this.isAdmin = me?.user?.role === 'ADMIN';
      if (me) {
        const hist = await walletApi.listTransactions().catch(() => null);
        if (hist) this.txHistory = hist.transactions;
      }
      this.render();
    } catch (err) {
      if (this.disposed) return;
      container.replaceChildren(
        el(
          'div',
          'rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-6 text-sm text-[#FCA5A5]',
          err instanceof Error ? err.message : 'Unable to load wallet configuration.',
        ),
      );
    }
  }

  /**
   * Immediately zeroes decrypted private key bytes from JS memory and clears recovery phrase.
   */
  private lockWallet(): void {
    if (this.activeWallet) {
      clearSecretBuffer(this.activeWallet.privateKeyBytes);
      this.activeWallet.mnemonic = undefined;
      this.activeWallet = null;
    }
    this.balances = null;
    this.deposits = null;
    this.preparedWithdraw = null;
    this.showMnemonic = false;
    this.mnemonicAcknowledged = false;
    this.statusMsg = { kind: 'ok', text: 'Wallet locked and secret key material wiped from browser memory.' };
    this.render();
  }

  dispose(): void {
    this.disposed = true;
    if (this.activeWallet) {
      clearSecretBuffer(this.activeWallet.privateKeyBytes);
      this.activeWallet.mnemonic = undefined;
      this.activeWallet = null;
    }
    this.host = null;
  }

  private async syncChainState(force = false): Promise<void> {
    if (!this.activeWallet) return;
    const addr = this.activeWallet.base58Address;
    try {
      const [bal, dep, hist] = await Promise.all([
        walletApi.getBalances(addr, force),
        walletApi.getDeposits(addr, force),
        walletApi.listTransactions().catch(() => null),
      ]);
      if (this.disposed) return;
      this.balances = bal;
      this.deposits = dep;
      if (hist) this.txHistory = hist.transactions;
      this.statusMsg = {
        kind: bal.availability === 'ONLINE' ? 'ok' : 'warn',
        text: `Synced ${addr.slice(0, 6)}...${addr.slice(-6)} via ${bal.providerName}${bal.cached ? ' (cached)' : ''}.`,
      };
    } catch (err) {
      this.statusMsg = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to reach public TRON Nile endpoint.',
      };
    }
    this.render();
  }

  private render(): void {
    if (!this.host || !this.config) return;
    const root = el('div', 'space-y-5');
    const storageInfo = detectSecureStorageCapability();

    // Persistent Testnet Banner
    const testnetBanner = el(
      'div',
      'rounded-xl border border-[#F59E0B]/45 bg-[#F59E0B]/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3',
    );
    testnetBanner.append(
      el(
        'div',
        'space-y-0.5',
      ),
    );
    const tbLeft = testnetBanner.firstChild as HTMLElement;
    tbLeft.append(
      el('div', 'text-xs font-extrabold tracking-wide text-[#FCD34D]', this.config.activeNetwork.warningBanner),
      el('div', 'text-[11px] text-[#FDE68A]/85', this.config.activeNetwork.disclaimer),
    );
    testnetBanner.appendChild(
      el(
        'span',
        'font-mono text-[10px] font-bold px-2.5 py-1 rounded-full border border-[#D4AF37]/40 bg-[#0B0E14] text-[#F0D98A] whitespace-nowrap',
        this.config.activeNetwork.chainLabel,
      ),
    );
    root.appendChild(testnetBanner);

    // WebAPK / Keystore Security Notice
    const storageNote = el(
      'div',
      'rounded-xl border border-white/[0.1] bg-[#0D1119] px-4 py-3 flex flex-wrap items-start justify-between gap-3 text-xs',
    );
    const snText = el('div', 'space-y-0.5 max-w-4xl');
    snText.append(
      el('div', 'font-bold text-white', `Storage Mode: ${storageInfo.label}`),
      el('p', 'text-[#94A3B8] leading-relaxed', storageInfo.explanation),
    );
    storageNote.appendChild(snText);
    if (this.activeWallet) {
      const lockBtn = el(
        'button',
        'px-3 py-1.5 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5] font-semibold text-xs hover:bg-[#EF4444]/20 cursor-pointer whitespace-nowrap',
        'Lock & Wipe Memory',
      );
      lockBtn.type = 'button';
      lockBtn.addEventListener('click', () => this.lockWallet());
      storageNote.appendChild(lockBtn);
    }
    root.appendChild(storageNote);

    if (this.statusMsg) {
      const tone =
        this.statusMsg.kind === 'ok'
          ? 'border-[#10B981]/35 bg-[#10B981]/10 text-[#6EE7B7]'
          : this.statusMsg.kind === 'warn'
            ? 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FCD34D]'
            : 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#FCA5A5]';
      const bar = el('div', `rounded-lg border px-4 py-2.5 text-xs flex items-center justify-between gap-2 ${tone}`);
      bar.appendChild(el('span', '', this.statusMsg.text));
      const close = el('button', 'text-sm font-bold px-2 cursor-pointer', '×');
      close.type = 'button';
      close.addEventListener('click', () => {
        this.statusMsg = null;
        this.render();
      });
      bar.appendChild(close);
      root.appendChild(bar);
    }

    // Sub-tabs
    const nav = el('div', 'flex flex-wrap gap-2 border-b border-white/[0.08] pb-3');
    const tabs: Array<{ id: WalletSubTab; label: string }> = [
      { id: 'overview', label: 'Wallet & Keys' },
      { id: 'deposit', label: 'Deposit (QR)' },
      { id: 'withdraw', label: 'Withdraw' },
      { id: 'security', label: 'Backup & Security' },
      { id: 'commissions', label: 'Commissions & Costs' },
    ];
    if (this.isAdmin) tabs.push({ id: 'admin', label: 'Admin Monitor' });

    for (const tab of tabs) {
      const active = this.subTab === tab.id;
      const btn = el(
        'button',
        `px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer transition ${
          active
            ? 'bg-[#D4AF37] text-[#06080D]'
            : 'bg-[#11161F] text-[#CBD5E1] border border-white/[0.08] hover:border-[#D4AF37]/40'
        }`,
        tab.label,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.subTab = tab.id;
        this.render();
      });
      nav.appendChild(btn);
    }
    root.appendChild(nav);

    const body = el('div', 'space-y-4');
    switch (this.subTab) {
      case 'overview':
        this.renderOverviewTab(body);
        break;
      case 'deposit':
        this.renderDepositTab(body);
        break;
      case 'withdraw':
        this.renderWithdrawTab(body);
        break;
      case 'security':
        this.renderSecurityTab(body);
        break;
      case 'commissions':
        this.renderCommissionsTab(body);
        break;
      case 'admin':
        if (this.isAdmin) {
          void mountWalletAdminMonitorPanel(body);
        }
        break;
    }
    root.appendChild(body);
    this.host.replaceChildren(root);
  }

  private renderOverviewTab(body: HTMLElement): void {
    if (!this.activeWallet) {
      const grid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');

      // Create Card
      const createCard = el('section', 'rounded-xl border border-[#D4AF37]/30 bg-[#11161F] p-5 space-y-4');
      createCard.append(
        el('h2', 'font-[Manrope] text-lg font-extrabold text-white', 'Create Local Non-Custodial Wallet'),
        el(
          'p',
          'text-xs text-[#94A3B8] leading-relaxed',
          'Generates a standard BIP39 recovery phrase and TRON TRC20 keypair (m/44\'/195\'/0\'/0/0) strictly inside your browser memory. Nothing secret is uploaded or saved to localStorage.',
        ),
      );
      const createRow = el('div', 'flex flex-wrap gap-2');
      const gen12 = el('button', 'px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer hover:bg-[#E5C65C]', 'Generate 12-Word Wallet');
      gen12.type = 'button';
      gen12.addEventListener('click', () => this.handleCreateWallet(12));
      const gen24 = el('button', 'px-4 py-2.5 rounded-lg border border-white/[0.14] text-[#CBD5E1] text-xs font-semibold cursor-pointer hover:bg-white/[0.06]', 'Generate 24-Word Wallet');
      gen24.type = 'button';
      gen24.addEventListener('click', () => this.handleCreateWallet(24));
      createRow.append(gen12, gen24);
      createCard.appendChild(createRow);

      // Import Card
      const importCard = el('section', 'rounded-xl border border-white/[0.1] bg-[#11161F] p-5 space-y-4');
      importCard.append(
        el('h2', 'font-[Manrope] text-lg font-extrabold text-white', 'Restore Existing Wallet'),
        el('p', 'text-xs text-[#94A3B8]', 'Import locally from a 12/24-word recovery phrase or an AES-256-GCM encrypted backup JSON file.'),
      );
      const ta = document.createElement('textarea');
      ta.rows = 3;
      ta.placeholder = 'Enter 12 or 24 recovery words separated by spaces (stays in memory only)';
      ta.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs font-mono text-white';
      const impBtn = el('button', 'px-4 py-2 rounded-lg bg-white/[0.1] hover:bg-white/[0.16] text-xs font-bold text-white cursor-pointer', 'Restore From Phrase');
      impBtn.type = 'button';
      impBtn.addEventListener('click', () => {
        const phrase = ta.value.trim();
        if (!validateLocalMnemonic(phrase)) {
          this.statusMsg = { kind: 'err', text: 'Invalid BIP39 recovery phrase. Please verify word spelling and count.' };
          this.render();
          return;
        }
        this.activeWallet = deriveTronWalletFromMnemonic(phrase, true);
        ta.value = '';
        this.mnemonicAcknowledged = true;
        this.statusMsg = { kind: 'ok', text: `Restored wallet ${formatShortTronAddress(this.activeWallet.base58Address)} locally in memory.` };
        void walletApi.registerPublicWallet(this.activeWallet.base58Address, 'Restored TRC20').catch(() => undefined);
        void this.syncChainState(false);
        this.render();
      });

      const fileLbl = el('label', 'inline-block px-4 py-2 rounded-lg border border-[#D4AF37]/40 text-[#F0D98A] text-xs font-semibold cursor-pointer hover:bg-[#D4AF37]/10');
      fileLbl.textContent = 'Restore Encrypted Backup (.json)';
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '.json,application/json';
      fileInput.className = 'hidden';
      const pwInput = document.createElement('input');
      pwInput.type = 'password';
      pwInput.placeholder = 'Backup password';
      pwInput.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs text-white';
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text()) as EncryptedWalletBackup;
          const restored = await decryptWalletBackup(parsed, pwInput.value);
          this.activeWallet = restored;
          this.mnemonicAcknowledged = true;
          pwInput.value = '';
          this.statusMsg = { kind: 'ok', text: `Decrypted & restored ${formatShortTronAddress(restored.base58Address)} locally.` };
          void walletApi.registerPublicWallet(restored.base58Address, 'Restored Backup').catch(() => undefined);
          void this.syncChainState(false);
          this.render();
        } catch (err) {
          this.statusMsg = { kind: 'err', text: err instanceof Error ? err.message : 'Unable to decrypt backup file.' };
          this.render();
        }
      });
      fileLbl.appendChild(fileInput);
      importCard.append(ta, impBtn, el('hr', 'border-white/[0.08]'), pwInput, fileLbl);

      grid.append(createCard, importCard);
      body.appendChild(grid);
      return;
    }

    // Active wallet summary
    const wallet = this.activeWallet;
    const topCard = el('section', 'rounded-xl border border-[#D4AF37]/35 bg-[#11161F] p-5 space-y-4');
    const hdr = el('div', 'flex flex-wrap items-center justify-between gap-3');
    const addrBlock = el('div', 'space-y-1');
    addrBlock.append(
      el('div', 'text-[10px] uppercase tracking-wider text-[#94A3B8]', 'Active TRON Nile Address (Public)'),
      el('div', 'font-mono text-sm md:text-base font-bold text-[#F0D98A] break-all', wallet.base58Address),
      el('div', 'text-[11px] font-mono text-[#94A3B8]', `Path: ${wallet.derivationPath} · Official USDT Contract: ${this.config!.activeNetwork.usdtContractAddress}`),
    );
    const actions = el('div', 'flex flex-wrap gap-2');
    const copyBtn = el('button', 'px-3 py-2 rounded-lg border border-white/[0.14] text-xs font-semibold text-white cursor-pointer hover:bg-white/[0.06]', 'Copy Address');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => {
      void navigator.clipboard?.writeText(wallet.base58Address);
      this.statusMsg = { kind: 'ok', text: 'Public TRON address copied to clipboard.' };
      this.render();
    });
    const syncBtn = el('button', 'px-3 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-bold cursor-pointer hover:bg-[#E5C65C]', 'Sync Live Balances');
    syncBtn.type = 'button';
    syncBtn.addEventListener('click', () => {
      void this.syncChainState(true);
    });
    const expLink = document.createElement('a');
    expLink.href = explorerAddressUrl(this.config!.activeNetwork.id, wallet.base58Address);
    expLink.target = '_blank';
    expLink.rel = 'noopener noreferrer';
    expLink.className = 'px-3 py-2 rounded-lg border border-white/[0.14] text-xs font-semibold text-[#CBD5E1] hover:bg-white/[0.06]';
    expLink.textContent = 'View on NileScan';
    actions.append(copyBtn, syncBtn, expLink);
    hdr.append(addrBlock, actions);
    topCard.appendChild(hdr);

    // Real Balances Grid (never fabricated)
    const bGrid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
    const balBox = (lbl: string, val: string, sub: string) => {
      const c = el('div', 'rounded-lg border border-white/[0.08] bg-[#0B0E14] p-3.5');
      c.append(
        el('div', 'text-[10px] uppercase text-[#94A3B8]', lbl),
        el('div', 'font-[Manrope] text-xl font-extrabold text-white mt-1 tabular-nums', val),
        el('div', 'text-[10px] font-mono text-[#94A3B8] mt-0.5', sub),
      );
      return c;
    };
    bGrid.append(
      balBox(
        'USDT TRC20 (Testnet)',
        this.balances ? this.balances.usdtBalance.toFixed(6) : '—',
        this.balances ? `On-chain (${this.balances.providerName})` : 'Click Sync Live Balances',
      ),
      balBox(
        'TRX (Gas / Fees)',
        this.balances ? this.balances.trxBalance.toFixed(4) : '—',
        this.balances ? (this.balances.accountActivated ? 'Account Activated' : 'Not Activated Yet') : 'Needed for TRC20 tx fees',
      ),
      balBox(
        'Available Energy',
        this.balances ? String(this.balances.energyAvailable) : '—',
        'Smart contract execution',
      ),
      balBox(
        'Available Bandwidth',
        this.balances ? String(this.balances.bandwidthAvailable) : '—',
        'Transaction size resource',
      ),
    );
    topCard.appendChild(bGrid);
    body.appendChild(topCard);

    // Recovery Phrase Backup Prompt (if newly generated)
    if (wallet.mnemonic && !this.mnemonicAcknowledged) {
      const warn = el('section', 'rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-5 space-y-3');
      warn.append(
        el('h3', 'font-[Manrope] text-sm font-bold text-[#FCA5A5]', 'Save Your Recovery Phrase Now (Shown Only in Memory)'),
        el(
          'p',
          'text-xs text-[#FECACA]/90',
          'Write these words offline or download an AES-256-GCM encrypted backup in "Backup & Security". CRYPTOSCAN IA SIGNAL TRADING does NOT store this phrase anywhere.',
        ),
      );
      const toggleBtn = el('button', 'px-3 py-1.5 rounded bg-white/[0.1] text-xs font-semibold text-white cursor-pointer', this.showMnemonic ? 'Hide Words' : 'Reveal Recovery Phrase');
      toggleBtn.type = 'button';
      toggleBtn.addEventListener('click', () => {
        this.showMnemonic = !this.showMnemonic;
        this.render();
      });
      warn.appendChild(toggleBtn);
      if (this.showMnemonic) {
        const phraseBox = el('div', 'rounded-lg bg-[#06080D] border border-white/[0.15] p-4 font-mono text-sm text-[#F0D98A] leading-relaxed select-all', wallet.mnemonic);
        warn.appendChild(phraseBox);
      }
      const ackBtn = el('button', 'ml-2 px-3 py-1.5 rounded bg-[#10B981] text-[#06080D] text-xs font-bold cursor-pointer', 'I Have Backed It Up');
      ackBtn.type = 'button';
      ackBtn.addEventListener('click', () => {
        this.mnemonicAcknowledged = true;
        this.showMnemonic = false;
        this.render();
      });
      warn.appendChild(ackBtn);
      body.appendChild(warn);
    }

    // Recent user transactions
    const txBox = el('section', 'rounded-xl border border-white/[0.08] bg-[#11161F] p-5 space-y-3');
    txBox.appendChild(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Recorded Wallet Transactions'));
    if (this.txHistory.length === 0) {
      txBox.appendChild(el('p', 'text-xs text-[#94A3B8]', 'No transactions recorded yet on TRON Nile testnet.'));
    } else {
      const list = el('div', 'space-y-2');
      for (const tx of this.txHistory.slice(0, 15)) {
        const row = el('div', 'rounded-lg border border-white/[0.08] bg-[#0B0E14] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-mono');
        const cls = tx.status === 'CONFIRMED' ? 'text-[#6EE7B7]' : tx.status === 'FAILED' ? 'text-[#FCA5A5]' : 'text-[#FCD34D]';
        row.append(
          el('span', 'text-[#CBD5E1]', `${tx.direction} · ${tx.amountUsdt.toFixed(6)} USDT`),
          el('span', `font-bold ${cls}`, tx.duplicate ? `${tx.status} · DUPLICATE` : tx.status),
        );
        const a = document.createElement('a');
        a.href = explorerTxUrl(tx.network, tx.txId);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.className = 'text-[#F0D98A] underline';
        a.textContent = formatShortTronAddress(tx.txId);
        row.appendChild(a);
        list.appendChild(row);
      }
      txBox.appendChild(list);
    }
    body.appendChild(txBox);
  }

  private handleCreateWallet(wordCount: 12 | 24): void {
    const w = createLocalTronWallet(wordCount);
    this.activeWallet = w;
    this.mnemonicAcknowledged = false;
    this.showMnemonic = false;
    this.statusMsg = {
      kind: 'ok',
      text: `Created new ${wordCount}-word non-custodial TRON Nile wallet locally in memory.`,
    };
    void walletApi.registerPublicWallet(w.base58Address, `TRC20 ${wordCount}w`).catch(() => undefined);
    void this.syncChainState(false);
    this.render();
  }

  private renderDepositTab(body: HTMLElement): void {
    if (!this.activeWallet) {
      body.appendChild(
        el('div', 'rounded-xl border border-white/[0.1] bg-[#11161F] p-6 text-xs text-[#94A3B8]', 'Create or restore a wallet first in "Wallet & Keys" to view your personal TRON Nile receiving address and QR code.'),
      );
      return;
    }
    const addr = this.activeWallet.base58Address;
    const grid = el('div', 'grid grid-cols-1 lg:grid-cols-3 gap-4');

    const qrCard = el('section', 'rounded-xl border border-[#D4AF37]/30 bg-[#11161F] p-5 flex flex-col items-center gap-3 text-center');
    qrCard.append(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Receive USDT TRC20 (Nile Testnet)'));
    const canvas = document.createElement('canvas');
    canvas.className = 'rounded-lg bg-white p-2';
    void QRCode.toCanvas(canvas, addr, { width: 196, margin: 1 });
    qrCard.append(
      canvas,
      el('div', 'font-mono text-xs text-[#F0D98A] break-all select-all', addr),
      el('div', 'text-[10px] text-[#94A3B8]', `Official Nile USDT Contract: ${this.config!.activeNetwork.usdtContractAddress}`),
    );
    const copyBtn = el('button', 'px-4 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-bold cursor-pointer', 'Copy Receiving Address');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => {
      void navigator.clipboard?.writeText(addr);
      this.statusMsg = { kind: 'ok', text: 'Receiving address copied.' };
      this.render();
    });
    qrCard.appendChild(copyBtn);

    const listCard = el('section', 'lg:col-span-2 rounded-xl border border-white/[0.1] bg-[#11161F] p-5 space-y-3');
    const hdr = el('div', 'flex items-center justify-between gap-2');
    hdr.append(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Verified Incoming USDT TRC20 Monitor'));
    const checkBtn = el('button', 'px-3 py-1.5 rounded-lg bg-white/[0.1] hover:bg-white/[0.16] text-xs font-semibold text-white cursor-pointer', 'Check Deposits Now');
    checkBtn.type = 'button';
    checkBtn.addEventListener('click', () => void this.syncChainState(true));
    hdr.appendChild(checkBtn);
    listCard.appendChild(hdr);

    if (!this.deposits || this.deposits.transfers.length === 0) {
      listCard.appendChild(el('p', 'text-xs text-[#94A3B8]', 'No verified incoming USDT TRC20 transfers found yet on TRON Nile testnet.'));
    } else {
      for (const tx of this.deposits.transfers) {
        const row = el('div', 'rounded-lg border border-white/[0.08] bg-[#0B0E14] p-3 text-xs space-y-1 font-mono');
        const badges = el('div', 'flex flex-wrap gap-1.5 text-[10px]');
        badges.append(
          el('span', `px-1.5 py-0.5 rounded ${tx.contractVerified ? 'bg-[#10B981]/20 text-[#6EE7B7]' : 'bg-[#EF4444]/20 text-[#FCA5A5]'}`, tx.contractVerified ? 'OFFICIAL CONTRACT' : 'UNVERIFIED CONTRACT'),
          el('span', `px-1.5 py-0.5 rounded ${tx.recipientVerified ? 'bg-[#10B981]/20 text-[#6EE7B7]' : 'bg-[#EF4444]/20 text-[#FCA5A5]'}`, tx.recipientVerified ? 'RECIPIENT MATCH' : 'MISMATCH'),
          el('span', 'px-1.5 py-0.5 rounded bg-white/[0.08] text-[#CBD5E1]', tx.status),
        );
        if (tx.duplicate) {
          badges.appendChild(el('span', 'px-1.5 py-0.5 rounded bg-[#F59E0B]/20 text-[#FCD34D]', 'DUPLICATE'));
        }
        row.append(
          el('div', 'flex items-center justify-between text-[#F0D98A] font-bold', `+${tx.amountUsdt.toFixed(6)} USDT`),
          badges,
          el('div', 'text-[10px] text-[#94A3B8]', `From: ${tx.from} · ${tx.blockTimestampUtc.slice(0, 19).replace('T', ' ')} UTC`),
        );
        listCard.appendChild(row);
      }
    }
    listCard.appendChild(
      el('p', 'text-[11px] text-[#94A3B8]', 'Balances are always read live from the public blockchain adapter and never fabricated. Direct deposits cannot auto-deduct a commission.'),
    );

    grid.append(qrCard, listCard);
    body.appendChild(grid);
  }

  private renderWithdrawTab(body: HTMLElement): void {
    if (!this.activeWallet) {
      body.appendChild(
        el('div', 'rounded-xl border border-white/[0.1] bg-[#11161F] p-6 text-xs text-[#94A3B8]', 'Create or restore a wallet first to prepare and locally sign withdrawals.'),
      );
      return;
    }
    const card = el('section', 'rounded-xl border border-white/[0.1] bg-[#11161F] p-5 space-y-4 max-w-2xl');
    card.append(
      el('h2', 'font-[Manrope] text-base font-extrabold text-white', 'Withdraw USDT TRC20 (Local Signing Required)'),
      el('p', 'text-xs text-[#94A3B8]', 'Transactions are built unsigned on the server, previewed with fee estimates, explicitly approved by you, and signed strictly inside your browser memory.'),
    );

    const form = document.createElement('form');
    form.className = 'space-y-3 text-xs';
    const toIn = document.createElement('input');
    toIn.type = 'text';
    toIn.placeholder = 'Recipient TRON address (T..., 34 chars)';
    toIn.className = 'w-full px-3 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-white font-mono text-xs';
    const amtIn = document.createElement('input');
    amtIn.type = 'text';
    amtIn.placeholder = 'Amount in USDT (up to 6 decimals)';
    amtIn.className = 'w-full px-3 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-white font-mono text-xs';

    const prepBtn = el('button', 'px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#06080D] font-extrabold text-xs cursor-pointer', 'Preview & Estimate Fees');
    prepBtn.type = 'submit';
    form.append(
      el('label', 'block text-[#94A3B8]', 'Recipient Address'),
      toIn,
      el('label', 'block text-[#94A3B8]', 'USDT Amount'),
      amtIn,
      prepBtn,
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const recipient = toIn.value.trim();
      if (!isValidTronAddress(recipient)) {
        this.statusMsg = { kind: 'err', text: 'Recipient address failed TRON Base58Check validation.' };
        this.render();
        return;
      }
      prepBtn.disabled = true;
      try {
        this.preparedWithdraw = await walletApi.prepareWithdrawal({
          from: this.activeWallet!.base58Address,
          to: recipient,
          amountUsdt: amtIn.value.trim(),
        });
        this.statusMsg = { kind: 'ok', text: 'Transaction preview ready. Review carefully before confirming & signing locally.' };
      } catch (err) {
        this.preparedWithdraw = null;
        this.statusMsg = { kind: 'err', text: err instanceof Error ? err.message : 'Unable to prepare transaction.' };
      }
      this.render();
    });
    card.appendChild(form);

    // Explicit User Confirmation Preview
    if (this.preparedWithdraw) {
      const p = this.preparedWithdraw;
      const fe = p.feeEstimate;
      const preview = el('div', 'rounded-xl border border-[#D4AF37]/45 bg-[#0B0E14] p-4 space-y-3 text-xs font-mono');
      preview.append(
        el('div', 'text-sm font-bold text-[#F0D98A] font-[Manrope]', 'Confirm Transaction Before Local Signing'),
        el('div', 'text-[#CBD5E1] break-all', `From: ${p.from}`),
        el('div', 'text-[#CBD5E1] break-all', `To:   ${p.to}`),
        el('div', 'text-[#F0D98A] font-bold', `Amount: ${p.amountUsdt.toFixed(6)} USDT`),
        el('div', 'text-[#94A3B8]', `Est. Bandwidth: ${fe.estimatedBandwidth} · Est. Energy: ${fe.estimatedEnergy}`),
        el('div', fe.hasEnoughTrxForFee ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]', `Est. Fee: ~${fe.estimatedFeeTrx.toFixed(4)} TRX (Balance: ${fe.senderTrxBalance.toFixed(4)} TRX)`),
        el('div', fe.hasEnoughUsdt ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]', `USDT Balance: ${fe.senderUsdtBalance.toFixed(6)} USDT`),
        el('p', 'text-[11px] text-[#FDE68A] font-sans', p.warning),
      );
      const btnRow = el('div', 'flex flex-wrap gap-2');
      const signBtn = el('button', 'px-4 py-2 rounded-lg bg-[#10B981] text-[#06080D] font-extrabold text-xs cursor-pointer disabled:opacity-40', 'Approve, Sign Locally & Broadcast');
      signBtn.type = 'button';
      signBtn.disabled = !fe.hasEnoughTrxForFee || !fe.hasEnoughUsdt;
      signBtn.addEventListener('click', async () => {
        if (!this.activeWallet) return;
        signBtn.disabled = true;
        updateManager.setFinancialOperationActive(true);
        try {
          const signedTx = attachLocalSignatureToTransaction(p.unsignedTx, this.activeWallet.privateKeyBytes);
          const res = await walletApi.broadcastWithdrawal({
            signedTx,
            from: p.from,
            to: p.to,
            amountUnits: p.amountUnits,
            feeTrxEstimated: fe.estimatedFeeTrx,
          });
          this.preparedWithdraw = null;
          this.statusMsg = res.success
            ? { kind: 'ok', text: `Broadcast submitted (PENDING): ${res.txId}` }
            : { kind: 'err', text: `Broadcast rejected: ${res.errorMessage || 'Unknown error'}` };
          void this.syncChainState(true);
        } catch (err) {
          this.statusMsg = { kind: 'err', text: err instanceof Error ? err.message : 'Signing or broadcast failed.' };
          this.render();
        } finally {
          updateManager.setFinancialOperationActive(false);
        }
      });
      const cancelBtn = el('button', 'px-4 py-2 rounded-lg border border-white/[0.14] text-[#CBD5E1] text-xs cursor-pointer', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => {
        this.preparedWithdraw = null;
        this.render();
      });
      btnRow.append(signBtn, cancelBtn);
      preview.appendChild(btnRow);
      card.appendChild(preview);
    }

    body.appendChild(card);
  }

  private renderSecurityTab(body: HTMLElement): void {
    const grid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');

    const backupCard = el('section', 'rounded-xl border border-[#D4AF37]/30 bg-[#11161F] p-5 space-y-3');
    backupCard.append(
      el('h3', 'font-[Manrope] text-sm font-bold text-white', 'AES-256-GCM Encrypted Wallet Backup'),
      el('p', 'text-xs text-[#94A3B8]', 'Encrypts your recovery phrase locally using PBKDF2-SHA256 (310,000 iterations) + AES-256-GCM and downloads a portable JSON file.'),
    );
    if (!this.activeWallet?.mnemonic) {
      backupCard.appendChild(el('p', 'text-xs text-[#FCD34D]', 'Create or restore a wallet with a mnemonic first to export an encrypted backup.'));
    } else {
      const pw = document.createElement('input');
      pw.type = 'password';
      pw.placeholder = 'Encryption password (min 8 chars)';
      pw.className = 'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs text-white';
      const dlBtn = el('button', 'px-4 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer', 'Download Encrypted Backup');
      dlBtn.type = 'button';
      dlBtn.addEventListener('click', async () => {
        try {
          const backup = await encryptWalletBackup({
            mnemonic: this.activeWallet!.mnemonic!,
            password: pw.value,
            network: this.config!.activeNetwork.id,
          });
          const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `novexia-tron-${backup.base58Address.slice(0, 8)}.backup.json`;
          a.click();
          URL.revokeObjectURL(url);
          pw.value = '';
          this.statusMsg = { kind: 'ok', text: 'Encrypted backup file generated locally and downloaded.' };
          this.render();
        } catch (err) {
          this.statusMsg = { kind: 'err', text: err instanceof Error ? err.message : 'Encryption failed.' };
          this.render();
        }
      });
      backupCard.append(pw, dlBtn);
    }

    const stagesCard = el('section', 'rounded-xl border border-white/[0.1] bg-[#11161F] p-5 space-y-3');
    stagesCard.append(el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Development Stages & Mainnet Lock'));
    for (const s of this.config!.stageChecklist) {
      const badgeCls =
        s.status === 'IMPLEMENTED'
          ? 'text-[#6EE7B7] bg-[#10B981]/15 border-[#10B981]/30'
          : s.status === 'PENDING_EXTERNAL'
            ? 'text-[#FCD34D] bg-[#F59E0B]/15 border-[#F59E0B]/30'
            : 'text-[#FCA5A5] bg-[#EF4444]/15 border-[#EF4444]/30';
      const item = el('div', 'rounded-lg border border-white/[0.08] bg-[#0B0E14] p-3 space-y-1');
      const top = el('div', 'flex items-center justify-between gap-2 text-xs');
      top.append(
        el('span', 'font-bold text-white', `Stage ${s.stage}: ${s.title}`),
        el('span', `px-2 py-0.5 rounded border text-[10px] font-mono ${badgeCls}`, s.status),
      );
      item.append(top, el('p', 'text-[11px] text-[#94A3B8]', s.detail));
      stagesCard.appendChild(item);
    }

    grid.append(backupCard, stagesCard);
    body.appendChild(grid);
  }

  private renderCommissionsTab(body: HTMLElement): void {
    const cfg = this.config!;
    const grid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');

    const commCard = el('section', 'rounded-xl border border-white/[0.1] bg-[#11161F] p-5 space-y-3');
    commCard.append(
      el('h3', 'font-[Manrope] text-sm font-bold text-white', 'Commission Policy'),
      el('div', 'text-xs font-mono text-[#F0D98A]', `Status: ${cfg.commission.enabled ? `ACTIVE (${cfg.commission.percent}%)` : 'DISABLED (DEFAULT)'}`),
      el('p', 'text-xs text-[#94A3B8] leading-relaxed', cfg.commission.policyNote),
      el('p', 'text-xs text-[#FCA5A5]', 'No automatic commission is charged to customers.'),
    );

    const costCard = el('section', 'rounded-xl border border-[#10B981]/30 bg-[#11161F] p-5 space-y-3');
    costCard.append(
      el('h3', 'font-[Manrope] text-sm font-bold text-[#6EE7B7]', 'Free Edition Cost Breakdown'),
      el('div', 'text-xs font-mono text-white', `Mandatory Monthly Cost: $${cfg.costSummary.mandatoryMonthlyCostUsd} USD (Open-Source + Nile Public Endpoint)`),
      el('div', 'text-[11px] font-semibold text-[#CBD5E1] pt-1', 'Optional Future Costs (Mainnet / Scale):'),
    );
    const ul = el('ul', 'list-disc pl-5 text-xs text-[#94A3B8] space-y-1');
    for (const c of cfg.costSummary.optionalFutureCosts) {
      ul.appendChild(el('li', '', c));
    }
    costCard.appendChild(ul);

    grid.append(commCard, costCard);
    body.appendChild(grid);
  }
}
