import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AutoTraderStore,
  isValidHttpsBaseUrl,
  validateRiskSettingsPatch,
} from './autoTraderStore.ts';
import { SecretVault, maskSecretHint } from './secretVault.ts';
import { isPrivateOrBlockedIp, probeHttpsApi, probeVpsTcp } from './connectionProbes.ts';
import { AUTO_TRADER_HONEST_LABELS, DEFAULT_RISK_SETTINGS } from '../../src/autoTrader/types.ts';

function createStore(): AutoTraderStore {
  return new AutoTraderStore({ disableDisk: true });
}

describe('NOVEXIA AUTO TRADER AI — Store & Guardrails', () => {
  it('starts in ADMIN_ONLY, OBSERVATION_SIMULATION, realTradingLocked, with honest pending statuses', () => {
    const store = createStore();
    const ov = store.getOverview();
    assert.equal(ov.accessMode, 'ADMIN_ONLY');
    assert.equal(ov.operatingMode, 'OBSERVATION_SIMULATION');
    assert.equal(ov.realTradingLocked, true);
    assert.equal(ov.botEnabled, false);
    assert.equal(ov.emergencyStop, false);
    assert.equal(ov.statuses.exness, 'WAITING_CONFIG');
    assert.equal(ov.statuses.mt5, 'DISCONNECTED');
    assert.equal(ov.statuses.vps, 'WAITING');
    assert.equal(ov.statuses.autoTrading, 'DISABLED');
    assert.equal(ov.statuses.novexiaAi, 'PREPARING');
    assert.equal(ov.statusLabels.exness, AUTO_TRADER_HONEST_LABELS.exnessWaiting);
    assert.equal(ov.statusLabels.mt5, AUTO_TRADER_HONEST_LABELS.mt5Disconnected);
    assert.equal(ov.statusLabels.vps, AUTO_TRADER_HONEST_LABELS.vpsWaiting);
    assert.equal(ov.statusLabels.autoTrading, AUTO_TRADER_HONEST_LABELS.autoTradingDisabled);
    assert.equal(ov.statusLabels.novexiaAi, AUTO_TRADER_HONEST_LABELS.aiPreparing);
  });

  it('strictly enforces ADMIN_ONLY access while supporting future modes', () => {
    const store = createStore();
    assert.equal(store.canUserAccess('ADMIN', false), true);
    assert.equal(store.canUserAccess('USER', false), false);
    assert.equal(store.canUserAccess('USER', true), false);

    assert.equal(store.updateSettings({ accessMode: 'PREMIUM_ONLY' }, 'admin@test').ok, true);
    assert.equal(store.canUserAccess('USER', false), false);
    assert.equal(store.canUserAccess('USER', true), true);

    assert.equal(store.updateSettings({ accessMode: 'FREE_ACCESS' }, 'admin@test').ok, true);
    assert.equal(store.canUserAccess('USER', false), true);

    // Invalid mode rejected
    const bad = store.updateSettings({ accessMode: 'UNKNOWN' }, 'admin@test');
    assert.equal(bad.ok, false);
  });

  it('hard-blocks martingale, missing SL/TP, and unlimited positions', () => {
    assert.equal(validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, { forbidMartingale: false }).ok, false);
    assert.equal(validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, { martingale: true }).ok, false);
    assert.equal(validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, { doubleLotOnLoss: true }).ok, false);
    assert.equal(validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, { requireStopLoss: false }).ok, false);
    assert.equal(validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, { requireTakeProfit: false }).ok, false);
    assert.equal(validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, { forbidUnlimitedPositions: false }).ok, false);
    assert.equal(validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, { riskPercentPerTrade: 25 }).ok, false);
    assert.equal(validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, { maxSimultaneousPositions: 99 }).ok, false);
    assert.equal(validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, { fixedLotSize: 50 }).ok, false);

    const okRes = validateRiskSettingsPatch(DEFAULT_RISK_SETTINGS, {
      riskPercentPerTrade: 1.5,
      lotMode: 'FIXED',
      fixedLotSize: 0.05,
      maxSimultaneousPositions: 2,
      maxAllowedSpreadPoints: 35,
      maxDailyLossPercent: 4,
      maxTradesPerDay: 5,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.next.riskPercentPerTrade, 1.5);
      assert.equal(okRes.next.requireStopLoss, true);
      assert.equal(okRes.next.requireTakeProfit, true);
      assert.equal(okRes.next.forbidMartingale, true);
      assert.equal(okRes.next.forbidUnlimitedPositions, true);
    }
  });

  it('validates VPS API base URL as HTTPS only and rejects localhost/loopback/HTTP', () => {
    assert.equal(isValidHttpsBaseUrl(''), true);
    assert.equal(isValidHttpsBaseUrl('https://vps.example.com'), true);
    assert.equal(isValidHttpsBaseUrl('http://vps.example.com'), false);
    assert.equal(isValidHttpsBaseUrl('https://localhost:3000'), false);
    assert.equal(isValidHttpsBaseUrl('https://127.0.0.1'), false);
    assert.equal(isValidHttpsBaseUrl('https://0.0.0.0'), false);
    assert.equal(isValidHttpsBaseUrl('not-a-url'), false);
  });

  it('rotates EA Bearer token storing only SHA-256 hash and verifies timing-safely', () => {
    const store = createStore();
    assert.equal(store.verifyEaBearerToken('novexia_ea_000000000000000000000000000000000000000000000000'), false);

    const { token, overview } = store.rotateEaToken('admin@test');
    assert.ok(token.startsWith('novexia_ea_'));
    assert.equal(overview.eaBridge.tokenConfigured, true);
    assert.ok(overview.eaBridge.tokenHint && overview.eaBridge.tokenHint.includes('…'));
    assert.equal(store.verifyEaBearerToken(token), true);
    assert.equal(store.verifyEaBearerToken(`${token.slice(0, -1)}x`), false);
    assert.equal(store.verifyEaBearerToken(''), false);

    // Raw token must never appear in serialized overview
    const serialized = JSON.stringify(overview);
    assert.equal(serialized.includes(token), false);
  });

  it('validates signals strictly and rejects expired, duplicate, invalid SL/TP, spread, and emergency stop', () => {
    const store = createStore();
    const nowIso = new Date().toISOString();

    // Valid BUY
    const valid = store.openSimulatedPosition(
      {
        side: 'BUY',
        entryPrice: 2900,
        stopLoss: 2890,
        takeProfit: 2920,
        lotSize: 0.01,
        spreadPoints: 20,
        idempotencyKey: 'sig-1',
        signalTimestampUtc: nowIso,
      },
      'admin@test',
    );
    assert.equal(valid.ok, true);

    // Duplicate idempotency key rejected
    const dup = store.validateSignalForExecution({
      idempotencyKey: 'sig-1',
      side: 'BUY',
      entryPrice: 2900,
      stopLoss: 2890,
      takeProfit: 2920,
      lotSize: 0.01,
      spreadPoints: 20,
      signalTimestampUtc: nowIso,
    });
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.code, 'DUPLICATE_SIGNAL');

    // Expired signal rejected
    const exp = store.validateSignalForExecution({
      idempotencyKey: 'sig-exp',
      side: 'BUY',
      entryPrice: 2900,
      stopLoss: 2890,
      takeProfit: 2920,
      lotSize: 0.01,
      spreadPoints: 20,
      signalTimestampUtc: new Date(Date.now() - 3600_000).toISOString(),
    });
    assert.equal(exp.ok, false);
    if (!exp.ok) assert.equal(exp.code, 'SIGNAL_EXPIRED');

    // Wrong SL/TP directionality rejected
    const badSl = store.validateSignalForExecution({
      idempotencyKey: 'sig-bad-sl',
      side: 'BUY',
      entryPrice: 2900,
      stopLoss: 2910,
      takeProfit: 2920,
      lotSize: 0.01,
      spreadPoints: 20,
      signalTimestampUtc: nowIso,
    });
    assert.equal(badSl.ok, false);
    if (!badSl.ok) assert.equal(badSl.code, 'INVALID_SL_TP');

    // Spread exceeded rejected
    const badSpread = store.validateSignalForExecution({
      idempotencyKey: 'sig-spread',
      side: 'BUY',
      entryPrice: 2900,
      stopLoss: 2890,
      takeProfit: 2920,
      lotSize: 0.01,
      spreadPoints: 999,
      signalTimestampUtc: nowIso,
    });
    assert.equal(badSpread.ok, false);
    if (!badSpread.ok) assert.equal(badSpread.code, 'SPREAD_EXCEEDED');

    // Emergency stop blocks bot & new signals and sets EMERGENCY_CLOSE_ALL command with executionAllowed: false
    store.triggerEmergencyStop('Test sécurité', 'admin@test');
    const reactivate = store.updateSettings({ botEnabled: true }, 'admin@test');
    assert.equal(reactivate.ok, false);

    const emgGuard = store.validateSignalForExecution({
      idempotencyKey: 'sig-emg',
      side: 'SELL',
      entryPrice: 2900,
      stopLoss: 2910,
      takeProfit: 2880,
      lotSize: 0.01,
      spreadPoints: 10,
      signalTimestampUtc: nowIso,
    });
    assert.equal(emgGuard.ok, false);
    if (!emgGuard.ok) assert.equal(emgGuard.code, 'EMERGENCY_STOP');

    const cmd = store.buildEaCommand();
    assert.equal(cmd.action, 'EMERGENCY_CLOSE_ALL');
    assert.equal(cmd.executionAllowed, false);
  });

  it('computes XAUUSD simulation P&L accurately on close and respects heartbeat honesty', () => {
    const store = createStore();
    const open = store.openSimulatedPosition(
      {
        side: 'BUY',
        entryPrice: 2900,
        stopLoss: 2890,
        takeProfit: 2920,
        lotSize: 0.02,
        spreadPoints: 15,
        idempotencyKey: 'sim-pnl-1',
      },
      'admin@test',
    );
    assert.equal(open.ok, true);
    if (!open.ok) return;

    // 0.02 lot * 100 oz * +10 USD move = +20 USD
    const closed = store.closeSimulatedPosition(open.position.id, 2910, 'admin@test');
    assert.equal(closed.ok, true);
    if (closed.ok) {
      assert.equal(closed.position.status, 'CLOSED');
      assert.equal(closed.position.pnlUsd, 20);
    }

    // Real authenticated heartbeat flips statuses honestly
    const afterHb = store.recordEaHeartbeat({
      eaVersion: '1.0.0',
      symbol: 'XAUUSD',
      timeframe: 'M5',
      account: {
        broker: 'Exness',
        server: 'Exness-MT5Trial',
        accountMode: 'DEMO',
        terminalConnected: true,
        balance: 5000,
        equity: 5000,
        marginFree: 5000,
        currency: 'USD',
        openPositionsCount: 0,
      },
    });
    assert.equal(afterHb.statuses.mt5, 'CONNECTED');
    assert.equal(afterHb.statuses.exness, 'CONNECTED');
    assert.equal(afterHb.statuses.vps, 'ONLINE');

    // Command always keeps executionAllowed === false in V1
    assert.equal(store.buildEaCommand().executionAllowed, false);
  });

  it('enforces max simultaneous positions and max trades per day', () => {
    const store = createStore();
    store.updateSettings(
      { risk: { maxSimultaneousPositions: 1, maxTradesPerDay: 2 } },
      'admin@test',
    );
    const p1 = store.openSimulatedPosition(
      {
        side: 'BUY',
        entryPrice: 2900,
        stopLoss: 2890,
        takeProfit: 2915,
        lotSize: 0.01,
        spreadPoints: 10,
        idempotencyKey: 'cap-1',
      },
      'admin@test',
    );
    assert.equal(p1.ok, true);
    const p2Blocked = store.openSimulatedPosition(
      {
        side: 'BUY',
        entryPrice: 2900,
        stopLoss: 2890,
        takeProfit: 2915,
        lotSize: 0.01,
        spreadPoints: 10,
        idempotencyKey: 'cap-2',
      },
      'admin@test',
    );
    assert.equal(p2Blocked.ok, false);
    if (!p1.ok) return;
    store.closeSimulatedPosition(p1.position.id, 2902, 'admin@test');

    const p2Ok = store.openSimulatedPosition(
      {
        side: 'SELL',
        entryPrice: 2902,
        stopLoss: 2910,
        takeProfit: 2890,
        lotSize: 0.01,
        spreadPoints: 10,
        idempotencyKey: 'cap-2-retry',
      },
      'admin@test',
    );
    assert.equal(p2Ok.ok, true);
    if (p2Ok.ok) store.closeSimulatedPosition(p2Ok.position.id, 2900, 'admin@test');

    const p3DailyCap = store.openSimulatedPosition(
      {
        side: 'BUY',
        entryPrice: 2900,
        stopLoss: 2890,
        takeProfit: 2915,
        lotSize: 0.01,
        spreadPoints: 10,
        idempotencyKey: 'cap-3',
      },
      'admin@test',
    );
    assert.equal(p3DailyCap.ok, false);
  });
});

describe('NOVEXIA VPS & MT5 Configuration — Vault, Honest Defaults & SSRF Guards', () => {
  it('encrypts and decrypts secrets using AES-256-GCM without storing plaintext', () => {
    const vault = new SecretVault({ disableDisk: true, envSecret: 'test-vault-secret-key-123456' });
    const enc = vault.encrypt('SuperSecretWinPass!#42');
    assert.ok(enc.startsWith('v1:'));
    assert.equal(enc.includes('SuperSecretWinPass'), false);
    assert.equal(vault.decrypt(enc), 'SuperSecretWinPass!#42');
    assert.equal(vault.decrypt('corrupted:data'), null);
    assert.equal(maskSecretHint('novexia_secret_key_9876'), 'nov••••••••876');
    assert.equal(maskSecretHint('abc'), '••••••');
  });

  it('starts with exact honest pending statuses and never invents IPs or keys', () => {
    const store = createStore();
    const cfg = store.getVpsConfigDto();
    assert.equal(cfg.accessMode, 'ADMIN_ONLY');
    assert.equal(cfg.vps.vpsStatus, 'EN ATTENTE');
    assert.equal(cfg.vps.ipAddress, '');
    assert.equal(cfg.vps.windowsPasswordConfigured, false);
    assert.equal(cfg.mt5.broker, 'Exness');
    assert.equal(cfg.mt5.connectionStatusLabel, 'NON CONNECTÉ');
    assert.equal(cfg.mt5.symbol, 'XAUUSD');
    assert.equal(cfg.mt5.timeframe, 'M5');
    assert.equal(cfg.api.connectionStatusLabel, 'EN ATTENTE DE CONFIGURATION');
    assert.equal(cfg.api.protectedApiKeyConfigured, false);
    assert.equal(cfg.robot.eaFileName, 'NOVEXIA_AUTO_TRADER.mq5');
    assert.equal(cfg.robot.eaStatusLabel, 'PRÉPARATION');
    assert.equal(cfg.robot.mode, 'SIMULATION');
    assert.equal(cfg.robot.enabled, false);
    assert.equal(cfg.robot.realTradingLocked, true);
  });

  it('masks Windows password & API key, blocks secret leakage in DTO/logs, and enforces critical confirmation', () => {
    const store = createStore();
    const saved = store.updateVpsConfig(
      {
        vps: {
          providerName: 'Contabo',
          ipAddress: '203.0.113.10',
          connectionPort: 3389,
          windowsUsername: 'Administrator',
          windowsPassword: 'UltraSecretPassword!99',
        },
        api: {
          serverBaseUrl: 'https://api.example.com',
          protectedApiKey: 'nov_live_secret_token_xyz123',
        },
      },
      'admin@test',
    );
    assert.equal(saved.ok, true);
    if (!saved.ok) return;

    const serialized = JSON.stringify(saved.config);
    assert.equal(serialized.includes('UltraSecretPassword'), false);
    assert.equal(serialized.includes('nov_live_secret_token_xyz123'), false);
    assert.equal(saved.config.vps.windowsPasswordConfigured, true);
    assert.equal(saved.config.api.protectedApiKeyConfigured, true);
    assert.equal(store.getDecryptedApiKey(), 'nov_live_secret_token_xyz123');

    // Critical change rejected without explicit confirmation
    const unconfirmed = store.updateVpsConfig(
      { mt5: { accountMode: 'REAL' } },
      'admin@test',
    );
    assert.equal(unconfirmed.ok, false);

    // Allowed with confirmCritical: true, yet realTradingLocked remains true
    const confirmed = store.updateVpsConfig(
      { mt5: { accountMode: 'REAL' }, confirmCritical: true },
      'admin@test',
    );
    assert.equal(confirmed.ok, true);
    if (confirmed.ok) {
      assert.equal(confirmed.config.mt5.accountMode, 'REAL');
      assert.equal(confirmed.config.robot.realTradingLocked, true);
    }

    // Cannot fake CONNECTÉ without IP
    const emptyStore = createStore();
    const fakeConn = emptyStore.updateVpsConfig(
      { vps: { vpsStatus: 'CONNECTÉ' } },
      'admin@test',
    );
    assert.equal(fakeConn.ok, false);

    // Stop robot disables and triggers safety stop
    const stopped = store.stopRobotImmediately('admin@test');
    assert.equal(stopped.robot.enabled, false);
    assert.equal(stopped.robot.eaStatusLabel, 'ARRÊTÉ');
  });

  it('blocks private/loopback/metadata IPs and never fakes VPS or API probe success', async () => {
    assert.equal(isPrivateOrBlockedIp('127.0.0.1'), true);
    assert.equal(isPrivateOrBlockedIp('10.0.0.5'), true);
    assert.equal(isPrivateOrBlockedIp('169.254.169.254'), true);
    assert.equal(isPrivateOrBlockedIp('192.168.1.1'), true);
    assert.equal(isPrivateOrBlockedIp('::1'), true);
    assert.equal(isPrivateOrBlockedIp('8.8.8.8'), false);

    const emptyVps = await probeVpsTcp('', 3389);
    assert.equal(emptyVps.ok, false);
    assert.equal(emptyVps.statusLabel, 'EN ATTENTE');

    const localVps = await probeVpsTcp('127.0.0.1', 3389);
    assert.equal(localVps.ok, false);

    const emptyApi = await probeHttpsApi('', null);
    assert.equal(emptyApi.ok, false);
    assert.equal(emptyApi.statusLabel, 'EN ATTENTE DE CONFIGURATION');

    const httpApi = await probeHttpsApi('http://example.com', null);
    assert.equal(httpApi.ok, false);

    const ssrfApi = await probeHttpsApi('https://127.0.0.1/health', null);
    assert.equal(ssrfApi.ok, false);

    // MT5 heartbeat check honestly reports NON CONNECTÉ when no EA heartbeat received
    const store = createStore();
    const mt5 = store.checkMt5HeartbeatStatus();
    assert.equal(mt5.ok, false);
    assert.equal(mt5.statusLabel, 'NON CONNECTÉ');
  });
});

