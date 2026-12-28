import { el } from './dom.ts';
import { autoTraderApi } from '../services/autoTraderApi.ts';
import type {
  AutoTraderAccessMode,
  ConnectionTestResultDto,
  Mt5AccountMode,
  RobotRunMode,
  UpdateVpsMt5ConfigPayload,
  VpsConfigStatusLabel,
  VpsMt5ConfigurationDto,
} from '../autoTrader/types.ts';

function statusBadgeClass(label: string): string {
  if (label === 'CONNECTÉ') {
    return 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300';
  }
  if (label === 'ERREUR' || label === 'DÉCONNECTÉ' || label === 'ARRÊTÉ') {
    return 'border-red-400/50 bg-red-500/15 text-red-300';
  }
  return 'border-[#D4AF37]/45 bg-[#D4AF37]/12 text-[#F0D98A]';
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return 'Jamais';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function fieldWrap(labelText: string, control: HTMLElement, hint?: string): HTMLElement {
  const wrap = el('label', 'block space-y-1.5');
  wrap.appendChild(
    el('span', 'block text-[10px] font-bold uppercase tracking-[0.12em] text-[#CBD5E1]/90', labelText),
  );
  wrap.appendChild(control);
  if (hint) {
    wrap.appendChild(el('span', 'block text-[10px] text-[#94A3B8]', hint));
  }
  return wrap;
}

const INPUT_CLS =
  'w-full px-3 py-2 rounded-lg bg-[#05070B] border border-white/[0.14] text-xs text-white focus:outline-none focus:border-[#D4AF37] disabled:opacity-60 disabled:cursor-not-allowed font-mono';

function makeInput(
  type: string,
  value: string,
  placeholder: string,
  disabled: boolean,
): HTMLInputElement {
  const input = document.createElement('input');
  input.type = type;
  input.value = value;
  input.placeholder = placeholder;
  input.disabled = disabled;
  input.className = INPUT_CLS;
  if (type === 'password') {
    input.autocomplete = 'new-password';
  }
  return input;
}

function makeSelect<T extends string>(
  options: Array<{ value: T; label: string }>,
  selected: T,
  disabled: boolean,
): HTMLSelectElement {
  const sel = document.createElement('select');
  sel.disabled = disabled;
  sel.className = INPUT_CLS;
  for (const opt of options) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.label;
    o.selected = opt.value === selected;
    sel.appendChild(o);
  }
  return sel;
}

function openInlineConfirmModal(options: {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
}): void {
  const overlay = el(
    'div',
    'fixed inset-0 z-[120] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4',
  );
  const dialog = el(
    'div',
    'w-full max-w-md rounded-2xl border border-[#D4AF37]/50 bg-[#0A0E16] p-6 space-y-4 shadow-[0_24px_80px_rgba(0,0,0,0.85)]',
  );
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.append(
    el('h3', 'font-[Manrope] text-base font-extrabold text-[#F0D98A]', options.title),
    el('p', 'text-xs text-[#CBD5E1] leading-relaxed', options.body),
  );
  const actions = el('div', 'flex items-center justify-end gap-2 pt-2');
  const cancelBtn = el(
    'button',
    'px-4 py-2 rounded-lg border border-white/[0.16] text-xs font-semibold text-[#CBD5E1] hover:border-white/40 cursor-pointer',
    'Annuler',
  );
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => overlay.remove());

  const okBtn = el(
    'button',
    `px-4 py-2 rounded-lg text-xs font-extrabold cursor-pointer ${
      options.danger
        ? 'bg-red-600 hover:bg-red-500 text-white'
        : 'bg-[#D4AF37] hover:bg-[#E5C65C] text-[#06080D]'
    }`,
    options.confirmLabel,
  );
  okBtn.type = 'button';
  okBtn.addEventListener('click', () => {
    overlay.remove();
    options.onConfirm();
  });

  actions.append(cancelBtn, okBtn);
  dialog.appendChild(actions);
  overlay.appendChild(dialog);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  document.body.appendChild(overlay);
}

export async function mountAdminVpsConfigPanel(
  host: HTMLElement,
  options?: { onOpenAutoTrader?: () => void },
): Promise<void> {
  host.replaceChildren(
    el(
      'div',
      'rounded-2xl border border-[#D4AF37]/30 bg-[#0B0E14] p-8 text-center text-xs text-[#F0D98A]',
      'Chargement sécurisé de NOVEXIA VPS & MT5 CONFIGURATION...',
    ),
  );

  let config: VpsMt5ConfigurationDto;
  try {
    config = await autoTraderApi.getVpsConfig();
  } catch (err) {
    host.replaceChildren(
      el(
        'div',
        'rounded-2xl border border-red-500/40 bg-red-950/30 p-5 text-xs text-red-200',
        `Accès refusé ou erreur de chargement : ${err instanceof Error ? err.message : 'Erreur inconnue'}`,
      ),
    );
    return;
  }

  let editing = false;
  let busy = false;
  let notice: { kind: 'ok' | 'warn' | 'err'; text: string } | null = null;
  let clearWinPwd = false;
  let clearApiKey = false;

  const render = (): void => {
    host.replaceChildren();
    const root = el('div', 'space-y-5 nx-at-enter');

    // Header + status strip
    const header = el(
      'section',
      'rounded-2xl border border-[#D4AF37]/45 bg-gradient-to-br from-[#07090F] via-[#12100A] to-[#07090F] p-5 space-y-4',
    );
    const hTop = el('div', 'flex flex-wrap items-start justify-between gap-3');
    const hLeft = el('div', 'space-y-1');
    hLeft.append(
      el('div', 'text-[10px] font-bold uppercase tracking-[0.22em] text-[#D4AF37]', 'INFRASTRUCTURE • ADMIN ONLY'),
      el('h2', 'font-[Manrope] text-lg sm:text-xl font-extrabold text-[#F0D98A]', 'NOVEXIA VPS & MT5 CONFIGURATION'),
      el(
        'p',
        'text-xs text-[#CBD5E1]/85 max-w-2xl leading-relaxed',
        'Préparez et sauvegardez durablement les paramètres du futur VPS Windows, d’Exness MetaTrader 5 et de l’API sécurisée. Aucun mot de passe ni clé API n’est jamais renvoyé en clair.',
      ),
    );
    hTop.appendChild(hLeft);

    if (options?.onOpenAutoTrader) {
      const openBtn = el(
        'button',
        'nx-at-nav-bar px-4 py-2 rounded-lg border border-[#D4AF37] bg-[#06080D] text-[#F0D98A] text-[11px] font-extrabold uppercase tracking-wider cursor-pointer shrink-0',
        'Ouvrir NOVEXIA AUTO TRADER AI →',
      );
      openBtn.type = 'button';
      openBtn.addEventListener('click', () => options.onOpenAutoTrader?.());
      hTop.appendChild(openBtn);
    }
    header.appendChild(hTop);

    // Honest initial status cards
    const statusGrid = el('div', 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5');
    const mkStatus = (lbl: string, val: string) => {
      const card = el('div', `rounded-xl border px-3 py-2.5 ${statusBadgeClass(val)}`);
      card.append(
        el('div', 'text-[9px] font-bold uppercase tracking-[0.14em] opacity-80', lbl),
        el('div', 'text-[11px] font-extrabold mt-0.5 leading-snug', val),
      );
      return card;
    };
    statusGrid.append(
      mkStatus('VPS', config.vps.vpsStatus),
      mkStatus('EXNESS MT5', config.mt5.connectionStatusLabel),
      mkStatus('API', config.api.connectionStatusLabel),
      mkStatus('EA MQL5', config.robot.eaStatusLabel),
      mkStatus('AUTO TRADING', config.robot.enabled ? 'SIMULATION ACTIVE' : 'DÉSACTIVÉ'),
      mkStatus('MODE', config.robot.mode),
    );
    header.appendChild(statusGrid);

    if (notice) {
      const cls =
        notice.kind === 'ok'
          ? 'border-emerald-400/45 bg-emerald-500/12 text-emerald-200'
          : notice.kind === 'warn'
            ? 'border-[#D4AF37]/50 bg-[#D4AF37]/12 text-[#F0D98A]'
            : 'border-red-400/45 bg-red-500/12 text-red-200';
      header.appendChild(el('div', `rounded-xl border px-4 py-2.5 text-xs ${cls}`, notice.text));
    }

    // Main Admin Command Buttons Bar
    const actionsRow = el('div', 'flex flex-wrap gap-2 pt-1');
    const mkAction = (label: string, cls: string, onClick: () => void, testId?: string) => {
      const b = el('button', `px-3.5 py-2 rounded-lg text-[11px] font-extrabold uppercase tracking-wider cursor-pointer disabled:opacity-50 transition ${cls}`, label);
      b.type = 'button';
      b.disabled = busy;
      if (testId) b.setAttribute('data-vps-btn', testId);
      b.addEventListener('click', onClick);
      return b;
    };

    // ── Build Inputs before wiring save ──
    const dis = !editing || busy;

    // Section A: VPS
    const vpsProviderIn = makeInput('text', config.vps.providerName, 'Ex: Contabo, OVH, AWS (optionnel)', dis);
    const vpsIpIn = makeInput('text', config.vps.ipAddress, 'Adresse IP publique (vide tant que non loué)', dis);
    const vpsServerIn = makeInput('text', config.vps.serverName, 'Ex: NOVEXIA-MT5-VPS01', dis);
    const vpsPortIn = makeInput('number', String(config.vps.connectionPort || 3389), '3389', dis);
    vpsPortIn.min = '1';
    vpsPortIn.max = '65535';
    const vpsUserIn = makeInput('text', config.vps.windowsUsername, 'Ex: Administrator', dis);
    const vpsPwdIn = makeInput(
      'password',
      '',
      config.vps.windowsPasswordConfigured
        ? `Chiffré (${config.vps.windowsPasswordMask}) — laisser vide pour conserver`
        : 'Saisir uniquement lors de l’activation du VPS',
      dis,
    );
    const vpsStatusSel = makeSelect<VpsConfigStatusLabel>(
      [
        { value: 'NON CONFIGURÉ', label: 'NON CONFIGURÉ' },
        { value: 'EN ATTENTE', label: 'EN ATTENTE' },
        { value: 'CONNECTÉ', label: 'CONNECTÉ (vérifié)' },
        { value: 'DÉCONNECTÉ', label: 'DÉCONNECTÉ' },
      ],
      config.vps.vpsStatus,
      dis,
    );
    const vpsOsIn = makeInput('text', config.vps.operatingSystem, 'Windows Server 2022', dis);
    const vpsActDateIn = makeInput('date', config.vps.activationDate, '', dis);
    const vpsNotesIn = document.createElement('textarea');
    vpsNotesIn.rows = 3;
    vpsNotesIn.value = config.vps.adminNotes;
    vpsNotesIn.placeholder = 'Notes administrateur (aucun mot de passe en clair ici)';
    vpsNotesIn.disabled = dis;
    vpsNotesIn.className = INPUT_CLS;

    // Section B: Exness MT5
    const mt5BrokerIn = makeInput('text', 'Exness', 'Exness', true);
    const mt5AccountIn = makeInput('text', config.mt5.accountNumber, 'Numéro de compte MT5 (vide pour l’instant)', dis);
    const mt5ModeSel = makeSelect<Mt5AccountMode>(
      [
        { value: 'DEMO', label: 'DEMO (recommandé pour les tests)' },
        { value: 'REAL', label: 'REAL (trading réel verrouillé serveur)' },
      ],
      config.mt5.accountMode,
      dis,
    );
    const mt5ServerIn = makeInput('text', config.mt5.tradingServerName, 'Ex: Exness-MT5Trial...', dis);
    const mt5SymbolIn = makeInput('text', 'XAUUSD', 'XAUUSD', true);
    const mt5TfIn = makeInput('text', 'M5', 'M5', true);

    // Section C: API NOVEXIA
    const apiBaseIn = makeInput('url', config.api.serverBaseUrl, 'https://votre-serveur-novexia.com', dis);
    const apiSigIn = makeInput('url', config.api.signalEndpointUrl, 'https://.../api/auto-trader/ea/commands', dis);
    const apiSyncIn = makeInput('url', config.api.syncEndpointUrl, 'https://.../api/auto-trader/ea/heartbeat', dis);
    const apiKeyIn = makeInput(
      'password',
      '',
      config.api.protectedApiKeyConfigured
        ? `Clé protégée enregistrée (${config.api.protectedApiKeyHint}) — vide pour conserver`
        : 'Aucune clé API enregistrée',
      dis,
    );

    // Section D: Robot + Access Mode
    const accessSel = makeSelect<AutoTraderAccessMode>(
      [
        { value: 'ADMIN_ONLY', label: 'ADMIN_ONLY (obligatoire actuellement)' },
        { value: 'PREMIUM_ONLY', label: 'PREMIUM_ONLY (futur — clients payants)' },
        { value: 'FREE_ACCESS', label: 'FREE_ACCESS (futur — accès gratuit)' },
      ],
      config.accessMode,
      dis,
    );
    const robotModeSel = makeSelect<RobotRunMode>(
      [
        { value: 'SIMULATION', label: 'SIMULATION (actif / sûr)' },
        { value: 'DEMO', label: 'DEMO (préparation compte démo)' },
        { value: 'REAL', label: 'REAL (verrouillé côté serveur)' },
      ],
      config.robot.mode,
      dis,
    );
    const riskPctIn = makeInput('number', String(config.robot.maxRiskPercent), '0.5', dis);
    riskPctIn.step = '0.1';
    riskPctIn.min = '0.1';
    riskPctIn.max = '5';
    const maxPosIn = makeInput('number', String(config.robot.maxPositions), '1', dis);
    maxPosIn.min = '1';
    maxPosIn.max = '10';
    const maxSpreadIn = makeInput('number', String(config.robot.maxSpreadPoints), '35', dis);
    maxSpreadIn.min = '5';
    maxSpreadIn.max = '200';
    const maxDailyLossIn = makeInput('number', String(config.robot.maxDailyLossPercent), '2', dis);
    maxDailyLossIn.step = '0.5';
    maxDailyLossIn.min = '0.5';
    maxDailyLossIn.max = '15';
    const botEnabledChk = document.createElement('input');
    botEnabledChk.type = 'checkbox';
    botEnabledChk.checked = config.robot.enabled;
    botEnabledChk.disabled = dis;
    botEnabledChk.className = 'w-4 h-4 accent-[#D4AF37]';

    const buildPayload = (confirmCritical: boolean): UpdateVpsMt5ConfigPayload => ({
      accessMode: accessSel.value as AutoTraderAccessMode,
      confirmCritical,
      vps: {
        providerName: vpsProviderIn.value.trim(),
        ipAddress: vpsIpIn.value.trim(),
        serverName: vpsServerIn.value.trim(),
        connectionPort: Number(vpsPortIn.value) || 3389,
        windowsUsername: vpsUserIn.value.trim(),
        windowsPassword: vpsPwdIn.value.length > 0 ? vpsPwdIn.value : undefined,
        clearWindowsPassword: clearWinPwd,
        vpsStatus: vpsStatusSel.value as VpsConfigStatusLabel,
        operatingSystem: vpsOsIn.value.trim(),
        activationDate: vpsActDateIn.value.trim(),
        adminNotes: vpsNotesIn.value.trim(),
      },
      mt5: {
        accountNumber: mt5AccountIn.value.trim(),
        accountMode: mt5ModeSel.value as Mt5AccountMode,
        tradingServerName: mt5ServerIn.value.trim(),
      },
      api: {
        serverBaseUrl: apiBaseIn.value.trim(),
        signalEndpointUrl: apiSigIn.value.trim(),
        syncEndpointUrl: apiSyncIn.value.trim(),
        protectedApiKey: apiKeyIn.value.trim().length > 0 ? apiKeyIn.value.trim() : undefined,
        clearProtectedApiKey: clearApiKey,
      },
      robot: {
        mode: robotModeSel.value as RobotRunMode,
        maxRiskPercent: Number(riskPctIn.value),
        maxPositions: Number(maxPosIn.value),
        maxSpreadPoints: Number(maxSpreadIn.value),
        maxDailyLossPercent: Number(maxDailyLossIn.value),
        enabled: botEnabledChk.checked,
      },
    });

    const executeSave = async (confirmCritical: boolean) => {
      busy = true;
      notice = null;
      render();
      try {
        config = await autoTraderApi.saveVpsConfig(buildPayload(confirmCritical));
        editing = false;
        clearWinPwd = false;
        clearApiKey = false;
        notice = {
          kind: 'ok',
          text: 'Configuration sauvegardée durablement côté serveur (secrets chiffrés AES-256-GCM, trading réel verrouillé).',
        };
      } catch (err) {
        notice = {
          kind: 'err',
          text: err instanceof Error ? err.message : 'Erreur lors de l’enregistrement.',
        };
      } finally {
        busy = false;
        render();
      }
    };

    const handleSaveClick = () => {
      const criticalChange =
        accessSel.value !== config.accessMode ||
        mt5ModeSel.value !== config.mt5.accountMode ||
        robotModeSel.value !== config.robot.mode ||
        clearWinPwd ||
        clearApiKey;

      if (criticalChange) {
        openInlineConfirmModal({
          title: 'Confirmer la modification critique',
          body: 'Vous modifiez un paramètre critique (mode du robot, type de compte Exness, règle d’accès ou suppression d’un secret). Le trading réel reste strictement verrouillé côté serveur tant qu’aucun VPS ni compte démo n’a été validé.',
          confirmLabel: 'Confirmer et enregistrer',
          onConfirm: () => void executeSave(true),
        });
      } else {
        void executeSave(false);
      }
    };

    const runAction = async (
      fn: () => Promise<{ ok?: boolean; result?: ConnectionTestResultDto; message?: string; config: VpsMt5ConfigurationDto }>,
      fallbackLabel: string,
    ) => {
      busy = true;
      notice = null;
      render();
      try {
        const res = await fn();
        config = res.config;
        const ok = res.result ? res.result.ok : Boolean(res.ok);
        const msg = res.result
          ? `${res.result.statusLabel} — ${res.result.message}`
          : res.message || fallbackLabel;
        notice = { kind: ok ? 'ok' : 'warn', text: msg };
      } catch (err) {
        notice = {
          kind: 'err',
          text: err instanceof Error ? err.message : `${fallbackLabel} : échec.`,
        };
      } finally {
        busy = false;
        render();
      }
    };

    if (!editing) {
      actionsRow.appendChild(
        mkAction(
          'MODIFIER LES INFORMATIONS',
          'bg-[#D4AF37] text-[#06080D] hover:bg-[#E5C65C]',
          () => {
            editing = true;
            notice = { kind: 'warn', text: 'Mode édition activé. Les champs sensibles vides conservent leur valeur chiffrée existante.' };
            render();
          },
          'edit',
        ),
      );
    } else {
      actionsRow.append(
        mkAction(
          'ENREGISTRER LA CONFIGURATION',
          'bg-emerald-500 text-[#04120b] hover:bg-emerald-400',
          handleSaveClick,
          'save',
        ),
        mkAction(
          'Annuler',
          'bg-[#0D1119] text-[#CBD5E1] border border-white/[0.14]',
          () => {
            editing = false;
            clearWinPwd = false;
            clearApiKey = false;
            notice = null;
            render();
          },
          'cancel',
        ),
      );
    }

    actionsRow.append(
      mkAction(
        'TESTER LA CONNEXION VPS',
        'bg-[#0D1119] text-[#F0D98A] border border-[#D4AF37]/45 hover:border-[#F0D98A]',
        () => void runAction(() => autoTraderApi.testVpsConnection(), 'Test VPS'),
        'test-vps',
      ),
      mkAction(
        'TESTER LA CONNEXION API',
        'bg-[#0D1119] text-[#F0D98A] border border-[#D4AF37]/45 hover:border-[#F0D98A]',
        () => void runAction(() => autoTraderApi.testApiConnection(), 'Test API'),
        'test-api',
      ),
      mkAction(
        'VÉRIFIER MT5',
        'bg-[#0D1119] text-sky-300 border border-sky-400/40 hover:border-sky-300',
        () => void runAction(() => autoTraderApi.checkMt5Connection(), 'Vérification MT5'),
        'check-mt5',
      ),
      mkAction(
        'SYNCHRONISER LE ROBOT',
        'bg-[#0D1119] text-emerald-300 border border-emerald-400/40 hover:border-emerald-300',
        () => void runAction(() => autoTraderApi.syncVpsRobot(), 'Synchronisation'),
        'sync',
      ),
      mkAction(
        'ARRÊTER LE ROBOT',
        'bg-red-950/70 text-red-200 border border-red-500/55 hover:bg-red-900/70',
        () => {
          openInlineConfirmModal({
            title: 'Arrêter immédiatement le robot ?',
            body: 'Le robot sera désactivé et placé en arrêt d’urgence côté serveur. Aucune nouvelle opération (même simulée) ne sera autorisée jusqu’à réactivation manuelle.',
            confirmLabel: 'Arrêter le robot',
            danger: true,
            onConfirm: () =>
              void runAction(() => autoTraderApi.stopRobotFromConfig(), 'Arrêt du robot'),
          });
        },
        'stop',
      ),
    );
    header.appendChild(actionsRow);
    root.appendChild(header);

    // Real Test Diagnostics Strip
    const testGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
    const mkTestCard = (title: string, r: ConnectionTestResultDto | null) => {
      const card = el('div', 'rounded-xl border border-white/[0.08] bg-[#0B1019] p-3.5 space-y-1.5');
      const top = el('div', 'flex items-center justify-between gap-2');
      top.append(
        el('span', 'text-[10px] font-bold uppercase tracking-[0.14em] text-[#CBD5E1]', title),
        el(
          'span',
          `px-2 py-0.5 rounded text-[9px] font-extrabold border ${statusBadgeClass(r?.statusLabel ?? 'EN ATTENTE')}`,
          r ? r.statusLabel : 'AUCUN TEST',
        ),
      );
      card.append(
        top,
        el(
          'p',
          'text-[11px] text-[#94A3B8] leading-snug',
          r ? r.message : 'Aucune vérification réelle exécutée pour le moment.',
        ),
        el(
          'div',
          'text-[10px] font-mono text-[#64748B]',
          r
            ? `Vérifié : ${fmtDate(r.checkedAtUtc)}${r.latencyMs != null ? ` · ${r.latencyMs} ms` : ''}`
            : 'En attente de déclenchement manuel',
        ),
      );
      return card;
    };
    testGrid.append(
      mkTestCard('Dernier test VPS (TCP)', config.lastTests.vps),
      mkTestCard('Dernier test API (HTTPS)', config.lastTests.api),
      mkTestCard('Dernière vérif. MT5 (Heartbeat)', config.lastTests.mt5),
    );
    root.appendChild(testGrid);

    // Sections A & B
    const gridAB = el('div', 'grid grid-cols-1 xl:grid-cols-2 gap-4');

    const cardA = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0B1019] p-5 space-y-3.5');
    cardA.appendChild(el('h3', 'font-[Manrope] text-sm font-extrabold text-[#F0D98A]', 'A. Informations VPS Windows'));
    const fA = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3');
    fA.append(
      fieldWrap('Fournisseur VPS', vpsProviderIn),
      fieldWrap('Adresse IP du VPS', vpsIpIn),
      fieldWrap('Nom du serveur', vpsServerIn),
      fieldWrap('Port de connexion (RDP)', vpsPortIn),
      fieldWrap('Nom d’utilisateur Windows', vpsUserIn),
      fieldWrap(
        'Mot de passe Windows (chiffré AES-256-GCM)',
        vpsPwdIn,
        config.vps.windowsPasswordConfigured
          ? `Enregistré et masqué (${config.vps.windowsPasswordMask})`
          : 'Non défini — jamais stocké en clair',
      ),
      fieldWrap('Statut du VPS', vpsStatusSel),
      fieldWrap('Système d’exploitation', vpsOsIn),
      fieldWrap('Date d’activation', vpsActDateIn),
    );
    cardA.appendChild(fA);
    if (editing && config.vps.windowsPasswordConfigured) {
      const clr = el('label', 'inline-flex items-center gap-2 text-[11px] text-red-300 cursor-pointer');
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = clearWinPwd;
      chk.className = 'accent-red-500';
      chk.addEventListener('change', () => {
        clearWinPwd = chk.checked;
      });
      clr.append(chk, el('span', '', 'Effacer le mot de passe Windows enregistré'));
      cardA.appendChild(clr);
    }
    cardA.appendChild(fieldWrap('Notes administrateur', vpsNotesIn));

    const cardB = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0B1019] p-5 space-y-3.5');
    cardB.appendChild(el('h3', 'font-[Manrope] text-sm font-extrabold text-[#F0D98A]', 'B. Informations Exness MT5'));
    const fB = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3');
    fB.append(
      fieldWrap('Broker', mt5BrokerIn),
      fieldWrap('Numéro de compte MT5', mt5AccountIn),
      fieldWrap('Type de compte', mt5ModeSel),
      fieldWrap('Serveur de trading Exness', mt5ServerIn),
      fieldWrap('Symbole de trading', mt5SymbolIn),
      fieldWrap('Timeframe', mt5TfIn),
    );
    cardB.appendChild(fB);
    cardB.appendChild(
      el(
        'div',
        'rounded-xl border border-[#D4AF37]/35 bg-[#15120A] p-3 text-[11px] text-[#F0D98A]/90 leading-relaxed',
        'Sécurité MT5 : aucun mot de passe de compte Exness n’est demandé ni stocké dans la base ordinaire. Saisissez vos identifiants Exness exclusivement dans le terminal MetaTrader 5 de votre futur VPS Windows.',
      ),
    );
    gridAB.append(cardA, cardB);
    root.appendChild(gridAB);

    // Sections C & D
    const gridCD = el('div', 'grid grid-cols-1 xl:grid-cols-2 gap-4');

    const cardC = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0B1019] p-5 space-y-3.5');
    cardC.appendChild(el('h3', 'font-[Manrope] text-sm font-extrabold text-[#F0D98A]', 'C. Connexion API NOVEXIA'));
    cardC.append(
      fieldWrap('URL du serveur API (HTTPS obligatoire)', apiBaseIn),
      fieldWrap('URL du point de réception des signaux', apiSigIn),
      fieldWrap('URL du point de synchronisation', apiSyncIn),
      fieldWrap(
        'Clé API protégée (chiffrée AES-256-GCM)',
        apiKeyIn,
        config.api.protectedApiKeyConfigured
          ? `Clé active masquée : ${config.api.protectedApiKeyHint}`
          : 'Jamais affichée intégralement après enregistrement',
      ),
    );
    if (editing && config.api.protectedApiKeyConfigured) {
      const clr = el('label', 'inline-flex items-center gap-2 text-[11px] text-red-300 cursor-pointer');
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = clearApiKey;
      chk.className = 'accent-red-500';
      chk.addEventListener('change', () => {
        clearApiKey = chk.checked;
      });
      clr.append(chk, el('span', '', 'Effacer la clé API protégée'));
      cardC.appendChild(clr);
    }
    cardC.appendChild(
      el(
        'div',
        'text-[11px] font-mono text-[#94A3B8] pt-1',
        `Statut : ${config.api.connectionStatusLabel} · Dernière synchro : ${fmtDate(config.api.lastSyncUtc)}`,
      ),
    );

    const cardD = el('section', 'rounded-2xl border border-[#D4AF37]/30 bg-[#0B1019] p-5 space-y-3.5');
    cardD.appendChild(el('h3', 'font-[Manrope] text-sm font-extrabold text-[#F0D98A]', 'D. Paramètres du Robot & Accès'));
    const fD = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3');
    fD.append(
      fieldWrap('Fichier Expert Advisor', makeInput('text', 'NOVEXIA_AUTO_TRADER.mq5', '', true)),
      fieldWrap('Mode d’exécution', robotModeSel, 'Le trading réel reste verrouillé côté serveur.'),
      fieldWrap('Risque max / transaction (%)', riskPctIn),
      fieldWrap('Nombre max de positions', maxPosIn),
      fieldWrap('Spread max (points)', maxSpreadIn),
      fieldWrap('Perte journalière max (%)', maxDailyLossIn),
    );
    cardD.appendChild(fD);
    cardD.appendChild(fieldWrap('Contrôle d’accès évolutif', accessSel, 'Valeur actuelle obligatoire : ADMIN_ONLY (aucun paiement activé).'));
    const locks = el('div', 'flex flex-wrap gap-2 text-[10px] font-bold');
    locks.append(
      el('span', 'px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-emerald-300', '✓ Stop Loss obligatoire'),
      el('span', 'px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-emerald-300', '✓ Take Profit obligatoire'),
      el('span', 'px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-emerald-300', '✓ Anti-martingale verrouillé'),
    );
    cardD.appendChild(locks);

    const toggleRow = el('label', 'flex items-center gap-2.5 pt-1 text-xs text-[#CBD5E1] cursor-pointer');
    toggleRow.append(
      botEnabledChk,
      el('span', '', 'Activer le robot (reste strictement en SIMULATION tant que le serveur est verrouillé)'),
    );
    cardD.appendChild(toggleRow);

    gridCD.append(cardC, cardD);
    root.appendChild(gridCD);

    // Audit Log
    const logCard = el('section', 'rounded-2xl border border-white/[0.08] bg-[#0B1019] p-5 space-y-2.5');
    logCard.appendChild(
      el('div', 'flex flex-wrap items-center justify-between gap-2'),
    );
    logCard.firstElementChild!.append(
      el('h3', 'font-[Manrope] text-sm font-bold text-[#F0D98A]', 'Journal des modifications & vérifications'),
      el('span', 'text-[10px] font-mono text-[#64748B]', `Dernière MAJ : ${fmtDate(config.updatedAtUtc)} (${config.updatedBy})`),
    );
    if (config.changeLog.length === 0) {
      logCard.appendChild(el('p', 'text-xs text-[#94A3B8]', 'Aucune modification enregistrée pour le moment.'));
    } else {
      const list = el('div', 'space-y-1.5 max-h-60 overflow-y-auto');
      for (const entry of config.changeLog.slice(0, 30)) {
        const row = el('div', 'rounded-lg bg-[#06080D] border border-white/[0.06] px-3 py-2 text-[11px] font-mono');
        row.append(
          el('div', 'text-[#F0D98A]', `${fmtDate(entry.timestampUtc)} · ${entry.action} · ${entry.adminEmail}`),
          el('div', 'text-[#CBD5E1]/90 break-words', entry.summary),
        );
        list.appendChild(row);
      }
      logCard.appendChild(list);
    }
    root.appendChild(logCard);

    host.appendChild(root);
  };

  render();
}
