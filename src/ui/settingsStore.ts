import type { Timeframe } from '../xauusd/types.ts';
import { formatDualTimestamp } from '../xauusd/timeframes.ts';

export type DetectionSensitivity = 'low' | 'normal' | 'high';
export type TimezoneMode = 'dual' | 'algiers' | 'utc';

export interface NovexiaSettings {
  primaryTimeframe: Timeframe;
  entryTimeframe: Timeframe;
  detectionSensitivity: DetectionSensitivity;
  minConfluence: number;
  minRiskReward: number;
  newsFilterEnabled: boolean;
  newsBlackoutMinutes: number;
  maxDataAgeSec: number;
  notificationsEnabled: boolean;
  timezoneMode: TimezoneMode;
}

export const DEFAULT_SETTINGS: NovexiaSettings = {
  primaryTimeframe: 'M15',
  entryTimeframe: 'M5',
  detectionSensitivity: 'normal',
  minConfluence: 62,
  minRiskReward: 1.8,
  newsFilterEnabled: true,
  newsBlackoutMinutes: 30,
  maxDataAgeSec: 120,
  notificationsEnabled: true,
  timezoneMode: 'dual',
};

const SETTINGS_KEY = 'novexia_xauusd_settings_v1';
const NOTIFS_KEY = 'novexia_xauusd_notifications_v1';

export function loadSettings(): NovexiaSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<NovexiaSettings>;
    return {
      primaryTimeframe: parsed.primaryTimeframe ?? DEFAULT_SETTINGS.primaryTimeframe,
      entryTimeframe: parsed.entryTimeframe ?? DEFAULT_SETTINGS.entryTimeframe,
      detectionSensitivity: parsed.detectionSensitivity ?? DEFAULT_SETTINGS.detectionSensitivity,
      minConfluence:
        typeof parsed.minConfluence === 'number'
          ? Math.max(30, Math.min(95, parsed.minConfluence))
          : DEFAULT_SETTINGS.minConfluence,
      minRiskReward:
        typeof parsed.minRiskReward === 'number'
          ? Math.max(1.0, Math.min(5.0, parsed.minRiskReward))
          : DEFAULT_SETTINGS.minRiskReward,
      newsFilterEnabled:
        typeof parsed.newsFilterEnabled === 'boolean'
          ? parsed.newsFilterEnabled
          : DEFAULT_SETTINGS.newsFilterEnabled,
      newsBlackoutMinutes:
        typeof parsed.newsBlackoutMinutes === 'number'
          ? Math.max(0, Math.min(120, parsed.newsBlackoutMinutes))
          : DEFAULT_SETTINGS.newsBlackoutMinutes,
      maxDataAgeSec:
        typeof parsed.maxDataAgeSec === 'number'
          ? Math.max(30, Math.min(3600, parsed.maxDataAgeSec))
          : DEFAULT_SETTINGS.maxDataAgeSec,
      notificationsEnabled:
        typeof parsed.notificationsEnabled === 'boolean'
          ? parsed.notificationsEnabled
          : DEFAULT_SETTINGS.notificationsEnabled,
      timezoneMode: parsed.timezoneMode ?? DEFAULT_SETTINGS.timezoneMode,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(next: NovexiaSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export type NotificationKind =
  | 'NEW_BUY'
  | 'NEW_SELL'
  | 'CANCELLED'
  | 'TRIGGERED'
  | 'INVALIDATION'
  | 'NEWS_ALERT'
  | 'DATA_ISSUE';

export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  title: string;
  message: string;
  disclaimer: 'Analyse uniquement — aucune exécution d’ordre.';
  createdAtUtc: string;
  createdAtAlgiers: string;
  read: boolean;
}

export function loadNotifications(): NotificationItem[] {
  try {
    const raw = localStorage.getItem(NOTIFS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as NotificationItem[];
    return Array.isArray(parsed) ? parsed.slice(0, 40) : [];
  } catch {
    return [];
  }
}

export function persistNotifications(items: NotificationItem[]): void {
  try {
    localStorage.setItem(NOTIFS_KEY, JSON.stringify(items.slice(0, 40)));
  } catch {
    // Ignore storage errors
  }
}

export function createNotification(
  kind: NotificationKind,
  title: string,
  message: string,
): NotificationItem {
  const dual = formatDualTimestamp(Date.now());
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    kind,
    title,
    message,
    disclaimer: 'Analyse uniquement — aucune exécution d’ordre.',
    createdAtUtc: dual.utc,
    createdAtAlgiers: dual.algiers,
    read: false,
  };
}
