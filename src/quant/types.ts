import type { Timeframe } from '../xauusd/types.ts';
import type { MarketSessionId } from '../xauusd/analysisTypes.ts';

export type QuantTimeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export const QUANT_TIMEFRAMES: readonly QuantTimeframe[] = [
  'M1',
  'M5',
  'M15',
  'M30',
  'H1',
  'H4',
  'D1',
];

export const TEN_YEAR_START_ISO = '2016-01-01T00:00:00.000Z';
export const TEN_YEAR_END_ISO = '2025-12-31T23:59:59.999Z';

export type VolatilityRegime = 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME';
export type QuantDecision = 'BUY' | 'SELL' | 'WAIT';

export interface HistoricalBidAskBar {
  timestampMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  bidClose?: number;
  askClose?: number;
  spread?: number;
  volume?: number | null;
  source: string;
}

export interface MissingPeriodDto {
  startUtc: string;
  endUtc: string;
  durationDays: number;
}

export interface TimeframeCoverageDto {
  timeframe: QuantTimeframe;
  barCount: number;
  earliestUtc: string | null;
  latestUtc: string | null;
  hasBidAsk: boolean;
  sources: string[];
  targetRangeStartUtc: string;
  targetRangeEndUtc: string;
  coveredMonths: number;
  targetMonths: 120;
  completenessPct: number;
  missingPeriods: MissingPeriodDto[];
  status: 'COMPLETE' | 'PARTIAL' | 'MISSING';
}

export interface HistoricalCoverageReportDto {
  instrument: 'XAUUSD';
  targetStartUtc: string;
  targetEndUtc: string;
  recommendedSource: string;
  setupInstructions: string[];
  timeframes: TimeframeCoverageDto[];
  overallCompletenessPct: number;
  generatedAtUtc: string;
}

export interface SeasonalityBucketDto {
  key: string;
  label: string;
  sampleBars: number;
  avgReturnBps: number;
  bullishPct: number;
  avgRange: number;
  volatilityLabel: VolatilityRegime;
  falseBreakoutRatePct: number;
  reversalRatePct: number;
  riskAdjustedScore: number;
}

export interface SeasonalityReportDto {
  timeframe: QuantTimeframe;
  barCount: number;
  hasData: boolean;
  timezoneCanonical: 'UTC';
  localDisplayTimezone: 'Africa/Algiers';
  disclaimer: string;
  byWeekday: SeasonalityBucketDto[];
  byHourUtcAndAlgiers: SeasonalityBucketDto[];
  bySession: SeasonalityBucketDto[];
  byMonth: SeasonalityBucketDto[];
  byYear: SeasonalityBucketDto[];
  note: string;
}

export type MacroEventCategory =
  | 'US_CPI'
  | 'CORE_CPI'
  | 'NFP'
  | 'FOMC'
  | 'FED_FUNDS_RATE'
  | 'POWELL_SPEECH'
  | 'PCE'
  | 'CORE_PCE'
  | 'PPI'
  | 'UNEMPLOYMENT_RATE'
  | 'INITIAL_JOBLESS_CLAIMS'
  | 'GDP'
  | 'ISM_MANUFACTURING'
  | 'RETAIL_SALES'
  | 'TREASURY_YIELDS';

export interface MacroEventAssessmentDto {
  id: string;
  category: MacroEventCategory;
  label: string;
  title: string;
  timestampUtc: string | null;
  timestampAlgiers: string | null;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  actual: number | null;
  forecast: number | null;
  previous: number | null;
  surprise: number | null;
  surpriseDirection: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'UNAVAILABLE';
  reactions: {
    m1: number | null;
    m5: number | null;
    m15: number | null;
    m30: number | null;
    m60: number | null;
  };
  source: string;
}

export interface MacroNewsIntelligenceDto {
  riskLevel: 'NORMAL' | 'ELEVATED' | 'HIGH' | 'EXTREME_NO_TRADE';
  noTradeProtectionActive: boolean;
  noTradeReason: string | null;
  trackedCategories: MacroEventCategory[];
  events: MacroEventAssessmentDto[];
  abnormalSpreadDetected: boolean;
  abnormalVolatilityDetected: boolean;
  priceGapDetected: boolean;
  missingDependencies: string[];
  disclaimer: string;
}

export type QuantStructureEventType =
  | 'HH'
  | 'HL'
  | 'LH'
  | 'LL'
  | 'BOS'
  | 'CHOCH'
  | 'LIQUIDITY_SWEEP'
  | 'EQUAL_HIGHS'
  | 'EQUAL_LOWS'
  | 'ORDER_BLOCK'
  | 'SUPPLY_ZONE'
  | 'DEMAND_ZONE'
  | 'FVG'
  | 'SUPPORT'
  | 'RESISTANCE'
  | 'BREAKOUT_RETEST'
  | 'REJECTION_CANDLE'
  | 'MOMENTUM_EXHAUSTION';

export interface QuantStructureEventDto {
  type: QuantStructureEventType;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  priceLevel: number;
  zoneHigh?: number;
  zoneLow?: number;
  timestampUtc: string;
  confirmationStatus: 'CONFIRMED' | 'CANDIDATE';
  criteria: string;
}

export interface MtfAlignmentRowDto {
  timeframe: Timeframe;
  role: string;
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  barCount: number;
  weight: number;
  alignedWithPrimary: boolean;
}

export interface MtfAlignmentDto {
  overallBias: 'BULLISH' | 'BEARISH' | 'MIXED' | 'UNAVAILABLE';
  alignmentScore: number; // 0..100
  conflictCount: number;
  confidencePenalty: number; // 0..45
  rows: MtfAlignmentRowDto[];
}

export interface QuantIndicatorSnapshotDto {
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  rsi14: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  atr14: number | null;
  adx14: number | null;
  bollingerUpper: number | null;
  bollingerMiddle: number | null;
  bollingerLower: number | null;
  vwap: number | null;
  vwapNote: string;
  momentum10: number | null;
  relativeVolatility: number | null;
  volatilityRegime: VolatilityRegime;
  candleBodyRatio: number | null;
  upperWickRatio: number | null;
  lowerWickRatio: number | null;
}

export interface ProtectionCheckItemDto {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface LiveProtectionReportDto {
  allPassed: boolean;
  displayStatus: 'OK' | 'DATA DELAYED' | 'NO_TRADE';
  checks: ProtectionCheckItemDto[];
}

export interface QuantModelWeights {
  trend: number;
  momentum: number;
  structure: number;
  mtf: number;
  volatility: number;
  session: number;
  news: number;
}

export interface QuantModelVersionDto {
  version: string;
  createdAtUtc: string;
  weights: QuantModelWeights;
  status: 'ACTIVE' | 'ARCHIVED' | 'ROLLED_BACK';
  validationSamples: number;
  brierScore: number | null;
  note: string;
}

export interface QuantOutcomeRecordDto {
  id: string;
  signalId: string;
  modelVersion: string;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  predictedProbability: number;
  outcome: 'TP_HIT' | 'SL_HIT' | 'EXPIRED' | 'MANUAL_CLOSE';
  realizedR: number;
  recordedAtUtc: string;
  marketRegime: VolatilityRegime;
  newsRisk: string;
}

export interface QuantSignalDto {
  signalId: string;
  asset: 'XAUUSD';
  direction: QuantDecision;
  entryPrice: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  riskRewardTp1: number | null;
  riskRewardTp2: number | null;
  timestampUtc: string;
  timestampAlgiers: string;
  session: MarketSessionId;
  marketRegime: VolatilityRegime;
  spread: number | null;
  estimatedVolatilityAtr: number | null;
  rawModelConfidence: number; // 0..100 (distinct from calibrated win prob!)
  calibratedProbability: number | null; // 0..1 probability of TP before SL
  calibrationStatus: 'OUT_OF_SAMPLE_CALIBRATED' | 'UNVALIDATED_HEURISTIC';
  expiresAtUtc: string | null;
  reasons: string[];
  invalidations: string[];
  modelVersion: string;
}

export interface QuantV2OverviewDto {
  asset: 'XAUUSD';
  dataStatus: 'LIVE' | 'DATA DELAYED' | 'DISCONNECTED';
  livePrice: number | null;
  liveSpread: number | null;
  primaryTimeframe: QuantTimeframe;
  currentSession: MarketSessionId;
  timestampUtc: string;
  timestampAlgiers: string;
  indicators: QuantIndicatorSnapshotDto;
  structureEvents: QuantStructureEventDto[];
  mtf: MtfAlignmentDto;
  macro: MacroNewsIntelligenceDto;
  protection: LiveProtectionReportDto;
  signal: QuantSignalDto;
  model: QuantModelVersionDto;
  historicalBarCount: number;
  missingDependencies: string[];
}

export interface BacktestBreakdownRowDto {
  key: string;
  trades: number;
  winRatePct: number;
  avgR: number;
  netReturn: number;
}

export interface QuantBacktestV2ReportDto {
  timeframe: QuantTimeframe;
  dataSourceLabel: string;
  barCount: number;
  insufficientSample: boolean;
  caveat: string;
  split: {
    trainBars: number;
    validationBars: number;
    outOfSampleBars: number;
  };
  metrics: {
    totalTrades: number;
    winRatePct: number;
    lossRatePct: number;
    profitFactor: number;
    expectedValueR: number;
    maxDrawdownPct: number;
    avgWinR: number;
    avgLossR: number;
    avgRiskReward: number;
    sharpeRatio: number;
    maxConsecutiveLosses: number;
  };
  walkForwardFolds: Array<{
    fold: number;
    trainRangeUtc: string;
    testRangeUtc: string;
    trades: number;
    winRatePct: number;
    expectedValueR: number;
  }>;
  v1Comparison: {
    v1Trades: number;
    v1WinRatePct: number;
    v1ProfitFactor: number;
    deltaWinRatePct: number;
  };
  byWeekday: BacktestBreakdownRowDto[];
  byHourUtc: BacktestBreakdownRowDto[];
  byVolatilityRegime: BacktestBreakdownRowDto[];
}
