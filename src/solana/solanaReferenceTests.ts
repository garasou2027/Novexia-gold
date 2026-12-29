/**
 * NOVEXIA Phantom Compatibility Engine V2 — Official Reference Vector Suite.
 *
 * Uses EXCLUSIVELY public cryptographic specification test vectors:
 * - BIP-0039 official Trezor English test vectors (12-word & 24-word + passphrase "TREZOR").
 * - SLIP-0010 Ed25519 official test vector #1.
 * - BIP-0032 secp256k1 official test vector #1 (backs Deprecated m/501'/i'/0/0).
 * - RFC 8032 Ed25519 official test vectors #1 & #2.
 * - Published Solana BIP44 Change / BIP44 / Deprecated public reference addresses.
 *
 * Never uses customer recovery phrases. Executes 100% locally in memory.
 */

import { ed25519 } from '@noble/curves/ed25519.js';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import {
  bytesToHex,
  compareAllSolanaDerivationPaths,
  deriveSlip10Ed25519Key,
  deriveSolanaAccountPreview,
  validateSolanaMnemonic,
  wipeSolanaBuffer,
} from './solanaCrypto.ts';
import type { PhantomCompatibilitySuiteReport, ReferenceTestResult } from './types.ts';

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

// Public specification test mnemonics (NEVER real user wallets)
export const PUBLIC_TEST_MNEMONIC_12 =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
export const PUBLIC_TEST_MNEMONIC_24 = `${'abandon '.repeat(23)}art`;

export const PHANTOM_SOLANA_PUBLIC_REFERENCE_VECTORS: ReadonlyArray<{
  id: string;
  label: string;
  method: 'bip44-change' | 'bip44' | 'deprecated';
  path: string;
  accountIndex: number;
  expectedAddress: string;
}> = [
  {
    id: 'sol-bip44c-0',
    label: 'BIP44 Change (12 mots, index #0)',
    method: 'bip44-change',
    path: "m/44'/501'/0'/0'",
    accountIndex: 0,
    expectedAddress: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
  },
  {
    id: 'sol-bip44c-1',
    label: 'BIP44 Change (12 mots, index #1)',
    method: 'bip44-change',
    path: "m/44'/501'/1'/0'",
    accountIndex: 1,
    expectedAddress: 'Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb',
  },
  {
    id: 'sol-bip44c-2',
    label: 'BIP44 Change (12 mots, index #2)',
    method: 'bip44-change',
    path: "m/44'/501'/2'/0'",
    accountIndex: 2,
    expectedAddress: '7WktogJEd2wQ9eH2oWusmcoFTgeYi6rS632UviTBJ2jm',
  },
  {
    id: 'sol-bip44-0',
    label: 'BIP44 (12 mots, index #0)',
    method: 'bip44',
    path: "m/44'/501'/0'",
    accountIndex: 0,
    expectedAddress: 'GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL',
  },
  {
    id: 'sol-bip44-1',
    label: 'BIP44 (12 mots, index #1)',
    method: 'bip44',
    path: "m/44'/501'/1'",
    accountIndex: 1,
    expectedAddress: 'ANf3TEKFL6jPWjzkndo4CbnNdUNkBk4KHPggJs2nu8Xi',
  },
  {
    id: 'sol-bip44-2',
    label: 'BIP44 (12 mots, index #2)',
    method: 'bip44',
    path: "m/44'/501'/2'",
    accountIndex: 2,
    expectedAddress: 'Ag74i82rUZBTgMGLacCA1ZLnotvAca8CLscXcrG6Nwem',
  },
  {
    id: 'sol-dep-0',
    label: 'Deprecated Sollet (12 mots, index #0)',
    method: 'deprecated',
    path: "m/501'/0'/0/0",
    accountIndex: 0,
    expectedAddress: 'FTt72dUEL1X9pPs9V9q4Eh5ejKXEbPD6snaHSQAmnJGU',
  },
  {
    id: 'sol-dep-1',
    label: 'Deprecated Sollet (12 mots, index #1)',
    method: 'deprecated',
    path: "m/501'/1'/0/0",
    accountIndex: 1,
    expectedAddress: 'F1QLGD7iJPG7Lb9kzxd9JZ9QT3wtqkS6b7b5oXxpue99',
  },
  {
    id: 'sol-dep-2',
    label: 'Deprecated Sollet (12 mots, index #2)',
    method: 'deprecated',
    path: "m/501'/2'/0/0",
    accountIndex: 2,
    expectedAddress: 'Cxzb6ZCy5ULdLWRmHtpHjQksQW8bCL4qj6qxkiWmNLsH',
  },
];

/**
 * Executes the complete official cryptographic compatibility suite locally.
 * `compatiblePhantom` is TRUE ONLY when EVERY SINGLE test matches strictly.
 */
export function runPhantomCompatibilitySuite(): PhantomCompatibilitySuiteReport {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const results: ReferenceTestResult[] = [];

  const run = (
    spec: Omit<ReferenceTestResult, 'actual' | 'passed' | 'error'>,
    fn: () => string,
  ): void => {
    try {
      const actual = fn();
      results.push({
        ...spec,
        actual,
        passed: actual === spec.expected,
        error: actual === spec.expected ? null : `Mismatch (attendu != obtenu)`,
      });
    } catch (err) {
      results.push({
        ...spec,
        actual: '',
        passed: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // 1. Official BIP-0039 Seed Test Vectors (Trezor English)
  run(
    {
      id: 'bip39-seed-empty',
      category: 'BIP39',
      label: 'BIP39 Seed (12 mots, sans passphrase)',
      method: 'PBKDF2-HMAC-SHA512',
      path: 'seed',
      accountIndex: null,
      expected:
        '5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4',
    },
    () => {
      const s = mnemonicToSeedSync(PUBLIC_TEST_MNEMONIC_12, '');
      try {
        return bytesToHex(s);
      } finally {
        wipeSolanaBuffer(s);
      }
    },
  );

  run(
    {
      id: 'bip39-seed-trezor',
      category: 'BIP39',
      label: 'BIP39 Seed (12 mots, passphrase "TREZOR")',
      method: 'PBKDF2-HMAC-SHA512',
      path: 'seed',
      accountIndex: null,
      expected:
        'c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04',
    },
    () => {
      const s = mnemonicToSeedSync(PUBLIC_TEST_MNEMONIC_12, 'TREZOR');
      try {
        return bytesToHex(s);
      } finally {
        wipeSolanaBuffer(s);
      }
    },
  );

  // 2. Checksum validation (12w valid, 24w valid, 12w corrupted rejected)
  run(
    {
      id: 'checksum-12-valid',
      category: 'CHECKSUM',
      label: 'Checksum BIP39 12 mots valide',
      method: 'SHA-256 Checksum',
      path: '128-bit entropy',
      accountIndex: null,
      expected: 'VALID:12:128',
    },
    () => {
      const v = validateSolanaMnemonic(PUBLIC_TEST_MNEMONIC_12);
      return `${v.valid ? 'VALID' : 'INVALID'}:${v.wordCount}:${v.entropyBits}`;
    },
  );

  run(
    {
      id: 'checksum-24-valid',
      category: 'CHECKSUM',
      label: 'Checksum BIP39 24 mots valide',
      method: 'SHA-256 Checksum',
      path: '256-bit entropy',
      accountIndex: null,
      expected: 'VALID:24:256',
    },
    () => {
      const v = validateSolanaMnemonic(PUBLIC_TEST_MNEMONIC_24);
      return `${v.valid ? 'VALID' : 'INVALID'}:${v.wordCount}:${v.entropyBits}`;
    },
  );

  run(
    {
      id: 'checksum-12-invalid',
      category: 'CHECKSUM',
      label: 'Rejet checksum BIP39 altéré (12 mots)',
      method: 'SHA-256 Checksum',
      path: 'negative-test',
      accountIndex: null,
      expected: 'REJECTED',
    },
    () => {
      const v = validateSolanaMnemonic('abandon '.repeat(12).trim());
      return !v.valid && !v.checksumValid ? 'REJECTED' : 'ACCEPTED';
    },
  );

  // 3. Official SLIP-0010 Ed25519 Test Vector #1
  const slipSeed = hexToBytes('000102030405060708090a0b0c0d0e0f');
  const slipCases: ReadonlyArray<{ id: string; path: string; expected: string }> = [
    {
      id: 'slip10-tv1-0',
      path: "m/0'",
      expected: '68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3',
    },
    {
      id: 'slip10-tv1-0-1',
      path: "m/0'/1'",
      expected: 'b1d0bad404bf35da785a64ca1ac54b2617211d2777696fbffaf208f746ae84f2',
    },
    {
      id: 'slip10-tv1-0-1-2',
      path: "m/0'/1'/2'",
      expected: '92a5b23c0b8a99e37d07df3fb9966917f5d06e02ddbd909c7e184371463e9fc9',
    },
    {
      id: 'slip10-tv1-0-1-2-2',
      path: "m/0'/1'/2'/2'",
      expected: '30d1dc7e5fc04c31219ab25a27ae00b50f6fd66622f6e9c913253d6511d1e662',
    },
  ];
  for (const sc of slipCases) {
    run(
      {
        id: sc.id,
        category: 'SLIP-0010',
        label: `SLIP-0010 Ed25519 Vector #1 (${sc.path})`,
        method: 'SLIP-0010 Ed25519',
        path: sc.path,
        accountIndex: null,
        expected: sc.expected,
      },
      () => {
        const k = deriveSlip10Ed25519Key(slipSeed, sc.path);
        try {
          return bytesToHex(k);
        } finally {
          wipeSolanaBuffer(k);
        }
      },
    );
  }

  // 4. Official BIP-0032 secp256k1 Test Vector #1 (verifies Deprecated path library)
  const bip32Master = HDKey.fromMasterSeed(slipSeed);
  run(
    {
      id: 'bip32-tv1-m',
      category: 'BIP32',
      label: 'BIP32 secp256k1 Vector #1 (m)',
      method: 'BIP32 secp256k1',
      path: 'm',
      accountIndex: null,
      expected:
        'xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8',
    },
    () => bip32Master.publicExtendedKey,
  );
  run(
    {
      id: 'bip32-tv1-0-1',
      category: 'BIP32',
      label: "BIP32 secp256k1 Vector #1 (m/0'/1)",
      method: 'BIP32 secp256k1',
      path: "m/0'/1",
      accountIndex: 1,
      expected:
        'xpub6ASuArnXKPbfEwhqN6e3mwBcDTgzisQN1wXN9BJcM47sSikHjJf3UFHKkNAWbWMiGj7Wf5uMash7SyYq527Hqck2AxYysAA7xmALppuCkwQ',
    },
    () => bip32Master.derive("m/0'/1").publicExtendedKey,
  );
  wipeSolanaBuffer(slipSeed);
  if (bip32Master.privateKey) wipeSolanaBuffer(bip32Master.privateKey);

  // 5. Official RFC 8032 Ed25519 Test Vectors #1 & #2
  run(
    {
      id: 'rfc8032-tv1',
      category: 'RFC8032',
      label: 'RFC 8032 Ed25519 Public Key #1',
      method: 'Ed25519',
      path: 'RFC8032 §7.1',
      accountIndex: null,
      expected: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    },
    () => {
      const sk = hexToBytes('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60');
      try {
        return bytesToHex(ed25519.getPublicKey(sk));
      } finally {
        wipeSolanaBuffer(sk);
      }
    },
  );

  run(
    {
      id: 'rfc8032-tv2',
      category: 'RFC8032',
      label: 'RFC 8032 Ed25519 Public Key #2',
      method: 'Ed25519',
      path: 'RFC8032 §7.1',
      accountIndex: null,
      expected: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
    },
    () => {
      const sk = hexToBytes('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb');
      try {
        return bytesToHex(ed25519.getPublicKey(sk));
      } finally {
        wipeSolanaBuffer(sk);
      }
    },
  );

  // 6. Solana 3-Method Reference Addresses (indices 0, 1, 2)
  for (const ref of PHANTOM_SOLANA_PUBLIC_REFERENCE_VECTORS) {
    run(
      {
        id: ref.id,
        category: 'SOLANA_REF',
        label: ref.label,
        method: ref.method,
        path: ref.path,
        accountIndex: ref.accountIndex,
        expected: ref.expectedAddress,
      },
      () =>
        deriveSolanaAccountPreview(PUBLIC_TEST_MNEMONIC_12, ref.method, ref.accountIndex)
          .publicKeyAddress,
    );
  }

  // 7. Distinctness regression check across all 3 methods
  run(
    {
      id: 'sol-triple-distinct-0',
      category: 'SOLANA_REF',
      label: 'Indépendance des 3 chemins (index #0)',
      method: 'bip44-change / bip44 / deprecated',
      path: '3 chemins comparés',
      accountIndex: 0,
      expected: 'ALL_DISTINCT',
    },
    () => {
      const cmp = compareAllSolanaDerivationPaths(PUBLIC_TEST_MNEMONIC_12, 0);
      return cmp.allDistinct ? 'ALL_DISTINCT' : `DUPLICATES:${cmp.duplicates.join(',')}`;
    },
  );

  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const passedTests = results.filter((r) => r.passed).length;
  const failedTests = results.length - passedTests;
  const allPassed = results.length > 0 && failedTests === 0;

  return {
    executedAtUtc: new Date().toISOString(),
    totalTests: results.length,
    passedTests,
    failedTests,
    allPassed,
    compatiblePhantom: allPassed,
    durationMs: Math.max(0, Math.round(end - start)),
    results,
  };
}
