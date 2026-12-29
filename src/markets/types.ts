export type MarketCategory = 'CRYPTO' | 'FOREX' | 'METALS' | 'OTHER';

export type MarketTimeframe = 'M1' | 'M5' | 'M15' | 'H1' | 'H4' | 'D1';

export const MARKET_TIMEFRAMES: readonly MarketTimeframe[] = ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'] as const;

export type MarketStance = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export type MarketVolatilityLevel = 'LOW' | 'MODERATE' | 'HIGH' | 'EXTREME' | 'UNKNOWN';

export type MarketProviderId = 'binance' | 'twelvedata' | 'goldapi' | 'frankfurter';

export type MarketProviderStatus = 'ONLINE' | 'DEGRADED' | 'OFFLINE' | 'UNCONFIGURED';

export interface MarketProviderHealthDto {
  id: MarketProviderId;
  name: string;
  categories: MarketCategory[];
  status: MarketProviderStatus;
  availableCount: number;
  latencyMs: number | null;
  lastCheckedUtc: string;
  supportedTimeframes: MarketTimeframe[];
  note: string;
  error: string | null;
}

export interface MarketInstrumentDto {
  symbol: string;
  providerSymbol: string;
  displayName: string;
  category: MarketCategory;
  provider: MarketProviderId;
  baseAsset: string;
  quoteAsset: string;
  decimals: number;
  available: boolean;
  price: number | null;
  changePercent24h: number | null;
  volume24h: number | null;
  supportedTimeframes: MarketTimeframe[];
  dataTimestampUtc: string | null;
  delayed: boolean;
}

export interface MarketCandleDto {
  timeSec: number;
  timeUtc: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MarketZoneDto {
  kind: 'SUPPORT' | 'RESISTANCE';
  priceLow: number;
  priceHigh: number;
  midpoint: number;
  touches: number;
  strength: 'LOW' | 'MODERATE' | 'STRONG';
}

export interface MarketIndicatorSummaryDto {
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  sma20: number | null;
  sma50: number | null;
  rsi14: number | null;
  macdLine: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  stochK: number | null;
  stochD: number | null;
  bollingerUpper: number | null;
  bollingerMiddle: number | null;
  bollingerLower: number | null;
  atr14: number | null;
  atrPercent: number | null;
}

export interface MarketAnalysisResultDto {
  ok: boolean;
  status: 'OK' | 'INSUFFICIENT_DATA' | 'STALE_DATA' | 'PROVIDER_ERROR';
  symbol: string;
  displayName: string;
  category: MarketCategory;
  provider: MarketProviderId;
  timeframe: MarketTimeframe;
  decimals: number;
  currentPrice: number | null;
  changePercent: number | null;
  stance: MarketStance;
  marketTrend?: 'STRONG_BULLISH' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'STRONG_BEARISH';
  trendLabel: string;
  volatilityLevel: MarketVolatilityLevel;
  volatilityLabel: string;
  confidenceScore: number;
  confidenceReason: string;
  candleCount: number;
  lastCandleUtc: string | null;
  analyzedAtUtc: string;
  stale: boolean;
  delayed: boolean;
  bullishFactors: number;
  bearishFactors: number;
  indicators: MarketIndicatorSummaryDto;
  zones: MarketZoneDto[];
  observations: string[];
  recentCandles: MarketCandleDto[];
  disclaimer: string;
  error: string | null;
}

export interface MarketCatalogResponseDto {
  updatedAtUtc: string;
  cacheTtlSec: number;
  totalAvailable: number;
  countsByCategory: Record<MarketCategory, number>;
  providers: MarketProviderHealthDto[];
  instruments: MarketInstrumentDto[];
}

export interface MarketCandlesResponseDto {
  symbol: string;
  displayName: string;
  category: MarketCategory;
  provider: MarketProviderId;
  timeframe: MarketTimeframe;
  decimals: number;
  candles: MarketCandleDto[];
  fetchedAtUtc: string;
  stale: boolean;
  delayed: boolean;
}
