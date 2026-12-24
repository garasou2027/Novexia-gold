/**
 * NOVEXIA XAUUSD PRO AI — Shared Domain Types
 * Strictly scoped to instrument XAUUSD (Gold Spot / USD).
 */

export const ALLOWED_INSTRUMENT = 'XAUUSD' as const;

export type Timeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export const USER_TIMEFRAMES: readonly Timeframe[] = [
  'M1',
  'M5',
  'M15',
  'M30',
  'H1',
  'H4',
] as const;

export const TIMEFRAMES: readonly Timeframe[] = [
  'M1',
  'M5',
  'M15',
  'M30',
  'H1',
  'H4',
  'D1',
] as const;

export type FeedStatus =
  | 'LIVE'
  | 'DATA DELAYED'
  | 'STALE'
  | 'DATA FEED NOT CONFIGURED'
  | 'ERROR';

export type ProviderId = 'twelvedata' | 'goldapi' | 'alphavantage' | 'none';
export type NewsProviderId = 'fred' | 'finnhub' | 'newsapi' | 'none';

export type QualitySeverity = 'pass' | 'warn' | 'fail';

export interface QualityCheckResult {
  id:
    | 'symbol_validation'
    | 'freshness'
    | 'candle_continuity'
    | 'ohlc_coherence'
    | 'missing_values'
    | 'outliers'
    | 'timestamps'
    | 'duplicates'
    | 'timeframe_sync'
    | 'provider_state'
    | 'history_availability';
  label: string;
  severity: QualitySeverity;
  summary: string;
  details?: string;
}

export interface DataProvenance {
  provider: ProviderId;
  providerName: string;
  endpointType: 'rest' | 'websocket' | 'cache' | 'none';
  receivedSymbol: string | null;
  canonicalSymbol: string;
  fetchedAtUtc: string;
  fetchedAtAlgiers: string;
  sourceTimestampUtc: string | null;
  sourceTimestampAlgiers: string | null;
  cacheHit: boolean;
  rateLimitNote: string;
}

export interface XauusdQuote {
  symbol: string;
  price: number;
  bid: number | null;
  ask: number | null;
  spread: number | null;
  volume: number | null;
  change: number | null;
  changePercent: number | null;
  timestampMs: number;
  timestampUtc: string;
  timestampAlgiers: string;
  ageSeconds: number;
  status: FeedStatus;
  provenance: DataProvenance;
  receivedAtUtc?: string;
  receivedAtAlgiers?: string;
}

export interface OhlcCandle {
  timestampMs: number;
  timestampUtc: string;
  timestampAlgiers: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

export interface ValidationReport {
  instrument: string;
  timeframe: Timeframe | null;
  isValidForAnalysis: boolean;
  status: FeedStatus;
  checkedAtUtc: string;
  checkedAtAlgiers: string;
  totalCandles: number;
  missingGapCount: number;
  duplicateCount: number;
  incoherentCount: number;
  outlierCount: number;
  missingFieldCount: number;
  outOfOrderCount: number;
  blockingReasons: string[];
  checks: QualityCheckResult[];
}

export interface ProviderDescriptor {
  id: ProviderId;
  name: string;
  configured: boolean;
  envKey: string;
  docsUrl: string;
  supportsSpot: boolean;
  supportsBidAsk: boolean;
  supportsCandles: boolean;
  supportedTimeframes: Timeframe[];
  supportsWebSocket: boolean;
  rateLimitSummary: string;
  latencyProfile: string;
  limitations: string;
  status: FeedStatus;
  lastError: string | null;
  lastCheckedUtc: string | null;
}

export interface NewsProviderDescriptor {
  id: NewsProviderId;
  name: string;
  configured: boolean;
  envKey: string;
  docsUrl: string;
  coverage: string;
  limitations: string;
  status: 'CONFIGURED' | 'NOT CONFIGURED' | 'ERROR';
  lastError: string | null;
}

export interface ApiStatusResponse {
  module: string;
  phase: string;
  dataMode?: 'twelvedata' | 'legacy';
  instrument: string;
  instrumentLabel: string;
  excludedSymbolsNote: string;
  status: FeedStatus;
  displayState?: 'LIVE' | 'DELAYED' | 'OFFLINE';
  connectionState: 'connected' | 'delayed' | 'disconnected' | 'unconfigured';
  activeProvider: ProviderId;
  activeProviderName: string;
  wsEnabled: boolean;
  wsState: 'inactive' | 'connecting' | 'connected' | 'error';
  lastTickPrice?: number | null;
  lastTickSourceUtc?: string | null;
  lastTickSourceAlgiers?: string | null;
  lastTickReceivedUtc?: string | null;
  lastTickReceivedAlgiers?: string | null;
  lastTickAgeSec?: number | null;
  lastTickEndpoint?: 'websocket' | 'rest' | 'cache' | 'none';
  quota?: {
    creditsUsedInWindow: number;
    maxCreditsPerMinute: number;
    cooldownActive: boolean;
    retryAfterSec: number;
    last429AtUtc: string | null;
    totalRateLimitHits: number;
  };
  wsDiagnostics?: {
    enabled: boolean;
    state: 'inactive' | 'connecting' | 'connected' | 'error';
    transportOpen?: boolean;
    subscribed: boolean;
    subscribedSymbols?: string[];
    maxSymbols?: number;
    reconnectAttempts: number;
    ticksReceived: number;
    lastFrameAtUtc: string | null;
    lastTickAtUtc: string | null;
    lastError: string | null;
    nextReconnectInSec: number | null;
  };
  serverTimeUtc: string;
  serverTimeAlgiers: string;
  cacheTtlMs: number;
  delayedAfterSec: number;
  staleAfterSec: number;
  supportedTimeframes: Timeframe[];
  providers: ProviderDescriptor[];
  newsProviders: NewsProviderDescriptor[];
  recentLogs: LogEntry[];
  readinessForPart2: {
    priceFeed: boolean;
    ohlcHistory: boolean;
    validationEngine: boolean;
    newsModule: boolean;
    quantEngineStub: boolean;
    aiEngineStub: boolean;
  };
}

export interface ApiPriceResponse {
  instrument: string;
  status: FeedStatus;
  displayState?: 'LIVE' | 'DELAYED' | 'OFFLINE';
  message: string;
  quote: XauusdQuote | null;
  validation: ValidationReport;
}

export interface ApiCandlesResponse {
  instrument: string;
  timeframe: Timeframe;
  status: FeedStatus;
  displayState?: 'LIVE' | 'DELAYED' | 'OFFLINE';
  message: string;
  candles: OhlcCandle[];
  validation: ValidationReport;
  provenance: DataProvenance;
}

export type EconomicImpact = 'HIGH' | 'MEDIUM' | 'LOW';
export type NewsCategory =
  | 'FED'
  | 'INTEREST_RATES'
  | 'CPI'
  | 'PCE'
  | 'NFP'
  | 'UNEMPLOYMENT'
  | 'FOMC'
  | 'TREASURY_YIELDS'
  | 'USD'
  | 'GEOPOLITICS'
  | 'GOLD_MACRO';

export interface EconomicIndicatorSnapshot {
  seriesId: string;
  label: string;
  category: NewsCategory;
  latestDate: string | null;
  latestDateAlgiers: string | null;
  value: number | null;
  previousValue: number | null;
  unit: string;
  source: string;
  status: 'AVAILABLE' | 'NOT CONFIGURED' | 'UNAVAILABLE';
  note: string;
}

export interface MarketNewsItem {
  id: string;
  title: string;
  summary: string;
  source: string;
  url: string;
  publishedAtUtc: string;
  publishedAtAlgiers: string;
  categories: NewsCategory[];
  impact: EconomicImpact;
  currency: 'USD' | 'GLOBAL';
}

export interface EconomicCalendarEvent {
  id: string;
  title: string;
  country: string;
  currency: string;
  impact: EconomicImpact;
  category: NewsCategory;
  scheduledAtUtc: string;
  scheduledAtAlgiers: string;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  source: string;
}

export interface ApiNewsResponse {
  status: 'AVAILABLE' | 'PARTIAL' | 'NEWS FEED NOT CONFIGURED' | 'ERROR';
  message: string;
  fetchedAtUtc: string;
  fetchedAtAlgiers: string;
  providers: NewsProviderDescriptor[];
  macroIndicators: EconomicIndicatorSnapshot[];
  news: MarketNewsItem[];
  calendar: EconomicCalendarEvent[];
  trackedTopics: NewsCategory[];
}

export interface AnalysisJournalEntry {
  id: string;
  createdAtUtc: string;
  createdAtAlgiers: string;
  instrument: typeof ALLOWED_INSTRUMENT;
  timeframe: Timeframe | null;
  eventType:
    | 'CONNECTION_TEST'
    | 'PRICE_FETCH'
    | 'CANDLE_VALIDATION'
    | 'PROVIDER_ERROR'
    | 'SYMBOL_REJECTED'
    | 'NEWS_FETCH';
  status: FeedStatus | 'REJECTED' | 'OK';
  provider: string;
  publishAllowed: boolean;
  summary: string;
  details?: string;
}

export interface ApiHistoryResponse {
  instrument: typeof ALLOWED_INSTRUMENT;
  totalEntries: number;
  entries: AnalysisJournalEntry[];
  architectureModules: Array<{
    order: number;
    name: string;
    path: string;
    phase: '1/3' | '2/3' | '3/3';
    state: 'ACTIVE' | 'READY_STUB';
    description: string;
  }>;
}

export interface LogEntry {
  id: string;
  timestampUtc: string;
  timestampAlgiers: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  scope: string;
  message: string;
}

export interface IndicatorModuleStub {
  status: 'NOT_IMPLEMENTED_PART_2';
  supported: string[];
}
