import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NOVEXIA_DISABLE_DISK_STORE = '1';

import { BtcMiningStore } from './btcMiningStore.ts';
import { BtcEarnStore } from '../btcEarn/btcEarnStore.ts';
import {
  FREE_PUBLIC_POOLS,
  formatHashrateHps,
  getFreePoolById,
  parseCkPoolStatus,
} from './freePoolService.ts';

const VALID_MAINNET_LEGACY = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
const VALID_MAINNET_P2SH = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy';
const VALID_MAINNET_BECH32 = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const VALID_MAINNET_TAPROOT = 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297';

const TESTNET_ADDRS = [
  'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
  'mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn',
  'n2eMqTT929pb1RDNuqEnxdaLau1rxy3efi',
  '2MzQwSSnBHWHqSAqtTVQ6v47XtaisrJa1Vc',
  'bcrt1q00000000000000000000000000000000000000',
];

test('BtcMiningStore rejects Testnet/Regtest and invalid addresses', () => {
  const store = new BtcMiningStore();
  for (const addr of TESTNET_ADDRS) {
    const res = store.setAdminPayoutAddress(addr, 'admin-1');
    assert.equal(res.ok, false, `Should reject testnet/regtest: ${addr}`);
    assert.match(res.error ?? '', /Testnet|Regtest/i);
  }
  const bad = store.setAdminPayoutAddress('not-a-btc-address', 'admin-1');
  assert.equal(bad.ok, false);
});

test('BtcMiningStore accepts valid Mainnet addresses and supports update/delete', () => {
  const store = new BtcMiningStore();
  for (const addr of [
    VALID_MAINNET_LEGACY,
    VALID_MAINNET_P2SH,
    VALID_MAINNET_BECH32,
    VALID_MAINNET_TAPROOT,
  ]) {
    const res = store.setAdminPayoutAddress(addr, 'admin-1');
    assert.equal(res.ok, true, `Should accept valid mainnet address: ${addr}`);
    assert.equal(res.config?.adminPayoutAddress, addr);
    assert.ok(res.config?.adminPayoutVerifiedAtUtc);
  }
  const deleted = store.deleteAdminPayoutAddress('admin-1');
  assert.equal(deleted.adminPayoutAddress, null);
  assert.equal(deleted.adminPayoutVerifiedAtUtc, null);
});

test('BtcMiningStore getClientView strips adminPayoutAddress, miner IPs, and error logs', () => {
  const store = new BtcMiningStore();
  store.setAdminPayoutAddress(VALID_MAINNET_BECH32, 'admin-1');
  store.addMiner(
    {
      minerName: 'Antminer S21',
      minerModel: 'S21 200TH',
      minerIpAddress: '192.168.1.55',
      hashrateThs: 200,
      poolProvider: 'F2Pool',
      poolServerUrl: 'stratum+tcp://btc.f2pool.com:3333',
      workerName: 'novexia.01',
    },
    'admin-1',
  );
  store.recordError('asic-probe', 'secret internal ip 192.168.1.55 refused');

  const client = store.getClientView() as Record<string, unknown>;
  assert.equal('adminPayoutAddress' in client, false);
  assert.equal('miners' in client, false);
  assert.equal('apiErrors' in client, false);
  assert.equal(client.activeMinerCount, 1);
  assert.equal(client.connectedMinerCount, 0); // never claims connected without real probe
  assert.equal(client.totalConfiguredHashrateThs, 0);
});

test('BtcMiningStore miner add/delete keeps CONFIGURED_UNVERIFIED status honestly', () => {
  const store = new BtcMiningStore();
  const miner = store.addMiner(
    {
      minerName: 'Whatsminer M60',
      minerIpAddress: '10.0.0.22',
      hashrateThs: 170,
    },
    'admin-1',
  );
  assert.equal(miner.connectionStatus, 'CONFIGURED_UNVERIFIED');
  assert.equal(miner.lastCheckedAtUtc, null);
  assert.equal(store.deleteMiner(miner.id, 'admin-1'), true);
  assert.equal(store.deleteMiner(miner.id, 'admin-1'), false);
});

test('BtcEarnStore rejects Testnet/Regtest, accepts Mainnet, and strips adminBtcAddress from client view', () => {
  const store = new BtcEarnStore();
  for (const addr of TESTNET_ADDRS) {
    const res = store.setAdminAddress(addr, 'admin-1');
    assert.equal(res.ok, false);
  }
  const ok = store.setAdminAddress(VALID_MAINNET_BECH32, 'admin-1');
  assert.equal(ok.ok, true);
  assert.equal(ok.config?.adminBtcAddress, VALID_MAINNET_BECH32);

  const client = store.getClientView() as Record<string, unknown>;
  assert.equal('adminBtcAddress' in client, false);
  assert.equal('pendingClaims' in client, false);
  assert.equal('apiErrors' in client, false);
  assert.ok(Array.isArray(client.sources));
  assert.ok((client.sources as unknown[]).length >= 3);
});

test('BtcEarnStore source CRUD and unconfirmed pending claims remain strictly PENDING', () => {
  const store = new BtcEarnStore();
  const added = store.addSource(
    {
      name: 'Test Loyalty',
      category: 'LOYALTY',
      officialUrl: 'https://example.com',
      documentationUrl: 'http://insecure-should-be-stripped.example',
      payoutMethod: 'Lightning',
      minWithdrawal: '1000 sats',
      fees: '0',
      conditions: 'Manual review only',
      enabled: true,
      verifiedByAdmin: false,
    },
    'admin-1',
  );
  assert.equal(added.officialUrl, 'https://example.com');
  assert.equal(added.documentationUrl, ''); // non-HTTPS stripped

  const toggled = store.toggleSource(added.id, false, 'admin-1');
  assert.equal(toggled?.enabled, false);
  assert.equal(
    store.getClientView().sources.some((s) => s.id === added.id),
    false,
  );

  const claim = store.addPendingClaim(
    {
      sourceId: added.id,
      sourceName: added.name,
      expectedSats: '500',
      note: 'Declared by provider',
    },
    'admin-1',
  );
  assert.equal(claim.status, 'PENDING');
  assert.equal(claim.matchedTxid, null);
  assert.equal(store.deletePendingClaim(claim.id, 'admin-1'), true);
  assert.equal(store.deleteSource(added.id, 'admin-1'), true);
});

test('freePoolService registry, parseCkPoolStatus, and formatHashrateHps work on real formats', () => {
  assert.ok(FREE_PUBLIC_POOLS.length >= 3);
  assert.equal(getFreePoolById('public-pool')?.feePct, 0);
  assert.equal(getFreePoolById('solo-ckpool')?.feePct, 2);
  assert.equal(getFreePoolById('nonexistent'), null);

  assert.equal(formatHashrateHps(0), '0 H/s');
  assert.equal(formatHashrateHps(60368544290717990), '60.37 PH/s');
  assert.equal(formatHashrateHps(125_000_000_000_000), '125.0 TH/s');

  const sampleCk =
    '{"runtime":414,"Users":3984,"Workers":6391}{"hashrate1m":"25.1P"}{"accepted":123,"rejected":4,"bestshare":999}';
  const parsed = parseCkPoolStatus(sampleCk);
  assert.equal(parsed.Users, 3984);
  assert.equal(parsed.Workers, 6391);
  assert.equal(parsed.hashrate1m, '25.1P');
  assert.equal(parsed.accepted, 123);
  assert.equal(parsed.rejected, 4);
});

test('BtcMiningStore defaults to public-pool and switches/disconnects cleanly', () => {
  const store = new BtcMiningStore();
  assert.equal(store.getClientView().connectedPoolId, 'public-pool');
  const switched = store.setConnectedPool('solo-ckpool', 2, 'admin-1');
  assert.equal(switched.connectedPoolId, 'solo-ckpool');
  assert.equal(switched.defaultPoolFeePct, 2);
  assert.equal(store.getClientView().connectedPoolId, 'solo-ckpool');
  const disconnected = store.setConnectedPool(null, null, 'admin-1');
  assert.equal(disconnected.connectedPoolId, null);
  assert.equal(disconnected.connectedPoolAtUtc, null);
});
