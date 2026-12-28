import { apiUrl, getFetchCredentials, parseJsonResponseSafely } from '../config/apiConfig.ts';
import { getAuthHeaders } from './saasApi.ts';
import type {
  AutoTraderDecisionSnapshot,
  AutoTraderMarketSnapshot,
  AutoTraderOverviewDto,
  AutoTraderPositionDto,
  ConnectionTestResultDto,
  UpdateVpsMt5ConfigPayload,
  VpsMt5ConfigurationDto,
} from '../autoTrader/types.ts';

async function atFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), {
    ...init,
    credentials: getFetchCredentials(),
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...getAuthHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  const data = await parseJsonResponseSafely<T & { message?: string; error?: string }>(res);
  if (!res.ok) {
    throw new Error(data.message || data.error || `Erreur HTTP ${res.status}`);
  }
  return data;
}

export const autoTraderApi = {
  checkAccess(): Promise<{ allowed: boolean; accessMode: string; realTradingLocked?: boolean }> {
    return atFetch('/api/auto-trader/access');
  },

  getOverview(): Promise<AutoTraderOverviewDto> {
    return atFetch('/api/auto-trader/admin/overview');
  },

  getMarket(refresh = false): Promise<AutoTraderMarketSnapshot> {
    return atFetch(`/api/auto-trader/admin/market${refresh ? '?refresh=1' : ''}`);
  },

  analyze(forceRefresh = false): Promise<{
    decision: AutoTraderDecisionSnapshot;
    overview: AutoTraderOverviewDto;
  }> {
    return atFetch('/api/auto-trader/admin/analyze', {
      method: 'POST',
      body: JSON.stringify({ forceRefresh }),
    });
  },

  updateSettings(patch: {
    accessMode?: 'ADMIN_ONLY' | 'PREMIUM_ONLY' | 'FREE_ACCESS';
    botEnabled?: boolean;
    vpsApiBaseUrl?: string;
    risk?: Partial<{
      riskPercentPerTrade: number;
      lotMode: 'FIXED' | 'AUTO';
      fixedLotSize: number;
      maxSimultaneousPositions: number;
      maxAllowedSpreadPoints: number;
      maxDailyLossPercent: number;
      maxTradesPerDay: number;
      maxSignalAgeSeconds: number;
    }>;
  }): Promise<AutoTraderOverviewDto> {
    return atFetch('/api/auto-trader/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  emergencyStop(reason?: string): Promise<AutoTraderOverviewDto> {
    return atFetch('/api/auto-trader/admin/emergency-stop', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  resetEmergencyStop(): Promise<AutoTraderOverviewDto> {
    return atFetch('/api/auto-trader/admin/reset-emergency', {
      method: 'POST',
    });
  },

  rotateEaToken(): Promise<{
    token: string;
    warning: string;
    overview: AutoTraderOverviewDto;
  }> {
    return atFetch('/api/auto-trader/admin/ea-token/rotate', {
      method: 'POST',
    });
  },

  openSimulatedPosition(input: {
    side: 'BUY' | 'SELL';
    stopLoss: number;
    takeProfit: number;
    lotSize?: number;
    entryPrice?: number;
    signalId?: string | null;
    comment?: string;
  }): Promise<{ position: AutoTraderPositionDto; overview: AutoTraderOverviewDto }> {
    return atFetch('/api/auto-trader/admin/sim/positions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  closeSimulatedPosition(
    id: string,
    closePrice?: number,
  ): Promise<{ position: AutoTraderPositionDto; overview: AutoTraderOverviewDto }> {
    return atFetch(`/api/auto-trader/admin/sim/positions/${encodeURIComponent(id)}/close`, {
      method: 'POST',
      body: JSON.stringify(closePrice ? { closePrice } : {}),
    });
  },

  getVpsConfig(): Promise<VpsMt5ConfigurationDto> {
    return atFetch('/api/auto-trader/admin/vps-config');
  },

  saveVpsConfig(payload: UpdateVpsMt5ConfigPayload): Promise<VpsMt5ConfigurationDto> {
    return atFetch('/api/auto-trader/admin/vps-config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  testVpsConnection(): Promise<{ result: ConnectionTestResultDto; config: VpsMt5ConfigurationDto }> {
    return atFetch('/api/auto-trader/admin/vps-config/test-vps', {
      method: 'POST',
    });
  },

  testApiConnection(): Promise<{ result: ConnectionTestResultDto; config: VpsMt5ConfigurationDto }> {
    return atFetch('/api/auto-trader/admin/vps-config/test-api', {
      method: 'POST',
    });
  },

  checkMt5Connection(): Promise<{ result: ConnectionTestResultDto; config: VpsMt5ConfigurationDto }> {
    return atFetch('/api/auto-trader/admin/vps-config/check-mt5', {
      method: 'POST',
    });
  },

  syncVpsRobot(): Promise<{ ok: boolean; message: string; config: VpsMt5ConfigurationDto }> {
    return atFetch('/api/auto-trader/admin/vps-config/sync', {
      method: 'POST',
    });
  },

  stopRobotFromConfig(): Promise<{ ok: boolean; message: string; config: VpsMt5ConfigurationDto }> {
    return atFetch('/api/auto-trader/admin/vps-config/stop-robot', {
      method: 'POST',
    });
  },
};
