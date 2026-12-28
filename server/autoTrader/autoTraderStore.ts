import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AUTO_TRADER_HONEST_LABELS,
  DEFAULT_RISK_SETTINGS,
  type AutoTraderAccessMode,
  type AutoTraderDecisionSnapshot,
  type AutoTraderEventDto,
  type AutoTraderOverviewDto,
  type AutoTraderPositionDto,
  type AutoTraderRiskSettings,
  type EaAccountSnapshot,
  type EaExecutionReport,
  type EaHeartbeatRequest,
  type EaSignalCommand,
} from '../../src/autoTrader/types.ts';

interface AutoTraderDb {
  version: number;
  accessMode: AutoTraderAccessMode;
  botEnabled: boolean;
  emergencyStop: boolean;
  emergencyStopAtUtc: string | null;
  emergencyStopReason: string | null;
  risk: AutoTraderRiskSettings;
  vpsApiBaseUrl: string;
  eaTokenHash: string | null;
  eaTokenHint: string | null;
  eaTokenRotatedAtUtc: string | null;
  eaVersion: string | null;
  lastHeartbeatUtc: string | null;
  lastReportUtc: string | null;
  lastAccount: EaAccountSnapshot | null;
  lastSyncUtc: string | null;
  lastAnalysisUtc: string | null;
  lastDecision: AutoTraderDecisionSnapshot | null;
  positions: AutoTraderPositionDto[];
  consumedIdempotencyKeys: string[];
  events: AutoTraderEventDto[];
  updatedAtUtc: string;
  updatedBy: string;
}

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), 'data', 'auto-trader-store.json');
const DEFAULT_MIRROR_PATH = path.resolve(process.cwd(), 'data', 'backups', 'auto-trader-store.json');
const HEARTBEAT_FRESH_MS = 30_000;
const MAX_EVENTS = 200;
const MAX_CLOSED_POSITIONS = 200;
const MAX_IDEMPOTENCY_KEYS = 500;
const XAUUSD_CONTRACT_SIZE = 100; // 1 lot = 100 oz XAUUSD

function nowIso(): string {
  return new Date().toISOString();
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function isValidHttpsBaseUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true; // empty allowed while VPS pending
  if (trimmed.length > 300) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function validateRiskSettingsPatch(
  current: AutoTraderRiskSettings,
  patch: Partial<Record<string, unknown>>,
): { ok: true; next: AutoTraderRiskSettings } | { ok: false; error: string } {
  // Hard-block forbidden dangerous strategies
  if (patch.forbidMartingale === false || patch.martingale === true || patch.doubleLotOnLoss === true) {
    return {
      ok: false,
      error: 'La martingale et le doublement automatique des lots sont strictement interdits.',
    };
  }
  if (patch.requireStopLoss === false) {
    return { ok: false, error: 'Le Stop Loss obligatoire ne peut pas être désactivé.' };
  }
  if (patch.requireTakeProfit === false) {
    return { ok: false, error: 'Le Take Profit obligatoire ne peut pas être désactivé.' };
  }
  if (patch.forbidUnlimitedPositions === false) {
    return { ok: false, error: 'Le nombre de positions simultanées doit rester strictement limité.' };
  }

  const next: AutoTraderRiskSettings = {
    ...current,
    requireStopLoss: true,
    requireTakeProfit: true,
    forbidMartingale: true,
    forbidUnlimitedPositions: true,
  };

  if (patch.riskPercentPerTrade !== undefined) {
    const v = Number(patch.riskPercentPerTrade);
    if (!Number.isFinite(v) || v < 0.1 || v > 5) {
      return { ok: false, error: 'Le risque par position doit être compris entre 0,1 % et 5 %.' };
    }
    next.riskPercentPerTrade = Math.round(v * 100) / 100;
  }

  if (patch.lotMode !== undefined) {
    if (patch.lotMode !== 'FIXED' && patch.lotMode !== 'AUTO') {
      return { ok: false, error: 'Mode de lot invalide (FIXED ou AUTO attendu).' };
    }
    next.lotMode = patch.lotMode;
  }

  if (patch.fixedLotSize !== undefined) {
    const v = Number(patch.fixedLotSize);
    if (!Number.isFinite(v) || v < 0.01 || v > 10) {
      return { ok: false, error: 'La taille de lot fixe doit être comprise entre 0,01 et 10,00.' };
    }
    next.fixedLotSize = Math.round(v * 100) / 100;
  }

  if (patch.maxSimultaneousPositions !== undefined) {
    const v = Math.floor(Number(patch.maxSimultaneousPositions));
    if (!Number.isFinite(v) || v < 1 || v > 10) {
      return { ok: false, error: 'Le nombre maximum de positions simultanées doit être entre 1 et 10.' };
    }
    next.maxSimultaneousPositions = v;
  }

  if (patch.maxAllowedSpreadPoints !== undefined) {
    const v = Math.floor(Number(patch.maxAllowedSpreadPoints));
    if (!Number.isFinite(v) || v < 5 || v > 200) {
      return { ok: false, error: 'Le spread maximum autorisé doit être entre 5 et 200 points.' };
    }
    next.maxAllowedSpreadPoints = v;
  }

  if (patch.maxDailyLossPercent !== undefined) {
    const v = Number(patch.maxDailyLossPercent);
    if (!Number.isFinite(v) || v < 0.5 || v > 15) {
      return { ok: false, error: 'La perte journalière maximale doit être entre 0,5 % et 15 %.' };
    }
    next.maxDailyLossPercent = Math.round(v * 100) / 100;
  }

  if (patch.maxTradesPerDay !== undefined) {
    const v = Math.floor(Number(patch.maxTradesPerDay));
    if (!Number.isFinite(v) || v < 1 || v > 20) {
      return { ok: false, error: 'Le nombre maximum de transactions par jour doit être entre 1 et 20.' };
    }
    next.maxTradesPerDay = v;
  }

  if (patch.maxSignalAgeSeconds !== undefined) {
    const v = Math.floor(Number(patch.maxSignalAgeSeconds));
    if (!Number.isFinite(v) || v < 30 || v > 1800) {
      return { ok: false, error: 'La durée de validité d’un signal doit être entre 30 et 1800 secondes.' };
    }
    next.maxSignalAgeSeconds = v;
  }

  return { ok: true, next };
}

function defaultDb(): AutoTraderDb {
  const ts = nowIso();
  return {
    version: 1,
    accessMode: 'ADMIN_ONLY',
    botEnabled: false,
    emergencyStop: false,
    emergencyStopAtUtc: null,
    emergencyStopReason: null,
    risk: { ...DEFAULT_RISK_SETTINGS },
    vpsApiBaseUrl: '',
    eaTokenHash: null,
    eaTokenHint: null,
    eaTokenRotatedAtUtc: null,
    eaVersion: null,
    lastHeartbeatUtc: null,
    lastReportUtc: null,
    lastAccount: null,
    lastSyncUtc: null,
    lastAnalysisUtc: null,
    lastDecision: null,
    positions: [],
    consumedIdempotencyKeys: [],
    events: [
      {
        id: 'evt-init-1',
        timestampUtc: ts,
        level: 'INFO',
        source: 'SERVER',
        code: 'INIT_PREPARATION',
        message: 'NOVEXIA AUTO TRADER AI initialisé en mode OBSERVATION / SIMULATION (ADMIN_ONLY). Aucun ordre réel autorisé.',
      },
    ],
    updatedAtUtc: ts,
    updatedBy: 'system',
  };
}

export class AutoTraderStore {
  private db: AutoTraderDb;
  private readonly storePath: string;
  private readonly mirrorPath: string;
  private readonly disableDisk: boolean;

  constructor(options?: { storePath?: string; mirrorPath?: string; disableDisk?: boolean }) {
    this.storePath = options?.storePath ?? DEFAULT_STORE_PATH;
    this.mirrorPath = options?.mirrorPath ?? DEFAULT_MIRROR_PATH;
    this.disableDisk = options?.disableDisk ?? process.env.NOVEXIA_DISABLE_DISK_STORE === '1';
    this.db = this.loadFromDisk();
    if (!this.disableDisk && !fs.existsSync(this.storePath)) {
      this.persist();
    }
  }

  private loadFromDisk(): AutoTraderDb {
    if (this.disableDisk) return defaultDb();
    for (const candidate of [this.storePath, this.mirrorPath]) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Partial<AutoTraderDb>;
        if (parsed && typeof parsed === 'object' && parsed.risk) {
          const base = defaultDb();
          return {
            ...base,
            ...parsed,
            accessMode:
              parsed.accessMode === 'ADMIN_ONLY' ||
              parsed.accessMode === 'PREMIUM_ONLY' ||
              parsed.accessMode === 'FREE_ACCESS'
                ? parsed.accessMode
                : 'ADMIN_ONLY',
            risk: {
              ...DEFAULT_RISK_SETTINGS,
              ...parsed.risk,
              requireStopLoss: true,
              requireTakeProfit: true,
              forbidMartingale: true,
              forbidUnlimitedPositions: true,
            },
            positions: Array.isArray(parsed.positions) ? parsed.positions : [],
            events: Array.isArray(parsed.events) ? parsed.events.slice(0, MAX_EVENTS) : base.events,
            consumedIdempotencyKeys: Array.isArray(parsed.consumedIdempotencyKeys)
              ? parsed.consumedIdempotencyKeys.slice(-MAX_IDEMPOTENCY_KEYS)
              : [],
          };
        }
      } catch {
        // Fallback to mirror or default
      }
    }
    return defaultDb();
  }

  private persist(): void {
    if (this.disableDisk) return;
    const payload = JSON.stringify(this.db, null, 2);
    for (const target of [this.storePath, this.mirrorPath]) {
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const tmp = `${target}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, payload, 'utf8');
        fs.renameSync(tmp, target);
      } catch {
        // Non-fatal fallback
      }
    }
  }

  private pushEvent(
    level: AutoTraderEventDto['level'],
    source: AutoTraderEventDto['source'],
    code: string,
    message: string,
  ): void {
    this.db.events.unshift({
      id: `evt-${crypto.randomBytes(5).toString('hex')}`,
      timestampUtc: nowIso(),
      level,
      source,
      code,
      message,
    });
    if (this.db.events.length > MAX_EVENTS) {
      this.db.events = this.db.events.slice(0, MAX_EVENTS);
    }
  }

  getAccessMode(): AutoTraderAccessMode {
    return this.db.accessMode;
  }

  canUserAccess(role: string, isPremiumActive: boolean): boolean {
    if (role === 'ADMIN') return true;
    if (this.db.accessMode === 'ADMIN_ONLY') return false;
    if (this.db.accessMode === 'PREMIUM_ONLY') return isPremiumActive;
    return true;
  }

  private isHeartbeatFresh(): boolean {
    if (!this.db.lastHeartbeatUtc) return false;
    const ms = Date.parse(this.db.lastHeartbeatUtc);
    return Number.isFinite(ms) && Date.now() - ms <= HEARTBEAT_FRESH_MS;
  }

  private getDailyStats() {
    const today = todayUtc();
    const todayTrades = this.db.positions.filter(
      (p) => p.openTimeUtc.slice(0, 10) === today,
    );
    const realizedPnlUsd = this.db.positions
      .filter((p) => p.status === 'CLOSED' && (p.closeTimeUtc ?? '').slice(0, 10) === today)
      .reduce((acc, p) => acc + (p.pnlUsd ?? 0), 0);
    const referenceBalance = this.db.lastAccount?.balance ?? 1000;
    return {
      dateUtc: today,
      tradesCount: todayTrades.length,
      realizedPnlUsd: Math.round(realizedPnlUsd * 100) / 100,
      maxDailyLossUsdEstimate:
        Math.round(((referenceBalance * this.db.risk.maxDailyLossPercent) / 100) * 100) / 100,
    };
  }

  getOverview(): AutoTraderOverviewDto {
    const freshHb = this.isHeartbeatFresh();
    const mt5Connected = freshHb && Boolean(this.db.lastAccount?.terminalConnected);
    const exnessConnected = freshHb && Boolean(this.db.lastAccount?.broker);
    const aiConnected = Boolean(this.db.lastAnalysisUtc && this.db.lastDecision);

    const openPositions = this.db.positions.filter((p) => p.status === 'OPEN');
    const closedPositions = this.db.positions
      .filter((p) => p.status === 'CLOSED')
      .slice(0, MAX_CLOSED_POSITIONS);

    return {
      accessMode: this.db.accessMode,
      operatingMode: 'OBSERVATION_SIMULATION',
      realTradingLocked: true,
      botEnabled: this.db.botEnabled && !this.db.emergencyStop,
      emergencyStop: this.db.emergencyStop,
      emergencyStopAtUtc: this.db.emergencyStopAtUtc,
      emergencyStopReason: this.db.emergencyStopReason,
      statuses: {
        exness: exnessConnected ? 'CONNECTED' : 'WAITING_CONFIG',
        mt5: mt5Connected ? 'CONNECTED' : this.db.lastHeartbeatUtc ? 'STALE' : 'DISCONNECTED',
        vps: freshHb ? 'ONLINE' : 'WAITING',
        autoTrading: this.db.botEnabled && !this.db.emergencyStop ? 'SIMULATION_ONLY' : 'DISABLED',
        novexiaAi: aiConnected ? 'CONNECTED' : 'PREPARING',
        server: 'ONLINE',
      },
      statusLabels: {
        exness: exnessConnected ? 'CONNECTÉ (VÉRIFIÉ EA)' : AUTO_TRADER_HONEST_LABELS.exnessWaiting,
        mt5: mt5Connected
          ? 'CONNECTÉ (HEARTBEAT ACTIF)'
          : this.db.lastHeartbeatUtc
            ? 'CONNEXION EXPIRÉE'
            : AUTO_TRADER_HONEST_LABELS.mt5Disconnected,
        vps: freshHb ? 'EN LIGNE (HEARTBEAT ACTIF)' : AUTO_TRADER_HONEST_LABELS.vpsWaiting,
        autoTrading:
          this.db.botEnabled && !this.db.emergencyStop
            ? 'DÉSACTIVÉ (SIMULATION SEULE)'
            : AUTO_TRADER_HONEST_LABELS.autoTradingDisabled,
        novexiaAi: aiConnected ? 'CONNECTÉE — ANALYSE M5 PRÊTE' : AUTO_TRADER_HONEST_LABELS.aiPreparing,
      },
      risk: { ...this.db.risk },
      eaBridge: {
        tokenConfigured: Boolean(this.db.eaTokenHash),
        tokenHint: this.db.eaTokenHint,
        tokenRotatedAtUtc: this.db.eaTokenRotatedAtUtc,
        vpsApiBaseUrl: this.db.vpsApiBaseUrl,
        eaVersion: this.db.eaVersion,
        lastHeartbeatUtc: this.db.lastHeartbeatUtc,
        lastReportUtc: this.db.lastReportUtc,
        lastAccount: this.db.lastAccount,
      },
      lastSyncUtc: this.db.lastSyncUtc,
      lastAnalysisUtc: this.db.lastAnalysisUtc,
      lastDecision: this.db.lastDecision,
      openPositions,
      closedPositions,
      dailyStats: this.getDailyStats(),
      events: this.db.events,
      deliverables: [
        { name: 'Page indépendante NOVEXIA AUTO TRADER AI', status: 'OPERATIONAL', note: 'Thème noir/or animé, responsive Android, ouverture manuelle admin.' },
        { name: 'Contrôle d’accès serveur ADMIN_ONLY', status: 'OPERATIONAL', note: 'RBAC strict côté serveur (401/403), architecture évolutive ADMIN/PREMIUM/FREE.' },
        { name: 'Moteur d’analyse IA XAUUSD M5 réutilisé', status: 'OPERATIONAL', note: 'Rebranchement direct sur le pipeline 15 étapes NOVEXIA existant.' },
        { name: 'Garde-fous de risque & Arrêt d’urgence', status: 'OPERATIONAL', note: 'SL/TP obligatoires, anti-martingale, plafonds journaliers, kill switch indépendant.' },
        { name: 'Mode Observation / Simulation', status: 'OPERATIONAL', note: 'Trading réel verrouillé côté serveur, suivi des positions papier sur cotations réelles.' },
        { name: 'Expert Advisor NOVEXIA_AUTO_TRADER.mq5 & Contrats JSON', status: 'OPERATIONAL', note: 'Fichiers téléchargeables prêts pour MetaTrader 5 (trading réel verrouillé).' },
        { name: 'Connexion VPS Windows', status: 'PENDING_VPS', note: 'En attente de location/mise en service du VPS Windows.' },
        { name: 'Connexion MetaTrader 5 & Compte Exness', status: 'PENDING_VPS', note: 'Identifiants à saisir exclusivement dans le terminal MT5 sur le futur VPS.' },
        { name: 'Tests sur compte démo Exness', status: 'PENDING_VPS', note: 'À réaliser avant toute activation explicite du trading réel.' },
      ],
      updatedAtUtc: this.db.updatedAtUtc,
      updatedBy: this.db.updatedBy,
    };
  }

  recordMarketSync(): void {
    this.db.lastSyncUtc = nowIso();
    this.persist();
  }

  recordDecision(decision: AutoTraderDecisionSnapshot, adminEmail: string): void {
    this.db.lastDecision = decision;
    this.db.lastAnalysisUtc = decision.generatedAtUtc;
    this.db.lastSyncUtc = nowIso();
    this.pushEvent(
      'INFO',
      'AI_ENGINE',
      'ANALYSIS_M5',
      `Analyse XAUUSD M5 : ${decision.actionLabel} (cohérence ${decision.confidenceScore}/100, statut ${decision.dataStatus}).`,
    );
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
  }

  updateSettings(
    patch: {
      accessMode?: unknown;
      botEnabled?: unknown;
      vpsApiBaseUrl?: unknown;
      risk?: Partial<Record<string, unknown>>;
    },
    adminEmail: string,
  ): { ok: true; overview: AutoTraderOverviewDto } | { ok: false; error: string } {
    if (patch.accessMode !== undefined) {
      if (
        patch.accessMode !== 'ADMIN_ONLY' &&
        patch.accessMode !== 'PREMIUM_ONLY' &&
        patch.accessMode !== 'FREE_ACCESS'
      ) {
        return { ok: false, error: 'Mode d’accès invalide.' };
      }
      this.db.accessMode = patch.accessMode;
      this.pushEvent('INFO', 'ADMIN', 'ACCESS_MODE', `Mode d’accès défini sur ${patch.accessMode}.`);
    }

    if (patch.vpsApiBaseUrl !== undefined) {
      const urlStr = String(patch.vpsApiBaseUrl).trim();
      if (!isValidHttpsBaseUrl(urlStr)) {
        return { ok: false, error: 'L’URL du serveur API VPS doit utiliser HTTPS (pas de localhost ni HTTP).' };
      }
      this.db.vpsApiBaseUrl = urlStr;
      this.pushEvent(
        'INFO',
        'ADMIN',
        'VPS_URL_UPDATED',
        urlStr ? `Emplacement URL API VPS enregistré (${urlStr}).` : 'URL API VPS effacée.',
      );
    }

    if (patch.risk) {
      const checked = validateRiskSettingsPatch(this.db.risk, patch.risk);
      if (!checked.ok) {
        this.pushEvent('SAFETY', 'RISK_GUARD', 'RISK_REJECTED', checked.error);
        this.persist();
        return checked;
      }
      this.db.risk = checked.next;
      this.pushEvent(
        'INFO',
        'ADMIN',
        'RISK_UPDATED',
        `Risque mis à jour : ${checked.next.riskPercentPerTrade}%/trade, max ${checked.next.maxSimultaneousPositions} pos., spread max ${checked.next.maxAllowedSpreadPoints} pts.`,
      );
    }

    if (patch.botEnabled !== undefined) {
      const wantOn = Boolean(patch.botEnabled);
      if (wantOn && this.db.emergencyStop) {
        return {
          ok: false,
          error: 'Arrêt d’urgence actif. Réinitialisez explicitement l’arrêt d’urgence avant de relancer l’observation.',
        };
      }
      this.db.botEnabled = wantOn;
      this.pushEvent(
        wantOn ? 'INFO' : 'WARN',
        'ADMIN',
        wantOn ? 'BOT_OBS_ON' : 'BOT_OBS_OFF',
        wantOn
          ? 'Mode observation/simulation activé (trading réel toujours verrouillé).'
          : 'Robot désactivé par l’administrateur.',
      );
    }

    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return { ok: true, overview: this.getOverview() };
  }

  triggerEmergencyStop(reason: string, adminEmail: string): AutoTraderOverviewDto {
    const ts = nowIso();
    this.db.emergencyStop = true;
    this.db.botEnabled = false;
    this.db.emergencyStopAtUtc = ts;
    this.db.emergencyStopReason = reason.trim().slice(0, 200) || 'Arrêt d’urgence manuel administrateur';
    this.pushEvent('SAFETY', 'ADMIN', 'EMERGENCY_STOP', `ARRÊT D’URGENCE DÉCLENCHÉ : ${this.db.emergencyStopReason}`);
    this.db.updatedAtUtc = ts;
    this.db.updatedBy = adminEmail;
    this.persist();
    return this.getOverview();
  }

  resetEmergencyStop(adminEmail: string): AutoTraderOverviewDto {
    this.db.emergencyStop = false;
    this.db.emergencyStopAtUtc = null;
    this.db.emergencyStopReason = null;
    this.pushEvent('INFO', 'ADMIN', 'EMERGENCY_RESET', 'Arrêt d’urgence levé par l’administrateur (bot toujours arrêté jusqu’à réactivation manuelle).');
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return this.getOverview();
  }

  rotateEaToken(adminEmail: string): { token: string; overview: AutoTraderOverviewDto } {
    const token = `novexia_ea_${crypto.randomBytes(24).toString('hex')}`;
    this.db.eaTokenHash = hashToken(token);
    this.db.eaTokenHint = `${token.slice(0, 14)}…${token.slice(-4)}`;
    this.db.eaTokenRotatedAtUtc = nowIso();
    this.pushEvent('INFO', 'ADMIN', 'EA_TOKEN_ROTATED', 'Nouveau jeton API sécurisé généré pour NOVEXIA_AUTO_TRADER.mq5 (seule son empreinte SHA-256 est conservée).');
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return { token, overview: this.getOverview() };
  }

  verifyEaBearerToken(rawToken: string): boolean {
    if (!this.db.eaTokenHash || !rawToken || rawToken.length < 20) return false;
    return timingSafeHexEqual(hashToken(rawToken), this.db.eaTokenHash);
  }

  recordEaHeartbeat(hb: EaHeartbeatRequest): AutoTraderOverviewDto {
    const ts = nowIso();
    this.db.lastHeartbeatUtc = ts;
    this.db.lastSyncUtc = ts;
    this.db.eaVersion = hb.eaVersion.slice(0, 32);
    this.db.lastAccount = hb.account;
    this.pushEvent(
      'INFO',
      'EA_BRIDGE',
      'EA_HEARTBEAT',
      `Heartbeat MT5 reçu (EA ${this.db.eaVersion}, broker ${hb.account.broker || '—'}, mode ${hb.account.accountMode}).`,
    );
    this.persist();
    return this.getOverview();
  }

  recordEaReport(report: EaExecutionReport): void {
    this.db.lastReportUtc = nowIso();
    if (report.idempotencyKey && !this.db.consumedIdempotencyKeys.includes(report.idempotencyKey)) {
      this.db.consumedIdempotencyKeys.push(report.idempotencyKey);
      if (this.db.consumedIdempotencyKeys.length > MAX_IDEMPOTENCY_KEYS) {
        this.db.consumedIdempotencyKeys = this.db.consumedIdempotencyKeys.slice(-MAX_IDEMPOTENCY_KEYS);
      }
    }
    this.pushEvent(
      report.status === 'ERROR' ? 'ERROR' : report.status === 'REJECTED' ? 'WARN' : 'INFO',
      'EA_BRIDGE',
      `EA_REPORT_${report.status}`,
      `Rapport EA (${report.commandId}) : ${report.message}`,
    );
    this.persist();
  }

  buildEaCommand(): EaSignalCommand {
    const d = this.db.lastDecision;
    const now = Date.now();
    if (this.db.emergencyStop) {
      return {
        commandId: `cmd-${crypto.randomBytes(4).toString('hex')}`,
        idempotencyKey: `emg-${now}`,
        issuedAtUtc: new Date(now).toISOString(),
        expiresAtUtc: new Date(now + 60_000).toISOString(),
        symbol: 'XAUUSD',
        timeframe: 'M5',
        action: 'EMERGENCY_CLOSE_ALL',
        executionAllowed: false,
        mode: 'OBSERVATION_SIMULATION',
        entryPrice: null,
        stopLoss: null,
        takeProfit: null,
        lotMode: this.db.risk.lotMode,
        fixedLotSize: this.db.risk.fixedLotSize,
        riskPercentPerTrade: this.db.risk.riskPercentPerTrade,
        maxAllowedSpreadPoints: this.db.risk.maxAllowedSpreadPoints,
        reason: this.db.emergencyStopReason ?? 'Arrêt d’urgence actif',
      };
    }

    const ageSec = d ? (now - Date.parse(d.generatedAtUtc)) / 1000 : Infinity;
    const fresh = d && Number.isFinite(ageSec) && ageSec <= this.db.risk.maxSignalAgeSeconds;
    const action =
      fresh && (d.actionLabel === 'BUY' || d.actionLabel === 'SELL')
        ? d.actionLabel
        : 'WAIT';

    return {
      commandId: `cmd-${crypto.randomBytes(4).toString('hex')}`,
      idempotencyKey: d?.idempotencyKey ?? `wait-${Math.floor(now / 60_000)}`,
      issuedAtUtc: new Date(now).toISOString(),
      expiresAtUtc: new Date(now + this.db.risk.maxSignalAgeSeconds * 1000).toISOString(),
      symbol: 'XAUUSD',
      timeframe: 'M5',
      action,
      executionAllowed: false, // REAL TRADING STRICTLY LOCKED IN V1
      mode: 'OBSERVATION_SIMULATION',
      entryPrice: fresh ? d.entryPrice : null,
      stopLoss: fresh ? d.stopLoss : null,
      takeProfit: fresh ? d.takeProfit1 : null,
      lotMode: this.db.risk.lotMode,
      fixedLotSize: this.db.risk.fixedLotSize,
      riskPercentPerTrade: this.db.risk.riskPercentPerTrade,
      maxAllowedSpreadPoints: this.db.risk.maxAllowedSpreadPoints,
      reason: fresh
        ? `${d.justification.slice(0, 180)} [VERROUILLÉ SIMULATION]`
        : 'Aucun signal frais valide — ATTENDRE [VERROUILLÉ SIMULATION].',
    };
  }

  validateSignalForExecution(input: {
    idempotencyKey: string;
    side: 'BUY' | 'SELL';
    entryPrice: number | null;
    stopLoss: number | null;
    takeProfit: number | null;
    lotSize: number;
    spreadPoints: number | null;
    signalTimestampUtc: string;
  }): { ok: true } | { ok: false; code: string; error: string } {
    if (this.db.emergencyStop) {
      return { ok: false, code: 'EMERGENCY_STOP', error: 'Arrêt d’urgence actif.' };
    }
    if (this.db.consumedIdempotencyKeys.includes(input.idempotencyKey)) {
      return { ok: false, code: 'DUPLICATE_SIGNAL', error: 'Instruction déjà traitée (doublon bloqué).' };
    }
    const ageSec = (Date.now() - Date.parse(input.signalTimestampUtc)) / 1000;
    if (!Number.isFinite(ageSec) || ageSec > this.db.risk.maxSignalAgeSeconds || ageSec < -60) {
      return { ok: false, code: 'SIGNAL_EXPIRED', error: 'Signal trop ancien ou horodatage invalide.' };
    }
    if (!input.entryPrice || input.entryPrice <= 0) {
      return { ok: false, code: 'NO_LIVE_PRICE', error: 'Prix XAUUSD réel indisponible — aucune position ouverte.' };
    }
    if (!input.stopLoss || input.stopLoss <= 0 || !input.takeProfit || input.takeProfit <= 0) {
      return { ok: false, code: 'SL_TP_REQUIRED', error: 'Stop Loss et Take Profit sont obligatoires.' };
    }
    if (input.side === 'BUY' && !(input.stopLoss < input.entryPrice && input.takeProfit > input.entryPrice)) {
      return { ok: false, code: 'INVALID_SL_TP', error: 'Pour un BUY : SL < Entrée < TP requis.' };
    }
    if (input.side === 'SELL' && !(input.stopLoss > input.entryPrice && input.takeProfit < input.entryPrice)) {
      return { ok: false, code: 'INVALID_SL_TP', error: 'Pour un SELL : TP < Entrée < SL requis.' };
    }
    if (!Number.isFinite(input.lotSize) || input.lotSize < 0.01 || input.lotSize > 10) {
      return { ok: false, code: 'INVALID_LOT', error: 'Volume invalide (0,01 à 10,00 lots).' };
    }
    if (
      typeof input.spreadPoints === 'number' &&
      input.spreadPoints > this.db.risk.maxAllowedSpreadPoints
    ) {
      return {
        ok: false,
        code: 'SPREAD_EXCEEDED',
        error: `Spread (${input.spreadPoints} pts) > limite autorisée (${this.db.risk.maxAllowedSpreadPoints} pts).`,
      };
    }
    const openCount = this.db.positions.filter((p) => p.status === 'OPEN').length;
    if (openCount >= this.db.risk.maxSimultaneousPositions) {
      return {
        ok: false,
        code: 'MAX_POSITIONS',
        error: `Nombre maximum de positions simultanées atteint (${this.db.risk.maxSimultaneousPositions}).`,
      };
    }
    const daily = this.getDailyStats();
    if (daily.tradesCount >= this.db.risk.maxTradesPerDay) {
      return {
        ok: false,
        code: 'MAX_DAILY_TRADES',
        error: `Limite quotidienne de transactions atteinte (${this.db.risk.maxTradesPerDay}).`,
      };
    }
    if (daily.realizedPnlUsd <= -daily.maxDailyLossUsdEstimate) {
      return {
        ok: false,
        code: 'MAX_DAILY_LOSS',
        error: 'Perte journalière maximale atteinte — nouvelles entrées bloquées.',
      };
    }
    return { ok: true };
  }

  openSimulatedPosition(
    input: {
      side: 'BUY' | 'SELL';
      entryPrice: number;
      stopLoss: number;
      takeProfit: number;
      lotSize?: number;
      spreadPoints: number | null;
      signalId?: string | null;
      signalTimestampUtc?: string;
      idempotencyKey?: string;
      comment?: string;
    },
    adminEmail: string,
  ): { ok: true; position: AutoTraderPositionDto; overview: AutoTraderOverviewDto } | { ok: false; error: string } {
    const lot = Number(input.lotSize ?? this.db.risk.fixedLotSize);
    const idemp = input.idempotencyKey ?? `sim-${crypto.randomBytes(6).toString('hex')}`;
    const guard = this.validateSignalForExecution({
      idempotencyKey: idemp,
      side: input.side,
      entryPrice: input.entryPrice,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
      lotSize: lot,
      spreadPoints: input.spreadPoints,
      signalTimestampUtc: input.signalTimestampUtc ?? nowIso(),
    });
    if (!guard.ok) {
      this.pushEvent('SAFETY', 'RISK_GUARD', guard.code, `Position simulée refusée : ${guard.error}`);
      this.persist();
      return { ok: false, error: guard.error };
    }

    const pos: AutoTraderPositionDto = {
      id: `pos-${crypto.randomBytes(5).toString('hex')}`,
      ticket: `SIM-${Date.now().toString().slice(-6)}`,
      mode: 'SIMULATION',
      symbol: 'XAUUSD',
      side: input.side,
      lotSize: Math.round(lot * 100) / 100,
      entryPrice: Math.round(input.entryPrice * 100) / 100,
      stopLoss: Math.round(input.stopLoss * 100) / 100,
      takeProfit: Math.round(input.takeProfit * 100) / 100,
      openTimeUtc: nowIso(),
      closeTimeUtc: null,
      closePrice: null,
      pnlUsd: 0,
      status: 'OPEN',
      signalId: input.signalId ?? null,
      comment: (input.comment || 'Observation / Simulation (aucun ordre réel)').slice(0, 120),
    };
    this.db.positions.unshift(pos);
    this.db.consumedIdempotencyKeys.push(idemp);
    if (this.db.consumedIdempotencyKeys.length > MAX_IDEMPOTENCY_KEYS) {
      this.db.consumedIdempotencyKeys = this.db.consumedIdempotencyKeys.slice(-MAX_IDEMPOTENCY_KEYS);
    }
    this.pushEvent(
      'INFO',
      'SIMULATOR',
      'SIM_OPEN',
      `Position SIMULÉE ouverte : ${pos.side} ${pos.lotSize} lot XAUUSD @ ${pos.entryPrice} (SL ${pos.stopLoss} / TP ${pos.takeProfit}).`,
    );
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return { ok: true, position: pos, overview: this.getOverview() };
  }

  closeSimulatedPosition(
    positionId: string,
    closePrice: number,
    adminEmail: string,
  ): { ok: true; position: AutoTraderPositionDto; overview: AutoTraderOverviewDto } | { ok: false; error: string } {
    const pos = this.db.positions.find((p) => p.id === positionId);
    if (!pos) return { ok: false, error: 'Position introuvable.' };
    if (pos.status !== 'OPEN') return { ok: false, error: 'Position déjà clôturée.' };
    if (!Number.isFinite(closePrice) || closePrice <= 0) {
      return { ok: false, error: 'Cours de clôture réel indisponible.' };
    }
    const delta = pos.side === 'BUY' ? closePrice - pos.entryPrice : pos.entryPrice - closePrice;
    const pnl = Math.round(delta * pos.lotSize * XAUUSD_CONTRACT_SIZE * 100) / 100;
    pos.status = 'CLOSED';
    pos.closePrice = Math.round(closePrice * 100) / 100;
    pos.closeTimeUtc = nowIso();
    pos.pnlUsd = pnl;

    this.pushEvent(
      'INFO',
      'SIMULATOR',
      'SIM_CLOSE',
      `Position SIMULÉE fermée : ${pos.ticket} @ ${pos.closePrice} (P&L simulé ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USD).`,
    );
    this.db.updatedAtUtc = nowIso();
    this.db.updatedBy = adminEmail;
    this.persist();
    return { ok: true, position: pos, overview: this.getOverview() };
  }
}

export const autoTraderStore = new AutoTraderStore();
