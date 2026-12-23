/**
 * Shared server-side Twelve Data rate limiter & HTTP 429 cooldown guard.
 * Protects the single TWELVEDATA_API_KEY shared by both the XAUUSD engine and
 * the Multi-Markets module so free-tier quotas (8 credits/min) are never flooded.
 * NEVER invents prices or candles — strictly gates outbound API calls.
 */

export interface QuotaSnapshot {
  creditsUsedInWindow: number;
  maxCreditsPerMinute: number;
  cooldownActive: boolean;
  retryAfterSec: number;
  last429AtUtc: string | null;
  totalRateLimitHits: number;
}

export class TwelveDataQuotaError extends Error {
  readonly code = 'RATE_LIMITED';
  readonly retryAfterSec: number;

  constructor(message: string, retryAfterSec: number) {
    super(message);
    this.name = 'TwelveDataQuotaError';
    this.retryAfterSec = Math.max(1, Math.ceil(retryAfterSec));
  }
}

export class TwelveDataQuotaGuard {
  private readonly maxCreditsPerMinute: number;
  private readonly windowMs: number;
  private readonly defaultCooldownMs: number;
  private timestamps: number[] = [];
  private cooldownUntilMs = 0;
  private last429AtUtc: string | null = null;
  private totalRateLimitHits = 0;

  constructor(options?: {
    maxCreditsPerMinute?: number;
    windowMs?: number;
    defaultCooldownMs?: number;
  }) {
    const envCap = Number.parseInt(process.env.TWELVEDATA_MAX_CREDITS_PER_MIN ?? '', 10);
    this.maxCreditsPerMinute =
      options?.maxCreditsPerMinute ?? (Number.isFinite(envCap) && envCap > 0 ? envCap : 6);
    this.windowMs = options?.windowMs ?? 60_000;
    this.defaultCooldownMs = options?.defaultCooldownMs ?? 62_000;
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    if (this.timestamps.length > 0 && this.timestamps[0] <= cutoff) {
      this.timestamps = this.timestamps.filter((ts) => ts > cutoff);
    }
  }

  check(cost = 1, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number; reason?: string } {
    if (this.cooldownUntilMs > nowMs) {
      const retryAfterSec = Math.ceil((this.cooldownUntilMs - nowMs) / 1000);
      return {
        allowed: false,
        retryAfterSec,
        reason: `Quota Twelve Data en pause (HTTP 429) — reprise automatique dans ${retryAfterSec}s.`,
      };
    }
    this.prune(nowMs);
    if (this.timestamps.length + cost > this.maxCreditsPerMinute) {
      const oldest = this.timestamps[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return {
        allowed: false,
        retryAfterSec,
        reason: `Limite serveur Twelve Data atteinte (${this.timestamps.length}/${this.maxCreditsPerMinute} crédits/min) — nouvelle tentative dans ${retryAfterSec}s.`,
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  acquire(cost = 1, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number; reason?: string } {
    const status = this.check(cost, nowMs);
    if (!status.allowed) return status;
    for (let i = 0; i < Math.max(1, cost); i++) {
      this.timestamps.push(nowMs);
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordRateLimit(retryAfterHeader?: string | null, nowMs = Date.now()): number {
    let cooldownMs = this.defaultCooldownMs;
    if (retryAfterHeader) {
      const parsedSec = Number.parseFloat(retryAfterHeader);
      if (Number.isFinite(parsedSec) && parsedSec > 0) {
        cooldownMs = Math.min(300_000, Math.max(10_000, Math.ceil(parsedSec * 1000)));
      }
    }
    this.cooldownUntilMs = Math.max(this.cooldownUntilMs, nowMs + cooldownMs);
    this.last429AtUtc = new Date(nowMs).toISOString();
    this.totalRateLimitHits += 1;
    return Math.ceil((this.cooldownUntilMs - nowMs) / 1000);
  }

  isRateLimitPayload(message: string | undefined, code: number | undefined): boolean {
    if (code === 429) return true;
    if (!message) return false;
    const lower = message.toLowerCase();
    return (
      lower.includes('run out of api credits') ||
      lower.includes('rate limit') ||
      lower.includes('too many requests') ||
      lower.includes('credits for the current minute')
    );
  }

  getSnapshot(nowMs = Date.now()): QuotaSnapshot {
    this.prune(nowMs);
    const retryAfterSec =
      this.cooldownUntilMs > nowMs ? Math.ceil((this.cooldownUntilMs - nowMs) / 1000) : 0;
    return {
      creditsUsedInWindow: this.timestamps.length,
      maxCreditsPerMinute: this.maxCreditsPerMinute,
      cooldownActive: retryAfterSec > 0,
      retryAfterSec,
      last429AtUtc: this.last429AtUtc,
      totalRateLimitHits: this.totalRateLimitHits,
    };
  }
}

export const twelveDataQuota = new TwelveDataQuotaGuard();
