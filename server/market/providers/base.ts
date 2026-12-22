import type {
  OhlcCandle,
  ProviderDescriptor,
  Timeframe,
  XauusdQuote,
} from '../../../src/xauusd/types.ts';

export interface ProviderQuoteResult {
  quote: XauusdQuote;
  receivedSymbol: string;
}

export interface ProviderCandlesResult {
  candles: OhlcCandle[];
  receivedSymbol: string;
  rateLimitNote: string;
}

export interface MarketDataProvider {
  describe(): ProviderDescriptor;
  isConfigured(): boolean;
  fetchQuote(): Promise<ProviderQuoteResult>;
  fetchCandles(timeframe: Timeframe, limit: number): Promise<ProviderCandlesResult>;
}
