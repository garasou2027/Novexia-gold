import type { FeedStatus, OhlcCandle, Timeframe, ValidationReport } from '../../src/xauusd/types.ts';
import type {
  AnalysisProgressStep,
  AnalysisStepId,
  DecisionConfig,
  XauusdAnalysisResult,
} from '../../src/xauusd/analysisTypes.ts';
import {
  DEFAULT_INSTRUMENT_SYMBOL,
  getInstrumentSpec,
  type SupportedSymbol,
} from '../../src/xauusd/instruments.ts';
import type { MarketDataRegistry } from '../market/providerRegistry.ts';
import type { EconomicNewsService } from '../news/newsService.ts';
import { analysisJournal } from '../history/journal.ts';
import { analyzeMultiTimeframe } from './multiTimeframe.ts';
import { analyzeMarketSessions } from './sessions.ts';
import { buildSupportResistanceZones } from './supportResistance.ts';
import { assessNewsRisk } from './newsRisk.ts';
import { evaluateXauusdDecision } from './decision.ts';
import { generateAiExplanation } from './aiEngine.ts';

export async function runFullXauusdAnalysis(options: {
  registry: MarketDataRegistry;
  newsService: EconomicNewsService;
  symbol?: SupportedSymbol;
  timeframe: Timeframe;
  includeAi?: boolean;
  config?: Partial<DecisionConfig>;
  forceRefresh?: boolean;
  onProgress?: (step: AnalysisProgressStep) => void;
}): Promise<XauusdAnalysisResult> {
  const { registry, newsService, timeframe, includeAi = false, forceRefresh = false, onProgress } = options;
  const spec = getInstrumentSpec(options.symbol ?? DEFAULT_INSTRUMENT_SYMBOL);
  const symbol = spec.symbol;

  const emit = (
    step: number,
    id: AnalysisStepId,
    label: string,
    status: AnalysisProgressStep['status'],
    detail: string,
  ) => {
    onProgress?.({ step, id, label, status, detail });
  };

  // Step 1: Connexion aux données du marché
  emit(1, 'MARKET_CONNECT', 'Connexion aux données du marché', 'running', `Vérification Twelve Data (${spec.twelveDataSymbol}) et du flux WebSocket…`);
  const candleProvider = registry.selectActiveCandleProvider();
  const wsState = registry.getWsState();
  const [priceResp, newsResp, primaryCandlesResp] = await Promise.all([
    registry.getPrice(forceRefresh, symbol),
    newsService.getNews(false),
    registry.getCandles(timeframe, 220, forceRefresh, symbol),
  ]);
  const feedConfigured = Boolean(registry.selectActiveQuoteProvider() && candleProvider);
  const dataOk =
    primaryCandlesResp.status !== 'ERROR' &&
    primaryCandlesResp.status !== 'DATA FEED NOT CONFIGURED' &&
    primaryCandlesResp.candles.length > 0;
  emit(
    1,
    'MARKET_CONNECT',
    'Connexion aux données du marché',
    feedConfigured && dataOk ? 'done' : 'error',
    dataOk
      ? `${candleProvider?.describe().name ?? 'Aucun fournisseur'} · WS: ${wsState} · ${primaryCandlesResp.candles.length} bougies ${timeframe}${primaryCandlesResp.provenance.cacheHit ? ' (cache)' : ''}`
      : `${candleProvider?.describe().name ?? 'Aucun fournisseur'} · WS: ${wsState} · ${primaryCandlesResp.message}`,
  );

  // Step 2: Vérification du prix
  emit(2, 'PRICE_CHECK', `Vérification du prix ${symbol}`, 'running', 'Contrôle du symbole, de la fraîcheur et de la cotation…');
  const primaryCandles = primaryCandlesResp.candles;
  const lastCandle = primaryCandles.length > 0 ? primaryCandles[primaryCandles.length - 1] : null;
  const marketPrice = priceResp.quote?.price ?? lastCandle?.close ?? null;
  const spread = priceResp.quote?.spread ?? null;
  const priceFresh =
    priceResp.status === 'LIVE' ||
    priceResp.status === 'DATA DELAYED' ||
    primaryCandlesResp.status === 'LIVE' ||
    primaryCandlesResp.status === 'DATA DELAYED';
  emit(
    2,
    'PRICE_CHECK',
    `Vérification du prix ${symbol}`,
    marketPrice !== null && priceFresh ? 'done' : 'error',
    marketPrice !== null
      ? `${symbol} ${spec.pricePrefix}${marketPrice.toFixed(spec.decimals)} · Statut: ${priceResp.status}${spread !== null ? ` · Spread: ${spread.toFixed(spec.decimals)}` : ''}`
      : `Prix ${symbol} indisponible — ${priceResp.message}`,
  );

  const candlesByTf: Partial<Record<Timeframe, { candles: OhlcCandle[]; status: FeedStatus; message?: string }>> = {
    [timeframe]: {
      candles: primaryCandlesResp.candles,
      status: primaryCandlesResp.status,
      message: primaryCandlesResp.message,
    },
  };

  const fetchTfIfNeeded = async (tf: Timeframe): Promise<FeedStatus> => {
    if (tf === timeframe) return primaryCandlesResp.status;
    if (!candleProvider) {
      candlesByTf[tf] = { candles: [], status: 'DATA FEED NOT CONFIGURED', message: 'Fournisseur OHLC non configuré.' };
      return 'DATA FEED NOT CONFIGURED';
    }
    const res = await registry.getCandles(tf, 120, forceRefresh, symbol);
    candlesByTf[tf] = { candles: res.candles, status: res.status, message: res.message };
    return res.status;
  };

  const formatTfDetail = (tf: Timeframe, status: FeedStatus, labelSuffix = ''): string => {
    const entry = candlesByTf[tf];
    const count = entry?.candles.length ?? 0;
    if (count > 0) {
      return `${tf} : ${count} bougies${labelSuffix} · ${status}`;
    }
    return `${tf} : 0 bougie · ${entry?.message || status}`;
  };

  // Step 3: Analyse de la tendance D1
  emit(3, 'TREND_D1', 'Analyse de la tendance D1', 'running', 'Lecture du contexte macro dominant (D1)…');
  const d1Status = await fetchTfIfNeeded('D1');
  emit(
    3,
    'TREND_D1',
    'Analyse de la tendance D1',
    (candlesByTf.D1?.candles.length ?? 0) > 0 && d1Status !== 'ERROR' ? 'done' : 'error',
    formatTfDetail('D1', d1Status),
  );

  // Step 4: Analyse de la tendance H4
  emit(4, 'TREND_H4', 'Analyse de la tendance H4', 'running', 'Direction principale et grandes zones H4…');
  const h4Status = await fetchTfIfNeeded('H4');
  emit(
    4,
    'TREND_H4',
    'Analyse de la tendance H4',
    (candlesByTf.H4?.candles.length ?? 0) > 0 && h4Status !== 'ERROR' ? 'done' : 'error',
    formatTfDetail('H4', h4Status),
  );

  // Step 5: Analyse H1
  emit(5, 'ANALYSIS_H1', 'Analyse H1', 'running', 'Confirmation intermédiaire H1…');
  const h1Status = await fetchTfIfNeeded('H1');
  emit(
    5,
    'ANALYSIS_H1',
    'Analyse H1',
    (candlesByTf.H1?.candles.length ?? 0) > 0 && h1Status !== 'ERROR' ? 'done' : 'error',
    formatTfDetail('H1', h1Status),
  );

  // Step 6: Analyse M15
  emit(6, 'ANALYSIS_M15', 'Analyse M15', 'running', 'Préparation du scénario M15…');
  const m15Status = await fetchTfIfNeeded('M15');
  emit(
    6,
    'ANALYSIS_M15',
    'Analyse M15',
    (candlesByTf.M15?.candles.length ?? 0) > 0 && m15Status !== 'ERROR' ? 'done' : 'error',
    formatTfDetail('M15', m15Status),
  );

  // Step 7: Analyse M5 (+ M30 & M1 for full 7-timeframe coverage)
  emit(7, 'ANALYSIS_M5', 'Analyse M5', 'running', 'Confirmation sur bougies M5 clôturées uniquement…');
  const [m5Status] = await Promise.all([
    fetchTfIfNeeded('M5'),
    fetchTfIfNeeded('M30'),
    fetchTfIfNeeded('M1'),
  ]);
  emit(
    7,
    'ANALYSIS_M5',
    'Analyse M5',
    (candlesByTf.M5?.candles.length ?? 0) > 0 && m5Status !== 'ERROR' ? 'done' : 'error',
    formatTfDetail('M5', m5Status, ' clôturées'),
  );

  // Step 8: Calcul des indicateurs
  emit(8, 'INDICATORS', 'Calcul des indicateurs', 'running', 'EMA, SMA, RSI, MACD, Stoch, ADX, BB, ATR, Ichimoku…');
  const nowMs = Date.now();
  const mtf = analyzeMultiTimeframe(candlesByTf, nowMs);
  const primaryAnalysis = mtf.details.find((d) => d.timeframe === timeframe);
  emit(
    8,
    'INDICATORS',
    'Calcul des indicateurs',
    primaryAnalysis?.indicators ? 'done' : 'blocked',
    primaryAnalysis?.indicators
      ? `ATR(14)=${primaryAnalysis.indicators.volatility.atr14 ?? '—'} · RSI(14)=${primaryAnalysis.indicators.momentum.rsi14 ?? '—'} · Tendance: ${mtf.dominant}`
      : 'Historique insuffisant pour le calcul des indicateurs.',
  );

  // Step 9: Détection des supports et résistances
  emit(9, 'SUPPORT_RESISTANCE', 'Détection des supports et résistances', 'running', 'Regroupement multi-timeframes par ATR…');
  const sessions = analyzeMarketSessions(
    primaryCandles,
    primaryAnalysis?.indicators?.volatility.atr14 ?? null,
    nowMs,
  );
  const srInputs = mtf.details
    .filter((d) => d.structure !== null && (candlesByTf[d.timeframe]?.candles.length ?? 0) > 0)
    .map((d) => ({
      timeframe: d.timeframe,
      candles: candlesByTf[d.timeframe]!.candles,
      structure: d.structure!,
    }));
  const { supports, resistances } = buildSupportResistanceZones(srInputs, marketPrice);
  emit(
    9,
    'SUPPORT_RESISTANCE',
    'Détection des supports et résistances',
    supports.length + resistances.length > 0 ? 'done' : 'blocked',
    `${supports.length} support(s) · ${resistances.length} résistance(s) détecté(s)`,
  );

  // Step 10: Analyse de la structure du marché
  emit(10, 'MARKET_STRUCTURE', 'Analyse de la structure du marché', 'running', 'Détection BOS, CHoCH, MSS, HH/HL/LH/LL…');
  const structureEvents = primaryAnalysis?.structure?.events ?? [];
  const bosCount = structureEvents.filter((e) => e.type.startsWith('BOS_') || e.type.startsWith('CHOCH_') || e.type.startsWith('MSS_')).length;
  emit(
    10,
    'MARKET_STRUCTURE',
    'Analyse de la structure du marché',
    primaryAnalysis?.structure ? 'done' : 'blocked',
    primaryAnalysis?.structure
      ? `Biais: ${primaryAnalysis.structure.bias} · ${bosCount} cassure(s) BOS/CHoCH/MSS confirmée(s)`
      : 'Structure indisponible (données insuffisantes).',
  );

  // Step 11: Détection des zones de liquidité
  emit(11, 'LIQUIDITY_ZONES', 'Détection des zones de liquidité', 'running', 'Balayage Order Blocks, FVG et poches de liquidité…');
  const zones = primaryAnalysis?.structure?.zones ?? [];
  const obCount = zones.filter((z) => z.kind.startsWith('ORDER_BLOCK_')).length;
  const fvgCount = zones.filter((z) => z.kind.startsWith('FVG_')).length;
  const liqCount = zones.filter((z) => z.kind.startsWith('LIQUIDITY_ZONE_')).length;
  emit(
    11,
    'LIQUIDITY_ZONES',
    'Détection des zones de liquidité',
    primaryAnalysis?.structure ? 'done' : 'blocked',
    `${liqCount} zone(s) liquidité · ${obCount} OB · ${fvgCount} FVG`,
  );

  // Step 12: Analyse des actualités économiques
  emit(12, 'NEWS', 'Analyse des actualités économiques', 'running', 'Vérification Fed, CPI, PCE, NFP et risque géopolitique…');
  const newsRisk = assessNewsRisk(newsResp, options.config?.blockOnHighImpactNewsMinutes ?? 30, nowMs);
  emit(
    12,
    'NEWS',
    'Analyse des actualités économiques',
    newsRisk.level === 'BLACKOUT' ? 'blocked' : 'done',
    `Risque: ${newsRisk.level} · Blackout: ${newsRisk.blockNewSetups ? 'ACTIF' : 'OFF'} · ${newsRisk.factsPublished.length} série(s) FRED`,
  );

  // Step 13: Calcul du risque
  emit(13, 'RISK_CALC', 'Calcul du risque', 'running', 'Calcul SL structurel, TP1/TP2/TP3 et Risk/Reward…');
  const validation: ValidationReport = primaryCandlesResp.validation;
  let effectiveStatus: FeedStatus = primaryCandlesResp.status;
  if (!dataOk || primaryCandlesResp.status === 'ERROR' || primaryCandlesResp.status === 'DATA FEED NOT CONFIGURED') {
    effectiveStatus =
      primaryCandlesResp.status === 'DATA FEED NOT CONFIGURED' ? 'DATA FEED NOT CONFIGURED' : 'ERROR';
  } else if (primaryCandlesResp.status === 'STALE' || priceResp.status === 'STALE') {
    effectiveStatus = 'STALE';
  } else if (priceResp.status === 'LIVE' && primaryCandlesResp.status === 'LIVE') {
    effectiveStatus = 'LIVE';
  } else if (priceResp.status === 'DATA DELAYED' || primaryCandlesResp.status === 'DATA DELAYED') {
    effectiveStatus = 'DATA DELAYED';
  }
  const lastCompletedCandleUtc = primaryAnalysis?.lastCompletedCandleUtc ?? lastCandle?.timestampUtc ?? null;
  const referenceTimestampMs = lastCompletedCandleUtc
    ? Date.parse(lastCompletedCandleUtc)
    : (priceResp.quote?.timestampMs ?? lastCandle?.timestampMs ?? NaN);
  const dataAgeSec = Number.isFinite(referenceTimestampMs)
    ? Math.max(0, Math.round((nowMs - referenceTimestampMs) / 1000))
    : null;

  const baseResult = evaluateXauusdDecision({
    symbol,
    timeframe,
    dataStatus: effectiveStatus,
    marketPrice,
    marketTimestampUtc: priceResp.quote?.timestampUtc ?? lastCandle?.timestampUtc ?? null,
    marketTimestampAlgiers: priceResp.quote?.timestampAlgiers ?? lastCandle?.timestampAlgiers ?? null,
    lastCompletedCandleUtc,
    dataAgeSec,
    spread,
    validation,
    mtfDetails: mtf.details,
    dominantTrend: mtf.dominant,
    dominantTrendLevel: mtf.dominantTrendLevel,
    mtfPatterns: mtf.patterns,
    sessions,
    supports,
    resistances,
    newsRisk,
    config: options.config,
    nowMs,
  });
  emit(
    13,
    'RISK_CALC',
    'Calcul du risque',
    baseResult.coherence_check.passed ? 'done' : 'blocked',
    baseResult.direction === 'NO TRADE'
      ? 'Aucun ordre proposé — protection capital (PATIENTER).'
      : `SL ${spec.pricePrefix}${baseResult.stop_loss?.toFixed(spec.decimals)} · TP2 ${spec.pricePrefix}${baseResult.take_profit_2?.toFixed(spec.decimals)} · R:R ${baseResult.risk_reward?.tp2 ?? '—'}`,
  );

  // Step 14: Vérification des contradictions
  emit(14, 'CONTRADICTIONS', 'Vérification des contradictions', 'running', 'Contrôle multi-timeframes, cohérence SL/TP et score…');
  emit(
    14,
    'CONTRADICTIONS',
    'Vérification des contradictions',
    baseResult.coherence_check.passed ? 'done' : 'blocked',
    `Confluence ${baseResult.confluence_score.total}/100 · ${baseResult.contradictions.length} alerte(s) · Verdict: ${baseResult.direction === 'NO TRADE' ? 'PATIENTER' : baseResult.direction}`,
  );

  // Step 15: Validation finale par l'IA
  let finalResult: XauusdAnalysisResult = baseResult;
  if (includeAi) {
    emit(15, 'AI_VALIDATION', 'Validation finale par l’IA', 'running', 'Synthèse explicative Gemini en lecture seule…');
    const aiExplanation = await generateAiExplanation(baseResult, nowMs);
    finalResult = { ...baseResult, ai_explanation: aiExplanation };
    emit(
      15,
      'AI_VALIDATION',
      'Validation finale par l’IA',
      aiExplanation.status === 'AVAILABLE' ? 'done' : 'blocked',
      `${aiExplanation.status}: ${aiExplanation.message.slice(0, 120)}`,
    );
  } else {
    emit(
      15,
      'AI_VALIDATION',
      'Validation finale par l’IA',
      'pending',
      'Synthèse IA non demandée sur ce passage (activable par case à cocher).',
    );
  }

  analysisJournal.saveImmutableSnapshot(finalResult);
  return finalResult;
}
