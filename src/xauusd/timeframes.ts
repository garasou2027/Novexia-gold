import { TIMEFRAMES, type Timeframe } from './types.ts';

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  M1: 60_000,
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
};

export const TWELVEDATA_INTERVAL_MAP: Record<Timeframe, string> = {
  M1: '1min',
  M5: '5min',
  M15: '15min',
  M30: '30min',
  H1: '1h',
  H4: '4h',
  D1: '1day',
};

export function isValidTimeframe(value: unknown): value is Timeframe {
  return typeof value === 'string' && (TIMEFRAMES as readonly string[]).includes(value);
}

export function getTimeframeMs(tf: Timeframe): number {
  return TIMEFRAME_MS[tf];
}

const utcFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const algiersFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Algiers',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function formatDualTimestamp(input: Date | number | string): {
  utc: string;
  algiers: string;
  isoUtc: string;
} {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    return {
      utc: 'Invalid date UTC',
      algiers: 'Invalid date CET',
      isoUtc: '',
    };
  }
  const isoUtc = date.toISOString();
  const utc = `${utcFormatter.format(date).replace(',', '')} UTC`;
  const algiers = `${algiersFormatter.format(date).replace(',', '')} DZ (UTC+1)`;
  return { utc, algiers, isoUtc };
}

export function formatChartAxisTime(timestampMs: number, timeframe: Timeframe): string {
  const date = new Date(timestampMs);
  if (timeframe === 'D1') {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      day: '2-digit',
      month: 'short',
    }).format(date);
  }
  if (timeframe === 'H4' || timeframe === 'H1') {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  }
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}
