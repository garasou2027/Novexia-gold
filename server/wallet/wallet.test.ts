import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TRON_MAINNET_TEMPLATE,
  TRON_NILE_CONFIG,
  isOfficialUsdtContract,
} from '../../src/wallet/config.ts';
import {
  attachLocalSignatureToTransaction,
  clearSecretBuffer,
  createLocalTronWallet,
  decryptWalletBackup,
  deriveTronWalletFromMnemonic,
  detectSecureStorageCapability,
  encodeTrc20TransferParameter,
  encryptWalletBackup,
  isValidTronAddress,
  parseUsdtToUnits,
  signTronTxIdLocally,
  tronBase58ToHex,
  tronHexToBase58,
  validateLocalMnemonic,
  verifyTronTxSignature,
} from '../../src/wallet/cryptoEngine.ts';
import {
  TronGridPublicAdapter,
  TronProviderError,
  resolveActiveTronNetworkFromEnv,
} from './providerAdapter.ts';
import {
  NonCustodialWalletStore,
  SecretUploadBlockedError,
  assertNoSecretPayload,
} from './walletStore.ts';

test('BIP39/BIP44 generates valid TRON Base58Check address and recovers deterministically', () => {
  const created = createLocalTronWallet(12);
  assert.ok(created.mnemonic);
  assert.equal(created.mnemonic!.split(' ').length, 12);
  assert.equal(validateLocalMnemonic(created.mnemonic!), true);
  assert.equal(created.base58Address.startsWith('T'), true);
  assert.equal(created.base58Address.length, 34);
  assert.equal(isValidTronAddress(created.base58Address), true);

  // Hex <-> Base58Check round-trip
  const hex = tronBase58ToHex(created.base58Address);
  assert.equal(hex.startsWith('41'), true);
  assert.equal(tronHexToBase58(hex), created.base58Address);

  // Deterministic recovery from mnemonic yields the exact same address
  const recovered = deriveTronWalletFromMnemonic(created.mnemonic!, false);
  assert.equal(recovered.base58Address, created.base58Address);
  assert.equal(recovered.hexAddress, created.hexAddress);
  assert.equal(recovered.publicKeyHex, created.publicKeyHex);

  // Zeroing key buffer works cleanly
  clearSecretBuffer(created.privateKeyBytes);
  clearSecretBuffer(recovered.privateKeyBytes);
  assert.equal(created.privateKeyBytes.every((b) => b === 0), true);
});

test('TRON address validator rejects tampered checksum, wrong prefix, and short strings', () => {
  const w = createLocalTronWallet(12);
  const valid = w.base58Address;
  const tampered = valid.slice(0, -1) + (valid.endsWith('a') ? 'b' : 'a');
  assert.equal(isValidTronAddress(tampered), false);
  assert.equal(isValidTronAddress('0x1234567890abcdef1234567890abcdef12345678'), false);
  assert.equal(isValidTronAddress('T123'), false);
  assert.equal(isValidTronAddress(''), false);
  assert.equal(isValidTronAddress(TRON_NILE_CONFIG.usdtContractAddress), true);
  assert.equal(isValidTronAddress(TRON_MAINNET_TEMPLATE.usdtContractAddress), true);
  clearSecretBuffer(w.privateKeyBytes);
});

test('Local secp256k1 transaction signing produces valid 65-byte recoverable TRON signature', () => {
  const wallet = createLocalTronWallet(12);
  const fakeTxId = 'a'.repeat(64);
  const sig = signTronTxIdLocally(fakeTxId, wallet.privateKeyBytes);
  assert.equal(sig.length, 130); // 65 bytes hex
  assert.equal(verifyTronTxSignature(fakeTxId, sig, wallet.base58Address), true);

  // Different address must fail verification
  const other = createLocalTronWallet(12);
  assert.equal(verifyTronTxSignature(fakeTxId, sig, other.base58Address), false);

  const signed = attachLocalSignatureToTransaction(
    { txID: fakeTxId, raw_data: {}, raw_data_hex: '0a02' },
    wallet.privateKeyBytes,
  );
  assert.equal(signed.signature.length, 1);
  assert.equal(verifyTronTxSignature(fakeTxId, signed.signature[0]!, wallet.base58Address), true);

  clearSecretBuffer(wallet.privateKeyBytes);
  clearSecretBuffer(other.privateKeyBytes);
});

test('AES-256-GCM encrypted backup round-trip succeeds and rejects wrong/weak passwords', async () => {
  const wallet = createLocalTronWallet(12);
  await assert.rejects(
    () =>
      encryptWalletBackup({
        mnemonic: wallet.mnemonic!,
        password: 'short',
        network: 'nile',
      }),
    /at least 8 characters/i,
  );

  const backup = await encryptWalletBackup({
    mnemonic: wallet.mnemonic!,
    password: 'StrongTestPassword!2026',
    network: 'nile',
  });
  assert.equal(backup.cipher, 'AES-256-GCM');
  assert.equal(backup.kdf, 'PBKDF2-SHA256');
  assert.ok(!backup.ciphertextB64.includes(wallet.mnemonic!.split(' ')[0]!));

  // Wrong password fails
  await assert.rejects(
    () => decryptWalletBackup(backup, 'WrongPassword!123'),
    /Incorrect backup password/i,
  );

  // Correct password restores identical address & mnemonic
  const restored = await decryptWalletBackup(backup, 'StrongTestPassword!2026');
  assert.equal(restored.base58Address, wallet.base58Address);
  assert.equal(restored.mnemonic, wallet.mnemonic);

  clearSecretBuffer(wallet.privateKeyBytes);
  clearSecretBuffer(restored.privateKeyBytes);
});

test('assertNoSecretPayload blocks private keys and mnemonics while permitting signed tx fields', () => {
  assert.doesNotThrow(() =>
    assertNoSecretPayload({
      address: TRON_NILE_CONFIG.usdtContractAddress,
      signedTx: {
        txID: 'b'.repeat(64),
        raw_data: { contract: [] },
        raw_data_hex: '00',
        signature: ['c'.repeat(130)],
      },
    }),
  );

  for (const payload of [
    { privateKey: '0x123' },
    { private_key: 'abc' },
    { mnemonic: 'word1 word2' },
    { recoveryPhrase: 'word1 word2' },
    { nested: { seed: 'abc' } },
  ]) {
    assert.throws(() => assertNoSecretPayload(payload), SecretUploadBlockedError);
  }
});

test('Wallet store detects duplicates, unverified contracts, enforces commission lock, and stores zero secrets', () => {
  const store = new NonCustodialWalletStore({ persistToDisk: false });
  const w = createLocalTronWallet(12);
  const reg1 = store.registerPublicWallet({
    userId: 'u1',
    userEmail: 'client@example.com',
    address: w.base58Address,
    network: 'nile',
  });
  assert.equal(reg1.created, true);
  const reg2 = store.registerPublicWallet({
    userId: 'u1',
    userEmail: 'client@example.com',
    address: w.base58Address,
    network: 'nile',
  });
  assert.equal(reg2.created, false);

  const txId = 'd'.repeat(64);
  const t1 = store.recordTransaction({
    txId,
    userId: 'u1',
    userEmail: 'client@example.com',
    network: 'nile',
    direction: 'DEPOSIT',
    from: TRON_NILE_CONFIG.usdtContractAddress,
    to: w.base58Address,
    amountUsdt: 25.5,
    amountUnits: '25500000',
    contractAddress: TRON_NILE_CONFIG.usdtContractAddress,
    contractVerified: true,
    feeTrxEstimated: 0,
    status: 'CONFIRMED',
  });
  assert.equal(t1.duplicate, false);

  const t2 = store.recordTransaction({
    txId,
    userId: 'u1',
    userEmail: 'client@example.com',
    network: 'nile',
    direction: 'DEPOSIT',
    from: TRON_NILE_CONFIG.usdtContractAddress,
    to: w.base58Address,
    amountUsdt: 25.5,
    amountUnits: '25500000',
    contractAddress: TRON_NILE_CONFIG.usdtContractAddress,
    contractVerified: true,
    feeTrxEstimated: 0,
    status: 'CONFIRMED',
  });
  assert.equal(t2.duplicate, true);

  // Unverified contract triggers critical alert
  store.recordTransaction({
    txId: 'e'.repeat(64),
    userId: 'u1',
    userEmail: 'client@example.com',
    network: 'nile',
    direction: 'DEPOSIT',
    from: TRON_NILE_CONFIG.usdtContractAddress,
    to: w.base58Address,
    amountUsdt: 100,
    amountUnits: '100000000',
    contractAddress: 'TFakeContract000000000000000000000',
    contractVerified: false,
    feeTrxEstimated: 0,
    status: 'CONFIRMED',
  });

  // Commission lock: cannot enable without legal confirmation
  assert.throws(
    () =>
      store.updateCommissionConfig({
        enabled: true,
        percent: 0.5,
        minFeeUsdt: 0,
        feeRecipientAddress: '',
        legalAuthorizationConfirmed: false,
        updatedBy: 'admin@example.com',
      }),
    /legal authorization/i,
  );

  const overview = store.getAdminOverview('nile', true, {
    providerName: 'Mock',
    network: 'nile',
    isTestnet: true,
    endpointHost: 'nile.trongrid.io',
    availability: 'ONLINE',
    latencyMs: 12,
    latestBlockNumber: 123,
    rateLimitedUntilUtc: null,
    cacheHits: 0,
    cacheMisses: 1,
    rateLimitHits: 0,
    lastError: null,
    checkedAtUtc: new Date().toISOString(),
    uptimeGuarantee: false,
    note: 'mock',
  });
  assert.equal(overview.totalRegisteredWallets, 1);
  assert.equal(overview.privateKeysStoredOnServer, 0);
  assert.equal(overview.recoveryPhrasesStoredOnServer, 0);
  assert.equal(overview.adminKeyAccess, false);
  assert.ok(overview.securityAlerts.some((a) => a.code === 'DUPLICATE_TX_DETECTED'));
  assert.ok(overview.securityAlerts.some((a) => a.code === 'UNVERIFIED_CONTRACT'));
  clearSecretBuffer(w.privateKeyBytes);
});

test('Mainnet stays locked by default and provider adapter caches, handles 429 cooldown, and verifies contracts', async () => {
  const locked = resolveActiveTronNetworkFromEnv({ TRON_NETWORK: 'mainnet' });
  assert.equal(locked.id, 'nile');
  assert.equal(locked.isTestnet, true);

  assert.equal(
    isOfficialUsdtContract('nile', TRON_NILE_CONFIG.usdtContractAddress),
    true,
  );
  assert.equal(
    isOfficialUsdtContract('nile', TRON_MAINNET_TEMPLATE.usdtContractAddress),
    false,
  );

  // Storage capability on Node/web reports honest memory-only mode
  assert.equal(detectSecureStorageCapability().hardwareBacked, false);

  // Non-allowlisted RPC host must be rejected (SSRF protection)
  assert.throws(
    () =>
      new TronGridPublicAdapter({
        network: { ...TRON_NILE_CONFIG, rpcBaseUrl: 'https://evil.example.com' },
      }),
    /not allowlisted/i,
  );

  const w = createLocalTronWallet(12);
  let calls = 0;
  const mockFetch = (async (url: string) => {
    calls++;
    if (url.includes('/transactions/trc20')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              transaction_id: 'f'.repeat(64),
              from: TRON_NILE_CONFIG.usdtContractAddress,
              to: w.base58Address,
              value: '12500000',
              block_timestamp: Date.now(),
              token_info: { address: TRON_NILE_CONFIG.usdtContractAddress, symbol: 'USDT' },
            },
            {
              transaction_id: '9'.repeat(64),
              from: TRON_NILE_CONFIG.usdtContractAddress,
              to: w.base58Address,
              value: '5000000',
              block_timestamp: Date.now(),
              token_info: { address: 'TFakeTokenAddress11111111111111111', symbol: 'FAKE' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('{}', { status: 429, headers: { 'Retry-After': '10' } });
  }) as unknown as typeof fetch;

  const adapter = new TronGridPublicAdapter({ fetchImpl: mockFetch, transferCacheTtlMs: 30_000 });
  const dep1 = await adapter.getIncomingTrc20Transfers(w.base58Address, new Set(['f'.repeat(64)]));
  assert.equal(dep1.transfers.length, 2);
  assert.equal(dep1.transfers[0]!.contractVerified, true);
  assert.equal(dep1.transfers[0]!.duplicate, true);
  assert.equal(dep1.transfers[0]!.amountUsdt, 12.5);
  assert.equal(dep1.transfers[1]!.contractVerified, false);

  // Second call hits cache
  const callsAfterFirst = calls;
  const dep2 = await adapter.getIncomingTrc20Transfers(w.base58Address, new Set());
  assert.equal(dep2.cached, true);
  assert.equal(calls, callsAfterFirst);

  // 429 triggers cooldown
  const health = await adapter.getHealth(true);
  assert.equal(health.availability, 'RATE_LIMITED');
  assert.equal(health.rateLimitHits, 1);
  await assert.rejects(() => adapter.getAccountBalances(w.base58Address, true), TronProviderError);

  // TRC20 parameter encoding check
  const units = parseUsdtToUnits('12.345678');
  assert.equal(units, 12345678n);
  const encoded = encodeTrc20TransferParameter(w.base58Address, units);
  assert.equal(encoded.length, 128);
  clearSecretBuffer(w.privateKeyBytes);
});
