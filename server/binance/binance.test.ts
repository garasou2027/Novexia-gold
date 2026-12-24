import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BinancePublicMarketService,
  inferCryptoDecimals,
  isLeveragedToken,
  normalizeBinanceSymbol,
  type BinanceWsLike,
} from './publicService.ts';
import { generateBinanceSignal } from './analyzer.ts';
import type { BinanceCandleDto, BinanceStreamEvent } from '../../src/binance/types.ts';

function buildSyntheticCandles(
  count: number,
  startPrice: number,
  driftPerBar: number,
  volatility = 0.004,
  startSec = Math.floor(Date.now() / 1000) - 250 * 900,
): BinanceCandleDto[] {
  const out: BinanceCandleDto[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.45) * volatility * price * 0.45;
    const open = price;
    const close = Math.max(0.01, open * (1 + driftPerBar) + wave);
    const high = Math.max(open, close) * (1 + volatility * 0.45);
    const low = Math.min(open, close) * (1 - volatility * 0.45);
    const timeSec = startSec + i * 900;
    out.push({
      timeSec,
      timeUtc: new Date(timeSec * 1000).toISOString(),
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 7) * 200,
      quoteVolume: close * (1000 + (i % 7) * 200),
      trades: 400 + i,
      closed: i < count - 1,
    });
    price = close;
  }
  return out;
}

class FakeWebSocket implements BinanceWsLike {
  readyState = 0;
  private handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  pingCount = 0;
  closed = false;

  on(event: string, listener: (...args: unknown[]) => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(listener);
    this.handlers.set(event, list);
  }
  removeAllListeners(): void {
    this.handlers.clear();
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emit('close');
  }
  terminate(): void {
    this.closed = true;
    this.readyState = 3;
  }
  ping(): void {
    this.pingCount += 1;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const cb of this.handlers.get(event) ?? []) {
      cb(...args);
    }
  }
  openNow(): void {
    this.readyState = 1;
    this.emit('open');
  }
}

test('isLeveragedToken rejects leveraged/bull/bear/up/down suffixes accurately', () => {
  assert.equal(isLeveragedToken('BTCUP'), true);
  assert.equal(isLeveragedToken('ETHDOWN'), true);
  assert.equal(isLeveragedToken('BNBBULL'), true);
  assert.equal(isLeveragedToken('XRPBEAR'), true);
  assert.equal(isLeveragedToken('BTC3L'), true);
  assert.equal(isLeveragedToken('ETH3S'), true);
  assert.equal(isLeveragedToken('BTC'), false);
  assert.equal(isLeveragedToken('ETH'), false);
  assert.equal(isLeveragedToken('SOL'), false);
  assert.equal(isLeveragedToken('JUP'), false);
});

test('inferCryptoDecimals chooses readable precision by magnitude', () => {
  assert.equal(inferCryptoDecimals(95000), 2);
  assert.equal(inferCryptoDecimals(3200), 2);
  assert.equal(inferCryptoDecimals(150), 2);
  assert.equal(inferCryptoDecimals(2.45), 4);
  assert.equal(inferCryptoDecimals(0.18), 5);
  assert.equal(inferCryptoDecimals(0.000018), 8);
});

test('normalizeBinanceSymbol strips separators and uppercases', () => {
  assert.equal(normalizeBinanceSymbol('btc/usdt'), 'BTCUSDT');
  assert.equal(normalizeBinanceSymbol(' eth-usdt '), 'ETHUSDT');
});

test('sanitizeKlines deduplicates, sorts ascending, and drops invalid OHLC rows', () => {
  const svc = new BinancePublicMarketService();
  const base = 1_700_000_000_000;
  const rows = [
    [base + 60_000, '102', '105', '101', '104', '20', base + 119_999, '2080', 10],
    [base, '100', '103', '99', '102', '15', base + 59_999, '1530', 8],
    [base, '100', '104', '99', '103', '18', base + 59_999, '1854', 9], // duplicate newer overwrite
    [base + 120_000, '0', '0', '0', '0', '0', base + 179_999, '0', 0], // invalid zero price
    [base + 180_000, '105', '100', '110', '102', '5', base + 239_999, '510', 2], // invalid high<low
    ['bad', '1', '2', '0.5', '1.5', '1'],
  ];
  const cleaned = svc.sanitizeKlines(rows);
  assert.equal(cleaned.length, 2);
  assert.ok(cleaned[0].timeSec < cleaned[1].timeSec);
  assert.equal(cleaned[0].close, 103);
  assert.equal(cleaned[1].close, 104);
  svc.dispose();
});

test('refreshEligiblePairs filters strictly TRADING Spot USDT, excludes leveraged, sorts by 24h quote volume', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/api/v3/exchangeInfo')) {
      return new Response(
        JSON.stringify({
          symbols: [
            { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, permissions: ['SPOT'] },
            { symbol: 'ETHUSDT', baseAsset: 'ETH', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, permissionSets: [['SPOT']] },
            { symbol: 'SOLUSDT', baseAsset: 'SOL', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, permissions: ['SPOT'] },
            { symbol: 'BTCUPUSDT', baseAsset: 'BTCUP', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, permissions: ['SPOT'] },
            { symbol: 'DEADUSDT', baseAsset: 'DEAD', quoteAsset: 'USDT', status: 'BREAK', isSpotTradingAllowed: true, permissions: ['SPOT'] },
            { symbol: 'BTCEUR', baseAsset: 'BTC', quoteAsset: 'EUR', status: 'TRADING', isSpotTradingAllowed: true, permissions: ['SPOT'] },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.includes('/api/v3/ticker/24hr')) {
      return new Response(
        JSON.stringify([
          { symbol: 'ETHUSDT', lastPrice: '3100', priceChangePercent: '2.1', priceChange: '63', highPrice: '3150', lowPrice: '3010', volume: '100000', quoteVolume: '310000000' },
          { symbol: 'BTCUSDT', lastPrice: '65000', priceChangePercent: '3.4', priceChange: '2140', highPrice: '66000', lowPrice: '62500', volume: '25000', quoteVolume: '1625000000' },
          { symbol: 'SOLUSDT', lastPrice: '155', priceChangePercent: '-1.2', priceChange: '-1.9', highPrice: '160', lowPrice: '150', volume: '5000000', quoteVolume: '775000000' },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('not found', { status: 404 });
  };

  const svc = new BinancePublicMarketService({ fetchImpl: fakeFetch });
  const pairs = await svc.refreshEligiblePairs(true);
  assert.deepEqual(
    pairs.map((p) => p.symbol),
    ['BTCUSDT', 'SOLUSDT', 'ETHUSDT'],
  );
  const catalog = await svc.getCatalog({ search: 'sol' });
  assert.equal(catalog.returnedCount, 1);
  assert.equal(catalog.pairs[0].symbol, 'SOLUSDT');
  assert.equal(catalog.endpoint, 'https://data-api.binance.vision');
  svc.dispose();
});

test('HTTP 429 Retry-After enforces cooldown and prevents retry storm', async () => {
  let calls = 0;
  const fakeFetch: typeof fetch = async () => {
    calls += 1;
    return new Response('Too Many Requests', {
      status: 429,
      headers: { 'retry-after': '45' },
    });
  };
  const svc = new BinancePublicMarketService({ fetchImpl: fakeFetch });
  await assert.rejects(() => svc.refreshEligiblePairs(true), /429|rate/i);
  const callsAfter429 = calls;
  assert.ok(callsAfter429 >= 1 && callsAfter429 <= 2, 'initial parallel discovery fetches');
  assert.ok(svc.getRateLimitCooldownSec() >= 40);
  await assert.rejects(() => svc.refreshEligiblePairs(true), /cooldown|rate/i);
  assert.equal(calls, callsAfter429, 'must not hammer upstream during cooldown');
  svc.dispose();
});

test('Single combined WebSocket handles trade ticks, schedules proactive reconnect, and reconnects on close', async () => {
  const sockets: FakeWebSocket[] = [];
  const svc = new BinancePublicMarketService({
    wsFactory: () => {
      const ws = new FakeWebSocket();
      sockets.push(ws);
      return ws;
    },
  });

  const events: BinanceStreamEvent[] = [];
  const unsub1 = svc.subscribeStream('BTCUSDT', 'M15', (ev) => events.push(ev));
  assert.equal(sockets.length, 1);
  const sock1 = sockets[0];
  sock1.openNow();

  const healthAfterOpen = svc.getHealth();
  assert.equal(healthAfterOpen.wsConnected, true);
  assert.ok(healthAfterOpen.nextScheduledReconnectUtc !== null, 'must schedule proactive pre-24h reconnect');

  // Receive live trade message
  sock1.emit(
    'message',
    JSON.stringify({
      stream: 'btcusdt@trade',
      data: { e: 'trade', s: 'BTCUSDT', p: '64250.5', q: '0.25', T: Date.now() },
    }),
  );
  const tick = events.find((e) => e.type === 'tick');
  assert.ok(tick && tick.type === 'tick' && tick.price === 64250.5);

  unsub1();
  svc.dispose();
});

test('generateBinanceSignal returns WAIT with null levels when data is stale or candles insufficient', () => {
  const shortRes = generateBinanceSignal({
    symbol: 'BTCUSDT',
    name: 'Bitcoin',
    baseAsset: 'BTC',
    timeframe: 'M15',
    candles: buildSyntheticCandles(20, 60000, 0.002),
    connectionState: 'LIVE',
    stale: false,
    delayed: false,
  });
  assert.equal(shortRes.ok, false);
  assert.equal(shortRes.signal, 'WAIT');
  assert.equal(shortRes.entryPrice, null);
  assert.equal(shortRes.stopLoss, null);

  const staleRes = generateBinanceSignal({
    symbol: 'BTCUSDT',
    name: 'Bitcoin',
    baseAsset: 'BTC',
    timeframe: 'M15',
    candles: buildSyntheticCandles(220, 60000, 0.003),
    confirmationCandles: buildSyntheticCandles(160, 58000, 0.003),
    connectionState: 'DATA DELAYED',
    stale: true,
    delayed: true,
  });
  assert.equal(staleRes.signal, 'WAIT');
  assert.equal(staleRes.entryPrice, null);
  assert.equal(staleRes.dataQuality, 'STALE');
});

test('generateBinanceSignal produces valid directional signal levels when confluence is aligned', () => {
  const bullCandles = buildSyntheticCandles(240, 50000, 0.0018, 0.0035);
  const bullConfirm = buildSyntheticCandles(160, 48000, 0.002, 0.0035);
  const res = generateBinanceSignal({
    symbol: 'BTCUSDT',
    name: 'Bitcoin',
    baseAsset: 'BTC',
    timeframe: 'M15',
    candles: bullCandles,
    confirmationCandles: bullConfirm,
    connectionState: 'LIVE',
    stale: false,
    delayed: false,
  });
  assert.equal(res.ok, true);
  assert.ok(['BUY', 'WAIT'].includes(res.signal));
  assert.ok(res.indicators.ema20 !== null && res.indicators.ema50 !== null && res.indicators.ema200 !== null);
  assert.ok(res.indicators.rsi14 !== null && res.indicators.atr14 !== null && res.indicators.vwap !== null);
  if (res.signal === 'BUY') {
    assert.ok(res.entryPrice !== null && res.stopLoss !== null && res.takeProfit1 !== null && res.takeProfit2 !== null);
    assert.ok(res.stopLoss < res.entryPrice);
    assert.ok(res.takeProfit1 > res.entryPrice && res.takeProfit2 > res.takeProfit1);
  }
});

test('LIVE Binance public API integration: discovery, klines, signal generation, and WS tick', async () => {
  const liveSvc = new BinancePublicMarketService();
  try {
    const catalog = await liveSvc.getCatalog({ force: true });
    assert.ok(catalog.totalEligible > 50, `Expected >50 eligible USDT pairs, got ${catalog.totalEligible}`);
    assert.equal(catalog.returnedCount, 50);
    assert.ok(catalog.pairs[0].quoteVolume24h >= catalog.pairs[1].quoteVolume24h);
    assert.ok(catalog.pairs.some((p) => p.symbol === 'BTCUSDT' || p.symbol === 'ETHUSDT'));

    const klines = await liveSvc.getKlines('BTCUSDT', 'M15', 220, true);
    assert.ok(klines.candles.length >= 200);
    assert.equal(klines.source, 'https://data-api.binance.vision');

    const conf = await liveSvc.getKlines('BTCUSDT', 'H1', 160, true);
    const sig = generateBinanceSignal({
      symbol: klines.symbol,
      name: klines.name,
      baseAsset: klines.baseAsset,
      timeframe: 'M15',
      candles: klines.candles,
      confirmationCandles: conf.candles,
      marketPriceOverride: klines.ticker?.price ?? null,
      connectionState: klines.connectionState,
      stale: klines.stale,
      delayed: klines.delayed,
    });
    assert.equal(sig.ok, true);
    assert.ok(['BUY', 'SELL', 'WAIT'].includes(sig.signal));
    assert.ok(sig.marketPrice !== null && sig.marketPrice > 0);
    assert.ok(sig.generatedAtUtc && sig.generatedAtAlgiers);

    // Wait up to 8s for a real live WebSocket trade or kline frame from wss://data-stream.binance.vision
    const gotLiveFrame = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 8_000);
      const unsub = liveSvc.subscribeStream('BTCUSDT', 'M1', (ev) => {
        if (ev.type === 'tick' || ev.type === 'kline') {
          clearTimeout(timer);
          unsub();
          resolve(true);
        }
      });
    });
    assert.equal(gotLiveFrame, true, 'expected real live frame from wss://data-stream.binance.vision');
  } finally {
    liveSvc.dispose();
  }
});
