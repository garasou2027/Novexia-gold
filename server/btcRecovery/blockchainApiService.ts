import type { BtcApiHealthSnapshot } from '../../src/btcRecovery/types.ts';
import { isValidTxid, validateBitcoinAddress } from './btcValidator.ts';

export const BLOCKSTREAM_API_BASE = 'https://blockstream.info/api';
export const MEMPOOL_API_BASE = 'https://mempool.space/api';

export interface EsploraAddressStats {
  funded_txo_count: number;
  funded_txo_sum: number;
  spent_txo_count: number;
  spent_txo_sum: number;
  tx_count: number;
}

export interface EsploraAddressResponse {
  address: string;
  chain_stats: EsploraAddressStats;
  mempool_stats: EsploraAddressStats;
}

export interface EsploraVin {
  txid?: string;
  vout?: number;
  is_coinbase?: boolean;
  prevout?: {
    scriptpubkey_address?: string;
    value?: number;
  } | null;
}

export interface EsploraVout {
  scriptpubkey_address?: string;
  value?: number;
}

export interface EsploraTx {
  txid: string;
  size?: number;
  weight?: number;
  fee?: number;
  status?: {
    confirmed?: boolean;
    block_height?: number;
    block_hash?: string;
    block_time?: number;
  };
  vin?: EsploraVin[];
  vout?: EsploraVout[];
}

export interface EsploraUtxo {
  txid: string;
  vout: number;
  value: number;
  status?: {
    confirmed?: boolean;
    block_height?: number;
    block_hash?: string;
    block_time?: number;
  };
}

export interface MempoolPricesResponse {
  time?: number;
  USD?: number;
  EUR?: number;
  GBP?: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

export interface BlockchainApiServiceOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  minHostSpacingMs?: number;
  onHealth?: (snapshot: BtcApiHealthSnapshot) => void;
  onError?: (provider: string, message: string) => void;
}

export class BlockchainApiError extends Error {
  readonly provider: 'blockstream' | 'mempool';
  readonly status: number | null;
  readonly isRateLimit: boolean;

  constructor(
    provider: 'blockstream' | 'mempool',
    message: string,
    status: number | null = null,
  ) {
    super(message);
    this.name = 'BlockchainApiError';
    this.provider = provider;
    this.status = status;
    this.isRateLimit = status === 429;
  }
}

export class BlockchainApiService {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly minHostSpacingMs: number;
  private readonly onHealth?: (snapshot: BtcApiHealthSnapshot) => void;
  private readonly onError?: (provider: string, message: string) => void;
  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private readonly lastHostCallMs = new Map<string, number>();

  constructor(options: BlockchainApiServiceOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.minHostSpacingMs = options.minHostSpacingMs ?? 220;
    this.onHealth = options.onHealth;
    this.onError = options.onError;
  }

  private getCached<T>(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAtMs) {
      this.cache.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  private setCached<T>(key: string, value: T, ttlMs: number): void {
    if (this.cache.size > 400) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(key, { value, expiresAtMs: Date.now() + ttlMs });
  }

  private async spaceOut(host: string): Promise<void> {
    if (this.minHostSpacingMs <= 0) return;
    const now = Date.now();
    const last = this.lastHostCallMs.get(host) ?? 0;
    const wait = this.minHostSpacingMs - (now - last);
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    this.lastHostCallMs.set(host, Date.now());
  }

  private async requestJson<T>(
    provider: 'blockstream' | 'mempool',
    baseUrl: string,
    path: string,
    ttlMs: number,
  ): Promise<{ data: T; fromCache: boolean; latencyMs: number }> {
    const cacheKey = `${provider}:${path}`;
    const cached = this.getCached<T>(cacheKey);
    if (cached !== undefined) {
      return { data: cached, fromCache: true, latencyMs: 0 };
    }

    await this.spaceOut(provider);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const started = Date.now();
    const url = `${baseUrl}${path}`;

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'NOVEXIA-BTC-Scanner/1.0',
        },
      });
      const latencyMs = Date.now() - started;

      if (!res.ok) {
        const msg =
          res.status === 429
            ? `${provider} HTTP 429: limite de requêtes atteinte.`
            : `${provider} HTTP ${res.status}: ${res.statusText || 'erreur API'}`;
        this.onError?.(provider, msg);
        throw new BlockchainApiError(provider, msg, res.status);
      }

      const data = (await res.json()) as T;
      this.setCached(cacheKey, data, ttlMs);
      return { data, fromCache: false, latencyMs };
    } catch (err) {
      if (err instanceof BlockchainApiError) throw err;
      const reason =
        err instanceof Error && err.name === 'AbortError'
          ? `${provider}: délai d’attente dépassé (${this.timeoutMs}ms).`
          : `${provider}: ${err instanceof Error ? err.message : 'erreur réseau inconnue.'}`;
      this.onError?.(provider, reason);
      throw new BlockchainApiError(provider, reason, null);
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestText(
    provider: 'blockstream' | 'mempool',
    baseUrl: string,
    path: string,
    ttlMs: number,
  ): Promise<{ data: string; fromCache: boolean; latencyMs: number }> {
    const cacheKey = `${provider}:txt:${path}`;
    const cached = this.getCached<string>(cacheKey);
    if (cached !== undefined) {
      return { data: cached, fromCache: true, latencyMs: 0 };
    }

    await this.spaceOut(provider);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const started = Date.now();
    const url = `${baseUrl}${path}`;

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'text/plain',
          'User-Agent': 'NOVEXIA-BTC-Scanner/1.0',
        },
      });
      const latencyMs = Date.now() - started;

      if (!res.ok) {
        const msg =
          res.status === 429
            ? `${provider} HTTP 429: limite de requêtes atteinte.`
            : `${provider} HTTP ${res.status}: ${res.statusText || 'erreur API'}`;
        this.onError?.(provider, msg);
        throw new BlockchainApiError(provider, msg, res.status);
      }

      const data = (await res.text()).trim();
      this.setCached(cacheKey, data, ttlMs);
      return { data, fromCache: false, latencyMs };
    } catch (err) {
      if (err instanceof BlockchainApiError) throw err;
      const reason =
        err instanceof Error && err.name === 'AbortError'
          ? `${provider}: délai d’attente dépassé (${this.timeoutMs}ms).`
          : `${provider}: ${err instanceof Error ? err.message : 'erreur réseau inconnue.'}`;
      this.onError?.(provider, reason);
      throw new BlockchainApiError(provider, reason, null);
    } finally {
      clearTimeout(timer);
    }
  }

  private assertValidAddress(address: string): string {
    const v = validateBitcoinAddress(address);
    if (!v.valid) {
      throw new Error(v.error ?? 'Adresse Bitcoin invalide.');
    }
    return v.normalized;
  }

  private assertValidTxid(txid: string): string {
    const clean = (txid ?? '').trim().toLowerCase();
    if (!isValidTxid(clean)) {
      throw new Error('Identifiant de transaction (TXID) invalide.');
    }
    return clean;
  }

  async getTipHeight(provider: 'blockstream' | 'mempool'): Promise<{ height: number; latencyMs: number }> {
    const base = provider === 'blockstream' ? BLOCKSTREAM_API_BASE : MEMPOOL_API_BASE;
    const res = await this.requestText(provider, base, '/blocks/tip/height', 15_000);
    const height = Number.parseInt(res.data, 10);
    if (!Number.isFinite(height) || height <= 0) {
      throw new BlockchainApiError(provider, `${provider}: hauteur de bloc invalide.`);
    }
    return { height, latencyMs: res.latencyMs };
  }

  async getTipHash(provider: 'blockstream' | 'mempool' = 'blockstream'): Promise<string> {
    const base = provider === 'blockstream' ? BLOCKSTREAM_API_BASE : MEMPOOL_API_BASE;
    const res = await this.requestText(provider, base, '/blocks/tip/hash', 15_000);
    if (!isValidTxid(res.data)) {
      throw new BlockchainApiError(provider, `${provider}: hash de bloc invalide.`);
    }
    return res.data;
  }

  async getBtcUsdPrice(): Promise<number | null> {
    try {
      const res = await this.requestJson<MempoolPricesResponse>(
        'mempool',
        MEMPOOL_API_BASE,
        '/v1/prices',
        60_000,
      );
      const usd = res.data?.USD;
      return typeof usd === 'number' && Number.isFinite(usd) && usd > 0 ? usd : null;
    } catch {
      return null;
    }
  }

  async getAddressInfo(
    provider: 'blockstream' | 'mempool',
    address: string,
  ): Promise<{ data: EsploraAddressResponse; fromCache: boolean }> {
    const safe = this.assertValidAddress(address);
    const base = provider === 'blockstream' ? BLOCKSTREAM_API_BASE : MEMPOOL_API_BASE;
    const res = await this.requestJson<EsploraAddressResponse>(
      provider,
      base,
      `/address/${encodeURIComponent(safe)}`,
      30_000,
    );
    return { data: res.data, fromCache: res.fromCache };
  }

  async getAddressUtxos(
    provider: 'blockstream' | 'mempool',
    address: string,
  ): Promise<{ data: EsploraUtxo[]; fromCache: boolean }> {
    const safe = this.assertValidAddress(address);
    const base = provider === 'blockstream' ? BLOCKSTREAM_API_BASE : MEMPOOL_API_BASE;
    const res = await this.requestJson<EsploraUtxo[]>(
      provider,
      base,
      `/address/${encodeURIComponent(safe)}/utxo`,
      30_000,
    );
    return { data: Array.isArray(res.data) ? res.data : [], fromCache: res.fromCache };
  }

  async getAddressTransactions(
    provider: 'blockstream' | 'mempool',
    address: string,
    maxPages = 4,
  ): Promise<{ txs: EsploraTx[]; truncated: boolean; fromCache: boolean }> {
    const safe = this.assertValidAddress(address);
    const base = provider === 'blockstream' ? BLOCKSTREAM_API_BASE : MEMPOOL_API_BASE;
    const seen = new Set<string>();
    const all: EsploraTx[] = [];
    let fromCache = true;
    let truncated = false;

    const first = await this.requestJson<EsploraTx[]>(
      provider,
      base,
      `/address/${encodeURIComponent(safe)}/txs`,
      30_000,
    );
    fromCache = fromCache && first.fromCache;
    const firstBatch = Array.isArray(first.data) ? first.data : [];
    for (const tx of firstBatch) {
      if (tx?.txid && !seen.has(tx.txid)) {
        seen.add(tx.txid);
        all.push(tx);
      }
    }

    let lastConfirmedTxid = [...firstBatch].reverse().find((t) => t.status?.confirmed)?.txid ?? null;
    let pagesFetched = 1;
    const safeMaxPages = Math.max(1, Math.min(10, Math.round(maxPages)));

    // Esplora returns 25 confirmed txs per chain page (and up to 50 mempool txs on page 1).
    let lastPageLen = firstBatch.filter((t) => t.status?.confirmed).length;
    while (lastConfirmedTxid && lastPageLen >= 25 && pagesFetched < safeMaxPages) {
      const next = await this.requestJson<EsploraTx[]>(
        provider,
        base,
        `/address/${encodeURIComponent(safe)}/txs/chain/${encodeURIComponent(lastConfirmedTxid)}`,
        60_000,
      );
      fromCache = fromCache && next.fromCache;
      const batch = Array.isArray(next.data) ? next.data : [];
      if (batch.length === 0) break;

      for (const tx of batch) {
        if (tx?.txid && !seen.has(tx.txid)) {
          seen.add(tx.txid);
          all.push(tx);
        }
      }
      pagesFetched += 1;
      lastPageLen = batch.length;
      lastConfirmedTxid = batch[batch.length - 1]?.txid ?? null;
    }

    if (lastConfirmedTxid && lastPageLen >= 25 && pagesFetched >= safeMaxPages) {
      truncated = true;
    }

    return { txs: all, truncated, fromCache };
  }

  async getTransaction(
    txid: string,
  ): Promise<{ tx: EsploraTx; provider: 'blockstream' | 'mempool'; fromCache: boolean }> {
    const safe = this.assertValidTxid(txid);
    try {
      const primary = await this.requestJson<EsploraTx>(
        'blockstream',
        BLOCKSTREAM_API_BASE,
        `/tx/${safe}`,
        300_000,
      );
      return { tx: primary.data, provider: 'blockstream', fromCache: primary.fromCache };
    } catch {
      const secondary = await this.requestJson<EsploraTx>(
        'mempool',
        MEMPOOL_API_BASE,
        `/tx/${safe}`,
        300_000,
      );
      return { tx: secondary.data, provider: 'mempool', fromCache: secondary.fromCache };
    }
  }

  async checkProviderHealth(provider: 'blockstream' | 'mempool'): Promise<BtcApiHealthSnapshot> {
    const checkedAtUtc = new Date().toISOString();
    const endpoint =
      provider === 'blockstream' ? `${BLOCKSTREAM_API_BASE}/blocks/tip/height` : `${MEMPOOL_API_BASE}/blocks/tip/height`;
    try {
      const tip = await this.getTipHeight(provider);
      const snap: BtcApiHealthSnapshot = {
        provider,
        endpoint,
        ok: true,
        latencyMs: tip.latencyMs,
        blockHeight: tip.height,
        checkedAtUtc,
        error: null,
      };
      this.onHealth?.(snap);
      return snap;
    } catch (err) {
      const snap: BtcApiHealthSnapshot = {
        provider,
        endpoint,
        ok: false,
        latencyMs: null,
        blockHeight: null,
        checkedAtUtc,
        error: err instanceof Error ? err.message : 'API indisponible.',
      };
      this.onHealth?.(snap);
      return snap;
    }
  }
}
