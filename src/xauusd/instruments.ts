/**
 * NOVEXIA GOLD IA — Canonical Multi-Asset Registry (Twelve Data Exclusive)
 * Single source of truth for the 13 supported instruments across Forex, Metals, and Crypto.
 * ZERO Binance / MetaTrader 5 / Frankfurter references.
 */

export type InstrumentCategory = 'FOREX' | 'METALS' | 'CRYPTO';

export type SupportedSymbol =
  | 'EURUSD'
  | 'GBPUSD'
  | 'USDJPY'
  | 'AUDUSD'
  | 'USDCAD'
  | 'XAUUSD'
  | 'XAGUSD'
  | 'BTCUSD'
  | 'ETHUSD'
  | 'SOLUSD'
  | 'XRPUSD'
  | 'DOGEUSD'
  | 'ADAUSD';

export type InstrumentDisplayState = 'LIVE' | 'DELAYED' | 'OFFLINE';

export interface InstrumentSpec {
  readonly symbol: SupportedSymbol;
  readonly twelveDataSymbol: string;
  readonly displayName: string;
  readonly shortLabel: string;
  readonly category: InstrumentCategory;
  readonly baseAsset: string;
  readonly quoteAsset: string;
  readonly decimals: number;
  readonly pricePrefix: string;
  readonly defaultSpread: number;
  readonly minTouchTolerance: number;
  readonly maxCandleMoveRatio: number;
  readonly aliases: readonly string[];
}

export const SUPPORTED_INSTRUMENTS: readonly InstrumentSpec[] = [
  // Métaux (2)
  {
    symbol: 'XAUUSD',
    twelveDataSymbol: 'XAU/USD',
    displayName: 'Or Spot (Gold / USD)',
    shortLabel: 'XAU/USD · Or',
    category: 'METALS',
    baseAsset: 'XAU',
    quoteAsset: 'USD',
    decimals: 2,
    pricePrefix: '$',
    defaultSpread: 0.35,
    minTouchTolerance: 0.35,
    maxCandleMoveRatio: 0.08,
    aliases: ['XAUUSD', 'XAU/USD', 'XAU-USD', 'XAU_USD', 'XAU:USD'],
  },
  {
    symbol: 'XAGUSD',
    twelveDataSymbol: 'XAG/USD',
    displayName: 'Argent Spot (Silver / USD)',
    shortLabel: 'XAG/USD · Argent',
    category: 'METALS',
    baseAsset: 'XAG',
    quoteAsset: 'USD',
    decimals: 3,
    pricePrefix: '$',
    defaultSpread: 0.03,
    minTouchTolerance: 0.02,
    maxCandleMoveRatio: 0.12,
    aliases: ['XAGUSD', 'XAG/USD', 'XAG-USD', 'XAG_USD', 'XAG:USD'],
  },
  // Forex (5)
  {
    symbol: 'EURUSD',
    twelveDataSymbol: 'EUR/USD',
    displayName: 'Euro / US Dollar',
    shortLabel: 'EUR/USD',
    category: 'FOREX',
    baseAsset: 'EUR',
    quoteAsset: 'USD',
    decimals: 5,
    pricePrefix: '',
    defaultSpread: 0.00015,
    minTouchTolerance: 0.0002,
    maxCandleMoveRatio: 0.05,
    aliases: ['EURUSD', 'EUR/USD', 'EUR-USD', 'EUR_USD', 'EUR:USD'],
  },
  {
    symbol: 'GBPUSD',
    twelveDataSymbol: 'GBP/USD',
    displayName: 'British Pound / US Dollar',
    shortLabel: 'GBP/USD',
    category: 'FOREX',
    baseAsset: 'GBP',
    quoteAsset: 'USD',
    decimals: 5,
    pricePrefix: '',
    defaultSpread: 0.0002,
    minTouchTolerance: 0.00025,
    maxCandleMoveRatio: 0.05,
    aliases: ['GBPUSD', 'GBP/USD', 'GBP-USD', 'GBP_USD', 'GBP:USD'],
  },
  {
    symbol: 'USDJPY',
    twelveDataSymbol: 'USD/JPY',
    displayName: 'US Dollar / Japanese Yen',
    shortLabel: 'USD/JPY',
    category: 'FOREX',
    baseAsset: 'USD',
    quoteAsset: 'JPY',
    decimals: 3,
    pricePrefix: '',
    defaultSpread: 0.02,
    minTouchTolerance: 0.03,
    maxCandleMoveRatio: 0.05,
    aliases: ['USDJPY', 'USD/JPY', 'USD-JPY', 'USD_JPY', 'USD:JPY'],
  },
  {
    symbol: 'AUDUSD',
    twelveDataSymbol: 'AUD/USD',
    displayName: 'Australian Dollar / US Dollar',
    shortLabel: 'AUD/USD',
    category: 'FOREX',
    baseAsset: 'AUD',
    quoteAsset: 'USD',
    decimals: 5,
    pricePrefix: '',
    defaultSpread: 0.0002,
    minTouchTolerance: 0.0002,
    maxCandleMoveRatio: 0.06,
    aliases: ['AUDUSD', 'AUD/USD', 'AUD-USD', 'AUD_USD', 'AUD:USD'],
  },
  {
    symbol: 'USDCAD',
    twelveDataSymbol: 'USD/CAD',
    displayName: 'US Dollar / Canadian Dollar',
    shortLabel: 'USD/CAD',
    category: 'FOREX',
    baseAsset: 'USD',
    quoteAsset: 'CAD',
    decimals: 5,
    pricePrefix: '',
    defaultSpread: 0.0002,
    minTouchTolerance: 0.0002,
    maxCandleMoveRatio: 0.05,
    aliases: ['USDCAD', 'USD/CAD', 'USD-CAD', 'USD_CAD', 'USD:CAD'],
  },
  // Crypto (6)
  {
    symbol: 'BTCUSD',
    twelveDataSymbol: 'BTC/USD',
    displayName: 'Bitcoin / US Dollar',
    shortLabel: 'BTC/USD',
    category: 'CRYPTO',
    baseAsset: 'BTC',
    quoteAsset: 'USD',
    decimals: 2,
    pricePrefix: '$',
    defaultSpread: 15,
    minTouchTolerance: 25,
    maxCandleMoveRatio: 0.25,
    aliases: ['BTCUSD', 'BTC/USD', 'BTC-USD', 'BTC_USD', 'BTC:USD'],
  },
  {
    symbol: 'ETHUSD',
    twelveDataSymbol: 'ETH/USD',
    displayName: 'Ethereum / US Dollar',
    shortLabel: 'ETH/USD',
    category: 'CRYPTO',
    baseAsset: 'ETH',
    quoteAsset: 'USD',
    decimals: 2,
    pricePrefix: '$',
    defaultSpread: 1.5,
    minTouchTolerance: 2.0,
    maxCandleMoveRatio: 0.25,
    aliases: ['ETHUSD', 'ETH/USD', 'ETH-USD', 'ETH_USD', 'ETH:USD'],
  },
  {
    symbol: 'SOLUSD',
    twelveDataSymbol: 'SOL/USD',
    displayName: 'Solana / US Dollar',
    shortLabel: 'SOL/USD',
    category: 'CRYPTO',
    baseAsset: 'SOL',
    quoteAsset: 'USD',
    decimals: 2,
    pricePrefix: '$',
    defaultSpread: 0.15,
    minTouchTolerance: 0.15,
    maxCandleMoveRatio: 0.3,
    aliases: ['SOLUSD', 'SOL/USD', 'SOL-USD', 'SOL_USD', 'SOL:USD'],
  },
  {
    symbol: 'XRPUSD',
    twelveDataSymbol: 'XRP/USD',
    displayName: 'XRP / US Dollar',
    shortLabel: 'XRP/USD',
    category: 'CRYPTO',
    baseAsset: 'XRP',
    quoteAsset: 'USD',
    decimals: 4,
    pricePrefix: '$',
    defaultSpread: 0.002,
    minTouchTolerance: 0.002,
    maxCandleMoveRatio: 0.3,
    aliases: ['XRPUSD', 'XRP/USD', 'XRP-USD', 'XRP_USD', 'XRP:USD'],
  },
  {
    symbol: 'DOGEUSD',
    twelveDataSymbol: 'DOGE/USD',
    displayName: 'Dogecoin / US Dollar',
    shortLabel: 'DOGE/USD',
    category: 'CRYPTO',
    baseAsset: 'DOGE',
    quoteAsset: 'USD',
    decimals: 5,
    pricePrefix: '$',
    defaultSpread: 0.0003,
    minTouchTolerance: 0.0003,
    maxCandleMoveRatio: 0.35,
    aliases: ['DOGEUSD', 'DOGE/USD', 'DOGE-USD', 'DOGE_USD', 'DOGE:USD'],
  },
  {
    symbol: 'ADAUSD',
    twelveDataSymbol: 'ADA/USD',
    displayName: 'Cardano / US Dollar',
    shortLabel: 'ADA/USD',
    category: 'CRYPTO',
    baseAsset: 'ADA',
    quoteAsset: 'USD',
    decimals: 4,
    pricePrefix: '$',
    defaultSpread: 0.001,
    minTouchTolerance: 0.001,
    maxCandleMoveRatio: 0.3,
    aliases: ['ADAUSD', 'ADA/USD', 'ADA-USD', 'ADA_USD', 'ADA:USD'],
  },
] as const;

export const SUPPORTED_SYMBOL_LIST: readonly SupportedSymbol[] = SUPPORTED_INSTRUMENTS.map(
  (item) => item.symbol,
);

const BY_SYMBOL = new Map<SupportedSymbol, InstrumentSpec>();
const BY_ALIAS = new Map<string, InstrumentSpec>();

for (const spec of SUPPORTED_INSTRUMENTS) {
  BY_SYMBOL.set(spec.symbol, spec);
  for (const alias of spec.aliases) {
    BY_ALIAS.set(alias.toUpperCase(), spec);
  }
}

export const DEFAULT_INSTRUMENT_SYMBOL: SupportedSymbol = 'XAUUSD';

export function resolveInstrumentSpec(rawSymbol: string | null | undefined): InstrumentSpec | null {
  if (typeof rawSymbol !== 'string') return null;
  const cleaned = rawSymbol.trim().toUpperCase().replace(/\s+/g, '');
  if (!cleaned) return null;
  return BY_ALIAS.get(cleaned) ?? null;
}

export function getInstrumentSpec(symbol: SupportedSymbol | string | null | undefined): InstrumentSpec {
  return resolveInstrumentSpec(symbol) ?? BY_SYMBOL.get(DEFAULT_INSTRUMENT_SYMBOL)!;
}

export function isSupportedSymbol(rawSymbol: string | null | undefined): rawSymbol is SupportedSymbol {
  return resolveInstrumentSpec(rawSymbol) !== null;
}

export function formatInstrumentPrice(
  value: number | null | undefined,
  symbol: SupportedSymbol | string = DEFAULT_INSTRUMENT_SYMBOL,
  options?: { withPrefix?: boolean },
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const spec = getInstrumentSpec(symbol);
  const formatted = value.toFixed(spec.decimals);
  return options?.withPrefix ? `${spec.pricePrefix}${formatted}` : formatted;
}

export function mapFeedStatusToDisplayState(
  status: 'LIVE' | 'DATA DELAYED' | 'STALE' | 'DATA FEED NOT CONFIGURED' | 'ERROR' | string,
): InstrumentDisplayState {
  if (status === 'LIVE') return 'LIVE';
  if (status === 'DATA DELAYED') return 'DELAYED';
  return 'OFFLINE';
}
