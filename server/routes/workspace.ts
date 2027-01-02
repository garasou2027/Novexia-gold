import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { verifyFirebaseIdToken } from '../firebase/verifyToken.ts';
import { extractAuthContext } from '../saas/authMiddleware.ts';
import { parseBearerToken, verifyCsrfForCookieMutation } from '../saas/security.ts';
import { WorkspaceError, workspaceStore } from '../workspace/workspaceStore.ts';

interface WorkspaceAuth {
  uid: string;
  email: string;
  source: 'firebase_id_token' | 'saas_session';
}

const workspaceAuthMap = new WeakMap<Request, WorkspaceAuth>();

async function requireWorkspaceAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const bearer = parseBearerToken(req);
  if (bearer) {
    // 1. Check SaaS session token first
    const saasCtx = extractAuthContext(req);
    if (saasCtx && !saasCtx.viaCookie) {
      if (saasCtx.user.accountStatus === 'SUSPENDED') {
        res.status(403).json({ error: 'ACCOUNT_SUSPENDED', message: 'Votre compte est suspendu.' });
        return;
      }
      workspaceAuthMap.set(req, { uid: saasCtx.user.id, email: saasCtx.user.email, source: 'saas_session' });
      next();
      return;
    }

    // 2. Otherwise cryptographically verify Firebase ID token (RS256, aud, iss, exp)
    const fb = await verifyFirebaseIdToken(bearer);
    if (fb) {
      workspaceAuthMap.set(req, { uid: fb.uid, email: fb.email, source: 'firebase_id_token' });
      next();
      return;
    }

    res.status(401).json({ error: 'INVALID_TOKEN', message: 'Jeton d’authentification invalide ou expiré.' });
    return;
  }

  // 3. Cookie session fallback with CSRF protection on mutations
  const cookieCtx = extractAuthContext(req);
  if (cookieCtx) {
    if (cookieCtx.viaCookie && !verifyCsrfForCookieMutation(req)) {
      res.status(403).json({ error: 'CSRF_BLOCKED', message: 'Requête bloquée par la protection anti-CSRF.' });
      return;
    }
    if (cookieCtx.user.accountStatus === 'SUSPENDED') {
      res.status(403).json({ error: 'ACCOUNT_SUSPENDED', message: 'Votre compte est suspendu.' });
      return;
    }
    workspaceAuthMap.set(req, { uid: cookieCtx.user.id, email: cookieCtx.user.email, source: 'saas_session' });
    next();
    return;
  }

  res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Connexion requise pour accéder à cet espace.' });
}

function handleErr(res: Response, err: unknown): void {
  if (err instanceof WorkspaceError) {
    res.status(err.status).json({ error: err.code, message: err.message });
    return;
  }
  res.status(400).json({
    error: 'WORKSPACE_ERROR',
    message: err instanceof Error ? err.message : 'Erreur lors du traitement.',
  });
}

export function createWorkspaceRouter(): Router {
  const router = express.Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  router.use(requireWorkspaceAuth);

  // Settings
  router.get('/settings', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    res.json({ ok: true, settings: workspaceStore.getSettings(auth.uid) });
  });

  router.put('/settings', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      const settings = workspaceStore.saveSettings(auth.uid, (req.body ?? {}) as Record<string, unknown>);
      res.json({ ok: true, settings });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Trading Accounts (non-secret metadata only)
  router.get('/accounts', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    res.json({ ok: true, accounts: workspaceStore.listAccounts(auth.uid) });
  });

  router.get('/accounts/:id', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      res.json({ ok: true, account: workspaceStore.getAccount(auth.uid, String(req.params.id)) });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/accounts', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      const account = workspaceStore.createAccount(auth.uid, (req.body ?? {}) as Record<string, unknown>);
      res.status(201).json({ ok: true, account });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.put('/accounts/:id', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      const account = workspaceStore.updateAccount(auth.uid, String(req.params.id), (req.body ?? {}) as Record<string, unknown>);
      res.json({ ok: true, account });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.delete('/accounts/:id', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      workspaceStore.deleteAccount(auth.uid, String(req.params.id));
      res.json({ ok: true, deleted: true });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Trade Plans
  router.get('/plans', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    res.json({ ok: true, plans: workspaceStore.listPlans(auth.uid) });
  });

  router.get('/plans/:id', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      res.json({ ok: true, plan: workspaceStore.getPlan(auth.uid, String(req.params.id)) });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/plans', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      const plan = workspaceStore.createPlan(auth.uid, (req.body ?? {}) as Record<string, unknown>);
      res.status(201).json({ ok: true, plan });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.put('/plans/:id', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      const plan = workspaceStore.updatePlan(auth.uid, String(req.params.id), (req.body ?? {}) as Record<string, unknown>);
      res.json({ ok: true, plan });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.delete('/plans/:id', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      workspaceStore.deletePlan(auth.uid, String(req.params.id));
      res.json({ ok: true, deleted: true });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Trading History
  router.get('/history', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    res.json({ ok: true, history: workspaceStore.listTrades(auth.uid) });
  });

  router.post('/history', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      const trade = workspaceStore.createTrade(auth.uid, (req.body ?? {}) as Record<string, unknown>);
      res.status(201).json({ ok: true, trade });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.delete('/history/:id', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      workspaceStore.deleteTrade(auth.uid, String(req.params.id));
      res.json({ ok: true, deleted: true });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Risk Reports
  router.get('/risk-reports', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    res.json({ ok: true, reports: workspaceStore.listReports(auth.uid) });
  });

  router.post('/risk-reports', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      const report = workspaceStore.generateRiskReport(auth.uid, (req.body ?? {}) as Record<string, unknown>);
      res.status(201).json({ ok: true, report });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.delete('/risk-reports/:id', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    try {
      workspaceStore.deleteReport(auth.uid, String(req.params.id));
      res.json({ ok: true, deleted: true });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Export & Delete (Strictly Own Data)
  router.get('/export', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    res.setHeader('Content-Disposition', 'attachment; filename="novexia-user-data.json"');
    res.json({ ok: true, data: workspaceStore.exportUserWorkspace(auth.uid) });
  });

  router.delete('/account-data', (req: Request, res: Response) => {
    const auth = workspaceAuthMap.get(req)!;
    const result = workspaceStore.deleteUserWorkspace(auth.uid);
    res.json({ ok: true, ...result });
  });

  return router;
}
