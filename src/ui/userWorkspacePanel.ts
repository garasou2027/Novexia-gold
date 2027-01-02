import { el } from './dom.ts';
import {
  auth,
  reloadFirebaseUser,
  resendFirebaseVerification,
} from '../firebase.ts';
import {
  createTradePlan,
  createTradingAccount,
  createTradingHistoryEntry,
  deleteRiskReport,
  deleteTradePlan,
  deleteTradingAccount,
  deleteTradingHistoryEntry,
  exportUserDataJson,
  fetchRiskReports,
  fetchTradePlans,
  fetchTradingAccounts,
  fetchTradingHistory,
  fetchWorkspaceSettings,
  generateRiskReport,
  saveWorkspaceSettings,
  syncFirebaseUserProfile,
  type AccountType,
  type BaseCurrency,
  type MarketType,
  type PlanDirection,
  type PlanStatus,
  type RiskReportDto,
  type TradeDirection,
  type TradePlanDto,
  type TradeResult,
  type TradingAccountDto,
  type TradingHistoryDto,
  type UserSettingsDto,
  type WorkspaceLanguage,
  type WorkspaceTimeframe,
} from '../services/userWorkspaceService.ts';

type WorkspaceTab = 'settings' | 'accounts' | 'plans' | 'history' | 'risk';

const INPUT_CLS =
  'w-full px-3 py-2 rounded-lg bg-[#06080D] border border-white/[0.14] text-xs text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37]';
const BTN_GOLD =
  'px-3.5 py-2 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold hover:bg-[#E5C65C] cursor-pointer disabled:opacity-50 whitespace-nowrap';
const BTN_GHOST =
  'px-3 py-1.5 rounded-lg border border-white/[0.14] text-[#CBD5E1] text-xs font-semibold hover:border-[#D4AF37]/50 hover:text-[#F0D98A] cursor-pointer disabled:opacity-50 whitespace-nowrap';
const BTN_DANGER =
  'px-2.5 py-1 rounded-md border border-[#EF4444]/40 text-[#FCA5A5] text-[11px] font-semibold hover:bg-[#EF4444]/10 cursor-pointer';

function mkField(label: string, control: HTMLElement): HTMLElement {
  const f = el('div', 'space-y-1');
  f.append(el('label', 'block text-[11px] text-[#94A3B8]', label), control);
  return f;
}

function mkSelect<T extends string>(options: readonly T[], value: T): HTMLSelectElement {
  const s = document.createElement('select');
  s.className = INPUT_CLS;
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o;
    opt.textContent = o;
    opt.selected = o === value;
    s.appendChild(opt);
  }
  return s;
}

function mkInput(type: string, value: string, placeholder = ''): HTMLInputElement {
  const inp = document.createElement('input');
  inp.type = type;
  inp.value = value;
  inp.placeholder = placeholder;
  inp.className = INPUT_CLS;
  return inp;
}

export function mountUserWorkspacePanel(options: { userFullName: string }): HTMLElement {
  const root = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0D1119] p-5 sm:p-6 space-y-4');

  // Header + Export button
  const head = el('div', 'flex flex-wrap items-center justify-between gap-3');
  const titleWrap = el('div', 'space-y-0.5');
  titleWrap.append(
    el('h2', 'font-[Manrope] text-lg font-extrabold text-white', 'Espace Personnel Firebase'),
    el(
      'p',
      'text-xs text-[#94A3B8]',
      'Paramètres, comptes de trading, plans, historique et rapports de risque strictement isolés par utilisateur.',
    ),
  );
  const exportBtn = el('button', BTN_GOLD, 'Exporter mes données (JSON)');
  exportBtn.type = 'button';
  exportBtn.setAttribute('data-workspace-export', '1');
  head.append(titleWrap, exportBtn);
  root.appendChild(head);

  // Alert box
  const alertBox = el('div', 'hidden text-xs px-3 py-2 rounded-lg border');
  const setAlert = (kind: 'ok' | 'err' | 'info' | 'clear', text = '') => {
    if (kind === 'clear') {
      alertBox.className = 'hidden text-xs px-3 py-2 rounded-lg border';
      alertBox.textContent = '';
      return;
    }
    alertBox.className =
      kind === 'ok'
        ? 'text-xs px-3 py-2 rounded-lg border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
        : kind === 'info'
          ? 'text-xs px-3 py-2 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A]'
          : 'text-xs px-3 py-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]';
    alertBox.textContent = text;
  };
  root.appendChild(alertBox);

  // Email verification banner when Firebase user exists and is not verified
  const verifyHost = el('div', '');
  const renderVerifyBanner = () => {
    verifyHost.replaceChildren();
    const u = auth.currentUser;
    if (!u || u.emailVerified) return;
    const bar = el(
      'div',
      'rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[#FCD34D]',
    );
    bar.appendChild(
      el(
        'span',
        'leading-snug',
        'Votre e-mail Firebase n’est pas encore vérifié. La synchronisation directe Firestore sera activée après vérification.',
      ),
    );
    const acts = el('div', 'flex flex-wrap gap-2');
    const resendBtn = el('button', BTN_GHOST, 'Renvoyer l’e-mail');
    resendBtn.type = 'button';
    resendBtn.addEventListener('click', async () => {
      resendBtn.disabled = true;
      try {
        await resendFirebaseVerification();
        setAlert('ok', 'E-mail de vérification Firebase renvoyé.');
      } catch (err) {
        setAlert('err', err instanceof Error ? err.message : 'Impossible de renvoyer l’e-mail.');
      } finally {
        resendBtn.disabled = false;
      }
    });
    const checkBtn = el('button', BTN_GOLD, 'Vérifier maintenant');
    checkBtn.type = 'button';
    checkBtn.addEventListener('click', async () => {
      checkBtn.disabled = true;
      try {
        const refreshed = await reloadFirebaseUser();
        if (refreshed?.emailVerified) {
          await syncFirebaseUserProfile(options.userFullName);
          renderVerifyBanner();
          setAlert('ok', 'E-mail vérifié ! Synchronisation directe Firestore activée.');
        } else {
          setAlert('info', 'Pas encore vérifié. Cliquez sur le lien reçu par e-mail puis réessayez.');
        }
      } catch (err) {
        setAlert('err', err instanceof Error ? err.message : 'Erreur de vérification.');
      } finally {
        checkBtn.disabled = false;
      }
    });
    acts.append(resendBtn, checkBtn);
    bar.appendChild(acts);
    verifyHost.appendChild(bar);
  };
  renderVerifyBanner();
  root.appendChild(verifyHost);

  exportBtn.addEventListener('click', async () => {
    exportBtn.disabled = true;
    setAlert('clear');
    try {
      await exportUserDataJson();
      setAlert('ok', 'Export JSON téléchargé avec succès.');
    } catch (err) {
      setAlert('err', err instanceof Error ? err.message : 'Échec de l’export JSON.');
    } finally {
      exportBtn.disabled = false;
    }
  });

  // State
  let activeTab: WorkspaceTab = 'settings';
  let settings: UserSettingsDto | null = null;
  let accounts: TradingAccountDto[] = [];
  let plans: TradePlanDto[] = [];
  let history: TradingHistoryDto[] = [];
  let reports: RiskReportDto[] = [];
  let loaded = false;

  // Tabs
  const tabs: Array<{ id: WorkspaceTab; label: string }> = [
    { id: 'settings', label: 'Paramètres' },
    { id: 'accounts', label: 'Comptes' },
    { id: 'plans', label: 'Plans de trade' },
    { id: 'history', label: 'Historique' },
    { id: 'risk', label: 'Rapports de risque' },
  ];
  const tabBar = el('div', 'flex flex-wrap gap-1.5 border-b border-white/[0.08] pb-3');
  const body = el('div', 'space-y-4');

  const renderTabs = () => {
    tabBar.replaceChildren();
    for (const t of tabs) {
      const b = el(
        'button',
        t.id === activeTab
          ? 'px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#06080D] text-xs font-extrabold cursor-pointer whitespace-nowrap'
          : 'px-3 py-1.5 rounded-lg border border-white/[0.12] text-[#CBD5E1] text-xs font-semibold hover:border-[#D4AF37]/50 hover:text-[#F0D98A] cursor-pointer whitespace-nowrap',
        t.label,
      );
      b.type = 'button';
      b.setAttribute('data-workspace-tab', t.id);
      b.addEventListener('click', () => {
        activeTab = t.id;
        setAlert('clear');
        renderTabs();
        renderBody();
      });
      tabBar.appendChild(b);
    }
  };

  const renderAccountOptions = (sel: HTMLSelectElement) => {
    sel.replaceChildren();
    if (accounts.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Créez d’abord un compte';
      sel.appendChild(opt);
      return;
    }
    for (const a of accounts) {
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = `${a.label} (${a.brokerName})`;
      sel.appendChild(opt);
    }
  };

  const renderSettingsTab = () => {
    const s = settings ?? {
      id: 'preferences' as const,
      userId: '',
      language: 'fr' as WorkspaceLanguage,
      preferredTimeframe: 'M15' as WorkspaceTimeframe,
      timezone: 'Africa/Algiers',
      defaultSymbol: 'XAUUSD',
      riskPerTradePct: 1,
      notificationsEnabled: true,
      updatedAtUtc: '',
    };
    const form = el('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3');
    const langSel = mkSelect(['fr', 'en', 'ar', 'es', 'de', 'ru', 'zh'] as const, s.language);
    const tfSel = mkSelect(['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const, s.preferredTimeframe);
    const tzInp = mkInput('text', s.timezone, 'Africa/Algiers');
    const symInp = mkInput('text', s.defaultSymbol, 'XAUUSD');
    const riskInp = mkInput('number', String(s.riskPerTradePct), '1');
    riskInp.step = '0.1';
    riskInp.min = '0.1';
    riskInp.max = '10';
    const notifWrap = el('label', 'flex items-center gap-2 pt-5 text-xs text-[#CBD5E1] cursor-pointer');
    const notifCb = document.createElement('input');
    notifCb.type = 'checkbox';
    notifCb.checked = s.notificationsEnabled;
    notifCb.className = 'accent-[#D4AF37]';
    notifWrap.append(notifCb, el('span', '', 'Notifications actives'));

    form.append(
      mkField('Langue', langSel),
      mkField('Unité de temps préférée', tfSel),
      mkField('Fuseau horaire', tzInp),
      mkField('Symbole par défaut', symInp),
      mkField('Risque par trade (%)', riskInp),
      notifWrap,
    );

    const saveBtn = el('button', BTN_GOLD, 'Enregistrer les paramètres');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      setAlert('clear');
      try {
        settings = await saveWorkspaceSettings({
          language: langSel.value as WorkspaceLanguage,
          preferredTimeframe: tfSel.value as WorkspaceTimeframe,
          timezone: tzInp.value.trim(),
          defaultSymbol: symInp.value.trim().toUpperCase(),
          riskPerTradePct: Number(riskInp.value),
          notificationsEnabled: notifCb.checked,
        });
        setAlert('ok', 'Paramètres enregistrés avec succès.');
      } catch (err) {
        setAlert('err', err instanceof Error ? err.message : 'Erreur lors de la sauvegarde.');
      } finally {
        saveBtn.disabled = false;
      }
    });

    body.append(form, saveBtn);
  };

  const renderAccountsTab = () => {
    const notice = el(
      'div',
      'rounded-xl border border-[#D4AF37]/30 bg-[#D4AF37]/10 px-3.5 py-2.5 text-xs text-[#F0D98A]',
      'Sécurité : aucune clé API ni aucun identifiant courtier n’est stocké dans Firestore.',
    );
    const grid = el('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3');
    const lblInp = mkInput('text', '', 'Compte principal XAU');
    const brkInp = mkInput('text', '', 'Broker (nom uniquement)');
    const mktSel = mkSelect(['FOREX_GOLD', 'CRYPTO', 'INDICES', 'STOCKS', 'COMMODITIES'] as const, 'FOREX_GOLD');
    const typSel = mkSelect(['DEMO', 'LIVE', 'PAPER'] as const, 'DEMO');
    const curSel = mkSelect(['USD', 'EUR', 'GBP', 'USDT'] as const, 'USD');
    const balInp = mkInput('number', '1000', '1000');
    const levInp = mkInput('number', '30', '30');
    const rskInp = mkInput('number', '1', '1');
    const notesInp = mkInput('text', '', 'Notes non sensibles');

    grid.append(
      mkField('Nom du compte', lblInp),
      mkField('Courtier', brkInp),
      mkField('Marché', mktSel),
      mkField('Type', typSel),
      mkField('Devise', curSel),
      mkField('Solde initial', balInp),
      mkField('Levier', levInp),
      mkField('Risque max (%)', rskInp),
    );

    const addBtn = el('button', BTN_GOLD, 'Ajouter un compte');
    addBtn.type = 'button';
    addBtn.addEventListener('click', async () => {
      if (!lblInp.value.trim() || !brkInp.value.trim()) {
        setAlert('err', 'Renseignez le nom du compte et le courtier.');
        return;
      }
      addBtn.disabled = true;
      setAlert('clear');
      try {
        const acc = await createTradingAccount({
          label: lblInp.value.trim(),
          brokerName: brkInp.value.trim(),
          marketType: mktSel.value as MarketType,
          accountType: typSel.value as AccountType,
          baseCurrency: curSel.value as BaseCurrency,
          startingBalance: Number(balInp.value),
          leverage: Number(levInp.value),
          riskLimitPct: Number(rskInp.value),
          notes: notesInp.value.trim(),
        });
        accounts = [acc, ...accounts];
        setAlert('ok', `Compte « ${acc.label} » ajouté.`);
        renderBody();
      } catch (err) {
        setAlert('err', err instanceof Error ? err.message : 'Impossible de créer le compte.');
      } finally {
        addBtn.disabled = false;
      }
    });

    const list = el('div', 'space-y-2 pt-2');
    if (accounts.length === 0) {
      list.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucun compte de trading enregistré.'));
    } else {
      for (const a of accounts) {
        const row = el(
          'div',
          'rounded-xl border border-white/[0.08] bg-[#06080D] p-3 flex flex-wrap items-center justify-between gap-2 text-xs',
        );
        const info = el('div', 'space-y-0.5');
        info.append(
          el('div', 'font-bold text-white', `${a.label} · ${a.brokerName}`),
          el(
            'div',
            'text-[11px] font-mono text-[#94A3B8]',
            `${a.accountType} | ${a.marketType} | ${a.startingBalance} ${a.baseCurrency} | 1:${a.leverage} | Risque ${a.riskLimitPct}%`,
          ),
        );
        const del = el('button', BTN_DANGER, 'Supprimer');
        del.type = 'button';
        del.addEventListener('click', async () => {
          del.disabled = true;
          try {
            await deleteTradingAccount(a.id);
            accounts = accounts.filter((x) => x.id !== a.id);
            setAlert('ok', 'Compte supprimé.');
            renderBody();
          } catch (err) {
            setAlert('err', err instanceof Error ? err.message : 'Erreur de suppression.');
            del.disabled = false;
          }
        });
        row.append(info, del);
        list.appendChild(row);
      }
    }

    body.append(notice, grid, mkField('Notes (optionnel)', notesInp), addBtn, list);
  };

  const renderPlansTab = () => {
    const grid = el('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3');
    const accSel = document.createElement('select');
    accSel.className = INPUT_CLS;
    renderAccountOptions(accSel);
    const symInp = mkInput('text', 'XAUUSD', 'XAUUSD');
    const dirSel = mkSelect(['BUY', 'SELL', 'WAIT'] as const, 'BUY');
    const tfSel = mkSelect(['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const, 'M15');
    const entryInp = mkInput('number', '2650', 'Entrée');
    entryInp.step = '0.01';
    const slInp = mkInput('number', '2635', 'Stop Loss');
    slInp.step = '0.01';
    const tpInp = mkInput('number', '2680', 'Take Profit 1');
    tpInp.step = '0.01';
    const rskInp = mkInput('number', '1', 'Risque %');
    rskInp.step = '0.1';
    const statusSel = mkSelect(['DRAFT', 'ACTIVE', 'EXECUTED', 'CANCELLED', 'CLOSED'] as const, 'DRAFT');
    const thesisInp = mkInput('text', '', 'Thèse / confluence technique');

    grid.append(
      mkField('Compte', accSel),
      mkField('Symbole', symInp),
      mkField('Direction', dirSel),
      mkField('Timeframe', tfSel),
      mkField('Entrée', entryInp),
      mkField('Stop Loss', slInp),
      mkField('Take Profit 1', tpInp),
      mkField('Risque (%)', rskInp),
    );

    const addBtn = el('button', BTN_GOLD, 'Enregistrer le plan');
    addBtn.type = 'button';
    addBtn.addEventListener('click', async () => {
      if (!accSel.value) {
        setAlert('err', 'Créez d’abord un compte dans l’onglet Comptes.');
        return;
      }
      const entry = Number(entryInp.value);
      const sl = Number(slInp.value);
      const tp = Number(tpInp.value);
      const risk = Math.abs(entry - sl);
      const rr = risk > 0 ? Number((Math.abs(tp - entry) / risk).toFixed(2)) : 0;
      addBtn.disabled = true;
      setAlert('clear');
      try {
        const plan = await createTradePlan({
          accountId: accSel.value,
          symbol: symInp.value.trim().toUpperCase(),
          direction: dirSel.value as PlanDirection,
          timeframe: tfSel.value as WorkspaceTimeframe,
          entryPrice: entry,
          stopLoss: sl,
          takeProfit1: tp,
          riskPct: Number(rskInp.value),
          rrRatio: rr,
          status: statusSel.value as PlanStatus,
          thesis: thesisInp.value.trim(),
        });
        plans = [plan, ...plans];
        setAlert('ok', `Plan ${plan.symbol} (${plan.direction}) enregistré.`);
        renderBody();
      } catch (err) {
        setAlert('err', err instanceof Error ? err.message : 'Erreur lors de la création du plan.');
      } finally {
        addBtn.disabled = false;
      }
    });

    const list = el('div', 'space-y-2 pt-2');
    if (plans.length === 0) {
      list.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucun plan de trade enregistré.'));
    } else {
      for (const p of plans) {
        const row = el(
          'div',
          'rounded-xl border border-white/[0.08] bg-[#06080D] p-3 flex flex-wrap items-center justify-between gap-2 text-xs',
        );
        const info = el('div', 'space-y-0.5');
        info.append(
          el('div', 'font-bold text-white', `${p.symbol} · ${p.direction} (${p.timeframe}) · ${p.status}`),
          el(
            'div',
            'text-[11px] font-mono text-[#94A3B8]',
            `E: ${p.entryPrice} | SL: ${p.stopLoss} | TP1: ${p.takeProfit1} | R:R ${p.rrRatio} | Risque ${p.riskPct}%`,
          ),
        );
        if (p.thesis) info.appendChild(el('div', 'text-[11px] text-[#CBD5E1]', p.thesis));
        const del = el('button', BTN_DANGER, 'Supprimer');
        del.type = 'button';
        del.addEventListener('click', async () => {
          del.disabled = true;
          try {
            await deleteTradePlan(p.id);
            plans = plans.filter((x) => x.id !== p.id);
            setAlert('ok', 'Plan supprimé.');
            renderBody();
          } catch (err) {
            setAlert('err', err instanceof Error ? err.message : 'Erreur de suppression.');
            del.disabled = false;
          }
        });
        row.append(info, del);
        list.appendChild(row);
      }
    }

    body.append(grid, el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3'), addBtn, list);
    const extra = body.children[1] as HTMLElement;
    extra.append(mkField('Statut', statusSel), mkField('Thèse (optionnel)', thesisInp));
  };

  const renderHistoryTab = () => {
    const grid = el('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3');
    const accSel = document.createElement('select');
    accSel.className = INPUT_CLS;
    renderAccountOptions(accSel);
    const symInp = mkInput('text', 'XAUUSD', 'XAUUSD');
    const dirSel = mkSelect(['BUY', 'SELL'] as const, 'BUY');
    const resSel = mkSelect(['WIN', 'LOSS', 'BREAKEVEN', 'OPEN'] as const, 'WIN');
    const entryInp = mkInput('number', '2650');
    entryInp.step = '0.01';
    const exitInp = mkInput('number', '2670');
    exitInp.step = '0.01';
    const sizeInp = mkInput('number', '0.1');
    sizeInp.step = '0.01';
    const pnlInp = mkInput('number', '200');
    pnlInp.step = '0.01';
    const pnlPctInp = mkInput('number', '2');
    pnlPctInp.step = '0.01';
    const notesInp = mkInput('text', '', 'Commentaire d’exécution');

    grid.append(
      mkField('Compte', accSel),
      mkField('Symbole', symInp),
      mkField('Direction', dirSel),
      mkField('Résultat', resSel),
      mkField('Prix entrée', entryInp),
      mkField('Prix sortie', exitInp),
      mkField('Taille (lot)', sizeInp),
      mkField('PnL montant', pnlInp),
    );

    const extra = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3');
    extra.append(mkField('PnL (%)', pnlPctInp), mkField('Notes', notesInp));

    const addBtn = el('button', BTN_GOLD, 'Ajouter à l’historique');
    addBtn.type = 'button';
    addBtn.addEventListener('click', async () => {
      if (!accSel.value) {
        setAlert('err', 'Créez d’abord un compte dans l’onglet Comptes.');
        return;
      }
      addBtn.disabled = true;
      setAlert('clear');
      try {
        const entry = await createTradingHistoryEntry({
          accountId: accSel.value,
          symbol: symInp.value.trim().toUpperCase(),
          direction: dirSel.value as TradeDirection,
          entryPrice: Number(entryInp.value),
          exitPrice: Number(exitInp.value),
          positionSize: Number(sizeInp.value),
          pnlAmount: Number(pnlInp.value),
          pnlPct: Number(pnlPctInp.value),
          result: resSel.value as TradeResult,
          notes: notesInp.value.trim(),
        });
        history = [entry, ...history];
        setAlert('ok', `Trade ${entry.symbol} enregistré.`);
        renderBody();
      } catch (err) {
        setAlert('err', err instanceof Error ? err.message : 'Erreur d’enregistrement.');
      } finally {
        addBtn.disabled = false;
      }
    });

    const list = el('div', 'space-y-2 pt-2');
    if (history.length === 0) {
      list.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucun trade enregistré dans votre historique.'));
    } else {
      for (const h of history) {
        const row = el(
          'div',
          'rounded-xl border border-white/[0.08] bg-[#06080D] p-3 flex flex-wrap items-center justify-between gap-2 text-xs',
        );
        const info = el('div', 'space-y-0.5');
        const pnlCls = h.pnlAmount >= 0 ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]';
        const top = el('div', 'font-bold text-white flex items-center gap-2');
        top.append(
          el('span', '', `${h.symbol} · ${h.direction} · ${h.result}`),
          el('span', `font-mono ${pnlCls}`, `${h.pnlAmount >= 0 ? '+' : ''}${h.pnlAmount} (${h.pnlPct}%)`),
        );
        info.append(
          top,
          el('div', 'text-[11px] font-mono text-[#94A3B8]', `E: ${h.entryPrice} → S: ${h.exitPrice} | Lot: ${h.positionSize}`),
        );
        const del = el('button', BTN_DANGER, 'Supprimer');
        del.type = 'button';
        del.addEventListener('click', async () => {
          del.disabled = true;
          try {
            await deleteTradingHistoryEntry(h.id);
            history = history.filter((x) => x.id !== h.id);
            setAlert('ok', 'Entrée supprimée.');
            renderBody();
          } catch (err) {
            setAlert('err', err instanceof Error ? err.message : 'Erreur de suppression.');
            del.disabled = false;
          }
        });
        row.append(info, del);
        list.appendChild(row);
      }
    }

    body.append(grid, extra, addBtn, list);
  };

  const renderRiskTab = () => {
    const grid = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3');
    const accSel = document.createElement('select');
    accSel.className = INPUT_CLS;
    renderAccountOptions(accSel);
    const periodInp = mkInput('text', new Date().toISOString().slice(0, 7), '2026-05');
    grid.append(mkField('Compte analysé', accSel), mkField('Période', periodInp));

    const genBtn = el('button', BTN_GOLD, 'Générer un rapport de risque');
    genBtn.type = 'button';
    genBtn.addEventListener('click', async () => {
      if (!accSel.value) {
        setAlert('err', 'Créez d’abord un compte dans l’onglet Comptes.');
        return;
      }
      genBtn.disabled = true;
      setAlert('clear');
      try {
        const rep = await generateRiskReport(accSel.value, periodInp.value.trim() || 'Période');
        reports = [rep, ...reports];
        setAlert('ok', `Rapport de risque généré (${rep.exposureRating}).`);
        renderBody();
      } catch (err) {
        setAlert('err', err instanceof Error ? err.message : 'Erreur lors de la génération.');
      } finally {
        genBtn.disabled = false;
      }
    });

    const list = el('div', 'space-y-2 pt-2');
    if (reports.length === 0) {
      list.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucun rapport de risque généré pour le moment.'));
    } else {
      for (const r of reports) {
        const card = el('div', 'rounded-xl border border-white/[0.08] bg-[#06080D] p-3.5 space-y-2 text-xs');
        const top = el('div', 'flex flex-wrap items-center justify-between gap-2');
        const ratingCls =
          r.exposureRating === 'LOW'
            ? 'text-[#6EE7B7]'
            : r.exposureRating === 'MODERATE'
              ? 'text-[#F0D98A]'
              : 'text-[#FCA5A5]';
        top.append(
          el('div', 'font-bold text-white', `${r.periodLabel} · ${r.totalTrades} trades`),
          el('span', `font-mono font-bold ${ratingCls}`, `EXPOSITION: ${r.exposureRating}`),
        );
        const metrics = el(
          'div',
          'text-[11px] font-mono text-[#CBD5E1]',
          `Win Rate: ${r.winRatePct}% | Drawdown max: ${r.maxDrawdownPct}% | Profit Factor: ${r.profitFactor} | Risque moy: ${r.avgRiskPct}%`,
        );
        const summary = el('p', 'text-[11px] text-[#94A3B8]', r.summary);
        const del = el('button', BTN_DANGER, 'Supprimer');
        del.type = 'button';
        del.addEventListener('click', async () => {
          del.disabled = true;
          try {
            await deleteRiskReport(r.id);
            reports = reports.filter((x) => x.id !== r.id);
            setAlert('ok', 'Rapport supprimé.');
            renderBody();
          } catch (err) {
            setAlert('err', err instanceof Error ? err.message : 'Erreur de suppression.');
            del.disabled = false;
          }
        });
        card.append(top, metrics, summary, del);
        list.appendChild(card);
      }
    }

    body.append(grid, genBtn, list);
  };

  const renderBody = () => {
    body.replaceChildren();
    if (!loaded) {
      body.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Chargement de votre espace personnel…'));
      return;
    }
    if (activeTab === 'settings') renderSettingsTab();
    else if (activeTab === 'accounts') renderAccountsTab();
    else if (activeTab === 'plans') renderPlansTab();
    else if (activeTab === 'history') renderHistoryTab();
    else renderRiskTab();
  };

  root.append(tabBar, body);
  renderTabs();
  renderBody();

  void Promise.allSettled([
    fetchWorkspaceSettings(),
    fetchTradingAccounts(),
    fetchTradePlans(),
    fetchTradingHistory(),
    fetchRiskReports(),
  ]).then(([sRes, aRes, pRes, hRes, rRes]) => {
    if (sRes.status === 'fulfilled') settings = sRes.value;
    if (aRes.status === 'fulfilled') accounts = aRes.value;
    if (pRes.status === 'fulfilled') plans = pRes.value;
    if (hRes.status === 'fulfilled') history = hRes.value;
    if (rRes.status === 'fulfilled') reports = rRes.value;
    loaded = true;
    renderBody();
  });

  return root;
}
