import type { NextFunction, Request, Response } from 'express';
import type { PublicUserDto, SubscriptionDto } from '../../src/saas/types.ts';
import {
  parseBearerToken,
  parseCookie,
  verifyCsrfForCookieMutation,
} from './security.ts';
import { saasStore } from './store.ts';

export const SESSION_COOKIE_NAME = 'novexia_session';

export interface AuthenticatedContext {
  token: string;
  user: PublicUserDto;
  subscription: SubscriptionDto;
  viaCookie: boolean;
}

const reqAuthMap = new WeakMap<Request, AuthenticatedContext>();

export function getReqAuth(req: Request): AuthenticatedContext | undefined {
  return reqAuthMap.get(req);
}

export function setReqAuth(req: Request, ctx: AuthenticatedContext): void {
  reqAuthMap.set(req, ctx);
}

export function extractAuthContext(req: Request): AuthenticatedContext | null {
  const bearer = parseBearerToken(req);
  if (bearer) {
    const user = saasStore.resolveSession(bearer);
    if (!user) return null;
    return {
      token: bearer,
      user: saasStore.toPublicUser(user),
      subscription: saasStore.getSubscription(user.id),
      viaCookie: false,
    };
  }

  const cookieToken = parseCookie(req, SESSION_COOKIE_NAME);
  if (cookieToken) {
    const user = saasStore.resolveSession(cookieToken);
    if (!user) return null;
    return {
      token: cookieToken,
      user: saasStore.toPublicUser(user),
      subscription: saasStore.getSubscription(user.id),
      viaCookie: true,
    };
  }

  return null;
}

export function setSessionCookie(res: Response, token: string): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=1209600',
    'SameSite=None',
    'Secure',
    'Partitioned',
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'SameSite=None',
    'Secure',
    'Partitioned',
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const ctx = extractAuthContext(req);
  if (!ctx) {
    res.status(401).json({
      error: 'AUTH_REQUIRED',
      message: 'Connexion requise pour accéder à cette ressource.',
    });
    return;
  }
  if (ctx.viaCookie && !verifyCsrfForCookieMutation(req)) {
    res.status(403).json({
      error: 'CSRF_BLOCKED',
      message: 'Requête bloquée par la protection anti-CSRF.',
    });
    return;
  }
  if (ctx.user.accountStatus === 'SUSPENDED') {
    res.status(403).json({
      error: 'ACCOUNT_SUSPENDED',
      message: 'Votre compte a été suspendu par l’administrateur.',
    });
    return;
  }
  setReqAuth(req, ctx);
  next();
}

export function requireActivePremium(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    const ctx = getReqAuth(req)!;
    if (ctx.user.role === 'ADMIN' || ctx.subscription.isPremiumActive) {
      next();
      return;
    }
    res.status(402).json({
      error: 'SUBSCRIPTION_REQUIRED',
      subscriptionStatus: ctx.subscription.status,
      expiresAtUtc: ctx.subscription.expiresAtUtc,
      message:
        ctx.subscription.status === 'EXPIRED'
          ? 'Votre abonnement Premium a expiré. Renouvelez (9 USD / 30 jours en USDT) pour réactiver les analyses et signaux.'
          : 'Un abonnement Premium actif (9 USD / 30 jours) est requis pour accéder à cette fonctionnalité.',
    });
  });
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    const ctx = getReqAuth(req)!;
    if (ctx.user.role !== 'ADMIN') {
      res.status(403).json({
        error: 'ADMIN_REQUIRED',
        message: 'Accès strictement réservé à l’administrateur.',
      });
      return;
    }
    next();
  });
}
