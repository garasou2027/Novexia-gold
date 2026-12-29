import crypto from 'node:crypto';
import {
  DEFAULT_INSTRUMENT_SYMBOL,
  getInstrumentSpec,
  type SupportedSymbol,
} from '../../src/xauusd/instruments.ts';
import {
  type FeedStatus,
  type Timeframe,
  type ValidationReport,
} from '../../src/xauusd/types.ts';
import {
  DEFAULT_DECISION_CONFIG,
  type AiAnalysisExplanation,
  type CoherenceCheck,
  type ConfluenceBreakdown,
  type DecisionConfig,
  type NewsRiskAssessment,
  type PriceZone,
  type SessionSummary,
  type SignalDirection,
  type TimeframeAnalysis,
  type TrendBias,
  type XauusdAnalysisResult,
} from '../../src/xauusd/analysisTypes.ts';
import {
  buildCountertrendLabel,
  classifyFiveLevelTrend,
  formatFreshnessAge,
  formatMarketTrendLabel,
  isCountertrendSignal,
  trendLevelToStance,
  validateSignalAgainstLivePrice,
  type DetectedPattern,
  type MarketTrendLevel,
  type SignalExplanation,
  type TradingSignalAction,
} from '../../src/markets/signalConsistency.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';
import { buildAlternativeScenarios } from './scenarios.ts';
import { buildWaitWatchPlan } from './watchPlan.ts';

export function checkEntryOvershoot(
  direction: 'BUY' | 'SELL',
  marketPrice: number,
  entryZone: { low: number; high: number },
  atr: number,
): boolean {
  const maxBuffer = atr * 0.5;
  if (direction === 'BUY') return marketPrice > entryZone.high + maxBuffer;
  return marketPrice < entryZone.low - maxBuffer;
}

function round(v: number, d = 2): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

export interface DecisionInput {
  symbol?: SupportedSymbol;
  timeframe: Timeframe;
  dataStatus: FeedStatus;
  marketPrice: number | null;
  marketTimestampUtc: string | null;
  marketTimestampAlgiers: string | null;
  spread: number | null;
  validation: ValidationReport;
  mtfDetails: TimeframeAnalysis[];
  dominantTrend: TrendBias;
  dominantTrendLevel?: MarketTrendLevel;
  mtfPatterns?: DetectedPattern[];
  lastCompletedCandleUtc?: string | null;
  dataAgeSec?: number | null;
  sessions: SessionSummary[];
  supports: PriceZone[];
  resistances: PriceZone[];
  newsRisk: NewsRiskAssessment;
  config?: Partial<DecisionConfig>;
  aiExplanation?: AiAnalysisExplanation;
  nowMs?: number;
}

function emptyConfluence(label: ConfluenceBreakdown['label'] = 'INSUFFICIENT'): ConfluenceBreakdown {
  return {
    trend: 0,
    structure: 0,
    indicators: 0,
    levels: 0,
    volatility: 0,
    fundamentalRiskPenalty: 0,
    total: 0,
    label,
    disclaimer: 'Coherence index of independent confirmations — NOT a probability of winning.',
  };
}

function defaultBlockedAi(reason: string, nowMs: number): AiAnalysisExplanation {
  const dual = formatDualTimestamp(nowMs);
  return {
    status: 'BLOCKED',
    model: null,
    message: reason,
    generatedAtUtc: dual.utc,
    generatedAtAlgiers: dual.algiers,
    sections: null,
  };
}

/**
 * Independent pre-publication coherence validator ensuring quantitative outputs
 * contain zero impossible SL/TP geometry, inverted signs, or stale/fake prices.
 */
export function runCoherenceCheck(result: Omit<XauusdAnalysisResult, 'coherence_check'>): CoherenceCheck {
  const checks: CoherenceCheck['checks'] = [];

  if (result.direction === 'NO TRADE') {
    const pricesAreNull =
      result.entry_zone === null &&
      result.stop_loss === null &&
      result.take_profit_1 === null &&
      result.take_profit_2 === null &&
      result.take_profit_3 === null;
    checks.push({
      name: 'NO_TRADE_NULL_PRICES',
      passed: pricesAreNull,
      message: pricesAreNull
        ? 'All scenario price fields are null for NO TRADE.'
        : 'NO TRADE must keep entry/SL/TP fields strictly null.',
    });
    return { passed: checks.every((c) => c.passed), checks };
  }

  const entry = result.entry_price_indicative;
  const sl = result.stop_loss;
  const tp1 = result.take_profit_1;
  const tp2 = result.take_profit_2;
  const tp3 = result.take_profit_3;

  const hasAll =
    entry !== null && sl !== null && tp1 !== null && tp2 !== null && tp3 !== null && result.market_price !== null;
  checks.push({
    name: 'REQUIRED_PRICES_PRESENT',
    passed: hasAll,
    message: hasAll ? 'All required entry/SL/TP prices populated.' : 'Missing required scenario prices.',
  });

  if (hasAll) {
    if (result.direction === 'BUY') {
      const geometryOk = sl < entry && entry < tp1 && tp1 < tp2 && tp2 < tp3;
      checks.push({
        name: 'BUY_PRICE_GEOMETRY',
        passed: geometryOk,
        message: geometryOk ? 'BUY ordering valid (SL < Entry < TP1 < TP2 < TP3).' : 'Invalid BUY SL/Entry/TP ordering.',
      });
    } else {
      const geometryOk = sl > entry && entry > tp1 && tp1 > tp2 && tp2 > tp3;
      checks.push({
        name: 'SELL_PRICE_GEOMETRY',
        passed: geometryOk,
        message: geometryOk ? 'SELL ordering valid (SL > Entry > TP1 > TP2 > TP3).' : 'Invalid SELL SL/Entry/TP ordering.',
      });
    }
  }

  checks.push({
    name: 'DATA_STATUS_ELIGIBLE',
    passed: result.data_status === 'LIVE' || result.data_status === 'DATA DELAYED',
    message: `Data status is ${result.data_status}.`,
  });

  return { passed: checks.every((c) => c.passed), checks };
}

/**
 * Independent deterministic BUY / SELL / NO TRADE Decision Engine.
 * Never forces a trade, never triggers solely on RSI/Stoch overbought/oversold,
 * and requires confirmed counter-trend structural reversal before fighting H4/H1.
 */
export function evaluateXauusdDecision(input: DecisionInput): XauusdAnalysisResult {
  const cfg: DecisionConfig = { ...DEFAULT_DECISION_CONFIG, ...(input.config ?? {}) };
  const nowMs = input.nowMs ?? Date.now();
  const dualNow = formatDualTimestamp(nowMs);
  const snapshotId = crypto.randomUUID();

  const findTf = (tf: Timeframe): TimeframeAnalysis | undefined =>
    input.mtfDetails.find((d) => d.timeframe === tf);

  const d1 = findTf('D1');
  const h4 = findTf('H4');
  const h1 = findTf('H1');
  const m30 = findTf('M30');
  const m15 = findTf('M15');
  const m5 = findTf('M5');
  const m1 = findTf('M1');
  const primaryTf = findTf(input.timeframe) ?? m15 ?? h1;

  const baseTrend: XauusdAnalysisResult['trend_analysis'] = {
    dominant: input.dominantTrend,
    d1: d1?.direction ?? 'NEUTRAL',
    h4: h4?.direction ?? 'NEUTRAL',
    h1: h1?.direction ?? 'NEUTRAL',
    m30: m30?.direction ?? 'NEUTRAL',
    m15: m15?.direction ?? 'NEUTRAL',
    m5: m5?.direction ?? 'NEUTRAL',
    m1: m1?.direction ?? 'NEUTRAL',
    mtfDetails: input.mtfDetails,
    sessions: input.sessions,
  };

  const spec = getInstrumentSpec(input.symbol ?? DEFAULT_INSTRUMENT_SYMBOL);
  const priceDec = spec.decimals;
  const minRiskUnit = 10 ** (-priceDec);

  // Derive 5-level MARKET TREND from HTF-weighted input (or map legacy 3-level input cleanly)
  const marketTrend: MarketTrendLevel =
    input.dominantTrendLevel ??
    (() => {
      let s = 0;
      const weights: Partial<Record<Timeframe, number>> = { D1: 3, H4: 3, H1: 2, M30: 1 };
      for (const tf of input.mtfDetails) {
        const w = weights[tf.timeframe] ?? 0;
        if (tf.direction === 'BULLISH') s += w;
        else if (tf.direction === 'BEARISH') s -= w;
      }
      if (input.dominantTrend === 'BULLISH' && s < 3) return 'BULLISH';
      if (input.dominantTrend === 'BEARISH' && s > -3) return 'BEARISH';
      if (input.dominantTrend === 'NEUTRAL' && Math.abs(s) <= 3) return 'NEUTRAL';
      return classifyFiveLevelTrend(s, 7, 3);
    })();
  const marketTrendLabel = formatMarketTrendLabel(marketTrend, 'en');
  const htfStance = trendLevelToStance(marketTrend);
  const lastCompletedCandleUtc =
    input.lastCompletedCandleUtc ?? primaryTf?.lastCompletedCandleUtc ?? input.marketTimestampUtc ?? null;
  const dataAgeSec = input.dataAgeSec ?? null;
  const analysisTimestampUtc = dualNow.utc;
  const mtfPatterns: DetectedPattern[] =
    input.mtfPatterns ?? input.mtfDetails.flatMap((d) => d.detectedPatterns ?? []);

  const economicEventNote = input.newsRisk.blockNewSetups
    ? `HIGH-IMPACT NEWS BLACKOUT active (${input.newsRisk.potentialRisks[0] ?? 'FOMC/CPI/PCE/NFP window'}).`
    : input.newsRisk.level === 'ELEVATED'
      ? `Elevated macro event risk (${input.newsRisk.potentialRisks[0] ?? 'watch upcoming economic releases'}).`
      : input.newsRisk.level === 'UNKNOWN'
        ? 'Economic news calendar unconfigured — verify major USD/Gold releases manually.'
        : 'No high-impact economic blackout active.';

  const dataFreshnessNote = `${input.dataStatus} · Last closed candle: ${lastCompletedCandleUtc ?? 'unavailable'} (${formatFreshnessAge(dataAgeSec)}) · Analyzed: ${analysisTimestampUtc}`;

  const buildExplanation = (opts: {
    tradingSignal: TradingSignalAction;
    summary: string;
    evidence: string[];
    contradictions: string[];
    isCountertrend: boolean;
    countertrendReason: string | null;
    invalidationLevel: number | null;
    invalidationText: string | null;
    livePriceValidated: boolean;
  }): SignalExplanation => ({
    summary: opts.summary,
    marketTrend,
    marketTrendLabel,
    tradingSignal: opts.tradingSignal,
    isCountertrend: opts.isCountertrend,
    countertrendLabel: opts.isCountertrend && opts.tradingSignal !== 'WAIT'
      ? buildCountertrendLabel(opts.tradingSignal, marketTrend)
      : null,
    countertrendReason: opts.countertrendReason,
    confirmations: opts.evidence,
    contradictions: opts.contradictions,
    invalidationLevel: opts.invalidationLevel,
    invalidationText: opts.invalidationText,
    economicEventNote,
    dataFreshnessNote,
    marketDataAgeSec: dataAgeSec,
    lastCompletedCandleUtc,
    analysisTimestampUtc,
    livePriceValidated: opts.livePriceValidated,
    detectedPatterns: mtfPatterns.slice(0, 12),
  });

  const buildNoTrade = (
    setupType: string,
    evidence: string[],
    contradictions: string[],
    confluence = emptyConfluence(),
  ): XauusdAnalysisResult => {
    const summary =
      contradictions[0] ??
      `WAIT — market trend is ${marketTrendLabel} but no validated trade setup is confirmed on ${input.timeframe}.`;
    const waitPlan = buildWaitWatchPlan({
      marketPrice: input.marketPrice,
      atr: primaryTf?.indicators?.volatility.atr14 ?? null,
      timeframe: input.timeframe,
      dominantTrend: input.dominantTrend,
      supports: input.supports,
      resistances: input.resistances,
      contradictions,
      newsRisk: input.newsRisk,
      nowMs,
    });
    const partial: Omit<XauusdAnalysisResult, 'coherence_check'> = {
      snapshotId,
      immutable: true,
      data_status: input.dataStatus,
      market_symbol: spec.symbol,
      market_price: input.marketPrice,
      market_timestamp: input.marketTimestampUtc,
      market_timestamp_algiers: input.marketTimestampAlgiers,
      direction: 'NO TRADE',
      setup_type: setupType,
      timeframe: input.timeframe,
      trend_analysis: baseTrend,
      market_structure: primaryTf?.structure ?? null,
      indicators: primaryTf?.indicators ?? null,
      support_zones: input.supports,
      resistance_zones: input.resistances,
      entry_zone: null,
      entry_price_indicative: null,
      entry_trigger: null,
      stop_loss: null,
      take_profit_1: null,
      take_profit_2: null,
      take_profit_3: null,
      risk_reward: null,
      distances: null,
      atr: primaryTf?.indicators?.volatility.atr14 ?? null,
      spread: input.spread,
      confluence_score: confluence,
      evidence,
      contradictions,
      news_risk: input.newsRisk,
      invalidation: null,
      expiry: null,
      ai_explanation:
        input.aiExplanation ??
        defaultBlockedAi(
          'AI explanation not requested or blocked because market data is unavailable/insufficient.',
          nowMs,
        ),
      alternative_scenarios: buildAlternativeScenarios({
        marketPrice: input.marketPrice,
        atr: primaryTf?.indicators?.volatility.atr14 ?? null,
        direction: 'NO TRADE',
        dominantTrend: input.dominantTrend,
        supports: input.supports,
        resistances: input.resistances,
        contradictions,
        newsRisk: input.newsRisk,
      }),
      wait_plan: waitPlan,
      market_trend: marketTrend,
      market_trend_label: marketTrendLabel,
      trading_signal: 'WAIT',
      is_countertrend: false,
      countertrend_label: null,
      last_completed_candle_utc: lastCompletedCandleUtc,
      analysis_timestamp_utc: analysisTimestampUtc,
      data_age_sec: dataAgeSec,
      mtf_patterns: mtfPatterns.slice(0, 12),
      signal_explanation: buildExplanation({
        tradingSignal: 'WAIT',
        summary,
        evidence,
        contradictions,
        isCountertrend: false,
        countertrendReason: null,
        invalidationLevel: waitPlan?.watchPrice ?? null,
        invalidationText: waitPlan?.exactCondition ?? null,
        livePriceValidated: !['STALE', 'ERROR', 'DATA FEED NOT CONFIGURED'].includes(input.dataStatus),
      }),
    };
    const coherence_check = runCoherenceCheck(partial);
    return { ...partial, coherence_check };
  };

  // Gate 1: Validated, fresh, and complete real data strictly required (never emit BUY/SELL on stale/incomplete feeds)
  const blockedStatus =
    input.dataStatus === 'STALE' ||
    input.dataStatus === 'ERROR' ||
    input.dataStatus === 'DATA FEED NOT CONFIGURED';
  const incompleteHistory =
    primaryTf?.indicators !== null &&
    primaryTf?.indicators !== undefined &&
    primaryTf.indicators.candleCount < 30;
  if (
    blockedStatus ||
    !input.validation.isValidForAnalysis ||
    input.marketPrice === null ||
    !Number.isFinite(input.marketPrice) ||
    input.marketPrice <= 0 ||
    !primaryTf?.indicators ||
    !primaryTf.structure ||
    incompleteHistory
  ) {
    const reasons: string[] = [];
    if (blockedStatus) {
      reasons.push(
        `Données ${spec.symbol} indisponibles ou obsolètes (${input.dataStatus}) — signaux BUY et SELL strictement interdits (PATIENTER).`,
      );
    }
    if (incompleteHistory) {
      reasons.push(
        `Historique incomplet (${primaryTf!.indicators!.candleCount}/30 bougies minimum) — aucun signal produit.`,
      );
    }
    for (const r of input.validation.blockingReasons) {
      if (!reasons.includes(r)) reasons.push(r);
    }
    if (reasons.length === 0) {
      reasons.push(
        `Prix et série de bougies ${spec.symbol} validés requis avant toute évaluation de scénario BUY/SELL.`,
      );
    }
    return buildNoTrade('DATA_GATE_BLOCKED', [], reasons);
  }

  // Gate 2: High-impact news blackout filter
  if (input.newsRisk.blockNewSetups) {
    return buildNoTrade(
      'NEWS_BLACKOUT_BLOCKED',
      [],
      [
        'New scenarios are blocked during high-impact macro release windows (FOMC/CPI/PCE/NFP).',
        ...input.newsRisk.potentialRisks,
      ],
    );
  }

  const price = input.marketPrice;
  const atr = primaryTf.indicators.volatility.atr14;
  if (atr === null || atr <= 0) {
    return buildNoTrade('INSUFFICIENT_VOLATILITY_DATA', [], ['ATR(14) is unavailable; structural SL cannot be computed safely.']);
  }

  // Gate 3: Spread vs ATR cost check (when real spread is available)
  if (input.spread !== null && input.spread / atr > cfg.maxSpreadToAtrRatio) {
    return buildNoTrade(
      'SPREAD_TOO_WIDE',
      [],
      [`Spread (${input.spread}) exceeds ${Math.round(cfg.maxSpreadToAtrRatio * 100)}% of ATR (${round(atr, 3)}).`],
    );
  }

  // Gate 4: Extreme volatility whipsaw protection (ATR > 2.2× baseline)
  const atrRatio = primaryTf.indicators.volatility.atrRatio;
  if (atrRatio !== null && atrRatio >= 2.2) {
    return buildNoTrade(
      'EXTREME_VOLATILITY_BLOCKED',
      [],
      [
        `Extreme volatility regime detected (ATR ratio ${atrRatio.toFixed(2)}× baseline) — whipsaw risk too high. WAIT for normalization.`,
      ],
    );
  }

  const evidence: string[] = [];
  const contradictions: string[] = [];

  // 10-Factor Directional Assessment (BUY vs SELL)
  const htfBullish =
    (h4?.direction === 'BULLISH' || d1?.direction === 'BULLISH') && h1?.direction === 'BULLISH';
  const htfBearish =
    (h4?.direction === 'BEARISH' || d1?.direction === 'BEARISH') && h1?.direction === 'BEARISH';

  // Anti-error: check whether M5/primary shows a TRUE confirmed reversal (CHoCH/MSS + momentum)
  const recentEvents = primaryTf.structure.events.slice(-12);
  const confirmedBullReversal = recentEvents.some(
    (e) =>
      e.confirmation === 'CONFIRMED' &&
      (e.type === 'CHOCH_BULLISH' || e.type === 'MSS_BULLISH' || e.type === 'BREAKOUT_RETEST_BULLISH'),
  );
  const confirmedBearReversal = recentEvents.some(
    (e) =>
      e.confirmation === 'CONFIRMED' &&
      (e.type === 'CHOCH_BEARISH' || e.type === 'MSS_BEARISH' || e.type === 'BREAKOUT_RETEST_BEARISH'),
  );

  // Flag explicit HTF contradictions regardless of primary alignment (Case H)
  const htfBiases = [d1?.direction, h4?.direction, h1?.direction].filter(
    (b): b is 'BULLISH' | 'BEARISH' => b === 'BULLISH' || b === 'BEARISH',
  );
  if (htfBiases.includes('BULLISH') && htfBiases.includes('BEARISH')) {
    contradictions.push(
      `Contradictory higher timeframes detected (D1:${baseTrend.d1}, H4:${baseTrend.h4}, H1:${baseTrend.h1}) — conviction reduced.`,
    );
  }

  // Detect pattern-based warnings/confirmations (divergence, sweeps, exhaustion)
  const bearDivergence = mtfPatterns.some(
    (p) => p.timeframe === input.timeframe && p.kind === 'MOMENTUM_DIVERGENCE_BEARISH',
  );
  const bullDivergence = mtfPatterns.some(
    (p) => p.timeframe === input.timeframe && p.kind === 'MOMENTUM_DIVERGENCE_BULLISH',
  );
  const exhaustionWarn = mtfPatterns.find(
    (p) => p.timeframe === input.timeframe && p.kind === 'TREND_EXHAUSTION',
  );
  if (exhaustionWarn) {
    contradictions.push(exhaustionWarn.detail);
  }

  // Determine candidate direction
  let candidate: SignalDirection = 'NO TRADE';
  let setupType = 'TREND_CONTINUATION';
  let countertrendReason: string | null = null;
  const htfOppositeConflict = htfBiases.includes('BULLISH') && htfBiases.includes('BEARISH');

  if (htfOppositeConflict) {
    contradictions.push(
      `WAIT — higher timeframes conflict directly (D1:${baseTrend.d1}, H4:${baseTrend.h4}, H1:${baseTrend.h1}).`,
    );
    candidate = 'NO TRADE';
  } else if (htfBullish) {
    evidence.push(`Higher-timeframe alignment BULLISH (D1:${baseTrend.d1}, H4:${baseTrend.h4}, H1:${baseTrend.h1}).`);
    if (primaryTf.direction === 'BEARISH' && !confirmedBullReversal && !confirmedBearReversal) {
      contradictions.push(
        'Short-term pullback against bullish H4/H1 detected without confirmed structural reversal. SELL is blocked.',
      );
      candidate = 'NO TRADE';
    } else if (
      confirmedBearReversal &&
      primaryTf.momentum === 'BEARISH' &&
      m5?.direction === 'BEARISH' &&
      m5?.structureBias === 'BEARISH'
    ) {
      candidate = 'SELL';
      setupType = 'COUNTER_TREND_CONFIRMED_REVERSAL';
      countertrendReason = `Confirmed bearish reversal (CHoCH/MSS${bearDivergence ? ' + bearish RSI divergence' : ''}) with bearish momentum and closed M5 bearish structure against ${marketTrendLabel} higher-timeframe trend.`;
      contradictions.push(`COUNTERTREND SELL – HIGHER-TIMEFRAME TREND ${htfStance}: strict risk management required.`);
    } else if (confirmedBearReversal) {
      contradictions.push(
        'Bearish structural break detected, waiting for closed M5 momentum and structure confirmation before SELL.',
      );
      candidate = 'NO TRADE';
    } else if (primaryTf.structureBias === 'BULLISH' || m15?.direction === 'BULLISH') {
      if (m5?.direction === 'BEARISH') {
        contradictions.push('Temporary bearish M5 pullback inside bullish HTF bias — SELL blocked.');
      }
      candidate = 'BUY';
    }
  } else if (htfBearish) {
    evidence.push(`Higher-timeframe alignment BEARISH (D1:${baseTrend.d1}, H4:${baseTrend.h4}, H1:${baseTrend.h1}).`);
    if (primaryTf.direction === 'BULLISH' && !confirmedBullReversal && !confirmedBearReversal) {
      contradictions.push(
        'Short-term bounce against bearish H4/H1 detected without confirmed structural reversal. BUY is blocked.',
      );
      candidate = 'NO TRADE';
    } else if (
      confirmedBullReversal &&
      primaryTf.momentum === 'BULLISH' &&
      m5?.direction === 'BULLISH' &&
      m5?.structureBias === 'BULLISH'
    ) {
      candidate = 'BUY';
      setupType = 'COUNTER_TREND_CONFIRMED_REVERSAL';
      countertrendReason = `Confirmed bullish reversal (CHoCH/MSS${bullDivergence ? ' + bullish RSI divergence' : ''}) with bullish momentum and closed M5 bullish structure against ${marketTrendLabel} higher-timeframe trend.`;
      contradictions.push(`COUNTERTREND BUY – HIGHER-TIMEFRAME TREND ${htfStance}: strict risk management required.`);
    } else if (confirmedBullReversal) {
      contradictions.push(
        'Bullish structural break detected, waiting for closed M5 momentum and structure confirmation before BUY.',
      );
      candidate = 'NO TRADE';
    } else if (primaryTf.structureBias === 'BEARISH' || m15?.direction === 'BEARISH') {
      if (m5?.direction === 'BULLISH') {
        contradictions.push('Temporary bullish M5 bounce inside bearish HTF bias — BUY blocked.');
      }
      candidate = 'SELL';
    }
  } else {
    // Mixed HTF bias (zero opposite HTF conflict here; e.g. D1/H4 neutral or single HTF set)
    if (primaryTf.structureBias === 'BULLISH' && primaryTf.momentum === 'BULLISH' && m5?.direction !== 'BEARISH') {
      if (htfStance === 'BEARISH') {
        if (confirmedBullReversal && m5?.direction === 'BULLISH' && m5?.structureBias === 'BULLISH') {
          candidate = 'BUY';
          setupType = 'COUNTER_TREND_CONFIRMED_REVERSAL';
          countertrendReason = `Validated countertrend reversal BUY on ${input.timeframe} with closed M5 bullish structure against ${marketTrendLabel} dominant trend.`;
          contradictions.push(`COUNTERTREND BUY – HIGHER-TIMEFRAME TREND BEARISH: reduced trend confluence.`);
        } else {
          contradictions.push(`Primary TF bullish bounce contradicts ${marketTrendLabel} dominant trend without confirmed reversal — WAIT.`);
          candidate = 'NO TRADE';
        }
      } else {
        candidate = 'BUY';
        setupType = 'RANGE_OR_MIXED_STRUCTURE_LONG';
        contradictions.push('Higher timeframes are mixed/neutral; reduced trend confluence.');
      }
    } else if (primaryTf.structureBias === 'BEARISH' && primaryTf.momentum === 'BEARISH' && m5?.direction !== 'BULLISH') {
      if (htfStance === 'BULLISH') {
        if (confirmedBearReversal && m5?.direction === 'BEARISH' && m5?.structureBias === 'BEARISH') {
          candidate = 'SELL';
          setupType = 'COUNTER_TREND_CONFIRMED_REVERSAL';
          countertrendReason = `Validated countertrend reversal SELL on ${input.timeframe} with closed M5 bearish structure against ${marketTrendLabel} dominant trend.`;
          contradictions.push(`COUNTERTREND SELL – HIGHER-TIMEFRAME TREND BULLISH: reduced trend confluence.`);
        } else {
          contradictions.push(`Primary TF bearish pullback contradicts ${marketTrendLabel} dominant trend without confirmed reversal — WAIT.`);
          candidate = 'NO TRADE';
        }
      } else {
        candidate = 'SELL';
        setupType = 'RANGE_OR_MIXED_STRUCTURE_SHORT';
        contradictions.push('Higher timeframes are mixed/neutral; reduced trend confluence.');
      }
    } else {
      contradictions.push('No coherent directional alignment across D1/H4/H1/M15.');
    }
  }

  // Compute explainable Confluence Score (0-100 coherence index, NOT probability)
  let trendScore = 0;
  let structureScore = 0;
  let indicatorsScore = 0;
  let levelsScore = 0;
  let volatilityScore = 0;
  let newsPenalty = 0;

  if (candidate === 'BUY' || candidate === 'SELL') {
    const targetBias: TrendBias = candidate === 'BUY' ? 'BULLISH' : 'BEARISH';
    if (d1?.direction === targetBias) trendScore += 6;
    if (h4?.direction === targetBias) trendScore += 8;
    if (h1?.direction === targetBias) trendScore += 6;

    if (primaryTf.structureBias === targetBias) {
      structureScore += 10;
      evidence.push(`${primaryTf.timeframe} confirmed structure is ${targetBias}.`);
    }
    if ((candidate === 'BUY' && confirmedBullReversal) || (candidate === 'SELL' && confirmedBearReversal)) {
      structureScore += 10;
      evidence.push(`Confirmed BOS/CHoCH/Retest supports ${candidate}.`);
    } else if (m5 && !m5.closedCandleExcludedLiveBar && m5.direction === targetBias) {
      structureScore += 5;
      evidence.push(`Closed M5 confirmation aligns with ${candidate}.`);
    } else if (m5 && m5.closedCandleExcludedLiveBar) {
      evidence.push('In-progress M5 bar excluded from final confirmation.');
    }

    const ind = primaryTf.indicators;
    if (ind.trend.ema20 !== null && ind.trend.ema50 !== null) {
      if (
        (candidate === 'BUY' && ind.trend.ema20 > ind.trend.ema50) ||
        (candidate === 'SELL' && ind.trend.ema20 < ind.trend.ema50)
      ) {
        indicatorsScore += 6;
        evidence.push('EMA20 / EMA50 alignment confirms trend bias.');
      }
    }
    if (ind.momentum.macd.histogram !== null) {
      if (
        (candidate === 'BUY' && ind.momentum.macd.histogram > 0) ||
        (candidate === 'SELL' && ind.momentum.macd.histogram < 0)
      ) {
        indicatorsScore += 7;
        evidence.push('MACD histogram aligns with directional momentum.');
      } else {
        contradictions.push('MACD histogram diverges from candidate direction.');
      }
    }
    if (ind.momentum.rsi14 !== null) {
      if (
        (candidate === 'BUY' && ind.momentum.rsi14 >= 45 && ind.momentum.rsi14 <= 72) ||
        (candidate === 'SELL' && ind.momentum.rsi14 <= 55 && ind.momentum.rsi14 >= 28)
      ) {
        indicatorsScore += 7;
        evidence.push(`RSI(14) at ${ind.momentum.rsi14} supports controlled momentum.`);
      } else {
        contradictions.push(`RSI(14) at ${ind.momentum.rsi14} signals stretched momentum.`);
      }
    }

    // Levels proximity
    const nearestSup = input.supports[0];
    const nearestRes = input.resistances[0];
    if (candidate === 'BUY' && nearestSup && Math.abs(price - nearestSup.midpoint) <= atr * 2.0) {
      levelsScore = 15;
      evidence.push(`Price reacting near clustered Support zone ${nearestSup.priceLow}–${nearestSup.priceHigh}.`);
    } else if (candidate === 'SELL' && nearestRes && Math.abs(price - nearestRes.midpoint) <= atr * 2.0) {
      levelsScore = 15;
      evidence.push(`Price reacting near clustered Resistance zone ${nearestRes.priceLow}–${nearestRes.priceHigh}.`);
    } else {
      levelsScore = 7;
    }

    // Volatility health
    if (ind.volatility.volatilityCompression === false && ind.volatility.atrRatio !== null && ind.volatility.atrRatio <= 1.6) {
      volatilityScore = 15;
      evidence.push(`Healthy volatility regime (ATR ratio ${ind.volatility.atrRatio}).`);
    } else if (ind.volatility.volatilityCompression === true) {
      volatilityScore = 8;
      contradictions.push('Volatility is currently compressed; wait for expansion trigger.');
    } else {
      volatilityScore = 10;
    }

    if (input.newsRisk.level === 'ELEVATED') {
      newsPenalty = -10;
      contradictions.push('Elevated macro news risk active (-10 coherence penalty).');
    } else if (input.newsRisk.level === 'UNKNOWN') {
      newsPenalty = -5;
      contradictions.push('Economic news feed unconfigured (-5 caution penalty).');
    }
  }

  const total = Math.max(
    0,
    Math.min(100, trendScore + structureScore + indicatorsScore + levelsScore + volatilityScore + newsPenalty),
  );
  const confluence: ConfluenceBreakdown = {
    trend: trendScore,
    structure: structureScore,
    indicators: indicatorsScore,
    levels: levelsScore,
    volatility: volatilityScore,
    fundamentalRiskPenalty: newsPenalty,
    total,
    label:
      total >= 75
        ? 'STRONG_COHERENCE'
        : total >= cfg.minConfluenceForSignal
          ? 'MODERATE_COHERENCE'
          : 'WEAK_COHERENCE',
    disclaimer: 'Coherence index of independent confirmations — NOT a probability of winning.',
  };

  if (candidate === 'NO TRADE' || total < cfg.minConfluenceForSignal) {
    return buildNoTrade(
      'INSUFFICIENT_CONFLUENCE',
      evidence,
      [
        ...contradictions,
        `Confluence coherence ${total}/100 is below threshold ${cfg.minConfluenceForSignal}. Staying flat (NO TRADE).`,
      ],
      confluence,
    );
  }

  // Structural + ATR Stop Loss & Take Profits (never arbitrary fixed pips)
  const zoneHalfWidth = round(atr * 0.25, priceDec);
  const entryLow = round(price - zoneHalfWidth, priceDec);
  const entryHigh = round(price + zoneHalfWidth, priceDec);
  const indicativeEntry = round(price, priceDec);

  let stopLoss: number;
  let tp1: number;
  let tp2: number;
  let tp3: number;

  if (candidate === 'BUY') {
    const structLow = input.supports[0]?.priceLow ?? price - atr * cfg.atrSlMultiplier;
    stopLoss = round(Math.min(structLow - atr * 0.35, price - atr * cfg.atrSlMultiplier), priceDec);
    const risk = Math.max(minRiskUnit, indicativeEntry - stopLoss);
    const nearestRes = input.resistances[0]?.midpoint;
    tp1 = round(
      nearestRes && nearestRes > indicativeEntry + risk * 1.1 && nearestRes < indicativeEntry + risk * 1.8
        ? nearestRes
        : indicativeEntry + risk * 1.5,
      priceDec,
    );
    tp2 = round(indicativeEntry + risk * 2.2, priceDec);
    tp3 = round(indicativeEntry + risk * 3.2, priceDec);
    if (stopLoss >= indicativeEntry || checkEntryOvershoot('BUY', price, { low: entryLow, high: entryHigh }, atr)) {
      return buildNoTrade('SL_OR_ENTRY_INVALID', evidence, [...contradictions, 'Stop Loss geometry or entry overshoot invalidates BUY setup.'], confluence);
    }
  } else {
    const structHigh = input.resistances[0]?.priceHigh ?? price + atr * cfg.atrSlMultiplier;
    stopLoss = round(Math.max(structHigh + atr * 0.35, price + atr * cfg.atrSlMultiplier), priceDec);
    const risk = Math.max(minRiskUnit, stopLoss - indicativeEntry);
    const nearestSup = input.supports[0]?.midpoint;
    tp1 = round(
      nearestSup && nearestSup < indicativeEntry - risk * 1.1 && nearestSup > indicativeEntry - risk * 1.8
        ? nearestSup
        : indicativeEntry - risk * 1.5,
      priceDec,
    );
    tp2 = round(indicativeEntry - risk * 2.2, priceDec);
    tp3 = round(indicativeEntry - risk * 3.2, priceDec);
    if (stopLoss <= indicativeEntry || checkEntryOvershoot('SELL', price, { low: entryLow, high: entryHigh }, atr)) {
      return buildNoTrade('SL_OR_ENTRY_INVALID', evidence, [...contradictions, 'Stop Loss geometry or entry overshoot invalidates SELL setup.'], confluence);
    }
  }

  const distSl = round(Math.abs(indicativeEntry - stopLoss), priceDec);
  const distTp1 = round(Math.abs(tp1 - indicativeEntry), priceDec);
  const distTp2 = round(Math.abs(tp2 - indicativeEntry), priceDec);
  const distTp3 = round(Math.abs(tp3 - indicativeEntry), priceDec);
  const rr1 = distSl > 0 ? round(distTp1 / distSl, 2) : 0;
  const rr2 = distSl > 0 ? round(distTp2 / distSl, 2) : 0;
  const rr3 = distSl > 0 ? round(distTp3 / distSl, 2) : 0;

  if (rr2 < cfg.minRiskReward) {
    return buildNoTrade(
      'INSUFFICIENT_RISK_REWARD',
      evidence,
      [...contradictions, `Risk/Reward to TP2 (${rr2}R) is below minimum required ${cfg.minRiskReward}R.`],
      confluence,
    );
  }

  const liveCheck = validateSignalAgainstLivePrice({
    signal: candidate,
    entryPrice: indicativeEntry,
    stopLoss,
    takeProfit1: tp1,
    currentPrice: price,
    atr,
  });
  if (!liveCheck.valid) {
    return buildNoTrade(
      'LIVE_PRICE_INVALIDATED',
      evidence,
      [...contradictions, liveCheck.reason ?? 'Signal invalidated at current live price.'],
      confluence,
    );
  }

  const countertrendActive = isCountertrendSignal(candidate, marketTrend);
  const ctLabel = countertrendActive ? buildCountertrendLabel(candidate, marketTrend) : null;
  const expiryDual = formatDualTimestamp(nowMs + cfg.signalValidityMinutes * 60_000);
  const atrDec = Math.max(3, priceDec + 1);
  const invalidationText =
    candidate === 'BUY'
      ? `Invalidated if closed candle settles below ${stopLoss} or price rallies beyond ${round(entryHigh + atr * 0.5, priceDec)} before trigger.`
      : `Invalidated if closed candle settles above ${stopLoss} or price drops below ${round(entryLow - atr * 0.5, priceDec)} before trigger.`;
  const summary = countertrendActive
    ? `${ctLabel}. ${countertrendReason ?? 'Validated structural reversal with momentum & M5 confirmation.'}`
    : `${candidate} validated on ${input.timeframe} aligned with ${marketTrendLabel} trend (coherence ${confluence.total}/100, R:R 1:${rr2}).`;

  const partial: Omit<XauusdAnalysisResult, 'coherence_check'> = {
    snapshotId,
    immutable: true,
    data_status: input.dataStatus,
    market_symbol: spec.symbol,
    market_price: indicativeEntry,
    market_timestamp: input.marketTimestampUtc ?? dualNow.utc,
    market_timestamp_algiers: input.marketTimestampAlgiers ?? dualNow.algiers,
    direction: candidate,
    setup_type: setupType,
    timeframe: input.timeframe,
    trend_analysis: baseTrend,
    market_structure: primaryTf.structure,
    indicators: primaryTf.indicators,
    support_zones: input.supports,
    resistance_zones: input.resistances,
    entry_zone: { low: entryLow, high: entryHigh },
    entry_price_indicative: indicativeEntry,
    entry_trigger:
      candidate === 'BUY'
        ? `Confirmed closed M5 bullish candle rejecting inside ${entryLow}–${entryHigh} without breaking below ${stopLoss}.`
        : `Confirmed closed M5 bearish candle rejecting inside ${entryLow}–${entryHigh} without breaking above ${stopLoss}.`,
    stop_loss: stopLoss,
    take_profit_1: tp1,
    take_profit_2: tp2,
    take_profit_3: tp3,
    risk_reward: { tp1: rr1, tp2: rr2, tp3: rr3 },
    distances: {
      entryToSl: distSl,
      entryToTp1: distTp1,
      entryToTp2: distTp2,
      entryToTp3: distTp3,
    },
    atr: round(atr, atrDec),
    spread: input.spread,
    confluence_score: confluence,
    evidence,
    contradictions,
    news_risk: input.newsRisk,
    invalidation: invalidationText,
    expiry: `${expiryDual.utc} / ${expiryDual.algiers}`,
    ai_explanation:
      input.aiExplanation ??
      defaultBlockedAi('Run server-side AI explanation to synthesize this validated setup.', nowMs),
    alternative_scenarios: buildAlternativeScenarios({
      marketPrice: indicativeEntry,
      atr: round(atr, atrDec),
      direction: candidate,
      dominantTrend: input.dominantTrend,
      supports: input.supports,
      resistances: input.resistances,
      contradictions,
      newsRisk: input.newsRisk,
    }),
    market_trend: marketTrend,
    market_trend_label: marketTrendLabel,
    trading_signal: candidate,
    is_countertrend: countertrendActive,
    countertrend_label: ctLabel,
    last_completed_candle_utc: lastCompletedCandleUtc,
    analysis_timestamp_utc: analysisTimestampUtc,
    data_age_sec: dataAgeSec,
    mtf_patterns: mtfPatterns.slice(0, 12),
    signal_explanation: buildExplanation({
      tradingSignal: candidate,
      summary,
      evidence,
      contradictions,
      isCountertrend: countertrendActive,
      countertrendReason,
      invalidationLevel: stopLoss,
      invalidationText,
      livePriceValidated: true,
    }),
  };

  const coherence_check = runCoherenceCheck(partial);
  if (!coherence_check.passed) {
    return buildNoTrade(
      'COHERENCE_CHECK_FAILED',
      evidence,
      [...contradictions, ...coherence_check.checks.filter((c) => !c.passed).map((c) => c.message)],
      confluence,
    );
  }
  return { ...partial, coherence_check };
}
