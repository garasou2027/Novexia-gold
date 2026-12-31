import express, { type Request, type Response, type Router } from 'express';
import { getReqAuth, requireAdmin, requireAuth } from '../saas/authMiddleware.ts';
import { saasStore } from '../saas/store.ts';
import { miniWalletStore } from '../miniWallet/miniWalletStore.ts';

function isValidNetwork(value: unknown): value is 'TRC20' | 'BEP20' | 'ERC20' {
  return value === 'TRC20' || value === 'BEP20' || value === 'ERC20';
}

export function createMiniWalletRouter(): Router {
  const router = express.Router();

  router.get('/me', requireAuth, (req: Request, res: Response) => {
    const authCtx = getReqAuth(req);
    if (!authCtx) {
      res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Connexion requise.' });
      return;
    }
    const summary = miniWalletStore.getUserSummary(
      authCtx.user.id,
      authCtx.user.email,
      authCtx.user.fullName,
    );
    const depositAddresses = saasStore.getWallets().map((w) => ({
      network: w.network,
      enabled: w.enabled,
      address: w.address,
    }));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ...summary, depositAddresses });
  });

  router.post('/deposit', requireAuth, (req: Request, res: Response) => {
    const authCtx = getReqAuth(req);
    if (!authCtx) {
      res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Connexion requise.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const amountUsdt = Number(body.amountUsdt);
    const network = body.network;
    if (!isValidNetwork(network)) {
      res.status(400).json({ error: 'BAD_NETWORK', message: 'Réseau invalide (TRC20, BEP20 ou ERC20).' });
      return;
    }
    const configured = saasStore.getWallet(network);
    const address = configured?.address || '';
    try {
      const result = miniWalletStore.createDepositRequest({
        userId: authCtx.user.id,
        userEmail: authCtx.user.email,
        userName: authCtx.user.fullName,
        amountUsdt,
        network,
        address,
        txRef: typeof body.txRef === 'string' ? body.txRef : '',
        note: typeof body.note === 'string' ? body.note : undefined,
      });
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: 'DEPOSIT_FAILED',
        message: err instanceof Error ? err.message : 'Erreur lors de la demande de dépôt.',
      });
    }
  });

  router.post('/withdraw', requireAuth, (req: Request, res: Response) => {
    const authCtx = getReqAuth(req);
    if (!authCtx) {
      res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Connexion requise.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const amountUsdt = Number(body.amountUsdt);
    const network = body.network;
    if (!isValidNetwork(network)) {
      res.status(400).json({ error: 'BAD_NETWORK', message: 'Réseau invalide (TRC20, BEP20 ou ERC20).' });
      return;
    }
    const destinationAddress = typeof body.destinationAddress === 'string' ? body.destinationAddress : '';
    try {
      const result = miniWalletStore.createWithdrawalRequest({
        userId: authCtx.user.id,
        userEmail: authCtx.user.email,
        userName: authCtx.user.fullName,
        amountUsdt,
        network,
        destinationAddress,
        note: typeof body.note === 'string' ? body.note : undefined,
      });
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: 'WITHDRAW_FAILED',
        message: err instanceof Error ? err.message : 'Erreur lors de la demande de retrait.',
      });
    }
  });

  router.get('/admin/overview', requireAdmin, (_req: Request, res: Response) => {
    const knownUsers = saasStore.listUsers().map((u) => ({
      id: u.id,
      email: u.email,
      fullName: u.fullName,
    }));
    const overview = miniWalletStore.getAdminOverview(knownUsers);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ...overview });
  });

  router.post('/admin/transactions/:txId/review', requireAdmin, (req: Request, res: Response) => {
    const authCtx = getReqAuth(req);
    const txId = String(req.params.txId ?? '');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const decision = body.decision === 'APPROVE' ? 'APPROVE' : body.decision === 'REJECT' ? 'REJECT' : null;
    if (!decision) {
      res.status(400).json({ error: 'BAD_DECISION', message: 'Décision attendue : APPROVE ou REJECT.' });
      return;
    }
    try {
      const result = miniWalletStore.reviewTransaction({
        txId,
        decision,
        adminEmail: authCtx?.user.email ?? 'admin',
        note: typeof body.note === 'string' ? body.note : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: 'REVIEW_FAILED',
        message: err instanceof Error ? err.message : 'Erreur lors de la validation.',
      });
    }
  });

  router.post('/admin/adjust', requireAdmin, (req: Request, res: Response) => {
    const authCtx = getReqAuth(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const direction = body.direction === 'CREDIT' ? 'CREDIT' : body.direction === 'DEBIT' ? 'DEBIT' : null;
    const amountUsdt = Number(body.amountUsdt);
    if (!userId || !direction) {
      res.status(400).json({ error: 'BAD_REQUEST', message: 'userId et direction (CREDIT/DEBIT) requis.' });
      return;
    }
    const targetUser = saasStore.listUsers().find((u) => u.id === userId);
    try {
      const result = miniWalletStore.adminAdjustBalance({
        userId,
        userEmail: targetUser?.email ?? (typeof body.userEmail === 'string' ? body.userEmail : userId),
        userName: targetUser?.fullName ?? (typeof body.userName === 'string' ? body.userName : userId),
        direction,
        amountUsdt,
        adminEmail: authCtx?.user.email ?? 'admin',
        note: typeof body.note === 'string' ? body.note : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: 'ADJUST_FAILED',
        message: err instanceof Error ? err.message : 'Impossible d’ajuster le solde.',
      });
    }
  });

  return router;
}
