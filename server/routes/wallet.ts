import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  TRON_MAINNET_TEMPLATE,
  buildWalletCostSummary,
  buildWalletStageChecklist,
  isOfficialUsdtContract,
} from '../../src/wallet/config.ts';
import {
  formatUnitsToUsdt,
  isValidTronAddress,
  parseUsdtToUnits,
} from '../../src/wallet/cryptoEngine.ts';
import type {
  SignedTronTransactionPayload,
  WalletPublicConfigDto,
  WithdrawPrepareResponseDto,
} from '../../src/wallet/types.ts';
import { getReqAuth, requireAdmin, requireAuth } from '../saas/authMiddleware.ts';
import {
  TronGridPublicAdapter,
  TronProviderError,
  type TronProviderAdapter,
} from '../wallet/providerAdapter.ts';
import {
  NonCustodialWalletStore,
  SecretUploadBlockedError,
  assertNoSecretPayload,
  walletStore as defaultWalletStore,
} from '../wallet/walletStore.ts';

function handleWalletError(res: Response, err: unknown): void {
  if (err instanceof SecretUploadBlockedError) {
    res.status(400).json({
      error: err.code,
      message: err.message,
    });
    return;
  }
  if (err instanceof TronProviderError) {
    res.status(err.status).json({
      error: err.code,
      message: err.message,
      ...(err.retryAfterSec ? { retryAfterSec: err.retryAfterSec } : {}),
    });
    return;
  }
  const message = err instanceof Error ? err.message : 'Unexpected wallet error.';
  res.status(400).json({
    error: 'WALLET_ERROR',
    message,
  });
}

function createSecretGuardMiddleware(store: NonCustodialWalletStore) {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      if (req.body && typeof req.body === 'object') {
        assertNoSecretPayload(req.body);
      }
      if (req.query && typeof req.query === 'object') {
        assertNoSecretPayload(req.query);
      }
      next();
    } catch (err) {
      if (err instanceof SecretUploadBlockedError) {
        const ctx = getReqAuth(req);
        store.addAlert({
          code: 'SECRET_UPLOAD_BLOCKED',
          severity: 'CRITICAL',
          message: `Blocked request attempting to transmit field "${err.matchedField}" to ${req.path}.`,
          userId: ctx?.user.id ?? null,
        });
        handleWalletError(res, err);
        return;
      }
      next(err);
    }
  };
}

export function createWalletRouter(options: {
  adapter?: TronProviderAdapter;
  store?: NonCustodialWalletStore;
} = {}): { router: Router; adapter: TronProviderAdapter; store: NonCustodialWalletStore } {
  const router = Router();
  const adapter = options.adapter ?? new TronGridPublicAdapter();
  const store = options.store ?? defaultWalletStore;

  // Reject any request attempting to send private keys, mnemonics, or recovery phrases.
  router.use(createSecretGuardMiddleware(store));

  // --- Public read-only configuration & health (no secrets, no auth needed) ---
  router.get('/config', (_req, res) => {
    const net = adapter.network;
    const dto: WalletPublicConfigDto = {
      activeNetwork: net,
      mainnetTemplate: {
        id: TRON_MAINNET_TEMPLATE.id,
        name: TRON_MAINNET_TEMPLATE.name,
        isTestnet: TRON_MAINNET_TEMPLATE.isTestnet,
        enabled: TRON_MAINNET_TEMPLATE.enabled,
        usdtContractAddress: TRON_MAINNET_TEMPLATE.usdtContractAddress,
        disclaimer: TRON_MAINNET_TEMPLATE.disclaimer,
      },
      storageRequirementNote:
        'Standard web browsers and WebAPKs cannot access hardware-backed Android Keystore natively. Keys remain strictly in JS memory unless you export an AES-256-GCM encrypted backup file.',
      stageChecklist: buildWalletStageChecklist(),
      costSummary: buildWalletCostSummary(),
      commission: store.getCommissionConfig(),
      nonCustodialGuarantee:
        'Private keys and recovery phrases are generated locally on your device and are NEVER uploaded to NOVEXIA servers or visible to administrators.',
    };
    res.json(dto);
  });

  router.get('/health', async (req, res) => {
    try {
      const force = req.query.force === '1';
      const health = await adapter.getHealth(force);
      res.json(health);
    } catch (err) {
      handleWalletError(res, err);
    }
  });

  // --- Authenticated non-custodial user routes ---
  router.use(requireAuth);

  router.post('/register', (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const address = String(req.body?.address || '').trim();
      const label = typeof req.body?.label === 'string' ? req.body.label : undefined;
      if (!isValidTronAddress(address)) {
        store.addAlert({
          code: 'INVALID_ADDRESS_SUBMITTED',
          severity: 'INFO',
          message: `User ${ctx.user.email} attempted to register an invalid TRON address.`,
          userId: ctx.user.id,
        });
        res.status(400).json({
          error: 'INVALID_ADDRESS',
          message: 'Please provide a valid TRON Base58Check address starting with T (34 characters).',
        });
        return;
      }
      const result = store.registerPublicWallet({
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        address,
        network: adapter.network.id,
        label,
      });
      res.status(result.created ? 201 : 200).json(result);
    } catch (err) {
      handleWalletError(res, err);
    }
  });

  router.get('/my-wallets', (req, res) => {
    const ctx = getReqAuth(req)!;
    const wallets = store.listUserWallets(ctx.user.id, adapter.network.id);
    res.json({ network: adapter.network.id, isTestnet: adapter.network.isTestnet, wallets });
  });

  router.get('/balances', async (req, res) => {
    try {
      const address = String(req.query.address || '').trim();
      const force = req.query.force === '1';
      if (!isValidTronAddress(address)) {
        res.status(400).json({
          error: 'INVALID_ADDRESS',
          message: 'Invalid TRON Base58Check address.',
        });
        return;
      }
      const balances = await adapter.getAccountBalances(address, force);
      res.json(balances);
    } catch (err) {
      handleWalletError(res, err);
    }
  });

  router.get('/deposits', async (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const address = String(req.query.address || '').trim();
      const force = req.query.force === '1';
      if (!isValidTronAddress(address)) {
        res.status(400).json({
          error: 'INVALID_ADDRESS',
          message: 'Invalid TRON Base58Check address.',
        });
        return;
      }
      const knownTxIds = store.getKnownTxIds(adapter.network.id);
      const data = await adapter.getIncomingTrc20Transfers(address, knownTxIds, 25, force);

      // Persist newly discovered verified incoming deposits as public metadata only.
      for (const tx of data.transfers) {
        if (tx.recipientVerified && tx.contractVerified && !knownTxIds.has(tx.txId)) {
          store.recordTransaction({
            txId: tx.txId,
            userId: ctx.user.id,
            userEmail: ctx.user.email,
            network: adapter.network.id,
            direction: 'DEPOSIT',
            from: tx.from,
            to: tx.to,
            amountUsdt: tx.amountUsdt,
            amountUnits: tx.amountUnits,
            contractAddress: tx.contractAddress,
            contractVerified: tx.contractVerified,
            feeTrxEstimated: 0,
            status: tx.status,
          });
          knownTxIds.add(tx.txId);
        }
      }

      res.json(data);
    } catch (err) {
      handleWalletError(res, err);
    }
  });

  router.post('/withdraw/prepare', async (req, res) => {
    try {
      const from = String(req.body?.from || '').trim();
      const to = String(req.body?.to || '').trim();
      const amountRaw = req.body?.amountUsdt;

      if (!isValidTronAddress(from)) {
        res.status(400).json({
          error: 'INVALID_SENDER_ADDRESS',
          message: 'Sender TRON address is invalid.',
        });
        return;
      }
      if (!isValidTronAddress(to)) {
        res.status(400).json({
          error: 'INVALID_RECIPIENT_ADDRESS',
          message: 'Recipient TRON address failed Base58Check validation.',
        });
        return;
      }
      if (from === to) {
        res.status(400).json({
          error: 'SELF_TRANSFER_BLOCKED',
          message: 'Recipient address cannot be the same as the sender address.',
        });
        return;
      }

      const amountUnits = parseUsdtToUnits(amountRaw);
      const feeEstimate = await adapter.estimateTrc20Transfer(from, to, amountUnits);
      const unsignedTx = await adapter.buildUnsignedTrc20Transfer(from, to, amountUnits);

      const response: WithdrawPrepareResponseDto = {
        network: adapter.network.id,
        isTestnet: adapter.network.isTestnet,
        from,
        to,
        amountUsdt: formatUnitsToUsdt(amountUnits),
        amountUnits: amountUnits.toString(),
        contractAddress: adapter.network.usdtContractAddress,
        contractVerified: isOfficialUsdtContract(
          adapter.network.id,
          adapter.network.usdtContractAddress,
          adapter.network.usdtContractAddress,
        ),
        feeEstimate,
        unsignedTx,
        preparedAtUtc: new Date().toISOString(),
        warning:
          'Verify the recipient address, amount, and TRX fee estimate carefully before confirming and signing locally on your device.',
      };
      res.json(response);
    } catch (err) {
      handleWalletError(res, err);
    }
  });

  router.post('/withdraw/broadcast', async (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const signedTx = req.body?.signedTx as SignedTronTransactionPayload | undefined;
      const from = String(req.body?.from || '').trim();
      const to = String(req.body?.to || '').trim();
      const amountUnitsStr = String(req.body?.amountUnits || '0');
      const feeTrxEstimated = Number(req.body?.feeTrxEstimated || 0);

      if (!signedTx || !signedTx.txID || !Array.isArray(signedTx.signature) || signedTx.signature.length === 0) {
        res.status(400).json({
          error: 'INVALID_SIGNED_TX',
          message: 'Locally signed transaction payload is required.',
        });
        return;
      }
      if (!isValidTronAddress(from) || !isValidTronAddress(to)) {
        res.status(400).json({
          error: 'INVALID_ADDRESS',
          message: 'Invalid sender or recipient TRON address.',
        });
        return;
      }

      const result = await adapter.broadcastSignedTransaction(signedTx);
      const amountUnitsBig = /^\d+$/.test(amountUnitsStr) ? BigInt(amountUnitsStr) : 0n;

      const { record, duplicate } = store.recordTransaction({
        txId: result.txId,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        network: adapter.network.id,
        direction: 'WITHDRAWAL',
        from,
        to,
        amountUsdt: formatUnitsToUsdt(amountUnitsBig),
        amountUnits: amountUnitsBig.toString(),
        contractAddress: adapter.network.usdtContractAddress,
        contractVerified: true,
        feeTrxEstimated: Number.isFinite(feeTrxEstimated) ? feeTrxEstimated : 0,
        status: result.success ? 'PENDING' : 'FAILED',
        errorMessage: result.errorMessage,
      });

      if (!result.success) {
        store.addAlert({
          code: 'BROADCAST_FAILED',
          severity: 'WARN',
          message: `Withdrawal broadcast failed for ${ctx.user.email}: ${result.errorMessage || 'rejected'}`,
          userId: ctx.user.id,
          txId: result.txId,
        });
      }

      res.status(result.success ? 200 : 400).json({
        success: result.success,
        duplicate,
        txId: result.txId,
        errorMessage: result.errorMessage,
        record,
      });
    } catch (err) {
      handleWalletError(res, err);
    }
  });

  router.get('/tx/:txId', async (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const txId = String(req.params.txId || '').trim();
      const lookup = await adapter.getTransactionStatus(txId);
      const existing = store.getTransactionByTxId(txId, adapter.network.id);
      if (existing && (existing.userId === ctx.user.id || ctx.user.role === 'ADMIN')) {
        store.updateTransactionStatus(
          txId,
          adapter.network.id,
          lookup.status,
          lookup.errorMessage,
        );
      }
      res.json({
        ...lookup,
        network: adapter.network.id,
        isTestnet: adapter.network.isTestnet,
      });
    } catch (err) {
      handleWalletError(res, err);
    }
  });

  router.get('/transactions', (req, res) => {
    const ctx = getReqAuth(req)!;
    const transactions = store.listUserTransactions(ctx.user.id, adapter.network.id);
    res.json({
      network: adapter.network.id,
      isTestnet: adapter.network.isTestnet,
      transactions,
    });
  });

  // --- Admin-only wallet monitoring & commission configuration (ZERO access to customer keys) ---
  router.get('/admin/overview', requireAdmin, async (_req, res) => {
    try {
      const health = await adapter.getHealth(false);
      res.json(store.getAdminOverview(adapter.network.id, adapter.network.isTestnet, health));
    } catch (err) {
      handleWalletError(res, err);
    }
  });

  router.put('/admin/commission', requireAdmin, (req, res) => {
    try {
      const ctx = getReqAuth(req)!;
      const feeRecipientAddress = String(req.body?.feeRecipientAddress || '').trim();
      if (feeRecipientAddress && !isValidTronAddress(feeRecipientAddress)) {
        res.status(400).json({
          error: 'INVALID_FEE_ADDRESS',
          message: 'Commission recipient address must be a valid TRON Base58Check address.',
        });
        return;
      }
      const updated = store.updateCommissionConfig({
        enabled: Boolean(req.body?.enabled),
        percent: Number(req.body?.percent ?? 0),
        minFeeUsdt: Number(req.body?.minFeeUsdt ?? 0),
        feeRecipientAddress,
        legalAuthorizationConfirmed: Boolean(req.body?.legalAuthorizationConfirmed),
        updatedBy: ctx.user.email,
      });
      res.json({ commission: updated });
    } catch (err) {
      handleWalletError(res, err);
    }
  });

  router.post('/admin/alerts/resolve', requireAdmin, (req, res) => {
    const ctx = getReqAuth(req)!;
    const alertId = String(req.body?.alertId || '').trim();
    const updated = store.resolveAlert(alertId, ctx.user.email);
    if (!updated) {
      res.status(404).json({ error: 'ALERT_NOT_FOUND', message: 'Security alert not found.' });
      return;
    }
    res.json({ alert: updated });
  });

  return { router, adapter, store };
}
