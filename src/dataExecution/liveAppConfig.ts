import type { CloudAppConfigSnapshot } from '../services/firestoreSync.ts';

export type AnnouncementTone = 'gold' | 'info' | 'success' | 'warning' | 'danger';

export interface LiveAppConfigPatch {
  paymentsEnabled?: boolean;
  siteSettings?: Record<string, unknown>;
  pageConfig?: Record<string, unknown>;
  featureFlags?: Record<string, unknown>;
  appSettings?: Record<string, unknown>;
}

export interface LiveConfigValidationResult {
  valid: boolean;
  patch: LiveAppConfigPatch;
  appliedKeys: string[];
  warnings: string[];
  errors: string[];
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ALLOWED_TONES = new Set<AnnouncementTone>(['gold', 'info', 'success', 'warning', 'danger']);

const ALLOWED_SITE_KEYS = new Map<string, 'string' | 'boolean' | 'hex' | 'tone'>([
  ['appName', 'string'],
  ['announcementEnabled', 'boolean'],
  ['announcementText', 'string'],
  ['announcementTone', 'tone'],
  ['maintenanceMode', 'boolean'],
  ['maintenanceMessage', 'string'],
  ['goldAccentHex', 'hex'],
  ['primaryBgHex', 'hex'],
]);

const ALLOWED_FEATURE_KEYS = new Set<string>([
  'showBtcScanner',
  'showBtcMining',
  'showBtcEarn',
  'showSolanaKeys',
  'showMusicPlayer',
  'showQuotaBar',
]);

const ALLOWED_PAGE_KEYS = new Set<string>([
  'workspaceLabelGold',
  'workspaceLabelBtcScanner',
  'workspaceLabelBtcMining',
  'workspaceLabelBtcEarn',
  'workspaceLabelSolana',
]);

const ALLOWED_APP_SETTING_KEYS = new Set<string>(['officialSiteUrl']);

const MAX_STR_LEN = 300;
const MAX_LABEL_LEN = 48;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isSafeHttpsUrl(v: string): boolean {
  try {
    const parsed = new URL(v.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Strictly validates and sanitizes a live app configuration patch before saving
 * to Firestore `app_config/global`. Rejects unknown keys, dangerous values, and
 * respects firestore.rules map size caps.
 */
export function sanitizeLiveAppConfigPatch(raw: unknown): LiveConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const appliedKeys: string[] = [];
  const patch: LiveAppConfigPatch = {};

  if (!isPlainObject(raw)) {
    return {
      valid: false,
      patch: {},
      appliedKeys: [],
      warnings: [],
      errors: ['Attendu : un objet JSON de configuration (ex. { "siteSettings": { ... } }).'],
    };
  }

  for (const key of Object.keys(raw)) {
    if (!['paymentsEnabled', 'siteSettings', 'featureFlags', 'pageConfig', 'appSettings'].includes(key)) {
      warnings.push(`Clé racine ignorée (non autorisée pour modification live) : "${key}".`);
    }
  }

  if (raw.paymentsEnabled !== undefined) {
    if (typeof raw.paymentsEnabled === 'boolean') {
      patch.paymentsEnabled = raw.paymentsEnabled;
      appliedKeys.push(`paymentsEnabled=${String(raw.paymentsEnabled)}`);
    } else {
      errors.push('paymentsEnabled doit être un booléen (true ou false).');
    }
  }

  if (raw.siteSettings !== undefined) {
    if (!isPlainObject(raw.siteSettings)) {
      errors.push('siteSettings doit être un objet JSON.');
    } else {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw.siteSettings)) {
        const spec = ALLOWED_SITE_KEYS.get(k);
        if (!spec) {
          warnings.push(`siteSettings.${k} ignoré (clé non reconnue).`);
          continue;
        }
        if (spec === 'boolean') {
          if (typeof v !== 'boolean') {
            errors.push(`siteSettings.${k} doit être un booléen.`);
          } else {
            clean[k] = v;
            appliedKeys.push(`siteSettings.${k}`);
          }
        } else if (spec === 'hex') {
          if (typeof v !== 'string' || !HEX_COLOR_RE.test(v.trim())) {
            errors.push(`siteSettings.${k} doit être une couleur hexadécimale valide (#RRGGBB).`);
          } else {
            clean[k] = v.trim().toUpperCase();
            appliedKeys.push(`siteSettings.${k}`);
          }
        } else if (spec === 'tone') {
          if (typeof v !== 'string' || !ALLOWED_TONES.has(v as AnnouncementTone)) {
            errors.push(`siteSettings.${k} doit être l'un de : gold, info, success, warning, danger.`);
          } else {
            clean[k] = v;
            appliedKeys.push(`siteSettings.${k}`);
          }
        } else {
          if (typeof v !== 'string') {
            errors.push(`siteSettings.${k} doit être une chaîne de texte.`);
          } else {
            const limit = k === 'appName' ? 80 : MAX_STR_LEN;
            clean[k] = v.trim().slice(0, limit);
            appliedKeys.push(`siteSettings.${k}`);
          }
        }
      }
      if (Object.keys(clean).length > 0) patch.siteSettings = clean;
    }
  }

  if (raw.featureFlags !== undefined) {
    if (!isPlainObject(raw.featureFlags)) {
      errors.push('featureFlags doit être un objet JSON.');
    } else {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw.featureFlags)) {
        if (!ALLOWED_FEATURE_KEYS.has(k)) {
          warnings.push(`featureFlags.${k} ignoré (clé non reconnue).`);
          continue;
        }
        if (typeof v !== 'boolean') {
          errors.push(`featureFlags.${k} doit être un booléen.`);
        } else {
          clean[k] = v;
          appliedKeys.push(`featureFlags.${k}=${String(v)}`);
        }
      }
      if (Object.keys(clean).length > 0) patch.featureFlags = clean;
    }
  }

  if (raw.pageConfig !== undefined) {
    if (!isPlainObject(raw.pageConfig)) {
      errors.push('pageConfig doit être un objet JSON.');
    } else {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw.pageConfig)) {
        if (!ALLOWED_PAGE_KEYS.has(k)) {
          warnings.push(`pageConfig.${k} ignoré (clé non reconnue).`);
          continue;
        }
        if (typeof v !== 'string' || v.trim().length === 0) {
          errors.push(`pageConfig.${k} doit être un texte non vide.`);
        } else {
          clean[k] = v.trim().slice(0, MAX_LABEL_LEN);
          appliedKeys.push(`pageConfig.${k}`);
        }
      }
      if (Object.keys(clean).length > 0) patch.pageConfig = clean;
    }
  }

  if (raw.appSettings !== undefined) {
    if (!isPlainObject(raw.appSettings)) {
      errors.push('appSettings doit être un objet JSON.');
    } else {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw.appSettings)) {
        if (!ALLOWED_APP_SETTING_KEYS.has(k)) {
          warnings.push(`appSettings.${k} ignoré (clé non reconnue).`);
          continue;
        }
        if (typeof v !== 'string' || !isSafeHttpsUrl(v)) {
          errors.push(`appSettings.${k} doit être une URL valide commençant par https:// ou http://.`);
        } else {
          clean[k] = v.trim().slice(0, 512);
          appliedKeys.push(`appSettings.${k}`);
        }
      }
      if (Object.keys(clean).length > 0) patch.appSettings = clean;
    }
  }

  if (errors.length === 0 && appliedKeys.length === 0) {
    errors.push('Aucun paramètre valide à appliquer dans cette configuration.');
  }

  return {
    valid: errors.length === 0,
    patch,
    appliedKeys,
    warnings,
    errors,
  };
}

export function getLiveFlag(cfg: CloudAppConfigSnapshot | null, key: string, defaultValue = true): boolean {
  const val = cfg?.featureFlags?.[key];
  return typeof val === 'boolean' ? val : defaultValue;
}

export function getLiveLabel(cfg: CloudAppConfigSnapshot | null, key: string, fallback: string): string {
  const val = cfg?.pageConfig?.[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim().slice(0, MAX_LABEL_LEN) : fallback;
}

export function applyLiveThemeAndTitle(cfg: CloudAppConfigSnapshot | null): void {
  if (typeof document === 'undefined' || !cfg) return;
  const s = cfg.siteSettings;
  if (!s) return;

  if (typeof s.appName === 'string' && s.appName.trim().length > 0) {
    document.title = s.appName.trim().slice(0, 80);
  }
  const root = document.documentElement;
  if (typeof s.goldAccentHex === 'string' && HEX_COLOR_RE.test(s.goldAccentHex)) {
    root.style.setProperty('--nx-accent-gold', s.goldAccentHex);
  }
  if (typeof s.primaryBgHex === 'string' && HEX_COLOR_RE.test(s.primaryBgHex)) {
    root.style.setProperty('--nx-primary-bg', s.primaryBgHex);
    if (document.body) {
      document.body.style.backgroundColor = s.primaryBgHex;
    }
  }
}

export function buildLiveAnnouncementBanner(cfg: CloudAppConfigSnapshot | null): HTMLElement | null {
  if (typeof document === 'undefined' || !cfg?.siteSettings) return null;
  const s = cfg.siteSettings;
  if (s.announcementEnabled !== true) return null;
  const text = typeof s.announcementText === 'string' ? s.announcementText.trim() : '';
  if (!text) return null;

  const tone: AnnouncementTone =
    typeof s.announcementTone === 'string' && ALLOWED_TONES.has(s.announcementTone as AnnouncementTone)
      ? (s.announcementTone as AnnouncementTone)
      : 'gold';

  const toneCls: Record<AnnouncementTone, string> = {
    gold: 'border-[#D4AF37]/60 bg-gradient-to-r from-[#1A1407] via-[#0E0B06] to-[#1A1407] text-[#F0D98A]',
    info: 'border-cyan-400/50 bg-cyan-950/80 text-cyan-100',
    success: 'border-emerald-400/50 bg-emerald-950/80 text-emerald-100',
    warning: 'border-amber-400/50 bg-amber-950/80 text-amber-100',
    danger: 'border-rose-400/50 bg-rose-950/85 text-rose-100',
  };

  const bar = document.createElement('div');
  bar.setAttribute('data-live-announcement', '1');
  bar.className = `w-full box-border border-b px-4 py-2 text-center text-xs font-semibold tracking-wide ${toneCls[tone]}`;
  bar.textContent = text;
  return bar;
}

export function isLiveMaintenanceActive(cfg: CloudAppConfigSnapshot | null): boolean {
  return cfg?.siteSettings?.maintenanceMode === true;
}

export function shouldBlockForMaintenance(opts: {
  cfg: CloudAppConfigSnapshot | null;
  route: string;
  isSaasAdmin: boolean;
  isFirebaseAdmin: boolean;
}): boolean {
  if (!isLiveMaintenanceActive(opts.cfg)) return false;
  if (opts.isSaasAdmin || opts.isFirebaseAdmin) return false;
  if (opts.route === 'auth' || opts.route === 'admin-claim') return false;
  return true;
}

export function buildMaintenanceScreen(
  cfg: CloudAppConfigSnapshot | null,
  options: { onAdminAccess?: () => void } = {},
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className =
    'min-h-screen w-full bg-[#05070C] text-white flex items-center justify-center p-6 box-border';

  const card = document.createElement('div');
  card.className =
    'max-w-lg w-full rounded-2xl border border-[#D4AF37]/50 bg-[#0A0D14] p-7 text-center space-y-4 shadow-[0_0_40px_rgba(212,175,55,0.18)]';

  const badge = document.createElement('div');
  badge.className =
    'inline-block rounded-full border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-3 py-1 text-[10px] font-black uppercase tracking-[0.18em] text-[#F0D98A]';
  badge.textContent = 'MAINTENANCE PROGRAMMÉE';

  const title = document.createElement('h1');
  title.className = 'font-[Manrope] text-xl font-black text-white';
  title.textContent =
    typeof cfg?.siteSettings?.appName === 'string' && cfg.siteSettings.appName.trim()
      ? cfg.siteSettings.appName.trim()
      : 'NOVEXIA';

  const msg = document.createElement('p');
  msg.className = 'text-sm text-[#CBD5E1] leading-relaxed';
  msg.textContent =
    typeof cfg?.siteSettings?.maintenanceMessage === 'string' && cfg.siteSettings.maintenanceMessage.trim()
      ? cfg.siteSettings.maintenanceMessage.trim()
      : 'Une mise à jour importante est en cours. L’application sera de nouveau accessible très bientôt.';

  card.append(badge, title, msg);

  if (options.onAdminAccess) {
    const divider = document.createElement('div');
    divider.className = 'pt-3 border-t border-white/10 space-y-2.5';

    const adminBtn = document.createElement('button');
    adminBtn.type = 'button';
    adminBtn.className =
      'inline-flex items-center justify-center rounded-xl border border-[#D4AF37] bg-gradient-to-r from-[#B88A1E] via-[#D4AF37] to-[#F0D98A] px-5 py-2.5 text-xs font-black uppercase tracking-[0.14em] text-[#06080D] shadow-[0_0_16px_rgba(212,175,55,0.28)] hover:brightness-110 transition cursor-pointer';
    adminBtn.textContent = 'Accès Administrateur';
    adminBtn.addEventListener('click', options.onAdminAccess);

    const hint = document.createElement('p');
    hint.className = 'text-[11px] text-[#94A3B8]';
    hint.textContent =
      'Administrateur ? Connectez-vous pour entrer dans l’application et désactiver la maintenance.';

    divider.append(adminBtn, hint);
    card.appendChild(divider);
  }

  wrap.appendChild(card);
  return wrap;
}

export function buildAdminMaintenanceBanner(
  onDisable: () => Promise<string | null>,
): HTMLElement {
  const bar = document.createElement('div');
  bar.setAttribute('data-admin-maintenance-bar', '1');
  bar.className =
    'w-full box-border border-b border-[#D4AF37]/60 bg-gradient-to-r from-[#1E1605] via-[#2A1E06] to-[#1E1605] px-4 py-2 flex flex-wrap items-center justify-center gap-3 text-xs text-[#F0D98A]';

  const label = document.createElement('span');
  label.className = 'font-bold tracking-wide';
  label.textContent = 'Mode maintenance actif pour les visiteurs (accès admin maintenu)';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className =
    'rounded-lg border border-[#F0D98A] bg-[#D4AF37] px-3 py-1 text-[11px] font-black uppercase tracking-wider text-[#06080D] hover:bg-[#F0D98A] transition cursor-pointer disabled:opacity-60';
  btn.textContent = 'Désactiver la maintenance';

  const errSpan = document.createElement('span');
  errSpan.className = 'text-[11px] text-rose-300 hidden';

  btn.addEventListener('click', () => {
    void (async () => {
      btn.disabled = true;
      btn.textContent = 'Désactivation…';
      errSpan.classList.add('hidden');
      errSpan.textContent = '';
      try {
        const errText = await onDisable();
        if (errText) {
          errSpan.textContent = errText;
          errSpan.classList.remove('hidden');
          btn.disabled = false;
          btn.textContent = 'Désactiver la maintenance';
        }
      } catch (err) {
        errSpan.textContent = err instanceof Error ? err.message : 'Erreur lors de la désactivation.';
        errSpan.classList.remove('hidden');
        btn.disabled = false;
        btn.textContent = 'Désactiver la maintenance';
      }
    })();
  });

  bar.append(label, btn, errSpan);
  return bar;
}

export const LIVE_CONFIG_PRESETS = {
  announcement: {
    siteSettings: {
      announcementEnabled: true,
      announcementText: 'Bienvenue sur NOVEXIA — nouvelle mise à jour en direct active !',
      announcementTone: 'gold',
    },
  },
  modules: {
    featureFlags: {
      showBtcScanner: true,
      showBtcMining: true,
      showBtcEarn: true,
      showSolanaKeys: true,
      showMusicPlayer: true,
      showQuotaBar: true,
    },
    pageConfig: {
      workspaceLabelGold: 'GOLD AI SIGNALS',
      workspaceLabelBtcScanner: '● BTC AI SCANNER',
      workspaceLabelBtcMining: 'MINING CENTER',
      workspaceLabelBtcEarn: 'BTC EARN',
      workspaceLabelSolana: 'SOLANA & KEYS',
    },
  },
  theme: {
    siteSettings: {
      appName: 'NOVEXIA GOLD AI PRO',
      goldAccentHex: '#D4AF37',
      primaryBgHex: '#06080D',
    },
  },
  maintenance: {
    siteSettings: {
      maintenanceMode: true,
      maintenanceMessage: 'Maintenance en cours pour déployer une amélioration majeure. Merci de patienter quelques minutes.',
    },
  },
  maintenanceOff: {
    siteSettings: {
      maintenanceMode: false,
    },
  },
  payments: {
    paymentsEnabled: true,
  },
} as const;
