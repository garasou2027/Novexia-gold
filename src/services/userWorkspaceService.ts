import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, deleteCurrentFirebaseUser, getFreshFirebaseIdToken, handleFirestoreError, OperationType } from '../firebase.ts';
import { apiUrl, getFetchCredentials } from '../config/apiConfig.ts';
import { getAuthHeaders } from './saasApi.ts';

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

export interface UserSettingsDto {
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

export interface TradingAccountDto {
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

export interface TradePlanDto {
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

export interface TradingHistoryDto {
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

export interface RiskReportDto {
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

const FORBIDDEN_KEYS = new Set([
  'apikey', 'api_key', 'apisecret', 'api_secret', 'secret', 'secretkey',
  'brokerpassword', 'password', 'passphrase', 'privatekey', 'seedphrase',
  'mnemonic', 'accesstoken', 'refreshtoken', 'credentials',
]);

function assertNoSecrets(obj: unknown): void {
  if (!obj || typeof obj !== 'object') return;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k.toLowerCase())) {
      throw new Error(`Champ sensible interdit (${k}). Ne stockez jamais de clés API ou identifiants courtier.`);
    }
    if (v && typeof v === 'object') assertNoSecrets(v);
  }
}

async function workspaceFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const fbToken = await getFreshFirebaseIdToken();
  const baseHeaders = getAuthHeaders();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...baseHeaders,
    ...(init.headers as Record<string, string> | undefined),
  };
  if (!headers.Authorization && fbToken) {
    headers.Authorization = `Bearer ${fbToken}`;
  }
  const resp = await fetch(apiUrl(path), {
    ...init,
    cache: 'no-store',
    credentials: getFetchCredentials(),
    headers,
  });
  const data = (await resp.json().catch(() => ({}))) as { message?: string } & T;
  if (!resp.ok) {
    throw new Error(data.message || `Erreur serveur (${resp.status}).`);
  }
  return data;
}

function canUseVerifiedFirestore(): string | null {
  const u = auth.currentUser;
  if (u && u.uid && u.emailVerified) return u.uid;
  return null;
}

function toIso(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && 'toDate' in v && typeof (v as { toDate: () => Date }).toDate === 'function') {
    try {
      return (v as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  return new Date().toISOString();
}

export async function syncFirebaseUserProfile(fullName: string): Promise<void> {
  const uid = canUseVerifiedFirestore();
  const user = auth.currentUser;
  if (!uid || !user || !user.email) return;
  const path = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        email: user.email,
        fullName: (fullName || user.displayName || user.email.split('@')[0]).slice(0, 120),
        emailVerified: true,
        role: 'USER',
        accountStatus: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (fullName.trim()) {
      const prev = snap.data();
      await setDoc(ref, {
        uid: prev.uid,
        email: prev.email,
        fullName: fullName.trim().slice(0, 120),
        emailVerified: true,
        role: prev.role,
        accountStatus: prev.accountStatus,
        createdAt: prev.createdAt,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchWorkspaceSettings(): Promise<UserSettingsDto> {
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/settings/preferences`;
    try {
      const snap = await getDoc(doc(db, 'users', uid, 'settings', 'preferences'));
      if (snap.exists()) {
        const d = snap.data();
        return {
          id: 'preferences',
          userId: uid,
          language: (d.language as WorkspaceLanguage) ?? 'fr',
          preferredTimeframe: (d.preferredTimeframe as WorkspaceTimeframe) ?? 'M15',
          timezone: String(d.timezone ?? 'Africa/Algiers'),
          defaultSymbol: String(d.defaultSymbol ?? 'XAUUSD'),
          riskPerTradePct: Number(d.riskPerTradePct ?? 1),
          notificationsEnabled: Boolean(d.notificationsEnabled ?? true),
          updatedAtUtc: toIso(d.updatedAt),
        };
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
  }
  const resp = await workspaceFetch<{ settings: UserSettingsDto }>('/api/workspace/settings');
  return resp.settings;
}

export async function saveWorkspaceSettings(input: Partial<UserSettingsDto>): Promise<UserSettingsDto> {
  assertNoSecrets(input);
  const resp = await workspaceFetch<{ settings: UserSettingsDto }>('/api/workspace/settings', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/settings/preferences`;
    try {
      await setDoc(doc(db, 'users', uid, 'settings', 'preferences'), {
        id: 'preferences',
        userId: uid,
        language: resp.settings.language,
        preferredTimeframe: resp.settings.preferredTimeframe,
        timezone: resp.settings.timezone,
        defaultSymbol: resp.settings.defaultSymbol,
        riskPerTradePct: resp.settings.riskPerTradePct,
        notificationsEnabled: resp.settings.notificationsEnabled,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }
  return resp.settings;
}

export async function fetchTradingAccounts(): Promise<TradingAccountDto[]> {
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/trading_accounts`;
    try {
      const q = query(collection(db, 'users', uid, 'trading_accounts'), where('userId', '==', uid), limit(100));
      const snap = await getDocs(q);
      if (!snap.empty) {
        return snap.docs.map((d) => {
          const x = d.data();
          return {
            id: d.id,
            userId: String(x.userId),
            label: String(x.label),
            brokerName: String(x.brokerName),
            marketType: x.marketType as MarketType,
            accountType: x.accountType as AccountType,
            baseCurrency: x.baseCurrency as BaseCurrency,
            startingBalance: Number(x.startingBalance),
            leverage: Number(x.leverage),
            riskLimitPct: Number(x.riskLimitPct),
            status: x.status as AccountStatus,
            notes: String(x.notes ?? ''),
            createdAtUtc: toIso(x.createdAt),
            updatedAtUtc: toIso(x.updatedAt),
          };
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }
  const resp = await workspaceFetch<{ accounts: TradingAccountDto[] }>('/api/workspace/accounts');
  return resp.accounts;
}

export async function createTradingAccount(input: {
  label: string;
  brokerName: string;
  marketType: MarketType;
  accountType: AccountType;
  baseCurrency: BaseCurrency;
  startingBalance: number;
  leverage: number;
  riskLimitPct: number;
  notes?: string;
}): Promise<TradingAccountDto> {
  assertNoSecrets(input);
  const resp = await workspaceFetch<{ account: TradingAccountDto }>('/api/workspace/accounts', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const acc = resp.account;
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/trading_accounts/${acc.id}`;
    try {
      await setDoc(doc(db, 'users', uid, 'trading_accounts', acc.id), {
        id: acc.id,
        userId: uid,
        label: acc.label,
        brokerName: acc.brokerName,
        marketType: acc.marketType,
        accountType: acc.accountType,
        baseCurrency: acc.baseCurrency,
        startingBalance: acc.startingBalance,
        leverage: acc.leverage,
        riskLimitPct: acc.riskLimitPct,
        status: acc.status,
        notes: acc.notes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }
  return acc;
}

export async function deleteTradingAccount(accountId: string): Promise<void> {
  await workspaceFetch(`/api/workspace/accounts/${encodeURIComponent(accountId)}`, { method: 'DELETE' });
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/trading_accounts/${accountId}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'trading_accounts', accountId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }
}

export async function fetchTradePlans(): Promise<TradePlanDto[]> {
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/trade_plans`;
    try {
      const q = query(collection(db, 'users', uid, 'trade_plans'), where('userId', '==', uid), limit(100));
      const snap = await getDocs(q);
      if (!snap.empty) {
        return snap.docs.map((d) => {
          const x = d.data();
          return {
            id: d.id,
            userId: String(x.userId),
            accountId: String(x.accountId),
            symbol: String(x.symbol),
            direction: x.direction as PlanDirection,
            timeframe: x.timeframe as WorkspaceTimeframe,
            entryPrice: Number(x.entryPrice),
            stopLoss: Number(x.stopLoss),
            takeProfit1: Number(x.takeProfit1),
            ...(x.takeProfit2 !== undefined ? { takeProfit2: Number(x.takeProfit2) } : {}),
            ...(x.takeProfit3 !== undefined ? { takeProfit3: Number(x.takeProfit3) } : {}),
            riskPct: Number(x.riskPct),
            rrRatio: Number(x.rrRatio),
            status: x.status as PlanStatus,
            thesis: String(x.thesis ?? ''),
            invalidation: String(x.invalidation ?? ''),
            createdAtUtc: toIso(x.createdAt),
            updatedAtUtc: toIso(x.updatedAt),
          };
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }
  const resp = await workspaceFetch<{ plans: TradePlanDto[] }>('/api/workspace/plans');
  return resp.plans;
}

export async function createTradePlan(input: {
  accountId: string;
  symbol: string;
  direction: PlanDirection;
  timeframe: WorkspaceTimeframe;
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  riskPct: number;
  rrRatio: number;
  status?: PlanStatus;
  thesis?: string;
  invalidation?: string;
}): Promise<TradePlanDto> {
  assertNoSecrets(input);
  const resp = await workspaceFetch<{ plan: TradePlanDto }>('/api/workspace/plans', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const p = resp.plan;
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/trade_plans/${p.id}`;
    try {
      await setDoc(doc(db, 'users', uid, 'trade_plans', p.id), {
        id: p.id,
        userId: uid,
        accountId: p.accountId,
        symbol: p.symbol,
        direction: p.direction,
        timeframe: p.timeframe,
        entryPrice: p.entryPrice,
        stopLoss: p.stopLoss,
        takeProfit1: p.takeProfit1,
        riskPct: p.riskPct,
        rrRatio: p.rrRatio,
        status: p.status,
        thesis: p.thesis,
        invalidation: p.invalidation,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }
  return p;
}

export async function deleteTradePlan(planId: string): Promise<void> {
  await workspaceFetch(`/api/workspace/plans/${encodeURIComponent(planId)}`, { method: 'DELETE' });
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/trade_plans/${planId}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'trade_plans', planId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }
}

export async function fetchTradingHistory(): Promise<TradingHistoryDto[]> {
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/trading_history`;
    try {
      const q = query(collection(db, 'users', uid, 'trading_history'), where('userId', '==', uid), limit(100));
      const snap = await getDocs(q);
      if (!snap.empty) {
        return snap.docs.map((d) => {
          const x = d.data();
          return {
            id: d.id,
            userId: String(x.userId),
            accountId: String(x.accountId),
            ...(x.planId ? { planId: String(x.planId) } : {}),
            symbol: String(x.symbol),
            direction: x.direction as TradeDirection,
            entryPrice: Number(x.entryPrice),
            exitPrice: Number(x.exitPrice),
            positionSize: Number(x.positionSize),
            pnlAmount: Number(x.pnlAmount),
            pnlPct: Number(x.pnlPct),
            result: x.result as TradeResult,
            openedAtIso: String(x.openedAtIso),
            ...(x.closedAtIso ? { closedAtIso: String(x.closedAtIso) } : {}),
            notes: String(x.notes ?? ''),
            createdAtUtc: toIso(x.createdAt),
            updatedAtUtc: toIso(x.updatedAt),
          };
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }
  const resp = await workspaceFetch<{ history: TradingHistoryDto[] }>('/api/workspace/history');
  return resp.history;
}

export async function createTradingHistoryEntry(input: {
  accountId: string;
  symbol: string;
  direction: TradeDirection;
  entryPrice: number;
  exitPrice: number;
  positionSize: number;
  pnlAmount: number;
  pnlPct: number;
  result: TradeResult;
  notes?: string;
}): Promise<TradingHistoryDto> {
  assertNoSecrets(input);
  const resp = await workspaceFetch<{ trade: TradingHistoryDto }>('/api/workspace/history', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const tr = resp.trade;
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/trading_history/${tr.id}`;
    try {
      await setDoc(doc(db, 'users', uid, 'trading_history', tr.id), {
        id: tr.id,
        userId: uid,
        accountId: tr.accountId,
        symbol: tr.symbol,
        direction: tr.direction,
        entryPrice: tr.entryPrice,
        exitPrice: tr.exitPrice,
        positionSize: tr.positionSize,
        pnlAmount: tr.pnlAmount,
        pnlPct: tr.pnlPct,
        result: tr.result,
        openedAtIso: tr.openedAtIso,
        notes: tr.notes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }
  return tr;
}

export async function deleteTradingHistoryEntry(tradeId: string): Promise<void> {
  await workspaceFetch(`/api/workspace/history/${encodeURIComponent(tradeId)}`, { method: 'DELETE' });
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/trading_history/${tradeId}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'trading_history', tradeId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }
}

export async function fetchRiskReports(): Promise<RiskReportDto[]> {
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/risk_reports`;
    try {
      const q = query(collection(db, 'users', uid, 'risk_reports'), where('userId', '==', uid), limit(100));
      const snap = await getDocs(q);
      if (!snap.empty) {
        return snap.docs.map((d) => {
          const x = d.data();
          return {
            id: d.id,
            userId: String(x.userId),
            accountId: String(x.accountId),
            periodLabel: String(x.periodLabel),
            totalTrades: Number(x.totalTrades),
            winRatePct: Number(x.winRatePct),
            maxDrawdownPct: Number(x.maxDrawdownPct),
            profitFactor: Number(x.profitFactor),
            avgRiskPct: Number(x.avgRiskPct),
            avgRrRatio: Number(x.avgRrRatio),
            exposureRating: x.exposureRating as ExposureRating,
            summary: String(x.summary),
            recommendations: String(x.recommendations ?? ''),
            generatedAtIso: String(x.generatedAtIso),
            createdAtUtc: toIso(x.createdAt),
            updatedAtUtc: toIso(x.updatedAt),
          };
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }
  const resp = await workspaceFetch<{ reports: RiskReportDto[] }>('/api/workspace/risk-reports');
  return resp.reports;
}

export async function generateRiskReport(accountId: string, periodLabel: string): Promise<RiskReportDto> {
  const resp = await workspaceFetch<{ report: RiskReportDto }>('/api/workspace/risk-reports', {
    method: 'POST',
    body: JSON.stringify({ accountId, periodLabel }),
  });
  const r = resp.report;
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/risk_reports/${r.id}`;
    try {
      await setDoc(doc(db, 'users', uid, 'risk_reports', r.id), {
        id: r.id,
        userId: uid,
        accountId: r.accountId,
        periodLabel: r.periodLabel,
        totalTrades: r.totalTrades,
        winRatePct: r.winRatePct,
        maxDrawdownPct: r.maxDrawdownPct,
        profitFactor: r.profitFactor,
        avgRiskPct: r.avgRiskPct,
        avgRrRatio: r.avgRrRatio,
        exposureRating: r.exposureRating,
        summary: r.summary,
        recommendations: r.recommendations,
        generatedAtIso: r.generatedAtIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }
  return r;
}

export async function deleteRiskReport(reportId: string): Promise<void> {
  await workspaceFetch(`/api/workspace/risk-reports/${encodeURIComponent(reportId)}`, { method: 'DELETE' });
  const uid = canUseVerifiedFirestore();
  if (uid) {
    const path = `users/${uid}/risk_reports/${reportId}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'risk_reports', reportId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }
}

export async function exportUserDataJson(): Promise<void> {
  const serverExport = await workspaceFetch<{ data: Record<string, unknown> }>('/api/workspace/export');
  const blob = new Blob([JSON.stringify(serverExport.data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `novexia-export-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function deleteOwnFirestoreWorkspace(): Promise<void> {
  // Always delete server workspace records owned by authenticated caller
  await workspaceFetch('/api/workspace/account-data', { method: 'DELETE' }).catch(() => {});

  const uid = canUseVerifiedFirestore();
  if (uid) {
    const subcols = ['settings', 'trading_accounts', 'trade_plans', 'trading_history', 'risk_reports'];
    for (const sub of subcols) {
      const path = `users/${uid}/${sub}`;
      try {
        const snap = await getDocs(query(collection(db, 'users', uid, sub), where('userId', '==', uid), limit(200)));
        if (!snap.empty) {
          const batch = writeBatch(db);
          snap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, path);
      }
    }
    try {
      await deleteDoc(doc(db, 'profiles', uid));
    } catch {
      // Ignore if profile doc does not exist
    }
    try {
      await deleteDoc(doc(db, 'users', uid));
    } catch {
      // Ignore if user root doc does not exist
    }
  }

  if (auth.currentUser) {
    try {
      await deleteCurrentFirebaseUser();
    } catch {
      // May require recent login; caller notifies user cleanly
    }
  }
}
