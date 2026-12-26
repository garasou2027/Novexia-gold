import express, { type Request, type Response, type Router } from 'express';
import QRCode from 'qrcode';
import {
  AD_FREE_PRICE_USD,
  DAILY_FREE_SIGNAL_ATTEMPTS,
  EXTRA_CRYPTO_ASSETS,
  MAX_DAILY_AD_REWARDS,
  OFFICIAL_USDT_CONTRACTS,
  PREMIUM_PRICE_USD,
  SUBSCRIPTION_DURATION_DAYS,
  USDT_NETWORKS,
  type AccountStatus,
  type AdMobSettingsDto,
  type ExtraCryptoAsset,
  type GoldTransactionType,
  type PaymentInvoiceDto,
  type UsdtNetwork,
} from '../../src/saas/types.ts';
import {
  clampAdFrequency,
  isValidAdMobMode,
  validateAdMobAppId,
  validateAdMobUnitId,
  validateProductionAdMobPatch,
} from './admob.ts';
import { verifyAdMobSsvCallback } from './admobSsv.ts';
import { isValidTimeframe } from '../../src/xauusd/timeframes.ts';
import { logger } from '../logger.ts';
import {
  clearSessionCookie,
  extractAuthContext,
  getReqAuth,
  requireAdmin,
  requireAuth,
  setSessionCookie,
} from './authMiddleware.ts';
import { verifyUsdtOnChain } from './blockchainVerifier.ts';
import {
  MAX_APK_UPLOAD_BYTES,
  formatFileSize,
  isValidApkExtension,
  isValidApkMagicBytes,
  sanitizeApkFilename,
  validateExternalApkUrl,
  validateOfficialSiteUrl,
  verifyRemoteApkExists,
} from './appRelease.ts';
import {
  SlidingRateLimiter,
  normalizeEmail,
  sanitizeText,
  timingSafeEqualStr,
  validateEmail,
  validateExtraCryptoAddress,
  validatePasswordStrength,
  validateTxHash,
  validateWalletAddress,
} from './security.ts';
import { askTradingAssistant } from '../analysis/tradingAssistant.ts';
import { saasStore } from './store.ts';

function isUsdtNetwork(raw: unknown): raw is UsdtNetwork {
  return raw === 'TRC20' || raw === 'BEP20' || raw === 'ERC20';
}

async function buildInvoiceWithQr(inv: PaymentInvoiceDto): Promise<PaymentInvoiceDto> {
  if (!inv.destinationAddress) return inv;
  try {
    const qrCodeDataUrl = await QRCode.toDataURL(inv.destinationAddress, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 240,
      color: { dark: '#0B0E14', light: '#FFFFFF' },
    });
    return { ...inv, qrCodeDataUrl };
  } catch {
    return inv;
  }
}

export function createSaasRouter(): Router {
  const router = express.Router();
  const loginLimiter = new SlidingRateLimiter(8, 15 * 60 * 1000);
  const registerLimiter = new SlidingRateLimiter(10, 60 * 60 * 1000);
  const resetLimiter = new SlidingRateLimiter(5, 30 * 60 * 1000);
  const verifyLimiter = new SlidingRateLimiter(15, 5 * 60 * 1000);
  const deletionReqLimiter = new SlidingRateLimiter(5, 60 * 60 * 1000);
  const assistantLimiter = new SlidingRateLimiter(25, 10 * 60 * 1000);

  router.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Ensure optional env-configured admin exists cleanly if configured
  const envAdminPasscode = (process.env.NOVEXIA_ADMIN_PASSCODE ?? '').trim();
  const envAdminEmail = normalizeEmail(process.env.NOVEXIA_ADMIN_EMAIL?.trim() || 'admin@novexia.local');
  if (envAdminPasscode.length >= 8) {
    saasStore.grantOrEnsureEnvAdmin(envAdminEmail, envAdminPasscode);
  }

  // ── Public Marketing / Status ────────────────────────────────────
  router.get('/overview', (_req: Request, res: Response) => {
    const wallets = saasStore.getWallets();
    res.json({
      brand: 'NOVEXIA GOLD IA',
      instrument: 'XAUUSD — GOLD',
      priceUsd: PREMIUM_PRICE_USD,
      billingType: 'subscription_30d',
      durationDays: SUBSCRIPTION_DURATION_DAYS,
      dailyFreeAttempts: DAILY_FREE_SIGNAL_ATTEMPTS,
      maxDailyAdRewards: MAX_DAILY_AD_REWARDS,
      networks: wallets.map((w) => ({
        network: w.network,
        chainName: w.chainName,
        enabled: w.enabled,
        configured: w.configured,
        tokenContract: w.tokenContract,
      })),
      adminBootstrapRequired: !envAdminPasscode && !saasStore.hasAdminAccount(),
      smtpConfigured: Boolean(process.env.SMTP_HOST?.trim()),
      appDistribution: saasStore.getPublicAppDistribution(),
      adMob: saasStore.getPublicAdMobConfig(),
      paymentsEnabled: saasStore.isPaymentsEnabled(),
      playStoreReadiness: 'IN_REVIEW_NOT_CERTIFIED',
    });
  });

  // Live public payment mode status (synced across all clients without reload/rebuild)
  router.get('/payments/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const settings = saasStore.getPaymentSettings();
    res.json({
      paymentsEnabled: settings.paymentsEnabled,
      updatedAtUtc: settings.updatedAtUtc,
    });
  });

  // Live public AdMob master switch config (synced across all web & APK clients without rebuild)
  router.get('/admob/config', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ adMob: saasStore.getPublicAdMobConfig() });
  });

  // Public Official Android APK Download (NO login or subscription required)
  router.get('/app/download', (_req: Request, res: Response) => {
    const pub = saasStore.getPublicAppDistribution();
    if (!pub.apkEnabled) {
      res.status(503).json({
        error: 'APK_DISABLED',
        message: 'Le téléchargement de l’application Android est temporairement désactivé par l’administrateur.',
      });
      return;
    }
    const file = saasStore.getUploadedApkBuffer();
    if (!file || !pub.apkVerified) {
      res.status(404).json({
        error: 'APK_NOT_FOUND',
        message: 'Aucun fichier APK officiel vérifié n’est disponible au téléchargement.',
      });
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Content-Length', String(file.buffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Novexia-Apk-Sha256', file.sha256);
    res.send(file.buffer);
  });

  // ── Authentication ───────────────────────────────────────────────
  router.post('/auth/register', (req: Request, res: Response) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const rl = registerLimiter.check(`reg:${ip}`);
    if (!rl.allowed) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Trop de tentatives d’inscription. Réessayez dans ${rl.retryAfterSec}s.`,
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    // Honeypot anti-bot field
    if (typeof body.website === 'string' && body.website.trim().length > 0) {
      res.status(400).json({ error: 'BOT_DETECTED', message: 'Inscription refusée.' });
      return;
    }

    const fullName = sanitizeText(body.fullName, 120);
    const email = sanitizeText(body.email, 254);
    const password = typeof body.password === 'string' ? body.password : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

    if (fullName.length < 2) {
      res.status(400).json({ error: 'INVALID_NAME', message: 'Veuillez saisir votre nom complet (minimum 2 caractères).' });
      return;
    }
    if (!validateEmail(email)) {
      res.status(400).json({ error: 'INVALID_EMAIL', message: 'Format d’adresse email invalide.' });
      return;
    }
    const pwCheck = validatePasswordStrength(password);
    if (!pwCheck.valid) {
      res.status(400).json({ error: 'WEAK_PASSWORD', message: pwCheck.reason });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'PASSWORD_MISMATCH', message: 'Les mots de passe ne correspondent pas.' });
      return;
    }

    const result = saasStore.registerUser({ email, fullName, password });
    if ('error' in result) {
      res.status(409).json({ error: 'EMAIL_EXISTS', message: 'Cette adresse email est déjà utilisée.' });
      return;
    }

    const token = saasStore.createSession(result.user.id, req.headers['user-agent'] ?? '');
    setSessionCookie(res, token);

    const smtpConfigured = Boolean(process.env.SMTP_HOST?.trim());
    logger.info(
      'auth',
      `New user registered: ${result.user.email} (SMTP configured: ${smtpConfigured})`,
    );

    res.status(201).json({
      token,
      user: result.user,
      profile: saasStore.getProfile(result.user.id),
      subscription: saasStore.getSubscription(result.user.id),
      notifications: saasStore.listNotifications(result.user.id, 50, result.user.role === 'ADMIN'),
      invoices: saasStore.listUserInvoices(result.user.id),
      emailVerificationNotice: smtpConfigured
        ? 'Un lien de vérification a été envoyé à votre adresse email.'
        : 'Compte créé. La vérification email automatique nécessite la configuration SMTP côté serveur (en attente).',
      // In non-production preview without SMTP, never silently bypass or fake email send
    });
  });

  router.post('/auth/login', (req: Request, res: Response) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const body = req.body as Record<string, unknown>;
    const email = sanitizeText(body.email, 254);
    const password = typeof body.password === 'string' ? body.password : '';
    const normEmail = normalizeEmail(email);

    const rlIp = loginLimiter.check(`login:ip:${ip}`);
    const rlEmail = loginLimiter.check(`login:em:${normEmail}`);
    if (!rlIp.allowed || !rlEmail.allowed) {
      const wait = Math.max(rlIp.retryAfterSec, rlEmail.retryAfterSec);
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Trop de tentatives échouées. Réessayez dans ${wait}s.`,
      });
      return;
    }

    if (!validateEmail(email) || !password) {
      res.status(400).json({ error: 'INVALID_INPUT', message: 'Veuillez saisir un email valide et un mot de passe.' });
      return;
    }

    // Optional env admin override login check
    if (
      envAdminPasscode.length >= 8 &&
      normEmail === envAdminEmail &&
      timingSafeEqualStr(password, envAdminPasscode)
    ) {
      const adm = saasStore.grantOrEnsureEnvAdmin(envAdminEmail, envAdminPasscode);
      loginLimiter.reset(`login:em:${normEmail}`);
      const token = saasStore.createSession(adm.id, req.headers['user-agent'] ?? '');
      setSessionCookie(res, token);
      res.json({
        token,
        user: saasStore.toPublicUser(adm),
        profile: saasStore.getProfile(adm.id),
        subscription: saasStore.getSubscription(adm.id),
        notifications: saasStore.listNotifications(adm.id, 50, true),
        invoices: saasStore.listUserInvoices(adm.id),
      });
      return;
    }

    const resCred = saasStore.verifyCredentials(email, password);
    if ('error' in resCred) {
      if (resCred.error === 'SUSPENDED') {
        res.status(403).json({
          error: 'ACCOUNT_SUSPENDED',
          message: 'Ce compte a été suspendu par l’administrateur.',
        });
        return;
      }
      res.status(401).json({
        error: 'INVALID_CREDENTIALS',
        message: 'Email ou mot de passe incorrect.',
      });
      return;
    }

    loginLimiter.reset(`login:em:${normEmail}`);
    const token = saasStore.createSession(resCred.user.id, req.headers['user-agent'] ?? '');
    setSessionCookie(res, token);
    res.json({
      token,
      user: saasStore.toPublicUser(resCred.user),
      profile: saasStore.getProfile(resCred.user.id),
      subscription: saasStore.getSubscription(resCred.user.id),
      notifications: saasStore.listNotifications(resCred.user.id, 50, resCred.user.role === 'ADMIN'),
      invoices: saasStore.listUserInvoices(resCred.user.id),
    });
  });

  // Verify Google Sign-In ID token via Firebase Identity Toolkit public REST lookup
  router.post('/auth/google', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const idToken = typeof body.idToken === 'string' ? body.idToken.trim() : '';
    if (idToken.length < 40) {
      res.status(400).json({ error: 'INVALID_TOKEN', message: 'Jeton Google invalide.' });
      return;
    }
    try {
      const cfgResp = await import('../../firebase-applet-config.json', { with: { type: 'json' } });
      const apiKey = cfgResp.default.apiKey;
      const lookup = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
        },
      );
      if (!lookup.ok) {
        res.status(401).json({ error: 'TOKEN_REJECTED', message: 'Jeton Google refusé par Firebase.' });
        return;
      }
      const data = (await lookup.json()) as {
        users?: Array<{ localId?: string; email?: string; displayName?: string; emailVerified?: boolean }>;
      };
      const fbUser = data.users?.[0];
      if (!fbUser?.email || !fbUser.localId) {
        res.status(401).json({ error: 'TOKEN_INVALID', message: 'Profil Google introuvable.' });
        return;
      }
      const user = saasStore.upsertGoogleUser({
        email: fbUser.email,
        fullName: fbUser.displayName ?? '',
        sub: fbUser.localId,
        emailVerified: Boolean(fbUser.emailVerified),
      });
      if (user.accountStatus === 'SUSPENDED') {
        res.status(403).json({ error: 'ACCOUNT_SUSPENDED', message: 'Ce compte a été suspendu.' });
        return;
      }
      const token = saasStore.createSession(user.id, req.headers['user-agent'] ?? '');
      setSessionCookie(res, token);
      res.json({
        token,
        user: saasStore.toPublicUser(user),
        profile: saasStore.getProfile(user.id),
        subscription: saasStore.getSubscription(user.id),
        notifications: saasStore.listNotifications(user.id, 50, user.role === 'ADMIN'),
        invoices: saasStore.listUserInvoices(user.id),
      });
    } catch {
      res.status(502).json({ error: 'AUTH_PROVIDER_ERROR', message: 'Impossible de vérifier le compte Google pour le moment.' });
    }
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      saasStore.revokeSession(auth.slice(7).trim());
    }
    const cookieHeader = req.headers.cookie ?? '';
    const match = cookieHeader.match(/novexia_session=([^;]+)/);
    if (match?.[1]) {
      saasStore.revokeSession(decodeURIComponent(match[1]));
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.get('/auth/session', async (req: Request, res: Response) => {
    const ctx = extractAuthContext(req);
    if (!ctx) {
      res.json({ authenticated: false });
      return;
    }
    const rawInvoices = saasStore.listUserInvoices(ctx.user.id);
    const invoices = await Promise.all(
      rawInvoices.map((inv, idx) => (idx < 3 && inv.status !== 'CONFIRMED' ? buildInvoiceWithQr(inv) : inv)),
    );
    res.json({
      authenticated: true,
      user: ctx.user,
      profile: saasStore.getProfile(ctx.user.id),
      subscription: ctx.subscription,
      notifications: saasStore.listNotifications(ctx.user.id, 50, ctx.user.role === 'ADMIN'),
      invoices,
    });
  });

  router.get('/auth/me', requireAuth, async (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const rawInvoices = saasStore.listUserInvoices(ctx.user.id);
    const invoices = await Promise.all(
      rawInvoices.map((inv, idx) => (idx < 3 && inv.status !== 'CONFIRMED' ? buildInvoiceWithQr(inv) : inv)),
    );
    res.json({
      user: ctx.user,
      profile: saasStore.getProfile(ctx.user.id),
      subscription: ctx.subscription,
      notifications: saasStore.listNotifications(ctx.user.id, 50, ctx.user.role === 'ADMIN'),
      invoices,
    });
  });

  router.post('/auth/verify-email', (req: Request, res: Response) => {
    const token = sanitizeText((req.body as Record<string, unknown>).token, 128);
    if (!token) {
      res.status(400).json({ error: 'MISSING_TOKEN', message: 'Jeton de vérification manquant.' });
      return;
    }
    const updated = saasStore.verifyEmailByToken(token);
    if (!updated) {
      res.status(400).json({ error: 'INVALID_TOKEN', message: 'Jeton de vérification invalide ou déjà utilisé.' });
      return;
    }
    res.json({ ok: true, user: updated });
  });

  router.post('/auth/forgot-password', (req: Request, res: Response) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const rl = resetLimiter.check(`rst:${ip}`);
    if (!rl.allowed) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Trop de demandes de réinitialisation. Réessayez dans ${rl.retryAfterSec}s.`,
      });
      return;
    }
    const email = sanitizeText((req.body as Record<string, unknown>).email, 254);
    if (!validateEmail(email)) {
      res.status(400).json({ error: 'INVALID_EMAIL', message: 'Veuillez saisir une adresse email valide.' });
      return;
    }

    const created = saasStore.createPasswordResetToken(email);
    const smtpConfigured = Boolean(process.env.SMTP_HOST?.trim());
    if (created) {
      logger.info(
        'auth',
        `Password reset token issued for ${created.user.email} (expires in 30m, SMTP=${smtpConfigured}).`,
      );
    }
    // Always return generic message to avoid user enumeration
    res.json({
      ok: true,
      smtpConfigured,
      message: smtpConfigured
        ? 'Si cette adresse existe, un lien de réinitialisation valable 30 minutes vient d’être envoyé.'
        : 'Demande enregistrée (valable 30 min). L’envoi automatique par email requiert la configuration SMTP côté serveur (SMTP_HOST).',
    });
  });

  router.post('/auth/reset-password', (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const token = sanitizeText(body.token, 128);
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

    if (!token) {
      res.status(400).json({ error: 'MISSING_TOKEN', message: 'Lien ou jeton de réinitialisation manquant.' });
      return;
    }
    const pwCheck = validatePasswordStrength(newPassword);
    if (!pwCheck.valid) {
      res.status(400).json({ error: 'WEAK_PASSWORD', message: pwCheck.reason });
      return;
    }
    if (newPassword !== confirmPassword) {
      res.status(400).json({ error: 'PASSWORD_MISMATCH', message: 'Les mots de passe ne correspondent pas.' });
      return;
    }
    const result = saasStore.consumePasswordResetToken(token, newPassword);
    if ('error' in result) {
      res.status(400).json({ error: 'INVALID_OR_EXPIRED', message: 'Lien de réinitialisation invalide ou expiré.' });
      return;
    }
    res.json({ ok: true, message: 'Mot de passe mis à jour. Vous pouvez maintenant vous connecter.' });
  });

  // ── Profile & Notifications ──────────────────────────────────────
  router.put('/profile', requireAuth, (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const body = req.body as Record<string, unknown>;
    const displayName = sanitizeText(body.displayName, 120);
    const timezone = sanitizeText(body.timezone, 64);
    const rawTf = typeof body.preferredTimeframe === 'string' ? body.preferredTimeframe : undefined;
    if (rawTf && !isValidTimeframe(rawTf)) {
      res.status(400).json({ error: 'INVALID_TF', message: 'Unité de temps invalide.' });
      return;
    }
    const updated = saasStore.updateProfile(ctx.user.id, {
      ...(displayName ? { displayName } : {}),
      ...(timezone ? { timezone } : {}),
      ...(rawTf ? { preferredTimeframe: rawTf } : {}),
    });
    res.json({ profile: updated });
  });

  router.get('/notifications', requireAuth, (req: Request, res: Response) => {
    const user = getReqAuth(req)!.user;
    const notifications = saasStore.listNotifications(user.id, 50, user.role === 'ADMIN');
    const unreadCount = notifications.filter((n) => !n.read).length;
    res.json({ notifications, unreadCount });
  });

  router.post('/notifications/:id/read', requireAuth, (req: Request, res: Response) => {
    const ok = saasStore.markNotificationRead(getReqAuth(req)!.user.id, String(req.params.id));
    res.json({ ok });
  });

  router.post('/notifications/read-all', requireAuth, (req: Request, res: Response) => {
    saasStore.markAllNotificationsRead(getReqAuth(req)!.user.id);
    res.json({ ok: true });
  });

  router.get('/signals', requireAuth, (req: Request, res: Response) => {
    res.json({ signals: saasStore.listUserSignals(getReqAuth(req)!.user.id, 50) });
  });

  // ── USDT Payment Routes ──────────────────────────────────────────
  router.get('/payments/networks', requireAuth, (_req: Request, res: Response) => {
    const wallets = saasStore.getWallets();
    res.json({
      paymentsEnabled: saasStore.isPaymentsEnabled(),
      priceUsd: PREMIUM_PRICE_USD,
      billingType: 'subscription_30d',
      durationDays: SUBSCRIPTION_DURATION_DAYS,
      networks: wallets.map((w) => ({
        network: w.network,
        chainName: w.chainName,
        enabled: w.enabled,
        configured: w.configured,
        address: w.configured && w.enabled ? w.address : '',
        tokenContract: w.tokenContract,
        minConfirmations: w.minConfirmations,
      })),
    });
  });

  // ── Manual Payment Proof Requests (Never auto-activates!) ────────
  router.get('/payments/manual-requests', requireAuth, (req: Request, res: Response) => {
    res.json({ requests: saasStore.listUserManualRequests(getReqAuth(req)!.user.id) });
  });

  router.post('/payments/manual-requests', requireAuth, async (req: Request, res: Response) => {
    if (!saasStore.isPaymentsEnabled()) {
      res.status(409).json({
        error: 'PAYMENTS_DISABLED',
        message: 'Les paiements sont actuellement désactivés : tout l’accès est gratuit.',
      });
      return;
    }
    const ctx = getReqAuth(req)!;
    const rl = verifyLimiter.check(`mpr:${ctx.user.id}`);
    if (!rl.allowed) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Trop de demandes envoyées. Veuillez patienter ${rl.retryAfterSec}s.`,
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    if (!isUsdtNetwork(body.network)) {
      res.status(400).json({ error: 'INVALID_NETWORK', message: 'Réseau invalide. Choisissez TRC20, BEP20 ou ERC20.' });
      return;
    }
    const rawTxId = sanitizeText(body.txId, 128);
    const txCheck = validateTxHash(body.network, rawTxId);
    if (!txCheck.valid) {
      res.status(400).json({ error: 'INVALID_TXID', message: txCheck.reason });
      return;
    }

    const rawSender = sanitizeText(body.senderWalletAddress, 128);
    if (rawSender) {
      const senderCheck = validateWalletAddress(body.network, rawSender);
      if (!senderCheck.valid) {
        res.status(400).json({
          error: 'INVALID_SENDER_WALLET',
          message: senderCheck.reason || `Invalid sending wallet address for ${body.network}.`,
        });
        return;
      }
    }

    let submittedAmountUsdt: number | null = PREMIUM_PRICE_USD;
    if (body.submittedAmountUsdt !== undefined && body.submittedAmountUsdt !== null && body.submittedAmountUsdt !== '') {
      const parsedAmount = Number(body.submittedAmountUsdt);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        res.status(400).json({ error: 'INVALID_AMOUNT', message: 'Please enter a valid payment amount in USDT.' });
        return;
      }
      if (parsedAmount < PREMIUM_PRICE_USD) {
        res.status(400).json({
          error: 'UNDERPAYMENT',
          message: `Minimum required payment is exactly ${PREMIUM_PRICE_USD.toFixed(2)} USDT. Underpayments cannot activate PREMIUM.`,
        });
        return;
      }
      submittedAmountUsdt = parsedAmount;
    }

    const created = saasStore.createManualPaymentRequest({
      userId: ctx.user.id,
      network: body.network,
      txId: txCheck.normalized,
      senderWalletAddress: rawSender || null,
      submittedAmountUsdt,
    });
    if ('error' in created) {
      if (created.error === 'NETWORK_UNAVAILABLE') {
        res.status(503).json({
          error: 'NETWORK_UNAVAILABLE',
          message: `The ${body.network} receiving wallet is not configured yet.`,
        });
        return;
      }
      if (created.error === 'UNDERPAYMENT') {
        res.status(400).json({
          error: 'UNDERPAYMENT',
          message: `Payment amount must be at least ${PREMIUM_PRICE_USD.toFixed(2)} USDT.`,
        });
        return;
      }
      if (created.error === 'TX_ALREADY_USED') {
        res.status(409).json({
          error: 'TX_ALREADY_USED',
          message: 'This transaction hash has already been used for a PREMIUM subscription.',
        });
        return;
      }
      if (created.error === 'DUPLICATE_PENDING') {
        res.status(409).json({
          error: 'DUPLICATE_PENDING',
          message: 'A request with this transaction hash is already pending verification.',
        });
        return;
      }
      res.status(404).json({ error: 'USER_NOT_FOUND', message: 'Account not found.' });
      return;
    }

    // Attempt honest server-side on-chain check right away (NEVER auto-approves!)
    let latestRequest = created.request;
    if (process.env.NOVEXIA_DISABLE_DISK_STORE !== '1') {
      try {
        const wallet = saasStore.getWallet(body.network);
        const check = await verifyUsdtOnChain({
          network: body.network,
          txHash: txCheck.normalized,
          expectedRecipient: latestRequest.walletAddress,
          expectedAmountUsdt: latestRequest.amountUsdt,
          minConfirmations: wallet.minConfirmations,
        });
        const checked = saasStore.recordManualRequestChainCheck(latestRequest.id, {
          status: check.status,
          summary: check.summary,
          confirmations: check.confirmations,
          amountUsdt: check.amountUsdt,
        });
        if (checked) latestRequest = checked;
      } catch {
        // Keep honest NOT_CHECKED status if RPC temporarily unreachable
      }
    }

    res.status(201).json({
      request: latestRequest,
      subscription: created.subscription,
      message: 'Preuve de paiement enregistrée. Statut : EN ATTENTE de validation par l’administrateur.',
    });
  });

  router.post('/payments/invoices', requireAuth, async (req: Request, res: Response) => {
    if (!saasStore.isPaymentsEnabled()) {
      res.status(409).json({
        error: 'PAYMENTS_DISABLED',
        message: 'Les paiements sont actuellement désactivés : tout l’accès est gratuit.',
      });
      return;
    }
    const body = req.body as Record<string, unknown>;
    if (!isUsdtNetwork(body.network)) {
      res.status(400).json({ error: 'INVALID_NETWORK', message: 'Réseau invalide. Choisissez TRC20, BEP20 ou ERC20.' });
      return;
    }
    const created = saasStore.createInvoice(getReqAuth(req)!.user.id, body.network);
    if ('error' in created) {
      res.status(503).json({
        error: 'NETWORK_UNAVAILABLE',
        message: `Le paiement USDT ${body.network} n’est pas encore configuré par l’administrateur. Aucune adresse fictive ne sera affichée.`,
      });
      return;
    }
    const withQr = await buildInvoiceWithQr(created.invoice);
    res.status(201).json({
      invoice: withQr,
      subscription: saasStore.getSubscription(getReqAuth(req)!.user.id),
    });
  });

  router.get('/payments/invoices', requireAuth, async (req: Request, res: Response) => {
    const raw = saasStore.listUserInvoices(getReqAuth(req)!.user.id);
    const invoices = await Promise.all(
      raw.map((inv, idx) => (idx < 3 && inv.status !== 'CONFIRMED' ? buildInvoiceWithQr(inv) : inv)),
    );
    res.json({ invoices });
  });

  router.post('/payments/invoices/:id/verify', requireAuth, async (req: Request, res: Response) => {
    const ctx = getReqAuth(req)!;
    const rl = verifyLimiter.check(`ver:${ctx.user.id}`);
    if (!rl.allowed) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Veuillez patienter ${rl.retryAfterSec}s avant une nouvelle vérification blockchain.`,
      });
      return;
    }

    const invoiceId = String(req.params.id);
    const inv = saasStore.getInvoiceById(invoiceId);
    if (!inv || (inv.userId !== ctx.user.id && ctx.user.role !== 'ADMIN')) {
      res.status(404).json({ error: 'INVOICE_NOT_FOUND', message: 'Facture introuvable.' });
      return;
    }

    const rawTxHash = sanitizeText((req.body as Record<string, unknown>).txHash, 128);
    const txCheck = validateTxHash(inv.network, rawTxHash);
    if (!txCheck.valid) {
      res.status(400).json({ error: 'INVALID_TX_HASH', message: txCheck.reason });
      return;
    }

    if (inv.status !== 'CONFIRMED' && saasStore.isTxAlreadyUsed(inv.network, txCheck.normalized)) {
      res.status(409).json({
        error: 'TX_ALREADY_USED',
        message: 'Cette transaction blockchain a déjà été utilisée pour activer un autre abonnement.',
      });
      return;
    }

    const wallet = saasStore.getWallet(inv.network);
    const check = await verifyUsdtOnChain({
      network: inv.network,
      txHash: txCheck.normalized,
      expectedRecipient: inv.destinationAddress,
      expectedAmountUsdt: inv.expectedAmountUsdt,
      minConfirmations: wallet.minConfirmations,
    });

    const recorded = saasStore.recordPaymentVerification({
      invoiceId: inv.id,
      network: inv.network,
      txHash: txCheck.normalized,
      fromAddress: check.fromAddress,
      toAddress: check.toAddress,
      amountUsdt: check.amountUsdt,
      confirmations: check.confirmations,
      blockNumber: check.blockNumber,
      status: check.status,
      summary: check.summary,
    });

    const withQr = await buildInvoiceWithQr(recorded.invoice);
    res.status(recorded.ok ? 200 : check.status === 'PENDING_VERIFICATION' ? 202 : 400).json({
      ok: recorded.ok,
      verificationStatus: check.status,
      message: check.summary,
      confirmations: check.confirmations,
      amountUsdt: check.amountUsdt,
      invoice: withQr,
      subscription: recorded.subscription,
    });
  });

  // ── First-Run Admin Setup / Claim (Locks Permanently) ────────────
  router.get('/admin/bootstrap-status', (_req: Request, res: Response) => {
    res.json({
      claimRequired: !envAdminPasscode && !saasStore.hasAdminAccount(),
      envManaged: envAdminPasscode.length >= 8,
    });
  });

  router.post('/admin/claim', (req: Request, res: Response) => {
    if (envAdminPasscode.length >= 8 || saasStore.hasAdminAccount()) {
      res.status(403).json({
        error: 'ALREADY_CONFIGURED',
        message: 'Le compte administrateur principal est déjà configuré et verrouillé.',
      });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const fullName = sanitizeText(body.fullName, 120) || 'Administrateur NOVEXIA';
    const email = sanitizeText(body.email, 254);
    const password = typeof body.password === 'string' ? body.password : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

    if (!validateEmail(email)) {
      res.status(400).json({ error: 'INVALID_EMAIL', message: 'Adresse email administrateur invalide.' });
      return;
    }
    const pwCheck = validatePasswordStrength(password);
    if (!pwCheck.valid) {
      res.status(400).json({ error: 'WEAK_PASSWORD', message: pwCheck.reason });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'PASSWORD_MISMATCH', message: 'Les mots de passe ne correspondent pas.' });
      return;
    }

    const claimed = saasStore.claimFirstAdmin({ email, fullName, password });
    if ('error' in claimed) {
      res.status(403).json({ error: 'ALREADY_CLAIMED', message: 'Un administrateur existe déjà.' });
      return;
    }
    const token = saasStore.createSession(claimed.user.id, req.headers['user-agent'] ?? '');
    setSessionCookie(res, token);
    res.status(201).json({
      token,
      user: claimed.user,
      profile: saasStore.getProfile(claimed.user.id),
      subscription: saasStore.getSubscription(claimed.user.id),
      notifications: saasStore.listNotifications(claimed.user.id, 50, true),
      invoices: saasStore.listUserInvoices(claimed.user.id),
    });
  });

  // ── Protected Admin Suite ────────────────────────────────────────
  router.get('/admin/stats', requireAdmin, (_req: Request, res: Response) => {
    res.json(saasStore.adminGetStats());
  });

  router.get('/admin/users', requireAdmin, (req: Request, res: Response) => {
    const search = sanitizeText(req.query.q, 120);
    res.json({ users: saasStore.adminListUsers(search) });
  });

  router.post('/admin/users/:id/status', requireAdmin, (req: Request, res: Response) => {
    const raw = (req.body as Record<string, unknown>).status;
    if (raw !== 'ACTIVE' && raw !== 'SUSPENDED') {
      res.status(400).json({ error: 'INVALID_STATUS', message: 'Statut invalide.' });
      return;
    }
    const updated = saasStore.adminSetUserAccountStatus(
      getReqAuth(req)!.user,
      String(req.params.id),
      raw as AccountStatus,
    );
    if (!updated) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Utilisateur introuvable.' });
      return;
    }
    res.json({ user: updated });
  });

  router.post('/admin/subscriptions/:userId', requireAdmin, (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const action = body.action;
    if (
      action !== 'GRANT_AD_FREE' &&
      action !== 'REVOKE_AD_FREE' &&
      action !== 'ACTIVATE' &&
      action !== 'EXTEND_DAYS' &&
      action !== 'SET_DATES' &&
      action !== 'SUSPEND' &&
      action !== 'REVOKE'
    ) {
      res.status(400).json({ error: 'INVALID_ACTION', message: 'Action invalide.' });
      return;
    }
    const days = typeof body.days === 'number' && Number.isFinite(body.days) ? body.days : undefined;
    const startAtIso = typeof body.startAtIso === 'string' ? body.startAtIso : undefined;
    const expiresAtIso = typeof body.expiresAtIso === 'string' ? body.expiresAtIso : undefined;
    const note = sanitizeText(body.note, 500);

    const updated = saasStore.adminUpdateSubscription(
      getReqAuth(req)!.user,
      String(req.params.userId),
      { action, days, startAtIso, expiresAtIso, note },
    );
    if (!updated) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Utilisateur introuvable.' });
      return;
    }
    res.json({ subscription: updated });
  });

  router.get('/admin/payments', requireAdmin, (_req: Request, res: Response) => {
    res.json(saasStore.adminListPayments());
  });

  router.get('/admin/manual-requests', requireAdmin, (_req: Request, res: Response) => {
    res.json(saasStore.adminListManualRequests());
  });

  router.get('/admin/pending-count', requireAdmin, (_req: Request, res: Response) => {
    res.json({ pendingCount: saasStore.getPendingManualRequestCount() });
  });

  router.post('/admin/manual-requests/:id/verify-chain', requireAdmin, async (req: Request, res: Response) => {
    const reqId = String(req.params.id);
    const found = saasStore.getManualPaymentRequestById(reqId);
    if (!found) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Demande de paiement introuvable.' });
      return;
    }
    const wallet = saasStore.getWallet(found.network);
    const check = await verifyUsdtOnChain({
      network: found.network,
      txHash: found.txId,
      expectedRecipient: found.walletAddress,
      expectedAmountUsdt: found.amountUsdt,
      minConfirmations: wallet.minConfirmations,
    });
    const updated = saasStore.recordManualRequestChainCheck(reqId, {
      status: check.status,
      summary: check.summary,
      confirmations: check.confirmations,
      amountUsdt: check.amountUsdt,
    });
    res.json({
      ok: check.status === 'CONFIRMED',
      verificationStatus: check.status,
      summary: check.summary,
      request: updated,
    });
  });

  router.post('/admin/manual-requests/:id/review', requireAdmin, (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const decision = body.decision;
    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400).json({ error: 'INVALID_DECISION', message: 'Décision invalide (APPROVE ou REJECT).' });
      return;
    }
    const reason = sanitizeText(body.reason, 400);
    const result = saasStore.adminReviewManualRequest(
      getReqAuth(req)!.user,
      String(req.params.id),
      decision,
      reason,
    );
    if ('error' in result) {
      if (result.error === 'NOT_FOUND') {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Payment request not found.' });
        return;
      }
      if (result.error === 'REASON_REQUIRED') {
        res.status(400).json({ error: 'REASON_REQUIRED', message: 'Please provide a rejection reason (min 3 characters).' });
        return;
      }
      if (result.error === 'CHAIN_VERIFICATION_REQUIRED') {
        res.status(409).json({
          error: 'CHAIN_VERIFICATION_REQUIRED',
          message: 'Cannot approve before the blockchain transaction is verified as CONFIRMED. Run on-chain verification first.',
        });
        return;
      }
      if (result.error === 'UNDERPAYMENT') {
        res.status(409).json({
          error: 'UNDERPAYMENT',
          message: `Verified on-chain amount is below the required ${PREMIUM_PRICE_USD.toFixed(2)} USDT.`,
        });
        return;
      }
      if (result.error === 'TX_ALREADY_USED') {
        res.status(409).json({ error: 'TX_ALREADY_USED', message: 'This transaction hash has already been approved for another request.' });
        return;
      }
      res.status(409).json({ error: 'ALREADY_PROCESSED', message: 'This request has already been processed.' });
      return;
    }
    res.json(result);
  });

  router.post('/admin/payments/:invoiceId/review', requireAdmin, (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const decision = body.decision;
    if (decision !== 'CONFIRM' && decision !== 'REJECT') {
      res.status(400).json({ error: 'INVALID_DECISION', message: 'Décision invalide.' });
      return;
    }
    const note = sanitizeText(body.note, 300);
    const updated = saasStore.adminReviewPayment(
      getReqAuth(req)!.user,
      String(req.params.invoiceId),
      decision,
      note,
    );
    if (!updated) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Facture introuvable.' });
      return;
    }
    res.json(updated);
  });

  router.get('/admin/wallets', requireAdmin, (_req: Request, res: Response) => {
    res.json({
      wallets: saasStore.getWallets(),
      officialContracts: OFFICIAL_USDT_CONTRACTS,
      networks: USDT_NETWORKS,
    });
  });

  router.put('/admin/wallets/:network', requireAdmin, (req: Request, res: Response) => {
    const rawNet = req.params.network;
    if (!isUsdtNetwork(rawNet)) {
      res.status(400).json({ error: 'INVALID_NETWORK', message: 'Réseau invalide.' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const address = typeof body.address === 'string' ? body.address.trim() : undefined;
    if (address !== undefined) {
      const check = validateWalletAddress(rawNet, address);
      if (!check.valid) {
        res.status(400).json({ error: 'INVALID_ADDRESS', message: check.reason });
        return;
      }
    }
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : undefined;
    const minConfirmations =
      typeof body.minConfirmations === 'number' && Number.isFinite(body.minConfirmations)
        ? body.minConfirmations
        : undefined;

    const updated = saasStore.updateWallet(
      rawNet,
      { address, enabled, minConfirmations },
      getReqAuth(req)!.user,
    );
    res.json({ wallet: updated });
  });

  router.get('/admin/extra-wallets', requireAdmin, (_req: Request, res: Response) => {
    res.json({ wallets: saasStore.getExtraWallets() });
  });

  router.put('/admin/extra-wallets/:asset', requireAdmin, (req: Request, res: Response) => {
    const rawAsset = String(req.params.asset ?? '').toUpperCase();
    if (!EXTRA_CRYPTO_ASSETS.includes(rawAsset as ExtraCryptoAsset)) {
      res.status(400).json({ error: 'INVALID_ASSET', message: 'Actif crypto invalide (BTC ou ETH attendu).' });
      return;
    }
    const asset = rawAsset as ExtraCryptoAsset;
    const body = req.body as Record<string, unknown>;
    const address = typeof body.address === 'string' ? body.address.trim() : undefined;
    if (address !== undefined) {
      const check = validateExtraCryptoAddress(asset, address);
      if (!check.valid) {
        res.status(400).json({ error: 'INVALID_ADDRESS', message: check.reason });
        return;
      }
    }
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : undefined;
    const updated = saasStore.updateExtraWallet(asset, { address, enabled }, getReqAuth(req)!.user);
    res.json({ wallet: updated });
  });

  router.get('/admin/audit-logs', requireAdmin, (_req: Request, res: Response) => {
    res.json({ logs: saasStore.adminListAuditLogs(150) });
  });

  router.get('/admin/backup', requireAdmin, (req: Request, res: Response) => {
    const backup = saasStore.createBackup();
    saasStore.logAdminAction(
      getReqAuth(req)!.user,
      'DB_BACKUP_EXPORTED',
      'database',
      backup.filename ?? 'memory',
      '',
      'sanitized_json',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${backup.filename ?? 'novexia-backup.json'}"`);
    res.json(backup.snapshot);
  });

  // ── Admin: Official Site & Android APK Distribution ─────────────
  router.get('/admin/app-settings', requireAdmin, (_req: Request, res: Response) => {
    res.json({
      settings: saasStore.getAppSettings(),
      publicDistribution: saasStore.getPublicAppDistribution(),
    });
  });

  router.put('/admin/app-settings', requireAdmin, (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    let officialSiteUrl: string | undefined;
    if (typeof body.officialSiteUrl === 'string') {
      const check = validateOfficialSiteUrl(body.officialSiteUrl);
      if (!check.valid) {
        res.status(400).json({ error: 'INVALID_SITE_URL', message: check.reason });
        return;
      }
      officialSiteUrl = check.normalized;
    }

    let apkUrl: string | undefined;
    if (typeof body.apkUrl === 'string') {
      const check = validateExternalApkUrl(body.apkUrl);
      if (!check.valid) {
        res.status(400).json({ error: 'INVALID_APK_URL', message: check.reason });
        return;
      }
      apkUrl = check.normalized;
    }

    const apkSha256 =
      typeof body.apkSha256 === 'string' && body.apkSha256.trim()
        ? body.apkSha256.trim().toLowerCase()
        : body.apkSha256 === ''
          ? ''
          : undefined;
    if (apkSha256 && !/^[a-f0-9]{64}$/.test(apkSha256)) {
      res.status(400).json({ error: 'INVALID_SHA256', message: 'Le SHA-256 doit contenir exactement 64 caractères hexadécimaux.' });
      return;
    }

    const updated = saasStore.updateAppSettings(getReqAuth(req)!.user, {
      officialSiteUrl,
      apkUrl,
      apkEnabled: typeof body.apkEnabled === 'boolean' ? body.apkEnabled : undefined,
      apkOfficialFileName: typeof body.apkOfficialFileName === 'string' ? body.apkOfficialFileName : undefined,
      apkVersion: typeof body.apkVersion === 'string' ? body.apkVersion : undefined,
      apkSizeLabel: typeof body.apkSizeLabel === 'string' ? body.apkSizeLabel : undefined,
      apkUpdatedAt: typeof body.apkUpdatedAt === 'string' ? body.apkUpdatedAt : undefined,
      apkChangelog: typeof body.apkChangelog === 'string' ? body.apkChangelog : undefined,
      apkSha256,
    });
    res.json({
      settings: updated,
      publicDistribution: saasStore.getPublicAppDistribution(),
    });
  });

  router.post('/admin/app-settings/verify-apk', requireAdmin, async (req: Request, res: Response) => {
    const rawUrl =
      typeof (req.body as Record<string, unknown>).apkUrl === 'string'
        ? String((req.body as Record<string, unknown>).apkUrl).trim()
        : saasStore.getAppSettings().apkUrl;

    const current = saasStore.getAppSettings();
    if (!rawUrl && current.apkSource === 'uploaded') {
      const exists = saasStore.getUploadedApkBuffer();
      const updated = saasStore.updateAppSettings(getReqAuth(req)!.user, {
        apkVerified: Boolean(exists),
        apkVerifiedAtUtc: exists ? new Date().toISOString() : null,
        apkVerificationNote: exists
          ? `Fichier officiel vérifié (${formatFileSize(exists.buffer.length)}, SHA-256 valide).`
          : 'Fichier APK introuvable sur le serveur.',
        ...(exists ? { apkSha256: exists.sha256, apkSizeLabel: formatFileSize(exists.buffer.length) } : {}),
      });
      res.json({
        ok: Boolean(exists),
        summary: updated.apkVerificationNote,
        settings: updated,
        publicDistribution: saasStore.getPublicAppDistribution(),
      });
      return;
    }

    const result = await verifyRemoteApkExists(rawUrl);
    const updated = saasStore.updateAppSettings(getReqAuth(req)!.user, {
      ...(rawUrl ? { apkUrl: rawUrl } : {}),
      apkVerified: result.ok,
      apkVerifiedAtUtc: result.ok ? new Date().toISOString() : null,
      apkVerificationNote: result.summary,
      ...(result.ok && result.contentLength ? { apkSizeLabel: formatFileSize(result.contentLength) } : {}),
    });
    res.status(result.ok ? 200 : 400).json({
      ok: result.ok,
      summary: result.summary,
      settings: updated,
      publicDistribution: saasStore.getPublicAppDistribution(),
    });
  });

  router.post(
    '/admin/app-settings/upload-apk',
    requireAdmin,
    express.raw({
      type: ['application/vnd.android.package-archive', 'application/octet-stream'],
      limit: MAX_APK_UPLOAD_BYTES,
    }),
    (req: Request, res: Response) => {
      const rawName = sanitizeText(req.headers['x-apk-filename'], 120);
      if (!rawName || !isValidApkExtension(rawName)) {
        res.status(400).json({
          error: 'INVALID_FILE_TYPE',
          message: 'Seuls les fichiers Android officiels avec l’extension .apk sont autorisés.',
        });
        return;
      }
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buf.length < 4) {
        res.status(400).json({ error: 'EMPTY_FILE', message: 'Le fichier APK envoyé est vide.' });
        return;
      }
      if (!isValidApkMagicBytes(buf)) {
        res.status(400).json({
          error: 'INVALID_APK_SIGNATURE',
          message: 'Fichier rejeté : la signature binaire ne correspond pas à une archive Android APK valide.',
        });
        return;
      }

      const version = sanitizeText(req.headers['x-apk-version'], 40);
      const updatedAt = sanitizeText(req.headers['x-apk-updated-at'], 40);
      const changelogRaw = req.headers['x-apk-changelog'];
      let changelog = '';
      if (typeof changelogRaw === 'string') {
        const sliced = changelogRaw.slice(0, 2000);
        try {
          changelog = decodeURIComponent(sliced);
        } catch {
          changelog = sanitizeText(sliced, 1200);
        }
      }
      const enableNow = req.headers['x-apk-enabled'] !== 'false';

      const updated = saasStore.saveUploadedApk(getReqAuth(req)!.user, {
        buffer: buf,
        originalFileName: sanitizeApkFilename(rawName),
        version,
        updatedAt,
        changelog,
        enableNow,
      });

      res.status(201).json({
        ok: true,
        message: `APK officiel publié : ${updated.apkOfficialFileName} (${updated.apkSizeLabel}).`,
        settings: updated,
        publicDistribution: saasStore.getPublicAppDistribution(),
      });
    },
  );

  router.delete('/admin/app-settings/uploaded-apk', requireAdmin, (req: Request, res: Response) => {
    const updated = saasStore.removeUploadedApk(getReqAuth(req)!.user);
    res.json({
      ok: true,
      settings: updated,
      publicDistribution: saasStore.getPublicAppDistribution(),
    });
  });

  // ── Admin Google AdMob Configuration (Native Android APK only) ──
  router.get('/admin/admob', requireAdmin, (_req: Request, res: Response) => {
    res.json({
      settings: saasStore.getAdMobSettings(),
      publicConfig: saasStore.getPublicAdMobConfig(),
    });
  });

  router.put('/admin/admob', requireAdmin, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = saasStore.getAdMobSettings();

    const mode = body.mode !== undefined ? body.mode : current.mode;
    if (!isValidAdMobMode(mode)) {
      res.status(400).json({
        error: 'INVALID_ADMOB_MODE',
        message: 'Mode AdMob invalide. Utilisez « test » ou « production ».',
      });
      return;
    }

    const appIdCheck = validateAdMobAppId(
      typeof body.androidAppId === 'string' ? body.androidAppId : current.androidAppId,
    );
    if (!appIdCheck.valid) {
      res.status(400).json({ error: 'INVALID_ADMOB_APP_ID', message: appIdCheck.reason });
      return;
    }

    const bannerCheck = validateAdMobUnitId(
      typeof body.bannerUnitId === 'string' ? body.bannerUnitId : current.bannerUnitId,
      'Bannière',
    );
    if (!bannerCheck.valid) {
      res.status(400).json({ error: 'INVALID_BANNER_UNIT_ID', message: bannerCheck.reason });
      return;
    }

    const interstitialCheck = validateAdMobUnitId(
      typeof body.interstitialUnitId === 'string' ? body.interstitialUnitId : current.interstitialUnitId,
      'Interstitiel',
    );
    if (!interstitialCheck.valid) {
      res.status(400).json({ error: 'INVALID_INTERSTITIAL_UNIT_ID', message: interstitialCheck.reason });
      return;
    }

    const rewardedCheck = validateAdMobUnitId(
      typeof body.rewardedUnitId === 'string' ? body.rewardedUnitId : current.rewardedUnitId,
      'Récompensée',
    );
    if (!rewardedCheck.valid) {
      res.status(400).json({ error: 'INVALID_REWARDED_UNIT_ID', message: rewardedCheck.reason });
      return;
    }

    const next: AdMobSettingsDto = {
      ...current,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : current.enabled,
      mode,
      hideForPremium: typeof body.hideForPremium === 'boolean' ? body.hideForPremium : current.hideForPremium,
      bannerEnabled: typeof body.bannerEnabled === 'boolean' ? body.bannerEnabled : current.bannerEnabled,
      interstitialEnabled:
        typeof body.interstitialEnabled === 'boolean' ? body.interstitialEnabled : current.interstitialEnabled,
      rewardedEnabled: typeof body.rewardedEnabled === 'boolean' ? body.rewardedEnabled : current.rewardedEnabled,
      requireConsent: typeof body.requireConsent === 'boolean' ? body.requireConsent : current.requireConsent,
      androidAppId: appIdCheck.normalized,
      bannerUnitId: bannerCheck.normalized,
      interstitialUnitId: interstitialCheck.normalized,
      rewardedUnitId: rewardedCheck.normalized,
      interstitialCooldownSec: clampAdFrequency(
        Number(body.interstitialCooldownSec),
        30,
        3600,
        current.interstitialCooldownSec,
      ),
      minNavTransitionsBeforeInterstitial: clampAdFrequency(
        Number(body.minNavTransitionsBeforeInterstitial),
        1,
        20,
        current.minNavTransitionsBeforeInterstitial,
      ),
      maxInterstitialsPerSession: clampAdFrequency(
        Number(body.maxInterstitialsPerSession),
        1,
        20,
        current.maxInterstitialsPerSession,
      ),
    };

    const prodCheck = validateProductionAdMobPatch(next);
    if (!prodCheck.ok) {
      res.status(400).json({ error: 'INVALID_PRODUCTION_ADMOB', message: prodCheck.reason });
      return;
    }

    const updated = saasStore.updateAdMobSettings(getReqAuth(req)!.user, next);
    res.json({
      settings: updated,
      publicConfig: saasStore.getPublicAdMobConfig(),
    });
  });

  // ── Admin Global Payment System Master Switch (Paid / Free Mode) ──
  router.get('/admin/payment-settings', requireAdmin, (_req: Request, res: Response) => {
    res.json({ settings: saasStore.getPaymentSettings() });
  });

  router.put('/admin/payment-settings', requireAdmin, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.paymentsEnabled !== 'boolean') {
      res.status(400).json({
        error: 'INVALID_PAYMENTS_ENABLED',
        message: 'Le champ paymentsEnabled doit être un booléen (true ou false).',
      });
      return;
    }
    const updated = saasStore.updatePaymentSettings(getReqAuth(req)!.user, body.paymentsEnabled);
    res.json({
      ok: true,
      settings: updated,
    });
  });

  // ── Admin: Manual Client Ad Removal (MANAGE CLIENT ADS) ─────────
  router.get('/admin/client-ads', requireAdmin, (req: Request, res: Response) => {
    const search = sanitizeText(req.query.search ?? req.query.q, 120);
    const clients = saasStore.listClientsForAdsManagement(search);
    res.json({
      clients,
      total: clients.length,
      disabledCount: clients.filter((c) => c.adminAdsDisabled || c.isAdFreeLifetime).length,
    });
  });

  router.post('/admin/client-ads/:userId/disable', requireAdmin, (req: Request, res: Response) => {
    const userId = sanitizeText(req.params.userId, 128);
    if (!userId || !/^[a-zA-Z0-9_-]+$/.test(userId)) {
      res.status(400).json({ error: 'INVALID_USER_ID', message: 'Identifiant client invalide.' });
      return;
    }
    const updated = saasStore.setClientAdsDisabled(getReqAuth(req)!.user, userId, true);
    if (!updated) {
      res.status(404).json({ error: 'CLIENT_NOT_FOUND', message: 'Client introuvable.' });
      return;
    }
    res.json({ ok: true, client: updated });
  });

  router.post('/admin/client-ads/:userId/restore', requireAdmin, (req: Request, res: Response) => {
    const userId = sanitizeText(req.params.userId, 128);
    if (!userId || !/^[a-zA-Z0-9_-]+$/.test(userId)) {
      res.status(400).json({ error: 'INVALID_USER_ID', message: 'Identifiant client invalide.' });
      return;
    }
    const updated = saasStore.setClientAdsDisabled(getReqAuth(req)!.user, userId, false);
    if (!updated) {
      res.status(404).json({ error: 'CLIENT_NOT_FOUND', message: 'Client introuvable.' });
      return;
    }
    res.json({ ok: true, client: updated });
  });

  // ── Admin: Client GOLD Coins Management (Server-Authoritative & Atomic) ──
  const VALID_GOLD_TX_TYPES: ReadonlySet<GoldTransactionType> = new Set([
    'ADMIN_BONUS',
    'ADMIN_DEDUCTION',
    'REWARDED_AD',
  ]);

  router.get('/admin/client-gold', requireAdmin, (req: Request, res: Response) => {
    const search = sanitizeText(req.query.search ?? req.query.q, 120);
    const typeRaw = sanitizeText(req.query.type, 32).toUpperCase() as GoldTransactionType;
    const typeFilter = VALID_GOLD_TX_TYPES.has(typeRaw) ? typeRaw : undefined;
    const txSearch = sanitizeText(req.query.txSearch, 120);
    const clients = saasStore.listClientsForGoldManagement(search);
    const summary = saasStore.getAdminGoldSummary();
    const transactions = saasStore.listGoldTransactions({
      search: txSearch,
      type: typeFilter,
      limit: 100,
    });
    res.json({
      adminUnlimited: true,
      summary,
      clients,
      transactions,
    });
  });

  router.get('/admin/gold-transactions', requireAdmin, (req: Request, res: Response) => {
    const search = sanitizeText(req.query.search ?? req.query.q, 120);
    const userId = sanitizeText(req.query.userId, 128);
    const typeRaw = sanitizeText(req.query.type, 32).toUpperCase() as GoldTransactionType;
    const typeFilter = VALID_GOLD_TX_TYPES.has(typeRaw) ? typeRaw : undefined;
    const limitNum = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(limitNum) ? Math.max(1, Math.min(500, Math.floor(limitNum))) : 100;
    const transactions = saasStore.listGoldTransactions({
      ...(userId ? { userId } : {}),
      search,
      type: typeFilter,
      limit,
    });
    res.json({ transactions, total: transactions.length });
  });

  const handleAdminGoldMutation = (mode: 'ADD' | 'DEDUCT') => (req: Request, res: Response) => {
    const userId = sanitizeText(req.params.userId, 128);
    if (!userId || !/^[a-zA-Z0-9_-]+$/.test(userId)) {
      res.status(400).json({ error: 'INVALID_USER_ID', message: 'Invalid client identifier.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const amount = Number(body.amount);
    const description = sanitizeText(body.description, 240);
    const idempotencyKey = sanitizeText(body.idempotencyKey ?? req.headers['x-idempotency-key'], 128) || null;

    const result = saasStore.adminAdjustClientGold(getReqAuth(req)!.user, {
      userId,
      mode,
      amount,
      description,
      idempotencyKey,
    });

    if (!result.ok) {
      const status =
        result.error === 'CLIENT_NOT_FOUND'
          ? 404
          : result.error === 'INSUFFICIENT_BALANCE'
            ? 409
            : result.error === 'FORBIDDEN_TARGET'
              ? 403
              : 400;
      const message =
        result.error === 'CLIENT_NOT_FOUND'
          ? 'Client account not found.'
          : result.error === 'INSUFFICIENT_BALANCE'
            ? 'Insufficient GOLD coin balance to deduct that quantity.'
            : result.error === 'FORBIDDEN_TARGET'
              ? 'Administrator accounts have unlimited GOLD coins and cannot be modified here.'
              : 'Please enter a valid positive whole number of GOLD coins.';
      res.status(status).json({ error: result.error, message });
      return;
    }

    res.json({
      ok: true,
      duplicate: Boolean(result.duplicate),
      transaction: result.transaction,
      client: result.client,
      credits: result.credits,
    });
  };

  router.post('/admin/client-gold/:userId/send', requireAdmin, handleAdminGoldMutation('ADD'));
  router.post('/admin/client-gold/:userId/deduct', requireAdmin, handleAdminGoldMutation('DEDUCT'));

  // ── Admin: Daily Free Attempts & Rewarded Ad Quota Management ───
  router.get('/admin/client-quotas', requireAdmin, (req: Request, res: Response) => {
    const search = sanitizeText(req.query.search ?? req.query.q, 120);
    const clients = saasStore.listClientsForQuotaManagement(search);
    res.json({
      timezone: 'Africa/Algiers',
      clients,
      total: clients.length,
      unlimitedCount: clients.filter((c) => c.unlimitedGrantedByAdmin).length,
    });
  });

  const handleAdminBonusAttempts = (mode: 'ADD' | 'REMOVE') => (req: Request, res: Response) => {
    const userId = sanitizeText(req.params.userId, 128);
    if (!userId || !/^[a-zA-Z0-9_-]+$/.test(userId)) {
      res.status(400).json({ error: 'INVALID_USER_ID', message: 'Invalid client identifier.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const amount = Number(body.amount);
    const note = sanitizeText(body.note, 200);
    const result = saasStore.adminAdjustClientBonusAttempts(
      getReqAuth(req)!.user,
      userId,
      mode,
      amount,
      note,
    );
    if (!result.ok) {
      const status =
        result.error === 'CLIENT_NOT_FOUND'
          ? 404
          : result.error === 'INSUFFICIENT_BONUS'
            ? 409
            : result.error === 'FORBIDDEN_TARGET'
              ? 403
              : 400;
      const message =
        result.error === 'CLIENT_NOT_FOUND'
          ? 'Client account not found.'
          : result.error === 'INSUFFICIENT_BONUS'
            ? 'Insufficient bonus attempts to remove that amount.'
            : result.error === 'FORBIDDEN_TARGET'
              ? 'Administrator accounts already have unlimited access.'
              : 'Please enter a valid positive whole number of attempts.';
      res.status(status).json({ error: result.error, message });
      return;
    }
    res.json({ ok: true, client: result.quota });
  };

  router.post('/admin/client-quotas/:userId/bonus/add', requireAdmin, handleAdminBonusAttempts('ADD'));
  router.post('/admin/client-quotas/:userId/bonus/remove', requireAdmin, handleAdminBonusAttempts('REMOVE'));

  router.post('/admin/client-quotas/:userId/reset', requireAdmin, (req: Request, res: Response) => {
    const userId = sanitizeText(req.params.userId, 128);
    if (!userId || !/^[a-zA-Z0-9_-]+$/.test(userId)) {
      res.status(400).json({ error: 'INVALID_USER_ID', message: 'Invalid client identifier.' });
      return;
    }
    const updated = saasStore.adminResetClientDailyQuota(getReqAuth(req)!.user, userId);
    if (!updated) {
      res.status(404).json({ error: 'CLIENT_NOT_FOUND', message: 'Client account not found.' });
      return;
    }
    res.json({ ok: true, client: updated });
  });

  router.post('/admin/client-quotas/:userId/unlimited', requireAdmin, (req: Request, res: Response) => {
    const userId = sanitizeText(req.params.userId, 128);
    if (!userId || !/^[a-zA-Z0-9_-]+$/.test(userId)) {
      res.status(400).json({ error: 'INVALID_USER_ID', message: 'Invalid client identifier.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const enabled = Boolean(body.enabled);
    const updated = saasStore.adminSetClientUnlimitedAccess(getReqAuth(req)!.user, userId, enabled);
    if (!updated) {
      res.status(404).json({ error: 'CLIENT_NOT_FOUND', message: 'Client account not found.' });
      return;
    }
    res.json({ ok: true, client: updated });
  });

  // ── Authenticated Client Daily Quota (Africa/Algiers reset) ─────
  router.get('/quota', requireAuth, (req: Request, res: Response) => {
    const auth = getReqAuth(req)!;
    res.json({
      quota: saasStore.getDailyQuota(auth.user.id),
      credits: saasStore.getSignalCredits(auth.user.id),
      adMob: saasStore.getPublicAdMobConfig(),
    });
  });

  // ── Rewarded Ad Credits (Official Google AdMob SSV ONLY — zero browser minting) ──
  router.get('/rewards/credits', requireAuth, (req: Request, res: Response) => {
    const auth = getReqAuth(req)!;
    res.json({
      credits: saasStore.getSignalCredits(auth.user.id),
      quota: saasStore.getDailyQuota(auth.user.id),
      recentEvents: saasStore.listUserAdRewardEvents(auth.user.id, 15),
      goldTransactions: saasStore.listGoldTransactions({ userId: auth.user.id, limit: 50 }),
      adMob: saasStore.getPublicAdMobConfig(),
    });
  });

  router.get('/admob/ssv-callback', async (req: Request, res: Response) => {
    const qIdx = req.originalUrl.indexOf('?');
    const rawQuery = qIdx >= 0 ? req.originalUrl.slice(qIdx + 1) : '';
    const verified = await verifyAdMobSsvCallback(rawQuery);
    if (!verified.ok) {
      logger.warn(`[AdMob SSV] rejected (${verified.code}): ${verified.reason}`);
      const status = verified.code === 'KEY_FETCH_FAILED' ? 503 : verified.code === 'INVALID_SIGNATURE' || verified.code === 'KEY_NOT_FOUND' ? 403 : 400;
      res.status(status).json({ error: verified.code, message: verified.reason });
      return;
    }

    const result = saasStore.creditRewardFromVerifiedSsv({
      transactionId: verified.payload.transactionId,
      userId: verified.payload.userId,
      adUnitId: verified.payload.adUnit,
      network: verified.payload.adNetwork,
      rewardItem: verified.payload.rewardItem,
    });

    if (!result.ok) {
      res.status(404).json({ error: 'USER_NOT_FOUND', message: result.reason ?? 'Utilisateur inconnu.' });
      return;
    }

    // Respond 200 OK for credited, duplicate, daily-cap, or ad-free-blocked events so Google stops retrying
    res.status(200).json({
      ok: true,
      status: result.status,
      transactionId: result.event.id,
      rewardAdded: result.status === 'CREDITED' && !result.alreadyCredited ? 1 : 0,
      ...(result.reason ? { reason: result.reason } : {}),
    });
  });

  // ── Google Play Readiness: In-App Account Deletion & Web Deletion Form ──
  router.delete('/auth/account', requireAuth, (req: Request, res: Response) => {
    const auth = getReqAuth(req)!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const confirmation = sanitizeText(body.confirmation, 32).toUpperCase();
    const reason = sanitizeText(body.reason, 400);

    if (confirmation !== 'SUPPRIMER' && confirmation !== 'DELETE') {
      res.status(400).json({
        error: 'CONFIRMATION_REQUIRED',
        message: 'Veuillez saisir SUPPRIMER ou DELETE pour confirmer la suppression définitive.',
      });
      return;
    }

    const result = saasStore.deleteUserAccount(auth.user.id, reason, Date.now(), 'IN_APP');
    if (!result.ok) {
      const code = result.error === 'CANNOT_DELETE_LAST_ADMIN' ? 409 : 400;
      const msg =
        result.error === 'CANNOT_DELETE_LAST_ADMIN'
          ? 'Impossible de supprimer le dernier compte administrateur actif.'
          : 'Impossible de supprimer ce compte.';
      res.status(code).json({ error: result.error, message: msg });
      return;
    }

    clearSessionCookie(res);
    res.json({
      ok: true,
      deleted: true,
      message:
        'Votre compte Novexia et vos données personnelles applicatives ont été supprimés définitivement.',
    });
  });

  // Public Web Deletion Request Mechanism (no login required — Google Play requirement)
  router.post('/privacy/deletion-request', (req: Request, res: Response) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const rl = deletionReqLimiter.check(`delreq:${ip}`);
    if (!rl.allowed) {
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Trop de demandes envoyées. Réessayez dans ${rl.retryAfterSec}s.`,
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    // Honeypot anti-bot field: silently accept without creating spam
    if (typeof body.website === 'string' && body.website.trim().length > 0) {
      res.status(200).json({
        ok: true,
        message: 'Si un compte correspond à cette adresse e-mail, votre demande de suppression sera traitée sous 30 jours maximum.',
      });
      return;
    }

    const email = sanitizeText(body.email, 254);
    const reason = sanitizeText(body.reason, 500);
    const acknowledged = body.acknowledged === true;

    if (!validateEmail(email)) {
      res.status(400).json({
        error: 'INVALID_EMAIL',
        message: 'Veuillez saisir une adresse e-mail valide.',
      });
      return;
    }
    if (!acknowledged) {
      res.status(400).json({
        error: 'ACK_REQUIRED',
        message: 'Veuillez confirmer que vous comprenez le caractère définitif de la suppression.',
      });
      return;
    }

    saasStore.createDeletionRequest({
      email,
      reason,
      source: 'WEB_FORM',
    });

    // Neutral response prevents account enumeration
    res.status(201).json({
      ok: true,
      message:
        'Demande enregistrée. Si un compte correspond à cette adresse e-mail, la suppression de vos données personnelles sera traitée sous 30 jours maximum.',
    });
  });

  router.get('/admin/deletion-requests', requireAdmin, (_req: Request, res: Response) => {
    const requests = saasStore.listDeletionRequests();
    const pendingCount = requests.filter((r) => r.status === 'PENDING').length;
    res.json({ requests, pendingCount });
  });

  router.post('/admin/deletion-requests/:id/resolve', requireAdmin, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const decisionRaw = sanitizeText(body.decision, 16).toUpperCase();
    const note = sanitizeText(body.note, 300);

    if (decisionRaw !== 'COMPLETE' && decisionRaw !== 'REJECT') {
      res.status(400).json({ error: 'INVALID_DECISION', message: 'Décision invalide (COMPLETE ou REJECT).' });
      return;
    }

    const result = saasStore.adminResolveDeletionRequest(
      getReqAuth(req)!.user,
      String(req.params.id),
      decisionRaw,
      note,
    );
    if (!result.ok) {
      const status =
        result.error === 'REQUEST_NOT_FOUND'
          ? 404
          : result.error === 'CANNOT_DELETE_LAST_ADMIN'
            ? 409
            : 400;
      res.status(status).json({
        error: result.error,
        message:
          result.error === 'CANNOT_DELETE_LAST_ADMIN'
            ? 'Impossible de supprimer le dernier administrateur actif.'
            : result.error === 'ALREADY_RESOLVED'
              ? 'Cette demande a déjà été traitée.'
              : 'Demande introuvable ou erreur de traitement.',
      });
      return;
    }
    res.json({ ok: true, request: result.request });
  });

  // ── 24/7 Trading-Only AI Assistant (7 languages, server-side Gemini, store: false) ──
  router.post('/assistant/chat', requireAuth, async (req: Request, res: Response) => {
    const userId = getReqAuth(req)!.user.id;
    const rl = assistantLimiter.check(`asst:${userId}`);
    if (!rl.allowed) {
      res.status(429).json({
        ok: false,
        status: 'ERROR',
        error: 'RATE_LIMITED',
        message: `Limite de messages atteinte. Réessayez dans ${rl.retryAfterSec}s.`,
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await askTradingAssistant({
      message: body.message,
      history: body.history,
      lang: body.lang,
      snapshot: body.snapshot,
    });

    const httpStatus =
      result.status === 'OK'
        ? 200
        : result.status === 'INVALID_INPUT'
          ? 400
          : result.status === 'NOT_CONFIGURED'
            ? 503
            : 502;
    res.status(httpStatus).json(result);
  });

  return router;
}
