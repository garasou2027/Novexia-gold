import type { FeedStatus } from '../xauusd/types.ts';
import type {
  IndicatorSnapshot,
  NewsRiskAssessment,
  PriceZone,
  SignalDirection,
  TrendBias,
} from '../xauusd/analysisTypes.ts';

export type AutoTraderAccessMode = 'ADMIN_ONLY' | 'PREMIUM_ONLY' | 'FREE_ACCESS';
export type AutoTraderOperatingMode = 'OBSERVATION_SIMULATION';
export type AutoTraderLotMode = 'FIXED' | 'AUTO';

export type ExnessConnectionStatus = 'WAITING_CONFIG' | 'CONNECTED' | 'ERROR';
export type Mt5ConnectionStatus = 'DISCONNECTED' | 'CONNECTED' | 'STALE';
export type VpsStatus = 'WAITING' | 'ONLINE' | 'OFFLINE';
export type AutoTradingStatus = 'DISABLED' | 'SIMULATION_ONLY';
export type NovexiaAiConnectionStatus = 'PREPARING' | 'CONNECTED' | 'DEGRADED' | 'UNAVAILABLE';

export interface AutoTraderRiskSettings {
  riskPercentPerTrade: number;
  lotMode: AutoTraderLotMode;
  fixedLotSize: number;
  maxSimultaneousPositions: number;
  maxAllowedSpreadPoints: number;
  maxDailyLossPercent: number;
  maxTradesPerDay: number;
  requireStopLoss: true;
  requireTakeProfit: true;
  maxSignalAgeSeconds: number;
  autoStopOnDisconnect: true;
  forbidMartingale: true;
  forbidUnlimitedPositions: true;
}

export const DEFAULT_RISK_SETTINGS: AutoTraderRiskSettings = {
  riskPercentPerTrade: 0.5,
  lotMode: 'AUTO',
  fixedLotSize: 0.01,
  maxSimultaneousPositions: 1,
  maxAllowedSpreadPoints: 35,
  maxDailyLossPercent: 2.0,
  maxTradesPerDay: 3,
  requireStopLoss: true,
  requireTakeProfit: true,
  maxSignalAgeSeconds: 300,
  autoStopOnDisconnect: true,
  forbidMartingale: true,
  forbidUnlimitedPositions: true,
};

export interface AutoTraderCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

export interface AutoTraderNewsItem {
  title: string;
  impact: string;
  source: string;
  publishedAtUtc: string;
  url: string | null;
}

export interface AutoTraderMarketSnapshot {
  symbol: 'XAUUSD';
  timeframe: 'M5';
  dataStatus: FeedStatus;
  provider: string;
  price: number | null;
  bid: number | null;
  ask: number | null;
  spread: number | null;
  spreadPoints: number | null;
  volatilityLabel: 'LOW' | 'NORMAL' | 'HIGH' | 'UNAVAILABLE';
  atr: number | null;
  trend: TrendBias | 'UNAVAILABLE';
  supportZones: PriceZone[];
  resistanceZones: PriceZone[];
  indicators: {
    rsi14: number | null;
    ema20: number | null;
    ema50: number | null;
    ema200: number | null;
    macdHistogram: number | null;
    atr14: number | null;
  } | null;
  candles: AutoTraderCandle[];
  news: AutoTraderNewsItem[];
  newsStatus: string;
  lastUpdatedUtc: string | null;
  fetchedAtUtc: string;
  stale: boolean;
  message: string;
}

export interface AutoTraderDecisionSnapshot {
  snapshotId: string;
  symbol: 'XAUUSD';
  timeframe: 'M5';
  dataStatus: FeedStatus;
  direction: SignalDirection;
  actionLabel: 'BUY' | 'SELL' | 'ATTENDRE';
  entryLow: number | null;
  entryHigh: number | null;
  entryPrice: number | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  takeProfit3: number | null;
  riskRewardTp1: number | null;
  confidenceScore: number;
  confidenceLabel: string;
  justification: string;
  evidence: string[];
  contradictions: string[];
  invalidation: string | null;
  newsRisk: NewsRiskAssessment;
  supportZones: PriceZone[];
  resistanceZones: PriceZone[];
  indicators: IndicatorSnapshot | null;
  generatedAtUtc: string;
  expiresAtUtc: string;
  idempotencyKey: string;
}

export interface AutoTraderPositionDto {
  id: string;
  ticket: string;
  mode: 'SIMULATION';
  symbol: 'XAUUSD';
  side: 'BUY' | 'SELL';
  lotSize: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  openTimeUtc: string;
  closeTimeUtc: string | null;
  closePrice: number | null;
  pnlUsd: number | null;
  status: 'OPEN' | 'CLOSED';
  signalId: string | null;
  comment: string;
}

export interface AutoTraderEventDto {
  id: string;
  timestampUtc: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'SAFETY';
  source: 'SERVER' | 'ADMIN' | 'AI_ENGINE' | 'RISK_GUARD' | 'SIMULATOR' | 'EA_BRIDGE';
  code: string;
  message: string;
}

export interface EaAccountSnapshot {
  broker: string;
  serverName: string;
  accountMode: 'DEMO' | 'REAL' | 'UNKNOWN';
  balance: number | null;
  equity: number | null;
  freeMargin: number | null;
  currency: string;
  openPositionsCount: number;
  terminalConnected: boolean;
  tradeAllowedInTerminal: boolean;
}

export interface EaHeartbeatRequest {
  eaVersion: string;
  symbol: 'XAUUSD';
  timeframe: 'M5';
  bid: number | null;
  ask: number | null;
  spreadPoints: number | null;
  account: EaAccountSnapshot;
  timestampUtc: string;
}

export interface EaSignalCommand {
  commandId: string;
  idempotencyKey: string;
  issuedAtUtc: string;
  expiresAtUtc: string;
  symbol: 'XAUUSD';
  timeframe: 'M5';
  action: 'BUY' | 'SELL' | 'WAIT' | 'EMERGENCY_CLOSE_ALL';
  executionAllowed: false;
  mode: AutoTraderOperatingMode;
  entryPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  lotMode: AutoTraderLotMode;
  fixedLotSize: number;
  riskPercentPerTrade: number;
  maxAllowedSpreadPoints: number;
  reason: string;
}

export interface EaExecutionReport {
  commandId: string;
  idempotencyKey: string;
  status: 'SIMULATED' | 'REJECTED' | 'ERROR' | 'ACK';
  ticket: string | null;
  executedPrice: number | null;
  errorCode: string | null;
  message: string;
  reportedAtUtc: string;
}

export interface AutoTraderEaBridgeState {
  tokenConfigured: boolean;
  tokenHint: string | null;
  tokenRotatedAtUtc: string | null;
  vpsApiBaseUrl: string;
  eaVersion: string | null;
  lastHeartbeatUtc: string | null;
  lastReportUtc: string | null;
  lastAccount: EaAccountSnapshot | null;
}

export interface AutoTraderOverviewDto {
  accessMode: AutoTraderAccessMode;
  operatingMode: AutoTraderOperatingMode;
  realTradingLocked: true;
  botEnabled: boolean;
  emergencyStop: boolean;
  emergencyStopAtUtc: string | null;
  emergencyStopReason: string | null;
  statuses: {
    exness: ExnessConnectionStatus;
    mt5: Mt5ConnectionStatus;
    vps: VpsStatus;
    autoTrading: AutoTradingStatus;
    novexiaAi: NovexiaAiConnectionStatus;
    server: 'ONLINE';
  };
  statusLabels: {
    exness: string;
    mt5: string;
    vps: string;
    autoTrading: string;
    novexiaAi: string;
  };
  risk: AutoTraderRiskSettings;
  eaBridge: AutoTraderEaBridgeState;
  lastSyncUtc: string | null;
  lastAnalysisUtc: string | null;
  lastDecision: AutoTraderDecisionSnapshot | null;
  openPositions: AutoTraderPositionDto[];
  closedPositions: AutoTraderPositionDto[];
  dailyStats: {
    dateUtc: string;
    tradesCount: number;
    realizedPnlUsd: number;
    maxDailyLossUsdEstimate: number;
  };
  events: AutoTraderEventDto[];
  deliverables: Array<{
    name: string;
    status: 'OPERATIONAL' | 'PENDING_VPS';
    note: string;
  }>;
  updatedAtUtc: string;
  updatedBy: string;
}

export const AUTO_TRADER_HONEST_LABELS = {
  exnessWaiting: 'EN ATTENTE DE CONFIGURATION',
  mt5Disconnected: 'NON CONNECTÉ',
  vpsWaiting: 'EN ATTENTE',
  autoTradingDisabled: 'DÉSACTIVÉ',
  aiPreparing: 'PRÉPARATION DE LA CONNEXION',
} as const;
