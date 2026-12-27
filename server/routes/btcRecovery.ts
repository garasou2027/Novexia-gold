import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type {
  BtcPublicStatusDto,
  BtcScanResult,
  BtcScanStepLog,
  DormancyPeriodYears,
} from '../../src/btcRecovery/types.ts';
import {
  AddressAnalyzer,
  parseDormancyPeriodYears,
  TransactionAnalyzer,
  UTXOAnalyzer,
} from '../btcRecovery/analyzers.ts';
import {
  BLOCKSTREAM_API_BASE,
  BlockchainApiService,
  MEMPOOL_API_BASE,
  type EsploraAddressResponse,
  type EsploraTx,
  type EsploraUtxo,
} from '../btcRecovery/blockchainApiService.ts';
import { btcConfigStore, type BtcConfigStore } from '../btcRecovery/btcConfigStore.ts';
import { isValidTxid, validateBitcoinAddress } from '../btcRecovery/btcValidator.ts';
import { explainBitcoinAnalysisWithGemini } from '../btcRecovery/geminiBlockchainAssistant.ts';
import {
  extractAuthContext,
  getReqAuth,
  requireActivePremium,
  requireAdmin,
} from '../saas/authMiddleware.ts';
import { saasStore } from '../saas/store.ts';

interface RateBucket {
  timestamps: number[];
}

function createRateLimiter(getLimitPerMin: () => number) {
  const buckets = new Map<string, RateBucket>();
  return (key: string): { allowed: boolean; retryAfterSec: number } => {
    const now = Date.now();
    const limit = Math.max(2, getLimitPerMin());
    const windowMs = 60_000;
    const bucket = buckets.get(key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((t) => now - t < windowMs);
    if (bucket.timestamps.length >= limit) {
      const oldest = bucket.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
      buckets.set(key, bucket);
      return { allowed: false, retryAfterSec };
    }
    bucket.timestamps.push(now);
    buckets.set(key, bucket);
    if (buckets.size > 500) {
      const firstKey = buckets.keys().next().value;
      if (firstKey) buckets.delete(firstKey);
    }
    return { allowed: true, retryAfterSec: 0 };
  };
}

function getClientKey(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === 'string'
      ? forwarded.split(',')[0]
      : req.ip;
  return (rawIp ?? 'unknown').trim();
}

export async function runBitcoinAddressScan(params: {
  address: string;
  referenceYears: DormancyPeriodYears;
  api: BlockchainApiService;
  store: BtcConfigStore;
  maxPaginationPages: number;
  onStep?: (log: BtcScanStepLog) => void;
}): Promise<BtcScanResult> {
  const steps: BtcScanStepLog[] = [];
  const emit = (
    step: string,
    stage: string,
    message: string,
    progress: number,
    status: BtcScanStepLog['status'],
  ) => {
    const log: BtcScanStepLog = {
      step,
      stage,
      message,
      progress,
      status,
      timestampUtc: new Date().toISOString(),
    };
    steps.push(log);
    params.onStep?.(log);
  };

  const validation = validateBitcoinAddress(params.address);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Adresse Bitcoin invalide.');
  }
  const address = validation.normalized;
  const errors: string[] = [];

  // [01] Validation
  emit('[01]', 'validation', `Adresse valide (${validation.addressType}) : ${address}`, 10, 'ok');

  // [02] Primary Blockchain Connection (Blockstream) + tip
  emit('[02]', 'connect', 'Connexion à la blockchain Bitcoin (Blockstream + Mempool)...', 18, 'running');
  let blockstreamOk = false;
  let mempoolOk = false;
  let blockstreamHeight: number | null = null;
  let mempoolHeight: number | null = null;
  let tipHash: string | null = null;

  const [bsTipRes, mpTipRes, priceRes] = await Promise.allSettled([
    params.api.getTipHeight('blockstream'),
    params.api.getTipHeight('mempool'),
    params.api.getBtcUsdPrice(),
  ]);

  if (bsTipRes.status === 'fulfilled') {
    blockstreamOk = true;
    blockstreamHeight = bsTipRes.value.height;
    params.store.recordApiHealth({
      provider: 'blockstream',
      endpoint: `${BLOCKSTREAM_API_BASE}/blocks/tip/height`,
      ok: true,
      latencyMs: bsTipRes.value.latencyMs,
      blockHeight: bsTipRes.value.height,
      checkedAtUtc: new Date().toISOString(),
      error: null,
    });
    try {
      tipHash = await params.api.getTipHash('blockstream');
    } catch {
      tipHash = null;
    }
  } else {
    const msg = bsTipRes.reason instanceof Error ? bsTipRes.reason.message : 'Blockstream inaccessible.';
    errors.push(msg);
    params.store.recordApiHealth({
      provider: 'blockstream',
      endpoint: `${BLOCKSTREAM_API_BASE}/blocks/tip/height`,
      ok: false,
      latencyMs: null,
      blockHeight: null,
      checkedAtUtc: new Date().toISOString(),
      error: msg,
    });
  }

  if (mpTipRes.status === 'fulfilled') {
    mempoolOk = true;
    mempoolHeight = mpTipRes.value.height;
    params.store.recordApiHealth({
      provider: 'mempool',
      endpoint: `${MEMPOOL_API_BASE}/blocks/tip/height`,
      ok: true,
      latencyMs: mpTipRes.value.latencyMs,
      blockHeight: mpTipRes.value.height,
      checkedAtUtc: new Date().toISOString(),
      error: null,
    });
  } else {
    const msg = mpTipRes.reason instanceof Error ? mpTipRes.reason.message : 'Mempool.space inaccessible.';
    errors.push(msg);
    params.store.recordApiHealth({
      provider: 'mempool',
      endpoint: `${MEMPOOL_API_BASE}/blocks/tip/height`,
      ok: false,
      latencyMs: null,
      blockHeight: null,
      checkedAtUtc: new Date().toISOString(),
      error: msg,
    });
  }

  const usdPrice = priceRes.status === 'fulfilled' ? priceRes.value : null;

  if (!blockstreamOk && !mempoolOk) {
    emit('[02]', 'connect', 'API CONNECTION ERROR — Blockstream et Mempool inaccessibles.', 25, 'error');
    throw new Error('API CONNECTION ERROR: Aucun nœud API Bitcoin public ne répond actuellement.');
  }

  emit(
    '[02]',
    'connect',
    `Connecté — Bloc #${blockstreamHeight ?? mempoolHeight}${usdPrice ? ` · BTC/USD $${usdPrice.toLocaleString('en-US')}` : ''}`,
    25,
    blockstreamOk && mempoolOk ? 'ok' : 'warn',
  );

  // [03] Address balances & stats
  emit('[03]', 'balance', 'Interrogation des soldes et compteurs on-chain...', 35, 'running');
  let blockstreamInfo: EsploraAddressResponse | null = null;
  let mempoolInfo: EsploraAddressResponse | null = null;
  let fromCache = true;

  const [bsInfoRes, mpInfoRes] = await Promise.allSettled([
    params.api.getAddressInfo('blockstream', address),
    params.api.getAddressInfo('mempool', address),
  ]);

  if (bsInfoRes.status === 'fulfilled') {
    blockstreamInfo = bsInfoRes.value.data;
    blockstreamOk = true;
    fromCache = fromCache && bsInfoRes.value.fromCache;
  } else {
    blockstreamOk = false;
    errors.push(bsInfoRes.reason instanceof Error ? bsInfoRes.reason.message : 'Erreur lecture adresse Blockstream.');
  }

  if (mpInfoRes.status === 'fulfilled') {
    mempoolInfo = mpInfoRes.value.data;
    mempoolOk = true;
    fromCache = fromCache && mpInfoRes.value.fromCache;
  } else {
    mempoolOk = false;
    errors.push(mpInfoRes.reason instanceof Error ? mpInfoRes.reason.message : 'Erreur lecture adresse Mempool.');
  }

  const primaryInfo = blockstreamInfo ?? mempoolInfo;
  if (!primaryInfo) {
    emit('[03]', 'balance', 'API CONNECTION ERROR — Impossible de récupérer le solde de cette adresse.', 45, 'error');
    throw new Error('API CONNECTION ERROR: Données d’adresse indisponibles sur Blockstream et Mempool.');
  }

  const primaryProvider: 'blockstream' | 'mempool' = blockstreamInfo ? 'blockstream' : 'mempool';
  const fallbackProvider: 'blockstream' | 'mempool' = primaryProvider === 'blockstream' ? 'mempool' : 'blockstream';
  emit(
    '[03]',
    'balance',
    `Compteurs récupérés via ${primaryProvider} (${primaryInfo.chain_stats.tx_count} tx confirmées, ${primaryInfo.mempool_stats.tx_count} mempool).`,
    45,
    'ok',
  );

  // [04] Transactions history
  emit('[04]', 'txs', 'Analyse des transactions (pagination chaîne réelle)...', 55, 'running');
  let txs: EsploraTx[] = [];
  let paginationTruncated = false;
  try {
    const txRes = await params.api.getAddressTransactions(
      primaryProvider,
      address,
      params.maxPaginationPages,
    );
    txs = txRes.txs;
    paginationTruncated = txRes.truncated;
    fromCache = fromCache && txRes.fromCache;
  } catch (primaryErr) {
    errors.push(primaryErr instanceof Error ? primaryErr.message : 'Erreur transactions source primaire.');
    try {
      const txRes = await params.api.getAddressTransactions(
        fallbackProvider,
        address,
        params.maxPaginationPages,
      );
      txs = txRes.txs;
      paginationTruncated = txRes.truncated;
      fromCache = fromCache && txRes.fromCache;
    } catch (secondaryErr) {
      errors.push(secondaryErr instanceof Error ? secondaryErr.message : 'Erreur transactions source secondaire.');
    }
  }

  const txSummaries = TransactionAnalyzer.summarize(address, txs);
  emit(
    '[04]',
    'txs',
    `${txSummaries.length} transaction(s) analysée(s)${paginationTruncated ? ' (pagination plafonnée)' : ''}.`,
    65,
    txSummaries.length === 0 && primaryInfo.chain_stats.tx_count > 0 ? 'warn' : 'ok',
  );

  // [05] UTXO scan
  emit('[05]', 'utxo', 'Analyse des sorties non dépensées (UTXO)...', 72, 'running');
  let rawUtxos: EsploraUtxo[] = [];
  let utxoUnavailable = false;
  try {
    const utxoRes = await params.api.getAddressUtxos(primaryProvider, address);
    rawUtxos = utxoRes.data;
    fromCache = fromCache && utxoRes.fromCache;
  } catch (primaryErr) {
    errors.push(primaryErr instanceof Error ? primaryErr.message : 'Erreur UTXO source primaire.');
    try {
      const utxoRes = await params.api.getAddressUtxos(fallbackProvider, address);
      rawUtxos = utxoRes.data;
      fromCache = fromCache && utxoRes.fromCache;
    } catch (secondaryErr) {
      utxoUnavailable = true;
      errors.push(secondaryErr instanceof Error ? secondaryErr.message : 'Erreur UTXO source secondaire.');
    }
  }

  const utxoSummary = UTXOAnalyzer.summarize(rawUtxos);
  emit(
    '[05]',
    'utxo',
    utxoUnavailable
      ? 'Liste UTXO indisponible (limite API pour cette adresse très chargée).'
      : `${utxoSummary.count} UTXO détecté(s)${utxoSummary.dustCount > 0 ? ` (${utxoSummary.dustCount} dust ≤ 546 sats)` : ''}.`,
    80,
    utxoUnavailable ? 'warn' : 'ok',
  );

  // [06] Dormancy detection
  const analysis = AddressAnalyzer.buildAnalysis({
    address,
    addressType: validation.addressType,
    info: primaryInfo,
    txSummaries,
    utxoSummary,
    usdPrice,
    referenceYears: params.referenceYears,
  });

  emit(
    '[06]',
    'dormancy',
    `Statut dormance (${params.referenceYears} ans) : ${analysis.classification} — ${analysis.dormancyLabel}.`,
    88,
    'ok',
  );

  // [07] Cross-check verification
  const crossCheck = AddressAnalyzer.buildCrossCheck({
    blockstreamOk: Boolean(blockstreamInfo),
    mempoolOk: Boolean(mempoolInfo),
    blockstreamHeight,
    mempoolHeight,
    blockstreamInfo,
    mempoolInfo,
    tipHash,
    errors,
  });

  emit(
    '[07]',
    'crosscheck',
    `Vérification croisée : ${crossCheck.verification} (${crossCheck.sourcesUsed.join(' + ') || 'aucune'}).`,
    95,
    crossCheck.verification === 'Verified' ? 'ok' : crossCheck.verification === 'Partial' ? 'warn' : 'error',
  );

  // [08] Done
  emit(
    '[08]',
    'done',
    `Analyse terminée — Solde confirmé : ${analysis.confirmedBalanceBtc} BTC${analysis.usdValue !== null ? ` ($${analysis.usdValue.toLocaleString('en-US')})` : ''}.`,
    100,
    'ok',
  );

  params.store.recordScan();

  return {
    scanId: crypto.randomUUID(),
    scannedAtUtc: new Date().toISOString(),
    analysis,
    transactions: txSummaries,
    fetchedTxCount: txSummaries.length,
    paginationTruncated,
    utxos: utxoSummary.items,
    crossCheck,
    steps,
    explorerAddressUrl: `https://blockstream.info/address/${encodeURIComponent(address)}`,
    explorerSecondaryUrl: `https://mempool.space/address/${encodeURIComponent(address)}`,
    fromCache,
  };
}

export interface CreateBtcRecoveryRouterOptions {
  api?: BlockchainApiService;
  store?: BtcConfigStore;
}

export function createBtcRecoveryRouter(options: CreateBtcRecoveryRouterOptions = {}): Router {
  const router = Router();
  const store = options.store ?? btcConfigStore;
  const api =
    options.api ??
    new BlockchainApiService({
      onHealth: (snap) => store.recordApiHealth(snap),
      onError: (provider, msg) => store.recordApiError(provider, msg),
    });

  const checkRateLimit = createRateLimiter(() => store.getConfig().rateLimitPerMinute);

  const ensureScannerAllowed = (req: Request, res: Response): boolean => {
    const auth = getReqAuth(req);
    const isAdmin = auth?.user.role === 'ADMIN';
    const cfg = store.getConfig();
    if (!cfg.moduleEnabled) {
      res.status(503).json({
        error: 'MODULE_DISABLED',
        message: 'Le module BTC AI SCANNER est temporairement désactivé par l’administrateur.',
      });
      return false;
    }
    if (!cfg.scannerEnabled) {
      res.status(503).json({
        error: 'SCANNER_DISABLED',
        message: 'Le scanner blockchain BTC est actuellement désactivé par l’administrateur.',
      });
      return false;
    }
    if (!isAdmin && !cfg.clientAccessEnabled) {
      res.status(403).json({
        error: 'CLIENT_ACCESS_DISABLED',
        message: 'L’accès client au BTC AI SCANNER est désactivé par l’administrateur.',
      });
      return false;
    }
    const rl = checkRateLimit(getClientKey(req));
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      res.status(429).json({
        error: 'RATE_LIMITED',
        retryAfterSec: rl.retryAfterSec,
        message: `Limite de requêtes atteinte. Réessayez dans ${rl.retryAfterSec}s.`,
      });
      return false;
    }
    return true;
  };

  // Session-aware status endpoint (never leaks sensitive data; computes real access server-side)
  router.get('/status', (req, res) => {
    const cfg = store.getConfig();
    const stats = store.getStats();
    const auth = extractAuthContext(req);
    const isAdmin = auth?.user.role === 'ADMIN';
    const hasCommercialAccess =
      Boolean(auth) &&
      (isAdmin || !saasStore.isPaymentsEnabled() || Boolean(auth?.subscription.isPremiumActive));
    const allowed =
      hasCommercialAccess &&
      cfg.moduleEnabled &&
      cfg.scannerEnabled &&
      (isAdmin || cfg.clientAccessEnabled);

    const dto: BtcPublicStatusDto & { allowed: boolean; isAdmin: boolean } = {
      moduleEnabled: cfg.moduleEnabled,
      scannerEnabled: cfg.scannerEnabled,
      recoveryAssistantEnabled: cfg.recoveryAssistantEnabled,
      clientAccessEnabled: cfg.clientAccessEnabled,
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY ?? '').trim()),
      primaryApi: BLOCKSTREAM_API_BASE,
      secondaryApi: MEMPOOL_API_BASE,
      apiHealth: stats.apiHealth,
      allowed,
      isAdmin: Boolean(isAdmin),
    };
    res.json(dto);
  });

  // Live chain tip & BTC/USD price (server-side protected)
  router.get('/tip', requireActivePremium, async (req, res) => {
    if (!ensureScannerAllowed(req, res)) return;
    const [bs, mp, price] = await Promise.allSettled([
      api.getTipHeight('blockstream'),
      api.getTipHeight('mempool'),
      api.getBtcUsdPrice(),
    ]);
    const blockstreamHeight = bs.status === 'fulfilled' ? bs.value.height : null;
    const mempoolHeight = mp.status === 'fulfilled' ? mp.value.height : null;
    if (blockstreamHeight === null && mempoolHeight === null) {
      res.status(502).json({
        error: 'API_CONNECTION_ERROR',
        message: 'API CONNECTION ERROR: Blockstream et Mempool sont inaccessibles.',
      });
      return;
    }
    res.json({
      blockstreamHeight,
      mempoolHeight,
      usdPrice: price.status === 'fulfilled' ? price.value : null,
      checkedAtUtc: new Date().toISOString(),
    });
  });

  // SSE live scan endpoint (server-side protected)
  router.get('/scan/:address', requireActivePremium, async (req, res) => {
    if (!ensureScannerAllowed(req, res)) return;
    const rawAddr = String(req.params.address ?? '').trim();
    const validation = validateBitcoinAddress(rawAddr);
    if (!validation.valid) {
      res.status(400).json({
        error: 'INVALID_BTC_ADDRESS',
        message: validation.error ?? 'Adresse Bitcoin invalide.',
      });
      return;
    }
    const years = parseDormancyPeriodYears(req.query.years);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await runBitcoinAddressScan({
        address: validation.normalized,
        referenceYears: years,
        api,
        store,
        maxPaginationPages: store.getConfig().maxPaginationPages,
        onStep: (step) => sendEvent('step', step),
      });
      sendEvent('result', result);
    } catch (err) {
      sendEvent('error', {
        message:
          err instanceof Error
            ? err.message
            : 'API CONNECTION ERROR: Échec de l’analyse blockchain.',
      });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // JSON analyze endpoint (server-side protected)
  router.post('/analyze', requireActivePremium, async (req, res) => {
    if (!ensureScannerAllowed(req, res)) return;
    const rawAddr = String(req.body?.address ?? '').trim();
    const validation = validateBitcoinAddress(rawAddr);
    if (!validation.valid) {
      res.status(400).json({
        error: 'INVALID_BTC_ADDRESS',
        message: validation.error ?? 'Adresse Bitcoin invalide.',
      });
      return;
    }
    const years = parseDormancyPeriodYears(req.body?.referenceYears ?? req.body?.years);
    try {
      const result = await runBitcoinAddressScan({
        address: validation.normalized,
        referenceYears: years,
        api,
        store,
        maxPaginationPages: store.getConfig().maxPaginationPages,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: 'API_CONNECTION_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'API CONNECTION ERROR: Impossible de joindre les APIs Bitcoin.',
      });
    }
  });

  // Single transaction lookup (server-side protected)
  router.get('/tx/:txid', requireActivePremium, async (req, res) => {
    if (!ensureScannerAllowed(req, res)) return;
    const txid = String(req.params.txid ?? '').trim().toLowerCase();
    if (!isValidTxid(txid)) {
      res.status(400).json({
        error: 'INVALID_TXID',
        message: 'Identifiant TXID invalide (64 caractères hexadécimaux requis).',
      });
      return;
    }
    try {
      const result = await api.getTransaction(txid);
      store.recordTxLookup();
      res.json({
        provider: result.provider,
        fromCache: result.fromCache,
        explorerUrl: `https://blockstream.info/tx/${encodeURIComponent(txid)}`,
        tx: result.tx,
      });
    } catch (err) {
      res.status(502).json({
        error: 'API_CONNECTION_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Transaction introuvable ou API indisponible.',
      });
    }
  });

  // Gemini Blockchain AI Assistant (server-side protected, public context only, secrets blocked)
  router.post('/ai-explain', requireActivePremium, async (req, res) => {
    const cfg = store.getConfig();
    if (!cfg.moduleEnabled || !cfg.recoveryAssistantEnabled) {
      res.status(503).json({
        error: 'ASSISTANT_DISABLED',
        message: 'L’assistant IA de récupération BTC est actuellement désactivé par l’administrateur.',
      });
      return;
    }
    const rl = checkRateLimit(getClientKey(req));
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Limite de requêtes atteinte. Réessayez dans ${rl.retryAfterSec}s.`,
      });
      return;
    }
    const question = typeof req.body?.question === 'string' ? req.body.question : '';
    const scan = req.body?.scan && typeof req.body.scan === 'object' ? req.body.scan : null;
    const result = await explainBitcoinAnalysisWithGemini({ question, scan });
    if (result.status === 'OK') {
      store.recordAiQuery();
    }
    const statusCode =
      result.status === 'SECRET_BLOCKED'
        ? 400
        : result.status === 'NOT_CONFIGURED'
          ? 503
          : result.status === 'ERROR'
            ? 502
            : 200;
    res.status(statusCode).json(result);
  });

  // --- Admin RBAC routes (reuse existing requireAdmin) ---
  router.get('/admin/config', requireAdmin, (_req, res) => {
    res.json({
      config: store.getConfig(),
      stats: store.getStats(),
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY ?? '').trim()),
    });
  });

  router.put('/admin/config', requireAdmin, (req, res) => {
    const auth = getReqAuth(req);
    const updatedBy = auth?.user?.email ?? auth?.user?.id ?? 'admin';
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const config = store.updateConfig(
      {
        moduleEnabled: typeof body.moduleEnabled === 'boolean' ? body.moduleEnabled : undefined,
        scannerEnabled: typeof body.scannerEnabled === 'boolean' ? body.scannerEnabled : undefined,
        recoveryAssistantEnabled:
          typeof body.recoveryAssistantEnabled === 'boolean'
            ? body.recoveryAssistantEnabled
            : undefined,
        clientAccessEnabled:
          typeof body.clientAccessEnabled === 'boolean' ? body.clientAccessEnabled : undefined,
        rateLimitPerMinute:
          body.rateLimitPerMinute !== undefined ? Number(body.rateLimitPerMinute) : undefined,
        maxPaginationPages:
          body.maxPaginationPages !== undefined ? Number(body.maxPaginationPages) : undefined,
      },
      updatedBy,
    );
    res.json({ config, stats: store.getStats() });
  });

  router.post('/admin/test-apis', requireAdmin, async (_req, res) => {
    const [blockstream, mempool] = await Promise.all([
      api.checkProviderHealth('blockstream'),
      api.checkProviderHealth('mempool'),
    ]);
    res.json({
      blockstream,
      mempool,
      stats: store.getStats(),
    });
  });

  router.post('/admin/reset-stats', requireAdmin, (_req, res) => {
    res.json({
      stats: store.resetStats(),
    });
  });

  return router;
}
