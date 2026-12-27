import type {
  BtcAdminStats,
  BtcApiHealthSnapshot,
  BtcPublicStatusDto,
  BtcRecoveryConfig,
  BtcScanResult,
  BtcScanStepLog,
  DormancyPeriodYears,
} from './types.ts';

export interface GeminiExplainClientResponse {
  ok: boolean;
  status: 'OK' | 'NOT_CONFIGURED' | 'SECRET_BLOCKED' | 'ERROR';
  reply: string;
  model: string;
  disclaimer: string;
  error?: string;
}

export interface BtcAdminConfigResponse {
  config: BtcRecoveryConfig;
  stats: BtcAdminStats;
  geminiConfigured: boolean;
}

function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const token = localStorage.getItem('novexia_session_token');
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // Ignore storage errors
  }
  return headers;
}

export class BlockchainAPIService {
  static readonly BASE = '/api/btc-recovery';

  static async getStatus(): Promise<BtcPublicStatusDto & { allowed?: boolean; isAdmin?: boolean }> {
    const res = await fetch(`${this.BASE}/status`, {
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as BtcPublicStatusDto & { allowed?: boolean; isAdmin?: boolean };
  }

  static async getTip(): Promise<{
    blockstreamHeight: number | null;
    mempoolHeight: number | null;
    usdPrice: number | null;
    checkedAtUtc: string;
  }> {
    const res = await fetch(`${this.BASE}/tip`, {
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(typeof data.message === 'string' ? data.message : 'API CONNECTION ERROR');
    }
    return data as {
      blockstreamHeight: number | null;
      mempoolHeight: number | null;
      usdPrice: number | null;
      checkedAtUtc: string;
    };
  }

  /**
   * Streams real backend scan progress ([01]–[08]) via Server-Sent Events.
   * Returns a cancel function so closing the lab cleanly aborts the request.
   */
  static scanAddressStream(params: {
    address: string;
    years: DormancyPeriodYears;
    onStep: (step: BtcScanStepLog) => void;
    onResult: (result: BtcScanResult) => void;
    onError: (message: string) => void;
  }): () => void {
    const url = `${this.BASE}/scan/${encodeURIComponent(params.address.trim())}?years=${params.years}`;
    const controller = new AbortController();

    (async () => {
      try {
        const authHeaders = getAuthHeaders();
        const res = await fetch(url, {
          method: 'GET',
          signal: controller.signal,
          credentials: 'include',
          headers: { ...authHeaders, Accept: 'text/event-stream' },
        });
        if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as { message?: string };
          params.onError(errJson.message || `API CONNECTION ERROR (HTTP ${res.status})`);
          return;
        }
        const reader = res.body?.getReader();
        if (!reader) {
          params.onError('Flux SSE non supporté par ce navigateur.');
          return;
        }
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';
          for (const block of blocks) {
            const lines = block.split('\n');
            currentEvent = 'message';
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length === 0) continue;
            const rawData = dataLines.join('\n');
            try {
              const parsed = JSON.parse(rawData) as unknown;
              if (currentEvent === 'step') {
                params.onStep(parsed as BtcScanStepLog);
              } else if (currentEvent === 'result') {
                params.onResult(parsed as BtcScanResult);
              } else if (currentEvent === 'error') {
                const msg = (parsed as { message?: string })?.message ?? 'API CONNECTION ERROR';
                params.onError(msg);
              }
            } catch {
              // Skip malformed chunk
            }
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        params.onError(err instanceof Error ? err.message : 'API CONNECTION ERROR');
      }
    })();

    return () => controller.abort();
  }

  static async explainWithGemini(
    question: string,
    scan: BtcScanResult | null,
  ): Promise<GeminiExplainClientResponse> {
    const res = await fetch(`${this.BASE}/ai-explain`, {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify({ question, scan }),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<GeminiExplainClientResponse>;
    return {
      ok: Boolean(data.ok),
      status: data.status ?? (res.ok ? 'OK' : 'ERROR'),
      reply: data.reply ?? '',
      model: data.model ?? 'gemini-helium',
      disclaimer:
        data.disclaimer ??
        'Analyse éducative et technique des données publiques Bitcoin uniquement.',
      error: data.error ?? (data as { message?: string }).message,
    };
  }

  // --- Admin RBAC ---
  static async getAdminConfig(): Promise<BtcAdminConfigResponse> {
    const res = await fetch(`${this.BASE}/admin/config`, {
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    const data = (await res.json().catch(() => ({}))) as BtcAdminConfigResponse & { message?: string };
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    return data;
  }

  static async updateAdminConfig(
    patch: Partial<
      Pick<
        BtcRecoveryConfig,
        | 'moduleEnabled'
        | 'scannerEnabled'
        | 'recoveryAssistantEnabled'
        | 'clientAccessEnabled'
        | 'rateLimitPerMinute'
        | 'maxPaginationPages'
      >
    >,
  ): Promise<{ config: BtcRecoveryConfig; stats: BtcAdminStats }> {
    const res = await fetch(`${this.BASE}/admin/config`, {
      method: 'PUT',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(patch),
    });
    const data = (await res.json().catch(() => ({}))) as {
      config: BtcRecoveryConfig;
      stats: BtcAdminStats;
      message?: string;
    };
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    return data;
  }

  static async testAdminApis(): Promise<{
    blockstream: BtcApiHealthSnapshot;
    mempool: BtcApiHealthSnapshot;
    stats: BtcAdminStats;
  }> {
    const res = await fetch(`${this.BASE}/admin/test-apis`, {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    const data = (await res.json().catch(() => ({}))) as {
      blockstream: BtcApiHealthSnapshot;
      mempool: BtcApiHealthSnapshot;
      stats: BtcAdminStats;
      message?: string;
    };
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    return data;
  }

  static async resetAdminStats(): Promise<{ stats: BtcAdminStats }> {
    const res = await fetch(`${this.BASE}/admin/reset-stats`, {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    const data = (await res.json().catch(() => ({}))) as {
      stats: BtcAdminStats;
      message?: string;
    };
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
    return data;
  }
}
