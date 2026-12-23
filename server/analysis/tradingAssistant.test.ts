import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SUPPORTED_ASSISTANT_LANGS,
  askTradingAssistant,
  buildTradingAssistantSystemInstruction,
  isSupportedAssistantLang,
  normalizeAssistantLang,
  sanitizeTradingSnapshot,
} from './tradingAssistant.ts';

describe('24/7 Trading-Only AI Assistant (7 Languages)', () => {
  it('supports all 7 requested languages and defaults safely', () => {
    assert.deepEqual([...SUPPORTED_ASSISTANT_LANGS], ['fr', 'en', 'ar', 'es', 'de', 'ru', 'zh']);
    for (const lang of SUPPORTED_ASSISTANT_LANGS) {
      assert.equal(isSupportedAssistantLang(lang), true);
      const prompt = buildTradingAssistantSystemInstruction(lang, false);
      assert.match(prompt, /STRICT LANGUAGE RULE/i);
      assert.match(prompt, /STRICT DOMAIN RULE/i);
      assert.match(prompt, /OFF-TOPIC REFUSAL RULE/i);
      assert.match(prompt, /Never invent live market prices/i);
    }
    assert.equal(isSupportedAssistantLang('jp'), false);
    assert.equal(normalizeAssistantLang('unknown'), 'fr');
  });

  it('sanitizes snapshot to strictly read-only XAUUSD metrics with zero PII', () => {
    const clean = sanitizeTradingSnapshot({
      symbol: 'EURUSD', // forced to XAUUSD
      timeframe: 'M15',
      price: 2654.25,
      direction: 'BUY',
      email: 'secret@example.com',
      txId: 'deadbeef',
      password: '123',
      stopLoss: 2645,
      tp1: 2665,
    } as Record<string, unknown>);

    assert.ok(clean);
    assert.equal(clean.symbol, 'XAUUSD');
    assert.equal(clean.price, 2654.25);
    assert.equal(clean.direction, 'BUY');
    assert.equal('email' in clean, false);
    assert.equal('txId' in clean, false);
    assert.equal('password' in clean, false);
  });

  it('rejects empty messages and reports NOT_CONFIGURED honestly when GEMINI_API_KEY is absent', async () => {
    const empty = await askTradingAssistant({ message: '   ', lang: 'en' });
    assert.equal(empty.ok, false);
    assert.equal(empty.status, 'INVALID_INPUT');

    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const noKey = await askTradingAssistant({ message: 'Explain RSI divergence on XAUUSD', lang: 'ar' });
      assert.equal(noKey.ok, false);
      assert.equal(noKey.status, 'NOT_CONFIGURED');
      assert.equal(noKey.lang, 'ar');
      assert.equal(noKey.reply, '');
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });
});
