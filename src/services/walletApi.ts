import { getAuthHeaders } from './saasApi.ts';
import {
  apiUrl,
  classifyFetchFailure,
  fetchWithRetry,
  getFetchCredentials,
  parseJsonResponseSafely,
} from '../config/apiConfig.ts';
import type {
  RegisteredPublicWalletDto,
  SignedTronTransactionPayload,
  TronAccountBalancesDto,
  TronDepositsResponseDto,
  TronTxRecordDto,
  TronTxStatus,
  WalletAdminOverviewDto,
  WalletCommissionConfigDto,
  WalletProviderHealthDto,
  WalletPublicConfigDto,
  WalletSecurityAlertDto,
  WithdrawPrepareResponseDto,
} from '../wallet/types.ts';

async function fetchWalletJson<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = 15_000,
): Promise<T> {
  const fullUrl = apiUrl(url);
  let response: Response;
  try {
    response = await fetchWithRetry(
      fullUrl,
      {
        ...init,
        credentials: getFetchCredentials(),
        headers: {
          Accept: 'application/json',
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...getAuthHeaders(),
          ...(init?.headers ?? {}),
        },
      },
      { timeoutMs, retries: init?.method === 'POST' || init?.method === 'PUT' ? 0 : 1 },
    );
  } catch (err) {
    throw classifyFetchFailure(err);
  }

  const data = await parseJsonResponseSafely<
    T & { error?: string; message?: string; retryAfterSec?: number }
  >(response);

  if (!response.ok) {
    throw new Error(
      data.message || data.error || `Wallet API error (HTTP ${response.status}).`,
    );
  }
  return data;
}

export const walletApi = {
  getConfig(): Promise<WalletPublicConfigDto> {
    return fetchWalletJson<WalletPublicConfigDto>('/api/wallet/config');
  },

  getHealth(force = false): Promise<WalletProviderHealthDto> {
    return fetchWalletJson<WalletProviderHealthDto>(
      `/api/wallet/health${force ? '?force=1' : ''}`,
    );
  },

  registerPublicWallet(
    address: string,
    label?: string,
  ): Promise<{ wallet: RegisteredPublicWalletDto; created: boolean }> {
    return fetchWalletJson('/api/wallet/register', {
      method: 'POST',
      body: JSON.stringify({ address, label }),
    });
  },

  listMyWallets(): Promise<{
    network: string;
    isTestnet: boolean;
    wallets: RegisteredPublicWalletDto[];
  }> {
    return fetchWalletJson('/api/wallet/my-wallets');
  },

  getBalances(address: string, force = false): Promise<TronAccountBalancesDto> {
    const qs = new URLSearchParams({ address });
    if (force) qs.set('force', '1');
    return fetchWalletJson(`/api/wallet/balances?${qs.toString()}`);
  },

  getDeposits(address: string, force = false): Promise<TronDepositsResponseDto> {
    const qs = new URLSearchParams({ address });
    if (force) qs.set('force', '1');
    return fetchWalletJson(`/api/wallet/deposits?${qs.toString()}`);
  },

  prepareWithdrawal(params: {
    from: string;
    to: string;
    amountUsdt: string;
  }): Promise<WithdrawPrepareResponseDto> {
    return fetchWalletJson('/api/wallet/withdraw/prepare', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  broadcastWithdrawal(params: {
    signedTx: SignedTronTransactionPayload;
    from: string;
    to: string;
    amountUnits: string;
    feeTrxEstimated: number;
  }): Promise<{
    success: boolean;
    duplicate: boolean;
    txId: string;
    errorMessage: string | null;
    record: TronTxRecordDto;
  }> {
    return fetchWalletJson('/api/wallet/withdraw/broadcast', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  getTxStatus(txId: string): Promise<{
    txId: string;
    status: TronTxStatus;
    blockNumber: number | null;
    confirmedAtUtc: string | null;
    errorMessage: string | null;
    network: string;
    isTestnet: boolean;
  }> {
    return fetchWalletJson(`/api/wallet/tx/${encodeURIComponent(txId)}`);
  },

  listTransactions(): Promise<{
    network: string;
    isTestnet: boolean;
    transactions: TronTxRecordDto[];
  }> {
    return fetchWalletJson('/api/wallet/transactions');
  },

  getAdminOverview(): Promise<WalletAdminOverviewDto> {
    return fetchWalletJson('/api/wallet/admin/overview');
  },

  updateAdminCommission(payload: {
    enabled: boolean;
    percent: number;
    minFeeUsdt: number;
    feeRecipientAddress: string;
    legalAuthorizationConfirmed: boolean;
  }): Promise<{ commission: WalletCommissionConfigDto }> {
    return fetchWalletJson('/api/wallet/admin/commission', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  resolveAdminAlert(alertId: string): Promise<{ alert: WalletSecurityAlertDto }> {
    return fetchWalletJson('/api/wallet/admin/alerts/resolve', {
      method: 'POST',
      body: JSON.stringify({ alertId }),
    });
  },
};
