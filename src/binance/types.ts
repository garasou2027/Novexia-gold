import type {
  DetectedPattern,
  MarketTrendLevel,
  SignalExplanation,
} from '../markets/signalConsistency.ts';

export type BinanceTimeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export const BINANCE_TIMEFRAMES: readonly BinanceTimeframe[] = [
  'M1',
  'M5',
  'M15',
  'M30',
  'H1',
  'H4',
  'D1',
] as const;

export const BINANCE_INTERVAL_MAP: Record<BinanceTimeframe, string> = {
  M1: '1m',
  M5: '5m',
  M15: '15m',
  M30: '30m',
  H1: '1h',
  H4: '4h',
  D1: '1d',
};

export const BINANCE_CONFIRMATION_TF: Record<BinanceTimeframe, BinanceTimeframe> = {
  M1: 'M15',
  M5: 'M15',
  M15: 'H1',
  M30: 'H1',
  H1: 'H4',
  H4: 'D1',
  D1: 'D1',
};

export type BinanceConnectionState =
  | 'LIVE'
  | 'DATA DELAYED'
  | 'CONNECTING'
  | 'RECONNECTING'
  | 'REST_FALLBACK'
  | 'DISCONNECTED'
  | 'RATE_LIMITED';

export interface BinancePairDto {
  symbol: string;
  baseAsset: string;
  quoteAsset: 'USDT';
  name: string;
  displayName: string;
  price: number;
  changePercent24h: number;
  priceChange24h: number;
  high24h: number | null;
  low24h: number | null;
  volume24hBase: number;
  quoteVolume24h: number;
  decimals: number;
  status: 'TRADING';
  updatedAtUtc: string;
}

export interface BinanceCatalogResponseDto {
  provider: 'binance-public-vision';
  endpoint: 'https://data-api.binance.vision';
  wsEndpoint: 'wss://data-stream.binance.vision';
  totalEligible: number;
  returnedCount: number;
  showingAll: boolean;
  search: string;
  updatedAtUtc: string;
  cacheTtlSec: number;
  rateLimitCooldownSec: number;
  pairs: BinancePairDto[];
}

export interface BinanceCandleDto {
  timeSec: number;
  timeUtc: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
  trades: number;
  closed: boolean;
}

export interface BinanceKlinesResponseDto {
  symbol: string;
  name: string;
  baseAsset: string;
  timeframe: BinanceTimeframe;
  interval: string;
  decimals: number;
  candles: BinanceCandleDto[];
  ticker: {
    price: number;
    changePercent24h: number;
    quoteVolume24h: number;
    high24h: number | null;
    low24h: number | null;
  } | null;
  connectionState: BinanceConnectionState;
  freshnessAgeSec: number | null;
  stale: boolean;
  delayed: boolean;
  fetchedAtUtc: string;
  source: 'https://data-api.binance.vision';
}

export interface BinanceLiveTickEvent {
  type: 'tick';
  symbol: string;
  timeframe: BinanceTimeframe;
  price: number;
  quantity: number;
  eventTimeMs: number;
  eventTimeUtc: string;
  connectionState: BinanceConnectionState;
  transport: 'ws' | 'rest';
}

export interface BinanceLiveKlineEvent {
  type: 'kline';
  symbol: string;
  timeframe: BinanceTimeframe;
  candle: BinanceCandleDto;
  eventTimeMs: number;
  eventTimeUtc: string;
  connectionState: BinanceConnectionState;
  transport: 'ws' | 'rest';
}

export interface BinanceLiveStatusEvent {
  type: 'status';
  symbol: string;
  timeframe: BinanceTimeframe;
  connectionState: BinanceConnectionState;
  wsConnected: boolean;
  reconnectAttempts: number;
  lastError: string | null;
  lastDataAgeSec: number | null;
  timestampUtc: string;
}

export type BinanceStreamEvent =
  | BinanceLiveTickEvent
  | BinanceLiveKlineEvent
  | BinanceLiveStatusEvent;

export interface BinanceSupportResistanceZone {
  kind: 'SUPPORT' | 'RESISTANCE';
  low: number;
  high: number;
  midpoint: number;
  touches: number;
  strength: 'LOW' | 'MODERATE' | 'STRONG';
}

export interface BinanceSignalIndicatorsDto {
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  rsi14: number | null;
  macdLine: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  atr14: number | null;
  atrPercent: number | null;
  vwap: number | null;
  latestVolume: number | null;
  averageVolume20: number | null;
  volumeRatio: number | null;
  roc12: number | null;
}

export type BinanceSignalDirection = 'BUY' | 'SELL' | 'WAIT';

export interface BinanceMtfSnapshotDto {
  timeframe: BinanceTimeframe;
  trendDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  trendLevel: MarketTrendLevel;
  available: boolean;
  candleCount: number;
  lastCompletedCandleUtc: string | null;
}

export interface BinanceSignalResultDto {
  ok: boolean;
  symbol: string;
  name: string;
  baseAsset: string;
  category: 'CRYPTO';
  provider: 'binance-public-vision';
  timeframe: BinanceTimeframe;
  confirmationTimeframe: BinanceTimeframe;
  decimals: number;
  signal: BinanceSignalDirection;
  marketPrice: number | null;
  entryPrice: number | null;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  riskRewardRatio: number | null;
  riskRewardTp1: number | null;
  trendDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  trendLabel: string;
  marketTrend?: MarketTrendLevel;
  marketTrendLabel?: string;
  isCountertrend?: boolean;
  countertrendLabel?: string | null;
  confirmationTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confirmationAvailable?: boolean;
  mtfSummary?: BinanceMtfSnapshotDto[];
  volumeAvailable?: boolean;
  volumeNote?: string;
  lastCompletedCandleUtc?: string | null;
  analysisTimestampUtc?: string;
  dataAgeSec?: number | null;
  detectedPatterns?: DetectedPattern[];
  signalExplanation?: SignalExplanation;
  marketStructure: string;
  volatilityLevel: 'LOW' | 'MODERATE' | 'HIGH' | 'EXTREME' | 'UNKNOWN';
  volatilityLabel: string;
  momentumLabel: string;
  confidenceScore: number; // 0..100 technical alignment & data quality score
  dataQuality: 'LIVE' | 'DATA DELAYED' | 'STALE' | 'ERROR';
  connectionState: BinanceConnectionState;
  bullishScore: number;
  bearishScore: number;
  indicators: BinanceSignalIndicatorsDto;
  supportResistance: BinanceSupportResistanceZone[];
  explanation: string;
  evidence: string[];
  warnings: string[];
  generatedAtUtc: string;
  generatedAtAlgiers: string;
  candleCount: number;
  disclaimer: string;
  error: string | null;
}

export interface BinanceHealthDto {
  provider: 'binance-public-vision';
  restEndpoint: 'https://data-api.binance.vision';
  wsEndpoint: 'wss://data-stream.binance.vision';
  restStatus: 'ONLINE' | 'RATE_LIMITED' | 'DEGRADED' | 'OFFLINE';
  wsState: BinanceConnectionState;
  wsConnected: boolean;
  activeStreams: string[];
  reconnectAttempts: number;
  wsConnectedSinceUtc: string | null;
  nextScheduledReconnectUtc: string | null;
  lastMessageUtc: string | null;
  lastError: string | null;
  rateLimitCooldownSec: number;
  totalEligiblePairs: number;
  catalogUpdatedAtUtc: string | null;
  checkedAtUtc: string;
}
