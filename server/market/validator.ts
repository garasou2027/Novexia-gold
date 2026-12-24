import {
  ALLOWED_INSTRUMENT,
  type FeedStatus,
  type OhlcCandle,
  type QualityCheckResult,
  type Timeframe,
  type ValidationReport,
  type XauusdQuote,
} from '../../src/xauusd/types.ts';
import { formatDualTimestamp, getTimeframeMs } from '../../src/xauusd/timeframes.ts';
import {
  DEFAULT_INSTRUMENT_SYMBOL,
  getInstrumentSpec,
  resolveInstrumentSpec,
  type SupportedSymbol,
} from '../../src/xauusd/instruments.ts';

export const MIN_CANDLES_FOR_ANALYSIS = 30;
const MAX_SINGLE_CANDLE_MOVE_RATIO = 0.06;
const OUTLIER_RANGE_MULTIPLIER = 8;

const ACCEPTED_XAUUSD_ALIASES = new Set([
  'XAUUSD',
  'XAU/USD',
  'XAU-USD',
  'XAU_USD',
  'XAU:USD',
]);

export interface SymbolValidationResult {
  valid: boolean;
  canonical: typeof ALLOWED_INSTRUMENT;
  received: string | null;
  reason: string;
}

/**
 * Strictly enforces that ONLY XAUUSD (Gold Spot vs USD) enters the engine.
 */
export function validateXauusdSymbol(rawSymbol: string | null | undefined): SymbolValidationResult {
  if (rawSymbol === undefined || rawSymbol === null || rawSymbol.trim() === '') {
    return {
      valid: false,
      canonical: ALLOWED_INSTRUMENT,
      received: rawSymbol ?? null,
      reason: 'Missing instrument symbol from source.',
    };
  }
  const normalized = rawSymbol.trim().toUpperCase().replace(/\s+/g, '');
  if (ACCEPTED_XAUUSD_ALIASES.has(normalized)) {
    return {
      valid: true,
      canonical: ALLOWED_INSTRUMENT,
      received: rawSymbol.trim(),
      reason: `Verified instrument symbol "${rawSymbol.trim()}" maps to ${ALLOWED_INSTRUMENT}.`,
    };
  }
  return {
    valid: false,
    canonical: ALLOWED_INSTRUMENT,
    received: rawSymbol.trim(),
    reason: `Instrument "${rawSymbol.trim()}" is excluded. Only ${ALLOWED_INSTRUMENT} (Gold / OR) is authorized.`,
  };
}

export interface MultiSymbolValidationResult {
  valid: boolean;
  canonical: SupportedSymbol;
  twelveDataSymbol: string;
  received: string | null;
  reason: string;
}

/**
 * Validates that a symbol belongs to the 13 authorized Twelve Data instruments
 * (Forex, Metals, Crypto). Rejects unknown or unauthorized symbols.
 */
export function validateSupportedSymbol(
  rawSymbol: string | null | undefined,
  expectedSymbol?: SupportedSymbol,
): MultiSymbolValidationResult {
  const fallbackSpec = getInstrumentSpec(expectedSymbol ?? DEFAULT_INSTRUMENT_SYMBOL);
  if (rawSymbol === undefined || rawSymbol === null || rawSymbol.trim() === '') {
    return {
      valid: false,
      canonical: fallbackSpec.symbol,
      twelveDataSymbol: fallbackSpec.twelveDataSymbol,
      received: rawSymbol ?? null,
      reason: 'Missing instrument symbol from source.',
    };
  }
  const spec = resolveInstrumentSpec(rawSymbol);
  if (!spec) {
    return {
      valid: false,
      canonical: fallbackSpec.symbol,
      twelveDataSymbol: fallbackSpec.twelveDataSymbol,
      received: rawSymbol.trim(),
      reason: `Instrument "${rawSymbol.trim()}" n’est pas dans le catalogue Twelve Data autorisé.`,
    };
  }
  if (expectedSymbol && spec.symbol !== expectedSymbol) {
    return {
      valid: false,
      canonical: fallbackSpec.symbol,
      twelveDataSymbol: fallbackSpec.twelveDataSymbol,
      received: rawSymbol.trim(),
      reason: `Symbole reçu "${rawSymbol.trim()}" (${spec.symbol}) différent de l’instrument attendu (${expectedSymbol}).`,
    };
  }
  return {
    valid: true,
    canonical: spec.symbol,
    twelveDataSymbol: spec.twelveDataSymbol,
    received: rawSymbol.trim(),
    reason: `Symbole vérifié "${rawSymbol.trim()}" → ${spec.symbol} (${spec.twelveDataSymbol}).`,
  };
}

export function evaluateFreshness(
  timestampMs: number | null,
  nowMs: number,
  delayedAfterSec: number,
  staleAfterSec: number,
): { status: FeedStatus; ageSeconds: number | null; summary: string } {
  if (timestampMs === null || !Number.isFinite(timestampMs)) {
    return {
      status: 'DATA FEED NOT CONFIGURED',
      ageSeconds: null,
      summary: 'No quote timestamp available to evaluate freshness.',
    };
  }
  const ageSeconds = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (timestampMs > nowMs + 60_000) {
    return {
      status: 'ERROR',
      ageSeconds,
      summary: 'Source timestamp is more than 60s in the future (clock drift detected).',
    };
  }
  if (ageSeconds > staleAfterSec) {
    return {
      status: 'STALE',
      ageSeconds,
      summary: `Quote is stale (${ageSeconds}s old, threshold ${staleAfterSec}s). Analysis blocked.`,
    };
  }
  if (ageSeconds > delayedAfterSec) {
    return {
      status: 'DATA DELAYED',
      ageSeconds,
      summary: `Quote is delayed (${ageSeconds}s old, threshold ${delayedAfterSec}s).`,
    };
  }
  return {
    status: 'LIVE',
    ageSeconds,
    summary: `Fresh quote (${ageSeconds}s old, within ${delayedAfterSec}s window).`,
  };
}

function isWeekendGap(prevMs: number, nextMs: number): boolean {
  const prevDay = new Date(prevMs).getUTCDay();
  const nextDay = new Date(nextMs).getUTCDay();
  const gapHours = (nextMs - prevMs) / 3_600_000;
  // Spot gold closes Friday ~22:00 UTC and reopens Sunday ~23:00 UTC (allow up to 58h).
  return (prevDay === 5 || prevDay === 6) && (nextDay === 0 || nextDay === 1) && gapHours <= 58;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export interface ValidateMarketOptions {
  timeframe: Timeframe | null;
  quote: XauusdQuote | null;
  candles: OhlcCandle[];
  providerConfigured: boolean;
  providerError?: string | null;
  receivedSymbol?: string | null;
  expectedSymbol?: SupportedSymbol;
  nowMs?: number;
  delayedAfterSec?: number;
  staleAfterSec?: number;
}

export function validateMarketData(options: ValidateMarketOptions): ValidationReport {
  const nowMs = options.nowMs ?? Date.now();
  const delayedAfterSec = options.delayedAfterSec ?? 120;
  const staleAfterSec = options.staleAfterSec ?? 600;
  const expectedSymbol = options.expectedSymbol ?? DEFAULT_INSTRUMENT_SYMBOL;
  const spec = getInstrumentSpec(expectedSymbol);
  const dual = formatDualTimestamp(nowMs);
  const blockingReasons: string[] = [];
  const checks: QualityCheckResult[] = [];

  // 1. Provider state
  if (!options.providerConfigured) {
    blockingReasons.push(`No live ${spec.symbol} market data provider is configured.`);
    checks.push({
      id: 'provider_state',
      label: 'Provider State',
      severity: 'warn',
      summary: 'DATA FEED NOT CONFIGURED — set TWELVEDATA_API_KEY on the server.',
    });
  } else if (options.providerError) {
    blockingReasons.push(`Provider error: ${options.providerError}`);
    checks.push({
      id: 'provider_state',
      label: 'Provider State',
      severity: 'fail',
      summary: 'Active provider returned an error.',
      details: options.providerError,
    });
  } else {
    checks.push({
      id: 'provider_state',
      label: 'Provider State',
      severity: 'pass',
      summary: 'Twelve Data provider adapter is configured and responding.',
    });
  }

  // 2. Symbol validation
  if (!options.providerConfigured) {
    checks.push({
      id: 'symbol_validation',
      label: 'Symbol Validation',
      severity: 'warn',
      summary: `Awaiting source symbol for ${spec.symbol} (${spec.twelveDataSymbol}).`,
    });
  } else {
    const sym = validateSupportedSymbol(
      options.receivedSymbol ?? options.quote?.provenance.receivedSymbol,
      expectedSymbol,
    );
    if (!sym.valid) {
      blockingReasons.push(sym.reason);
    }
    checks.push({
      id: 'symbol_validation',
      label: 'Symbol Validation',
      severity: sym.valid ? 'pass' : 'fail',
      summary: sym.reason,
    });
  }

  // 3. Freshness
  const latestCandleMs =
    options.candles.length > 0 ? options.candles[options.candles.length - 1].timestampMs : null;
  const referenceTimestampMs = options.quote?.timestampMs ?? latestCandleMs;
  const tfMultiplier = options.timeframe ? getTimeframeMs(options.timeframe) / 1000 : 0;
  const effectiveDelayedSec = Math.max(delayedAfterSec, options.quote ? delayedAfterSec : tfMultiplier * 2);
  const effectiveStaleSec = Math.max(staleAfterSec, options.quote ? staleAfterSec : tfMultiplier * 4);

  const freshness = evaluateFreshness(
    referenceTimestampMs,
    nowMs,
    effectiveDelayedSec,
    effectiveStaleSec,
  );
  if (freshness.status === 'STALE' || freshness.status === 'ERROR') {
    blockingReasons.push(freshness.summary);
  }
  checks.push({
    id: 'freshness',
    label: 'Data Freshness',
    severity:
      freshness.status === 'LIVE'
        ? 'pass'
        : freshness.status === 'DATA DELAYED' || freshness.status === 'DATA FEED NOT CONFIGURED'
          ? 'warn'
          : 'fail',
    summary: freshness.summary,
  });

  // 4-9. Candle series inspections
  const candles = options.candles;
  let missingFieldCount = 0;
  let incoherentCount = 0;
  let duplicateCount = 0;
  let outOfOrderCount = 0;
  let missingGapCount = 0;
  let outlierCount = 0;
  let futureTimestampCount = 0;

  const seenTimestamps = new Set<number>();
  const ranges: number[] = [];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const hasMissing =
      !Number.isFinite(c.timestampMs) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close);

    if (hasMissing) {
      missingFieldCount++;
      continue;
    }

    if (c.timestampMs > nowMs + 60_000) {
      futureTimestampCount++;
    }

    if (seenTimestamps.has(c.timestampMs)) {
      duplicateCount++;
    } else {
      seenTimestamps.add(c.timestampMs);
    }

    if (i > 0 && Number.isFinite(candles[i - 1].timestampMs)) {
      if (c.timestampMs < candles[i - 1].timestampMs) {
        outOfOrderCount++;
      }
      if (options.timeframe) {
        const expected = getTimeframeMs(options.timeframe);
        const delta = c.timestampMs - candles[i - 1].timestampMs;
        if (delta > expected * 1.5 && !isWeekendGap(candles[i - 1].timestampMs, c.timestampMs)) {
          missingGapCount++;
        }
      }
    }

    const maxOC = Math.max(c.open, c.close);
    const minOC = Math.min(c.open, c.close);
    if (
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0 ||
      c.high < maxOC ||
      c.low > minOC ||
      c.high < c.low
    ) {
      incoherentCount++;
    }

    const range = c.high - c.low;
    if (range >= 0) {
      ranges.push(range);
    }
  }

  const moveThreshold = spec.maxCandleMoveRatio ?? MAX_SINGLE_CANDLE_MOVE_RATIO;
  const medRange = median(ranges);
  for (const c of candles) {
    if (!Number.isFinite(c.open) || c.open <= 0 || !Number.isFinite(c.high) || !Number.isFinite(c.low)) {
      continue;
    }
    const moveRatio = Math.abs(c.close - c.open) / c.open;
    const range = c.high - c.low;
    const isExtremeRatio = moveRatio > moveThreshold;
    const isExtremeRange = medRange > 0 && range > medRange * OUTLIER_RANGE_MULTIPLIER;
    if (isExtremeRatio || isExtremeRange) {
      outlierCount++;
    }
  }

  // Missing values check
  if (missingFieldCount > 0) {
    blockingReasons.push(`${missingFieldCount} candle(s) contain missing or non-numeric OHLC values.`);
  }
  checks.push({
    id: 'missing_values',
    label: 'Missing Values',
    severity: candles.length === 0 ? 'warn' : missingFieldCount > 0 ? 'fail' : 'pass',
    summary:
      candles.length === 0
        ? 'No OHLC records loaded to inspect.'
        : missingFieldCount === 0
          ? 'All OHLC fields are finite numbers.'
          : `${missingFieldCount} incomplete candle record(s) detected.`,
  });

  // OHLC coherence check
  if (incoherentCount > 0) {
    blockingReasons.push(`${incoherentCount} candle(s) violate OHLC bounds (H >= max(O,C) and L <= min(O,C)).`);
  }
  checks.push({
    id: 'ohlc_coherence',
    label: 'OHLC Coherence',
    severity: candles.length === 0 ? 'warn' : incoherentCount > 0 ? 'fail' : 'pass',
    summary:
      candles.length === 0
        ? 'No candles available for OHLC verification.'
        : incoherentCount === 0
          ? 'Every candle satisfies High >= Open/Close >= Low and positive pricing.'
          : `${incoherentCount} incoherent candle(s) flagged.`,
  });

  // Outliers check
  checks.push({
    id: 'outliers',
    label: 'Outlier Detection',
    severity: candles.length === 0 ? 'warn' : outlierCount > 0 ? 'warn' : 'pass',
    summary:
      candles.length === 0
        ? 'Awaiting series to compute median range baseline.'
        : outlierCount === 0
          ? 'No abnormal price spikes detected.'
          : `${outlierCount} abnormal spike candle(s) detected (>6% bar or >8× median range).`,
  });

  // Timestamps ordering / future check
  if (outOfOrderCount > 0 || futureTimestampCount > 0) {
    blockingReasons.push(
      `Timestamp anomalies detected (out-of-order: ${outOfOrderCount}, future: ${futureTimestampCount}).`,
    );
  }
  checks.push({
    id: 'timestamps',
    label: 'Timestamps Integrity',
    severity:
      candles.length === 0 && !options.quote
        ? 'warn'
        : outOfOrderCount > 0 || futureTimestampCount > 0
          ? 'fail'
          : 'pass',
    summary:
      candles.length === 0 && !options.quote
        ? 'No timestamps available yet.'
        : outOfOrderCount === 0 && futureTimestampCount === 0
          ? 'All timestamps are chronologically ordered and valid.'
          : `Out-of-order: ${outOfOrderCount}, future-dated: ${futureTimestampCount}.`,
  });

  // Duplicates check
  if (duplicateCount > 0) {
    blockingReasons.push(`${duplicateCount} duplicate candle timestamp(s) found.`);
  }
  checks.push({
    id: 'duplicates',
    label: 'Duplicate Candles',
    severity: candles.length === 0 ? 'warn' : duplicateCount > 0 ? 'fail' : 'pass',
    summary:
      candles.length === 0
        ? 'Awaiting candle history to inspect uniqueness.'
        : duplicateCount === 0
          ? 'No duplicate timestamps present.'
          : `${duplicateCount} duplicate timestamp(s) found.`,
  });

  // Continuity check
  checks.push({
    id: 'candle_continuity',
    label: 'Candle Continuity',
    severity: candles.length < 2 ? 'warn' : missingGapCount > 0 ? 'warn' : 'pass',
    summary:
      candles.length < 2
        ? 'At least 2 candles are needed to check interval continuity.'
        : missingGapCount === 0
          ? `Continuous ${options.timeframe ?? 'series'} sequence (weekend closures excluded).`
          : `${missingGapCount} non-weekend gap(s) detected in ${options.timeframe ?? 'series'}.`,
  });

  // Timeframe sync check
  let tfSyncSeverity: QualityCheckResult['severity'] = 'warn';
  let tfSyncSummary = 'Awaiting active candle & quote to verify timeframe alignment.';
  if (options.timeframe && latestCandleMs !== null) {
    const bucketMs = getTimeframeMs(options.timeframe);
    const drift = Math.abs(nowMs - latestCandleMs);
    if (drift <= bucketMs * 2.5) {
      tfSyncSeverity = 'pass';
      tfSyncSummary = `${options.timeframe} latest bar is synchronized with current UTC clock.`;
    } else if (drift <= bucketMs * 6) {
      tfSyncSeverity = 'warn';
      tfSyncSummary = `${options.timeframe} latest bar lags current UTC bucket by ${Math.round(drift / 60_000)}m.`;
    } else {
      tfSyncSeverity = 'fail';
      tfSyncSummary = `${options.timeframe} series is out of sync (latest bar lags by ${Math.round(drift / 60_000)}m).`;
    }
  }
  checks.push({
    id: 'timeframe_sync',
    label: 'Timeframe Synchronization',
    severity: tfSyncSeverity,
    summary: tfSyncSummary,
  });

  // History availability check
  const hasEnoughHistory = candles.length >= MIN_CANDLES_FOR_ANALYSIS;
  if (options.timeframe && !hasEnoughHistory) {
    blockingReasons.push(
      `Insufficient history for ${options.timeframe}: ${candles.length}/${MIN_CANDLES_FOR_ANALYSIS} candles.`,
    );
  }
  checks.push({
    id: 'history_availability',
    label: 'History Availability',
    severity: !options.providerConfigured
      ? 'warn'
      : hasEnoughHistory
        ? 'pass'
        : 'fail',
    summary:
      candles.length === 0
        ? `0/${MIN_CANDLES_FOR_ANALYSIS} minimum candles loaded.`
        : `${candles.length} candles available (minimum ${MIN_CANDLES_FOR_ANALYSIS} required to publish analysis).`,
  });

  let finalStatus: FeedStatus;
  if (!options.providerConfigured) {
    finalStatus = 'DATA FEED NOT CONFIGURED';
  } else if (options.providerError) {
    finalStatus = 'ERROR';
  } else {
    finalStatus = freshness.status;
  }

  return {
    instrument: spec.symbol,
    timeframe: options.timeframe,
    isValidForAnalysis:
      options.providerConfigured &&
      !options.providerError &&
      blockingReasons.length === 0 &&
      (finalStatus === 'LIVE' || finalStatus === 'DATA DELAYED'),
    status: finalStatus,
    checkedAtUtc: dual.utc,
    checkedAtAlgiers: dual.algiers,
    totalCandles: candles.length,
    missingGapCount,
    duplicateCount,
    incoherentCount,
    outlierCount,
    missingFieldCount,
    outOfOrderCount,
    blockingReasons,
    checks,
  };
}
