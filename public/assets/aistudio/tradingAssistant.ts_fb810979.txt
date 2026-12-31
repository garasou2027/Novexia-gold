import { GoogleGenAI } from '@google/genai';
import type {
  SupportedAssistantLang,
  TradingAssistantMessage,
  TradingAssistantResponseDto,
  TradingAssistantSnapshotInput,
} from '../../src/saas/types.ts';

export const SUPPORTED_ASSISTANT_LANGS: readonly SupportedAssistantLang[] = [
  'fr',
  'en',
  'ar',
  'es',
  'de',
  'ru',
  'zh',
];

const ASSISTANT_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash';
const REQUEST_TIMEOUT_MS = 14_000;
const MAX_MESSAGE_CHARS = 1200;
const MAX_HISTORY_TURNS = 8;

const LANG_META: Record<
  SupportedAssistantLang,
  { name: string; nativeName: string; disclaimer: string; refuseExample: string }
> = {
  fr: {
    name: 'French',
    nativeName: 'Français',
    disclaimer:
      'Analyse éducative et informative uniquement. Aucun conseil financier ni exécution automatique d’ordres.',
    refuseExample:
      'Je suis l’assistante IA trading 24/24 de NOVEXIA GOLD IA. Je réponds uniquement aux questions liées au trading (XAUUSD, or, structure de marché, indicateurs techniques, gestion du risque, psychologie du trading et macroéconomie liée aux marchés).',
  },
  en: {
    name: 'English',
    nativeName: 'English',
    disclaimer:
      'Educational and informational analysis only. Not financial advice and no automated order execution.',
    refuseExample:
      'I am the 24/7 NOVEXIA GOLD IA trading assistant. I only answer questions related to trading (XAUUSD, gold, market structure, technical indicators, risk management, trading psychology, and market-moving macroeconomics).',
  },
  ar: {
    name: 'Arabic',
    nativeName: 'العربية',
    disclaimer:
      'تحليل تعليمي وإعلامي فقط. ليس نصيحة مالية ولا يتضمن أي تنفيذ تلقائي للصفقات.',
    refuseExample:
      'أنا المساعدة الذكية للتداول على مدار الساعة في NOVEXIA GOLD IA. أجيب فقط عن الأسئلة المتعلقة بالتداول (الذهب XAUUSD، هيكل السوق، المؤشرات الفنية، إدارة المخاطر، نفسية التداول والأخبار الاقتصادية المؤثرة على الأسواق).',
  },
  es: {
    name: 'Spanish',
    nativeName: 'Español',
    disclaimer:
      'Análisis únicamente educativo e informativo. No constituye asesoramiento financiero ni ejecución automática.',
    refuseExample:
      'Soy la asistente IA de trading 24/7 de NOVEXIA GOLD IA. Solo respondo preguntas relacionadas con el trading (XAUUSD, oro, estructura de mercado, indicadores técnicos, gestión del riesgo, psicología del trading y macroeconomía de mercados).',
  },
  de: {
    name: 'German',
    nativeName: 'Deutsch',
    disclaimer:
      'Nur zu Bildungs- und Informationszwecken. Keine Anlageberatung und keine automatische Orderausführung.',
    refuseExample:
      'Ich bin die 24/7-Trading-KI-Assistentin von NOVEXIA GOLD IA. Ich beantworte ausschließlich Fragen rund um Trading (XAUUSD, Gold, Marktstruktur, technische Indikatoren, Risikomanagement, Trading-Psychologie und marktrelevante Makroökonomie).',
  },
  ru: {
    name: 'Russian',
    nativeName: 'Русский',
    disclaimer:
      'Исключительно аналитическая и образовательная информация. Не является финансовой рекомендацией и не выполняет автоматические сделки.',
    refuseExample:
      'Я круглосуточный ИИ-ассистент по трейдингу NOVEXIA GOLD IA. Я отвечаю только на вопросы, связанные с трейдингом (XAUUSD, золото, структура рынка, технические индикаторы, риск-менеджмент, психология трейдинга и макроэкономика рынков).',
  },
  zh: {
    name: 'Chinese (Simplified)',
    nativeName: '简体中文',
    disclaimer: '仅供学习与参考分析，不构成投资建议，也不执行任何自动下单。',
    refuseExample:
      '我是 NOVEXIA GOLD IA 的 24/7 交易 AI 助手。我仅回答与交易相关的问题（XAUUSD、黄金、市场结构、技术指标、风险管理、交易心理及影响市场的宏观经济）。',
  },
};

export function isSupportedAssistantLang(raw: unknown): raw is SupportedAssistantLang {
  return typeof raw === 'string' && (SUPPORTED_ASSISTANT_LANGS as readonly string[]).includes(raw);
}

export function normalizeAssistantLang(raw: unknown): SupportedAssistantLang {
  if (isSupportedAssistantLang(raw)) return raw;
  return 'fr';
}

export function getAssistantDisclaimer(lang: SupportedAssistantLang): string {
  return LANG_META[lang].disclaimer;
}

function safeFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function safeShortString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned.slice(0, maxLen) : null;
}

/**
 * Strips any arbitrary keys or personal data, keeping strictly read-only XAUUSD analysis metrics.
 */
export function sanitizeTradingSnapshot(
  raw: unknown,
): TradingAssistantSnapshotInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const directionRaw = safeShortString(obj.direction, 16);
  const direction =
    directionRaw === 'BUY' || directionRaw === 'SELL' || directionRaw === 'NO TRADE'
      ? directionRaw
      : undefined;

  const snap: TradingAssistantSnapshotInput = {
    symbol: 'XAUUSD',
    timeframe: safeShortString(obj.timeframe, 8) ?? undefined,
    price: safeFinite(obj.price),
    direction,
    entryZone: safeShortString(obj.entryZone, 64),
    stopLoss: safeFinite(obj.stopLoss),
    tp1: safeFinite(obj.tp1),
    tp2: safeFinite(obj.tp2),
    tp3: safeFinite(obj.tp3),
    riskReward: safeFinite(obj.riskReward),
    confluenceScore: safeFinite(obj.confluenceScore),
    trendSummary: safeShortString(obj.trendSummary, 240),
    newsRisk: safeShortString(obj.newsRisk, 160),
    invalidation: safeShortString(obj.invalidation, 200),
  };

  const hasAnySignal =
    snap.price !== null ||
    snap.direction !== undefined ||
    snap.stopLoss !== null ||
    snap.tp1 !== null ||
    snap.trendSummary !== null;

  return hasAnySignal ? snap : null;
}

export function buildTradingAssistantSystemInstruction(
  lang: SupportedAssistantLang,
  hasSnapshot: boolean,
): string {
  const meta = LANG_META[lang];
  return [
    `You are the 24/7 Trading-Only AI Assistant inside NOVEXIA GOLD IA.`,
    `STRICT LANGUAGE RULE: Always respond EXCLUSIVELY in ${meta.name} (${meta.nativeName}). Never switch to another language even if the user writes in another language.`,
    `STRICT DOMAIN RULE: Answer ONLY questions directly related to trading and financial markets — especially XAUUSD (Gold), forex, commodities, market structure (BOS, CHoCH, Order Blocks, FVG, liquidity, S/R), technical indicators (EMA, SMA, RSI, MACD, Bollinger Bands, Ichimoku, ADX, Stochastic, ATR, Fibonacci), risk & money management, position sizing, trading psychology, macroeconomics affecting markets (Fed, CPI, NFP, DXY, yields), and how to interpret NOVEXIA GOLD IA charts/signals.`,
    `OFF-TOPIC REFUSAL RULE: If the user asks about anything unrelated to trading (coding, recipes, health, sports, politics unrelated to markets, casual chit-chat, homework, relationships, etc.), DO NOT answer the off-topic question. Politely refuse in ${meta.name} using this idea: "${meta.refuseExample}".`,
    `ACCURACY & HONESTY RULES:`,
    `- Never invent live market prices, breaking news, or guaranteed profits.`,
    `- Never claim you can execute trades, connect to a broker, or guarantee returns.`,
    `- Never ask for or discuss personal data, passwords, emails, API keys, or crypto payment TXIDs.`,
    hasSnapshot
      ? `- A read-only XAUUSD market snapshot from the user's dashboard is provided. Cite ONLY those exact numbers when referencing the current setup, and clearly flag missing fields.`
      : `- No live XAUUSD snapshot is attached to this message. Give general trading guidance/methodology without fabricating current XAUUSD prices.`,
    `STYLE: Concise, structured, disciplined, and professional (max ~180 words unless the user asks for a detailed breakdown). Use plain clean text without excessive markdown symbols.`,
  ].join('\n');
}

function sanitizeHistory(raw: unknown): TradingAssistantMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: TradingAssistantMessage[] = [];
  for (const item of raw.slice(-MAX_HISTORY_TURNS)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (rec.role !== 'user' && rec.role !== 'assistant') continue;
    const text = safeShortString(rec.text, MAX_MESSAGE_CHARS);
    if (!text) continue;
    out.push({ role: rec.role, text });
  }
  return out;
}

export async function askTradingAssistant(params: {
  message: unknown;
  history?: unknown;
  lang?: unknown;
  snapshot?: unknown;
}): Promise<TradingAssistantResponseDto> {
  const lang = normalizeAssistantLang(params.lang);
  const disclaimer = getAssistantDisclaimer(lang);
  const cleanedMessage = safeShortString(params.message, MAX_MESSAGE_CHARS);

  if (!cleanedMessage) {
    return {
      ok: false,
      status: 'INVALID_INPUT',
      lang,
      reply: '',
      model: ASSISTANT_MODEL,
      disclaimer,
      error: 'EMPTY_MESSAGE',
    };
  }

  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    return {
      ok: false,
      status: 'NOT_CONFIGURED',
      lang,
      reply: '',
      model: ASSISTANT_MODEL,
      disclaimer,
      error: 'GEMINI_API_KEY_NOT_CONFIGURED',
    };
  }

  const cleanHistory = sanitizeHistory(params.history);
  const cleanSnapshot = sanitizeTradingSnapshot(params.snapshot);
  const systemInstruction = buildTradingAssistantSystemInstruction(lang, Boolean(cleanSnapshot));

  const transcriptParts: string[] = [];
  if (cleanSnapshot) {
    transcriptParts.push(`READ_ONLY_XAUUSD_SNAPSHOT:\n${JSON.stringify(cleanSnapshot)}`);
  }
  if (cleanHistory.length > 0) {
    transcriptParts.push(
      `CONVERSATION_HISTORY:\n${cleanHistory
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
        .join('\n')}`,
    );
  }
  transcriptParts.push(`CURRENT_USER_MESSAGE:\n${cleanedMessage}`);

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const call = ai.interactions.create({
      model: ASSISTANT_MODEL,
      system_instruction: systemInstruction,
      input: transcriptParts.join('\n\n'),
      store: false,
    });

    const interaction = await Promise.race([
      call,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('ASSISTANT_TIMEOUT')), REQUEST_TIMEOUT_MS);
      }),
    ]);

    const reply = (interaction.output_text ?? '').trim();
    if (!reply) {
      return {
        ok: false,
        status: 'ERROR',
        lang,
        reply: '',
        model: ASSISTANT_MODEL,
        disclaimer,
        error: 'EMPTY_MODEL_RESPONSE',
      };
    }

    return {
      ok: true,
      status: 'OK',
      lang,
      reply,
      model: ASSISTANT_MODEL,
      disclaimer,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'ASSISTANT_ERROR';
    return {
      ok: false,
      status: 'ERROR',
      lang,
      reply: '',
      model: ASSISTANT_MODEL,
      disclaimer,
      error: msg.slice(0, 180),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
