export type TvChartStyle = 'candles' | 'ohlc' | 'line' | 'area';

export interface ChartPreferences {
  style: TvChartStyle;
  colors: {
    bullish: string;
    bearish: string;
    background: string;
    grid: string;
    text: string;
  };
  indicators: {
    ema: boolean;
    sma: boolean;
    bb: boolean;
    vwap: boolean;
    ichimoku: boolean;
    rsi: boolean;
    macd: boolean;
    atr: boolean;
    stochastic: boolean;
    adx: boolean;
    volume: boolean;
  };
  display: {
    supportsResistances: boolean;
    orderBlocks: boolean;
    fvg: boolean;
    fibonacci: boolean;
    liquidity: boolean;
    entry: boolean;
    stopLoss: boolean;
    takeProfits: boolean;
    aiVisuals: boolean;
  };
  options: {
    gridVisible: boolean;
    autoScale: boolean;
    autoScroll: boolean;
    compactMode: boolean;
    showCurrentPriceLine: boolean;
  };
}

export const DEFAULT_CHART_PREFERENCES: ChartPreferences = {
  style: 'candles',
  colors: {
    bullish: '#10B981',
    bearish: '#EF4444',
    background: '#0B0E14',
    grid: '#1B2230',
    text: '#98A2B3',
  },
  indicators: {
    ema: true,
    sma: false,
    bb: false,
    vwap: false,
    ichimoku: false,
    rsi: false,
    macd: false,
    atr: false,
    stochastic: false,
    adx: false,
    volume: true,
  },
  display: {
    supportsResistances: true,
    orderBlocks: false,
    fvg: false,
    fibonacci: false,
    liquidity: false,
    entry: true,
    stopLoss: true,
    takeProfits: true,
    aiVisuals: true,
  },
  options: {
    gridVisible: true,
    autoScale: true,
    autoScroll: true,
    compactMode: false,
    showCurrentPriceLine: true,
  },
};

const CHART_PREFS_KEY = 'novexia_chart_prefs_v2';

export function loadChartPreferences(): ChartPreferences {
  try {
    const raw = localStorage.getItem(CHART_PREFS_KEY);
    if (!raw) return structuredClone(DEFAULT_CHART_PREFERENCES);
    const parsed = JSON.parse(raw) as Partial<ChartPreferences>;
    return {
      style:
        parsed.style === 'candles' ||
        parsed.style === 'ohlc' ||
        parsed.style === 'line' ||
        parsed.style === 'area'
          ? parsed.style
          : DEFAULT_CHART_PREFERENCES.style,
      colors: { ...DEFAULT_CHART_PREFERENCES.colors, ...(parsed.colors ?? {}) },
      indicators: { ...DEFAULT_CHART_PREFERENCES.indicators, ...(parsed.indicators ?? {}) },
      display: { ...DEFAULT_CHART_PREFERENCES.display, ...(parsed.display ?? {}) },
      options: { ...DEFAULT_CHART_PREFERENCES.options, ...(parsed.options ?? {}) },
    };
  } catch {
    return structuredClone(DEFAULT_CHART_PREFERENCES);
  }
}

export function saveChartPreferences(prefs: ChartPreferences): void {
  try {
    localStorage.setItem(CHART_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}
