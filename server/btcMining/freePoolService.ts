import net from 'node:net';

export type FreePoolId = 'public-pool' | 'public-pool-pplns' | 'solo-ckpool';

export interface FreePoolDefinition {
  id: FreePoolId;
  name: string;
  mode: 'SOLO' | 'PPLNS';
  feeLabel: string;
  feePct: number;
  stratumUrl: string;
  stratumTlsUrl: string | null;
  host: string;
  port: number;
  websiteUrl: string;
  poolApiUrl: string;
  userApiTemplate: string;
  description: string;
  noAccountRequired: boolean;
}

export const FREE_PUBLIC_POOLS: FreePoolDefinition[] = [
  {
    id: 'public-pool',
    name: 'Public Pool (Solo)',
    mode: 'SOLO',
    feeLabel: '0% (Gratuit, open-source)',
    feePct: 0,
    stratumUrl: 'stratum+tcp://public-pool.io:3333',
    stratumTlsUrl: 'stratum+tls://public-pool.io:4333',
    host: 'public-pool.io',
    port: 3333,
    websiteUrl: 'https://web.public-pool.io',
    poolApiUrl: 'https://public-pool.io:40557/api/pool',
    userApiTemplate: 'https://public-pool.io:40557/api/client/{address}',
    description: 'Pool Bitcoin solo gratuit et open-source, sans compte requis (recommandé Bitaxe, NerdMiner, ASIC).',
    noAccountRequired: true,
  },
  {
    id: 'public-pool-pplns',
    name: 'Public Pool (PPLNS)',
    mode: 'PPLNS',
    feeLabel: '0% (Partage PPLNS)',
    feePct: 0,
    stratumUrl: 'stratum+tcp://public-pool.io:13333',
    stratumTlsUrl: null,
    host: 'public-pool.io',
    port: 13333,
    websiteUrl: 'https://web.public-pool.io',
    poolApiUrl: 'https://public-pool.io:40557/api/pool',
    userApiTemplate: 'https://public-pool.io:40557/api/client/{address}',
    description: 'Pool Bitcoin partagé (PPLNS) gratuit, sans inscription. Récompense répartie selon les shares.',
    noAccountRequired: true,
  },
  {
    id: 'solo-ckpool',
    name: 'Solo CKPool',
    mode: 'SOLO',
    feeLabel: '2% uniquement si bloc trouvé',
    feePct: 2,
    stratumUrl: 'stratum+tcp://stratum.ckpool.org:3333',
    stratumTlsUrl: null,
    host: 'stratum.ckpool.org',
    port: 3333,
    websiteUrl: 'https://solo.ckpool.org',
    poolApiUrl: 'https://solo.ckpool.org/pool/pool.status',
    userApiTemplate: 'https://solo.ckpool.org/users/{address}',
    description: 'Pool solo historique (Con Kolivas), sans compte, routage Stratum mondial automatique.',
    noAccountRequired: true,
  },
];

export interface FreePoolUserStats {
  activeWorkers: number;
  hashrateLabel: string;
  acceptedShares: string | null;
  bestDifficulty: string | null;
  lastShareUtc: string | null;
  workers: Array<{ name: string; hashrateLabel: string }>;
  note: string;
}

export interface FreePoolSnapshot {
  pool: FreePoolDefinition;
  online: boolean;
  stratumReachable: boolean;
  stratumLatencyMs: number | null;
  stratumError: string | null;
  poolHashrateLabel: string | null;
  poolHashrateHps: number | null;
  totalMinersOrUsers: number | null;
  totalWorkers: number | null;
  blockHeight: number | null;
  acceptedSharesGlobal: string | null;
  rejectedSharesGlobal: string | null;
  bestShareGlobal: string | null;
  latestBlock: {
    height: number;
    hash: string;
    createdAtUtc: string;
    explorerUrl: string;
  } | null;
  userStats: FreePoolUserStats | null;
  sourceUrl: string;
  error: string | null;
  checkedAtUtc: string;
}

export function getFreePoolById(id: string | null | undefined): FreePoolDefinition | null {
  if (!id) return null;
  return FREE_PUBLIC_POOLS.find((p) => p.id === id) ?? null;
}

export function formatHashrateHps(hps: number): string {
  if (!Number.isFinite(hps) || hps <= 0) return '0 H/s';
  const units = ['H/s', 'KH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s', 'EH/s'];
  let idx = 0;
  let val = hps;
  while (val >= 1000 && idx < units.length - 1) {
    val /= 1000;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

/**
 * Parses Solo CKPool's multi-JSON-object status response (`{...}{...}{...}`).
 */
export function parseCkPoolStatus(raw: string): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  let depth = 0;
  let start = -1;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        const chunk = raw.slice(start, i + 1);
        try {
          const obj = JSON.parse(chunk) as Record<string, unknown>;
          Object.assign(merged, obj);
        } catch {
          // Ignore malformed slice
        }
        start = -1;
      }
    }
  }
  return merged;
}

export function probeTcpEndpoint(
  host: string,
  port: number,
  timeoutMs = 4000,
): Promise<{ ok: boolean; latencyMs: number; error: string | null }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean, error: string | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, latencyMs: Date.now() - started, error });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true, null));
    socket.once('timeout', () => finish(false, `Délai dépassé (${timeoutMs}ms)`));
    socket.once('error', (err) => finish(false, err.message || 'Connexion refusée'));
    try {
      socket.connect(port, host);
    } catch (err) {
      finish(false, err instanceof Error ? err.message : 'Erreur TCP');
    }
  });
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 6000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { Accept: 'application/json, text/plain;q=0.9' },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPublicPoolUserStats(
  pool: FreePoolDefinition,
  address: string,
): Promise<FreePoolUserStats> {
  try {
    const url = pool.userApiTemplate.replace('{address}', encodeURIComponent(address));
    const res = await fetchJsonWithTimeout(url, 6000);
    if (!res.ok) {
      return {
        activeWorkers: 0,
        hashrateLabel: '0 H/s',
        acceptedShares: null,
        bestDifficulty: null,
        lastShareUtc: null,
        workers: [],
        note: 'Aucun worker détecté sur ce pool pour cette adresse Bitcoin.',
      };
    }
    const text = await res.text();
    if (!text.trim()) {
      return {
        activeWorkers: 0,
        hashrateLabel: '0 H/s',
        acceptedShares: null,
        bestDifficulty: null,
        lastShareUtc: null,
        workers: [],
        note: 'Aucun worker actif pour cette adresse (connectez un ASIC/Bitaxe vers le serveur Stratum).',
      };
    }
    const data = JSON.parse(text) as Record<string, unknown>;

    if (pool.id === 'solo-ckpool') {
      const workersArr = Array.isArray(data.worker) ? (data.worker as Array<Record<string, unknown>>) : [];
      const lastShare = typeof data.lastshare === 'number' && data.lastshare > 0
        ? new Date(data.lastshare * 1000).toISOString()
        : null;
      return {
        activeWorkers: typeof data.workers === 'number' ? data.workers : workersArr.length,
        hashrateLabel: String(data.hashrate5m ?? data.hashrate1m ?? '0 H/s'),
        acceptedShares: data.shares !== undefined ? String(data.shares) : null,
        bestDifficulty: data.bestever !== undefined ? String(data.bestever) : data.bestshare !== undefined ? String(data.bestshare) : null,
        lastShareUtc: lastShare,
        workers: workersArr.slice(0, 10).map((w) => ({
          name: String(w.workername ?? 'worker'),
          hashrateLabel: String(w.hashrate5m ?? w.hashrate1m ?? '0 H/s'),
        })),
        note: 'Données réelles retournées par solo.ckpool.org.',
      };
    }

    // public-pool.io (Solo & PPLNS)
    const acct = (data.accounting && typeof data.accounting === 'object')
      ? (data.accounting as Record<string, unknown>)
      : {};
    const workersCount = typeof data.workersCount === 'number' ? data.workersCount : 0;
    const hr = typeof acct.hashRateLast10Minutes === 'number' ? acct.hashRateLast10Minutes : 0;
    const best = data.bestDifficulty ?? acct.bestSubmissionDifficulty ?? null;
    const latestAt = typeof acct.latestShareAt === 'string' ? acct.latestShareAt : null;
    const rawWorkers = Array.isArray(data.workers) ? (data.workers as Array<Record<string, unknown>>) : [];

    return {
      activeWorkers: workersCount,
      hashrateLabel: formatHashrateHps(hr),
      acceptedShares: acct.totalAcceptedShares !== undefined ? String(acct.totalAcceptedShares) : null,
      bestDifficulty: best !== null ? String(best) : null,
      lastShareUtc: latestAt,
      workers: rawWorkers.slice(0, 10).map((w) => ({
        name: String(w.name ?? w.sessionId ?? 'worker'),
        hashrateLabel: formatHashrateHps(Number(w.hashRate ?? 0)),
      })),
      note: workersCount > 0
        ? 'Worker(s) actif(s) détecté(s) sur public-pool.io.'
        : 'Aucun worker actif actuellement pour cette adresse sur public-pool.io.',
    };
  } catch {
    return {
      activeWorkers: 0,
      hashrateLabel: '0 H/s',
      acceptedShares: null,
      bestDifficulty: null,
      lastShareUtc: null,
      workers: [],
      note: 'Aucun worker trouvé ou API client momentanément indisponible.',
    };
  }
}

export async function fetchFreePoolSnapshot(
  poolId: FreePoolId,
  adminBtcAddress?: string | null,
): Promise<FreePoolSnapshot> {
  const pool = getFreePoolById(poolId) ?? FREE_PUBLIC_POOLS[0];
  const checkedAtUtc = new Date().toISOString();

  const [tcpRes, apiRes, userRes] = await Promise.allSettled([
    probeTcpEndpoint(pool.host, pool.port, 4000),
    fetchJsonWithTimeout(pool.poolApiUrl, 6000),
    adminBtcAddress ? fetchPublicPoolUserStats(pool, adminBtcAddress) : Promise.resolve(null),
  ]);

  const tcp = tcpRes.status === 'fulfilled'
    ? tcpRes.value
    : { ok: false, latencyMs: 0, error: 'Échec sonde TCP' };

  const userStats = userRes.status === 'fulfilled' ? userRes.value : null;

  let online = false;
  let error: string | null = null;
  let poolHashrateLabel: string | null = null;
  let poolHashrateHps: number | null = null;
  let totalMinersOrUsers: number | null = null;
  let totalWorkers: number | null = null;
  let blockHeight: number | null = null;
  let acceptedSharesGlobal: string | null = null;
  let rejectedSharesGlobal: string | null = null;
  let bestShareGlobal: string | null = null;
  let latestBlock: FreePoolSnapshot['latestBlock'] = null;

  if (apiRes.status === 'fulfilled' && apiRes.value.ok) {
    try {
      const raw = await apiRes.value.text();
      if (pool.id === 'solo-ckpool') {
        const parsed = parseCkPoolStatus(raw);
        online = true;
        poolHashrateLabel = typeof parsed.hashrate1m === 'string' ? `${parsed.hashrate1m}H/s` : null;
        totalMinersOrUsers = typeof parsed.Users === 'number' ? parsed.Users : null;
        totalWorkers = typeof parsed.Workers === 'number' ? parsed.Workers : null;
        acceptedSharesGlobal = parsed.accepted !== undefined ? String(parsed.accepted) : null;
        rejectedSharesGlobal = parsed.rejected !== undefined ? String(parsed.rejected) : null;
        bestShareGlobal = parsed.bestshare !== undefined ? String(parsed.bestshare) : null;
      } else {
        const parsed = JSON.parse(raw) as {
          totalHashRate?: number;
          blockHeight?: number;
          totalMiners?: number;
          blocksFound?: Array<{
            createdAt?: string;
            height?: number;
            blockHash?: string;
          }>;
        };
        online = true;
        poolHashrateHps = typeof parsed.totalHashRate === 'number' ? parsed.totalHashRate : null;
        poolHashrateLabel = poolHashrateHps !== null ? formatHashrateHps(poolHashrateHps) : null;
        totalMinersOrUsers = typeof parsed.totalMiners === 'number' ? parsed.totalMiners : null;
        totalWorkers = totalMinersOrUsers;
        blockHeight = typeof parsed.blockHeight === 'number' ? parsed.blockHeight : null;
        const firstBlock = Array.isArray(parsed.blocksFound) ? parsed.blocksFound[0] : undefined;
        if (firstBlock && typeof firstBlock.height === 'number' && typeof firstBlock.blockHash === 'string') {
          latestBlock = {
            height: firstBlock.height,
            hash: firstBlock.blockHash,
            createdAtUtc: typeof firstBlock.createdAt === 'string' ? firstBlock.createdAt : checkedAtUtc,
            explorerUrl: `https://blockstream.info/block/${encodeURIComponent(firstBlock.blockHash)}`,
          };
        }
      }
    } catch (err) {
      error = err instanceof Error ? err.message : 'Réponse pool invalide';
    }
  } else {
    error = apiRes.status === 'rejected'
      ? (apiRes.reason instanceof Error ? apiRes.reason.message : 'API pool inaccessible')
      : `HTTP ${apiRes.value.status}`;
  }

  return {
    pool,
    online,
    stratumReachable: tcp.ok,
    stratumLatencyMs: tcp.ok ? tcp.latencyMs : null,
    stratumError: tcp.error,
    poolHashrateLabel,
    poolHashrateHps,
    totalMinersOrUsers,
    totalWorkers,
    blockHeight,
    acceptedSharesGlobal,
    rejectedSharesGlobal,
    bestShareGlobal,
    latestBlock,
    userStats,
    sourceUrl: pool.poolApiUrl,
    error,
    checkedAtUtc,
  };
}
