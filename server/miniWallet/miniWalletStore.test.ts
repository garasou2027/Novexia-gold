import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { MiniWalletStore } from './miniWalletStore.ts';

function makeTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-miniwallet-'));
  const file = path.join(dir, 'mini_wallets.json');
  return { store: new MiniWalletStore(file), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe('MiniWalletStore', () => {
  it('keeps deposit pending until admin approval and credits exact cents', () => {
    const { store, cleanup } = makeTempStore();
    try {
      const dep = store.createDepositRequest({
        userId: 'u1',
        userEmail: 'alice@example.com',
        userName: 'Alice',
        amountUsdt: 125.45,
        network: 'TRC20',
        address: 'TExampleDepositAddr12345',
        txRef: 'tx123',
      });
      assert.equal(dep.wallet.balanceUsdt, 0);
      assert.equal(dep.transaction.status, 'PENDING');

      const approved = store.reviewTransaction({
        txId: dep.transaction.id,
        decision: 'APPROVE',
        adminEmail: 'admin@example.com',
      });
      assert.equal(approved.wallet.balanceUsdt, 125.45);
      assert.equal(approved.wallet.totalDepositedUsdt, 125.45);
    } finally {
      cleanup();
    }
  });

  it('prevents double-withdrawal and refunds balance on rejection', () => {
    const { store, cleanup } = makeTempStore();
    try {
      store.adminAdjustBalance({
        userId: 'u1',
        userEmail: 'alice@example.com',
        userName: 'Alice',
        direction: 'CREDIT',
        amountUsdt: 100,
        adminEmail: 'admin@example.com',
      });

      const wd = store.createWithdrawalRequest({
        userId: 'u1',
        userEmail: 'alice@example.com',
        userName: 'Alice',
        amountUsdt: 70,
        network: 'BEP20',
        destinationAddress: '0x1234567890abcdef1234567890abcdef12345678',
      });
      assert.equal(wd.wallet.balanceUsdt, 30);
      assert.equal(wd.wallet.pendingWithdrawalUsdt, 70);

      assert.throws(() => {
        store.createWithdrawalRequest({
          userId: 'u1',
          userEmail: 'alice@example.com',
          userName: 'Alice',
          amountUsdt: 40,
          network: 'BEP20',
          destinationAddress: '0x1234567890abcdef1234567890abcdef12345678',
        });
      }, /insuffisant/i);

      const rejected = store.reviewTransaction({
        txId: wd.transaction.id,
        decision: 'REJECT',
        adminEmail: 'admin@example.com',
      });
      assert.equal(rejected.wallet.balanceUsdt, 100);
      assert.equal(rejected.wallet.pendingWithdrawalUsdt, 0);
    } finally {
      cleanup();
    }
  });

  it('isolates balances per user in admin overview', () => {
    const { store, cleanup } = makeTempStore();
    try {
      store.adminAdjustBalance({
        userId: 'u1',
        userEmail: 'a@example.com',
        userName: 'Alice',
        direction: 'CREDIT',
        amountUsdt: 50,
        adminEmail: 'admin@example.com',
      });
      const ov = store.getAdminOverview([
        { id: 'u1', email: 'a@example.com', fullName: 'Alice' },
        { id: 'u2', email: 'b@example.com', fullName: 'Bob' },
      ]);
      assert.equal(ov.wallets.length, 2);
      assert.equal(ov.wallets.find((w) => w.userId === 'u1')?.balanceUsdt, 50);
      assert.equal(ov.wallets.find((w) => w.userId === 'u2')?.balanceUsdt, 0);
    } finally {
      cleanup();
    }
  });
});
