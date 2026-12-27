export type BtcPriceStatus = 'LIVE' | 'DATA_DELAYED' | 'DATA_UNAVAILABLE';

export interface BtcPriceSnapshot {
  status: BtcPriceStatus;
  source: string | null;
  usd: number | null;
  eur: number | null;
  gbp: number | null;
  updatedAtUtc: string | null;
  fetchedAtUtc: string;
  ageSeconds: number | null;
  note: string;
}

const LIVE_MAX_AGE_SECONDS = 180; // 3 minutes threshold for LIVE vs DATA DELAYED
const REQUEST_TIMEOUT_MS = 5000;

// In-memory short-lived fetch guard ONLY (never hides staleness — always computes real ageSeconds!)
let lastGoodSnapshot: BtcPriceSnapshot | null = null;
let lastFetchAttemptMs = 0;

async function fetchWithTimeout(url: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'CRYPTOSCAN-IA/2.0',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

export function classifyPriceFreshness(updatedAtMs: number | null, nowMs = Date.now()): {
  status: BtcPriceStatus;
  ageSeconds: number | null;
} {
  if (updatedAtMs === null || !Number.isFinite(updatedAtMs) || updatedAtMs <= 0) {
    return { status: 'DATA_DELAYED', ageSeconds: null };
  }
  const ageSeconds = Math.max(0, Math.round((nowMs - updatedAtMs) / 1000));
  return {
    status: ageSeconds <= LIVE_MAX_AGE_SECONDS ? 'LIVE' : 'DATA_DELAYED',
    ageSeconds,
  };
}

async function tryCoinGecko(nowMs: number): Promise<BtcPriceSnapshot | null> {
  try {
    const res = await fetchWithTimeout(
      'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd,eur,gbp&include_last_updated_at=true',
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      bitcoin?: { usd?: number; eur?: number; gbp?: number; last_updated_at?: number };
    };
    const btc = json.bitcoin;
    if (!btc || typeof btc.usd !== 'number' || !Number.isFinite(btc.usd) || btc.usd <= 0) {
      return null;
    }
    const updatedAtMs =
      typeof btc.last_updated_at === 'number' && btc.last_updated_at > 0
        ? btc.last_updated_at * 1000
        : nowMs;
    const freshness = classifyPriceFreshness(updatedAtMs, nowMs);
    return {
      status: freshness.status,
      source: 'CoinGecko API',
      usd: btc.usd,
      eur: typeof btc.eur === 'number' && btc.eur > 0 ? btc.eur : null,
      gbp: typeof btc.gbp === 'number' && btc.gbp > 0 ? btc.gbp : null,
      updatedAtUtc: new Date(updatedAtMs).toISOString(),
      fetchedAtUtc: new Date(nowMs).toISOString(),
      ageSeconds: freshness.ageSeconds,
      note:
        freshness.status === 'LIVE'
          ? 'Cours BTC actualisé en direct.'
          : `Données retardées (${freshness.ageSeconds ?? '?'}s).`,
    };
  } catch {
    return null;
  }
}

async function tryCoinbaseSpot(nowMs: number): Promise<BtcPriceSnapshot | null> {
  try {
    const [usdRes, eurRes, gbpRes] = await Promise.allSettled([
      fetchWithTimeout('https://api.coinbase.com/v2/prices/BTC-USD/spot'),
      fetchWithTimeout('https://api.coinbase.com/v2/prices/BTC-EUR/spot'),
      fetchWithTimeout('https://api.coinbase.com/v2/prices/BTC-GBP/spot'),
    ]);
    const parseAmount = async (r: PromiseSettledResult<Response>): Promise<number | null> => {
      if (r.status !== 'fulfilled' || !r.value.ok) return null;
      const body = (await r.value.json()) as { data?: { amount?: string } };
      const n = Number(body.data?.amount);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const [usd, eur, gbp] = await Promise.all([
      parseAmount(usdRes),
      parseAmount(eurRes),
      parseAmount(gbpRes),
    ]);
    if (usd === null) return null;
    return {
      status: 'LIVE',
      source: 'Coinbase Spot API',
      usd,
      eur,
      gbp,
      updatedAtUtc: new Date(nowMs).toISOString(),
      fetchedAtUtc: new Date(nowMs).toISOString(),
      ageSeconds: 0,
      note: 'Cours spot BTC actualisé en direct (Coinbase).',
    };
  } catch {
    return null;
  }
}

async function tryMempoolPrices(nowMs: number): Promise<BtcPriceSnapshot | null> {
  try {
    const res = await fetchWithTimeout('https://mempool.space/api/v1/prices');
    if (!res.ok) return null;
    const json = (await res.json()) as {
      time?: number;
      USD?: number;
      EUR?: number;
      GBP?: number;
    };
    if (typeof json.USD !== 'number' || !Number.isFinite(json.USD) || json.USD <= 0) {
      return null;
    }
    const updatedAtMs =
      typeof json.time === 'number' && json.time > 0 ? json.time * 1000 : nowMs;
    const freshness = classifyPriceFreshness(updatedAtMs, nowMs);
    return {
      status: freshness.status,
      source: 'Mempool.space API',
      usd: json.USD,
      eur: typeof json.EUR === 'number' && json.EUR > 0 ? json.EUR : null,
      gbp: typeof json.GBP === 'number' && json.GBP > 0 ? json.GBP : null,
      updatedAtUtc: new Date(updatedAtMs).toISOString(),
      fetchedAtUtc: new Date(nowMs).toISOString(),
      ageSeconds: freshness.ageSeconds,
      note:
        freshness.status === 'LIVE'
          ? 'Cours BTC actualisé (Mempool.space).'
          : `Données retardées (${freshness.ageSeconds ?? '?'}s) sur Mempool.space.`,
    };
  } catch {
    return null;
  }
}

/**
 * Fetches a fresh, verified BTC spot price from public APIs (CoinGecko -> Coinbase -> Mempool).
 * NEVER silently serves an old cached price as LIVE: if stale, explicitly marks DATA_DELAYED;
 * if all providers fail, returns DATA_UNAVAILABLE with null prices.
 */
export async function fetchLiveBtcPriceSnapshot(force = false): Promise<BtcPriceSnapshot> {
  const nowMs = Date.now();
  // Short 15s burst protection to respect free public APIs while keeping prices fresh
  if (!force && lastGoodSnapshot && nowMs - lastFetchAttemptMs < 15_000) {
    const updatedMs = lastGoodSnapshot.updatedAtUtc
      ? Date.parse(lastGoodSnapshot.updatedAtUtc)
      : null;
    const f = classifyPriceFreshness(updatedMs, nowMs);
    return { ...lastGoodSnapshot, status: f.status, ageSeconds: f.ageSeconds };
  }
  lastFetchAttemptMs = nowMs;

  // Query CoinGecko and Coinbase in parallel, prefer fresher LIVE source
  const [cgRes, cbRes] = await Promise.allSettled([
    tryCoinGecko(nowMs),
    tryCoinbaseSpot(nowMs),
  ]);
  const cg = cgRes.status === 'fulfilled' ? cgRes.value : null;
  const cb = cbRes.status === 'fulfilled' ? cbRes.value : null;

  let chosen: BtcPriceSnapshot | null = null;
  if (cg && cg.status === 'LIVE') {
    chosen = cg;
  } else if (cb) {
    chosen = cb;
  } else if (cg) {
    chosen = cg;
  } else {
    chosen = await tryMempoolPrices(nowMs);
  }

  if (chosen) {
    lastGoodSnapshot = chosen;
    return chosen;
  }

  // All live providers failed — NEVER pretend an old price is LIVE!
  if (lastGoodSnapshot && lastGoodSnapshot.usd !== null) {
    const updatedMs = lastGoodSnapshot.updatedAtUtc
      ? Date.parse(lastGoodSnapshot.updatedAtUtc)
      : null;
    const ageSeconds =
      updatedMs && Number.isFinite(updatedMs)
        ? Math.max(0, Math.round((nowMs - updatedMs) / 1000))
        : null;
    return {
      ...lastGoodSnapshot,
      status: 'DATA_DELAYED',
      fetchedAtUtc: new Date(nowMs).toISOString(),
      ageSeconds,
      note: 'APIs publiques momentanément injoignables — dernier cours connu affiché comme DATA DELAYED.',
    };
  }

  return {
    status: 'DATA_UNAVAILABLE',
    source: null,
    usd: null,
    eur: null,
    gbp: null,
    updatedAtUtc: null,
    fetchedAtUtc: new Date(nowMs).toISOString(),
    ageSeconds: null,
    note: 'DATA UNAVAILABLE — aucune API publique de prix BTC ne répond actuellement.',
  };
}
