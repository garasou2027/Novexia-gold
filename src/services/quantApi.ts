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
