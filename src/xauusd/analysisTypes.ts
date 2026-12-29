import type {
  ALLOWED_INSTRUMENT,
  EconomicImpact,
  FeedStatus,
  NewsCategory,
  Timeframe,
} from './types.ts';
import type {
  DetectedPattern,
  MarketTrendLevel,
  SignalExplanation,
  TradingSignalAction,
} from '../markets/signalConsistency.ts';

export type SignalDirection = 'BUY' | 'SELL' | 'NO TRADE';
export type TrendBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type ConfirmationDegree = 'CONFIRMED' | 'MODERATE' | 'PRELIMINARY';
export type MarketSessionId = 'ASIAN' | 'LONDON' | 'NEW_YORK' | 'LONDON_NY_OVERLAP';

export interface IndicatorConfig {
  rsiPeriod: number;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  stochKPeriod: number;
  stochDPeriod: number;
  cciPeriod: number;
  williamsPeriod: number;
  rocPeriod: number;
  atrPeriod: number;
  bbPeriod: number;
  bbStdDev: number;
  keltnerEmaPeriod: number;
  keltnerAtrMultiplier: number;
  sarStep: number;
  sarMax: number;
  volumeMaPeriod: number;
  compressionRatioThreshold: number;
}

export const DEFAULT_INDICATOR_CONFIG: IndicatorConfig = {
  rsiPeriod: 14,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  stochKPeriod: 14,
  stochDPeriod: 3,
  cciPeriod: 20,
  williamsPeriod: 14,
  rocPeriod: 12,
  atrPeriod: 14,
  bbPeriod: 20,
  bbStdDev: 2,
  keltnerEmaPeriod: 20,
  keltnerAtrMultiplier: 1.5,
  sarStep: 0.02,
  sarMax: 0.2,
  volumeMaPeriod: 20,
  compressionRatioThreshold: 0.72,
};

export interface IndicatorSnapshot {
  config: IndicatorConfig;
  candleCount: number;
  closedCandleCount: number;
  trend: {
    ema9: number | null;
    ema20: number | null;
    ema50: number | null;
    ema100: number | null;
    ema200: number | null;
    sma20: number | null;
    sma50: number | null;
    sma100: number | null;
    sma200: number | null;
    vwap: number | null;
    vwapVolumeNote: string;
    ichimoku: {
      tenkanSen: number | null;
      kijunSen: number | null;
      senkouSpanA: number | null;
      senkouSpanB: number | null;
      chikouSpan: number | null;
      cloudBias: TrendBias | null;
    };
    parabolicSar: {
      value: number | null;
      trend: 'BULLISH' | 'BEARISH' | null;
    };
  };
  momentum: {
    rsi14: number | null;
    macd: {
      line: number | null;
      signal: number | null;
      histogram: number | null;
    };
    stochastic: {
      k: number | null;
      d: number | null;
    };
    cci: number | null;
    williamsR: number | null;
    roc: number | null;
  };
  volatility: {
    atr14: number | null;
    historicalAtrMean: number | null;
    atrRatio: number | null;
    bollingerBands: {
      upper: number | null;
      middle: number | null;
      lower: number | null;
      widthPercent: number | null;
    };
    keltnerChannels: {
      upper: number | null;
      middle: number | null;
      lower: number | null;
    };
    volatilityCompression: boolean | null;
    compressionReason: string;
  };
  volume: {
    available: boolean;
    volumeType: 'TICK_OR_PROVIDER_VOLUME' | 'UNAVAILABLE';
    disclaimer: string;
    latestVolume: number | null;
    averageVolume: number | null;
    volumeChangePercent: number | null;
    obv: number | null;
    volumeProfile: {
      available: boolean;
      pocPrice: number | null;
      valueAreaHigh: number | null;
      valueAreaLow: number | null;
      note: string;
    };
  };
  unavailableNotes: string[];
}

export type StructureEventType =
  | 'HIGHER_HIGH'
  | 'HIGHER_LOW'
  | 'LOWER_HIGH'
  | 'LOWER_LOW'
  | 'BOS_BULLISH'
  | 'BOS_BEARISH'
  | 'CHOCH_BULLISH'
  | 'CHOCH_BEARISH'
  | 'MSS_BULLISH'
  | 'MSS_BEARISH'
  | 'LIQUIDITY_SWEEP_HIGH'
  | 'LIQUIDITY_SWEEP_LOW'
  | 'EQUAL_HIGHS'
  | 'EQUAL_LOWS'
  | 'SWING_HIGH'
  | 'SWING_LOW'
  | 'FALSE_BREAKOUT_HIGH'
  | 'FALSE_BREAKOUT_LOW'
  | 'REJECTION_BULLISH'
  | 'REJECTION_BEARISH'
  | 'BREAKOUT_RETEST_BULLISH'
  | 'BREAKOUT_RETEST_BEARISH'
  | 'CONSOLIDATION';

export interface StructureDetection {
  id: string;
  type: StructureEventType;
  priceLevel: number;
  timeframe: Timeframe;
  timestampMs: number;
  timestampUtc: string;
  timestampAlgiers: string;
  method: string;
  confirmation: ConfirmationDegree;
  notes?: string;
}

export interface InstitutionalZone {
  id: string;
  kind:
    | 'ORDER_BLOCK_BULLISH'
    | 'ORDER_BLOCK_BEARISH'
    | 'FVG_BULLISH'
    | 'FVG_BEARISH'
    | 'SUPPLY_ZONE'
    | 'DEMAND_ZONE'
    | 'LIQUIDITY_ZONE_HIGH'
    | 'LIQUIDITY_ZONE_LOW';
  priceLow: number;
  priceHigh: number;
  timeframe: Timeframe;
  timestampUtc: string;
  timestampAlgiers: string;
  method: string;
  confirmation: ConfirmationDegree;
  mitigated: boolean;
}

export interface FibonacciLevels {
  direction: 'UP_SWING' | 'DOWN_SWING';
  swingHigh: number;
  swingLow: number;
  retracements: Record<'0.236' | '0.382' | '0.500' | '0.618' | '0.786', number>;
  extensions: Record<'1.272' | '1.618' | '2.000', number>;
  premiumDiscount: {
    equilibrium: number;
    currentZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  };
}

export interface MarketStructureReport {
  timeframe: Timeframe;
  nonRepainting: true;
  closedBarsAnalyzed: number;
  bias: TrendBias;
  events: StructureDetection[];
  zones: InstitutionalZone[];
  fibonacci: FibonacciLevels | null;
}

export interface PriceZone {
  id: string;
  kind: 'SUPPORT' | 'RESISTANCE';
  priceLow: number;
  priceHigh: number;
  midpoint: number;
  retests: number;
  reactions: number;
  strengthScore: number; // 0-100 importance index (NOT win probability)
  timeframes: Timeframe[];
  broken: boolean;
  roleReversed: boolean;
  reasons: string[];
}

export interface SessionSummary {
  session: MarketSessionId;
  label: string;
  active: boolean;
  openPrice: number | null;
  highPrice: number | null;
  lowPrice: number | null;
  range: number | null;
  volatilityLabel: 'LOW' | 'NORMAL' | 'HIGH' | 'UNAVAILABLE';
  rangeBreakout: 'BULLISH_BREAK' | 'BEARISH_BREAK' | 'INSIDE' | 'UNAVAILABLE';
  windowNote: string;
  lastUpdatedUtc: string | null;
}

export interface TimeframeAnalysis {
  timeframe: Timeframe;
  role: string;
  dataStatus: FeedStatus;
  candleCount: number;
  closedCandleExcludedLiveBar: boolean;
  direction: TrendBias;
  trendStrength: number; // 0-100 deterministic score
  momentum: TrendBias;
  volatility: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'UNAVAILABLE';
  structureBias: TrendBias;
  nearestSupport: number | null;
  nearestResistance: number | null;
  lastReversal: string | null;
  indicators: IndicatorSnapshot | null;
  structure: MarketStructureReport | null;
  trendLevel?: MarketTrendLevel;
  lastCompletedCandleUtc?: string | null;
  detectedPatterns?: DetectedPattern[];
}

export interface ConfluenceBreakdown {
  trend: number; // 0-20
  structure: number; // 0-20
  indicators: number; // 0-20
  levels: number; // 0-15
  volatility: number; // 0-15
  fundamentalRiskPenalty: number; // 0 to -20
  total: number; // 0-100 scenario coherence index
  label: 'STRONG_COHERENCE' | 'MODERATE_COHERENCE' | 'WEAK_COHERENCE' | 'INSUFFICIENT';
  disclaimer: 'Coherence index of independent confirmations — NOT a probability of winning.';
}

export interface NewsRiskAssessment {
  level: 'LOW' | 'ELEVATED' | 'BLACKOUT' | 'UNKNOWN';
  blockNewSetups: boolean;
  activeEvents: Array<{
    title: string;
    impact: EconomicImpact;
    category: NewsCategory;
    scheduledAtUtc: string;
    scheduledAtAlgiers: string;
    actual: string | null;
    forecast: string | null;
    previous: string | null;
  }>;
  factsPublished: string[];
  forecasts: string[];
  interpretations: string[];
  potentialRisks: string[];
  disclaimer: string;
}

export interface DecisionConfig {
  minRiskReward: number;
  minConfluenceForSignal: number;
  atrSlMultiplier: number;
  maxSpreadToAtrRatio: number;
  signalValidityMinutes: number;
  blockOnHighImpactNewsMinutes: number;
}

export const DEFAULT_DECISION_CONFIG: DecisionConfig = {
  minRiskReward: 1.8,
  minConfluenceForSignal: 62,
  atrSlMultiplier: 1.4,
  maxSpreadToAtrRatio: 0.25,
  signalValidityMinutes: 90,
  blockOnHighImpactNewsMinutes: 30,
};

export interface CoherenceCheck {
  passed: boolean;
  checks: Array<{ name: string; passed: boolean; message: string }>;
}

export interface AiAnalysisExplanation {
  status: 'AVAILABLE' | 'NOT CONFIGURED' | 'BLOCKED' | 'ERROR';
  model: string | null;
  message: string;
  generatedAtUtc: string;
  generatedAtAlgiers: string;
  sections: {
    A_market_context: string;
    B_dominant_direction: string;
    C_timeframe_analysis: string;
    D_indicators_analysis: string;
    E_key_levels: string;
    F_market_structure: string;
    G_bullish_scenario: string;
    H_bearish_scenario: string;
    I_preferred_scenario: string;
    J_entry_and_trigger: string;
    K_sl_and_tp: string;
    L_risks_and_invalidation: string;
    M_conclusion: SignalDirection;
  } | null;
}

/**
 * Structured output contract required by Section 11 of PARTIE 2/3.
 * All price fields MUST be null when no valid scenario exists.
 */
export interface XauusdAnalysisResult {
  snapshotId: string;
  immutable: true;
  data_status: FeedStatus;
  market_symbol: string;
  market_price: number | null;
  market_timestamp: string | null;
  market_timestamp_algiers: string | null;
  direction: SignalDirection;
  setup_type: string;
  timeframe: Timeframe;
  trend_analysis: {
    dominant: TrendBias;
    d1: TrendBias;
    h4: TrendBias;
    h1: TrendBias;
    m30: TrendBias;
    m15: TrendBias;
    m5: TrendBias;
    m1: TrendBias;
    mtfDetails: TimeframeAnalysis[];
    sessions: SessionSummary[];
  };
  market_structure: MarketStructureReport | null;
  indicators: IndicatorSnapshot | null;
  support_zones: PriceZone[];
  resistance_zones: PriceZone[];
  entry_zone: { low: number; high: number } | null;
  entry_price_indicative: number | null;
  entry_trigger: string | null;
  stop_loss: number | null;
  take_profit_1: number | null;
  take_profit_2: number | null;
  take_profit_3: number | null;
  risk_reward: {
    tp1: number | null;
    tp2: number | null;
    tp3: number | null;
  } | null;
  distances: {
    entryToSl: number | null;
    entryToTp1: number | null;
    entryToTp2: number | null;
    entryToTp3: number | null;
  } | null;
  atr: number | null;
  spread: number | null;
  confluence_score: ConfluenceBreakdown;
  evidence: string[];
  contradictions: string[];
  news_risk: NewsRiskAssessment;
  invalidation: string | null;
  expiry: string | null;
  coherence_check: CoherenceCheck;
  ai_explanation: AiAnalysisExplanation;
  alternative_scenarios?: AlternativeScenarios;
  wait_plan?: WaitWatchPlan | null;
  market_trend?: MarketTrendLevel;
  market_trend_label?: string;
  trading_signal?: TradingSignalAction;
  is_countertrend?: boolean;
  countertrend_label?: string | null;
  last_completed_candle_utc?: string | null;
  analysis_timestamp_utc?: string;
  data_age_sec?: number | null;
  signal_explanation?: SignalExplanation;
  mtf_patterns?: DetectedPattern[];
}

export interface WaitWatchPlan {
  currentPrice: number | null;
  watchPrice: number | null;
  watchZone: { low: number; high: number } | null;
  confirmationDirection: 'BULLISH' | 'BEARISH' | 'EITHER' | 'NONE';
  exactCondition: string;
  watchTimeframe: Timeframe;
  waitReason: string;
  nextReanalysisCondition: string;
  generatedAtUtc: string;
  generatedAtAlgiers: string;
  status: 'ACTIVE' | 'EXPIRED';
}

export interface ScenarioPlan {
  confirmationConditions: string[];
  triggerLevel: number | null;
  triggerDescription: string;
  targets: Array<number | null>;
  invalidation: string;
}

export interface AlternativeScenarios {
  bullish: ScenarioPlan;
  bearish: ScenarioPlan;
  neutral: {
    marketConditions: string[];
    reasonsNoSignal: string[];
  };
}

export type AnalysisStepId =
  | 'MARKET_CONNECT'
  | 'PRICE_CHECK'
  | 'TREND_D1'
  | 'TREND_H4'
  | 'ANALYSIS_H1'
  | 'ANALYSIS_M15'
  | 'ANALYSIS_M5'
  | 'INDICATORS'
  | 'SUPPORT_RESISTANCE'
  | 'MARKET_STRUCTURE'
  | 'LIQUIDITY_ZONES'
  | 'NEWS'
  | 'RISK_CALC'
  | 'CONTRADICTIONS'
  | 'AI_VALIDATION';

export interface AnalysisProgressStep {
  step: number; // 1..15
  id: AnalysisStepId;
  label: string;
  status: 'pending' | 'running' | 'done' | 'blocked' | 'error';
  detail: string;
}

export interface ChartOverlaysResponse {
  instrument: typeof ALLOWED_INSTRUMENT;
  timeframe: Timeframe;
  dataStatus: FeedStatus;
  closedBarsCount: number;
  timestamps: number[];
  series: {
    ema9: Array<number | null>;
    ema20: Array<number | null>;
    ema50: Array<number | null>;
    ema200: Array<number | null>;
    sma20: Array<number | null>;
    sma50: Array<number | null>;
    bbUpper: Array<number | null>;
    bbMiddle: Array<number | null>;
    bbLower: Array<number | null>;
    vwap: Array<number | null>;
    ichimokuTenkan: Array<number | null>;
    ichimokuKijun: Array<number | null>;
    ichimokuSpanA: Array<number | null>;
    ichimokuSpanB: Array<number | null>;
    rsi14: Array<number | null>;
    macdLine: Array<number | null>;
    macdSignal: Array<number | null>;
    macdHistogram: Array<number | null>;
    atr14: Array<number | null>;
    stochK: Array<number | null>;
    stochD: Array<number | null>;
    adx14: Array<number | null>;
    plusDi14: Array<number | null>;
    minusDi14: Array<number | null>;
  };
  supports: PriceZone[];
  resistances: PriceZone[];
  orderBlocks: InstitutionalZone[];
  fvgZones: InstitutionalZone[];
  liquidityZones: InstitutionalZone[];
  structureEvents: StructureDetection[];
  fibonacci: FibonacciLevels | null;
  volumeAvailable: boolean;
  volumeNote: string;
}

export type SignalTrackingStatus =
  | 'EN_ATTENTE'
  | 'DECLENCHE'
  | 'TP1_ATTEINT'
  | 'TP2_ATTEINT'
  | 'TP3_ATTEINT'
  | 'SL_ATTEINT'
  | 'EXPIRE'
  | 'ANNULE'
  | 'NON_DECLENCHE';

export interface TrackedSignalRecord {
  snapshotId: string;
  snapshot: Readonly<XauusdAnalysisResult>;
  trackingStatus: SignalTrackingStatus;
  statusUpdatedAtUtc: string;
  statusUpdatedAtAlgiers: string;
  statusNote: string;
}

export interface SignalHistoryStats {
  totalAnalyses: number;
  actionableSignals: number;
  noTradeCount: number;
  byStatus: Record<SignalTrackingStatus, number>;
  observedWins: number; // TP1/TP2/TP3
  observedLosses: number; // SL_ATTEINT
  observedWinRatePercent: number | null; // null when observedWins + observedLosses === 0
  disclaimer: string;
}

export interface BacktestConfig {
  spread: number;
  commissionPerTrade: number;
  slippage: number;
  latencyBars: number;
  minRiskReward: number;
  atrSlMultiplier: number;
  maxHoldingBars: number;
}

export interface BacktestMetrics {
  signals: number;
  wins: number;
  losses: number;
  winRate: number | null;
  profitFactor: number | null;
  expectancy: number | null;
  maxDrawdown: number | null;
  netResultPriceUnits: number;
  buyStats: { signals: number; wins: number; net: number };
  sellStats: { signals: number; wins: number; net: number };
  bySession: Record<string, { signals: number; wins: number; net: number }>;
}

export interface BacktestReport {
  status: 'COMPLETED' | 'INSUFFICIENT_DATA';
  message: string;
  instrument: typeof ALLOWED_INSTRUMENT;
  timeframe: Timeframe;
  config: BacktestConfig;
  noLookAheadGuarantee: true;
  totalBars: number;
  splits: {
    development: { bars: number; metrics: BacktestMetrics };
    validation: { bars: number; metrics: BacktestMetrics };
    outOfSampleTest: { bars: number; metrics: BacktestMetrics };
  };
  overall: BacktestMetrics;
  disclaimer: string;
}
