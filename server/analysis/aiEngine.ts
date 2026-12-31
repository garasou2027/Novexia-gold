import { GoogleGenAI } from '@google/genai';
import type {
  AiAnalysisExplanation,
  XauusdAnalysisResult,
} from '../../src/xauusd/analysisTypes.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';

const MODEL_NAME = process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash';

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    A_market_context: { type: 'string' },
    B_dominant_direction: { type: 'string' },
    C_timeframe_analysis: { type: 'string' },
    D_indicators_analysis: { type: 'string' },
    E_key_levels: { type: 'string' },
    F_market_structure: { type: 'string' },
    G_bullish_scenario: { type: 'string' },
    H_bearish_scenario: { type: 'string' },
    I_preferred_scenario: { type: 'string' },
    J_entry_and_trigger: { type: 'string' },
    K_sl_and_tp: { type: 'string' },
    L_risks_and_invalidation: { type: 'string' },
    M_conclusion: { type: 'string', enum: ['BUY', 'SELL', 'NO TRADE'] },
  },
  required: [
    'A_market_context',
    'B_dominant_direction',
    'C_timeframe_analysis',
    'D_indicators_analysis',
    'E_key_levels',
    'F_market_structure',
    'G_bullish_scenario',
    'H_bearish_scenario',
    'I_preferred_scenario',
    'J_entry_and_trigger',
    'K_sl_and_tp',
    'L_risks_and_invalidation',
    'M_conclusion',
  ],
};

/**
 * Server-side Gemini explanation layer grounded EXCLUSIVELY in validated quantitative outputs.
 * Never modifies engine calculations, never invents prices/events/backtests,
 * and never falls back to simulated AI prose when GEMINI_API_KEY is missing or fails.
 */
export async function generateAiExplanation(
  analysis: XauusdAnalysisResult,
  nowMs = Date.now(),
): Promise<AiAnalysisExplanation> {
  const dual = formatDualTimestamp(nowMs);

  // Refuse to call AI when underlying quantitative data is invalid/unconfigured
  if (
    analysis.data_status === 'DATA FEED NOT CONFIGURED' ||
    analysis.data_status === 'STALE' ||
    analysis.data_status === 'ERROR' ||
    analysis.market_price === null
  ) {
    return {
      status: 'BLOCKED',
      model: null,
      message: `AI synthesis blocked: data status is ${analysis.data_status}. Real validated XAUUSD data is required.`,
      generatedAtUtc: dual.utc,
      generatedAtAlgiers: dual.algiers,
      sections: null,
    };
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey) {
    return {
      status: 'NOT CONFIGURED',
      model: null,
      message: 'GEMINI_API_KEY is not configured in server environment.',
      generatedAtUtc: dual.utc,
      generatedAtAlgiers: dual.algiers,
      sections: null,
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  // Curated read-only payload passed to Gemini (zero raw keys, zero future/fake fields)
  const payload = {
    data_status: analysis.data_status,
    market_symbol: analysis.market_symbol,
    market_price: analysis.market_price,
    market_timestamp: analysis.market_timestamp,
    market_timestamp_algiers: analysis.market_timestamp_algiers,
    quantitative_direction: analysis.direction,
    setup_type: analysis.setup_type,
    timeframe: analysis.timeframe,
    trend_analysis: {
      dominant: analysis.trend_analysis.dominant,
      d1: analysis.trend_analysis.d1,
      h4: analysis.trend_analysis.h4,
      h1: analysis.trend_analysis.h1,
      m30: analysis.trend_analysis.m30,
      m15: analysis.trend_analysis.m15,
      m5: analysis.trend_analysis.m5,
      m1: analysis.trend_analysis.m1,
    },
    indicators: analysis.indicators,
    recent_structure_events: analysis.market_structure?.events.slice(-12) ?? [],
    support_zones: analysis.support_zones.slice(0, 4),
    resistance_zones: analysis.resistance_zones.slice(0, 4),
    entry_zone: analysis.entry_zone,
    entry_trigger: analysis.entry_trigger,
    stop_loss: analysis.stop_loss,
    take_profit_1: analysis.take_profit_1,
    take_profit_2: analysis.take_profit_2,
    take_profit_3: analysis.take_profit_3,
    risk_reward: analysis.risk_reward,
    confluence_score: analysis.confluence_score,
    evidence: analysis.evidence,
    contradictions: analysis.contradictions,
    news_risk: analysis.news_risk,
    invalidation: analysis.invalidation,
    expiry: analysis.expiry,
  };

  const systemInstruction = `You are a senior quantitative XAUUSD analyst explaining an already-computed decision engine output for NOVEXIA XAUUSD PRO AI.
STRICT RULES:
1. Write concise, institutional analysis in French across sections A through M.
2. NEVER modify quantitative calculations or change M_conclusion away from quantitative_direction (${analysis.direction}).
3. NEVER invent prices, economic announcements, win probabilities, or backtest statistics.
4. Explicitly state when evidence or external news data is insufficient.
5. Never call confluence_score a probability of winning; it is a coherence index.
6. Keep entry/SL/TP references null/absent in prose if quantitative_direction is NO TRADE.`;

  try {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const interaction = await Promise.race([
      ai.interactions.create({
        model: MODEL_NAME,
        system_instruction: systemInstruction,
        input: `Analyze this verified XAUUSD snapshot (JSON):\n${JSON.stringify(payload)}`,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: RESPONSE_SCHEMA,
        },
      }),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('Gemini AI synthesis timed out after 10s; deterministic analysis preserved.')),
          10_000,
        );
      }),
    ]).finally(() => {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      return {
        status: 'ERROR',
        model: MODEL_NAME,
        message: 'Gemini returned an empty response payload.',
        generatedAtUtc: dual.utc,
        generatedAtAlgiers: dual.algiers,
        sections: null,
      };
    }

    const parsed = JSON.parse(rawText) as NonNullable<AiAnalysisExplanation['sections']>;
    // Enforce engine sovereignty: AI can NEVER override quantitative direction!
    const enforced: NonNullable<AiAnalysisExplanation['sections']> = {
      ...parsed,
      M_conclusion: analysis.direction,
    };

    return {
      status: 'AVAILABLE',
      model: MODEL_NAME,
      message: 'Server-side AI explanation generated from validated quantitative snapshot.',
      generatedAtUtc: dual.utc,
      generatedAtAlgiers: dual.algiers,
      sections: enforced,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown Gemini API error.';
    return {
      status: 'ERROR',
      model: MODEL_NAME,
      message: `AI synthesis error: ${msg}`,
      generatedAtUtc: dual.utc,
      generatedAtAlgiers: dual.algiers,
      sections: null,
    };
  }
}
