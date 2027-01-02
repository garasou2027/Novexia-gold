import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type WorkspaceLanguage = 'fr' | 'en' | 'ar' | 'es' | 'de' | 'ru' | 'zh';
export type WorkspaceTimeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';
export type MarketType = 'FOREX_GOLD' | 'CRYPTO' | 'INDICES' | 'STOCKS' | 'COMMODITIES';
export type AccountType = 'DEMO' | 'LIVE' | 'PAPER';
export type BaseCurrency = 'USD' | 'EUR' | 'GBP' | 'USDT';
export type AccountStatus = 'ACTIVE' | 'ARCHIVED';
export type PlanDirection = 'BUY' | 'SELL' | 'WAIT';
export type PlanStatus = 'DRAFT' | 'ACTIVE' | 'EXECUTED' | 'CANCELLED' | 'CLOSED';
export type TradeDirection = 'BUY' | 'SELL';
export type TradeResult = 'WIN' | 'LOSS' | 'BREAKEVEN' | 'OPEN';
export type ExposureRating = 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';

export interface UserSettingsRecord {
  id: 'preferences';
  userId: string;
  language: WorkspaceLanguage;
  preferredTimeframe: WorkspaceTimeframe;
  timezone: string;
  defaultSymbol: string;
  riskPerTradePct: number;
  notificationsEnabled: boolean;
  updatedAtUtc: string;
}

export interface TradingAccountRecord {
  id: string;
  userId: string;
  label: string;
  brokerName: string;
  marketType: MarketType;
  accountType: AccountType;
  baseCurrency: BaseCurrency;
  startingBalance: number;
  leverage: number;
  riskLimitPct: number;
  status: AccountStatus;
  notes: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface TradePlanRecord {
  id: string;
  userId: string;
  accountId: string;
  symbol: string;
  direction: PlanDirection;
  timeframe: WorkspaceTimeframe;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2?: number;
  takeProfit3?: number;
  riskPct: number;
  rrRatio: number;
  status: PlanStatus;
  thesis: string;
  invalidation: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface TradingHistoryRecord {
  id: string;
  userId: string;
  accountId: string;
  planId?: string;
  symbol: string;
  direction: TradeDirection;
  entryPrice: number;
  exitPrice: number;
  positionSize: number;
  pnlAmount: number;
  pnlPct: number;
  result: TradeResult;
  openedAtIso: string;
  closedAtIso?: string;
  notes: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface RiskReportRecord {
  id: string;
  userId: string;
  accountId: string;
  periodLabel: string;
  totalTrades: number;
  winRatePct: number;
  maxDrawdownPct: number;
  profitFactor: number;
  avgRiskPct: number;
  avgRrRatio: number;
  exposureRating: ExposureRating;
  summary: string;
  recommendations: string;
  generatedAtIso: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

interface WorkspaceDbShape {
  settings: Record<string, UserSettingsRecord>;
  tradingAccounts: Record<string, TradingAccountRecord>;
  tradePlans: Record<string, TradePlanRecord>;
  tradingHistory: Record<string, TradingHistoryRecord>;
  riskReports: Record<string, RiskReportRecord>;
}

export class WorkspaceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
    this.status = status;
  }
}

const FORBIDDEN_SECRET_KEYS = new Set([
  'apikey',
  'api_key',
  'apisecret',
  'api_secret',
  'secret',
  'secretkey',
  'secret_key',
  'brokerpassword',
  'broker_password',
  'brokersecret',
  'broker_secret',
  'password',
  'passphrase',
  'privatekey',
  'private_key',
  'seedphrase',
  'seed_phrase',
  'mnemonic',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'credentials',
  'brokercredentials',
  'broker_credentials',
  'clientsecret',
  'client_secret',
]);

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const LANGUAGES = new Set<WorkspaceLanguage>(['fr', 'en', 'ar', 'es', 'de', 'ru', 'zh']);
const TIMEFRAMES = new Set<WorkspaceTimeframe>(['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1']);
const MARKET_TYPES = new Set<MarketType>(['FOREX_GOLD', 'CRYPTO', 'INDICES', 'STOCKS', 'COMMODITIES']);
const ACCOUNT_TYPES = new Set<AccountType>(['DEMO', 'LIVE', 'PAPER']);
const CURRENCIES = new Set<BaseCurrency>(['USD', 'EUR', 'GBP', 'USDT']);
const ACCOUNT_STATUSES = new Set<AccountStatus>(['ACTIVE', 'ARCHIVED']);
const PLAN_DIRECTIONS = new Set<PlanDirection>(['BUY', 'SELL', 'WAIT']);
const PLAN_STATUSES = new Set<PlanStatus>(['DRAFT', 'ACTIVE', 'EXECUTED', 'CANCELLED', 'CLOSED']);
const TRADE_DIRECTIONS = new Set<TradeDirection>(['BUY', 'SELL']);
const TRADE_RESULTS = new Set<TradeResult>(['WIN', 'LOSS', 'BREAKEVEN', 'OPEN']);

export function findForbiddenSecretKey(value: unknown, depth = 0): string | null {
  if (depth > 6 || !value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenSecretKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_KEYS.has(k.toLowerCase())) return k;
    const nested = findForbiddenSecretKey(v, depth + 1);
    if (nested) return nested;
  }
  return null;
}

export function assertNoSecretFields(payload: unknown): void {
  const forbidden = findForbiddenSecretKey(payload);
  if (forbidden) {
    throw new WorkspaceError(
      'SECRET_FIELD_FORBIDDEN',
      `Champ sensible interdit (${forbidden}). Ne stockez jamais de clés API, identifiants courtier ou phrases secrètes.`,
      400,
    );
  }
}

function assertValidId(id: string, label = 'id'): string {
  const clean = (id ?? '').trim();
  if (!VALID_ID_RE.test(clean)) {
    throw new WorkspaceError('INVALID_ID', `Identifiant invalide (${label}).`, 400);
  }
  return clean;
}

function cleanStr(val: unknown, max: number, min = 0, field = 'field'): string {
  if (typeof val !== 'string') {
    throw new WorkspaceError('INVALID_FIELD', `Le champ ${field} doit être un texte.`, 400);
  }
  const s = val.trim();
  if (s.length < min || s.length > max) {
    throw new WorkspaceError('INVALID_FIELD', `Le champ ${field} doit contenir entre ${min} et ${max} caractères.`, 400);
  }
  return s;
}

function cleanNum(val: unknown, min: number, max: number, field = 'field'): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new WorkspaceError('INVALID_FIELD', `Le champ ${field} doit être un nombre entre ${min} et ${max}.`, 400);
  }
  return n;
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export class WorkspaceStore {
  private readonly filePath: string;
  private db: WorkspaceDbShape;

  constructor(customPath?: string) {
    this.filePath = customPath ?? path.resolve(process.cwd(), 'data', 'user_workspace.json');
    this.db = this.load();
  }

  private emptyDb(): WorkspaceDbShape {
    return {
      settings: {},
      tradingAccounts: {},
      tradePlans: {},
      tradingHistory: {},
      riskReports: {},
    };
  }

  private load(): WorkspaceDbShape {
    try {
      if (!fs.existsSync(this.filePath)) return this.emptyDb();
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<WorkspaceDbShape>;
      return {
        settings: raw.settings ?? {},
        tradingAccounts: raw.tradingAccounts ?? {},
        tradePlans: raw.tradePlans ?? {},
        tradingHistory: raw.tradingHistory ?? {},
        riskReports: raw.riskReports ?? {},
      };
    } catch {
      return this.emptyDb();
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  private assertOwned<T extends { userId: string }>(record: T | undefined, userId: string, label: string): T {
    if (!record) {
      throw new WorkspaceError('NOT_FOUND', `${label} introuvable.`, 404);
    }
    if (record.userId !== userId) {
      throw new WorkspaceError('FORBIDDEN', `Accès refusé à ce ${label.toLowerCase()}.`, 403);
    }
    return record;
  }

  // ── Settings ───────────────────────────────────────────────────────
  getSettings(userId: string): UserSettingsRecord {
    const existing = this.db.settings[userId];
    if (existing) return existing;
    return {
      id: 'preferences',
      userId,
      language: 'fr',
      preferredTimeframe: 'M15',
      timezone: 'Africa/Algiers',
      defaultSymbol: 'XAUUSD',
      riskPerTradePct: 1,
      notificationsEnabled: true,
      updatedAtUtc: new Date().toISOString(),
    };
  }

  saveSettings(userId: string, input: Record<string, unknown>): UserSettingsRecord {
    assertNoSecretFields(input);
    const prev = this.getSettings(userId);
    const language = (input.language ?? prev.language) as WorkspaceLanguage;
    if (!LANGUAGES.has(language)) {
      throw new WorkspaceError('INVALID_FIELD', 'Langue non prise en charge.', 400);
    }
    const preferredTimeframe = (input.preferredTimeframe ?? prev.preferredTimeframe) as WorkspaceTimeframe;
    if (!TIMEFRAMES.has(preferredTimeframe)) {
      throw new WorkspaceError('INVALID_FIELD', 'Unité de temps invalide.', 400);
    }
    const record: UserSettingsRecord = {
      id: 'preferences',
      userId,
      language,
      preferredTimeframe,
      timezone: cleanStr(input.timezone ?? prev.timezone, 64, 2, 'timezone'),
      defaultSymbol: cleanStr(input.defaultSymbol ?? prev.defaultSymbol, 20, 1, 'defaultSymbol').toUpperCase(),
      riskPerTradePct: cleanNum(input.riskPerTradePct ?? prev.riskPerTradePct, 0.05, 20, 'riskPerTradePct'),
      notificationsEnabled:
        typeof input.notificationsEnabled === 'boolean'
          ? input.notificationsEnabled
          : prev.notificationsEnabled,
      updatedAtUtc: new Date().toISOString(),
    };
    this.db.settings[userId] = record;
    this.save();
    return record;
  }

  // ── Trading Accounts (NO broker secrets/credentials) ───────────────
  listAccounts(userId: string): TradingAccountRecord[] {
    return Object.values(this.db.tradingAccounts)
      .filter((a) => a.userId === userId)
      .sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  }

  getAccount(userId: string, accountId: string): TradingAccountRecord {
    const id = assertValidId(accountId, 'accountId');
    return this.assertOwned(this.db.tradingAccounts[id], userId, 'Compte de trading');
  }

  createAccount(userId: string, input: Record<string, unknown>): TradingAccountRecord {
    assertNoSecretFields(input);
    const marketType = input.marketType as MarketType;
    const accountType = input.accountType as AccountType;
    const baseCurrency = input.baseCurrency as BaseCurrency;
    const status = (input.status ?? 'ACTIVE') as AccountStatus;
    if (!MARKET_TYPES.has(marketType)) throw new WorkspaceError('INVALID_FIELD', 'marketType invalide.', 400);
    if (!ACCOUNT_TYPES.has(accountType)) throw new WorkspaceError('INVALID_FIELD', 'accountType invalide.', 400);
    if (!CURRENCIES.has(baseCurrency)) throw new WorkspaceError('INVALID_FIELD', 'baseCurrency invalide.', 400);
    if (!ACCOUNT_STATUSES.has(status)) throw new WorkspaceError('INVALID_FIELD', 'status invalide.', 400);

    const now = new Date().toISOString();
    const record: TradingAccountRecord = {
      id: makeId('acc'),
      userId,
      label: cleanStr(input.label, 100, 1, 'label'),
      brokerName: cleanStr(input.brokerName, 80, 1, 'brokerName'),
      marketType,
      accountType,
      baseCurrency,
      startingBalance: cleanNum(input.startingBalance, 0, 100000000, 'startingBalance'),
      leverage: cleanNum(input.leverage, 1, 1000, 'leverage'),
      riskLimitPct: cleanNum(input.riskLimitPct, 0.1, 50, 'riskLimitPct'),
      status,
      notes: cleanStr(input.notes ?? '', 500, 0, 'notes'),
      createdAtUtc: now,
      updatedAtUtc: now,
    };
    this.db.tradingAccounts[record.id] = record;
    this.save();
    return record;
  }

  updateAccount(userId: string, accountId: string, input: Record<string, unknown>): TradingAccountRecord {
    assertNoSecretFields(input);
    const prev = this.getAccount(userId, accountId);
    const marketType = (input.marketType ?? prev.marketType) as MarketType;
    const accountType = (input.accountType ?? prev.accountType) as AccountType;
    const baseCurrency = (input.baseCurrency ?? prev.baseCurrency) as BaseCurrency;
    const status = (input.status ?? prev.status) as AccountStatus;
    if (!MARKET_TYPES.has(marketType)) throw new WorkspaceError('INVALID_FIELD', 'marketType invalide.', 400);
    if (!ACCOUNT_TYPES.has(accountType)) throw new WorkspaceError('INVALID_FIELD', 'accountType invalide.', 400);
    if (!CURRENCIES.has(baseCurrency)) throw new WorkspaceError('INVALID_FIELD', 'baseCurrency invalide.', 400);
    if (!ACCOUNT_STATUSES.has(status)) throw new WorkspaceError('INVALID_FIELD', 'status invalide.', 400);

    const updated: TradingAccountRecord = {
      ...prev,
      id: prev.id,
      userId: prev.userId,
      createdAtUtc: prev.createdAtUtc,
      label: cleanStr(input.label ?? prev.label, 100, 1, 'label'),
      brokerName: cleanStr(input.brokerName ?? prev.brokerName, 80, 1, 'brokerName'),
      marketType,
      accountType,
      baseCurrency,
      startingBalance: cleanNum(input.startingBalance ?? prev.startingBalance, 0, 100000000, 'startingBalance'),
      leverage: cleanNum(input.leverage ?? prev.leverage, 1, 1000, 'leverage'),
      riskLimitPct: cleanNum(input.riskLimitPct ?? prev.riskLimitPct, 0.1, 50, 'riskLimitPct'),
      status,
      notes: cleanStr(input.notes ?? prev.notes, 500, 0, 'notes'),
      updatedAtUtc: new Date().toISOString(),
    };
    this.db.tradingAccounts[prev.id] = updated;
    this.save();
    return updated;
  }

  deleteAccount(userId: string, accountId: string): void {
    const existing = this.getAccount(userId, accountId);
    delete this.db.tradingAccounts[existing.id];
    this.save();
  }

  // ── Trade Plans ────────────────────────────────────────────────────
  listPlans(userId: string): TradePlanRecord[] {
    return Object.values(this.db.tradePlans)
      .filter((p) => p.userId === userId)
      .sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  }

  getPlan(userId: string, planId: string): TradePlanRecord {
    const id = assertValidId(planId, 'planId');
    return this.assertOwned(this.db.tradePlans[id], userId, 'Plan de trading');
  }

  createPlan(userId: string, input: Record<string, unknown>): TradePlanRecord {
    assertNoSecretFields(input);
    const accountId = assertValidId(String(input.accountId ?? ''), 'accountId');
    this.getAccount(userId, accountId); // Enforce ownership of referenced account!
    const direction = input.direction as PlanDirection;
    const timeframe = input.timeframe as WorkspaceTimeframe;
    const status = (input.status ?? 'DRAFT') as PlanStatus;
    if (!PLAN_DIRECTIONS.has(direction)) throw new WorkspaceError('INVALID_FIELD', 'direction invalide.', 400);
    if (!TIMEFRAMES.has(timeframe)) throw new WorkspaceError('INVALID_FIELD', 'timeframe invalide.', 400);
    if (!PLAN_STATUSES.has(status)) throw new WorkspaceError('INVALID_FIELD', 'status invalide.', 400);

    const now = new Date().toISOString();
    const record: TradePlanRecord = {
      id: makeId('plan'),
      userId,
      accountId,
      symbol: cleanStr(input.symbol, 24, 1, 'symbol').toUpperCase(),
      direction,
      timeframe,
      entryPrice: cleanNum(input.entryPrice, 0.000001, 100000000, 'entryPrice'),
      stopLoss: cleanNum(input.stopLoss, 0.000001, 100000000, 'stopLoss'),
      takeProfit1: cleanNum(input.takeProfit1, 0.000001, 100000000, 'takeProfit1'),
      ...(input.takeProfit2 !== undefined && input.takeProfit2 !== ''
        ? { takeProfit2: cleanNum(input.takeProfit2, 0, 100000000, 'takeProfit2') }
        : {}),
      ...(input.takeProfit3 !== undefined && input.takeProfit3 !== ''
        ? { takeProfit3: cleanNum(input.takeProfit3, 0, 100000000, 'takeProfit3') }
        : {}),
      riskPct: cleanNum(input.riskPct, 0.05, 20, 'riskPct'),
      rrRatio: cleanNum(input.rrRatio ?? 0, 0, 100, 'rrRatio'),
      status,
      thesis: cleanStr(input.thesis ?? '', 1000, 0, 'thesis'),
      invalidation: cleanStr(input.invalidation ?? '', 500, 0, 'invalidation'),
      createdAtUtc: now,
      updatedAtUtc: now,
    };
    this.db.tradePlans[record.id] = record;
    this.save();
    return record;
  }

  updatePlan(userId: string, planId: string, input: Record<string, unknown>): TradePlanRecord {
    assertNoSecretFields(input);
    const prev = this.getPlan(userId, planId);
    const accountId = input.accountId !== undefined ? assertValidId(String(input.accountId), 'accountId') : prev.accountId;
    if (accountId !== prev.accountId) this.getAccount(userId, accountId);
    const direction = (input.direction ?? prev.direction) as PlanDirection;
    const timeframe = (input.timeframe ?? prev.timeframe) as WorkspaceTimeframe;
    const status = (input.status ?? prev.status) as PlanStatus;
    if (!PLAN_DIRECTIONS.has(direction)) throw new WorkspaceError('INVALID_FIELD', 'direction invalide.', 400);
    if (!TIMEFRAMES.has(timeframe)) throw new WorkspaceError('INVALID_FIELD', 'timeframe invalide.', 400);
    if (!PLAN_STATUSES.has(status)) throw new WorkspaceError('INVALID_FIELD', 'status invalide.', 400);

    const updated: TradePlanRecord = {
      ...prev,
      id: prev.id,
      userId: prev.userId,
      createdAtUtc: prev.createdAtUtc,
      accountId,
      symbol: cleanStr(input.symbol ?? prev.symbol, 24, 1, 'symbol').toUpperCase(),
      direction,
      timeframe,
      entryPrice: cleanNum(input.entryPrice ?? prev.entryPrice, 0.000001, 100000000, 'entryPrice'),
      stopLoss: cleanNum(input.stopLoss ?? prev.stopLoss, 0.000001, 100000000, 'stopLoss'),
      takeProfit1: cleanNum(input.takeProfit1 ?? prev.takeProfit1, 0.000001, 100000000, 'takeProfit1'),
      riskPct: cleanNum(input.riskPct ?? prev.riskPct, 0.05, 20, 'riskPct'),
      rrRatio: cleanNum(input.rrRatio ?? prev.rrRatio, 0, 100, 'rrRatio'),
      status,
      thesis: cleanStr(input.thesis ?? prev.thesis, 1000, 0, 'thesis'),
      invalidation: cleanStr(input.invalidation ?? prev.invalidation, 500, 0, 'invalidation'),
      updatedAtUtc: new Date().toISOString(),
    };
    this.db.tradePlans[prev.id] = updated;
    this.save();
    return updated;
  }

  deletePlan(userId: string, planId: string): void {
    const existing = this.getPlan(userId, planId);
    delete this.db.tradePlans[existing.id];
    this.save();
  }

  // ── Trading History ────────────────────────────────────────────────
  listTrades(userId: string): TradingHistoryRecord[] {
    return Object.values(this.db.tradingHistory)
      .filter((t) => t.userId === userId)
      .sort((a, b) => b.openedAtIso.localeCompare(a.openedAtIso));
  }

  getTrade(userId: string, tradeId: string): TradingHistoryRecord {
    const id = assertValidId(tradeId, 'tradeId');
    return this.assertOwned(this.db.tradingHistory[id], userId, 'Historique de trade');
  }

  createTrade(userId: string, input: Record<string, unknown>): TradingHistoryRecord {
    assertNoSecretFields(input);
    const accountId = assertValidId(String(input.accountId ?? ''), 'accountId');
    this.getAccount(userId, accountId);
    const direction = input.direction as TradeDirection;
    const result = input.result as TradeResult;
    if (!TRADE_DIRECTIONS.has(direction)) throw new WorkspaceError('INVALID_FIELD', 'direction invalide.', 400);
    if (!TRADE_RESULTS.has(result)) throw new WorkspaceError('INVALID_FIELD', 'result invalide.', 400);

    const now = new Date().toISOString();
    const record: TradingHistoryRecord = {
      id: makeId('trd'),
      userId,
      accountId,
      ...(typeof input.planId === 'string' && input.planId.trim()
        ? { planId: cleanStr(input.planId, 128, 1, 'planId') }
        : {}),
      symbol: cleanStr(input.symbol, 24, 1, 'symbol').toUpperCase(),
      direction,
      entryPrice: cleanNum(input.entryPrice, 0.000001, 100000000, 'entryPrice'),
      exitPrice: cleanNum(input.exitPrice ?? 0, 0, 100000000, 'exitPrice'),
      positionSize: cleanNum(input.positionSize, 0.000001, 100000000, 'positionSize'),
      pnlAmount: cleanNum(input.pnlAmount ?? 0, -100000000, 100000000, 'pnlAmount'),
      pnlPct: cleanNum(input.pnlPct ?? 0, -1000, 10000, 'pnlPct'),
      result,
      openedAtIso: cleanStr(input.openedAtIso ?? now, 64, 1, 'openedAtIso'),
      ...(typeof input.closedAtIso === 'string' && input.closedAtIso.trim()
        ? { closedAtIso: cleanStr(input.closedAtIso, 64, 1, 'closedAtIso') }
        : {}),
      notes: cleanStr(input.notes ?? '', 1000, 0, 'notes'),
      createdAtUtc: now,
      updatedAtUtc: now,
    };
    this.db.tradingHistory[record.id] = record;
    this.save();
    return record;
  }

  deleteTrade(userId: string, tradeId: string): void {
    const existing = this.getTrade(userId, tradeId);
    delete this.db.tradingHistory[existing.id];
    this.save();
  }

  // ── Risk Reports ───────────────────────────────────────────────────
  listReports(userId: string): RiskReportRecord[] {
    return Object.values(this.db.riskReports)
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.generatedAtIso.localeCompare(a.generatedAtIso));
  }

  getReport(userId: string, reportId: string): RiskReportRecord {
    const id = assertValidId(reportId, 'reportId');
    return this.assertOwned(this.db.riskReports[id], userId, 'Rapport de risque');
  }

  generateRiskReport(userId: string, input: Record<string, unknown>): RiskReportRecord {
    assertNoSecretFields(input);
    const accountId = assertValidId(String(input.accountId ?? ''), 'accountId');
    const account = this.getAccount(userId, accountId);
    const periodLabel = cleanStr(input.periodLabel ?? 'Bilan global', 80, 1, 'periodLabel');
    const trades = this.listTrades(userId).filter((t) => t.accountId === accountId && t.result !== 'OPEN');
    const totalTrades = trades.length;
    const wins = trades.filter((t) => t.result === 'WIN');
    const losses = trades.filter((t) => t.result === 'LOSS');
    const winRatePct = totalTrades > 0 ? Number(((wins.length / totalTrades) * 100).toFixed(2)) : 0;
    const grossProfit = wins.reduce((s, t) => s + Math.max(0, t.pnlAmount), 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + Math.min(0, t.pnlAmount), 0));
    const profitFactor = grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 10 : 0;

    let equity = account.startingBalance;
    let peak = Math.max(equity, 1);
    let maxDd = 0;
    for (const t of [...trades].reverse()) {
      equity += t.pnlAmount;
      if (equity > peak) peak = equity;
      const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
    }
    const maxDrawdownPct = Number(Math.min(100, Math.max(0, maxDd)).toFixed(2));
    const avgRiskPct = Number(Math.min(100, Math.max(0, account.riskLimitPct)).toFixed(2));
    const plans = this.listPlans(userId).filter((p) => p.accountId === accountId);
    const avgRrRatio =
      plans.length > 0
        ? Number((plans.reduce((s, p) => s + p.rrRatio, 0) / plans.length).toFixed(2))
        : 0;

    const exposureRating: ExposureRating =
      maxDrawdownPct >= 20 || avgRiskPct >= 5
        ? 'CRITICAL'
        : maxDrawdownPct >= 10 || avgRiskPct >= 2.5
          ? 'HIGH'
          : maxDrawdownPct >= 4 || avgRiskPct >= 1.5
            ? 'MODERATE'
            : 'LOW';

    const now = new Date().toISOString();
    const record: RiskReportRecord = {
      id: makeId('rsk'),
      userId,
      accountId,
      periodLabel,
      totalTrades,
      winRatePct,
      maxDrawdownPct,
      profitFactor,
      avgRiskPct,
      avgRrRatio,
      exposureRating,
      summary: `Rapport de risque pour ${account.label} (${totalTrades} trade(s) clôturé(s), taux de réussite ${winRatePct} %, drawdown max ${maxDrawdownPct} %).`,
      recommendations:
        exposureRating === 'CRITICAL' || exposureRating === 'HIGH'
          ? 'Réduisez immédiatement le risque par position et respectez la limite maximale de drawdown.'
          : 'Maintenez votre discipline de gestion du risque et vérifiez le ratio risque/rendement avant chaque entrée.',
      generatedAtIso: now,
      createdAtUtc: now,
      updatedAtUtc: now,
    };
    this.db.riskReports[record.id] = record;
    this.save();
    return record;
  }

  deleteReport(userId: string, reportId: string): void {
    const existing = this.getReport(userId, reportId);
    delete this.db.riskReports[existing.id];
    this.save();
  }

  // ── Export & Delete (Strictly Owner-Isolated) ──────────────────────
  exportUserWorkspace(userId: string) {
    return {
      exportedAtUtc: new Date().toISOString(),
      userId,
      settings: this.getSettings(userId),
      tradingAccounts: this.listAccounts(userId),
      tradePlans: this.listPlans(userId),
      tradingHistory: this.listTrades(userId),
      riskReports: this.listReports(userId),
    };
  }

  deleteUserWorkspace(userId: string): { deletedCount: number } {
    let deletedCount = 0;
    if (this.db.settings[userId]) {
      delete this.db.settings[userId];
      deletedCount++;
    }
    for (const [id, rec] of Object.entries(this.db.tradingAccounts)) {
      if (rec.userId === userId) {
        delete this.db.tradingAccounts[id];
        deletedCount++;
      }
    }
    for (const [id, rec] of Object.entries(this.db.tradePlans)) {
      if (rec.userId === userId) {
        delete this.db.tradePlans[id];
        deletedCount++;
      }
    }
    for (const [id, rec] of Object.entries(this.db.tradingHistory)) {
      if (rec.userId === userId) {
        delete this.db.tradingHistory[id];
        deletedCount++;
      }
    }
    for (const [id, rec] of Object.entries(this.db.riskReports)) {
      if (rec.userId === userId) {
        delete this.db.riskReports[id];
        deletedCount++;
      }
    }
    if (deletedCount > 0) this.save();
    return { deletedCount };
  }
}

export const workspaceStore = new WorkspaceStore();
