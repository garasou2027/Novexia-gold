import tls from 'node:tls';
import { Router } from 'express';
import {
  BlockchainApiService,
  BLOCKSTREAM_API_BASE,
  MEMPOOL_API_BASE,
} from '../btcRecovery/blockchainApiService.ts';
import { formatSatsToBtc, toSafeBigInt } from '../btcRecovery/btcValidator.ts';
import { btcMiningStore, type BtcMiningStore } from '../btcMining/btcMiningStore.ts';
import {
  FREE_PUBLIC_POOLS,
  fetchFreePoolSnapshot,
  getFreePoolById,
  probeTcpEndpoint,
  type FreePoolId,
} from '../btcMining/freePoolService.ts';
import { fetchLiveBtcPriceSnapshot } from '../btcMining/btcPriceService.ts';
import { mobileMinerStore } from '../btcMining/mobileMinerStore.ts';
import { btcEarnStore } from '../btcEarn/btcEarnStore.ts';
import {
  extractAuthContext,
  getReqAuth,
  requireActivePremium,
  requireAdmin,
} from '../saas/authMiddleware.ts';
import { saasStore } from '../saas/store.ts';

function isBlockedMetadataHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  return (
    lower === '169.254.169.254' ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata.goog'
  );
}

function parseStratumTarget(poolServerUrl: string): { host: string; port: number } | null {
  const raw = (poolServerUrl ?? '').trim();
  if (!raw) return null;
  const cleaned = raw.replace(/^stratum\+(tcp|ssl):\/\//i, '');
  const match = /^([a-zA-Z0-9.-]+):(\d{1,5})$/.exec(cleaned);
  if (!match) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: match[1], port };
}

function probePublicPoolStratumTls(timeoutMs = 5000): Promise<{
  ok: boolean;
  host: string;
  port: number;
  tlsProtocol: string | null;
  certAuthorized: boolean;
  extranonce1Hex: string | null;
  extranonce2Size: number | null;
  latencyMs: number;
  error: string | null;
  checkedAtUtc: string;
}> {
  const host = 'public-pool.io';
  const port = 4333;
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let buf = '';
    const finish = (patch: Partial<{
      ok: boolean;
      tlsProtocol: string | null;
      certAuthorized: boolean;
      extranonce1Hex: string | null;
      extranonce2Size: number | null;
      error: string | null;
    }>, sock?: tls.TLSSocket) => {
      if (settled) return;
      settled = true;
      try { sock?.destroy(); } catch { /* ignore */ }
      resolve({
        ok: Boolean(patch.ok),
        host,
        port,
        tlsProtocol: patch.tlsProtocol ?? null,
        certAuthorized: Boolean(patch.certAuthorized),
        extranonce1Hex: patch.extranonce1Hex ?? null,
        extranonce2Size: patch.extranonce2Size ?? null,
        latencyMs: Date.now() - started,
        error: patch.error ?? null,
        checkedAtUtc: new Date().toISOString(),
      });
    };

    const sock = tls.connect({ host, port, servername: host, timeout: timeoutMs }, () => {
      sock.write(
        `${JSON.stringify({ id: 1, method: 'mining.subscribe', params: ['novexia-tls-probe/1.0'] })}\n`,
      );
    });
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      const idx = buf.indexOf('\n');
      if (idx === -1) return;
      const line = buf.slice(0, idx).trim();
      try {
        const parsed = JSON.parse(line) as { result?: unknown[]; error?: unknown };
        if (parsed.error || !Array.isArray(parsed.result) || parsed.result.length < 3) {
          finish({ ok: false, tlsProtocol: sock.getProtocol(), certAuthorized: sock.authorized, error: 'Réponse Stratum mining.subscribe invalide.' }, sock);
          return;
        }
        finish({
          ok: true,
          tlsProtocol: sock.getProtocol(),
          certAuthorized: sock.authorized,
          extranonce1Hex: typeof parsed.result[1] === 'string' ? parsed.result[1] : null,
          extranonce2Size: typeof parsed.result[2] === 'number' ? parsed.result[2] : null,
          error: null,
        }, sock);
      } catch {
        finish({ ok: false, tlsProtocol: sock.getProtocol(), certAuthorized: sock.authorized, error: 'JSON Stratum illisible.' }, sock);
      }
    });
    sock.on('timeout', () => finish({ ok: false, error: `Délai TLS dépassé (${timeoutMs}ms)` }, sock));
    sock.on('error', (err) => finish({ ok: false, error: err.message || 'Erreur TLS Stratum' }, sock));
  });
}

async function fetchPublicWalletSnapshot(api: BlockchainApiService, address: string) {
  const [bsInfo, mpInfo, priceRes, txsRes, utxoRes] = await Promise.allSettled([
    api.getAddressInfo('blockstream', address),
    api.getAddressInfo('mempool', address),
    api.getBtcUsdPrice(),
    api.getAddressTransactions('blockstream', address, 1),
    api.getAddressUtxos('blockstream', address),
  ]);

  const info =
    bsInfo.status === 'fulfilled'
      ? bsInfo.value.data
      : mpInfo.status === 'fulfilled'
        ? mpInfo.value.data
        : null;

  if (!info) {
    return {
      ok: false,
      error: 'API CONNECTION ERROR: Blockstream et Mempool sont inaccessibles.',
    };
  }

  const totalReceivedSats = toSafeBigInt(info.chain_stats.funded_txo_sum);
  const totalSpentSats = toSafeBigInt(info.chain_stats.spent_txo_sum);
  const confirmedBalanceSats = totalReceivedSats - totalSpentSats;
  const unconfirmedBalanceSats =
    toSafeBigInt(info.mempool_stats.funded_txo_sum) -
    toSafeBigInt(info.mempool_stats.spent_txo_sum);

  const rawTxs = txsRes.status === 'fulfilled' ? txsRes.value.txs : [];
  const lower = address.toLowerCase();
  const recentTxs = rawTxs.slice(0, 15).map((tx) => {
    let received = 0n;
    let sent = 0n;
    for (const vout of tx.vout ?? []) {
      if ((vout.scriptpubkey_address ?? '').toLowerCase() === lower) received += toSafeBigInt(vout.value);
    }
    for (const vin of tx.vin ?? []) {
      if ((vin.prevout?.scriptpubkey_address ?? '').toLowerCase() === lower) sent += toSafeBigInt(vin.prevout?.value);
    }
    const bt = tx.status?.block_time;
    return {
      txid: tx.txid,
      confirmed: Boolean(tx.status?.confirmed),
      blockHeight: tx.status?.block_height ?? null,
      blockTimeUtc: typeof bt === 'number' && bt > 0 ? new Date(bt * 1000).toISOString() : null,
      netSats: (received - sent).toString(),
      netBtc: formatSatsToBtc(received - sent),
      receivedSats: received.toString(),
      explorerUrl: `https://blockstream.info/tx/${encodeURIComponent(tx.txid)}`,
    };
  });

  const lastIncoming = recentTxs.find((t) => toSafeBigInt(t.receivedSats) > 0n && t.blockTimeUtc);
  const usdPrice = priceRes.status === 'fulfilled' ? priceRes.value : null;

  return {
    ok: true,
    address,
    sources: [
      ...(bsInfo.status === 'fulfilled' ? ['Blockstream Esplora API'] : []),
      ...(mpInfo.status === 'fulfilled' ? ['Mempool.space API'] : []),
    ],
    confirmedBalanceSats: confirmedBalanceSats.toString(),
    confirmedBalanceBtc: formatSatsToBtc(confirmedBalanceSats),
    unconfirmedBalanceSats: unconfirmedBalanceSats.toString(),
    unconfirmedBalanceBtc: formatSatsToBtc(unconfirmedBalanceSats),
    totalReceivedSats: totalReceivedSats.toString(),
    totalReceivedBtc: formatSatsToBtc(totalReceivedSats),
    totalSpentSats: totalSpentSats.toString(),
    totalSpentBtc: formatSatsToBtc(totalSpentSats),
    txCount: info.chain_stats.tx_count,
    utxoCount: utxoRes.status === 'fulfilled' ? utxoRes.value.data.length : null,
    usdPrice,
    lastIncomingUtc: lastIncoming?.blockTimeUtc ?? null,
    recentTransactions: recentTxs,
    checkedAtUtc: new Date().toISOString(),
  };
}

export function createBtcMiningRouter(options: { store?: BtcMiningStore; api?: BlockchainApiService } = {}): Router {
  const router = Router();
  const store = options.store ?? btcMiningStore;
  const api =
    options.api ??
    new BlockchainApiService({
      onError: (provider, msg) => store.recordError(provider, msg),
    });

  // Session-aware status & client-safe summary (NEVER exposes admin wallet address!)
  router.get('/status', (req, res) => {
    const auth = extractAuthContext(req);
    const isAdmin = auth?.user.role === 'ADMIN';
    const clientView = store.getClientView();
    const hasCommercial =
      Boolean(auth) &&
      (isAdmin || !saasStore.isPaymentsEnabled() || Boolean(auth?.subscription.isPremiumActive));
    const allowed = hasCommercial && clientView.moduleEnabled && (isAdmin || clientView.clientAccessEnabled);

    res.json({
      allowed,
      isAdmin: Boolean(isAdmin),
      ...clientView,
    });
  });

  // Client-safe live BTC price + pool summary (server-side protected, zero admin wallet exposure)
  router.get('/overview', requireActivePremium, async (req, res) => {
    const auth = getReqAuth(req)!;
    const isAdmin = auth.user.role === 'ADMIN';
    const clientView = store.getClientView();
    if (!clientView.moduleEnabled) {
      res.status(503).json({
        error: 'MODULE_DISABLED',
        message: 'NOVEXIA BTC MINING CENTER est temporairement désactivé par l’administrateur.',
      });
      return;
    }
    if (!isAdmin && !clientView.clientAccessEnabled) {
      res.status(403).json({
        error: 'CLIENT_ACCESS_DISABLED',
        message: 'L’accès client au BTC MINING CENTER n’est pas autorisé par l’administrateur.',
      });
      return;
    }

    const [btcPriceSnapshot, connectedPoolLive] = await Promise.all([
      fetchLiveBtcPriceSnapshot(),
      clientView.connectedPoolId
        ? fetchFreePoolSnapshot(
            clientView.connectedPoolId,
            isAdmin ? store.getAdminConfig().adminPayoutAddress : null,
          )
        : Promise.resolve(null),
    ]);
    res.json({
      isAdmin,
      btcUsdPrice: btcPriceSnapshot.usd,
      btcPriceSnapshot,
      clientView,
      availablePools: FREE_PUBLIC_POOLS,
      connectedPoolLive,
      poolMonitor: {
        currentHashrateThs: null,
        avgHashrateThs: null,
        acceptedShares: connectedPoolLive?.userStats?.acceptedShares ?? null,
        rejectedShares: null,
        activeWorkers: connectedPoolLive?.userStats?.activeWorkers ?? clientView.connectedMinerCount,
        temperatureC: null,
        powerWatts: null,
        estimatedRevenueBtc: null,
        confirmedPayoutsBtc: null,
        minPayoutBtc: clientView.minPayoutBtc,
        status: connectedPoolLive?.stratumReachable
          ? 'POOL LIVE (STRATUM JOIGNABLE)'
          : clientView.connectedMinerCount > 0
            ? 'REACHABLE'
            : 'WAITING FOR EXTERNAL MINER',
        note: connectedPoolLive?.online
          ? `Connecté au pool public réel ${connectedPoolLive.pool.name}. Les métriques ASIC personnelles restent à 0 tant qu’aucun mineur réel n’envoie de shares.`
          : 'DATA UNAVAILABLE tant qu’un véritable pool API / ASIC n’est pas connecté.',
      },
      checkedAtUtc: new Date().toISOString(),
    });
  });

  // Fresh public BTC price snapshot with LIVE / DATA_DELAYED / DATA_UNAVAILABLE indicator
  router.get('/price', async (req, res) => {
    const force = String(req.query.refresh ?? '') === '1';
    const snapshot = await fetchLiveBtcPriceSnapshot(force);
    res.json(snapshot);
  });

  // Real zero-deposit FREE BTC REWARDS summary (admin gets live on-chain received + pending claims; clients get source count only)
  router.get('/earn-summary', requireActivePremium, async (req, res) => {
    const auth = getReqAuth(req)!;
    const isAdmin = auth.user.role === 'ADMIN';
    const clientView = btcEarnStore.getClientView();
    if (!isAdmin) {
      res.json({
        isAdmin: false,
        enabledSourcesCount: clientView.sources.length,
        hasWalletConfigured: false,
        confirmedReceivedSats: null,
        confirmedReceivedBtc: null,
        mempoolPendingSats: null,
        declaredPendingClaimsSats: null,
        pendingClaimsCount: null,
        checkedAtUtc: new Date().toISOString(),
        note: 'Suivi personnel des paiements réservé au compte administrateur.',
      });
      return;
    }

    const earnCfg = btcEarnStore.getAdminConfig();
    const declaredPendingSats = earnCfg.pendingClaims
      .filter((c) => c.status === 'PENDING')
      .reduce((acc, c) => acc + toSafeBigInt(c.expectedSats), 0n);

    if (!earnCfg.adminBtcAddress) {
      res.json({
        isAdmin: true,
        enabledSourcesCount: clientView.sources.length,
        hasWalletConfigured: false,
        confirmedReceivedSats: null,
        confirmedReceivedBtc: null,
        mempoolPendingSats: null,
        declaredPendingClaimsSats: declaredPendingSats.toString(),
        pendingClaimsCount: earnCfg.pendingClaims.filter((c) => c.status === 'PENDING').length,
        checkedAtUtc: new Date().toISOString(),
        note: 'Aucune adresse BTC Mainnet enregistrée dans BTC EARN CONTROL.',
      });
      return;
    }

    const [bsInfo, mpInfo] = await Promise.allSettled([
      api.getAddressInfo('blockstream', earnCfg.adminBtcAddress),
      api.getAddressInfo('mempool', earnCfg.adminBtcAddress),
    ]);
    const info =
      bsInfo.status === 'fulfilled'
        ? bsInfo.value.data
        : mpInfo.status === 'fulfilled'
          ? mpInfo.value.data
          : null;

    if (!info) {
      res.json({
        isAdmin: true,
        enabledSourcesCount: clientView.sources.length,
        hasWalletConfigured: true,
        confirmedReceivedSats: null,
        confirmedReceivedBtc: null,
        mempoolPendingSats: null,
        declaredPendingClaimsSats: declaredPendingSats.toString(),
        pendingClaimsCount: earnCfg.pendingClaims.filter((c) => c.status === 'PENDING').length,
        checkedAtUtc: new Date().toISOString(),
        note: 'DATA UNAVAILABLE — API blockchain momentanément inaccessible.',
      });
      return;
    }

    const receivedSats = toSafeBigInt(info.chain_stats.funded_txo_sum);
    const pendingOnChain = toSafeBigInt(info.mempool_stats.funded_txo_sum);
    res.json({
      isAdmin: true,
      enabledSourcesCount: clientView.sources.length,
      hasWalletConfigured: true,
      confirmedReceivedSats: receivedSats.toString(),
      confirmedReceivedBtc: formatSatsToBtc(receivedSats),
      mempoolPendingSats: pendingOnChain.toString(),
      declaredPendingClaimsSats: declaredPendingSats.toString(),
      pendingClaimsCount: earnCfg.pendingClaims.filter((c) => c.status === 'PENDING').length,
      checkedAtUtc: new Date().toISOString(),
      note: 'Données réelles vérifiées via Blockstream / Mempool.space.',
    });
  });

  // Public catalog of verified free Bitcoin pools (no admin secrets)
  router.get('/pools', (_req, res) => {
    res.json({ pools: FREE_PUBLIC_POOLS });
  });

  // Live snapshot of the currently connected free pool (auth & module gated; admin wallet stats strictly admin-only)
  router.get('/pool-live', requireActivePremium, async (req, res) => {
    const auth = getReqAuth(req)!;
    const isAdmin = auth.user.role === 'ADMIN';
    const cfg = store.getAdminConfig();
    if (!cfg.moduleEnabled) {
      res.status(503).json({
        error: 'MODULE_DISABLED',
        message: 'NOVEXIA BTC MINING CENTER est temporairement désactivé par l’administrateur.',
      });
      return;
    }
    if (!isAdmin && !cfg.clientAccessEnabled) {
      res.status(403).json({
        error: 'CLIENT_ACCESS_DISABLED',
        message: 'L’accès client au BTC MINING CENTER n’est pas autorisé par l’administrateur.',
      });
      return;
    }
    if (!cfg.connectedPoolId) {
      res.json({ connected: false, snapshot: null, availablePools: FREE_PUBLIC_POOLS });
      return;
    }
    const snapshot = await fetchFreePoolSnapshot(
      cfg.connectedPoolId,
      isAdmin ? cfg.adminPayoutAddress : null,
    );
    res.json({ connected: true, snapshot, availablePools: FREE_PUBLIC_POOLS });
  });

  // --- ADMIN ONLY ROUTES (strict RBAC, admin wallet strictly isolated!) ---
  router.get('/admin/config', requireAdmin, async (_req, res) => {
    const cfg = store.getAdminConfig();
    const [btcPriceSnapshot, connectedPoolLive] = await Promise.all([
      fetchLiveBtcPriceSnapshot(),
      cfg.connectedPoolId
        ? fetchFreePoolSnapshot(cfg.connectedPoolId, cfg.adminPayoutAddress)
        : Promise.resolve(null),
    ]);
    res.json({
      config: cfg,
      btcUsdPrice: btcPriceSnapshot.usd,
      btcPriceSnapshot,
      availablePools: FREE_PUBLIC_POOLS,
      connectedPoolLive,
      apis: { primary: BLOCKSTREAM_API_BASE, secondary: MEMPOOL_API_BASE },
    });
  });

  router.put('/admin/pool', requireAdmin, async (req, res) => {
    const auth = getReqAuth(req)!;
    const rawPoolId = req.body?.poolId;
    if (rawPoolId === null || rawPoolId === '' || rawPoolId === 'none') {
      const config = store.setConnectedPool(null, null, auth.user.email);
      res.json({ config, connectedPoolLive: null, availablePools: FREE_PUBLIC_POOLS });
      return;
    }
    const pool = getFreePoolById(String(rawPoolId));
    if (!pool) {
      res.status(400).json({
        error: 'UNKNOWN_POOL',
        message: 'Pool gratuit inconnu. Choix valides: public-pool, public-pool-pplns, solo-ckpool.',
      });
      return;
    }
    const config = store.setConnectedPool(pool.id as FreePoolId, pool.feePct, auth.user.email);
    const connectedPoolLive = await fetchFreePoolSnapshot(pool.id, config.adminPayoutAddress);
    res.json({
      config,
      connectedPoolLive,
      availablePools: FREE_PUBLIC_POOLS,
      message: connectedPoolLive.online
        ? `Connecté au pool gratuit réel ${pool.name} (${pool.stratumUrl}).`
        : `Pool ${pool.name} sélectionné mais API temporairement inaccessible.`,
    });
  });

  router.put('/admin/settings', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const config = store.updateSettings(
      {
        moduleEnabled: typeof body.moduleEnabled === 'boolean' ? body.moduleEnabled : undefined,
        clientAccessEnabled:
          typeof body.clientAccessEnabled === 'boolean' ? body.clientAccessEnabled : undefined,
        notificationsEnabled:
          typeof body.notificationsEnabled === 'boolean' ? body.notificationsEnabled : undefined,
        defaultCurrency: typeof body.defaultCurrency === 'string' ? body.defaultCurrency : undefined,
        defaultKwhPrice: body.defaultKwhPrice !== undefined ? Number(body.defaultKwhPrice) : undefined,
        defaultPoolFeePct: body.defaultPoolFeePct !== undefined ? Number(body.defaultPoolFeePct) : undefined,
        minPayoutBtc:
          body.minPayoutBtc === null
            ? null
            : body.minPayoutBtc !== undefined
              ? Number(body.minPayoutBtc)
              : undefined,
      },
      auth.user.email,
    );
    res.json({ config });
  });

  router.put('/admin/wallet', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const address = String(req.body?.address ?? '').trim();
    const result = store.setAdminPayoutAddress(address, auth.user.email);
    if (!result.ok) {
      res.status(400).json({ error: 'INVALID_MAINNET_ADDRESS', message: result.error });
      return;
    }
    res.json({ config: result.config });
  });

  router.delete('/admin/wallet', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    res.json({ config: store.deleteAdminPayoutAddress(auth.user.email) });
  });

  router.get('/admin/wallet-monitor', requireAdmin, async (_req, res) => {
    const cfg = store.getAdminConfig();
    if (!cfg.adminPayoutAddress) {
      res.status(404).json({
        error: 'NO_WALLET_CONFIGURED',
        message: 'Aucune adresse Bitcoin Mainnet enregistrée.',
      });
      return;
    }
    const snap = await fetchPublicWalletSnapshot(api, cfg.adminPayoutAddress);
    if (!snap.ok) {
      store.recordError('wallet-monitor', snap.error ?? 'API inaccessible');
      res.status(502).json({ error: 'API_CONNECTION_ERROR', message: snap.error });
      return;
    }
    res.json(snap);
  });

  router.post('/admin/miners', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const minerName = String(body.minerName ?? '').trim();
    if (!minerName) {
      res.status(400).json({ error: 'MISSING_MINER_NAME', message: 'Veuillez indiquer un nom de mineur.' });
      return;
    }
    const miner = store.addMiner(
      {
        minerName,
        minerModel: body.minerModel,
        minerIpAddress: body.minerIpAddress,
        hashrateThs: body.hashrateThs !== '' && body.hashrateThs !== undefined && body.hashrateThs !== null ? Number(body.hashrateThs) : null,
        miningAlgorithm: body.miningAlgorithm || 'SHA-256',
        poolProvider: body.poolProvider,
        poolServerUrl: body.poolServerUrl,
        workerName: body.workerName,
        powerWatts: body.powerWatts !== '' && body.powerWatts !== undefined && body.powerWatts !== null ? Number(body.powerWatts) : null,
        efficiencyJth: body.efficiencyJth !== '' && body.efficiencyJth !== undefined && body.efficiencyJth !== null ? Number(body.efficiencyJth) : null,
      },
      auth.user.email,
    );
    res.status(201).json({ miner, config: store.getAdminConfig() });
  });

  router.delete('/admin/miners/:id', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const ok = store.deleteMiner(String(req.params.id ?? ''), auth.user.email);
    if (!ok) {
      res.status(404).json({ error: 'MINER_NOT_FOUND', message: 'ASIC introuvable.' });
      return;
    }
    res.json({ config: store.getAdminConfig() });
  });

  router.post('/admin/miners/:id/probe', requireAdmin, async (req, res) => {
    const cfg = store.getAdminConfig();
    const miner = cfg.miners.find((m) => m.id === req.params.id);
    if (!miner) {
      res.status(404).json({ error: 'MINER_NOT_FOUND', message: 'ASIC introuvable.' });
      return;
    }
    const stratum = parseStratumTarget(miner.poolServerUrl);
    if (!stratum) {
      const updated = store.updateMinerStatus(
        miner.id,
        'UNREACHABLE',
        'URL de pool Stratum invalide ou manquante (exemple: stratum+tcp://host:port).',
      );
      res.json({ ok: false, miner: updated, error: updated?.lastError });
      return;
    }
    if (isBlockedMetadataHost(stratum.host)) {
      res.status(400).json({ error: 'HOST_BLOCKED', message: 'Hôte interdit pour des raisons de sécurité.' });
      return;
    }
    const probe = await probeTcpEndpoint(stratum.host, stratum.port, 4000);
    const updated = store.updateMinerStatus(
      miner.id,
      probe.ok ? 'REACHABLE' : 'UNREACHABLE',
      probe.ok ? null : `${stratum.host}:${stratum.port} — ${probe.error}`,
    );
    res.json({
      ok: probe.ok,
      latencyMs: probe.latencyMs,
      target: `${stratum.host}:${stratum.port}`,
      miner: updated,
      note: probe.ok
        ? 'Port TCP pool joignable. Aucun worker/share n’est inventé sans API authentifiée du pool.'
        : 'Impossible de joindre le serveur configuré.',
    });
  });

  // --- NOVEXIA BTC MOBILE MINER (native Android companion telemetry bridge) ---
  router.get('/mobile-miner/status', requireActivePremium, (req, res) => {
    const auth = getReqAuth(req)!;
    const isAdmin = auth.user.role === 'ADMIN';
    const view = mobileMinerStore.getView();
    if (!isAdmin) {
      res.json({
        engineState: view.engineState,
        online: view.online,
        poolEndpoint: view.poolEndpoint,
        settings: view.settings,
        telemetry: view.telemetry,
        benchmarkReference: view.benchmarkReference,
        pairingConfigured: view.pairingConfigured,
      });
      return;
    }
    res.json(view);
  });

  // Authenticated by revocable pairing token ONLY (never private keys or user password)
  router.post('/mobile-miner/telemetry', (req, res) => {
    const rawToken = String(req.headers['x-novexia-miner-token'] ?? '').trim();
    if (!mobileMinerStore.verifyToken(rawToken)) {
      res.status(401).json({
        error: 'INVALID_MINER_TOKEN',
        message: 'Jeton compagnon Android invalide ou révoqué.',
      });
      return;
    }
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const result = mobileMinerStore.recordTelemetry({
      engineState: b.engineState,
      stratumState: b.stratumState,
      poolUrl: b.poolUrl,
      workerName: b.workerName,
      hashrateHps: b.hashrateHps,
      hashesDone: b.hashesDone,
      sharesSubmitted: b.sharesSubmitted,
      sharesAccepted: b.sharesAccepted,
      sharesRejected: b.sharesRejected,
      batteryTempC: b.batteryTempC,
      batteryPct: b.batteryPct,
      thermalStatus: b.thermalStatus,
      cpuLoadPct: b.cpuLoadPct,
      threads: b.threads,
      dutyCyclePct: b.dutyCyclePct,
      sessionSeconds: b.sessionSeconds,
      stopReason: b.stopReason ?? null,
    });
    res.json({ ok: true, stopRequested: result.stopRequested });
  });

  router.post('/admin/mobile-miner/token', requireAdmin, (_req, res) => {
    const created = mobileMinerStore.generatePairingToken();
    res.status(201).json({
      token: created.token,
      createdAtUtc: created.createdAtUtc,
      note: 'Copiez ce jeton une seule fois dans le compagnon Android. Aucun mot de passe ni clé privée n’est requis.',
    });
  });

  router.delete('/admin/mobile-miner/token', requireAdmin, (_req, res) => {
    mobileMinerStore.revokePairingToken();
    res.json({ ok: true, view: mobileMinerStore.getView() });
  });

  router.put('/admin/mobile-miner/settings', requireAdmin, (req, res) => {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const settings = mobileMinerStore.updateSettings({
      threads: b.threads !== undefined ? Number(b.threads) : undefined,
      dutyCyclePct: b.dutyCyclePct !== undefined ? Number(b.dutyCyclePct) : undefined,
      maxSessionSec: b.maxSessionSec !== undefined ? Number(b.maxSessionSec) : undefined,
      maxBatteryTempC: b.maxBatteryTempC !== undefined ? Number(b.maxBatteryTempC) : undefined,
      minBatteryPct: b.minBatteryPct !== undefined ? Number(b.minBatteryPct) : undefined,
      workerName: typeof b.workerName === 'string' ? b.workerName : undefined,
    });
    res.json({ settings, view: mobileMinerStore.getView() });
  });

  router.post('/admin/mobile-miner/stop', requireAdmin, (_req, res) => {
    mobileMinerStore.requestStop();
    res.json({ ok: true, view: mobileMinerStore.getView() });
  });

  router.get('/admin/mobile-miner/tls-probe', requireAdmin, async (_req, res) => {
    const probe = await probePublicPoolStratumTls(5000);
    res.json(probe);
  });

  return router;
}
