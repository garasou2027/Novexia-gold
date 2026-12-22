import WebSocket from 'ws';
import { logger } from '../logger.ts';
import { validateXauusdSymbol } from './validator.ts';

export type WsState = 'inactive' | 'connecting' | 'connected' | 'error';

export interface LiveTickEvent {
  price: number;
  timestampMs: number;
  symbol: string;
}

/**
 * Optional upstream WebSocket manager for Twelve Data real-time XAU/USD streaming.
 * Remains strictly inactive unless both XAUUSD_ENABLE_WS=true and TWELVEDATA_API_KEY are set.
 */
export class MarketWebSocketManager {
  private readonly enabled: boolean;
  private readonly twelveDataKey: string;
  private readonly onTick: (tick: LiveTickEvent) => void;
  private socket: WebSocket | null = null;
  private state: WsState = 'inactive';
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private stopped = false;

  constructor(
    enabled: boolean,
    twelveDataKey: string,
    onTick: (tick: LiveTickEvent) => void,
  ) {
    this.enabled = enabled;
    this.twelveDataKey = twelveDataKey;
    this.onTick = onTick;
  }

  getState(): WsState {
    return this.state;
  }

  start(): void {
    if (!this.enabled || !this.twelveDataKey) {
      this.state = 'inactive';
      return;
    }
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    this.state = 'inactive';
  }

  private connect(): void {
    if (this.stopped) return;
    this.state = 'connecting';
    const wsUrl = `wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(this.twelveDataKey)}`;

    try {
      const ws = new WebSocket(wsUrl);
      this.socket = ws;

      ws.on('open', () => {
        this.reconnectAttempts = 0;
        this.state = 'connected';
        logger.info('ws', 'Connected to Twelve Data upstream WebSocket for XAU/USD.');
        ws.send(
          JSON.stringify({
            action: 'subscribe',
            params: { symbols: 'XAU/USD' },
          }),
        );
      });

      ws.on('message', (raw) => {
        try {
          const payload = JSON.parse(raw.toString()) as {
            event?: string;
            symbol?: string;
            price?: number | string;
            timestamp?: number;
          };
          if (payload.event !== 'price') return;
          const symCheck = validateXauusdSymbol(payload.symbol);
          if (!symCheck.valid) return;
          const price =
            typeof payload.price === 'number'
              ? payload.price
              : Number.parseFloat(payload.price ?? '');
          if (!Number.isFinite(price) || price <= 0) return;
          const timestampMs = payload.timestamp ? payload.timestamp * 1000 : Date.now();
          this.onTick({ price, timestampMs, symbol: payload.symbol ?? 'XAU/USD' });
        } catch {
          logger.warn('ws', 'Ignored malformed WebSocket frame.');
        }
      });

      ws.on('error', () => {
        this.state = 'error';
        logger.error('ws', 'Upstream Twelve Data WebSocket encountered a connection error.');
      });

      ws.on('close', () => {
        this.socket = null;
        if (this.stopped) {
          this.state = 'inactive';
          return;
        }
        this.state = 'error';
        this.scheduleReconnect();
      });
    } catch {
      this.state = 'error';
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.reconnectAttempts++;
    const delayMs = Math.min(60_000, 2_000 * 2 ** Math.min(this.reconnectAttempts, 5));
    logger.warn('ws', `Scheduling upstream WebSocket reconnect in ${Math.round(delayMs / 1000)}s.`);
    this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
  }
}
