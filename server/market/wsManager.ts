import WebSocket from 'ws';
import { logger } from '../logger.ts';
import {
  DEFAULT_INSTRUMENT_SYMBOL,
  getInstrumentSpec,
  resolveInstrumentSpec,
  type SupportedSymbol,
} from '../../src/xauusd/instruments.ts';

export type WsState = 'inactive' | 'connecting' | 'connected' | 'error';

export interface LiveTickEvent {
  price: number;
  timestampMs: number;
  symbol: string;
  canonicalSymbol: SupportedSymbol;
}

export interface WsDiagnostics {
  enabled: boolean;
  state: WsState;
  transportOpen: boolean;
  subscribed: boolean;
  subscribedSymbols: SupportedSymbol[];
  requestedSymbols: SupportedSymbol[];
  maxSymbols: number;
  reconnectAttempts: number;
  ticksReceived: number;
  ticksBySymbol: Partial<Record<SupportedSymbol, number>>;
  lastFrameAtUtc: string | null;
  lastTickAtUtc: string | null;
  lastTickBySymbolUtc: Partial<Record<SupportedSymbol, string>>;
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

export interface MarketWebSocketOptions {
  maxSymbols?: number;
  initialSymbols?: SupportedSymbol[];
  onRecovered?: (symbols: SupportedSymbol[]) => void;
}

/**
 * Single centralized upstream WebSocket manager for Twelve Data real-time streaming.
 * Enforces:
 * - Single-socket invariant across all 13 supported instruments.
 * - Strict subscription limit matching provider plan entitlements (`maxSymbols`, default 1).
 * - Honest separation between transportOpen, confirmed subscription, and real tick reception.
 * - Heartbeat ping (25s), stale-frame detection (90s), exponential backoff (2s -> 60s),
 *   stability reset (20s), and automatic resubscribe + recovery callback.
 */
export class MarketWebSocketManager {
  private readonly enabled: boolean;
  private readonly twelveDataKey: string;
  private readonly maxSymbols: number;
  private readonly onTick: (tick: LiveTickEvent) => void;
  private readonly onRecovered?: (symbols: SupportedSymbol[]) => void;
  private socket: WebSocket | null = null;
  private state: WsState = 'inactive';
  private transportOpen = false;
  private requestedSymbols: SupportedSymbol[] = [DEFAULT_INSTRUMENT_SYMBOL];
  private subscribedSymbols = new Set<SupportedSymbol>();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private hadDisconnect = false;
  private nextReconnectAtMs: number | null = null;
  private ticksReceived = 0;
  private ticksBySymbol = new Map<SupportedSymbol, number>();
  private lastFrameAtMs: number | null = null;
  private lastTickAtMs: number | null = null;
  private lastTickAtBySymbol = new Map<SupportedSymbol, number>();
  private lastError: string | null = null;
  private stopped = false;

  constructor(
    enabled: boolean,
    twelveDataKey: string,
    onTick: (tick: LiveTickEvent) => void,
    options: MarketWebSocketOptions = {},
  ) {
    this.enabled = enabled;
    this.twelveDataKey = twelveDataKey;
    this.onTick = onTick;
    this.onRecovered = options.onRecovered;
    this.maxSymbols = Math.max(1, Math.min(13, options.maxSymbols ?? 1));
    if (options.initialSymbols && options.initialSymbols.length > 0) {
      this.requestedSymbols = this.clampSymbols(options.initialSymbols);
    }
  }

  private clampSymbols(symbols: SupportedSymbol[]): SupportedSymbol[] {
    const unique: SupportedSymbol[] = [];
    for (const raw of symbols) {
      const spec = resolveInstrumentSpec(raw);
      if (spec && !unique.includes(spec.symbol)) {
        unique.push(spec.symbol);
      }
      if (unique.length >= this.maxSymbols) break;
    }
    if (unique.length === 0) unique.push(DEFAULT_INSTRUMENT_SYMBOL);
    return unique;
  }

  getState(): WsState {
    return this.state;
  }

  isSymbolSubscribed(symbol: SupportedSymbol): boolean {
    return this.transportOpen && this.subscribedSymbols.has(symbol);
  }

  getDiagnostics(nowMs = Date.now()): WsDiagnostics {
    const nextReconnectInSec =
      this.nextReconnectAtMs !== null && this.nextReconnectAtMs > nowMs
        ? Math.ceil((this.nextReconnectAtMs - nowMs) / 1000)
        : null;
    const ticksBySymbolObj: Partial<Record<SupportedSymbol, number>> = {};
    for (const [sym, count] of this.ticksBySymbol.entries()) {
      ticksBySymbolObj[sym] = count;
    }
    const lastTickBySymbolObj: Partial<Record<SupportedSymbol, string>> = {};
    for (const [sym, ms] of this.lastTickAtBySymbol.entries()) {
      lastTickBySymbolObj[sym] = new Date(ms).toISOString();
    }
    return {
      enabled: this.enabled && Boolean(this.twelveDataKey),
      state: this.state,
      transportOpen: this.transportOpen,
      subscribed: this.subscribedSymbols.size > 0,
      subscribedSymbols: Array.from(this.subscribedSymbols),
      requestedSymbols: [...this.requestedSymbols],
      maxSymbols: this.maxSymbols,
      reconnectAttempts: this.reconnectAttempts,
      ticksReceived: this.ticksReceived,
      ticksBySymbol: ticksBySymbolObj,
      lastFrameAtUtc: this.lastFrameAtMs ? new Date(this.lastFrameAtMs).toISOString() : null,
      lastTickAtUtc: this.lastTickAtMs ? new Date(this.lastTickAtMs).toISOString() : null,
      lastTickBySymbolUtc: lastTickBySymbolObj,
      lastError: this.lastError,
      nextReconnectInSec,
    };
  }

  /**
   * Requests a prioritized active symbol for the single Twelve Data WebSocket stream.
   * Respects `maxSymbols` strictly (if maxSymbols=1, switches cleanly from old symbol to new).
   */
  requestSymbolSubscription(symbol: SupportedSymbol): boolean {
    const spec = resolveInstrumentSpec(symbol);
    if (!spec) return false;
    const next = this.clampSymbols([spec.symbol, ...this.requestedSymbols]);
    const unchanged =
      next.length === this.requestedSymbols.length &&
      next.every((s, idx) => s === this.requestedSymbols[idx]);
    if (unchanged) return this.subscribedSymbols.has(spec.symbol);

    const toUnsub = this.requestedSymbols.filter((s) => !next.includes(s));
    const toSub = next.filter((s) => !this.requestedSymbols.includes(s));
    this.requestedSymbols = next;

    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      if (toUnsub.length > 0) {
        const unsubList = toUnsub.map((s) => getInstrumentSpec(s).twelveDataSymbol).join(',');
        try {
          this.socket.send(JSON.stringify({ action: 'unsubscribe', params: { symbols: unsubList } }));
        } catch {
          // Ignore send failure; reconnect loop handles recovery
        }
        for (const s of toUnsub) this.subscribedSymbols.delete(s);
      }
      if (toSub.length > 0) {
        this.sendSubscribe(this.socket, toSub);
      }
    }
    return this.subscribedSymbols.has(spec.symbol);
  }

  private sendSubscribe(ws: WebSocket, symbols: SupportedSymbol[]): void {
    const tdList = symbols.map((s) => getInstrumentSpec(s).twelveDataSymbol).join(',');
    try {
      ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: tdList } }));
      logger.info('ws', `Subscribing to Twelve Data WebSocket symbols: ${tdList}`);
    } catch (err) {
      this.state = 'error';
      this.lastError = err instanceof Error ? err.message : `Échec d’abonnement (${tdList}).`;
      logger.error('ws', `Subscribe send failed: ${this.lastError}`);
    }
  }

  start(): void {
    if (!this.enabled || !this.twelveDataKey) {
      this.state = 'inactive';
      return;
    }
    this.stopped = false;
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
    this.transportOpen = false;
    this.subscribedSymbols.clear();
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
      if (
        !this.stopped &&
        this.socket === ws &&
        this.state === 'connected' &&
        this.subscribedSymbols.size > 0
      ) {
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
    this.transportOpen = false;
    this.subscribedSymbols.clear();
    const wsUrl = `wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(this.twelveDataKey)}`;

    try {
      const ws = new WebSocket(wsUrl);
      this.socket = ws;

      ws.on('open', () => {
        if (this.socket !== ws || this.stopped) return;
        this.transportOpen = true;
        this.lastError = null;
        this.lastFrameAtMs = Date.now();
        // Stay 'connecting' until subscribe-status confirms at least one symbol or a real tick arrives
        this.state = 'connecting';
        logger.info('ws', 'WebSocket transport opened; awaiting subscription confirmation.');
        this.sendSubscribe(ws, this.requestedSymbols);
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
            const successes = Array.isArray(payload.success) ? payload.success : [];
            const fails = Array.isArray(payload.fails) ? payload.fails : [];
            for (const item of successes) {
              const spec = resolveInstrumentSpec(item.symbol);
              if (spec) this.subscribedSymbols.add(spec.symbol);
            }
            if (this.subscribedSymbols.size > 0) {
              this.state = 'connected';
              this.lastError = null;
              this.armStableReset(ws);
              logger.info(
                'ws',
                `Twelve Data WebSocket subscription confirmed: ${Array.from(this.subscribedSymbols).join(', ')}.`,
              );
              if (this.hadDisconnect && this.onRecovered) {
                this.hadDisconnect = false;
                this.onRecovered(Array.from(this.subscribedSymbols));
              }
            }
            if (fails.length > 0) {
              const failMsg = fails.map((f) => `${f.symbol ?? '?'}: ${f.message ?? 'refusé'}`).join(', ');
              this.lastError = `Abonnement WS partiel/refusé (${failMsg}).`;
              if (this.subscribedSymbols.size === 0) {
                this.state = 'error';
              }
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
          const spec = resolveInstrumentSpec(payload.symbol);
          if (!spec) return;
          const price =
            typeof payload.price === 'number'
              ? payload.price
              : Number.parseFloat(payload.price ?? '');
          if (!Number.isFinite(price) || price <= 0) return;

          this.subscribedSymbols.add(spec.symbol);
          this.state = 'connected';
          this.lastError = null;
          this.ticksReceived += 1;
          this.ticksBySymbol.set(spec.symbol, (this.ticksBySymbol.get(spec.symbol) ?? 0) + 1);
          this.lastTickAtMs = nowMs;
          this.lastTickAtBySymbol.set(spec.symbol, nowMs);
          this.armStableReset(ws);

          const timestampMs =
            typeof payload.timestamp === 'number' && Number.isFinite(payload.timestamp)
              ? payload.timestamp * 1000
              : nowMs;
          if (this.hadDisconnect && this.onRecovered) {
            this.hadDisconnect = false;
            this.onRecovered([spec.symbol]);
          }
          this.onTick({
            price,
            timestampMs,
            symbol: payload.symbol ?? spec.twelveDataSymbol,
            canonicalSymbol: spec.symbol,
          });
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
        this.transportOpen = false;
        this.subscribedSymbols.clear();
        if (this.stopped) {
          this.state = 'inactive';
          return;
        }
        this.hadDisconnect = true;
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
      this.hadDisconnect = true;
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
    logger.warn(
      'ws',
      `Scheduling upstream WebSocket reconnect #${this.reconnectAttempts} in ${Math.round(delayMs / 1000)}s.`,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.nextReconnectAtMs = null;
      this.connect();
    }, delayMs);
  }
}
