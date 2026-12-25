import { apiUrl, getFetchCredentials } from '../config/apiConfig.ts';
import type {
  HistoricalCoverageReportDto,
  MacroNewsIntelligenceDto,
  QuantBacktestV2ReportDto,
  QuantModelVersionDto,
  QuantModelWeights,
  QuantOutcomeRecordDto,
  QuantTimeframe,
  QuantV2OverviewDto,
  SeasonalityReportDto,
} from '../quant/types.ts';
import { getAuthHeaders } from './saasApi.ts';

async function quantFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(apiUrl(path), {
    ...init,
    credentials: getFetchCredentials(),
    headers: {
      ...getAuthHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  const text = await resp.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!resp.ok) {
    const errMsg =
      json && typeof json === 'object' && 'error' in json && typeof (json as { error: unknown }).error === 'string'
        ? (json as { error: string }).error
        : json && typeof json === 'object' && 'reason' in json && typeof (json as { reason: unknown }).reason === 'string'
          ? (json as { reason: string }).reason
          : `HTTP ${resp.status}`;
    throw new Error(errMsg);
  }
  return json as T;
}

export interface EvSamplePreviewRowDto {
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

export interface EvMonthlyBreakdownRowDto {
  month: string;
  barCount: number;
  pairedBidAskCount: number;
  unexpectedMissingMinutes: number;
  firstTimestampUtc: string | null;
  lastTimestampUtc: string | null;
}

export interface EvImportReportDto {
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
  monthlyBreakdown: EvMonthlyBreakdownRowDto[];
  samplePreviewRows: {
    first: EvSamplePreviewRowDto[];
    last: EvSamplePreviewRowDto[];
  };
  remainingYearsImported: false;
  reason?: string;
}

export interface ModelsRegistrySnapshot {
  activeModel: QuantModelVersionDto;
  versions: QuantModelVersionDto[];
  recentOutcomes: QuantOutcomeRecordDto[];
}

export const quantApi = {
  getOverview(tf: QuantTimeframe = 'M15'): Promise<QuantV2OverviewDto> {
    return quantFetch(`/api/quant/overview?tf=${encodeURIComponent(tf)}`);
  },

  getCoverage(): Promise<HistoricalCoverageReportDto> {
    return quantFetch('/api/quant/coverage');
  },

  getSeasonality(tf: QuantTimeframe = 'H1'): Promise<SeasonalityReportDto> {
    return quantFetch(`/api/quant/seasonality?tf=${encodeURIComponent(tf)}`);
  },

  getMacro(): Promise<MacroNewsIntelligenceDto> {
    return quantFetch('/api/quant/macro');
  },

  getModels(): Promise<ModelsRegistrySnapshot> {
    return quantFetch('/api/quant/models');
  },

  getBacktest(
    tf: QuantTimeframe,
    params: { spread?: number; slippage?: number; commission?: number; riskReward?: number } = {},
  ): Promise<QuantBacktestV2ReportDto> {
    const qs = new URLSearchParams({ tf });
    if (params.spread !== undefined) qs.set('spread', String(params.spread));
    if (params.slippage !== undefined) qs.set('slippage', String(params.slippage));
    if (params.commission !== undefined) qs.set('commission', String(params.commission));
    if (params.riskReward !== undefined) qs.set('riskReward', String(params.riskReward));
    return quantFetch(`/api/quant/backtest?${qs.toString()}`);
  },

  importHistoryCsv(tf: QuantTimeframe, csvText: string, source = 'Dukascopy CSV'): Promise<{
    timeframe: QuantTimeframe;
    parsedRows: number;
    addedRows: number;
    totalBars: number;
  }> {
    return quantFetch(
      `/api/quant/history/import?tf=${encodeURIComponent(tf)}&source=${encodeURIComponent(source)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'text/csv; charset=utf-8' },
        body: csvText,
      },
    );
  },

  async importEvJsonGz(
    file: File,
    opts: {
      mode?: 'preview' | 'commit';
      months?: string;
      expectedBars?: number;
      expectedSizeBytes?: number;
      expectedSha256?: string;
    } = {},
  ): Promise<{ httpStatus: number; report: EvImportReportDto }> {
    const qs = new URLSearchParams({
      filename: file.name,
      mode: opts.mode === 'preview' ? 'preview' : 'commit',
    });
    if (opts.months?.trim()) qs.set('months', opts.months.trim());
    if (opts.expectedBars !== undefined && Number.isFinite(opts.expectedBars)) {
      qs.set('expectedBars', String(Math.trunc(opts.expectedBars)));
    }
    if (opts.expectedSizeBytes !== undefined && Number.isFinite(opts.expectedSizeBytes)) {
      qs.set('expectedSizeBytes', String(Math.trunc(opts.expectedSizeBytes)));
    }
    if (opts.expectedSha256?.trim()) {
      qs.set('expectedSha256', opts.expectedSha256.trim());
    }

    const buf = await file.arrayBuffer();
    const isGz = file.name.toLowerCase().endsWith('.gz');
    const resp = await fetch(apiUrl(`/api/quant/ev-import?${qs.toString()}`), {
      method: 'POST',
      credentials: getFetchCredentials(),
      headers: {
        ...getAuthHeaders(),
        // Use octet-stream for .json to bypass global express.json() 64kb limit
        'Content-Type': isGz ? 'application/gzip' : 'application/octet-stream',
      },
      body: buf,
    });
    const text = await resp.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (resp.status === 200 || resp.status === 422) {
      if (json && typeof json === 'object' && 'status' in json) {
        return { httpStatus: resp.status, report: json as EvImportReportDto };
      }
    }
    const errMsg =
      json && typeof json === 'object' && 'error' in json && typeof (json as { error: unknown }).error === 'string'
        ? (json as { error: string }).error
        : json && typeof json === 'object' && 'reason' in json && typeof (json as { reason: unknown }).reason === 'string'
          ? (json as { reason: string }).reason
          : `HTTP ${resp.status}`;
    throw new Error(errMsg);
  },

  listEvImports(): Promise<{ reports: EvImportReportDto[] }> {
    return quantFetch('/api/quant/ev-imports');
  },

  evaluateModelPromotion(weights: QuantModelWeights, candidateBrierScore: number, note: string): Promise<{
    promoted: boolean;
    reason: string;
    activeModel: QuantModelVersionDto;
  }> {
    return quantFetch('/api/quant/models/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weights, candidateBrierScore, note }),
    });
  },

  rollbackModel(): Promise<{
    rolledBack: boolean;
    reason: string;
    activeModel: QuantModelVersionDto;
  }> {
    return quantFetch('/api/quant/models/rollback', { method: 'POST' });
  },
};
