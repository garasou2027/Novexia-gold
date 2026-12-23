import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MultiMarketRegistry } from './registry.ts';
import type { MarketInstrumentDto, MarketProviderHealthDto } from '../../src/markets/types.ts';

function mkInst(overrides: Partial<MarketInstrumentDto>): MarketInstrumentDto {
  return {
    symbol: 'TEST',
    providerSymbol: 'TEST',
    displayName: 'Test Asset',
    category: 'CRYPTO',
    provider: 'binance',
    baseAsset: 'TEST',
    quoteAsset: 'USDT',
    decimals: 2,
    available: true,
    price: 100,
    changePercent24h: 1.5,
    volume24h: 100000,
    supportedTimeframes: ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'],
    dataTimestampUtc: new Date().toISOString(),
    delayed: false,
    ...overrides,
  };
}

function mkHealth(overrides: Partial<MarketProviderHealthDto>): MarketProviderHealthDto {
  return {
    id: 'binance',
    name: 'Binance',
    categories: ['CRYPTO'],
    status: 'ONLINE',
    availableCount: 1,
    latencyMs: 42,
    lastCheckedUtc: new Date().toISOString(),
    supportedTimeframes: ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'],
    note: 'ok',
    error: null,
    ...overrides,
  };
}

test('MultiMarketRegistry isolates failed providers and never exposes unavailable instruments', async () => {
  const reg = new MultiMarketRegistry(
    { twelveDataApiKey: 'test-key' },
    {
      loadBinance: async () => ({
        instruments: [],
        health: mkHealth({ id: 'binance', status: 'OFFLINE', availableCount: 0, error: 'timeout' }),
      }),
      loadTwelveData: async () => ({
        instruments: [
          mkInst({ symbol: 'XAUUSD', provider: 'twelvedata', category: 'METALS', available: true, price: 3200 }),
          mkInst({ symbol: 'EURUSD', provider: 'twelvedata', category: 'FOREX', available: true, price: 1.07 }),
          mkInst({ symbol: 'DEADPAIR', provider: 'twelvedata', category: 'OTHER', available: false, price: null }),
        ],
        health: mkHealth({ id: 'twelvedata', categories: ['FOREX', 'METALS', 'OTHER'], availableCount: 2 }),
      }),
      loadFrankfurter: async () => ({
        instruments: [],
        health: mkHealth({ id: 'frankfurter', status: 'OFFLINE', availableCount: 0 }),
      }),
    },
  );

  const cat = await reg.getCatalog(true);
  assert.equal(cat.totalAvailable, 2);
  assert.equal(cat.countsByCategory.CRYPTO, 0);
  assert.equal(cat.countsByCategory.METALS, 1);
  assert.equal(cat.countsByCategory.FOREX, 1);
  assert.equal(cat.instruments.some((i) => i.symbol === 'DEADPAIR'), false);
  assert.equal(cat.providers.find((p) => p.id === 'binance')?.status, 'OFFLINE');
  assert.equal(cat.providers.find((p) => p.id === 'twelvedata')?.status, 'ONLINE');

  // Analyzing an unavailable instrument returns PROVIDER_ERROR with null price (zero fake data)
  const missingAnalysis = await reg.analyze('BTCUSDT', 'H1');
  assert.equal(missingAnalysis.ok, false);
  assert.equal(missingAnalysis.status, 'PROVIDER_ERROR');
  assert.equal(missingAnalysis.currentPrice, null);
  assert.equal(missingAnalysis.stance, 'NEUTRAL');
});

test('MultiMarketRegistry falls back to ECB D1 FX when Twelve Data is unconfigured and rejects intraday M5', async () => {
  const reg = new MultiMarketRegistry(
    { twelveDataApiKey: '' },
    {
      loadBinance: async () => ({
        instruments: [mkInst({ symbol: 'BTCUSDT', category: 'CRYPTO', provider: 'binance' })],
        health: mkHealth({ id: 'binance', availableCount: 1 }),
      }),
      loadTwelveData: async () => ({
        instruments: [],
        health: mkHealth({ id: 'twelvedata', status: 'UNCONFIGURED', availableCount: 0 }),
      }),
      loadFrankfurter: async () => ({
        instruments: [
          mkInst({
            symbol: 'EURUSD',
            providerSymbol: 'EUR-USD',
            category: 'FOREX',
            provider: 'frankfurter',
            supportedTimeframes: ['D1'],
            delayed: true,
          }),
        ],
        health: mkHealth({ id: 'frankfurter', status: 'DEGRADED', supportedTimeframes: ['D1'], availableCount: 1 }),
      }),
      fetchFrankfurterCandles: async () => [],
    },
  );

  const cat = await reg.getCatalog(true);
  assert.equal(cat.countsByCategory.CRYPTO, 1);
  assert.equal(cat.countsByCategory.FOREX, 1);
  assert.equal(cat.providers.some((p) => p.id === 'frankfurter'), true);

  await assert.rejects(() => reg.getCandles('EURUSD', 'M5'), /non disponible|M5/i);
});
