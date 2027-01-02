import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WorkspaceError, WorkspaceStore } from './workspaceStore.ts';

function createTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novexia-ws-test-'));
  return {
    store: new WorkspaceStore(path.join(dir, 'ws.json')),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

describe('WorkspaceStore security & ownership isolation', () => {
  it('blocks cross-user read, update, and delete across accounts, plans, history, and reports', () => {
    const { store, cleanup } = createTempStore();
    try {
      const aliceAcc = store.createAccount('alice', {
        label: 'Alice Gold',
        brokerName: 'DemoBroker',
        marketType: 'FOREX_GOLD',
        accountType: 'DEMO',
        baseCurrency: 'USD',
        startingBalance: 10000,
        leverage: 100,
        riskLimitPct: 1,
      });
      const alicePlan = store.createPlan('alice', {
        accountId: aliceAcc.id,
        symbol: 'XAUUSD',
        direction: 'BUY',
        timeframe: 'H1',
        entryPrice: 2650,
        stopLoss: 2640,
        takeProfit1: 2670,
        riskPct: 1,
        rrRatio: 2,
      });
      const aliceTrade = store.createTrade('alice', {
        accountId: aliceAcc.id,
        planId: alicePlan.id,
        symbol: 'XAUUSD',
        direction: 'BUY',
        entryPrice: 2650,
        exitPrice: 2670,
        positionSize: 1,
        pnlAmount: 200,
        pnlPct: 2,
        result: 'WIN',
      });
      const aliceReport = store.generateRiskReport('alice', {
        accountId: aliceAcc.id,
        periodLabel: 'Q1',
      });

      // Bob cannot read, update, or delete Alice's resources
      assert.throws(() => store.getAccount('bob', aliceAcc.id), (err: unknown) => err instanceof WorkspaceError && err.status === 403);
      assert.throws(() => store.updateAccount('bob', aliceAcc.id, { label: 'Hacked' }), (err: unknown) => err instanceof WorkspaceError && err.status === 403);
      assert.throws(() => store.deleteAccount('bob', aliceAcc.id), (err: unknown) => err instanceof WorkspaceError && err.status === 403);

      assert.throws(() => store.getPlan('bob', alicePlan.id), (err: unknown) => err instanceof WorkspaceError && err.status === 403);
      assert.throws(() => store.updatePlan('bob', alicePlan.id, { status: 'CANCELLED' }), (err: unknown) => err instanceof WorkspaceError && err.status === 403);
      assert.throws(() => store.deletePlan('bob', alicePlan.id), (err: unknown) => err instanceof WorkspaceError && err.status === 403);

      // Bob cannot attach a trade plan or trade to Alice's trading account
      assert.throws(
        () =>
          store.createPlan('bob', {
            accountId: aliceAcc.id,
            symbol: 'XAUUSD',
            direction: 'SELL',
            timeframe: 'M15',
            entryPrice: 2650,
            stopLoss: 2660,
            takeProfit1: 2630,
            riskPct: 1,
            rrRatio: 2,
          }),
        (err: unknown) => err instanceof WorkspaceError && err.status === 403,
      );

      assert.throws(() => store.getTrade('bob', aliceTrade.id), (err: unknown) => err instanceof WorkspaceError && err.status === 403);
      assert.throws(() => store.deleteTrade('bob', aliceTrade.id), (err: unknown) => err instanceof WorkspaceError && err.status === 403);

      assert.throws(() => store.getReport('bob', aliceReport.id), (err: unknown) => err instanceof WorkspaceError && err.status === 403);
      assert.throws(() => store.deleteReport('bob', aliceReport.id), (err: unknown) => err instanceof WorkspaceError && err.status === 403);

      // Bob's listings and export are completely empty
      assert.equal(store.listAccounts('bob').length, 0);
      assert.equal(store.listPlans('bob').length, 0);
      assert.equal(store.listTrades('bob').length, 0);
      assert.equal(store.listReports('bob').length, 0);
      const bobExport = store.exportUserWorkspace('bob');
      assert.equal(bobExport.tradingAccounts.length, 0);
      assert.equal(bobExport.tradePlans.length, 0);
    } finally {
      cleanup();
    }
  });

  it('rejects provider API secrets and broker credentials on every write', () => {
    const { store, cleanup } = createTempStore();
    try {
      for (const secretKey of ['apiKey', 'apiSecret', 'brokerPassword', 'seedPhrase', 'privateKey', 'credentials']) {
        assert.throws(
          () =>
            store.createAccount('alice', {
              label: 'Test',
              brokerName: 'BrokerX',
              marketType: 'CRYPTO',
              accountType: 'DEMO',
              baseCurrency: 'USDT',
              startingBalance: 5000,
              leverage: 5,
              riskLimitPct: 1,
              [secretKey]: 'super-secret-value',
            }),
          (err: unknown) => err instanceof WorkspaceError && err.code === 'SECRET_FIELD_FORBIDDEN',
        );
      }
      assert.throws(
        () => store.saveSettings('alice', { apiSecret: 'abc' }),
        (err: unknown) => err instanceof WorkspaceError && err.code === 'SECRET_FIELD_FORBIDDEN',
      );
    } finally {
      cleanup();
    }
  });

  it('isolates export and deletion strictly to the authenticated owner', () => {
    const { store, cleanup } = createTempStore();
    try {
      const a1 = store.createAccount('alice', {
        label: 'A1',
        brokerName: 'BrokerA',
        marketType: 'FOREX_GOLD',
        accountType: 'PAPER',
        baseCurrency: 'USD',
        startingBalance: 1000,
        leverage: 10,
        riskLimitPct: 1,
      });
      store.createAccount('bob', {
        label: 'B1',
        brokerName: 'BrokerB',
        marketType: 'CRYPTO',
        accountType: 'PAPER',
        baseCurrency: 'USDT',
        startingBalance: 2000,
        leverage: 5,
        riskLimitPct: 1,
      });
      store.createTrade('alice', {
        accountId: a1.id,
        symbol: 'XAUUSD',
        direction: 'BUY',
        entryPrice: 2600,
        exitPrice: 2610,
        positionSize: 1,
        pnlAmount: 100,
        pnlPct: 1,
        result: 'WIN',
      });
      const rpt = store.generateRiskReport('alice', { accountId: a1.id, periodLabel: 'Test' });
      assert.equal(rpt.winRatePct, 100);

      const del = store.deleteUserWorkspace('alice');
      assert.ok(del.deletedCount >= 3);
      assert.equal(store.listAccounts('alice').length, 0);
      assert.equal(store.listAccounts('bob').length, 1);
      assert.equal(store.listAccounts('bob')[0].label, 'B1');
    } finally {
      cleanup();
    }
  });
});
