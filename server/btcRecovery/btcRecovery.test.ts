import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AddressAnalyzer,
  DormancyAnalyzer,
  TransactionAnalyzer,
  UTXOAnalyzer,
} from './analyzers.ts';
import {
  BlockchainApiService,
  type EsploraAddressResponse,
  type EsploraTx,
  type EsploraUtxo,
} from './blockchainApiService.ts';
import { BtcConfigStore } from './btcConfigStore.ts';
import {
  formatSatsToBtc,
  isValidTxid,
  parseBtcToSats,
  validateBitcoinAddress,
} from './btcValidator.ts';
import {
  containsSensitiveSecret,
  explainBitcoinAnalysisWithGemini,
} from './geminiBlockchainAssistant.ts';
import { runBitcoinAddressScan } from '../routes/btcRecovery.ts';

test('validateBitcoinAddress validates P2PKH, P2SH, Bech32, Bech32m and rejects invalid inputs', () => {
  // Genesis P2PKH
  const p2pkh = validateBitcoinAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa');
  assert.equal(p2pkh.valid, true);
  assert.equal(p2pkh.addressType, 'P2PKH (Legacy)');

  // Valid P2SH
  const p2sh = validateBitcoinAddress('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy');
  assert.equal(p2sh.valid, true);
  assert.equal(p2sh.addressType, 'P2SH (Script)');

  // Valid Bech32 SegWit (bc1q...)
  const p2wpkh = validateBitcoinAddress('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4');
  assert.equal(p2wpkh.valid, true);
  assert.equal(p2wpkh.addressType, 'P2WPKH/P2WSH (SegWit)');

  // Valid Bech32m Taproot (bc1p...)
  const p2tr = validateBitcoinAddress(
    'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297',
  );
  assert.equal(p2tr.valid, true);
  assert.equal(p2tr.addressType, 'P2TR (Taproot)');

  // Invalid checksum
  assert.equal(validateBitcoinAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb').valid, false);
  // Mixed case Bech32
  assert.equal(validateBitcoinAddress('bc1Qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4').valid, false);
  // Empty / non-mainnet
  assert.equal(validateBitcoinAddress('').valid, false);
  assert.equal(validateBitcoinAddress('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx').valid, false);
});

test('isValidTxid validates strictly 64 hex chars', () => {
  assert.equal(
    isValidTxid('4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b'),
    true,
  );
  assert.equal(isValidTxid('not-a-txid'), false);
  assert.equal(isValidTxid('4a5e1e4baab89f3a'), false);
});

test('exact integer satoshi math converts without floating-point drift', () => {
  assert.equal(formatSatsToBtc(0n), '0.00000000');
  assert.equal(formatSatsToBtc(1n), '0.00000001');
  assert.equal(formatSatsToBtc(100_000_000n), '1.00000000');
  assert.equal(formatSatsToBtc(123_456_789n), '1.23456789');
  assert.equal(formatSatsToBtc(-5000n), '-0.00005000');

  assert.equal(parseBtcToSats('0.1'), 10_000_000n);
  assert.equal(parseBtcToSats('2.00000001'), 200_000_001n);
  assert.equal(parseBtcToSats('bad'), null);
});

test('DormancyAnalyzer classifies ACTIVE, INACTIVE, DORMANT, HISTORIC, and UNKNOWN STATUS', () => {
  const now = 1_760_000_000;
  const day = 86_400;

  assert.equal(
    DormancyAnalyzer.classify({
      txCount: 0,
      mempoolTxCount: 0,
      confirmedBalanceSats: 0n,
      lastActivityUnix: null,
      referenceYears: 5,
      nowUnix: now,
    }).classification,
    'UNKNOWN STATUS',
  );

  assert.equal(
    DormancyAnalyzer.classify({
      txCount: 5,
      mempoolTxCount: 1,
      confirmedBalanceSats: 1000n,
      lastActivityUnix: now - 3000 * day,
      referenceYears: 5,
      nowUnix: now,
    }).classification,
    'ACTIVE ADDRESS',
  );

  assert.equal(
    DormancyAnalyzer.classify({
      txCount: 5,
      mempoolTxCount: 0,
      confirmedBalanceSats: 1000n,
      lastActivityUnix: now - 30 * day,
      referenceYears: 5,
      nowUnix: now,
    }).classification,
    'ACTIVE ADDRESS',
  );

  assert.equal(
    DormancyAnalyzer.classify({
      txCount: 5,
      mempoolTxCount: 0,
      confirmedBalanceSats: 1000n,
      lastActivityUnix: now - 250 * day,
      referenceYears: 3,
      nowUnix: now,
    }).classification,
    'INACTIVE ADDRESS',
  );

  assert.equal(
    DormancyAnalyzer.classify({
      txCount: 5,
      mempoolTxCount: 0,
      confirmedBalanceSats: 1000n,
      lastActivityUnix: now - 1200 * day,
      referenceYears: 3,
      nowUnix: now,
    }).classification,
    'DORMANT ADDRESS',
  );

  assert.equal(
    DormancyAnalyzer.classify({
      txCount: 5,
      mempoolTxCount: 0,
      confirmedBalanceSats: 1000n,
      lastActivityUnix: now - 4000 * day,
      referenceYears: 5,
      nowUnix: now,
    }).classification,
    'HISTORIC ADDRESS',
  );
});

test('TransactionAnalyzer & UTXOAnalyzer compute net change, dust, and exact sums', () => {
  const addr = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
  const txs: EsploraTx[] = [
    {
      txid: 'a'.repeat(64),
      size: 225,
      fee: 1000,
      status: { confirmed: true, block_height: 800_000, block_time: 1_700_000_000 },
      vin: [{ prevout: { scriptpubkey_address: '1OtherAddr', value: 50_000 } }],
      vout: [{ scriptpubkey_address: addr, value: 49_000 }],
    },
  ];
  const txSum = TransactionAnalyzer.summarize(addr, txs);
  assert.equal(txSum[0].direction, 'IN');
  assert.equal(txSum[0].netChangeSats, '49000');

  const utxos: EsploraUtxo[] = [
    { txid: 'b'.repeat(64), vout: 0, value: 500, status: { confirmed: true, block_height: 800_001 } },
    { txid: 'c'.repeat(64), vout: 1, value: 150_000, status: { confirmed: true, block_height: 800_002 } },
  ];
  const uSum = UTXOAnalyzer.summarize(utxos);
  assert.equal(uSum.count, 2);
  assert.equal(uSum.dustCount, 1);
  assert.equal(uSum.totalSats, 150_500n);
  assert.equal(uSum.largestSats, 150_000n);
});

test('containsSensitiveSecret blocks seed phrases, xprv, WIF, and hex private keys', () => {
  assert.ok(containsSensitiveSecret('abandon ability able about above absent absorb abstract absurd abuse access accident'));
  assert.ok(containsSensitiveSecret('xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi'));
  assert.ok(containsSensitiveSecret('5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ'));
  assert.ok(containsSensitiveSecret(`my private key is ${'ab'.repeat(32)}`));
  assert.equal(containsSensitiveSecret('Explique la signification de 3 UTXO sur cette adresse publique.'), null);
});

test('explainBitcoinAnalysisWithGemini blocks secrets and reports NOT_CONFIGURED honestly', async () => {
  const blocked = await explainBitcoinAnalysisWithGemini({
    question: 'abandon ability able about above absent absorb abstract absurd abuse access accident',
  });
  assert.equal(blocked.status, 'SECRET_BLOCKED');

  const prev = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const res = await explainBitcoinAnalysisWithGemini({
      question: 'Que signifie un statut dormant ?',
    });
    assert.equal(res.status, 'NOT_CONFIGURED');
    assert.equal(res.ok, false);
  } finally {
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
  }
});

test('runBitcoinAddressScan cross-checks Blockstream + Mempool and reports Verified / Partial / Unavailable', async () => {
  const addr = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
  const infoPayload: EsploraAddressResponse = {
    address: addr,
    chain_stats: {
      funded_txo_count: 1,
      funded_txo_sum: 5_000_000_000,
      spent_txo_count: 0,
      spent_txo_sum: 0,
      tx_count: 1,
    },
    mempool_stats: {
      funded_txo_count: 0,
      funded_txo_sum: 0,
      spent_txo_count: 0,
      spent_txo_sum: 0,
      tx_count: 0,
    },
  };
  const txPayload: EsploraTx[] = [
    {
      txid: 'd'.repeat(64),
      fee: 0,
      size: 204,
      status: { confirmed: true, block_height: 0, block_time: 1_231_006_505 },
      vin: [{ is_coinbase: true }],
      vout: [{ scriptpubkey_address: addr, value: 5_000_000_000 }],
    },
  ];
  const utxoPayload: EsploraUtxo[] = [
    {
      txid: 'd'.repeat(64),
      vout: 0,
      value: 5_000_000_000,
      status: { confirmed: true, block_height: 0, block_time: 1_231_006_505 },
    },
  ];

  // 1) Both APIs healthy -> Verified
  const mockFetchOk: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/blocks/tip/height')) return new Response('880000', { status: 200 });
    if (url.endsWith('/blocks/tip/hash')) return new Response('f'.repeat(64), { status: 200 });
    if (url.endsWith('/v1/prices')) return new Response(JSON.stringify({ USD: 95000 }), { status: 200 });
    if (url.endsWith(`/address/${encodeURIComponent(addr)}`)) return new Response(JSON.stringify(infoPayload), { status: 200 });
    if (url.endsWith(`/address/${encodeURIComponent(addr)}/txs`)) return new Response(JSON.stringify(txPayload), { status: 200 });
    if (url.endsWith(`/address/${encodeURIComponent(addr)}/utxo`)) return new Response(JSON.stringify(utxoPayload), { status: 200 });
    return new Response('not found', { status: 404 });
  };

  const store = new BtcConfigStore();
  const apiOk = new BlockchainApiService({ fetchImpl: mockFetchOk, minHostSpacingMs: 0 });
  const steps: number[] = [];
  const result = await runBitcoinAddressScan({
    address: addr,
    referenceYears: 5,
    api: apiOk,
    store,
    maxPaginationPages: 2,
    onStep: (s) => steps.push(s.progress),
  });

  assert.equal(result.crossCheck.verification, 'Verified');
  assert.equal(result.analysis.confirmedBalanceBtc, '50.00000000');
  assert.equal(result.analysis.classification, 'HISTORIC ADDRESS');
  assert.equal(result.analysis.usdValue, 4_750_000);
  assert.ok(steps.includes(10) && steps.includes(100));
  assert.equal(store.getStats().totalScans, 1);

  // 2) Only Mempool healthy -> Partial
  const mockFetchPartial: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('blockstream.info')) return new Response('error', { status: 503 });
    return mockFetchOk(input);
  };
  const apiPartial = new BlockchainApiService({ fetchImpl: mockFetchPartial, minHostSpacingMs: 0 });
  const partialResult = await runBitcoinAddressScan({
    address: addr,
    referenceYears: 5,
    api: apiPartial,
    store,
    maxPaginationPages: 2,
  });
  assert.equal(partialResult.crossCheck.verification, 'Partial');
  assert.deepEqual(partialResult.crossCheck.sourcesUsed, ['Mempool.space API']);

  // 3) Both APIs unreachable -> throws honest API CONNECTION ERROR
  const mockFetchDown: typeof fetch = async () => new Response('down', { status: 503 });
  const apiDown = new BlockchainApiService({ fetchImpl: mockFetchDown, minHostSpacingMs: 0 });
  await assert.rejects(
    () =>
      runBitcoinAddressScan({
        address: addr,
        referenceYears: 5,
        api: apiDown,
        store,
        maxPaginationPages: 2,
      }),
    /API CONNECTION ERROR/,
  );

  // Config store toggles and clamping
  const updated = store.updateConfig(
    { moduleEnabled: false, rateLimitPerMinute: 999, maxPaginationPages: 0 },
    'admin@novexia.test',
  );
  assert.equal(updated.moduleEnabled, false);
  assert.equal(updated.rateLimitPerMinute, 120);
  assert.equal(updated.maxPaginationPages, 1);

  // Build cross-check Unavailable helper check
  const unavail = AddressAnalyzer.buildCrossCheck({
    blockstreamOk: false,
    mempoolOk: false,
    blockstreamHeight: null,
    mempoolHeight: null,
    blockstreamInfo: null,
    mempoolInfo: null,
    tipHash: null,
    errors: ['down'],
  });
  assert.equal(unavail.verification, 'Unavailable');
});
