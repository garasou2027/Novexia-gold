import { API_ENDPOINTS, apiUrl, getFetchCredentials } from '../config/apiConfig.ts';
import type {
  BinanceCatalogResponseDto,
  BinanceConnectionState,
  BinanceKlinesResponseDto,
  BinancePairDto,
  BinanceCandleDto,
  BinanceTimeframe,
} from '../binance/types.ts';
import type {
  ApiCandlesResponse,
  ApiPriceResponse,
  ApiStatusResponse,
  FeedStatus,
  XauusdQuote,
} from '../xauusd/types.ts';
import type { ChartOverlaysResponse, XauusdAnalysisResult } from '../xauusd/analysisTypes.ts';

/**
 * Honest unified connection display states mandated for both GOLD and CRYPTO independently.
 */
export type HonestLiveState =
  | 'LIVE'
  | 'RECONNECTING'
  | 'DATA DELAYED'
  | 'CONNECTION ERROR';

export function computeHonestGoldState(input: {
  feedStatus: FeedStatus | null;
  wsState: 'inactive' | 'connecting' | 'connected' | 'error';
  wsSubscribed: boolean | undefined;
  sseState: 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
  lastTickReceivedAtMs: number | null;
  hasError: boolean;
  nowMs?: number;
}): HonestLiveState {
  const now = input.nowMs ?? Date.now();

  if (input.feedStatus === 'DATA FEED NOT CONFIGURED') {
    return 'CONNECTION ERROR';
  }
  if (input.sseState === 'reconnecting' || input.wsState === 'connecting') {
    return 'RECONNECTING';
  }
  if (input.feedStatus === 'ERROR' || input.wsState === 'error' || (input.hasError && input.lastTickReceivedAtMs === null)) {
    return 'CONNECTION ERROR';
  }

  // Strictly refuse to show LIVE if no fresh tick/message has been received recently
  if (input.lastTickReceivedAtMs !== null) {
    const ageSec = Math.max(0, Math.round((now - input.lastTickReceivedAtMs) / 1000));
    if (
      ageSec <= 45 &&
      input.sseState === 'connected' &&
      input.wsState === 'connected' &&
      input.wsSubscribed !== false &&
      input.feedStatus === 'LIVE'
    ) {
      return 'LIVE';
    }
    if (ageSec <= 120) {
      return 'DATA DELAYED';
    }
    return input.sseState === 'disconnected' ? 'CONNECTION ERROR' : 'DATA DELAYED';
  }

  if (input.sseState === 'disconnected') {
    return 'CONNECTION ERROR';
  }
  return input.feedStatus === 'DATA DELAYED' ? 'DATA DELAYED' : 'RECONNECTING';
}

export function computeHonestCryptoState(input: {
  wsState: BinanceConnectionState;
  lastDataReceivedAtMs: number | null;
  hasError: boolean;
  nowMs?: number;
}): HonestLiveState {
  const now = input.nowMs ?? Date.now();

  if (input.wsState === 'RECONNECTING' || input.wsState === 'CONNECTING') {
    return 'RECONNECTING';
  }
  if (input.wsState === 'DISCONNECTED' || input.wsState === 'RATE_LIMITED' || (input.hasError && input.lastDataReceivedAtMs === null)) {
    return 'CONNECTION ERROR';
  }
  if (input.wsState === 'DATA DELAYED' || input.wsState === 'REST_FALLBACK') {
    return 'DATA DELAYED';
  }

  // LIVE requires genuine recent incoming data — never from stale cached values
  if (input.lastDataReceivedAtMs !== null) {
    const ageSec = Math.max(0, Math.round((now - input.lastDataReceivedAtMs) / 1000));
    if (ageSec <= 45 && input.wsState === 'LIVE') {
      return 'LIVE';
    }
    if (ageSec <= 120) {
      return 'DATA DELAYED';
    }
    return 'CONNECTION ERROR';
  }

  return 'DATA DELAYED';
}

export interface GoldStreamStatusPayload {
  symbol?: string;
  status?: FeedStatus;
  wsState?: ApiStatusResponse['wsState'];
  wsSubscribed?: boolean;
  wsTicksReceived?: number;
  wsLastError?: string | null;
  lastTickPrice?: number | null;
  lastTickSourceUtc?: string | null;
  lastTickReceivedUtc?: string | null;
}

export interface GoldStreamHandlers {
  onStatus?: (data: GoldStreamStatusPayload) => void;
  onTick?: (quote: XauusdQuote) => void;
  onHeartbeat?: (data: GoldStreamStatusPayload) => void;
  onStateChange?: (state: HonestLiveState) => void;
}

/**
 * SERVICE A: Completely isolated GOLD (XAUUSD only) market data store & SSE stream manager.
 * Zero dependencies on Binance or cryptocurrency state.
 */
export class GoldMarketStore {
  readonly asset = 'XAUUSD' as const;
  readonly provider = 'twelvedata' as const;

  statusData: ApiStatusResponse | null = null;
  priceData: ApiPriceResponse | null = null;
  candlesData: ApiCandlesResponse | null = null;
  overlaysData: ChartOverlaysResponse | null = null;
  analysisData: XauusdAnalysisResult | null = null;
  lastTickSourceUtc: string | null = null;
  lastTickReceivedUtc: string | null = null;
  lastTickReceivedAtMs: number | null = null;
  lastError: string | null = null;

  sseState: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' = 'connecting';
  private eventSource: EventSource | null = null;
  private reconnectTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private reconnectAttempt = 0;
  private stopped = false;
  private handlers: GoldStreamHandlers = {};
  private lastBroadcastState: HonestLiveState | null = null;

  getDisplayState(nowMs = Date.now()): HonestLiveState {
    return computeHonestGoldState({
      feedStatus: this.statusData?.status ?? this.priceData?.status ?? this.candlesData?.status ?? null,
      wsState: this.statusData?.wsState ?? 'inactive',
      wsSubscribed: this.statusData?.wsDiagnostics?.subscribed,
      sseState: this.sseState,
      lastTickReceivedAtMs: this.lastTickReceivedAtMs,
      hasError: Boolean(this.lastError),
      nowMs,
    });
  }

  getLivePrice(): number | null {
    return this.priceData?.quote?.price ?? this.candlesData?.candles.at(-1)?.close ?? null;
  }

  private emitStateIfChanged(): void {
    const next = this.getDisplayState();
    if (next !== this.lastBroadcastState) {
      this.lastBroadcastState = next;
      this.handlers.onStateChange?.(next);
    }
  }

  connect(handlers: GoldStreamHandlers): void {
    this.handlers = handlers;
    this.stopped = false;
    this.clearReconnectTimer();
    this.startWatchdog();
    this.openEventSource();
  }

  private openEventSource(): void {
    if (this.stopped) return;
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    if (typeof EventSource === 'undefined') {
      this.sseState = 'disconnected';
      this.emitStateIfChanged();
      return;
    }

    try {
      this.sseState = this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting';
      this.emitStateIfChanged();

      const streamUrl = apiUrl(`${API_ENDPOINTS.xauusdStream}?symbol=XAUUSD`);
      const es = new EventSource(streamUrl, {
        withCredentials: getFetchCredentials() === 'include',
      });
      this.eventSource = es;

      es.addEventListener('open', () => {
        if (this.stopped || this.eventSource !== es) return;
        this.sseState = 'connected';
        this.reconnectAttempt = 0;
        this.lastError = null;
        this.emitStateIfChanged();
      });

      es.addEventListener('status', (event) => {
        if (this.stopped || this.eventSource !== es) return;
        try {
          const data = JSON.parse((event as MessageEvent).data) as GoldStreamStatusPayload;
          if (data.symbol && data.symbol !== 'XAUUSD') return; // strict symbol guard
          this.sseState = 'connected';
          if (data.lastTickSourceUtc) this.lastTickSourceUtc = data.lastTickSourceUtc;
          if (data.lastTickReceivedUtc) this.lastTickReceivedUtc = data.lastTickReceivedUtc;
          if (data.status === 'LIVE' && data.wsState === 'connected' && data.wsSubscribed !== false) {
            this.lastTickReceivedAtMs = Date.now();
          }
          if (this.statusData) {
            this.statusData = {
              ...this.statusData,
              ...(data.status ? { status: data.status } : {}),
              ...(data.wsState ? { wsState: data.wsState } : {}),
              ...(this.statusData.wsDiagnostics
                ? {
                    wsDiagnostics: {
                      ...this.statusData.wsDiagnostics,
                      ...(data.wsState ? { state: data.wsState } : {}),
                      ...(typeof data.wsSubscribed === 'boolean' ? { subscribed: data.wsSubscribed } : {}),
                      ...(typeof data.wsTicksReceived === 'number' ? { ticksReceived: data.wsTicksReceived } : {}),
                      ...(data.wsLastError !== undefined ? { lastError: data.wsLastError } : {}),
                    },
                  }
                : {}),
            };
          }
          this.handlers.onStatus?.(data);
          this.emitStateIfChanged();
        } catch {
          // ignore malformed frame
        }
      });

      es.addEventListener('tick', (event) => {
        if (this.stopped || this.eventSource !== es) return;
        try {
          const quote = JSON.parse((event as MessageEvent).data) as XauusdQuote;
          if (quote.symbol !== 'XAUUSD') return; // strict symbol isolation guard
          this.sseState = 'connected';
          this.lastError = null;
          this.lastTickReceivedAtMs = Date.now();
          this.lastTickSourceUtc = quote.timestampUtc ?? this.lastTickSourceUtc;
          this.lastTickReceivedUtc =
            quote.receivedAtUtc ?? quote.provenance?.fetchedAtUtc ?? this.lastTickReceivedUtc;
          this.handlers.onTick?.(quote);
          this.emitStateIfChanged();
        } catch {
          // ignore malformed frame
        }
      });

      es.addEventListener('heartbeat', (event) => {
        if (this.stopped || this.eventSource !== es) return;
        try {
          const data = JSON.parse((event as MessageEvent).data) as GoldStreamStatusPayload;
          if (data.symbol && data.symbol !== 'XAUUSD') return;
          this.sseState = 'connected';
          if (data.lastTickSourceUtc) this.lastTickSourceUtc = data.lastTickSourceUtc;
          if (data.lastTickReceivedUtc) this.lastTickReceivedUtc = data.lastTickReceivedUtc;
          if (data.status === 'LIVE' && data.wsState === 'connected' && data.wsSubscribed !== false) {
            this.lastTickReceivedAtMs = Date.now();
          }
          this.handlers.onHeartbeat?.(data);
          this.emitStateIfChanged();
        } catch {
          // ignore malformed frame
        }
      });

      es.addEventListener('error', () => {
        if (this.stopped || this.eventSource !== es) return;
        es.close();
        this.eventSource = null;
        this.reconnectAttempt += 1;
        this.sseState = this.reconnectAttempt <= 5 ? 'reconnecting' : 'disconnected';
        this.emitStateIfChanged();

        const delayMs = Math.min(15_000, 2_000 * 2 ** Math.min(this.reconnectAttempt - 1, 3));
        this.clearReconnectTimer();
        this.reconnectTimer = window.setTimeout(() => {
          this.openEventSource();
        }, delayMs);
      });
    } catch {
      this.sseState = 'disconnected';
      this.emitStateIfChanged();
    }
  }

  private startWatchdog(): void {
    this.stopWatchdog();
    this.watchdogTimer = window.setInterval(() => {
      this.emitStateIfChanged();
    }, 10_000);
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  disconnect(): void {
    this.stopped = true;
    this.clearReconnectTimer();
    this.stopWatchdog();
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    this.sseState = 'disconnected';
  }
}

/**
 * SERVICE B: Completely isolated BINANCE CRYPTO (Spot USDT pairs only) market data store.
 * Zero dependencies on Twelve Data, XAUUSD, or GoldMarketStore.
 */
export class CryptoMarketStore {
  readonly provider = 'binance-public-vision' as const;

  catalog: BinanceCatalogResponseDto | null = null;
  selectedSymbol = 'BTCUSDT';
  selectedPair: BinancePairDto | null = null;
  timeframe: BinanceTimeframe = 'M15';
  klines: BinanceKlinesResponseDto | null = null;
  candles: BinanceCandleDto[] = [];
  livePrice: number | null = null;
  wsState: BinanceConnectionState = 'DISCONNECTED';
  lastDataReceivedAtMs: number | null = null;
  lastError: string | null = null;

  getDisplayState(nowMs = Date.now()): HonestLiveState {
    return computeHonestCryptoState({
      wsState: this.wsState,
      lastDataReceivedAtMs: this.lastDataReceivedAtMs,
      hasError: Boolean(this.lastError),
      nowMs,
    });
  }

  recordFreshData(price: number | null, state: BinanceConnectionState): void {
    if (price !== null && Number.isFinite(price) && price > 0) {
      this.livePrice = price;
    }
    this.wsState = state;
    this.lastDataReceivedAtMs = Date.now();
    this.lastError = null;
  }

  resetPairState(pair: BinancePairDto): void {
    this.selectedSymbol = pair.symbol;
    this.selectedPair = pair;
    this.livePrice = pair.price;
    this.klines = null;
    this.candles = [];
    this.wsState = 'CONNECTING';
    this.lastDataReceivedAtMs = null;
    this.lastError = null;
  }
}
