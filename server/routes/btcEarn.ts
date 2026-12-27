import { Router } from 'express';
import { BlockchainApiService } from '../btcRecovery/blockchainApiService.ts';
import { formatSatsToBtc, toSafeBigInt } from '../btcRecovery/btcValidator.ts';
import { btcEarnStore, type BtcEarnStore } from '../btcEarn/btcEarnStore.ts';
import {
  extractAuthContext,
  getReqAuth,
  requireAdmin,
  requireAuth,
} from '../saas/authMiddleware.ts';

export function createBtcEarnRouter(options: { store?: BtcEarnStore; api?: BlockchainApiService } = {}): Router {
  const router = Router();
  const store = options.store ?? btcEarnStore;
  const api =
    options.api ??
    new BlockchainApiService({
      onError: (provider, msg) => store.recordError(provider, msg),
    });

  // Session-aware status (never leaks admin address to clients)
  router.get('/status', (req, res) => {
    const auth = extractAuthContext(req);
    const isAdmin = auth?.user.role === 'ADMIN';
    const view = store.getClientView();
    const allowed = Boolean(auth) && view.moduleEnabled && (isAdmin || view.clientAccessEnabled);
    res.json({
      allowed,
      isAdmin: Boolean(isAdmin),
      moduleEnabled: view.moduleEnabled,
      clientAccessEnabled: view.clientAccessEnabled,
    });
  });

  // Client-safe verified sources directory (zero admin wallet address leaked!)
  router.get('/sources', requireAuth, (req, res) => {
    const auth = getReqAuth(req)!;
    const isAdmin = auth.user.role === 'ADMIN';
    const view = store.getClientView();
    if (!view.moduleEnabled) {
      res.status(503).json({
        error: 'MODULE_DISABLED',
        message: 'NOVEXIA BTC EARN est temporairement désactivé.',
      });
      return;
    }
    if (!isAdmin && !view.clientAccessEnabled) {
      res.status(403).json({
        error: 'CLIENT_ACCESS_DISABLED',
        message: 'Ce module est réservé à l’administrateur pour le moment.',
      });
      return;
    }
    res.json({ sources: view.sources });
  });

  // --- ADMIN ONLY ROUTES ---
  router.get('/admin/config', requireAdmin, (_req, res) => {
    res.json({ config: store.getAdminConfig() });
  });

  router.put('/admin/settings', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const config = store.updateSettings(
      {
        moduleEnabled: typeof body.moduleEnabled === 'boolean' ? body.moduleEnabled : undefined,
        clientAccessEnabled:
          typeof body.clientAccessEnabled === 'boolean' ? body.clientAccessEnabled : undefined,
      },
      auth.user.email,
    );
    res.json({ config });
  });

  router.put('/admin/wallet', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const resSave = store.setAdminAddress(String(req.body?.address ?? ''), auth.user.email);
    if (!resSave.ok) {
      res.status(400).json({ error: 'INVALID_MAINNET_ADDRESS', message: resSave.error });
      return;
    }
    res.json({ config: resSave.config });
  });

  router.delete('/admin/wallet', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    res.json({ config: store.deleteAdminAddress(auth.user.email) });
  });

  router.get('/admin/tracker', requireAdmin, async (_req, res) => {
    const cfg = store.getAdminConfig();
    if (!cfg.adminBtcAddress) {
      res.status(404).json({
        error: 'NO_WALLET_CONFIGURED',
        message: 'Enregistrez votre adresse BTC Mainnet pour suivre les paiements réels.',
      });
      return;
    }

    const [bsInfo, mpInfo, txsRes, utxoRes, priceRes] = await Promise.allSettled([
      api.getAddressInfo('blockstream', cfg.adminBtcAddress),
      api.getAddressInfo('mempool', cfg.adminBtcAddress),
      api.getAddressTransactions('blockstream', cfg.adminBtcAddress, 1),
      api.getAddressUtxos('blockstream', cfg.adminBtcAddress),
      api.getBtcUsdPrice(),
    ]);

    const info =
      bsInfo.status === 'fulfilled'
        ? bsInfo.value.data
        : mpInfo.status === 'fulfilled'
          ? mpInfo.value.data
          : null;

    if (!info) {
      store.recordError('earn-tracker', 'Blockstream et Mempool inaccessibles');
      res.status(502).json({
        error: 'API_CONNECTION_ERROR',
        message: 'API CONNECTION ERROR: Impossible de vérifier la blockchain actuellement.',
      });
      return;
    }

    const receivedSats = toSafeBigInt(info.chain_stats.funded_txo_sum);
    const pendingOnChainSats = toSafeBigInt(info.mempool_stats.funded_txo_sum);
    const declaredPendingSats = cfg.pendingClaims
      .filter((c) => c.status === 'PENDING')
      .reduce((acc, c) => acc + toSafeBigInt(c.expectedSats), 0n);

    const lower = cfg.adminBtcAddress.toLowerCase();
    const rawTxs = txsRes.status === 'fulfilled' ? txsRes.value.txs : [];
    const incomingTxs = rawTxs.slice(0, 15).map((tx) => {
      let rec = 0n;
      for (const vout of tx.vout ?? []) {
        if ((vout.scriptpubkey_address ?? '').toLowerCase() === lower) {
          rec += toSafeBigInt(vout.value);
        }
      }
      const bt = tx.status?.block_time;
      return {
        txid: tx.txid,
        confirmed: Boolean(tx.status?.confirmed),
        blockHeight: tx.status?.block_height ?? null,
        blockTimeUtc: typeof bt === 'number' && bt > 0 ? new Date(bt * 1000).toISOString() : null,
        receivedSats: rec.toString(),
        receivedBtc: formatSatsToBtc(rec),
        explorerUrl: `https://blockstream.info/tx/${encodeURIComponent(tx.txid)}`,
      };
    });

    res.json({
      address: cfg.adminBtcAddress,
      sourcesUsed: [
        ...(bsInfo.status === 'fulfilled' ? ['Blockstream Esplora API'] : []),
        ...(mpInfo.status === 'fulfilled' ? ['Mempool.space API'] : []),
      ],
      confirmedReceivedSats: receivedSats.toString(),
      confirmedReceivedBtc: formatSatsToBtc(receivedSats),
      mempoolPendingSats: pendingOnChainSats.toString(),
      declaredPendingClaimsSats: declaredPendingSats.toString(),
      utxoCount: utxoRes.status === 'fulfilled' ? utxoRes.value.data.length : null,
      usdPrice: priceRes.status === 'fulfilled' ? priceRes.value : null,
      recentTransactions: incomingTxs,
      pendingClaims: cfg.pendingClaims,
      checkedAtUtc: new Date().toISOString(),
    });
  });

  router.post('/admin/sources', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!String(body.name ?? '').trim()) {
      res.status(400).json({ error: 'MISSING_NAME', message: 'Le nom de la source est requis.' });
      return;
    }
    const source = store.addSource(
      {
        name: body.name,
        category: body.category || 'MISSIONS',
        officialUrl: body.officialUrl || '',
        documentationUrl: body.documentationUrl || '',
        payoutMethod: body.payoutMethod || '',
        minWithdrawal: body.minWithdrawal || '',
        fees: body.fees || '',
        conditions: body.conditions || '',
        enabled: body.enabled !== false,
        verifiedByAdmin: Boolean(body.verifiedByAdmin),
      },
      auth.user.email,
    );
    res.status(201).json({ source, config: store.getAdminConfig() });
  });

  router.patch('/admin/sources/:id', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const enabled = Boolean(req.body?.enabled);
    const updated = store.toggleSource(String(req.params.id ?? ''), enabled, auth.user.email);
    if (!updated) {
      res.status(404).json({ error: 'SOURCE_NOT_FOUND', message: 'Source introuvable.' });
      return;
    }
    res.json({ source: updated, config: store.getAdminConfig() });
  });

  router.delete('/admin/sources/:id', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const ok = store.deleteSource(String(req.params.id ?? ''), auth.user.email);
    if (!ok) {
      res.status(404).json({ error: 'SOURCE_NOT_FOUND', message: 'Source introuvable.' });
      return;
    }
    res.json({ config: store.getAdminConfig() });
  });

  router.post('/admin/claims', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const claim = store.addPendingClaim(
      {
        sourceId: String(body.sourceId ?? ''),
        sourceName: String(body.sourceName ?? 'Source externe'),
        expectedSats: String(body.expectedSats ?? '0'),
        note: String(body.note ?? ''),
      },
      auth.user.email,
    );
    res.status(201).json({ claim, config: store.getAdminConfig() });
  });

  router.delete('/admin/claims/:id', requireAdmin, (req, res) => {
    const auth = getReqAuth(req)!;
    const ok = store.deletePendingClaim(String(req.params.id ?? ''), auth.user.email);
    if (!ok) {
      res.status(404).json({ error: 'CLAIM_NOT_FOUND', message: 'Entrée introuvable.' });
      return;
    }
    res.json({ config: store.getAdminConfig() });
  });

  return router;
}
