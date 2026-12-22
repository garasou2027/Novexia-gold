import type { OhlcCandle, Timeframe } from './types.ts';
import type { WaitWatchPlan } from './analysisTypes.ts';
import { TIMEFRAME_MS, formatDualTimestamp } from './timeframes.ts';

export interface LiveCandleUpdateResult {
  candles: OhlcCandle[];
  updatedCandle: OhlcCandle;
  openedNewBar: boolean;
}

/**
 * Applies a genuine incoming tick (price + real timestampMs) to an OHLC candle array.
 * - Updates only the forming candle's high/low/close when inside the same timeframe bucket.
 * - Opens a brand-new bar when the tick crosses into a strictly newer timeframe bucket.
 * - Never modifies historical closed candles and never invents fake intermediate ticks.
 */
export function applyLiveTickToCandles(
  candles: OhlcCandle[],
  tickPrice: number,
  tickTimestampMs: number,
  timeframe: Timeframe,
): LiveCandleUpdateResult | null {
  if (!Number.isFinite(tickPrice) || tickPrice <= 0 || !Number.isFinite(tickTimestampMs)) {
    return null;
  }
  const bucketMs = TIMEFRAME_MS[timeframe];
  const tickBucketStart = Math.floor(tickTimestampMs / bucketMs) * bucketMs;

  if (candles.length === 0) {
    return null;
  }

  const next = candles.slice();
  const last = next[next.length - 1];
  const lastBucketStart = Math.floor(last.timestampMs / bucketMs) * bucketMs;

  // Reject stale out-of-order ticks older than the latest candle bucket
  if (tickBucketStart < lastBucketStart) {
    return null;
  }

  if (tickBucketStart === lastBucketStart) {
    const updated: OhlcCandle = {
      ...last,
      high: Math.max(last.high, tickPrice),
      low: Math.min(last.low, tickPrice),
      close: tickPrice,
    };
    next[next.length - 1] = updated;
    return { candles: next, updatedCandle: updated, openedNewBar: false };
  }

  // Tick entered a new timeframe bucket -> create a fresh forming candle
  const dual = formatDualTimestamp(tickBucketStart);
  const created: OhlcCandle = {
    timestampMs: tickBucketStart,
    timestampUtc: dual.utc,
    timestampAlgiers: dual.algiers,
    open: tickPrice,
    high: tickPrice,
    low: tickPrice,
    close: tickPrice,
    volume: null,
  };
  next.push(created);
  return { candles: next, updatedCandle: created, openedNewBar: true };
}

export type WatchEventState =
  | 'MONITORING'
  | 'APPROACHING'
  | 'TOUCHED'
  | 'CROSSED_WAIT_CLOSE'
  | 'CLOSED_BEYOND_REANALYZE_READY'
  | 'EXPIRED';

export interface WatchEvaluation {
  state: WatchEventState;
  label: string;
  detail: string;
  distanceToWatch: number | null;
  shouldNotifyReanalyze: boolean;
  crossedDirection: 'ABOVE' | 'BELOW' | null;
}

/**
 * Evaluates a PATIENTER WatchWatchPlan against live price & confirmed closed candles.
 * Never triggers a BUY/SELL automatically on a simple price touch; only signals
 * when a candle has genuinely closed beyond the watched level so the user can re-analyze.
 */
export function evaluateWatchLevel(
  plan: WaitWatchPlan | null | undefined,
  livePrice: number | null,
  candles: OhlcCandle[],
  timeframe: Timeframe,
  nowMs = Date.now(),
): WatchEvaluation {
  if (!plan || plan.status === 'EXPIRED') {
    return {
      state: 'EXPIRED',
      label: 'Plan expiré',
      detail: 'Relancez une analyse pour recalculer les niveaux à surveiller.',
      distanceToWatch: null,
      shouldNotifyReanalyze: false,
      crossedDirection: null,
    };
  }
  if (plan.watchPrice === null || livePrice === null || !Number.isFinite(livePrice)) {
    return {
      state: 'MONITORING',
      label: 'En attente de cotation',
      detail: plan.exactCondition,
      distanceToWatch: null,
      shouldNotifyReanalyze: false,
      crossedDirection: null,
    };
  }

  const targetHigh = plan.watchZone?.high ?? plan.watchPrice;
  const targetLow = plan.watchZone?.low ?? plan.watchPrice;
  const primaryDist = Math.abs(livePrice - plan.watchPrice);
  const approachTol = Math.max(0.8, Math.abs(targetHigh - targetLow) * 0.25, livePrice * 0.0005);

  const bucketMs = TIMEFRAME_MS[timeframe];
  const latestClosed = candles.findLast
    ? candles.findLast((c) => c.timestampMs + bucketMs <= nowMs)
    : [...candles].reverse().find((c) => c.timestampMs + bucketMs <= nowMs);

  // Check if a confirmed closed candle already broke beyond the watch threshold
  if (latestClosed) {
    if (
      (plan.confirmationDirection === 'BULLISH' || plan.confirmationDirection === 'EITHER') &&
      latestClosed.close > targetHigh
    ) {
      return {
        state: 'CLOSED_BEYOND_REANALYZE_READY',
        label: 'Clôture confirmée au-dessus — Réanalyse conseillée',
        detail: `Bougie clôturée à $${latestClosed.close.toFixed(2)} > $${targetHigh.toFixed(2)}. Aucun ordre auto : relancez l’analyse pour valider les confirmations.`,
        distanceToWatch: Math.round((livePrice - targetHigh) * 100) / 100,
        shouldNotifyReanalyze: true,
        crossedDirection: 'ABOVE',
      };
    }
    if (
      (plan.confirmationDirection === 'BEARISH' || plan.confirmationDirection === 'EITHER') &&
      latestClosed.close < targetLow
    ) {
      return {
        state: 'CLOSED_BEYOND_REANALYZE_READY',
        label: 'Clôture confirmée sous le niveau — Réanalyse conseillée',
        detail: `Bougie clôturée à $${latestClosed.close.toFixed(2)} < $${targetLow.toFixed(2)}. Aucun ordre auto : relancez l’analyse pour valider les confirmations.`,
        distanceToWatch: Math.round((livePrice - targetLow) * 100) / 100,
        shouldNotifyReanalyze: true,
        crossedDirection: 'BELOW',
      };
    }
  }

  // Live tick crossed threshold, still waiting for candle close
  if (
    (plan.confirmationDirection === 'BULLISH' || plan.confirmationDirection === 'EITHER') &&
    livePrice > targetHigh
  ) {
    return {
      state: 'CROSSED_WAIT_CLOSE',
      label: 'Niveau traversé — Attente clôture',
      detail: `Prix live $${livePrice.toFixed(2)} au-dessus de $${targetHigh.toFixed(2)}. Attendre la clôture ${plan.watchTimeframe} avant de réanalyser.`,
      distanceToWatch: Math.round((livePrice - targetHigh) * 100) / 100,
      shouldNotifyReanalyze: false,
      crossedDirection: 'ABOVE',
    };
  }
  if (
    (plan.confirmationDirection === 'BEARISH' || plan.confirmationDirection === 'EITHER') &&
    livePrice < targetLow
  ) {
    return {
      state: 'CROSSED_WAIT_CLOSE',
      label: 'Niveau traversé — Attente clôture',
      detail: `Prix live $${livePrice.toFixed(2)} sous $${targetLow.toFixed(2)}. Attendre la clôture ${plan.watchTimeframe} avant de réanalyser.`,
      distanceToWatch: Math.round((livePrice - targetLow) * 100) / 100,
      shouldNotifyReanalyze: false,
      crossedDirection: 'BELOW',
    };
  }

  if (primaryDist <= 0.35) {
    return {
      state: 'TOUCHED',
      label: 'Contact sur le niveau',
      detail: `Prix $${livePrice.toFixed(2)} en contact avec $${plan.watchPrice.toFixed(2)}. Un simple contact ne déclenche jamais un BUY/SELL.`,
      distanceToWatch: Math.round(primaryDist * 100) / 100,
      shouldNotifyReanalyze: false,
      crossedDirection: null,
    };
  }

  if (primaryDist <= approachTol) {
    return {
      state: 'APPROACHING',
      label: 'Approche du niveau surveillé',
      detail: `À $${primaryDist.toFixed(2)} de $${plan.watchPrice.toFixed(2)}. Surveillance active.`,
      distanceToWatch: Math.round(primaryDist * 100) / 100,
      shouldNotifyReanalyze: false,
      crossedDirection: null,
    };
  }

  return {
    state: 'MONITORING',
    label: 'Surveillance active',
    detail: `Distance au niveau $${plan.watchPrice.toFixed(2)} : $${primaryDist.toFixed(2)}.`,
    distanceToWatch: Math.round(primaryDist * 100) / 100,
    shouldNotifyReanalyze: false,
    crossedDirection: null,
  };
}
