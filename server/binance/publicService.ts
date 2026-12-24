import WebSocket from 'ws';
import {
  BINANCE_INTERVAL_MAP,
  BINANCE_TIMEFRAMES,
  type BinanceCandleDto,
  type BinanceCatalogResponseDto,
  type BinanceConnectionState,
  type BinanceHealthDto,
  type BinanceKlinesResponseDto,
  type BinancePairDto,
  type BinanceStreamEvent,
  type BinanceTimeframe,
} from '../../src/binance/types.ts';
import { logger } from '../logger.ts';

export const BINANCE_PUBLIC_REST_BASE = 'https://data-api.binance.vision';
export const BINANCE_PUBLIC_WS_BASE = 'wss://data-stream.binance.vision';

const CATALOG_CACHE_TTL_MS = 3 * 60 * 1000;
const KLINES_CACHE_TTL_MS = 12 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_WS_RECONNECT_ATTEMPTS = 8;
const WS_PROACTIVE_RECONNECT_MS = 23 * 60 * 60 * 1000 + 30 * 60 * 1000; // Reconnect before 24h expiration
const REST_FALLBACK_POLL_MS = 8_000;
const STALE_DATA_MS = 90_000;
const DELAYED_DATA_MS = 30_000;

const KNOWN_CRYPTO_NAMES: Record<string, string> = {
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  BNB: 'BNB',
  SOL: 'Solana',
  XRP: 'XRP',
  ADA: 'Cardano',
  DOGE: 'Dogecoin',
  TRX: 'TRON',
  LINK: 'Chainlink',
  AVAX: 'Avalanche',
  DOT: 'Polkadot',
  LTC: 'Litecoin',
  BCH: 'Bitcoin Cash',
  TON: 'Toncoin',
  NEAR: 'NEAR Protocol',
  ATOM: 'Cosmos',
  UNI: 'Uniswap',
  SUI: 'Sui',
  APT: 'Aptos',
  ARB: 'Arbitrum',
  OP: 'Optimism',
  POL: 'Polygon',
  MATIC: 'Polygon',
  XLM: 'Stellar',
  FIL: 'Filecoin',
  INJ: 'Injective',
  ETC: 'Ethereum Classic',
  AAVE: 'Aave',
  SHIB: 'Shiba Inu',
  PEPE: 'Pepe',
  HBAR: 'Hedera',
  ICP: 'Internet Computer',
  VET: 'VeChain',
  ALGO: 'Algorand',
  FTM: 'Fantom',
  S: 'Sonic',
  RENDER: 'Render',
  FET: 'Artificial Superintelligence',
  TAO: 'Bittensor',
  WIF: 'dogwifhat',
  BONK: 'Bonk',
  FLOKI: 'FLOKI',
  JUP: 'Jupiter',
  ENA: 'Ethena',
  PENDLE: 'Pendle',
  LDO: 'Lido DAO',
  STX: 'Stacks',
  RUNE: 'THORChain',
  SEI: 'Sei',
  TIA: 'Celestia',
  MKR: 'Maker',
  CRV: 'Curve DAO',
  SAND: 'The Sandbox',
  MANA: 'Decentraland',
  GALA: 'Gala',
  AXS: 'Axie Infinity',
  GRT: 'The Graph',
  QNT: 'Quant',
  PAXG: 'PAX Gold',
  XAUT: 'Tether Gold',
  USDC: 'USD Coin',
  FDUSD: 'First Digital USD',
  TUSD: 'TrueUSD',
  USDP: 'Pax Dollar',
  EUR: 'Euro',
};

// Exclude leveraged tokens where identifiable
const LEVERAGED_SUFFIX_RE = /(UP|DOWN|BULL|BEAR)$/;
const LEVERAGED_EXCEPTIONS = new Set(['JUP', 'SYRUP', 'SUPER', 'GNO']);

export function isLeveragedToken(baseAsset: string): boolean {
  const upper = baseAsset.toUpperCase();
  if (LEVERAGED_EXCEPTIONS.has(upper)) return false;
  if (/^[A-Z0-9]+(3L|3S|5L|5S|2L|2S)$/.test(upper)) return true;
  if (upper.length > 4 && LEVERAGED_SUFFIX_RE.test(upper)) {
    // Common real tokens ending in UP/DOWN are handled in LEVERAGED_EXCEPTIONS
    return true;
  }
  return false;
}

export function inferCryptoDecimals(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 2;
  if (price >= 1000) return 2;
  if (price >= 100) return 2;
  if (price >= 10) return 3;
  if (price >= 1) return 4;
  if (price >= 0.01) return 5;
  if (price >= 0.0001) return 6;
  return 8;
}

export function getCryptoName(baseAsset: string): string {
  const upper = baseAsset.toUpperCase();
  return KNOWN_CRYPTO_NAMES[upper] ?? upper;
}

export function normalizeBinanceSymbol(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidBinanceTimeframe(raw: string): raw is BinanceTimeframe {
  return (BINANCE_TIMEFRAMES as readonly string[]).includes(raw);
}

interface RawExchangeInfo {
  symbols?: Array<{
    symbol: string;
    status: string;
    baseAsset: string;
    quoteAsset: string;
    isSpotTradingAllowed?: boolean;
    permissions?: string[];
    permissionSets?: string[][];
  }>;
}

interface RawTicker24h {
  symbol: string;
  priceChange: string;
  priceChangePercent: string;
  lastPrice: string;
  highPrice?: string;
  lowPrice?: string;
  volume: string;
  quoteVolume: string;
}

export interface BinanceWsLike {
  readyState: number;
  close(code?: number, reason?: string): void;
  terminate(): void;
  ping?(): void;
  pong?(): void;
  on(event: 'open' | 'close' | 'error' | 'message' | 'ping' | 'pong', listener: (...args: unknown[]) => void): void;
}

export type BinanceWsFactory = (url: string) => BinanceWsLike;

interface ActiveListener {
  id: number;
  symbol: string;
  timeframe: BinanceTimeframe;
  send: (event: BinanceStreamEvent) => void;
}

export class BinancePublicMarketService {
  private readonly fetchImpl: typeof fetch;
  private readonly wsFactory: BinanceWsFactory;

  private catalogCache: {
    pairs: BinancePairDto[];
    bySymbol: Map<string, BinancePairDto>;
    fetchedAtMs: number;
    updatedAtUtc: string;
  } | null = null;
  private catalogInflight: Promise<BinancePairDto[]> | null = null;

  private klinesCache = new Map<string, { candles: BinanceCandleDto[]; fetchedAtMs: number }>();
  private rateLimitUntilMs = 0;
  private lastRestError: string | null = null;
  private restStatus: BinanceHealthDto['restStatus'] = 'OFFLINE';

  // Single combined WebSocket manager state
  private ws: BinanceWsLike | null = null;
  private wsStreamsKey = '';
  private wsState: BinanceConnectionState = 'DISCONNECTED';
  private wsConnected = false;
  private wsConnectedSinceMs: number | null = null;
  private wsLastMessageMs: number | null = null;
  private wsLastError: string | null = null;
  private wsReconnectAttempts = 0;
  private wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wsProactiveTimer: ReturnType<typeof setTimeout> | null = null;
  private wsHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private restFallbackTimer: ReturnType<typeof setInterval> | null = null;
  private nextScheduledReconnectMs: number | null = null;
  private nextListenerId = 1;
  private listeners = new Map<number, ActiveListener>();
  private lastTradeBySymbol = new Map<string, { price: number; qty: number; timeMs: number }>();
  private disposed = false;

  constructor(deps: { fetchImpl?: typeof fetch; wsFactory?: BinanceWsFactory } = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.wsFactory =
      deps.wsFactory ??
      ((url: string) =>
        new WebSocket(url, {
          handshakeTimeout: REQUEST_TIMEOUT_MS,
          perMessageDeflate: false,
        }) as unknown as BinanceWsLike);
  }

  getRateLimitCooldownSec(nowMs = Date.now()): number {
    return Math.max(0, Math.ceil((this.rateLimitUntilMs - nowMs) / 1000));
  }

  private handleRateLimitHeaders(status: number, headers: Headers, nowMs = Date.now()): void {
    const retryAfterRaw = headers.get('retry-after');
    const retryAfterSec = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : Number.NaN;
    const defaultWaitSec = status === 418 ? 120 : 60;
    const waitSec = Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? Math.min(300, Math.max(5, retryAfterSec))
      : defaultWaitSec;
    this.rateLimitUntilMs = nowMs + waitSec * 1000;
    this.restStatus = 'RATE_LIMITED';
    this.lastRestError =
      status === 418
        ? `Binance HTTP 418 IP auto-ban protection — pausing requests for ${waitSec}s.`
        : `Binance HTTP 429 rate limit reached — pausing requests for ${waitSec}s.`;
    logger.warn('binance-public', this.lastRestError);
  }

  private async fetchJson<T>(pathAndQuery: string): Promise<T> {
    const cooldown = this.getRateLimitCooldownSec();
    if (cooldown > 0) {
      throw new Error(`Binance rate limit cooldown active (${cooldown}s remaining).`);
    }
    const url = `${BINANCE_PUBLIC_REST_BASE}${pathAndQuery}`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 429 || res.status === 418) {
      this.handleRateLimitHeaders(res.status, res.headers);
      throw new Error(this.lastRestError || `Binance HTTP ${res.status}`);
    }
    if (!res.ok) {
      this.lastRestError = `Binance REST HTTP ${res.status} on ${pathAndQuery}`;
      this.restStatus = 'DEGRADED';
      throw new Error(this.lastRestError);
    }
    this.restStatus = 'ONLINE';
    this.lastRestError = null;
    return (await res.json()) as T;
  }

  private isSpotEligible(sym: NonNullable<RawExchangeInfo['symbols']>[number]): boolean {
    if (sym.status !== 'TRADING') return false;
    if (sym.quoteAsset !== 'USDT') return false;
    if (sym.isSpotTradingAllowed === false) return false;
    if (isLeveragedToken(sym.baseAsset)) return false;
    // Check explicit permissions if present
    if (Array.isArray(sym.permissions) && sym.permissions.length > 0 && !sym.permissions.includes('SPOT')) {
      return false;
    }
    if (
      Array.isArray(sym.permissionSets) &&
      sym.permissionSets.length > 0 &&
      !sym.permissionSets.some((set) => Array.isArray(set) && set.includes('SPOT'))
    ) {
      return false;
    }
    return true;
  }

  async refreshEligiblePairs(force = false): Promise<BinancePairDto[]> {
    const nowMs = Date.now();
    if (!force && this.catalogCache && nowMs - this.catalogCache.fetchedAtMs < CATALOG_CACHE_TTL_MS) {
      return this.catalogCache.pairs;
    }
    if (this.catalogInflight) {
      return this.catalogInflight;
    }

    this.catalogInflight = (async () => {
      try {
        const [info, tickers] = await Promise.all([
          this.fetchJson<RawExchangeInfo>('/api/v3/exchangeInfo?permissions=SPOT'),
          this.fetchJson<RawTicker24h[]>('/api/v3/ticker/24hr'),
        ]);

        const tickerMap = new Map<string, RawTicker24h>();
        for (const t of Array.isArray(tickers) ? tickers : []) {
          if (t && typeof t.symbol === 'string') {
            tickerMap.set(t.symbol.toUpperCase(), t);
          }
        }

        const updatedAtUtc = new Date().toISOString();
        const pairs: BinancePairDto[] = [];

        for (const s of Array.isArray(info.symbols) ? info.symbols : []) {
          if (!this.isSpotEligible(s)) continue;
          const tk = tickerMap.get(s.symbol.toUpperCase());
          if (!tk) continue;
          const price = Number.parseFloat(tk.lastPrice);
          const quoteVol = Number.parseFloat(tk.quoteVolume);
          const baseVol = Number.parseFloat(tk.volume);
          const pct = Number.parseFloat(tk.priceChangePercent);
          const chg = Number.parseFloat(tk.priceChange);
          const high = tk.highPrice ? Number.parseFloat(tk.highPrice) : Number.NaN;
          const low = tk.lowPrice ? Number.parseFloat(tk.lowPrice) : Number.NaN;
          if (!Number.isFinite(price) || price <= 0) continue;
          if (!Number.isFinite(quoteVol) || quoteVol < 0) continue;

          pairs.push({
            symbol: s.symbol.toUpperCase(),
            baseAsset: s.baseAsset.toUpperCase(),
            quoteAsset: 'USDT',
            name: getCryptoName(s.baseAsset),
            displayName: `${s.baseAsset.toUpperCase()} / USDT`,
            price,
            changePercent24h: Number.isFinite(pct) ? Math.round(pct * 100) / 100 : 0,
            priceChange24h: Number.isFinite(chg) ? chg : 0,
            high24h: Number.isFinite(high) && high > 0 ? high : null,
            low24h: Number.isFinite(low) && low > 0 ? low : null,
            volume24hBase: Number.isFinite(baseVol) ? baseVol : 0,
            quoteVolume24h: quoteVol,
            decimals: inferCryptoDecimals(price),
            status: 'TRADING',
            updatedAtUtc,
          });
        }

        // Strictly sort by 24-hour quote volume descending (highest liquidity first)
        pairs.sort((a, b) => b.quoteVolume24h - a.quoteVolume24h);

        const bySymbol = new Map<string, BinancePairDto>();
        for (const p of pairs) bySymbol.set(p.symbol, p);

        this.catalogCache = {
          pairs,
          bySymbol,
          fetchedAtMs: Date.now(),
          updatedAtUtc,
        };
        logger.info('binance-public', `Discovered ${pairs.length} active Binance Spot USDT pairs from data-api.binance.vision.`);
        return pairs;
      } catch (err) {
        if (!this.catalogCache) {
          this.restStatus = this.getRateLimitCooldownSec() > 0 ? 'RATE_LIMITED' : 'OFFLINE';
          this.lastRestError = err instanceof Error ? err.message : 'Unable to reach Binance public API.';
          throw err;
        }
        // Return last verified catalog when temporarily rate-limited or degraded
        return this.catalogCache.pairs;
      } finally {
        this.catalogInflight = null;
      }
    })();

    return this.catalogInflight;
  }

  async getCatalog(opts: { search?: string; showAll?: boolean; force?: boolean; limit?: number } = {}): Promise<BinanceCatalogResponseDto> {
    const allPairs = await this.refreshEligiblePairs(Boolean(opts.force));
    const q = (opts.search ?? '').trim().toUpperCase();
    const filtered = q
      ? allPairs.filter(
          (p) =>
            p.symbol.includes(q) ||
            p.baseAsset.includes(q) ||
            p.name.toUpperCase().includes(q),
        )
      : allPairs;

    const showAll = Boolean(opts.showAll);
    const limit = showAll ? filtered.length : Math.max(1, Math.min(200, opts.limit ?? 50));
    const pairs = filtered.slice(0, limit);

    return {
      provider: 'binance-public-vision',
      endpoint: BINANCE_PUBLIC_REST_BASE,
      wsEndpoint: BINANCE_PUBLIC_WS_BASE,
      totalEligible: allPairs.length,
      returnedCount: pairs.length,
      showingAll: showAll,
      search: (opts.search ?? '').trim(),
      updatedAtUtc: this.catalogCache?.updatedAtUtc ?? new Date().toISOString(),
      cacheTtlSec: Math.round(CATALOG_CACHE_TTL_MS / 1000),
      rateLimitCooldownSec: this.getRateLimitCooldownSec(),
      pairs,
    };
  }

  async resolvePair(symbolRaw: string): Promise<BinancePairDto | null> {
    const sym = normalizeBinanceSymbol(symbolRaw);
    if (!sym || !sym.endsWith('USDT')) return null;
    await this.refreshEligiblePairs(false);
    return this.catalogCache?.bySymbol.get(sym) ?? null;
  }

  sanitizeKlines(rows: unknown): BinanceCandleDto[] {
    if (!Array.isArray(rows)) {
      throw new Error('Invalid Binance klines payload (expected array).');
    }
    const byTime = new Map<number, BinanceCandleDto>();
    const nowMs = Date.now();
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 9) continue;
      const openTimeMs = Number(r[0]);
      const open = Number.parseFloat(String(r[1]));
      const high = Number.parseFloat(String(r[2]));
      const low = Number.parseFloat(String(r[3]));
      const close = Number.parseFloat(String(r[4]));
      const volume = Number.parseFloat(String(r[5]));
      const closeTimeMs = Number(r[6]);
      const quoteVolume = Number.parseFloat(String(r[7]));
      const trades = Number(r[8]);

      if (!Number.isFinite(openTimeMs) || openTimeMs <= 0) continue;
      if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
      if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue;

      const timeSec = Math.floor(openTimeMs / 1000);
      byTime.set(timeSec, {
        timeSec,
        timeUtc: new Date(openTimeMs).toISOString(),
        open,
        high,
        low,
        close,
        volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
        quoteVolume: Number.isFinite(quoteVolume) && quoteVolume >= 0 ? quoteVolume : 0,
        trades: Number.isFinite(trades) && trades >= 0 ? Math.floor(trades) : 0,
        closed: Number.isFinite(closeTimeMs) ? closeTimeMs < nowMs : true,
      });
    }
    return Array.from(byTime.values()).sort((a, b) => a.timeSec - b.timeSec);
  }

  async getKlines(
    symbolRaw: string,
    timeframe: BinanceTimeframe,
    limit = 250,
    force = false,
  ): Promise<BinanceKlinesResponseDto> {
    const pair = await this.resolvePair(symbolRaw);
    if (!pair) {
      throw new Error(`Unsupported or unavailable Binance Spot USDT symbol: ${symbolRaw}`);
    }
    const clampedLimit = Math.max(30, Math.min(500, Math.floor(limit)));
    const interval = BINANCE_INTERVAL_MAP[timeframe];
    const cacheKey = `${pair.symbol}:${interval}:${clampedLimit}`;
    const nowMs = Date.now();
    const cached = this.klinesCache.get(cacheKey);

    let candles: BinanceCandleDto[];
    if (!force && cached && nowMs - cached.fetchedAtMs < KLINES_CACHE_TTL_MS) {
      candles = cached.candles;
    } else {
      const rows = await this.fetchJson<unknown>(
        `/api/v3/klines?symbol=${encodeURIComponent(pair.symbol)}&interval=${interval}&limit=${clampedLimit}`,
      );
      candles = this.sanitizeKlines(rows);
      this.klinesCache.set(cacheKey, { candles, fetchedAtMs: nowMs });
    }

    const lastTrade = this.lastTradeBySymbol.get(pair.symbol);
    const liveAgeMs = lastTrade ? nowMs - lastTrade.timeMs : null;
    const candleAgeSec = candles.length > 0 ? Math.max(0, Math.floor(nowMs / 1000) - candles[candles.length - 1].timeSec) : null;
    const maxCandleDelaySec =
      timeframe === 'M1' ? 120 : timeframe === 'M5' ? 420 : timeframe === 'M15' ? 1200 : timeframe === 'M30' ? 2400 : timeframe === 'H1' ? 4500 : timeframe === 'H4' ? 16000 : 100000;

    let connectionState: BinanceConnectionState = 'DATA DELAYED';
    let stale = false;
    let delayed = false;

    if (this.getRateLimitCooldownSec(nowMs) > 0) {
      connectionState = 'RATE_LIMITED';
      delayed = true;
    } else if (liveAgeMs !== null && liveAgeMs <= DELAYED_DATA_MS && this.wsConnected) {
      connectionState = 'LIVE';
    } else if (candles.length > 0 && candleAgeSec !== null && candleAgeSec <= maxCandleDelaySec) {
      connectionState = this.wsConnected ? 'LIVE' : 'REST_FALLBACK';
      delayed = !this.wsConnected;
    } else {
      connectionState = 'DATA DELAYED';
      delayed = true;
      stale = candleAgeSec === null || candleAgeSec > maxCandleDelaySec * 2;
    }

    const freshPrice =
      lastTrade && liveAgeMs !== null && liveAgeMs <= STALE_DATA_MS
        ? lastTrade.price
        : candles.at(-1)?.close ?? pair.price;

    return {
      symbol: pair.symbol,
      name: pair.name,
      baseAsset: pair.baseAsset,
      timeframe,
      interval,
      decimals: inferCryptoDecimals(freshPrice),
      candles,
      ticker: {
        price: freshPrice,
        changePercent24h: pair.changePercent24h,
        quoteVolume24h: pair.quoteVolume24h,
        high24h: pair.high24h,
        low24h: pair.low24h,
      },
      connectionState,
      freshnessAgeSec: liveAgeMs !== null ? Math.round(liveAgeMs / 1000) : candleAgeSec,
      stale,
      delayed,
      fetchedAtUtc: new Date(nowMs).toISOString(),
      source: BINANCE_PUBLIC_REST_BASE,
    };
  }

  getHealth(): BinanceHealthDto {
    const nowMs = Date.now();
    const streams = this.computeDesiredStreams();
    return {
      provider: 'binance-public-vision',
      restEndpoint: BINANCE_PUBLIC_REST_BASE,
      wsEndpoint: BINANCE_PUBLIC_WS_BASE,
      restStatus: this.getRateLimitCooldownSec(nowMs) > 0 ? 'RATE_LIMITED' : this.restStatus,
      wsState: this.computeWsDisplayState(nowMs),
      wsConnected: this.wsConnected,
      activeStreams: streams,
      reconnectAttempts: this.wsReconnectAttempts,
      wsConnectedSinceUtc: this.wsConnectedSinceMs ? new Date(this.wsConnectedSinceMs).toISOString() : null,
      nextScheduledReconnectUtc: this.nextScheduledReconnectMs ? new Date(this.nextScheduledReconnectMs).toISOString() : null,
      lastMessageUtc: this.wsLastMessageMs ? new Date(this.wsLastMessageMs).toISOString() : null,
      lastError: this.wsLastError ?? this.lastRestError,
      rateLimitCooldownSec: this.getRateLimitCooldownSec(nowMs),
      totalEligiblePairs: this.catalogCache?.pairs.length ?? 0,
      catalogUpdatedAtUtc: this.catalogCache?.updatedAtUtc ?? null,
      checkedAtUtc: new Date(nowMs).toISOString(),
    };
  }

  // ── Combined WebSocket Stream Manager (Single Efficient Connection) ─────

  private computeDesiredStreams(): string[] {
    const set = new Set<string>();
    for (const l of this.listeners.values()) {
      const sym = l.symbol.toLowerCase();
      set.add(`${sym}@trade`);
      set.add(`${sym}@kline_${BINANCE_INTERVAL_MAP[l.timeframe]}`);
    }
    return Array.from(set).sort();
  }

  private computeWsDisplayState(nowMs = Date.now()): BinanceConnectionState {
    if (this.getRateLimitCooldownSec(nowMs) > 0) return 'RATE_LIMITED';
    if (this.wsConnected) {
      if (this.wsLastMessageMs !== null && nowMs - this.wsLastMessageMs > STALE_DATA_MS) {
        return 'DATA DELAYED';
      }
      if (this.wsLastMessageMs !== null && nowMs - this.wsLastMessageMs > DELAYED_DATA_MS) {
        return 'DATA DELAYED';
      }
      return 'LIVE';
    }
    return this.wsState;
  }

  subscribeStream(
    symbolRaw: string,
    timeframe: BinanceTimeframe,
    send: (event: BinanceStreamEvent) => void,
  ): () => void {
    const symbol = normalizeBinanceSymbol(symbolRaw);
    const id = this.nextListenerId++;
    this.listeners.set(id, { id, symbol, timeframe, send });

    // Send immediate honest status snapshot
    send({
      type: 'status',
      symbol,
      timeframe,
      connectionState: this.computeWsDisplayState(),
      wsConnected: this.wsConnected,
      reconnectAttempts: this.wsReconnectAttempts,
      lastError: this.wsLastError,
      lastDataAgeSec: this.wsLastMessageMs ? Math.round((Date.now() - this.wsLastMessageMs) / 1000) : null,
      timestampUtc: new Date().toISOString(),
    });

    this.reconcileWebSocket();

    return () => {
      this.listeners.delete(id);
      if (this.listeners.size === 0) {
        this.closeWebSocket();
        this.stopRestFallback();
      } else {
        this.reconcileWebSocket();
      }
    };
  }

  private reconcileWebSocket(): void {
    if (this.disposed) return;
    const streams = this.computeDesiredStreams();
    if (streams.length === 0) {
      this.closeWebSocket();
      this.stopRestFallback();
      return;
    }
    const nextKey = streams.join('/');
    if (nextKey === this.wsStreamsKey && this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.wsStreamsKey = nextKey;
    this.wsReconnectAttempts = 0;
    this.openWebSocket(nextKey);
  }

  private clearWsTimers(): void {
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    if (this.wsProactiveTimer) {
      clearTimeout(this.wsProactiveTimer);
      this.wsProactiveTimer = null;
    }
    if (this.wsHeartbeatTimer) {
      clearInterval(this.wsHeartbeatTimer);
      this.wsHeartbeatTimer = null;
    }
    this.nextScheduledReconnectMs = null;
  }

  private closeWebSocket(): void {
    this.clearWsTimers();
    this.wsConnected = false;
    this.wsConnectedSinceMs = null;
    this.wsStreamsKey = '';
    if (this.ws) {
      try {
        this.ws.close(1000, 'Reconfiguring streams');
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    this.wsState = 'DISCONNECTED';
  }

  private openWebSocket(streamsKey: string): void {
    this.clearWsTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, 'Reconnect');
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }

    const url = `${BINANCE_PUBLIC_WS_BASE}/stream?streams=${streamsKey}`;
    this.wsState = this.wsReconnectAttempts > 0 ? 'RECONNECTING' : 'CONNECTING';
    this.broadcastStatus();

    let socket: BinanceWsLike;
    try {
      socket = this.wsFactory(url);
    } catch (err) {
      this.wsLastError = err instanceof Error ? err.message : 'WebSocket creation failed.';
      this.scheduleReconnect(streamsKey);
      return;
    }
    this.ws = socket;

    socket.on('open', () => {
      if (this.ws !== socket) return;
      this.wsConnected = true;
      this.wsConnectedSinceMs = Date.now();
      this.wsLastError = null;
      this.wsReconnectAttempts = 0;
      this.wsState = 'CONNECTING'; // Turns LIVE once real market data message arrives!
      this.stopRestFallback();

      // Reconnect proactively before Binance's documented 24h connection limit
      this.nextScheduledReconnectMs = Date.now() + WS_PROACTIVE_RECONNECT_MS;
      this.wsProactiveTimer = setTimeout(() => {
        if (this.ws === socket && !this.disposed && this.listeners.size > 0) {
          logger.info('binance-public', 'Proactive WebSocket rotation before 24h Binance limit.');
          this.openWebSocket(this.wsStreamsKey);
        }
      }, WS_PROACTIVE_RECONNECT_MS);

      // Periodic heartbeat ping
      this.wsHeartbeatTimer = setInterval(() => {
        if (this.ws !== socket || !this.wsConnected) return;
        try {
          socket.ping?.();
        } catch {
          // Socket close handler will handle reconnection
        }
        // Check stale data
        if (this.wsLastMessageMs !== null && Date.now() - this.wsLastMessageMs > DELAYED_DATA_MS) {
          this.broadcastStatus();
        }
      }, 25_000);

      this.broadcastStatus();
    });

    socket.on('ping', (payload: unknown) => {
      if (this.ws !== socket) return;
      try {
        if (typeof (socket as WebSocket).pong === 'function') {
          (socket as WebSocket).pong(payload as Buffer);
        } else {
          socket.pong?.();
        }
      } catch {
        // Ignore pong failure
      }
    });

    socket.on('message', (rawData: unknown) => {
      if (this.ws !== socket) return;
      this.handleWsMessage(rawData);
    });

    socket.on('error', (err: unknown) => {
      if (this.ws !== socket) return;
      this.wsLastError = err instanceof Error ? err.message : 'Binance WebSocket error';
      logger.warn('binance-public', `WS error: ${this.wsLastError}`);
    });

    socket.on('close', () => {
      if (this.ws !== socket) return;
      this.wsConnected = false;
      this.wsConnectedSinceMs = null;
      this.clearWsTimers();
      this.ws = null;
      if (this.disposed || this.listeners.size === 0) {
        this.wsState = 'DISCONNECTED';
        return;
      }
      this.startRestFallback();
      this.scheduleReconnect(this.wsStreamsKey);
    });
  }

  private scheduleReconnect(streamsKey: string): void {
    if (this.disposed || this.listeners.size === 0 || !streamsKey) return;
    if (this.wsReconnectAttempts >= MAX_WS_RECONNECT_ATTEMPTS) {
      this.wsState = 'REST_FALLBACK';
      this.wsLastError = `WebSocket paused after ${MAX_WS_RECONNECT_ATTEMPTS} retries — using controlled REST polling.`;
      this.startRestFallback();
      this.broadcastStatus();
      return;
    }
    this.wsReconnectAttempts += 1;
    const delayMs = Math.min(30_000, 1000 * 2 ** (this.wsReconnectAttempts - 1));
    this.wsState = 'RECONNECTING';
    this.nextScheduledReconnectMs = Date.now() + delayMs;
    this.broadcastStatus();
    this.wsReconnectTimer = setTimeout(() => {
      this.wsReconnectTimer = null;
      if (!this.disposed && this.listeners.size > 0 && this.wsStreamsKey === streamsKey) {
        this.openWebSocket(streamsKey);
      }
    }, delayMs);
  }

  private handleWsMessage(rawData: unknown): void {
    try {
      const text = Buffer.isBuffer(rawData) ? rawData.toString('utf8') : String(rawData);
      const envelope = JSON.parse(text) as { stream?: string; data?: Record<string, unknown> };
      const data = envelope?.data;
      if (!data || typeof data !== 'object') return;

      const nowMs = Date.now();
      const eventType = String(data.e ?? '');

      if (eventType === 'trade') {
        const symbol = String(data.s ?? '').toUpperCase();
        const price = Number.parseFloat(String(data.p ?? ''));
        const qty = Number.parseFloat(String(data.q ?? '0'));
        const eventTimeMs = Number(data.T ?? data.E ?? nowMs);
        if (!symbol || !Number.isFinite(price) || price <= 0) return;

        this.wsLastMessageMs = nowMs;
        this.wsState = 'LIVE';
        this.lastTradeBySymbol.set(symbol, { price, qty: Number.isFinite(qty) ? qty : 0, timeMs: nowMs });

        for (const l of this.listeners.values()) {
          if (l.symbol !== symbol) continue;
          l.send({
            type: 'tick',
            symbol,
            timeframe: l.timeframe,
            price,
            quantity: Number.isFinite(qty) ? qty : 0,
            eventTimeMs: Number.isFinite(eventTimeMs) ? eventTimeMs : nowMs,
            eventTimeUtc: new Date(Number.isFinite(eventTimeMs) ? eventTimeMs : nowMs).toISOString(),
            connectionState: 'LIVE',
            transport: 'ws',
          });
        }
        return;
      }

      if (eventType === 'kline' && data.k && typeof data.k === 'object') {
        const k = data.k as Record<string, unknown>;
        const symbol = String(k.s ?? data.s ?? '').toUpperCase();
        const interval = String(k.i ?? '');
        const openTimeMs = Number(k.t);
        const open = Number.parseFloat(String(k.o));
        const high = Number.parseFloat(String(k.h));
        const low = Number.parseFloat(String(k.l));
        const close = Number.parseFloat(String(k.c));
        const volume = Number.parseFloat(String(k.v ?? '0'));
        const quoteVolume = Number.parseFloat(String(k.q ?? '0'));
        const trades = Number(k.n ?? 0);
        const closed = Boolean(k.x);
        if (!symbol || !Number.isFinite(openTimeMs) || ![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) {
          return;
        }
        if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) return;

        this.wsLastMessageMs = nowMs;
        this.wsState = 'LIVE';
        const candle: BinanceCandleDto = {
          timeSec: Math.floor(openTimeMs / 1000),
          timeUtc: new Date(openTimeMs).toISOString(),
          open,
          high,
          low,
          close,
          volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
          quoteVolume: Number.isFinite(quoteVolume) && quoteVolume >= 0 ? quoteVolume : 0,
          trades: Number.isFinite(trades) && trades >= 0 ? Math.floor(trades) : 0,
          closed,
        };

        for (const l of this.listeners.values()) {
          if (l.symbol !== symbol || BINANCE_INTERVAL_MAP[l.timeframe] !== interval) continue;
          l.send({
            type: 'kline',
            symbol,
            timeframe: l.timeframe,
            candle,
            eventTimeMs: Number(data.E ?? nowMs),
            eventTimeUtc: new Date(Number(data.E ?? nowMs)).toISOString(),
            connectionState: 'LIVE',
            transport: 'ws',
          });
        }
      }
    } catch {
      // Ignore malformed frame safely
    }
  }

  private startRestFallback(): void {
    if (this.restFallbackTimer || this.disposed) return;
    this.restFallbackTimer = setInterval(() => {
      if (this.disposed || this.listeners.size === 0 || this.wsConnected) {
        this.stopRestFallback();
        return;
      }
      if (this.getRateLimitCooldownSec() > 0) return;

      const uniquePairs = new Map<string, { symbol: string; timeframe: BinanceTimeframe }>();
      for (const l of this.listeners.values()) {
        uniquePairs.set(`${l.symbol}:${l.timeframe}`, { symbol: l.symbol, timeframe: l.timeframe });
      }
      for (const { symbol, timeframe } of uniquePairs.values()) {
        void this.getKlines(symbol, timeframe, 30, true)
          .then((res) => {
            const last = res.candles.at(-1);
            if (!last) return;
            const nowMs = Date.now();
            for (const l of this.listeners.values()) {
              if (l.symbol !== symbol || l.timeframe !== timeframe) continue;
              l.send({
                type: 'kline',
                symbol,
                timeframe,
                candle: last,
                eventTimeMs: nowMs,
                eventTimeUtc: new Date(nowMs).toISOString(),
                connectionState: 'REST_FALLBACK',
                transport: 'rest',
              });
            }
          })
          .catch(() => {
            this.broadcastStatus();
          });
      }
    }, REST_FALLBACK_POLL_MS);
  }

  private stopRestFallback(): void {
    if (this.restFallbackTimer) {
      clearInterval(this.restFallbackTimer);
      this.restFallbackTimer = null;
    }
  }

  private broadcastStatus(): void {
    const nowMs = Date.now();
    const state = this.computeWsDisplayState(nowMs);
    const ts = new Date(nowMs).toISOString();
    const age = this.wsLastMessageMs ? Math.round((nowMs - this.wsLastMessageMs) / 1000) : null;
    for (const l of this.listeners.values()) {
      l.send({
        type: 'status',
        symbol: l.symbol,
        timeframe: l.timeframe,
        connectionState: state,
        wsConnected: this.wsConnected,
        reconnectAttempts: this.wsReconnectAttempts,
        lastError: this.wsLastError,
        lastDataAgeSec: age,
        timestampUtc: ts,
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.closeWebSocket();
    this.stopRestFallback();
  }
}

export const binancePublicService = new BinancePublicMarketService();
