import type { OhlcCandle } from '../../src/xauusd/types.ts';
import type { MarketSessionId, SessionSummary } from '../../src/xauusd/analysisTypes.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';

function getLocalHour(timestampMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date(timestampMs));
  const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '0';
  return Number.parseInt(hourStr, 10) % 24;
}

/**
 * DST-aware session membership using real IANA timezones (Asia/Tokyo, Europe/London, America/New_York).
 */
export function isInSession(timestampMs: number, session: MarketSessionId): boolean {
  const tokyoHour = getLocalHour(timestampMs, 'Asia/Tokyo');
  const londonHour = getLocalHour(timestampMs, 'Europe/London');
  const nyHour = getLocalHour(timestampMs, 'America/New_York');

  const inTokyo = tokyoHour >= 9 && tokyoHour < 18;
  const inLondon = londonHour >= 8 && londonHour < 17;
  const inNy = nyHour >= 8 && nyHour < 17;

  switch (session) {
    case 'ASIAN':
      return inTokyo;
    case 'LONDON':
      return inLondon;
    case 'NEW_YORK':
      return inNy;
    case 'LONDON_NY_OVERLAP':
      return inLondon && inNy;
  }
}

export function getPrimarySession(timestampMs: number): MarketSessionId {
  if (isInSession(timestampMs, 'LONDON_NY_OVERLAP')) return 'LONDON_NY_OVERLAP';
  if (isInSession(timestampMs, 'LONDON')) return 'LONDON';
  if (isInSession(timestampMs, 'NEW_YORK')) return 'NEW_YORK';
  return 'ASIAN';
}

const SESSION_META: Array<{ id: MarketSessionId; label: string; windowNote: string }> = [
  { id: 'ASIAN', label: 'Asian Session (Tokyo)', windowNote: '09:00–18:00 Asia/Tokyo (no DST)' },
  { id: 'LONDON', label: 'London Session', windowNote: '08:00–17:00 Europe/London (DST-aware)' },
  { id: 'NEW_YORK', label: 'New York Session', windowNote: '08:00–17:00 America/New_York (DST-aware)' },
  {
    id: 'LONDON_NY_OVERLAP',
    label: 'London / NY Overlap',
    windowNote: 'Simultaneous Europe/London & America/New_York liquidity window',
  },
];

export function analyzeMarketSessions(
  candles: OhlcCandle[],
  atr14: number | null,
  nowMs = Date.now(),
): SessionSummary[] {
  return SESSION_META.map((meta) => {
    const active = isInSession(nowMs, meta.id);
    // Use candles from the last 24h for intraday session ranges (or full series fallback if D1)
    const cutoff = nowMs - 36 * 3_600_000;
    const recent = candles.filter((c) => c.timestampMs >= cutoff && isInSession(c.timestampMs, meta.id));

    if (recent.length === 0) {
      return {
        session: meta.id,
        label: meta.label,
        active,
        openPrice: null,
        highPrice: null,
        lowPrice: null,
        range: null,
        volatilityLabel: 'UNAVAILABLE',
        rangeBreakout: 'UNAVAILABLE',
        windowNote: meta.windowNote,
        lastUpdatedUtc: null,
      };
    }

    const openPrice = recent[0].open;
    const highPrice = Math.max(...recent.map((c) => c.high));
    const lowPrice = Math.min(...recent.map((c) => c.low));
    const range = Number((highPrice - lowPrice).toFixed(3));
    const latestPrice = candles[candles.length - 1]?.close ?? recent[recent.length - 1].close;

    let volatilityLabel: SessionSummary['volatilityLabel'] = 'NORMAL';
    if (atr14 !== null && atr14 > 0) {
      const ratio = range / (atr14 * Math.sqrt(Math.max(1, recent.length)));
      if (ratio < 0.7) volatilityLabel = 'LOW';
      else if (ratio > 1.4) volatilityLabel = 'HIGH';
    }

    let rangeBreakout: SessionSummary['rangeBreakout'] = 'INSIDE';
    if (latestPrice > highPrice) rangeBreakout = 'BULLISH_BREAK';
    else if (latestPrice < lowPrice) rangeBreakout = 'BEARISH_BREAK';

    return {
      session: meta.id,
      label: meta.label,
      active,
      openPrice: Number(openPrice.toFixed(3)),
      highPrice: Number(highPrice.toFixed(3)),
      lowPrice: Number(lowPrice.toFixed(3)),
      range,
      volatilityLabel,
      rangeBreakout,
      windowNote: meta.windowNote,
      lastUpdatedUtc: formatDualTimestamp(recent[recent.length - 1].timestampMs).utc,
    };
  });
}
