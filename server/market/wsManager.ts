import WebSocket from 'ws';
import { logger } from '../logger.ts';
import { validateXauusdSymbol } from './validator.ts';

export type WsState = 'inactive' | 'connecting' | 'connected' | 'error';

export interface LiveTickEvent {
  price: number;
  timestampMs: number;
  symbol: string;
}

export interface WsDiagnostics {
  enabled: boolean;
  state: WsState;
  subscribed: boolean;
  reconnectAttempts: number;
  ticksReceived: number;
  lastFrameAtUtc: string | null;
  lastTickAtUtc: string | null;
  lastError: string | null;
  nextReconnectInSec: number | null;
}

export const WS_HEARTBEAT_INTERVAL_MS = 25_000;
export const WS_STALE_TIMEOUT_MS = 90_000;
export const WS_STABLE_RESET_MS = 20_000;

/**
 * Progressive exponential backoff for upstream WebSocket reconnects (bounded 2s -> 60s).
 */
export function computeReconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  return Math.min(60_000, 1_000 * 2 ** Math.min(safeAttempt, 6));
}

/**
 * Optional upstream WebSocket manager for Twelve Data real-time XAU/USD streaming.
 * Remains strictly inactive unless both XAUUSD_ENABLE_WS=true and TWELVEDATA_API_KEY are set.
 * Enforces a strict single-socket invariant with heartbeat ping and stale-frame recovery.
 */
export class MarketWebSocketManager {
  private readonly enabled: boolean;
  private readonly twelveDataKey: string;
  private readonly onTick: (tick: LiveTickEvent) => void;
  private socket: WebSocket | null = null;
  private state: WsState = 'inactive';
  private subscribed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private nextReconnectAtMs: number | null = null;
  private ticksReceived = 0;
  private lastFrameAtMs: number | null = null;
  private lastTickAtMs: number | null = null;
  private lastError: string | null = null;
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

  getDiagnostics(nowMs = Date.now()): WsDiagnostics {
    const nextReconnectInSec =
      this.nextReconnectAtMs !== null && this.nextReconnectAtMs > nowMs
        ? Math.ceil((this.nextReconnectAtMs - nowMs) / 1000)
        : null;
    return {
      enabled: this.enabled && Boolean(this.twelveDataKey),
      state: this.state,
      subscribed: this.subscribed,
      reconnectAttempts: this.reconnectAttempts,
      ticksReceived: this.ticksReceived,
      lastFrameAtUtc: this.lastFrameAtMs ? new Date(this.lastFrameAtMs).toISOString() : null,
      lastTickAtUtc: this.lastTickAtMs ? new Date(this.lastTickAtMs).toISOString() : null,
      lastError: this.lastError,
      nextReconnectInSec,
    };
  }

  start(): void {
    if (!this.enabled || !this.twelveDataKey) {
      this.state = 'inactive';
      return;
    }
    this.stopped = false;
    // Singleton guard: never open duplicate connections if already active or connecting
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.clearReconnectTimer();
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearReconnectTimer();
    this.clearHeartbeatTimer();
    this.clearStableTimer();
    this.subscribed = false;
    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      ws.removeAllListeners();
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1000, 'Manager stopped');
        }
      } catch {
        // Ignore close errors during shutdown
      }
    }
    this.state = 'inactive';
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.nextReconnectAtMs = null;
  }

  private clearHeartbeatTimer(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearStableTimer(): void {
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }

  private armStableReset(ws: WebSocket): void {
    if (this.stableTimer) return;
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      if (!this.stopped && this.socket === ws && this.state === 'connected' && this.subscribed) {
        this.reconnectAttempts = 0;
      }
    }, WS_STABLE_RESET_MS);
  }

  private startHeartbeat(ws: WebSocket): void {
    this.clearHeartbeatTimer();
    this.heartbeatTimer = setInterval(() => {
      if (this.stopped || this.socket !== ws) {
        this.clearHeartbeatTimer();
        return;
      }
      const nowMs = Date.now();
      const silentMs = this.lastFrameAtMs !== null ? nowMs - this.lastFrameAtMs : 0;
      if (this.lastFrameAtMs !== null && silentMs > WS_STALE_TIMEOUT_MS) {
        this.lastError = `Flux WebSocket silencieux depuis ${Math.round(silentMs / 1000)}s — reconnexion.`;
        logger.warn('ws', this.lastError);
        try {
          ws.terminate();
        } catch {
          // Close listener will schedule reconnect
        }
        return;
      }
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ action: 'heartbeat' }));
          ws.ping();
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Erreur ping WebSocket.';
          this.lastError = msg;
          logger.warn('ws', `Heartbeat failed: ${msg}`);
        }
      }
    }, WS_HEARTBEAT_INTERVAL_MS);
  }

  private connect(): void {
    if (this.stopped) return;
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.clearReconnectTimer();
    this.state = 'connecting';
    this.subscribed = false;
    const wsUrl = `wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(this.twelveDataKey)}`;

    try {
      const ws = new WebSocket(wsUrl);
      this.socket = ws;

      ws.on('open', () => {
        if (this.socket !== ws || this.stopped) return;
        this.lastError = null;
        this.lastFrameAtMs = Date.now();
        // Stay 'connecting' until subscribe-status confirms XAU/USD or a genuine price tick arrives
        // Reconnect backoff resets only after 20s of stable subscribed connection (prevents flapping loops)
        this.state = 'connecting';
        logger.info('ws', 'WebSocket transport opened; awaiting XAU/USD subscription confirmation.');
        try {
          ws.send(
            JSON.stringify({
              action: 'subscribe',
              params: { symbols: 'XAU/USD' },
            }),
          );
        } catch (err) {
          this.state = 'error';
          this.lastError = err instanceof Error ? err.message : 'Échec d’abonnement XAU/USD.';
          logger.error('ws', `Subscribe send failed: ${this.lastError}`);
        }
        this.startHeartbeat(ws);
      });

      ws.on('pong', () => {
        if (this.socket !== ws) return;
        this.lastFrameAtMs = Date.now();
      });

      ws.on('message', (raw) => {
        if (this.socket !== ws) return;
        const nowMs = Date.now();
        this.lastFrameAtMs = nowMs;
        try {
          const payload = JSON.parse(raw.toString()) as {
            event?: string;
            status?: string;
            message?: string;
            symbol?: string;
            price?: number | string;
            timestamp?: number;
            success?: Array<{ symbol?: string }> | null;
            fails?: Array<{ symbol?: string; message?: string }> | null;
          };

          if (payload.event === 'heartbeat') {
            return;
          }

          if (payload.event === 'subscribe-status') {
            const hasSuccess = Array.isArray(payload.success) && payload.success.length > 0;
            const hasFails = Array.isArray(payload.fails) && payload.fails.length > 0;
            if (payload.status === 'ok' && hasSuccess) {
              this.subscribed = true;
              this.state = 'connected';
              this.lastError = null;
              this.armStableReset(ws);
              logger.info('ws', 'Twelve Data WebSocket subscription confirmed for XAU/USD.');
            } else if (hasFails) {
              const failMsg = payload.fails?.map((f) => `${f.symbol ?? '?'}: ${f.message ?? 'refusé'}`).join(', ');
              this.subscribed = false;
              this.state = 'error';
              this.lastError = `Abonnement WS refusé (${failMsg}).`;
              logger.warn('ws', this.lastError);
            }
            return;
          }

          if (payload.status === 'error') {
            this.state = 'error';
            this.lastError = payload.message ?? 'Erreur renvoyée par le flux WebSocket Twelve Data.';
            logger.warn('ws', this.lastError);
            return;
          }

          if (payload.event !== 'price') return;
          const symCheck = validateXauusdSymbol(payload.symbol);
          if (!symCheck.valid) return;
          const price =
            typeof payload.price === 'number'
              ? payload.price
              : Number.parseFloat(payload.price ?? '');
          if (!Number.isFinite(price) || price <= 0) return;

          this.subscribed = true;
          this.state = 'connected';
          this.lastError = null;
          this.ticksReceived += 1;
          this.lastTickAtMs = nowMs;
          const timestampMs = payload.timestamp ? payload.timestamp * 1000 : nowMs;
          this.onTick({ price, timestampMs, symbol: payload.symbol ?? 'XAU/USD' });
        } catch {
          logger.warn('ws', 'Ignored malformed WebSocket frame.');
        }
      });

      ws.on('error', (err) => {
        if (this.socket !== ws) return;
        const msg = err instanceof Error ? err.message : 'Erreur de connexion WebSocket.';
        this.lastError = msg;
        this.state = 'error';
        logger.error('ws', `Upstream Twelve Data WebSocket error: ${msg}`);
      });

      ws.on('close', (code, reason) => {
        if (this.socket !== ws) return;
        this.clearHeartbeatTimer();
        this.clearStableTimer();
        ws.removeAllListeners();
        this.socket = null;
        this.subscribed = false;
        if (this.stopped) {
          this.state = 'inactive';
          return;
        }
        const reasonStr = reason?.toString().trim();
        this.lastError =
          this.lastError ??
          (code === 1006
            ? 'Connexion WebSocket Twelve Data fermée de façon inattendue (code 1006) — reconnexion automatique en cours.'
            : `Connexion fermée (code ${code}${reasonStr ? ` : ${reasonStr}` : ''}).`);
        this.state = 'error';
        this.scheduleReconnect();
      });
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Impossible d’ouvrir le WebSocket.';
      this.state = 'error';
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    const delayMs = computeReconnectDelayMs(this.reconnectAttempts);
    this.nextReconnectAtMs = Date.now() + delayMs;
    logger.warn('ws', `Scheduling upstream WebSocket reconnect #${this.reconnectAttempts} in ${Math.round(delayMs / 1000)}s.`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.nextReconnectAtMs = null;
      this.connect();
    }, delayMs);
  }
}
