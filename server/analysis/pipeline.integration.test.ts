import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServerConfig } from '../config.ts';
import { MarketDataRegistry } from '../market/providerRegistry.ts';
import { EconomicNewsService } from '../news/newsService.ts';
import { runFullXauusdAnalysis } from './orchestrator.ts';
import { analysisJournal } from '../history/journal.ts';

test('end-to-end analysis pipeline runs cleanly in unconfigured state and records immutable snapshot', async () => {
  const config = loadServerConfig();
  // Ensure deterministic unconfigured test regardless of host env
  const isolatedConfig = {
    ...config,
    twelveDataApiKey: '',
    goldApiKey: '',
    alphaVantageApiKey: '',
    fredApiKey: '',
    finnhubApiKey: '',
    newsApiKey: '',
    enableWs: false,
  };
  const registry = new MarketDataRegistry(isolatedConfig);
  const newsService = new EconomicNewsService(isolatedConfig);

  try {
    const result = await runFullXauusdAnalysis({
      registry,
      newsService,
      timeframe: 'M15',
      includeAi: false,
    });

    assert.equal(result.market_symbol, 'XAUUSD');
    assert.equal(result.data_status, 'DATA FEED NOT CONFIGURED');
    assert.equal(result.direction, 'NO TRADE');
    assert.equal(result.entry_zone, null);
    assert.equal(result.stop_loss, null);
    assert.equal(result.take_profit_1, null);
    assert.equal(result.coherence_check.passed, true);
    assert.equal(result.immutable, true);

    const saved = analysisJournal.listSnapshots(5);
    assert.ok(saved.length >= 1);
    assert.equal(Object.isFrozen(saved[0]), true);
  } finally {
    registry.dispose();
  }
});
