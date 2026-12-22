import assert from 'node:assert/strict';
import test from 'node:test';
import { OFFICIAL_USDT_CONTRACTS, SUBSCRIPTION_DURATION_MS, SUBSCRIPTION_PRICE_USD } from '../../src/saas/types.ts';
import { verifyUsdtOnChain } from './blockchainVerifier.ts';
import {
  SlidingRateLimiter,
  validateEmail,
  validatePasswordStrength,
  validateTxHash,
  validateWalletAddress,
} from './security.ts';
import { SaasStore } from './store.ts';

const VALID_TRC20_ADDR = 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7';
const VALID_EVM_ADDR = '0x1234567890abcdef1234567890abcdef12345678';
const OTHER_EVM_ADDR = '0x9999999999999999999999999999999999999999';
const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const TRON_TX = 'a'.repeat(64);
const EVM_TX = `0x${'b'.repeat(64)}`;

function padEvmTopic(addr: string): string {
  return `0x${'0'.repeat(24)}${addr.toLowerCase().replace(/^0x/, '')}`;
}

function encodeUint256(val: bigint): string {
  return `0x${val.toString(16).padStart(64, '0')}`;
}

function mkMockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url, init);
  }) as typeof fetch;
}

test('Scenario 1 & 2: User registration, password strength, email validation & duplicate rejection', () => {
  const store = new SaasStore({ disableDisk: true });
  assert.equal(validateEmail('valid@novexia.test'), true);
  assert.equal(validateEmail('bad-email'), false);
  assert.equal(validatePasswordStrength('short1').valid, false);
  assert.equal(validatePasswordStrength('onlyletters').valid, false);
  assert.equal(validatePasswordStrength('Secure99!').valid, true);

  const first = store.registerUser({ email: 'Alice@Example.com', fullName: 'Alice Gold', password: 'Password123' });
  assert.ok('user' in first);
  assert.equal(first.user.email, 'alice@example.com');
  assert.equal(first.user.role, 'USER');
  assert.equal(first.user.emailVerified, false);

  const dup = store.registerUser({ email: 'alice@example.com', fullName: 'Alice Clone', password: 'Password123' });
  assert.deepEqual(dup, { error: 'EMAIL_EXISTS' });
});

test('Scenario 3, 4 & 5: Valid login, wrong password rejection, email verification & brute-force rate limit', () => {
  const store = new SaasStore({ disableDisk: true });
  const reg = store.registerUser({ email: 'bob@example.com', fullName: 'Bob Trader', password: 'Password123' });
  assert.ok('user' in reg);

  const okLogin = store.verifyCredentials('bob@example.com', 'Password123');
  assert.ok('user' in okLogin);

  const badLogin = store.verifyCredentials('bob@example.com', 'WrongPass99');
  assert.deepEqual(badLogin, { error: 'INVALID_CREDENTIALS' });

  const verified = store.verifyEmailByToken(reg.verifyToken);
  assert.ok(verified);
  assert.equal(verified.emailVerified, true);

  const limiter = new SlidingRateLimiter(3, 60_000);
  assert.equal(limiter.check('ip:1', 1000).allowed, true);
  assert.equal(limiter.check('ip:1', 2000).allowed, true);
  assert.equal(limiter.check('ip:1', 3000).allowed, true);
  const blocked = limiter.check('ip:1', 4000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);
});

test('Scenario 6: Password reset with expiring token revokes existing sessions', () => {
  const store = new SaasStore({ disableDisk: true });
  const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);
  const reg = store.registerUser({ email: 'carol@example.com', fullName: 'Carol', password: 'Password123', nowMs: t0 });
  assert.ok('user' in reg);
  const oldSession = store.createSession(reg.user.id, 'test-agent', t0);
  assert.ok(store.resolveSession(oldSession, t0));

  const expiredToken = store.createPasswordResetToken('carol@example.com', t0);
  assert.ok(expiredToken);
  const afterExpiry = store.consumePasswordResetToken(expiredToken.token, 'NewPass456', t0 + 31 * 60 * 1000);
  assert.deepEqual(afterExpiry, { error: 'INVALID_OR_EXPIRED' });

  const validToken = store.createPasswordResetToken('carol@example.com', t0);
  assert.ok(validToken);
  const okReset = store.consumePasswordResetToken(validToken.token, 'NewPass456', t0 + 5 * 60 * 1000);
  assert.ok('ok' in okReset);
  assert.equal(store.resolveSession(oldSession, t0 + 5 * 60 * 1000), null);
  assert.ok('user' in store.verifyCredentials('carol@example.com', 'NewPass456'));
  assert.deepEqual(store.verifyCredentials('carol@example.com', 'Password123'), { error: 'INVALID_CREDENTIALS' });
});

test('Scenario 7 & 8: Suspended account and unsubscribed user are blocked from Premium access', () => {
  const store = new SaasStore({ disableDisk: true });
  const reg = store.registerUser({ email: 'dave@example.com', fullName: 'Dave', password: 'Password123' });
  assert.ok('user' in reg);
  assert.equal(store.hasActivePremium(reg.user.id), false);

  const claim = store.claimFirstAdmin({ email: 'owner@novexia.test', fullName: 'Owner', password: 'AdminPassword1' });
  assert.ok('user' in claim);
  assert.equal(store.hasActivePremium(claim.user.id), true);

  const doubleClaim = store.claimFirstAdmin({ email: 'hacker@evil.test', fullName: 'Hacker', password: 'Password123' });
  assert.deepEqual(doubleClaim, { error: 'ALREADY_CLAIMED' });

  store.adminSetUserAccountStatus(claim.user, reg.user.id, 'SUSPENDED');
  assert.deepEqual(store.verifyCredentials('dave@example.com', 'Password123'), { error: 'SUSPENDED' });
  assert.equal(store.hasActivePremium(reg.user.id), false);
});

test('Scenario 9 & 10: Wallet validation & unconfigured network refuses invoice creation', () => {
  const store = new SaasStore({ disableDisk: true });
  assert.equal(validateWalletAddress('TRC20', VALID_TRC20_ADDR).valid, true);
  assert.equal(validateWalletAddress('TRC20', '0xinvalid').valid, false);
  assert.equal(validateWalletAddress('BEP20', VALID_EVM_ADDR).valid, true);
  assert.equal(validateWalletAddress('ERC20', 'not-an-address').valid, false);
  assert.equal(validateTxHash('TRC20', TRON_TX).valid, true);
  assert.equal(validateTxHash('BEP20', EVM_TX).valid, true);
  assert.equal(validateTxHash('ERC20', 'short').valid, false);

  const reg = store.registerUser({ email: 'eve@example.com', fullName: 'Eve', password: 'Password123' });
  assert.ok('user' in reg);
  // All wallets start empty/unconfigured (no invented addresses!)
  assert.deepEqual(store.createInvoice(reg.user.id, 'TRC20'), { error: 'NETWORK_UNAVAILABLE' });
});

test('Scenario 11: Real on-chain TRC20 verifier confirms valid 9 USDT transfer and rejects invalid/underpaid', async () => {
  const validFetch = mkMockFetch((url) => {
    if (url.includes('/events')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              event_name: 'Transfer',
              contract_address: OFFICIAL_USDT_CONTRACTS.TRC20.tokenContract,
              block_number: 1000,
              result: { from: 'TFromAddr', to: VALID_TRC20_ADDR, value: '9000000' },
            },
          ],
        }),
      );
    }
    return new Response(JSON.stringify({ block_header: { raw_data: { number: 1025 } } }));
  });

  const ok = await verifyUsdtOnChain({
    network: 'TRC20',
    txHash: TRON_TX,
    expectedRecipient: VALID_TRC20_ADDR,
    expectedAmountUsdt: SUBSCRIPTION_PRICE_USD,
    minConfirmations: 19,
    fetcher: validFetch,
  });
  assert.equal(ok.status, 'CONFIRMED');
  assert.equal(ok.amountUsdt, 9);
  assert.equal(ok.confirmations, 26);

  // Underpaid TRC20 (8.50 USDT)
  const underpaidFetch = mkMockFetch((url) => {
    if (url.includes('/events')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              event_name: 'Transfer',
              contract_address: OFFICIAL_USDT_CONTRACTS.TRC20.tokenContract,
              block_number: 1000,
              result: { from: 'TFromAddr', to: VALID_TRC20_ADDR, value: '8500000' },
            },
          ],
        }),
      );
    }
    return new Response(JSON.stringify({ block_header: { raw_data: { number: 1025 } } }));
  });
  const under = await verifyUsdtOnChain({
    network: 'TRC20',
    txHash: TRON_TX,
    expectedRecipient: VALID_TRC20_ADDR,
    expectedAmountUsdt: 9,
    minConfirmations: 19,
    fetcher: underpaidFetch,
  });
  assert.equal(under.status, 'UNDERPAID');

  // Wrong contract TRC20
  const fakeContractFetch = mkMockFetch(() =>
    new Response(
      JSON.stringify({
        data: [
          {
            event_name: 'Transfer',
            contract_address: 'TFakeTokenContract1111111111111111',
            block_number: 1000,
            result: { from: 'TFromAddr', to: VALID_TRC20_ADDR, value: '9000000' },
          },
        ],
      }),
    ),
  );
  const badC = await verifyUsdtOnChain({
    network: 'TRC20',
    txHash: TRON_TX,
    expectedRecipient: VALID_TRC20_ADDR,
    expectedAmountUsdt: 9,
    minConfirmations: 19,
    fetcher: fakeContractFetch,
  });
  assert.equal(badC.status, 'REJECTED');
});

test('Scenario 12 & 13: Real on-chain BEP20 (18 dec) and ERC20 (6 dec) verification, wrong recipient, unconfirmed & outage', async () => {
  // BEP20 valid 9 * 10^18
  const bepOkFetch = mkMockFetch((_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
    if (body.method === 'eth_getTransactionReceipt') {
      return new Response(
        JSON.stringify({
          result: {
            status: '0x1',
            blockNumber: '0x64',
            logs: [
              {
                address: OFFICIAL_USDT_CONTRACTS.BEP20.tokenContract,
                topics: [ERC20_TRANSFER_TOPIC, padEvmTopic(OTHER_EVM_ADDR), padEvmTopic(VALID_EVM_ADDR)],
                data: encodeUint256(9n * 10n ** 18n),
              },
            ],
          },
        }),
      );
    }
    return new Response(JSON.stringify({ result: '0x80' })); // 29 confirmations
  });
  const bepOk = await verifyUsdtOnChain({
    network: 'BEP20',
    txHash: EVM_TX,
    expectedRecipient: VALID_EVM_ADDR,
    expectedAmountUsdt: 9,
    minConfirmations: 15,
    fetcher: bepOkFetch,
  });
  assert.equal(bepOk.status, 'CONFIRMED');
  assert.equal(bepOk.amountUsdt, 9);

  // ERC20 wrong recipient
  const ercWrongRec = mkMockFetch((_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
    if (body.method === 'eth_getTransactionReceipt') {
      return new Response(
        JSON.stringify({
          result: {
            status: '0x1',
            blockNumber: '0x64',
            logs: [
              {
                address: OFFICIAL_USDT_CONTRACTS.ERC20.tokenContract,
                topics: [ERC20_TRANSFER_TOPIC, padEvmTopic(OTHER_EVM_ADDR), padEvmTopic(OTHER_EVM_ADDR)],
                data: encodeUint256(9_000_000n),
              },
            ],
          },
        }),
      );
    }
    return new Response(JSON.stringify({ result: '0x80' }));
  });
  const wr = await verifyUsdtOnChain({
    network: 'ERC20',
    txHash: EVM_TX,
    expectedRecipient: VALID_EVM_ADDR,
    expectedAmountUsdt: 9,
    minConfirmations: 12,
    fetcher: ercWrongRec,
  });
  assert.equal(wr.status, 'REJECTED');

  // ERC20 low confirmations -> PENDING_VERIFICATION
  const ercLowConf = mkMockFetch((_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
    if (body.method === 'eth_getTransactionReceipt') {
      return new Response(
        JSON.stringify({
          result: {
            status: '0x1',
            blockNumber: '0x64',
            logs: [
              {
                address: OFFICIAL_USDT_CONTRACTS.ERC20.tokenContract,
                topics: [ERC20_TRANSFER_TOPIC, padEvmTopic(OTHER_EVM_ADDR), padEvmTopic(VALID_EVM_ADDR)],
                data: encodeUint256(9_000_000n),
              },
            ],
          },
        }),
      );
    }
    return new Response(JSON.stringify({ result: '0x66' })); // 3 confirmations < 12
  });
  const lc = await verifyUsdtOnChain({
    network: 'ERC20',
    txHash: EVM_TX,
    expectedRecipient: VALID_EVM_ADDR,
    expectedAmountUsdt: 9,
    minConfirmations: 12,
    fetcher: ercLowConf,
  });
  assert.equal(lc.status, 'PENDING_VERIFICATION');

  // API Outage -> PENDING_VERIFICATION (never fake confirm)
  const outageFetch = mkMockFetch(() => new Response('Service Unavailable', { status: 503 }));
  const out = await verifyUsdtOnChain({
    network: 'ERC20',
    txHash: EVM_TX,
    expectedRecipient: VALID_EVM_ADDR,
    expectedAmountUsdt: 9,
    minConfirmations: 12,
    fetcher: outageFetch,
  });
  assert.equal(out.status, 'PENDING_VERIFICATION');
});

test('Scenario 14–20: Duplicate txHash anti-double-spend, idempotent 30d activation, auto-expiry, renewal, admin audit & stats', () => {
  const store = new SaasStore({ disableDisk: true });
  const t0 = Date.UTC(2026, 2, 1, 10, 0, 0);
  const admin = store.claimFirstAdmin({ email: 'admin@novexia.test', fullName: 'Admin', password: 'AdminPassword1' });
  assert.ok('user' in admin);
  store.updateWallet('TRC20', { address: VALID_TRC20_ADDR, enabled: true, minConfirmations: 19 }, admin.user);

  const u1 = store.registerUser({ email: 'u1@example.com', fullName: 'User One', password: 'Password123', nowMs: t0 });
  const u2 = store.registerUser({ email: 'u2@example.com', fullName: 'User Two', password: 'Password123', nowMs: t0 });
  assert.ok('user' in u1 && 'user' in u2);

  const inv1 = store.createInvoice(u1.user.id, 'TRC20', t0);
  const inv2 = store.createInvoice(u2.user.id, 'TRC20', t0);
  assert.ok('invoice' in inv1 && 'invoice' in inv2);

  // Confirm u1
  const rec1 = store.recordPaymentVerification({
    invoiceId: inv1.invoice.id,
    network: 'TRC20',
    txHash: TRON_TX,
    fromAddress: 'TFrom',
    toAddress: VALID_TRC20_ADDR,
    amountUsdt: 9,
    confirmations: 25,
    blockNumber: 1000,
    status: 'CONFIRMED',
    summary: 'OK',
    nowMs: t0,
  });
  assert.equal(rec1.ok, true);
  assert.equal(rec1.subscription.isPremiumActive, true);
  assert.equal(rec1.subscription.expiresAtMs, t0 + SUBSCRIPTION_DURATION_MS);

  // Idempotent retry on same invoice MUST NOT add another 30 days
  const rec1Retry = store.recordPaymentVerification({
    invoiceId: inv1.invoice.id,
    network: 'TRC20',
    txHash: TRON_TX,
    fromAddress: 'TFrom',
    toAddress: VALID_TRC20_ADDR,
    amountUsdt: 9,
    confirmations: 30,
    blockNumber: 1000,
    status: 'CONFIRMED',
    summary: 'OK',
    nowMs: t0 + 10_000,
  });
  assert.equal(rec1Retry.ok, true);
  assert.equal(rec1Retry.subscription.expiresAtMs, t0 + SUBSCRIPTION_DURATION_MS);

  // Double-spend attempt by u2 with SAME txHash must be rejected!
  const dup = store.recordPaymentVerification({
    invoiceId: inv2.invoice.id,
    network: 'TRC20',
    txHash: TRON_TX,
    fromAddress: 'TFrom',
    toAddress: VALID_TRC20_ADDR,
    amountUsdt: 9,
    confirmations: 30,
    blockNumber: 1000,
    status: 'CONFIRMED',
    summary: 'OK',
    nowMs: t0 + 20_000,
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.duplicate, true);
  assert.equal(store.hasActivePremium(u2.user.id, t0 + 20_000), false);

  // Expiring soon alert at day 28
  const day28 = t0 + 28 * 24 * 60 * 60 * 1000;
  const subDay28 = store.getSubscription(u1.user.id, day28);
  assert.equal(subDay28.isPremiumActive, true);
  assert.equal(subDay28.isExpiringSoon, true);

  // Auto-expiration after day 30
  const day31 = t0 + 31 * 24 * 60 * 60 * 1000;
  const expiredSub = store.getSubscription(u1.user.id, day31);
  assert.equal(expiredSub.status, 'EXPIRED');
  assert.equal(expiredSub.isPremiumActive, false);
  assert.equal(store.hasActivePremium(u1.user.id, day31), false);

  // Renewal extends 30 days from day31
  const invRenew = store.createInvoice(u1.user.id, 'TRC20', day31);
  assert.ok('invoice' in invRenew);
  const renewed = store.recordPaymentVerification({
    invoiceId: invRenew.invoice.id,
    network: 'TRC20',
    txHash: 'c'.repeat(64),
    fromAddress: 'TFrom',
    toAddress: VALID_TRC20_ADDR,
    amountUsdt: 9,
    confirmations: 25,
    blockNumber: 2000,
    status: 'CONFIRMED',
    summary: 'Renewed',
    nowMs: day31,
  });
  assert.equal(renewed.ok, true);
  assert.equal(renewed.subscription.expiresAtMs, day31 + SUBSCRIPTION_DURATION_MS);

  // Manual admin extension + stats + audit logs
  const ext = store.adminUpdateSubscription(admin.user, u2.user.id, { action: 'ACTIVATE', days: 15, note: 'Promo VIP' }, day31);
  assert.ok(ext && ext.isPremiumActive);
  assert.equal(ext.daysRemaining, 15);
  assert.equal(ext.adminNote, 'Promo VIP');

  const stats = store.adminGetStats(day31);
  assert.equal(stats.totalClients, 2);
  assert.equal(stats.activePremium, 2);
  assert.equal(stats.confirmedPayments, 2);
  assert.equal(stats.totalRevenueUsdt, 18);

  const logs = store.adminListAuditLogs();
  assert.ok(logs.some((l) => l.action === 'ADMIN_CLAIMED'));
  assert.ok(logs.some((l) => l.action === 'WALLET_UPDATED'));
  assert.ok(logs.some((l) => l.action === 'SUB_ACTIVATE'));
});
