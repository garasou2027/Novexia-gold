import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_SOLANA_ACCOUNT_INDEX,
  SOLANA_COMPATIBILITY_DISCLAIMER,
  buildSolanaDerivationPath,
  classifySolanaVerificationStatus,
  compareSolanaDerivationPaths,
  decryptSolanaWalletBackup,
  deriveDualSolanaAccountPreviews,
  deriveSlip10Ed25519Key,
  deriveSolanaAccountPreviews,
  deriveSolanaKeypair,
  encryptSolanaWalletBackup,
  generateSolanaMnemonic,
  isValidSolanaAddress,
  normalizeSolanaAccountIndex,
  validateSolanaMnemonic,
} from '../../src/solana/solanaCrypto.ts';
import {
  classifySolanaRpcError,
  containsForbiddenSecretField,
  isValidSolanaPublicAddress,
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

const BIP39_12_ABANDON =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
// Official 24-word BIP39 test vector (entropy = 00..00)
const BIP39_24_ABANDON = `${'abandon '.repeat(23)}art`;

describe('Solana BIP39 & SLIP-0010 Ed25519 Cryptography', () => {
  it('generates and cryptographically validates 12-word and 24-word BIP39 phrases', () => {
    const m12 = generateSolanaMnemonic(12);
    const v12 = validateSolanaMnemonic(m12);
    assert.equal(v12.valid, true);
    assert.equal(v12.wordCount, 12);
    assert.equal(v12.entropyBits, 128);
    assert.equal(v12.checksumValid, true);
    assert.ok(v12.checksumHex);

    const m24 = generateSolanaMnemonic(24);
    const v24 = validateSolanaMnemonic(m24);
    assert.equal(v24.valid, true);
    assert.equal(v24.wordCount, 24);
    assert.equal(v24.entropyBits, 256);
    assert.equal(v24.checksumValid, true);
  });

  it('normalizes mixed casing/spacing and validates official 24-word BIP39 test vector', () => {
    const messy = `  ${BIP39_24_ABANDON.toUpperCase().replace(/ /g, '   ')} \n `;
    const val = validateSolanaMnemonic(messy);
    assert.equal(val.valid, true);
    assert.equal(val.wordCount, 24);
    assert.equal(val.checksumValid, true);
    assert.equal(val.entropyBits, 256);

    const cmp = compareSolanaDerivationPaths(messy, 0);
    assert.equal(cmp.standard.path, "m/44'/501'/0'/0'");
    assert.equal(cmp.legacy.path, "m/44'/501'/0'");
    assert.equal(isValidSolanaAddress(cmp.standard.publicKeyAddress), true);
    assert.equal(isValidSolanaAddress(cmp.legacy.publicKeyAddress), true);
    assert.equal(cmp.differs, true);
    assert.notEqual(cmp.standard.publicKeyAddress, cmp.legacy.publicKeyAddress);
  });

  it('rejects invalid word count, non-BIP39 words, bad checksum, and public addresses', () => {
    assert.equal(validateSolanaMnemonic('').valid, false);
    assert.equal(validateSolanaMnemonic('abandon abandon abandon').valid, false);
    assert.equal(validateSolanaMnemonic('abandon '.repeat(15).trim()).valid, false);
    assert.equal(validateSolanaMnemonic('zzzzz '.repeat(12).trim()).valid, false);
    // Valid words, invalid checksum (last word changed)
    assert.equal(
      validateSolanaMnemonic('abandon '.repeat(12).trim()).valid,
      false,
    );
    assert.equal(
      validateSolanaMnemonic(`${'abandon '.repeat(23)}about`).valid,
      false,
    );
    // Public address alone must NEVER pass as a recovery phrase
    assert.equal(validateSolanaMnemonic('11111111111111111111111111111111').valid, false);
  });

  it('matches official SLIP-0010 Ed25519 test vector #1', () => {
    const seed = hexToBytes('000102030405060708090a0b0c0d0e0f');
    assert.equal(
      bytesToHex(deriveSlip10Ed25519Key(seed, "m/0'")),
      '68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3',
    );
    assert.equal(
      bytesToHex(deriveSlip10Ed25519Key(seed, "m/0'/1'")),
      'b1d0bad404bf35da785a64ca1ac54b2617211d2777696fbffaf208f746ae84f2',
    );
  });

  it('derives deterministic Phantom Standard and Legacy addresses independently and wipes secret seed', () => {
    const kp0 = deriveSolanaKeypair(BIP39_12_ABANDON, 'phantom-standard', 0);
    assert.equal(kp0.derivationPath, "m/44'/501'/0'/0'");
    assert.equal(isValidSolanaAddress(kp0.publicKeyAddress), true);
    // Known Solana address for BIP39 all-abandon test mnemonic at m/44'/501'/0'/0'
    assert.equal(kp0.publicKeyAddress, 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk');

    // Wipe zeroes out every byte of secretSeed
    assert.equal(kp0.secretSeed.some((b) => b !== 0), true);
    kp0.wipe();
    assert.equal(kp0.secretSeed.every((b) => b === 0), true);

    // Legacy path is independent and differs from Standard path
    const legacy0 = deriveSolanaKeypair(BIP39_12_ABANDON, 'phantom-legacy', 0);
    assert.equal(legacy0.derivationPath, "m/44'/501'/0'");
    assert.equal(isValidSolanaAddress(legacy0.publicKeyAddress), true);
    assert.notEqual(legacy0.publicKeyAddress, kp0.publicKeyAddress);
    legacy0.wipe();

    // Multi-account derivation produces distinct valid addresses
    const accounts = deriveSolanaAccountPreviews(BIP39_12_ABANDON, 'phantom-standard', 3);
    assert.equal(accounts.length, 3);
    assert.notEqual(accounts[0]!.publicKeyAddress, accounts[1]!.publicKeyAddress);
    assert.notEqual(accounts[1]!.publicKeyAddress, accounts[2]!.publicKeyAddress);

    // High account index support (e.g. #10 and clamping bounds)
    assert.equal(buildSolanaDerivationPath('phantom-standard', 10).path, "m/44'/501'/10'/0'");
    assert.equal(buildSolanaDerivationPath('phantom-legacy', 10).path, "m/44'/501'/10'");
    assert.equal(normalizeSolanaAccountIndex(-5), 0);
    assert.equal(normalizeSolanaAccountIndex(999), MAX_SOLANA_ACCOUNT_INDEX);
    assert.equal(normalizeSolanaAccountIndex(Number.NaN), 0);
  });

  it('compares Standard vs Legacy across multiple indices and includes compatibility disclaimer', () => {
    const dual = deriveDualSolanaAccountPreviews(BIP39_12_ABANDON, 6, 0);
    assert.equal(dual.length, 6);

    const stdSet = new Set<string>();
    const legSet = new Set<string>();
    for (let i = 0; i < dual.length; i++) {
      const item = dual[i]!;
      assert.equal(item.accountIndex, i);
      assert.equal(item.standard.path, `m/44'/501'/${i}'/0'`);
      assert.equal(item.legacy.path, `m/44'/501'/${i}'`);
      assert.equal(item.differs, true);
      assert.equal(isValidSolanaAddress(item.standard.publicKeyAddress), true);
      assert.equal(isValidSolanaAddress(item.legacy.publicKeyAddress), true);
      stdSet.add(item.standard.publicKeyAddress);
      legSet.add(item.legacy.publicKeyAddress);
    }
    assert.equal(stdSet.size, 6);
    assert.equal(legSet.size, 6);

    const single = compareSolanaDerivationPaths(BIP39_12_ABANDON, 10);
    assert.equal(single.accountIndex, 10);
    assert.equal(single.differs, true);
    assert.equal(single.disclaimer, SOLANA_COMPATIBILITY_DISCLAIMER);
    assert.match(single.disclaimer, /ne couvrent pas toutes les anciennes méthodes/i);
  });

  it('produces distinct deterministic addresses when an optional BIP39 passphrase is provided', () => {
    const withoutPass = compareSolanaDerivationPaths(BIP39_12_ABANDON, 0, '');
    const withPass = compareSolanaDerivationPaths(BIP39_12_ABANDON, 0, 'novexia-demo-passphrase');
    const withPassAgain = compareSolanaDerivationPaths(BIP39_12_ABANDON, 0, 'novexia-demo-passphrase');

    assert.notEqual(withoutPass.standard.publicKeyAddress, withPass.standard.publicKeyAddress);
    assert.notEqual(withoutPass.legacy.publicKeyAddress, withPass.legacy.publicKeyAddress);
    assert.equal(withPass.standard.publicKeyAddress, withPassAgain.standard.publicKeyAddress);
    assert.equal(withPass.legacy.publicKeyAddress, withPassAgain.legacy.publicKeyAddress);
  });

  it('encrypts and decrypts local AES-256-GCM backups accurately', async () => {
    const mnemonic = generateSolanaMnemonic(12);
    const backup = await encryptSolanaWalletBackup({
      mnemonic,
      password: 'NovexiaStrongPassword!2026',
      preset: 'phantom-standard',
      accountIndex: 1,
    });
    assert.equal(backup.format, 'novexia-solana-phantom-backup');
    assert.equal(backup.cipher, 'AES-256-GCM');
    assert.equal(JSON.stringify(backup).includes(mnemonic), false);

    const restored = await decryptSolanaWalletBackup(backup, 'NovexiaStrongPassword!2026');
    assert.equal(restored.mnemonic, mnemonic);
    assert.equal(restored.publicKeyAddress, backup.publicKeyAddress);
    assert.equal(restored.accountIndex, 1);

    await assert.rejects(() => decryptSolanaWalletBackup(backup, 'WrongPassword123!'));
  });
});

describe('Solana Verification Classification & Zero-Trust Backend Guards', () => {
  it('distinguishes valid empty addresses (no history) from active addresses', () => {
    assert.equal(
      classifySolanaVerificationStatus({
        balanceLamports: '0',
        splTokenCount: 0,
        transactionCount: 0,
      }),
      'VALID_EMPTY_NO_HISTORY',
    );
    assert.equal(
      classifySolanaVerificationStatus({
        balanceLamports: '1',
        splTokenCount: 0,
        transactionCount: 0,
      }),
      'ACTIVE_WITH_HISTORY',
    );
    assert.equal(
      classifySolanaVerificationStatus({
        balanceLamports: 0n,
        splTokenCount: 1,
        transactionCount: 0,
      }),
      'ACTIVE_WITH_HISTORY',
    );
    assert.equal(
      classifySolanaVerificationStatus({
        balanceLamports: 0n,
        splTokenCount: 0,
        transactionCount: 2,
      }),
      'ACTIVE_WITH_HISTORY',
    );
  });

  it('classifies RPC timeouts, HTTP 429 rate-limits, invalid addresses, and generic RPC outages distinctly', () => {
    const abortErr = new Error('RPC timeout (10000ms)');
    abortErr.name = 'AbortError';
    const rTimeout = classifySolanaRpcError(abortErr);
    assert.equal(rTimeout.code, 'RPC_TIMEOUT');
    assert.equal(rTimeout.status, 504);

    const r429 = classifySolanaRpcError(new Error('HTTP 429 depuis api.mainnet-beta.solana.com'));
    assert.equal(r429.code, 'RPC_RATE_LIMITED');
    assert.equal(r429.status, 429);

    const rInvalid = classifySolanaRpcError(new Error('Adresse publique Solana invalide'));
    assert.equal(rInvalid.code, 'INVALID_SOLANA_ADDRESS');
    assert.equal(rInvalid.status, 400);

    const rDown = classifySolanaRpcError(new Error('ECONNRESET'));
    assert.equal(rDown.code, 'RPC_UNAVAILABLE');
    assert.equal(rDown.status, 502);
  });

  it('validates Base58 Solana public addresses strictly and rejects TRON/BTC addresses', () => {
    assert.equal(isValidSolanaPublicAddress('11111111111111111111111111111111'), true);
    assert.equal(isValidSolanaPublicAddress('HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'), true);
    assert.equal(isValidSolanaPublicAddress('TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL'), false); // TRON
    assert.equal(isValidSolanaPublicAddress('bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'), false); // BTC
    assert.equal(isValidSolanaPublicAddress('0OIl-invalid'), false);
    assert.equal(isValidSolanaPublicAddress('short'), false);
  });

  it('rejects forbidden secret keys in flat and nested payloads/queries', () => {
    assert.equal(containsForbiddenSecretField({ mnemonic: 'word1 word2' }), true);
    assert.equal(containsForbiddenSecretField({ seed_phrase: 'x' }), true);
    assert.equal(containsForbiddenSecretField({ privateKey: 'abc' }), true);
    assert.equal(containsForbiddenSecretField({ secret_key: 'abc' }), true);
    assert.equal(containsForbiddenSecretField({ recovery_phrase: 'x' }), true);
    assert.equal(containsForbiddenSecretField({ nested: { wallet: { passphrase: 'secret' } } }), true);
    assert.equal(containsForbiddenSecretField({ items: [{ seed: 'abc' }] }), true);
    assert.equal(
      containsForbiddenSecretField({ address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk' }),
      false,
    );
  });
});
