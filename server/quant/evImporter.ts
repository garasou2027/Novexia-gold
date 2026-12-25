import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { HistoricalBidAskBar } from '../../src/quant/types.ts';

const EV_IMPORTS_DIR = path.resolve(process.cwd(), 'data', 'quant-ev-imports');
const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB bomb guard
const EXPECTED_KEYS = ['ts', 'o', 'h', 'l', 'c', 'ao', 'ah', 'al', 'ac', 'v'] as const;

export interface EvSamplePreviewRow {
  tsUtc: string;
  bidOpen: number;
  bidHigh: number;
  bidLow: number;
  bidClose: number;
  askOpen: number | null;
  askHigh: number | null;
  askLow: number | null;
  askClose: number | null;
  spread: number | null;
  volume: number | null;
}

export interface EvMonthlyBreakdownRow {
  month: string;
  barCount: number;
  pairedBidAskCount: number;
  unexpectedMissingMinutes: number;
  firstTimestampUtc: string | null;
  lastTimestampUtc: string | null;
}

export interface EvImportReport {
  status:
    | 'COMMITTED'
    | 'PREVIEW_READY'
    | 'EMPTY_PILOT_SLICE'
    | 'REJECTED_INVALID_OHLC'
    | 'REJECTED_INVALID_SCHEMA'
    | 'REJECTED_CHECKSUM_MISMATCH';
  mode: 'preview' | 'commit';
  pilotLockedToQ1_2024: boolean;
  source: 'ev_trading_labs_json_gz';
  providerUrl: string;
  originalFilename: string;
  fileSha256: string;
  importTimestampUtc: string;
  wasGzip: boolean;
  compressedSizeBytes: number;
  uncompressedSizeBytes: number;
  pilotMonthsRequested: string[];
  totalRecordsInFile: number;
  outOfPilotRecordsIgnored: number;
  previewReadyRecords: number;
  importedRecords: number;
  pairedBidAskRecords: number;
  duplicateRecords: number;
  duplicateSamplesUtc: string[];
  invalidOhlcRecords: number;
  invalidTimestampRecords: number;
  invalidSamples: Array<{ index: number; reason: string }>;
  firstTimestampUtc: string | null;
  lastTimestampUtc: string | null;
  missingCandlesUnexpectedMinutes: number;
  bidAskConsistency: {
    pairedPct: number;
    inversionsDetected: number;
    outOfOrderTimestamps: number;
  };
  spreadStatistics: {
    available: boolean;
    mean: number | null;
    p50: number | null;
    p95: number | null;
    p99: number | null;
    max: number | null;
  };
  parquetExportStatus: string;
  schemaInspection: {
    containerKind: string;
    observedKeys: string[];
    missingExpectedKeys: string[];
    extraKeys: string[];
    detectedTsUnits: string[];
    hasBidOhlc: boolean;
    hasAskOhlc: boolean;
    hasVolume: boolean;
    schemaMatchesEvSpec: boolean;
    sampleFirstRecord: Record<string, unknown> | null;
  };
  providerMetadataComparison: {
    expectedBarsAnnual: number | null;
    actualBarsInFile: number;
    barsDelta: number | null;
    expectedSizeBytes: number | null;
    actualSizeBytes: number;
    sizeDeltaBytes: number | null;
    expectedSha256: string | null;
    sha256Match: boolean | null;
  };
  monthlyBreakdown: EvMonthlyBreakdownRow[];
  samplePreviewRows: {
    first: EvSamplePreviewRow[];
    last: EvSamplePreviewRow[];
  };
  remainingYearsImported: false;
  reason?: string;
}

function parseTsToMs(raw: unknown): { ms: number | null; unit: string } {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    if (raw >= 1e12) return { ms: Math.trunc(raw), unit: 'unix_milliseconds' };
    if (raw >= 1e9) return { ms: Math.round(raw * 1000), unit: 'unix_seconds' };
    return { ms: null, unit: 'out_of_range' };
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed)) return { ms: parsed, unit: 'iso_string' };
  }
  return { ms: null, unit: 'invalid' };
}

function optFloat(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function checkOhlc(
  o: number | null,
  h: number | null,
  l: number | null,
  c: number | null,
): string | null {
  if (o === null && h === null && l === null && c === null) return null;
  if (o === null || h === null || l === null || c === null) return 'partial_null_ohlc';
  if (o <= 0 || h <= 0 || l <= 0 || c <= 0) return 'non_positive_price';
  if (l > h || o > h || o < l || c > h || c < l) return 'ohlc_range_violation';
  return null;
}

function isUsDst(d: Date): boolean {
  const y = d.getUTCFullYear();
  const mar1 = new Date(Date.UTC(y, 2, 1));
  const firstSunMar = 1 + ((7 - mar1.getUTCDay()) % 7);
  const dstStart = Date.UTC(y, 2, firstSunMar + 7, 7, 0, 0);
  const nov1 = new Date(Date.UTC(y, 10, 1));
  const firstSunNov = 1 + ((7 - nov1.getUTCDay()) % 7);
  const dstEnd = Date.UTC(y, 10, firstSunNov, 6, 0, 0);
  const ms = d.getTime();
  return ms >= dstStart && ms < dstEnd;
}

function isExpectedMarketClosed(ms: number): boolean {
  const d = new Date(ms);
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  if ((m === 12 && day === 25) || (m === 1 && day === 1)) return true;
  const dst = isUsDst(d);
  const closeH = dst ? 21 : 22;
  const reopenH = dst ? 22 : 23;
  const wd = d.getUTCDay(); // 0=Sun, 6=Sat
  const h = d.getUTCHours();
  if (wd === 6) return true;
  if (wd === 5 && h >= closeH) return true;
  if (wd === 0 && h < reopenH) return true;
  if (wd >= 1 && wd <= 4 && h === closeH) return true;
  return false;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.round((sorted.length - 1) * (p / 100));
  return Number(sorted[idx]!.toFixed(5));
}

export function processEvJsonGzUpload(options: {
  rawBytes: Buffer;
  filename: string;
  pilotMonths?: string[];
  mode?: 'preview' | 'commit';
  expectedBars?: number | null;
  expectedSizeBytes?: number | null;
  expectedSha256?: string | null;
  persistReport?: boolean;
}): { report: EvImportReport; bars: HistoricalBidAskBar[] } {
  const mode: 'preview' | 'commit' = options.mode === 'preview' ? 'preview' : 'commit';
  const importTimestampUtc = new Date().toISOString();
  const filename = path.basename(options.filename || 'ev_xauusd.json.gz').slice(0, 128);
  const fileSha256 = crypto.createHash('sha256').update(options.rawBytes).digest('hex');
  const pilotMonths =
    options.pilotMonths && options.pilotMonths.length > 0
      ? options.pilotMonths
      : ['2024-01', '2024-02', '2024-03'];
  const pilotSet = new Set(pilotMonths);
  const pilotLockedToQ1_2024 =
    pilotMonths.length === 3 &&
    pilotSet.has('2024-01') &&
    pilotSet.has('2024-02') &&
    pilotSet.has('2024-03');

  const shaMatch =
    options.expectedSha256 && options.expectedSha256.trim()
      ? fileSha256.toLowerCase() === options.expectedSha256.trim().toLowerCase()
      : null;

  const baseEmpty = (status: EvImportReport['status'], reason: string): EvImportReport => ({
    status,
    mode,
    pilotLockedToQ1_2024,
    source: 'ev_trading_labs_json_gz',
    providerUrl: 'https://evtradelabs.com/data',
    originalFilename: filename,
    fileSha256,
    importTimestampUtc,
    wasGzip: options.rawBytes.length >= 2 && options.rawBytes[0] === 0x1f && options.rawBytes[1] === 0x8b,
    compressedSizeBytes: options.rawBytes.length,
    uncompressedSizeBytes: 0,
    pilotMonthsRequested: pilotMonths,
    totalRecordsInFile: 0,
    outOfPilotRecordsIgnored: 0,
    previewReadyRecords: 0,
    importedRecords: 0,
    pairedBidAskRecords: 0,
    duplicateRecords: 0,
    duplicateSamplesUtc: [],
    invalidOhlcRecords: 0,
    invalidTimestampRecords: 0,
    invalidSamples: [],
    firstTimestampUtc: null,
    lastTimestampUtc: null,
    missingCandlesUnexpectedMinutes: 0,
    bidAskConsistency: { pairedPct: 0, inversionsDetected: 0, outOfOrderTimestamps: 0 },
    spreadStatistics: { available: false, mean: null, p50: null, p95: null, p99: null, max: null },
    parquetExportStatus: 'SKIPPED_REJECTED',
    schemaInspection: {
      containerKind: 'unparsed',
      observedKeys: [],
      missingExpectedKeys: [...EXPECTED_KEYS],
      extraKeys: [],
      detectedTsUnits: [],
      hasBidOhlc: false,
      hasAskOhlc: false,
      hasVolume: false,
      schemaMatchesEvSpec: false,
      sampleFirstRecord: null,
    },
    providerMetadataComparison: {
      expectedBarsAnnual: options.expectedBars ?? null,
      actualBarsInFile: 0,
      barsDelta: null,
      expectedSizeBytes: options.expectedSizeBytes ?? null,
      actualSizeBytes: options.rawBytes.length,
      sizeDeltaBytes:
        options.expectedSizeBytes != null ? options.rawBytes.length - options.expectedSizeBytes : null,
      expectedSha256: options.expectedSha256 ?? null,
      sha256Match: shaMatch,
    },
    monthlyBreakdown: [],
    samplePreviewRows: { first: [], last: [] },
    remainingYearsImported: false,
    reason,
  });

  if (shaMatch === false) {
    return { report: baseEmpty('REJECTED_CHECKSUM_MISMATCH', 'SHA-256 mismatch against expected checksum.'), bars: [] };
  }

  const wasGzip =
    (options.rawBytes.length >= 2 && options.rawBytes[0] === 0x1f && options.rawBytes[1] === 0x8b) ||
    filename.toLowerCase().endsWith('.gz');
  let uncompressed: Buffer;
  try {
    uncompressed = wasGzip
      ? zlib.gunzipSync(options.rawBytes, { maxOutputLength: MAX_UNCOMPRESSED_BYTES })
      : options.rawBytes;
  } catch (err) {
    return {
      report: baseEmpty('REJECTED_INVALID_SCHEMA', `GZIP decompression failed: ${err instanceof Error ? err.message : String(err)}`),
      bars: [],
    };
  }
  if (uncompressed.length > MAX_UNCOMPRESSED_BYTES) {
    return { report: baseEmpty('REJECTED_INVALID_SCHEMA', 'Decompressed payload exceeds 100 MB safety cap.'), bars: [] };
  }

  let rawRecords: Record<string, unknown>[] = [];
  let containerKind = 'unknown';
  try {
    const parsed: unknown = JSON.parse(uncompressed.toString('utf8'));
    if (Array.isArray(parsed)) {
      containerKind = 'json_array';
      rawRecords = parsed.filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x));
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const key = ['data', 'bars', 'candles', 'records', 'ohlc'].find((k) => Array.isArray(obj[k]));
      if (!key) {
        return { report: baseEmpty('REJECTED_INVALID_SCHEMA', 'JSON wrapper missing recognized candle array key.'), bars: [] };
      }
      containerKind = `json_wrapper.${key}`;
      rawRecords = (obj[key] as unknown[]).filter(
        (x): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x),
      );
    } else {
      return { report: baseEmpty('REJECTED_INVALID_SCHEMA', 'Unsupported top-level JSON structure.'), bars: [] };
    }
  } catch (err) {
    return {
      report: baseEmpty('REJECTED_INVALID_SCHEMA', `JSON parse error: ${err instanceof Error ? err.message : String(err)}`),
      bars: [],
    };
  }

  const keySet = new Set<string>();
  const tsUnits = new Set<string>();
  for (const r of rawRecords.slice(0, 200)) {
    for (const k of Object.keys(r)) keySet.add(k);
    tsUnits.add(parseTsToMs(r.ts).unit);
  }
  const observedKeys = Array.from(keySet).sort();
  const missingExpectedKeys = EXPECTED_KEYS.filter((k) => !keySet.has(k));
  const extraKeys = observedKeys.filter((k) => !(EXPECTED_KEYS as readonly string[]).includes(k));
  const hasBidOhlc = ['o', 'h', 'l', 'c'].every((k) => keySet.has(k));
  const hasAskOhlc = ['ao', 'ah', 'al', 'ac'].every((k) => keySet.has(k));
  const schemaMatchesEvSpec = keySet.has('ts') && hasBidOhlc;

  const schemaInspection: EvImportReport['schemaInspection'] = {
    containerKind,
    observedKeys,
    missingExpectedKeys,
    extraKeys,
    detectedTsUnits: Array.from(tsUnits).sort(),
    hasBidOhlc,
    hasAskOhlc,
    hasVolume: keySet.has('v'),
    schemaMatchesEvSpec,
    sampleFirstRecord: rawRecords[0] ?? null,
  };

  if (!schemaMatchesEvSpec) {
    const r = baseEmpty('REJECTED_INVALID_SCHEMA', `Missing required keys (expected ts, o, h, l, c). Missing: ${missingExpectedKeys.join(', ')}`);
    r.uncompressedSizeBytes = uncompressed.length;
    r.totalRecordsInFile = rawRecords.length;
    r.schemaInspection = schemaInspection;
    return { report: r, bars: [] };
  }

  let invalidOhlc = 0;
  let invalidTs = 0;
  let inversions = 0;
  let outOfOrder = 0;
  let outOfPilot = 0;
  let duplicates = 0;
  let prevTs: number | null = null;
  const invalidSamples: Array<{ index: number; reason: string }> = [];
  const dupSamples: string[] = [];
  const seen = new Map<number, HistoricalBidAskBar>();
  const previewMetaByTs = new Map<number, EvSamplePreviewRow>();
  const spreads: number[] = [];

  for (let i = 0; i < rawRecords.length; i++) {
    const rec = rawRecords[i]!;
    const { ms } = parseTsToMs(rec.ts);
    if (ms === null) {
      invalidTs++;
      if (invalidSamples.length < 10) invalidSamples.push({ index: i, reason: 'invalid_timestamp' });
      continue;
    }
    if (prevTs !== null && ms < prevTs) outOfOrder++;
    prevTs = ms;

    const bo = optFloat(rec.o);
    const bh = optFloat(rec.h);
    const bl = optFloat(rec.l);
    const bc = optFloat(rec.c);
    const ao = optFloat(rec.ao);
    const ah = optFloat(rec.ah);
    const al = optFloat(rec.al);
    const ac = optFloat(rec.ac);
    const v = optFloat(rec.v);

    const bidErr = checkOhlc(bo, bh, bl, bc);
    const askErr = checkOhlc(ao, ah, al, ac);
    if (bidErr || askErr || bc === null) {
      invalidOhlc++;
      if (invalidSamples.length < 10) {
        invalidSamples.push({ index: i, reason: bidErr ?? askErr ?? 'missing_bid_ohlc' });
      }
      continue;
    }

    const d = new Date(ms);
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    if (!pilotSet.has(ym)) {
      outOfPilot++;
      continue;
    }

    if (seen.has(ms)) {
      duplicates++;
      if (dupSamples.length < 10) dupSamples.push(d.toISOString());
      continue;
    }

    let spread: number | undefined;
    if (ac !== null) {
      if (ac < bc || (ao !== null && bo !== null && ao < bo)) inversions++;
      spread = Number((ac - bc).toFixed(5));
      if (spread >= 0) spreads.push(spread);
    }

    seen.set(ms, {
      timestampMs: ms,
      open: bo!,
      high: bh!,
      low: bl!,
      close: bc,
      ...(ac !== null ? { bidClose: bc, askClose: ac, spread } : {}),
      volume: v !== null && v >= 0 ? v : null,
      source: 'ev_trading_labs_json_gz',
    });
    previewMetaByTs.set(ms, {
      tsUtc: d.toISOString(),
      bidOpen: bo!,
      bidHigh: bh!,
      bidLow: bl!,
      bidClose: bc,
      askOpen: ao,
      askHigh: ah,
      askLow: al,
      askClose: ac,
      spread: spread !== undefined ? spread : null,
      volume: v !== null && v >= 0 ? v : null,
    });
  }

  // Strict whole-file rejection on any invalid OHLC or timestamp
  if (invalidOhlc > 0 || invalidTs > 0) {
    const r = baseEmpty('REJECTED_INVALID_OHLC', 'Strict integrity check rejected file due to invalid OHLC or timestamp records.');
    r.uncompressedSizeBytes = uncompressed.length;
    r.totalRecordsInFile = rawRecords.length;
    r.invalidOhlcRecords = invalidOhlc;
    r.invalidTimestampRecords = invalidTs;
    r.invalidSamples = invalidSamples;
    r.duplicateRecords = duplicates;
    r.duplicateSamplesUtc = dupSamples;
    r.schemaInspection = schemaInspection;
    r.providerMetadataComparison.actualBarsInFile = rawRecords.length;
    return { report: r, bars: [] };
  }

  const bars = Array.from(seen.values()).sort((a, b) => a.timestampMs - b.timestampMs);
  const paired = bars.filter((b) => b.bidClose !== undefined && b.askClose !== undefined).length;

  // DST-aware unexpected missing-minute count across requested pilot months + per-month breakdown
  let missingUnexpected = 0;
  const monthlyBreakdown: EvMonthlyBreakdownRow[] = [];
  if (bars.length > 0) {
    const presentMinutes = new Set(bars.map((b) => Math.floor(b.timestampMs / 60_000)));
    const barsByMonth = new Map<string, HistoricalBidAskBar[]>();
    for (const b of bars) {
      const d = new Date(b.timestampMs);
      const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const list = barsByMonth.get(ym);
      if (list) list.push(b);
      else barsByMonth.set(ym, [b]);
    }
    for (const ym of pilotMonths) {
      const [ys, msStr] = ym.split('-');
      const y = Number(ys);
      const m = Number(msStr);
      if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) continue;
      const start = Date.UTC(y, m - 1, 1, 0, 0, 0);
      const end = m === 12 ? Date.UTC(y + 1, 0, 1, 0, 0, 0) : Date.UTC(y, m, 1, 0, 0, 0);
      let monthMissing = 0;
      for (let t = start; t < end; t += 60_000) {
        if (!presentMinutes.has(Math.floor(t / 60_000)) && !isExpectedMarketClosed(t)) {
          monthMissing++;
        }
      }
      missingUnexpected += monthMissing;
      const mBars = barsByMonth.get(ym) ?? [];
      monthlyBreakdown.push({
        month: ym,
        barCount: mBars.length,
        pairedBidAskCount: mBars.filter((b) => b.bidClose !== undefined && b.askClose !== undefined).length,
        unexpectedMissingMinutes: monthMissing,
        firstTimestampUtc: mBars[0] ? new Date(mBars[0].timestampMs).toISOString() : null,
        lastTimestampUtc: mBars[mBars.length - 1] ? new Date(mBars[mBars.length - 1]!.timestampMs).toISOString() : null,
      });
    }
  }

  const firstPreview = bars
    .slice(0, 3)
    .map((b) => previewMetaByTs.get(b.timestampMs))
    .filter((x): x is EvSamplePreviewRow => Boolean(x));
  const lastPreview = bars
    .slice(Math.max(3, bars.length - 3))
    .map((b) => previewMetaByTs.get(b.timestampMs))
    .filter((x): x is EvSamplePreviewRow => Boolean(x));

  spreads.sort((a, b) => a - b);
  const reportStatus: EvImportReport['status'] =
    bars.length === 0
      ? 'EMPTY_PILOT_SLICE'
      : mode === 'preview'
        ? 'PREVIEW_READY'
        : 'COMMITTED';

  const report: EvImportReport = {
    status: reportStatus,
    mode,
    pilotLockedToQ1_2024,
    source: 'ev_trading_labs_json_gz',
    providerUrl: 'https://evtradelabs.com/data',
    originalFilename: filename,
    fileSha256,
    importTimestampUtc,
    wasGzip,
    compressedSizeBytes: options.rawBytes.length,
    uncompressedSizeBytes: uncompressed.length,
    pilotMonthsRequested: pilotMonths,
    totalRecordsInFile: rawRecords.length,
    outOfPilotRecordsIgnored: outOfPilot,
    previewReadyRecords: bars.length,
    importedRecords: mode === 'commit' ? bars.length : 0,
    pairedBidAskRecords: paired,
    duplicateRecords: duplicates,
    duplicateSamplesUtc: dupSamples,
    invalidOhlcRecords: 0,
    invalidTimestampRecords: 0,
    invalidSamples: [],
    firstTimestampUtc: bars[0] ? new Date(bars[0].timestampMs).toISOString() : null,
    lastTimestampUtc: bars[bars.length - 1] ? new Date(bars[bars.length - 1]!.timestampMs).toISOString() : null,
    missingCandlesUnexpectedMinutes: missingUnexpected,
    bidAskConsistency: {
      pairedPct: bars.length > 0 ? Number(((paired / bars.length) * 100).toFixed(2)) : 0,
      inversionsDetected: inversions,
      outOfOrderTimestamps: outOfOrder,
    },
    spreadStatistics: {
      available: spreads.length > 0,
      mean: spreads.length > 0 ? Number((spreads.reduce((a, b) => a + b, 0) / spreads.length).toFixed(5)) : null,
      p50: percentile(spreads, 50),
      p95: percentile(spreads, 95),
      p99: percentile(spreads, 99),
      max: spreads.length > 0 ? Number(spreads[spreads.length - 1]!.toFixed(5)) : null,
    },
    parquetExportStatus:
      mode === 'preview'
        ? 'PREVIEW_ONLY_NOT_EXPORTED (Node runtime lacks pyarrow; commit stores M1 archive in memory/JSON; use .venv-quant Python CLI for Parquet ZSTD export)'
        : 'PARQUET_EXPORT_PENDING_PYTHON_PYARROW (Node runtime lacks pyarrow; run `python3 -m quant_engine.cli import-ev-json-gz` in .venv-quant for Parquet ZSTD export)',
    schemaInspection,
    providerMetadataComparison: {
      expectedBarsAnnual: options.expectedBars ?? null,
      actualBarsInFile: rawRecords.length,
      barsDelta: options.expectedBars != null ? rawRecords.length - options.expectedBars : null,
      expectedSizeBytes: options.expectedSizeBytes ?? null,
      actualSizeBytes: options.rawBytes.length,
      sizeDeltaBytes:
        options.expectedSizeBytes != null ? options.rawBytes.length - options.expectedSizeBytes : null,
      expectedSha256: options.expectedSha256 ?? null,
      sha256Match: shaMatch,
    },
    monthlyBreakdown,
    samplePreviewRows: {
      first: firstPreview,
      last: lastPreview,
    },
    remainingYearsImported: false,
  };

  if (mode === 'commit' && (options.persistReport ?? process.env.NOVEXIA_DISABLE_DISK_STORE !== '1')) {
    try {
      fs.mkdirSync(EV_IMPORTS_DIR, { recursive: true });
      const logPath = path.join(EV_IMPORTS_DIR, `ev-import-${Date.now()}.json`);
      fs.writeFileSync(logPath, JSON.stringify(report, null, 2), 'utf8');
    } catch {
      // Non-fatal in ephemeral containers
    }
  }

  return { report, bars: mode === 'commit' ? bars : [] };
}

export function listEvImportReports(): EvImportReport[] {
  if (process.env.NOVEXIA_DISABLE_DISK_STORE === '1') return [];
  try {
    if (!fs.existsSync(EV_IMPORTS_DIR)) return [];
    const files = fs
      .readdirSync(EV_IMPORTS_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse()
      .slice(0, 20);
    return files.map((f) => JSON.parse(fs.readFileSync(path.join(EV_IMPORTS_DIR, f), 'utf8')) as EvImportReport);
  } catch {
    return [];
  }
}
