import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type MiniWalletNetwork = 'TRC20' | 'BEP20' | 'ERC20' | 'INTERNAL';
export type MiniWalletTxType = 'DEPOSIT' | 'WITHDRAWAL' | 'ADMIN_CREDIT' | 'ADMIN_DEBIT';
export type MiniWalletTxStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface UserMiniWalletBalance {
  userId: string;
  userEmail: string;
  userName: string;
  balanceCents: number;
  pendingWithdrawalCents: number;
  totalDepositedCents: number;
  totalWithdrawnCents: number;
  updatedAtUtc: string;
}

export interface MiniWalletTransaction {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  type: MiniWalletTxType;
  amountCents: number;
  network: MiniWalletNetwork;
  address: string;
  txRef: string;
  status: MiniWalletTxStatus;
  balanceBeforeCents: number;
  balanceAfterCents: number;
  note: string;
  reviewedBy: string | null;
  reviewedAtUtc: string | null;
  createdAtUtc: string;
}

export interface MiniWalletBalanceDto {
  userId: string;
  userEmail: string;
  userName: string;
  balanceUsdt: number;
  pendingWithdrawalUsdt: number;
  totalDepositedUsdt: number;
  totalWithdrawnUsdt: number;
  updatedAtUtc: string;
}

export interface MiniWalletTransactionDto {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  type: MiniWalletTxType;
  amountUsdt: number;
  network: MiniWalletNetwork;
  address: string;
  txRef: string;
  status: MiniWalletTxStatus;
  balanceBeforeUsdt: number;
  balanceAfterUsdt: number;
  note: string;
  reviewedBy: string | null;
  reviewedAtUtc: string | null;
  createdAtUtc: string;
}

interface MiniWalletDb {
  version: 1;
  balances: Record<string, UserMiniWalletBalance>;
  transactions: MiniWalletTransaction[];
}

const MAX_AMOUNT_CENTS = 100_000_000; // 1,000,000.00 USDT cap per operation
const MAX_TRANSACTIONS = 2000;

export function toCents(amountUsdt: number): number {
  if (!Number.isFinite(amountUsdt)) return NaN;
  return Math.round(amountUsdt * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

function toBalanceDto(b: UserMiniWalletBalance): MiniWalletBalanceDto {
  return {
    userId: b.userId,
    userEmail: b.userEmail,
    userName: b.userName,
    balanceUsdt: fromCents(b.balanceCents),
    pendingWithdrawalUsdt: fromCents(b.pendingWithdrawalCents),
    totalDepositedUsdt: fromCents(b.totalDepositedCents),
    totalWithdrawnUsdt: fromCents(b.totalWithdrawnCents),
    updatedAtUtc: b.updatedAtUtc,
  };
}

function toTxDto(t: MiniWalletTransaction): MiniWalletTransactionDto {
  return {
    id: t.id,
    userId: t.userId,
    userEmail: t.userEmail,
    userName: t.userName,
    type: t.type,
    amountUsdt: fromCents(t.amountCents),
    network: t.network,
    address: t.address,
    txRef: t.txRef,
    status: t.status,
    balanceBeforeUsdt: fromCents(t.balanceBeforeCents),
    balanceAfterUsdt: fromCents(t.balanceAfterCents),
    note: t.note,
    reviewedBy: t.reviewedBy,
    reviewedAtUtc: t.reviewedAtUtc,
    createdAtUtc: t.createdAtUtc,
  };
}

export class MiniWalletStore {
  private readonly filePath: string;
  private db: MiniWalletDb;

  constructor(filePath: string = path.resolve(process.cwd(), 'data', 'mini_wallets.json')) {
    this.filePath = filePath;
    this.db = this.load();
  }

  private load(): MiniWalletDb {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<MiniWalletDb>;
        if (parsed && typeof parsed === 'object' && parsed.balances && Array.isArray(parsed.transactions)) {
          return {
            version: 1,
            balances: parsed.balances,
            transactions: parsed.transactions,
          };
        }
      }
    } catch {
      // Corrupt or unreadable file falls back cleanly to empty state in memory
    }
    return { version: 1, balances: {}, transactions: [] };
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  private ensureBalance(userId: string, userEmail: string, userName: string): UserMiniWalletBalance {
    const existing = this.db.balances[userId];
    if (existing) {
      if (userEmail) existing.userEmail = userEmail;
      if (userName) existing.userName = userName;
      return existing;
    }
    const created: UserMiniWalletBalance = {
      userId,
      userEmail,
      userName,
      balanceCents: 0,
      pendingWithdrawalCents: 0,
      totalDepositedCents: 0,
      totalWithdrawnCents: 0,
      updatedAtUtc: new Date().toISOString(),
    };
    this.db.balances[userId] = created;
    return created;
  }

  private pushTx(tx: MiniWalletTransaction): void {
    this.db.transactions.unshift(tx);
    if (this.db.transactions.length > MAX_TRANSACTIONS) {
      this.db.transactions.length = MAX_TRANSACTIONS;
    }
  }

  private nextId(): string {
    return `mw_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
  }

  getUserSummary(userId: string, userEmail: string, userName: string): {
    wallet: MiniWalletBalanceDto;
    transactions: MiniWalletTransactionDto[];
  } {
    const bal = this.ensureBalance(userId, userEmail, userName);
    const txs = this.db.transactions
      .filter((t) => t.userId === userId)
      .slice(0, 50)
      .map(toTxDto);
    return { wallet: toBalanceDto(bal), transactions: txs };
  }

  createDepositRequest(input: {
    userId: string;
    userEmail: string;
    userName: string;
    amountUsdt: number;
    network: 'TRC20' | 'BEP20' | 'ERC20';
    address: string;
    txRef?: string;
    note?: string;
  }): { wallet: MiniWalletBalanceDto; transaction: MiniWalletTransactionDto } {
    const cents = toCents(input.amountUsdt);
    if (!Number.isInteger(cents) || cents <= 0 || cents > MAX_AMOUNT_CENTS) {
      throw new Error('Montant de dépôt invalide (doit être compris entre 0.01 et 1 000 000 USDT).');
    }
    const bal = this.ensureBalance(input.userId, input.userEmail, input.userName);
    const now = new Date().toISOString();
    const tx: MiniWalletTransaction = {
      id: this.nextId(),
      userId: input.userId,
      userEmail: input.userEmail,
      userName: input.userName,
      type: 'DEPOSIT',
      amountCents: cents,
      network: input.network,
      address: input.address.trim().slice(0, 128),
      txRef: (input.txRef ?? '').trim().slice(0, 128),
      status: 'PENDING',
      balanceBeforeCents: bal.balanceCents,
      balanceAfterCents: bal.balanceCents,
      note: (input.note ?? 'Demande de dépôt en attente de validation admin.').trim().slice(0, 300),
      reviewedBy: null,
      reviewedAtUtc: null,
      createdAtUtc: now,
    };
    bal.updatedAtUtc = now;
    this.pushTx(tx);
    this.persist();
    return { wallet: toBalanceDto(bal), transaction: toTxDto(tx) };
  }

  createWithdrawalRequest(input: {
    userId: string;
    userEmail: string;
    userName: string;
    amountUsdt: number;
    network: 'TRC20' | 'BEP20' | 'ERC20';
    destinationAddress: string;
    note?: string;
  }): { wallet: MiniWalletBalanceDto; transaction: MiniWalletTransactionDto } {
    const cents = toCents(input.amountUsdt);
    if (!Number.isInteger(cents) || cents <= 0 || cents > MAX_AMOUNT_CENTS) {
      throw new Error('Montant de retrait invalide (doit être compris entre 0.01 et 1 000 000 USDT).');
    }
    const dest = input.destinationAddress.trim();
    if (dest.length < 12 || dest.length > 128) {
      throw new Error('Adresse de retrait invalide.');
    }

    const bal = this.ensureBalance(input.userId, input.userEmail, input.userName);
    if (cents > bal.balanceCents) {
      throw new Error(
        `Solde insuffisant (disponible : ${fromCents(bal.balanceCents).toFixed(2)} USDT).`,
      );
    }

    const now = new Date().toISOString();
    const before = bal.balanceCents;
    bal.balanceCents -= cents;
    bal.pendingWithdrawalCents += cents;
    bal.updatedAtUtc = now;

    const tx: MiniWalletTransaction = {
      id: this.nextId(),
      userId: input.userId,
      userEmail: input.userEmail,
      userName: input.userName,
      type: 'WITHDRAWAL',
      amountCents: cents,
      network: input.network,
      address: dest,
      txRef: '',
      status: 'PENDING',
      balanceBeforeCents: before,
      balanceAfterCents: bal.balanceCents,
      note: (input.note ?? 'Demande de retrait en attente de validation admin.').trim().slice(0, 300),
      reviewedBy: null,
      reviewedAtUtc: null,
      createdAtUtc: now,
    };
    this.pushTx(tx);
    this.persist();
    return { wallet: toBalanceDto(bal), transaction: toTxDto(tx) };
  }

  reviewTransaction(input: {
    txId: string;
    decision: 'APPROVE' | 'REJECT';
    adminEmail: string;
    note?: string;
  }): { wallet: MiniWalletBalanceDto; transaction: MiniWalletTransactionDto } {
    const tx = this.db.transactions.find((t) => t.id === input.txId);
    if (!tx) throw new Error('Transaction introuvable.');
    if (tx.status !== 'PENDING') {
      throw new Error('Cette transaction a déjà été traitée.');
    }

    const bal = this.ensureBalance(tx.userId, tx.userEmail, tx.userName);
    const now = new Date().toISOString();
    const before = bal.balanceCents;

    if (tx.type === 'DEPOSIT') {
      if (input.decision === 'APPROVE') {
        bal.balanceCents += tx.amountCents;
        bal.totalDepositedCents += tx.amountCents;
        tx.status = 'APPROVED';
      } else {
        tx.status = 'REJECTED';
      }
    } else if (tx.type === 'WITHDRAWAL') {
      bal.pendingWithdrawalCents = Math.max(0, bal.pendingWithdrawalCents - tx.amountCents);
      if (input.decision === 'APPROVE') {
        bal.totalWithdrawnCents += tx.amountCents;
        tx.status = 'APPROVED';
      } else {
        bal.balanceCents += tx.amountCents;
        tx.status = 'REJECTED';
      }
    } else {
      throw new Error('Ce type de transaction ne nécessite pas de validation.');
    }

    bal.updatedAtUtc = now;
    tx.balanceBeforeCents = before;
    tx.balanceAfterCents = bal.balanceCents;
    tx.reviewedBy = input.adminEmail;
    tx.reviewedAtUtc = now;
    if (input.note && input.note.trim()) {
      tx.note = input.note.trim().slice(0, 300);
    }

    this.persist();
    return { wallet: toBalanceDto(bal), transaction: toTxDto(tx) };
  }

  adminAdjustBalance(input: {
    userId: string;
    userEmail: string;
    userName: string;
    direction: 'CREDIT' | 'DEBIT';
    amountUsdt: number;
    adminEmail: string;
    note?: string;
  }): { wallet: MiniWalletBalanceDto; transaction: MiniWalletTransactionDto } {
    const cents = toCents(input.amountUsdt);
    if (!Number.isInteger(cents) || cents <= 0 || cents > MAX_AMOUNT_CENTS) {
      throw new Error('Montant invalide (0.01 à 1 000 000 USDT).');
    }

    const bal = this.ensureBalance(input.userId, input.userEmail, input.userName);
    if (input.direction === 'DEBIT' && cents > bal.balanceCents) {
      throw new Error(
        `Impossible de débiter plus que le solde disponible (${fromCents(bal.balanceCents).toFixed(2)} USDT).`,
      );
    }

    const now = new Date().toISOString();
    const before = bal.balanceCents;
    if (input.direction === 'CREDIT') {
      bal.balanceCents += cents;
      bal.totalDepositedCents += cents;
    } else {
      bal.balanceCents -= cents;
      bal.totalWithdrawnCents += cents;
    }
    bal.updatedAtUtc = now;

    const tx: MiniWalletTransaction = {
      id: this.nextId(),
      userId: input.userId,
      userEmail: input.userEmail,
      userName: input.userName,
      type: input.direction === 'CREDIT' ? 'ADMIN_CREDIT' : 'ADMIN_DEBIT',
      amountCents: cents,
      network: 'INTERNAL',
      address: '',
      txRef: '',
      status: 'APPROVED',
      balanceBeforeCents: before,
      balanceAfterCents: bal.balanceCents,
      note: (
        input.note ||
        (input.direction === 'CREDIT' ? 'Crédit manuel administrateur.' : 'Débit manuel administrateur.')
      )
        .trim()
        .slice(0, 300),
      reviewedBy: input.adminEmail,
      reviewedAtUtc: now,
      createdAtUtc: now,
    };
    this.pushTx(tx);
    this.persist();
    return { wallet: toBalanceDto(bal), transaction: toTxDto(tx) };
  }

  getAdminOverview(knownUsers: Array<{ id: string; email: string; fullName: string }>): {
    wallets: MiniWalletBalanceDto[];
    pendingTransactions: MiniWalletTransactionDto[];
    recentTransactions: MiniWalletTransactionDto[];
  } {
    const map = new Map<string, MiniWalletBalanceDto>();
    for (const u of knownUsers) {
      const existing = this.db.balances[u.id];
      map.set(
        u.id,
        existing
          ? toBalanceDto({ ...existing, userEmail: u.email, userName: u.fullName })
          : {
              userId: u.id,
              userEmail: u.email,
              userName: u.fullName,
              balanceUsdt: 0,
              pendingWithdrawalUsdt: 0,
              totalDepositedUsdt: 0,
              totalWithdrawnUsdt: 0,
              updatedAtUtc: '',
            },
      );
    }
    for (const bal of Object.values(this.db.balances)) {
      if (!map.has(bal.userId)) {
        map.set(bal.userId, toBalanceDto(bal));
      }
    }

    const wallets = Array.from(map.values()).sort(
      (a, b) => b.balanceUsdt - a.balanceUsdt || a.userEmail.localeCompare(b.userEmail),
    );
    const pendingTransactions = this.db.transactions
      .filter((t) => t.status === 'PENDING')
      .map(toTxDto);
    const recentTransactions = this.db.transactions.slice(0, 100).map(toTxDto);

    return { wallets, pendingTransactions, recentTransactions };
  }
}

export const miniWalletStore = new MiniWalletStore();
