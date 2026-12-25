import fs from 'node:fs';
import path from 'node:path';
import {
  QUANT_TIMEFRAMES,
  TEN_YEAR_END_ISO,
  TEN_YEAR_START_ISO,
  type HistoricalBidAskBar,
  type HistoricalCoverageReportDto,
  type MissingPeriodDto,
  type QuantTimeframe,
  type SeasonalityBucketDto,
  type SeasonalityReportDto,
  type TimeframeCoverageDto,
  type VolatilityRegime,
} from '../../src/quant/types.ts';
import type { OhlcCandle } from '../../src/xauusd/types.ts';
import { getPrimarySession } from '../analysis/sessions.ts';

const HISTORY_DIR = path.resolve(process.cwd(), 'data', 'quant-history');
const START_MS = Date.parse(TEN_YEAR_START_ISO);
const END_MS = Date.parse(TEN_YEAR_END_ISO);
const DAY_MS = 86_400_000;

const EXPECTED_GAP_DAYS: Record<QuantTimeframe, number> = {
  M1: 4,
  M5: 4,
  M15: 4,
  M30: 4,
  H1: 4,
  H4: 5,
  D1: 6,
};

function parseTimestampToMs(raw: string): number {
  const s = raw.trim();
  if (!s) return NaN;
  if (/^\d{13}$/.test(s)) return Number(s);
  if (/^\d{10}$/.test(s)) return Number(s) * 1000;
  // Handle Dukascopy format e.g. "01.01.2016 00:00:00.000 GMT+0000"
  const dk = s.match(/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (dk) {
    return Date.UTC(
      Number(dk[3]),
      Number(dk[2]) - 1,
      Number(dk[1]),
      Number(dk[4]),
      Number(dk[5]),
      Number(dk[6]),
    );
  }
  const iso = Date.parse(s.includes('T') || s.endsWith('Z') ? s : `${s.replace(' ', 'T')}Z`);
  return Number.isFinite(iso) ? iso : NaN;
}

/**
 * Parses verifiable historical XAUUSD CSV (generic OHLCV or Dukascopy Bid/Ask format).
 * Strictly rejects NaN, inverted high/low, and non-positive prices.
 */
export function parseHistoricalCsv(csvText: string, sourceLabel: string): HistoricalBidAskBar[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return [];

  const header = lines[0]!.toLowerCase().split(/[,;\t]/).map((h) => h.trim());
  const looksLikeHeader = header.some((h) => /time|date|open|high|low|close|bid/.test(h));
  const startIdx = looksLikeHeader ? 1 : 0;

  const findCol = (...names: string[]) => header.findIndex((h) => names.some((n) => h.includes(n)));
  const tsIdx = looksLikeHeader ? Math.max(0, findCol('time', 'date', 'gmt')) : 0;
  const oIdx = looksLikeHeader ? findCol('bidopen', 'open') : 1;
  const hIdx = looksLikeHeader ? findCol('bidhigh', 'high') : 2;
  const lIdx = looksLikeHeader ? findCol('bidlow', 'low') : 3;
  const cIdx = looksLikeHeader ? findCol('bidclose', 'close') : 4;
  const askCIdx = looksLikeHeader ? findCol('askclose', 'ask') : -1;
  const vIdx = looksLikeHeader ? findCol('volume', 'vol') : 5;

  const bars: HistoricalBidAskBar[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = lines[i]!.split(/[,;\t]/).map((c) => c.trim());
    const timestampMs = parseTimestampToMs(cols[tsIdx] ?? '');
    const open = Number(cols[oIdx >= 0 ? oIdx : 1]);
    const high = Number(cols[hIdx >= 0 ? hIdx : 2]);
    const low = Number(cols[lIdx >= 0 ? lIdx : 3]);
    const close = Number(cols[cIdx >= 0 ? cIdx : 4]);
    if (
      !Number.isFinite(timestampMs) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0 ||
      high < low
    ) {
      continue;
    }
    const askCloseRaw = askCIdx >= 0 ? Number(cols[askCIdx]) : NaN;
    const bidClose = Number.isFinite(askCloseRaw) ? close : undefined;
    const askClose = Number.isFinite(askCloseRaw) && askCloseRaw >= close ? askCloseRaw : undefined;
    const spread = bidClose !== undefined && askClose !== undefined ? Number((askClose - bidClose).toFixed(4)) : undefined;
    const volRaw = vIdx >= 0 ? Number(cols[vIdx]) : NaN;

    bars.push({
      timestampMs,
      open,
      high,
      low,
      close,
      ...(bidClose !== undefined ? { bidClose } : {}),
      ...(askClose !== undefined ? { askClose } : {}),
      ...(spread !== undefined ? { spread } : {}),
      volume: Number.isFinite(volRaw) && volRaw >= 0 ? volRaw : null,
      source: sourceLabel.slice(0, 64),
    });
  }

  bars.sort((a, b) => a.timestampMs - b.timestampMs);
  // Deduplicate by timestampMs keeping latest imported entry
  const deduped = new Map<number, HistoricalBidAskBar>();
  for (const b of bars) deduped.set(b.timestampMs, b);
  return Array.from(deduped.values()).sort((a, b) => a.timestampMs - b.timestampMs);
}

export class QuantHistoricalStore {
  private readonly persistToDisk: boolean;
  private cache = new Map<QuantTimeframe, HistoricalBidAskBar[]>();

  constructor(options: { persistToDisk?: boolean } = {}) {
    this.persistToDisk =
      options.persistToDisk ?? process.env.NOVEXIA_DISABLE_DISK_STORE !== '1';
  }

  private filePath(tf: QuantTimeframe): string {
    return path.join(HISTORY_DIR, `${tf}.json`);
  }

  getBars(tf: QuantTimeframe): HistoricalBidAskBar[] {
    if (this.cache.has(tf)) return this.cache.get(tf)!;
    if (!this.persistToDisk) {
      this.cache.set(tf, []);
      return [];
    }
    try {
      const fp = this.filePath(tf);
      if (!fs.existsSync(fp)) {
        this.cache.set(tf, []);
        return [];
      }
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as HistoricalBidAskBar[];
      const valid = Array.isArray(parsed) ? parsed : [];
      this.cache.set(tf, valid);
      return valid;
    } catch {
      this.cache.set(tf, []);
      return [];
    }
  }

  toOhlcCandles(tf: QuantTimeframe): OhlcCandle[] {
    return this.getBars(tf).map((b) => ({
      timestampMs: b.timestampMs,
      timestampUtc: new Date(b.timestampMs).toISOString(),
      timestampAlgiers: formatAlgiersHourLabel(b.timestampMs),
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume ?? null,
    }));
  }

  ingestBars(tf: QuantTimeframe, incoming: HistoricalBidAskBar[]): {
    added: number;
    total: number;
  } {
    const existing = this.getBars(tf);
    const map = new Map<number, HistoricalBidAskBar>();
    for (const b of existing) map.set(b.timestampMs, b);
    const before = map.size;
    for (const b of incoming) map.set(b.timestampMs, b);
    const merged = Array.from(map.values()).sort((a, b) => a.timestampMs - b.timestampMs);
    this.cache.set(tf, merged);
    if (this.persistToDisk) {
      try {
        if (!fs.existsSync(HISTORY_DIR)) fs.mkdirSync(HISTORY_DIR, { recursive: true });
        fs.writeFileSync(this.filePath(tf), JSON.stringify(merged), 'utf8');
      } catch {
        // Non-fatal in ephemeral containers
      }
    }
    return { added: merged.length - before, total: merged.length };
  }

  getTimeframeCoverage(tf: QuantTimeframe): TimeframeCoverageDto {
    const bars = this.getBars(tf);
    const targetMonths = 120; // Jan 2016 – Dec 2025 inclusive
    if (bars.length === 0) {
      return {
        timeframe: tf,
        barCount: 0,
        earliestUtc: null,
        latestUtc: null,
        hasBidAsk: false,
        sources: [],
        targetRangeStartUtc: TEN_YEAR_START_ISO,
        targetRangeEndUtc: TEN_YEAR_END_ISO,
        coveredMonths: 0,
        targetMonths,
        completenessPct: 0,
        missingPeriods: [
          {
            startUtc: TEN_YEAR_START_ISO,
            endUtc: TEN_YEAR_END_ISO,
            durationDays: Math.round((END_MS - START_MS) / DAY_MS),
          },
        ],
        status: 'MISSING',
      };
    }

    const monthsSet = new Set<string>();
    const sourcesSet = new Set<string>();
    let hasBidAsk = false;
    for (const b of bars) {
      sourcesSet.add(b.source);
      if (b.bidClose !== undefined && b.askClose !== undefined) hasBidAsk = true;
      if (b.timestampMs >= START_MS && b.timestampMs <= END_MS) {
        const d = new Date(b.timestampMs);
        monthsSet.add(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
      }
    }

    const missingPeriods: MissingPeriodDto[] = [];
    const firstMs = bars[0]!.timestampMs;
    const lastMs = bars[bars.length - 1]!.timestampMs;
    if (firstMs > START_MS + EXPECTED_GAP_DAYS[tf] * DAY_MS) {
      missingPeriods.push({
        startUtc: TEN_YEAR_START_ISO,
        endUtc: new Date(firstMs).toISOString(),
        durationDays: Math.round((firstMs - START_MS) / DAY_MS),
      });
    }
    const maxGapMs = EXPECTED_GAP_DAYS[tf] * DAY_MS;
    for (let i = 1; i < bars.length; i++) {
      const gap = bars[i]!.timestampMs - bars[i - 1]!.timestampMs;
      if (gap > maxGapMs && missingPeriods.length < 15) {
        missingPeriods.push({
          startUtc: new Date(bars[i - 1]!.timestampMs).toISOString(),
          endUtc: new Date(bars[i]!.timestampMs).toISOString(),
          durationDays: Math.round(gap / DAY_MS),
        });
      }
    }
    if (lastMs < END_MS - EXPECTED_GAP_DAYS[tf] * DAY_MS) {
      missingPeriods.push({
        startUtc: new Date(lastMs).toISOString(),
        endUtc: TEN_YEAR_END_ISO,
        durationDays: Math.round((END_MS - lastMs) / DAY_MS),
      });
    }

    const completenessPct = Number(((monthsSet.size / targetMonths) * 100).toFixed(1));
    return {
      timeframe: tf,
      barCount: bars.length,
      earliestUtc: new Date(firstMs).toISOString(),
      latestUtc: new Date(lastMs).toISOString(),
      hasBidAsk,
      sources: Array.from(sourcesSet),
      targetRangeStartUtc: TEN_YEAR_START_ISO,
      targetRangeEndUtc: TEN_YEAR_END_ISO,
      coveredMonths: monthsSet.size,
      targetMonths,
      completenessPct,
      missingPeriods,
      status: completenessPct >= 95 ? 'COMPLETE' : 'PARTIAL',
    };
  }

  getCoverageReport(): HistoricalCoverageReportDto {
    const timeframes = QUANT_TIMEFRAMES.map((tf) => this.getTimeframeCoverage(tf));
    const avg = timeframes.reduce((sum, t) => sum + t.completenessPct, 0) / timeframes.length;
    return {
      instrument: 'XAUUSD',
      targetStartUtc: TEN_YEAR_START_ISO,
      targetEndUtc: TEN_YEAR_END_ISO,
      recommendedSource: 'Dukascopy Historical Data Feed (XAUUSD Bid/Ask CSV export)',
      setupInstructions: [
        'Download XAUUSD 2016–2025 CSV files (Bid/Ask or OHLC) from Dukascopy Historical Data Feed.',
        'Upload each timeframe (M1/M5/M15/M30/H1/H4/D1) via Admin → Quant AI v2 → Historical Importer.',
        'NOVEXIA never invents missing 2016–2025 candles; gaps remain explicitly listed until imported.',
      ],
      timeframes,
      overallCompletenessPct: Number(avg.toFixed(1)),
      generatedAtUtc: new Date().toISOString(),
    };
  }
}

function formatAlgiersHourLabel(tsMs: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Algiers',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(tsMs));
}

function getAlgiersHour(tsMs: number): number {
  const h = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Algiers',
    hour: '2-digit',
    hour12: false,
  }).format(new Date(tsMs));
  return Number.parseInt(h, 10) % 24;
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function buildBuckets(
  items: Map<string, { label: string; returnsBps: number[]; ranges: number[]; bullish: number; falseBreak: number; reversal: number }>,
  globalAvgRange: number,
): SeasonalityBucketDto[] {
  const out: SeasonalityBucketDto[] = [];
  for (const [key, acc] of items.entries()) {
    const n = acc.returnsBps.length;
    if (n === 0) continue;
    const avgReturnBps = acc.returnsBps.reduce((a, b) => a + b, 0) / n;
    const avgRange = acc.ranges.reduce((a, b) => a + b, 0) / n;
    const relVol = globalAvgRange > 0 ? avgRange / globalAvgRange : 1;
    const volatilityLabel: VolatilityRegime =
      relVol < 0.7 ? 'LOW' : relVol > 1.7 ? 'EXTREME' : relVol > 1.25 ? 'HIGH' : 'NORMAL';
    const std = Math.sqrt(
      acc.returnsBps.reduce((s, r) => s + (r - avgReturnBps) ** 2, 0) / Math.max(1, n),
    );
    const riskAdjustedScore = std > 0 ? Number((Math.abs(avgReturnBps) / std).toFixed(3)) : 0;
    out.push({
      key,
      label: acc.label,
      sampleBars: n,
      avgReturnBps: Number(avgReturnBps.toFixed(2)),
      bullishPct: Number(((acc.bullish / n) * 100).toFixed(1)),
      avgRange: Number(avgRange.toFixed(3)),
      volatilityLabel,
      falseBreakoutRatePct: Number(((acc.falseBreak / n) * 100).toFixed(1)),
      reversalRatePct: Number(((acc.reversal / n) * 100).toFixed(1)),
      riskAdjustedScore,
    });
  }
  return out;
}

/**
 * Computes genuine time & seasonality statistics strictly from supplied real XAUUSD candles.
 * Never fabricates missing weekdays/hours/years.
 */
export function computeSeasonalityReport(
  tf: QuantTimeframe,
  bars: Array<{ timestampMs: number; open: number; high: number; low: number; close: number }>,
): SeasonalityReportDto {
  if (bars.length === 0) {
    return {
      timeframe: tf,
      barCount: 0,
      hasData: false,
      timezoneCanonical: 'UTC',
      localDisplayTimezone: 'Africa/Algiers',
      disclaimer:
        'Historical seasonality does NOT guarantee future performance. No fabricated data is displayed.',
      byWeekday: [],
      byHourUtcAndAlgiers: [],
      bySession: [],
      byMonth: [],
      byYear: [],
      note: 'No verified historical bars available for this timeframe yet. Import Dukascopy CSV or sync live Twelve Data bars.',
    };
  }

  const byDay = new Map<string, { label: string; returnsBps: number[]; ranges: number[]; bullish: number; falseBreak: number; reversal: number }>();
  const byHour = new Map<string, { label: string; returnsBps: number[]; ranges: number[]; bullish: number; falseBreak: number; reversal: number }>();
  const bySess = new Map<string, { label: string; returnsBps: number[]; ranges: number[]; bullish: number; falseBreak: number; reversal: number }>();
  const byMon = new Map<string, { label: string; returnsBps: number[]; ranges: number[]; bullish: number; falseBreak: number; reversal: number }>();
  const byYr = new Map<string, { label: string; returnsBps: number[]; ranges: number[]; bullish: number; falseBreak: number; reversal: number }>();

  const push = (
    map: typeof byDay,
    key: string,
    label: string,
    retBps: number,
    range: number,
    isBull: boolean,
    isFalseBreak: boolean,
    isRev: boolean,
  ) => {
    let e = map.get(key);
    if (!e) {
      e = { label, returnsBps: [], ranges: [], bullish: 0, falseBreak: 0, reversal: 0 };
      map.set(key, e);
    }
    e.returnsBps.push(retBps);
    e.ranges.push(range);
    if (isBull) e.bullish++;
    if (isFalseBreak) e.falseBreak++;
    if (isRev) e.reversal++;
  };

  let totalRange = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    const prev = i > 0 ? bars[i - 1]! : null;
    const range = Math.max(0, b.high - b.low);
    totalRange += range;
    const retBps = b.open > 0 ? ((b.close - b.open) / b.open) * 10_000 : 0;
    const isBull = b.close > b.open;
    const body = Math.abs(b.close - b.open);
    const upperWick = b.high - Math.max(b.open, b.close);
    const lowerWick = Math.min(b.open, b.close) - b.low;
    const isFalseBreak = prev !== null && ((b.high > prev.high && b.close < prev.high) || (b.low < prev.low && b.close > prev.low));
    const isRev = range > 0 && Math.max(upperWick, lowerWick) > body * 1.5;

    const d = new Date(b.timestampMs);
    const dow = d.getUTCDay();
    if (dow >= 1 && dow <= 5) {
      push(byDay, String(dow), WEEKDAY_NAMES[dow]!, retBps, range, isBull, isFalseBreak, isRev);
    }
    const hUtc = d.getUTCHours();
    const hDz = getAlgiersHour(b.timestampMs);
    push(
      byHour,
      String(hUtc).padStart(2, '0'),
      `${String(hUtc).padStart(2, '0')}:00 UTC (${String(hDz).padStart(2, '0')}:00 DZ)`,
      retBps,
      range,
      isBull,
      isFalseBreak,
      isRev,
    );
    const sess = getPrimarySession(b.timestampMs);
    push(bySess, sess, sess.replace(/_/g, ' '), retBps, range, isBull, isFalseBreak, isRev);
    const mon = d.getUTCMonth();
    push(byMon, String(mon + 1).padStart(2, '0'), MONTH_NAMES[mon]!, retBps, range, isBull, isFalseBreak, isRev);
    const yr = String(d.getUTCFullYear());
    push(byYr, yr, yr, retBps, range, isBull, isFalseBreak, isRev);
  }

  const globalAvgRange = totalRange / Math.max(1, bars.length);
  return {
    timeframe: tf,
    barCount: bars.length,
    hasData: true,
    timezoneCanonical: 'UTC',
    localDisplayTimezone: 'Africa/Algiers',
    disclaimer:
      'Historical seasonality is descriptive only and does NOT guarantee future performance.',
    byWeekday: buildBuckets(byDay, globalAvgRange).sort((a, b) => a.key.localeCompare(b.key)),
    byHourUtcAndAlgiers: buildBuckets(byHour, globalAvgRange).sort((a, b) => a.key.localeCompare(b.key)),
    bySession: buildBuckets(bySess, globalAvgRange),
    byMonth: buildBuckets(byMon, globalAvgRange).sort((a, b) => a.key.localeCompare(b.key)),
    byYear: buildBuckets(byYr, globalAvgRange).sort((a, b) => a.key.localeCompare(b.key)),
    note: `Computed from ${bars.length} real verified XAUUSD bars (UTC canonical, DST-aware sessions, displayed in Africa/Algiers).`,
  };
}

export const quantHistoricalStore = new QuantHistoricalStore();
