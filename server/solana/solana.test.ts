import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_SOLANA_ACCOUNT_INDEX,
  SOLANA_COMPATIBILITY_DISCLAIMER,
  buildSolanaDerivationPath,
  classifySolanaVerificationStatus,
  compareAllSolanaDerivationPaths,
  compareSolanaDerivationPaths,
  decryptSolanaWalletBackup,
  deriveBip32DeprecatedKey,
  deriveSlip10Ed25519Key,
  deriveSolanaAccountPreviews,
  deriveSolanaKeypair,
  deriveTripleSolanaAccountPreviews,
  encryptSolanaWalletBackup,
  generateSolanaMnemonic,
  isValidSolanaAddress,
  normalizeSolanaAccountIndex,
  resolveCanonicalDerivationMethod,
  validateSolanaMnemonic,
} from '../../src/solana/solanaCrypto.ts';
import {
  detectHistoryDuplicates,
  sanitizePublicHistoryEntry,
} from '../../src/solana/solanaHistory.ts';
import {
  PUBLIC_TEST_MNEMONIC_12,
  PUBLIC_TEST_MNEMONIC_24,
  runPhantomCompatibilitySuite,
} from '../../src/solana/solanaReferenceTests.ts';
import {
  classifySolanaAddressTags,
  computeSolanaPortfolioTotals,
  extractUniqueSolanaAddresses,
  formatLamportsToSolExact,
  formatSignedLamportsToSol,
  interpretTransactionDirection,
} from '../../src/solana/solanaClassification.ts';
import {
  classifySolanaRpcError,
  containsForbiddenSecretField,
  isValidSolanaPublicAddress,
  validateMainnetRpcUrl,
} from '../routes/solana.ts';

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('NOVEXIA Phantom Compatibility Engine V2 — Official Reference Suite', () => {
  it('passes 100% of official BIP39, Checksum, SLIP-0010, BIP32, RFC8032 & 3-method Solana vectors', () => {
    const report = runPhantomCompatibilitySuite();
    for (const row of report.results) {
      assert.equal(
        row.passed,
        true,
        `Reference test failed: [${row.id}] ${row.label} — expected=${row.expected}, actual=${row.actual}, error=${row.error}`,
      );
    }
    assert.equal(report.failedTests, 0);
    assert.equal(report.allPassed, true);
    assert.equal(report.compatiblePhantom, true);
    assert.ok(report.totalTests >= 20);
  });

  it('supports all 3 independent derivation paths (BIP44 Change, BIP44, Deprecated Sollet) and V1 aliases', () => {
    assert.equal(resolveCanonicalDerivationMethod('phantom-standard'), 'bip44-change');
    assert.equal(resolveCanonicalDerivationMethod('phantom-legacy'), 'bip44');
    assert.equal(resolveCanonicalDerivationMethod('deprecated'), 'deprecated');

    assert.equal(buildSolanaDerivationPath('bip44-change', 0).path, "m/44'/501'/0'/0'");
    assert.equal(buildSolanaDerivationPath('bip44', 0).path, "m/44'/501'/0'");
    assert.equal(buildSolanaDerivationPath('deprecated', 0).path, "m/501'/0'/0/0");
    assert.equal(buildSolanaDerivationPath('deprecated', 5).curveScheme, 'BIP32 secp256k1 → Ed25519');

    const triple = compareAllSolanaDerivationPaths(PUBLIC_TEST_MNEMONIC_12, 0);
    assert.equal(triple.allDistinct, true);
    assert.equal(triple.duplicates.length, 0);
    assert.equal(triple.bip44Change.publicKeyAddress, 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk');
    assert.equal(triple.bip44.publicKeyAddress, 'GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL');
    assert.equal(triple.deprecated.publicKeyAddress, 'FTt72dUEL1X9pPs9V9q4Eh5ejKXEbPD6snaHSQAmnJGU');
    assert.equal(triple.disclaimer, SOLANA_COMPATIBILITY_DISCLAIMER);

    // Non-hardened path MUST be rejected by SLIP-0010 Ed25519 and accepted by BIP32 Deprecated
    const dummySeed = hexToBytes('000102030405060708090a0b0c0d0e0f');
    assert.throws(() => deriveSlip10Ed25519Key(dummySeed, "m/501'/0'/0/0"));
    const depKey = deriveBip32DeprecatedKey(dummySeed, "m/501'/0'/0/0");
    assert.equal(depKey.length, 32);
    assert.throws(() => deriveBip32DeprecatedKey(dummySeed, "m/44'/501'/0'/0'"));
  });

  it('derives distinct valid addresses across multiple indices for all 3 methods', () => {
    const rows = deriveTripleSolanaAccountPreviews(PUBLIC_TEST_MNEMONIC_12, 5, 0);
    assert.equal(rows.length, 5);
    const seen = new Set<string>();
    for (const r of rows) {
      assert.equal(r.allDistinct, true);
      for (const p of [r.bip44Change, r.bip44, r.deprecated]) {
        assert.equal(isValidSolanaAddress(p.publicKeyAddress), true);
        assert.equal(seen.has(p.publicKeyAddress), false, `Unexpected collision: ${p.publicKeyAddress}`);
        seen.add(p.publicKeyAddress);
      }
    }
    assert.equal(seen.size, 15);
  });

  it('generates and validates 12-word and 24-word BIP39 phrases and rejects invalid checksums', () => {
    const m12 = generateSolanaMnemonic(12);
    const v12 = validateSolanaMnemonic(m12);
    assert.equal(v12.valid, true);
    assert.equal(v12.wordCount, 12);
    assert.equal(v12.entropyBits, 128);

    const m24 = generateSolanaMnemonic(24);
    const v24 = validateSolanaMnemonic(m24);
    assert.equal(v24.valid, true);
    assert.equal(v24.wordCount, 24);
    assert.equal(v24.entropyBits, 256);

    assert.equal(validateSolanaMnemonic(PUBLIC_TEST_MNEMONIC_24).valid, true);
    assert.equal(validateSolanaMnemonic('').valid, false);
    assert.equal(validateSolanaMnemonic('abandon '.repeat(12).trim()).valid, false);
    assert.equal(validateSolanaMnemonic(`${'abandon '.repeat(23)}about`).valid, false);
    assert.equal(validateSolanaMnemonic('zzzzz '.repeat(12).trim()).valid, false);
    assert.equal(validateSolanaMnemonic('11111111111111111111111111111111').valid, false);
  });

  it('wipes secret seed buffers and handles optional BIP39 passphrase & index clamping', () => {
    const kp = deriveSolanaKeypair(PUBLIC_TEST_MNEMONIC_12, 'deprecated', 0);
    assert.equal(kp.secretSeed.some((b) => b !== 0), true);
    kp.wipe();
    assert.equal(kp.secretSeed.every((b) => b === 0), true);

    assert.equal(normalizeSolanaAccountIndex(-5), 0);
    assert.equal(normalizeSolanaAccountIndex(999), MAX_SOLANA_ACCOUNT_INDEX);
    assert.equal(normalizeSolanaAccountIndex(Number.NaN), 0);

    const a = compareSolanaDerivationPaths(PUBLIC_TEST_MNEMONIC_12, 0, '');
    const b = compareSolanaDerivationPaths(PUBLIC_TEST_MNEMONIC_12, 0, 'TREZOR');
    assert.notEqual(a.standard.publicKeyAddress, b.standard.publicKeyAddress);
    assert.notEqual(a.legacy.publicKeyAddress, b.legacy.publicKeyAddress);
    assert.equal(deriveSolanaAccountPreviews(PUBLIC_TEST_MNEMONIC_12, 'bip44-change', 2).length, 2);

    // SLIP-0010 sanity
    const s = hexToBytes('000102030405060708090a0b0c0d0e0f');
    assert.equal(
      bytesToHex(deriveSlip10Ed25519Key(s, "m/0'")),
      '68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3',
    );
  });

  it('encrypts and decrypts local AES-256-GCM backups for all 3 methods including Deprecated', async () => {
    const mnemonic = generateSolanaMnemonic(12);
    const backup = await encryptSolanaWalletBackup({
      mnemonic,
      password: 'NovexiaStrongPassword!2026',
      preset: 'deprecated',
      accountIndex: 2,
    });
    assert.equal(backup.derivationPath, "m/501'/2'/0/0");
    assert.equal(JSON.stringify(backup).includes(mnemonic), false);

    const restored = await decryptSolanaWalletBackup(backup, 'NovexiaStrongPassword!2026');
    assert.equal(restored.mnemonic, mnemonic);
    assert.equal(restored.preset, 'deprecated');
    assert.equal(restored.accountIndex, 2);
    assert.equal(restored.publicKeyAddress, backup.publicKeyAddress);
    await assert.rejects(() => decryptSolanaWalletBackup(backup, 'WrongPassword123!'));
  });
});

describe('Public-Only History Sanitizer & Duplicate Detection', () => {
  it('blocks any forbidden secret field from entering local history', () => {
    assert.throws(() =>
      sanitizePublicHistoryEntry({
        source: 'IMPORTED',
        method: 'bip44-change',
        path: "m/44'/501'/0'/0'",
        accountIndex: 0,
        publicKeyAddress: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
        verificationState: 'PENDING',
        balanceSol: null,
        transactionCount: null,
        lastActivityUtc: null,
        errorMessage: null,
        // @ts-expect-error testing runtime zero-trust guard
        mnemonic: PUBLIC_TEST_MNEMONIC_12,
      }),
    );
  });

  it('detects duplicate public addresses accurately', () => {
    const e1 = sanitizePublicHistoryEntry({
      source: 'IMPORTED',
      method: 'bip44-change',
      path: "m/44'/501'/0'/0'",
      accountIndex: 0,
      publicKeyAddress: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
      verificationState: 'PENDING',
      balanceSol: null,
      transactionCount: null,
      lastActivityUtc: null,
      errorMessage: null,
    });
    const e2 = sanitizePublicHistoryEntry({
      source: 'DISCOVERED',
      method: 'bip44-change',
      path: "m/44'/501'/0'/0'",
      accountIndex: 0,
      publicKeyAddress: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
      verificationState: 'VALID_EMPTY_NO_HISTORY',
      balanceSol: '0',
      transactionCount: 0,
      lastActivityUtc: null,
      errorMessage: null,
    });
    const e3 = sanitizePublicHistoryEntry({
      source: 'IMPORTED',
      method: 'deprecated',
      path: "m/501'/0'/0/0",
      accountIndex: 0,
      publicKeyAddress: 'FTt72dUEL1X9pPs9V9q4Eh5ejKXEbPD6snaHSQAmnJGU',
      verificationState: 'PENDING',
      balanceSol: null,
      transactionCount: null,
      lastActivityUtc: null,
      errorMessage: null,
    });

    const dup = detectHistoryDuplicates([e1, e2, e3]);
    assert.equal(dup.duplicateAddresses.size, 1);
    assert.equal(dup.duplicateAddresses.has('HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'), true);
    assert.equal(dup.duplicateEntryCount, 2);
  });
});

describe('Solana Verification Classification & Zero-Trust Backend Guards', () => {
  it('distinguishes valid empty addresses (no history) from active addresses', () => {
    assert.equal(
      classifySolanaVerificationStatus({ balanceLamports: '0', splTokenCount: 0, transactionCount: 0 }),
      'VALID_EMPTY_NO_HISTORY',
    );
    assert.equal(
      classifySolanaVerificationStatus({ balanceLamports: '1', splTokenCount: 0, transactionCount: 0 }),
      'ACTIVE_WITH_HISTORY',
    );
    assert.equal(
      classifySolanaVerificationStatus({ balanceLamports: 0n, splTokenCount: 1, transactionCount: 0 }),
      'ACTIVE_WITH_HISTORY',
    );
    assert.equal(
      classifySolanaVerificationStatus({ balanceLamports: 0n, splTokenCount: 0, transactionCount: 2 }),
      'ACTIVE_WITH_HISTORY',
    );
  });

  it('classifies RPC timeouts, HTTP 429 rate-limits, invalid addresses, and RPC outages distinctly', () => {
    const abortErr = new Error('RPC timeout (10000ms)');
    abortErr.name = 'AbortError';
    assert.equal(classifySolanaRpcError(abortErr).code, 'RPC_TIMEOUT');
    assert.equal(classifySolanaRpcError(new Error('HTTP 429')).code, 'RPC_RATE_LIMITED');
    assert.equal(classifySolanaRpcError(new Error('Adresse publique Solana invalide')).code, 'INVALID_SOLANA_ADDRESS');
    assert.equal(classifySolanaRpcError(new Error('ECONNRESET')).code, 'RPC_UNAVAILABLE');
  });

  it('validates Base58 Solana public addresses strictly and rejects TRON/BTC addresses', () => {
    assert.equal(isValidSolanaPublicAddress('11111111111111111111111111111111'), true);
    assert.equal(isValidSolanaPublicAddress('FTt72dUEL1X9pPs9V9q4Eh5ejKXEbPD6snaHSQAmnJGU'), true);
    assert.equal(isValidSolanaPublicAddress('TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL'), false);
    assert.equal(isValidSolanaPublicAddress('bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'), false);
    assert.equal(isValidSolanaPublicAddress('0OIl-invalid'), false);
  });

  it('rejects forbidden secret keys in flat and nested payloads/queries', () => {
    assert.equal(containsForbiddenSecretField({ mnemonic: 'word1 word2' }), true);
    assert.equal(containsForbiddenSecretField({ recovery_phrase: 'x' }), true);
    assert.equal(containsForbiddenSecretField({ nested: { wallet: { passphrase: 'secret' } } }), true);
    assert.equal(containsForbiddenSecretField({ items: [{ seed: 'abc' }] }), true);
    assert.equal(containsForbiddenSecretField({ address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk' }), false);
  });
});

describe('Solana Mainnet Balance Detector — Exact Math, Multi-Tag Classification & RPC Security', () => {
  it('converts lamports to SOL with exact BigInt precision (zero floating-point drift)', () => {
    assert.equal(formatLamportsToSolExact('0'), '0');
    assert.equal(formatLamportsToSolExact('1'), '0.000000001');
    assert.equal(formatLamportsToSolExact('2631872687'), '2.631872687');
    assert.equal(formatLamportsToSolExact('1000000000000000001'), '1000000000.000000001');
    assert.equal(formatSignedLamportsToSol(-5000n), '-0.000005');
    assert.equal(formatSignedLamportsToSol(1500000000n), '1.5');
    assert.equal(formatSignedLamportsToSol(0n), '0');
  });

  it('classifies addresses with non-mutually-exclusive tags (SOL + tokens coexist)', () => {
    assert.deepEqual(
      classifySolanaAddressTags({ balanceLamports: '2631872687', tokenCount: 3, transactionCount: 12 }),
      ['POSITIVE_SOL', 'TOKENS_DETECTED'],
    );
    assert.deepEqual(
      classifySolanaAddressTags({ balanceLamports: '1000', tokenCount: 0, transactionCount: 0 }),
      ['POSITIVE_SOL'],
    );
    assert.deepEqual(
      classifySolanaAddressTags({ balanceLamports: '0', tokenCount: 2, transactionCount: 5 }),
      ['TOKENS_DETECTED'],
    );
    assert.deepEqual(
      classifySolanaAddressTags({ balanceLamports: '0', tokenCount: 0, transactionCount: 7 }),
      ['HISTORY_NO_BALANCE'],
    );
    assert.deepEqual(
      classifySolanaAddressTags({ balanceLamports: '0', tokenCount: 0, transactionCount: 0 }),
      ['NO_ACTIVITY'],
    );
    assert.deepEqual(
      classifySolanaAddressTags({ balanceLamports: '1000', tokenCount: 1, transactionCount: 1, hasError: true }),
      ['VERIFICATION_ERROR'],
    );
  });

  it('computes exact BigInt portfolio totals across unique addresses and isolates RPC errors', () => {
    const totals = computeSolanaPortfolioTotals([
      {
        address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
        hasError: false,
        balanceLamports: '2631872687',
        tokenCount: 2,
        transactionCount: 10,
        fetchedAtUtc: '2026-12-28T10:00:00.000Z',
      },
      // Duplicate address — last entry wins, never double-counted
      {
        address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
        hasError: false,
        balanceLamports: '2631872687',
        tokenCount: 2,
        transactionCount: 10,
        fetchedAtUtc: '2026-12-28T10:05:00.000Z',
      },
      {
        address: 'GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL',
        hasError: false,
        balanceLamports: '0',
        tokenCount: 0,
        transactionCount: 0,
        fetchedAtUtc: '2026-12-28T10:01:00.000Z',
      },
      {
        address: 'FTt72dUEL1X9pPs9V9q4Eh5ejKXEbPD6snaHSQAmnJGU',
        hasError: false,
        balanceLamports: '0',
        tokenCount: 0,
        transactionCount: 4,
        fetchedAtUtc: '2026-12-28T10:02:00.000Z',
      },
      {
        address: '11111111111111111111111111111111',
        hasError: true,
        balanceLamports: '999999999', // MUST be excluded on error
        tokenCount: 5,
        transactionCount: 9,
        fetchedAtUtc: '2026-12-28T10:03:00.000Z',
      },
    ]);

    assert.equal(totals.totalVerified, 4);
    assert.equal(totals.withSol, 1);
    assert.equal(totals.withTokens, 1);
    assert.equal(totals.withHistory, 2);
    assert.equal(totals.historyNoBalance, 1);
    assert.equal(totals.noActivity, 1);
    assert.equal(totals.errors, 1);
    assert.equal(totals.totalLamports, 2631872687n);
    assert.equal(totals.totalSolExact, '2.631872687');
    assert.equal(totals.lastUpdatedUtc, '2026-12-28T10:05:00.000Z');
  });

  it('extracts and deduplicates valid Solana addresses while filtering TRON/BTC/garbage', () => {
    const parsed = extractUniqueSolanaAddresses(`
      HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk,
      GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL;
      HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk
      TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL
      bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh
      not-an-address
    `);
    assert.deepEqual(parsed.valid, [
      'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
      'GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL',
    ]);
    assert.equal(parsed.invalid.length, 3);
  });

  it('interprets transaction SOL direction accurately (IN, OUT, NEUTRAL, UNKNOWN)', () => {
    const target = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
    assert.deepEqual(
      interpretTransactionDirection({
        targetAddress: target,
        accountKeys: ['other', { pubkey: target }],
        preBalances: [1000, 500_000_000],
        postBalances: [500, 750_000_000],
      }),
      { direction: 'IN', deltaLamports: 250_000_000n, deltaSol: '0.25' },
    );
    assert.deepEqual(
      interpretTransactionDirection({
        targetAddress: target,
        accountKeys: [target, 'other'],
        preBalances: [1_000_000_000, 0],
        postBalances: [999_995_000, 0],
      }),
      { direction: 'OUT', deltaLamports: -5_000n, deltaSol: '-0.000005' },
    );
    assert.deepEqual(
      interpretTransactionDirection({
        targetAddress: target,
        accountKeys: [target],
        preBalances: [5000],
        postBalances: [5000],
      }),
      { direction: 'NEUTRAL', deltaLamports: 0n, deltaSol: '0' },
    );
    assert.deepEqual(
      interpretTransactionDirection({
        targetAddress: target,
        accountKeys: ['someoneElse'],
        preBalances: [5000],
        postBalances: [6000],
      }),
      { direction: 'UNKNOWN', deltaLamports: null, deltaSol: null },
    );
  });

  it('enforces HTTPS Mainnet-only RPC validation and blocks Devnet, Testnet, and SSRF targets', () => {
    assert.equal(validateMainnetRpcUrl('https://api.mainnet-beta.solana.com').ok, true);
    assert.equal(validateMainnetRpcUrl('https://solana-rpc.publicnode.com').ok, true);
    assert.equal(validateMainnetRpcUrl('http://api.mainnet-beta.solana.com').ok, false);
    assert.equal(validateMainnetRpcUrl('https://api.devnet.solana.com').ok, false);
    assert.equal(validateMainnetRpcUrl('https://api.testnet.solana.com').ok, false);
    assert.equal(validateMainnetRpcUrl('https://localhost:8899').ok, false);
    assert.equal(validateMainnetRpcUrl('https://127.0.0.1:8899').ok, false);
    assert.equal(validateMainnetRpcUrl('https://169.254.169.254/latest/meta-data').ok, false);
    assert.equal(validateMainnetRpcUrl('https://10.0.0.1/rpc').ok, false);
    assert.equal(validateMainnetRpcUrl('https://192.168.1.10/rpc').ok, false);
    assert.equal(validateMainnetRpcUrl('not a url').ok, false);
    assert.equal(validateMainnetRpcUrl('').ok, false);
  });
});
