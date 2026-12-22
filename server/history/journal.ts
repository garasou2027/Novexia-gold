import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ALLOWED_INSTRUMENT,
  type AnalysisJournalEntry,
  type ApiHistoryResponse,
} from '../../src/xauusd/types.ts';
import type {
  SignalHistoryStats,
  SignalTrackingStatus,
  TrackedSignalRecord,
  XauusdAnalysisResult,
} from '../../src/xauusd/analysisTypes.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';

const MAX_JOURNAL_ENTRIES = 300;
const MAX_SNAPSHOTS = 100;
const STORE_PATH = path.resolve(process.cwd(), 'data', 'novexia-store.json');

export const ALLOWED_TRACKING_STATUSES: readonly SignalTrackingStatus[] = [
  'EN_ATTENTE',
  'DECLENCHE',
  'TP1_ATTEINT',
  'TP2_ATTEINT',
  'TP3_ATTEINT',
  'SL_ATTEINT',
  'EXPIRE',
  'ANNULE',
  'NON_DECLENCHE',
];

export const ARCHITECTURE_MODULES: ApiHistoryResponse['architectureModules'] = [
  {
    order: 1,
    name: 'Price Retrieval (Interchangeable Providers)',
    path: 'server/market/providerRegistry.ts',
    phase: '1/3',
    state: 'ACTIVE',
    description: 'Adapters for Twelve Data (REST/WS), GoldAPI.io (Bid/Ask), and Alpha Vantage with caching & in-flight deduplication.',
  },
  {
    order: 2,
    name: 'Price & Candle Validation',
    path: 'server/market/validator.ts',
    phase: '1/3',
    state: 'ACTIVE',
    description: '11-point quality gate covering XAUUSD symbol enforcement, freshness, OHLC coherence, gaps, outliers, duplicates, and history.',
  },
  {
    order: 3,
    name: 'Indicator & Chart Overlay Engine',
    path: 'server/analysis/chartOverlays.ts',
    phase: '3/3',
    state: 'ACTIVE',
    description: 'Full historical series for EMA, SMA, VWAP, Ichimoku, Bollinger Bands, RSI, MACD, ATR, OB, FVG, BOS/CHoCH, Liquidity & Fibonacci.',
  },
  {
    order: 4,
    name: 'Technical, MTF, Structure, S/R & Sessions',
    path: 'server/analysis/structure.ts',
    phase: '2/3',
    state: 'ACTIVE',
    description: 'Non-repainting HH/HL/LH/LL, BOS, CHoCH, MSS, Sweeps, OB, FVG, Fib, ATR-clustered S/R, DST-aware sessions, and D1–M1 alignment.',
  },
  {
    order: 5,
    name: 'Fundamental & News Risk Filter',
    path: 'server/analysis/newsRisk.ts',
    phase: '2/3',
    state: 'ACTIVE',
    description: 'FRED/Finnhub/NewsAPI macro feed separating facts vs forecasts with high-impact blackout gating.',
  },
  {
    order: 6,
    name: 'Independent Decision & Scenarios Engine',
    path: 'server/analysis/decision.ts',
    phase: '3/3',
    state: 'ACTIVE',
    description: 'BUY/SELL/NO TRADE with Cases A–H anti-error guards, alternative Bullish/Bearish/Neutral scenarios, R:R check, and coherence validator.',
  },
  {
    order: 7,
    name: 'Artificial Intelligence Layer (Gemini)',
    path: 'server/analysis/aiEngine.ts',
    phase: '2/3',
    state: 'ACTIVE',
    description: 'Server-side gemini-helium explanation layer strictly grounded in validated outputs across sections A–M.',
  },
  {
    order: 8,
    name: 'Frontend API Gateway & SSE Progress',
    path: 'server/routes/xauusd.ts',
    phase: '3/3',
    state: 'ACTIVE',
    description: 'REST + SSE gateway exposing live ticks, 10-step real analysis progress, chart overlays, signal history tracking, and backtesting.',
  },
  {
    order: 9,
    name: 'Persistent Immutable Archive & Backtest',
    path: 'server/history/journal.ts',
    phase: '3/3',
    state: 'ACTIVE',
    description: 'Persistent immutable published snapshots, separate status tracking overlay, transparent observed statistics & 60/20/20 walk-forward backtester.',
  },
];

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const key of Object.keys(obj as Record<string, unknown>)) {
      deepFreeze((obj as Record<string, unknown>)[key]);
    }
  }
  return obj;
}

interface PersistedShape {
  snapshots: XauusdAnalysisResult[];
  tracking: Record<
    string,
    {
      trackingStatus: SignalTrackingStatus;
      statusUpdatedAtUtc: string;
      statusUpdatedAtAlgiers: string;
      statusNote: string;
    }
  >;
}

class AnalysisJournal {
  private entries: AnalysisJournalEntry[] = [];
  private snapshots: Readonly<XauusdAnalysisResult>[] = [];
  private tracking = new Map<
    string,
    {
      trackingStatus: SignalTrackingStatus;
      statusUpdatedAtUtc: string;
      statusUpdatedAtAlgiers: string;
      statusNote: string;
    }
  >();

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (process.env.NOVEXIA_DISABLE_DISK_STORE === '1') return;
      if (!fs.existsSync(STORE_PATH)) return;
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedShape>;
      if (Array.isArray(parsed.snapshots)) {
        this.snapshots = parsed.snapshots.slice(0, MAX_SNAPSHOTS).map((s) => deepFreeze(structuredClone(s)));
      }
      if (parsed.tracking && typeof parsed.tracking === 'object') {
        for (const [id, meta] of Object.entries(parsed.tracking)) {
          if (meta && ALLOWED_TRACKING_STATUSES.includes(meta.trackingStatus)) {
            this.tracking.set(id, meta);
          }
        }
      }
    } catch {
      // Ignore corrupt or unavailable local store file without crashing startup
    }
  }

  private persistToDisk(): void {
    try {
      if (process.env.NOVEXIA_DISABLE_DISK_STORE === '1') return;
      fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
      const payload: PersistedShape = {
        snapshots: this.snapshots as XauusdAnalysisResult[],
        tracking: Object.fromEntries(this.tracking.entries()),
      };
      fs.writeFileSync(STORE_PATH, JSON.stringify(payload), 'utf8');
    } catch {
      // Keep running in-memory if filesystem write is disallowed
    }
  }

  record(
    entry: Omit<
      AnalysisJournalEntry,
      'id' | 'createdAtUtc' | 'createdAtAlgiers' | 'instrument'
    >,
  ): AnalysisJournalEntry {
    const dual = formatDualTimestamp(Date.now());
    const full: AnalysisJournalEntry = {
      id: crypto.randomUUID(),
      createdAtUtc: dual.utc,
      createdAtAlgiers: dual.algiers,
      instrument: ALLOWED_INSTRUMENT,
      ...entry,
    };
    this.entries.unshift(full);
    if (this.entries.length > MAX_JOURNAL_ENTRIES) {
      this.entries.length = MAX_JOURNAL_ENTRIES;
    }
    return full;
  }

  saveImmutableSnapshot(snapshot: XauusdAnalysisResult): Readonly<XauusdAnalysisResult> {
    const cloned = structuredClone(snapshot);
    const frozen = deepFreeze(cloned);
    const dual = formatDualTimestamp(Date.now());

    this.snapshots.unshift(frozen);
    if (this.snapshots.length > MAX_SNAPSHOTS) {
      const removed = this.snapshots.pop();
      if (removed) this.tracking.delete(removed.snapshotId);
    }

    const defaultStatus: SignalTrackingStatus =
      snapshot.direction === 'NO TRADE' ? 'NON_DECLENCHE' : 'EN_ATTENTE';
    this.tracking.set(frozen.snapshotId, {
      trackingStatus: defaultStatus,
      statusUpdatedAtUtc: dual.utc,
      statusUpdatedAtAlgiers: dual.algiers,
      statusNote:
        snapshot.direction === 'NO TRADE'
          ? 'Aucun signal exécutable publié (NO TRADE).'
          : 'Scénario conditionnel en attente du déclencheur confirmé.',
    });

    this.persistToDisk();
    this.record({
      timeframe: snapshot.timeframe,
      eventType: 'CANDLE_VALIDATION',
      status: snapshot.data_status,
      provider: 'Decision Engine',
      publishAllowed: snapshot.direction !== 'NO TRADE',
      summary: `Immutable analysis snapshot saved: ${snapshot.direction} (${snapshot.setup_type}).`,
      details: `Confluence ${snapshot.confluence_score.total}/100 · Coherence ${snapshot.coherence_check.passed ? 'PASS' : 'FAIL'}`,
    });
    return frozen;
  }

  updateSignalStatus(
    snapshotId: string,
    trackingStatus: SignalTrackingStatus,
    statusNote = '',
  ): TrackedSignalRecord | null {
    const snap = this.snapshots.find((s) => s.snapshotId === snapshotId);
    if (!snap) return null;
    const dual = formatDualTimestamp(Date.now());
    const meta = {
      trackingStatus,
      statusUpdatedAtUtc: dual.utc,
      statusUpdatedAtAlgiers: dual.algiers,
      statusNote: statusNote.slice(0, 240) || `Statut mis à jour manuellement : ${trackingStatus}.`,
    };
    // Initial snapshot remains 100% immutable; only tracking metadata updates
    this.tracking.set(snapshotId, meta);
    this.persistToDisk();
    return {
      snapshotId,
      snapshot: snap,
      ...meta,
    };
  }

  getSignalHistory(limit = 50): { records: TrackedSignalRecord[]; stats: SignalHistoryStats } {
    const dual = formatDualTimestamp(Date.now());
    const byStatus: Record<SignalTrackingStatus, number> = {
      EN_ATTENTE: 0,
      DECLENCHE: 0,
      TP1_ATTEINT: 0,
      TP2_ATTEINT: 0,
      TP3_ATTEINT: 0,
      SL_ATTEINT: 0,
      EXPIRE: 0,
      ANNULE: 0,
      NON_DECLENCHE: 0,
    };

    let actionableSignals = 0;
    let noTradeCount = 0;
    const records: TrackedSignalRecord[] = [];

    for (const snap of this.snapshots) {
      const meta = this.tracking.get(snap.snapshotId) ?? {
        trackingStatus: (snap.direction === 'NO TRADE' ? 'NON_DECLENCHE' : 'EN_ATTENTE') as SignalTrackingStatus,
        statusUpdatedAtUtc: snap.market_timestamp ?? dual.utc,
        statusUpdatedAtAlgiers: snap.market_timestamp_algiers ?? dual.algiers,
        statusNote: '',
      };
      byStatus[meta.trackingStatus]++;
      if (snap.direction === 'NO TRADE') noTradeCount++;
      else actionableSignals++;
      if (records.length < limit) {
        records.push({
          snapshotId: snap.snapshotId,
          snapshot: snap,
          ...meta,
        });
      }
    }

    const observedWins = byStatus.TP1_ATTEINT + byStatus.TP2_ATTEINT + byStatus.TP3_ATTEINT;
    const observedLosses = byStatus.SL_ATTEINT;
    const decided = observedWins + observedLosses;

    return {
      records,
      stats: {
        totalAnalyses: this.snapshots.length,
        actionableSignals,
        noTradeCount,
        byStatus,
        observedWins,
        observedLosses,
        observedWinRatePercent: decided > 0 ? Math.round((observedWins / decided) * 10000) / 100 : null,
        disclaimer:
          'Statistiques strictement basées sur les statuts réellement observés. L’analyse initiale reste immuable. Aucune garantie de performance future.',
      },
    };
  }

  listSnapshots(limit = 30): Readonly<XauusdAnalysisResult>[] {
    return this.snapshots.slice(0, Math.max(1, Math.min(limit, MAX_SNAPSHOTS)));
  }

  list(limit = 50): ApiHistoryResponse {
    return {
      instrument: ALLOWED_INSTRUMENT,
      totalEntries: this.entries.length,
      entries: this.entries.slice(0, Math.max(1, Math.min(limit, MAX_JOURNAL_ENTRIES))),
      architectureModules: ARCHITECTURE_MODULES,
    };
  }
}

export const analysisJournal = new AnalysisJournal();
