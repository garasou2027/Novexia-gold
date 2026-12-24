import {
  ALLOWED_TRON_RPC_HOSTS,
  TRON_MAINNET_TEMPLATE,
  TRON_NILE_CONFIG,
  TRON_SUN_PER_TRX,
  explorerTxUrl,
  isOfficialUsdtContract,
} from '../../src/wallet/config.ts';
import {
  encodeTrc20TransferParameter,
  formatUnitsToUsdt,
  isValidTronAddress,
  tronBase58ToHex,
  tronHexToBase58,
} from '../../src/wallet/cryptoEngine.ts';
import type {
  ProviderAvailability,
  SignedTronTransactionPayload,
  TronAccountBalancesDto,
  TronDepositItemDto,
  TronDepositsResponseDto,
  TronFeeEstimateDto,
  TronNetworkConfig,
  TronNetworkId,
  TronTxStatus,
  UnsignedTronTransactionPayload,
  WalletProviderHealthDto,
} from '../../src/wallet/types.ts';

export interface TronBroadcastResult {
  success: boolean;
  txId: string;
  errorMessage: string | null;
}

export interface TronTxLookupResult {
  txId: string;
  status: TronTxStatus;
  blockNumber: number | null;
  confirmedAtUtc: string | null;
  errorMessage: string | null;
}

/**
 * Pluggable TRON blockchain provider adapter.
 * Allows swapping public endpoints, private full nodes, or TronGrid Pro without rewriting the wallet.
 */
export interface TronProviderAdapter {
  readonly name: string;
  readonly network: TronNetworkConfig;
  getHealth(force?: boolean): Promise<WalletProviderHealthDto>;
  getAccountBalances(address: string, force?: boolean): Promise<TronAccountBalancesDto>;
  getIncomingTrc20Transfers(
    address: string,
    knownTxIds: Set<string>,
    limit?: number,
    force?: boolean,
  ): Promise<TronDepositsResponseDto>;
  estimateTrc20Transfer(
    from: string,
    to: string,
    amountUnits: bigint,
  ): Promise<TronFeeEstimateDto>;
  buildUnsignedTrc20Transfer(
    from: string,
    to: string,
    amountUnits: bigint,
  ): Promise<UnsignedTronTransactionPayload>;
  broadcastSignedTransaction(
    signedTx: SignedTronTransactionPayload,
  ): Promise<TronBroadcastResult>;
  getTransactionStatus(txId: string): Promise<TronTxLookupResult>;
}

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

export interface TronGridAdapterOptions {
  network?: TronNetworkConfig;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  balanceCacheTtlMs?: number;
  transferCacheTtlMs?: number;
  healthCacheTtlMs?: number;
  maxRetries?: number;
  now?: () => number;
}

function assertAllowedTronRpcUrl(baseUrl: string): URL {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('TRON RPC endpoint must use HTTPS.');
  }
  if (!ALLOWED_TRON_RPC_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`TRON RPC host not allowlisted: ${parsed.hostname}`);
  }
  return parsed;
}

export function resolveActiveTronNetworkFromEnv(env: NodeJS.ProcessEnv = process.env): TronNetworkConfig {
  const requested = (env.TRON_NETWORK || 'nile').trim().toLowerCase();
  const mainnetExplicitlyEnabled = (env.TRON_MAINNET_ENABLED || 'false').trim().toLowerCase() === 'true';

  // Hard safety guard: Mainnet stays locked unless explicitly requested AND enabled by env flag.
  if (requested === 'mainnet' && mainnetExplicitlyEnabled) {
    const rpc = (env.TRON_MAINNET_RPC_URL || TRON_MAINNET_TEMPLATE.rpcBaseUrl).trim().replace(/\/$/, '');
    assertAllowedTronRpcUrl(rpc);
    return {
      ...TRON_MAINNET_TEMPLATE,
      enabled: true,
      rpcBaseUrl: rpc,
      usdtContractAddress: (env.TRON_MAINNET_USDT_CONTRACT || TRON_MAINNET_TEMPLATE.usdtContractAddress).trim(),
    };
  }

  const nileRpc = (env.TRON_NILE_RPC_URL || TRON_NILE_CONFIG.rpcBaseUrl).trim().replace(/\/$/, '');
  assertAllowedTronRpcUrl(nileRpc);
  return {
    ...TRON_NILE_CONFIG,
    rpcBaseUrl: nileRpc,
    usdtContractAddress: (env.TRON_NILE_USDT_CONTRACT || TRON_NILE_CONFIG.usdtContractAddress).trim(),
  };
}

export class TronProviderError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterSec?: number;

  constructor(code: string, message: string, status = 502, retryAfterSec?: number) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

function parseHexOrDecBigInt(val: unknown): bigint {
  if (typeof val === 'bigint') return val;
  if (typeof val === 'number' && Number.isFinite(val)) return BigInt(Math.trunc(val));
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return 0n;
    if (/^0x[0-9a-f]+$/i.test(trimmed)) return BigInt(trimmed);
    if (/^[0-9a-f]{64}$/i.test(trimmed)) return BigInt(`0x${trimmed}`);
    if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
  }
  return 0n;
}

export class TronGridPublicAdapter implements TronProviderAdapter {
  readonly name: string;
  readonly network: TronNetworkConfig;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly balanceCacheTtlMs: number;
  private readonly transferCacheTtlMs: number;
  private readonly healthCacheTtlMs: number;
  private readonly maxRetries: number;
  private readonly now: () => number;
  private readonly endpointHost: string;

  private balanceCache = new Map<string, CacheEntry<TronAccountBalancesDto>>();
  private transferCache = new Map<string, CacheEntry<TronDepositsResponseDto>>();
  private healthCache: CacheEntry<WalletProviderHealthDto> | null = null;

  private rateLimitedUntilMs = 0;
  private cacheHits = 0;
  private cacheMisses = 0;
  private rateLimitHits = 0;
  private lastError: string | null = null;
  private lastAvailability: ProviderAvailability = 'ONLINE';
  private lastLatencyMs: number | null = null;
  private lastBlockNumber: number | null = null;

  constructor(options: TronGridAdapterOptions = {}) {
    this.network = options.network ?? resolveActiveTronNetworkFromEnv();
    const parsedUrl = assertAllowedTronRpcUrl(this.network.rpcBaseUrl);
    this.endpointHost = parsedUrl.hostname;
    this.name = `TronGrid (${this.network.isTestnet ? 'Nile Testnet' : 'Mainnet'})`;
    this.apiKey = (options.apiKey ?? process.env.TRONGRID_API_KEY ?? '').trim();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.balanceCacheTtlMs = options.balanceCacheTtlMs ?? 12_000;
    this.transferCacheTtlMs = options.transferCacheTtlMs ?? 15_000;
    this.healthCacheTtlMs = options.healthCacheTtlMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 1;
    this.now = options.now ?? (() => Date.now());
  }

  private getHeaders(hasJsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (hasJsonBody) headers['Content-Type'] = 'application/json';
    if (this.apiKey) headers['TRON-PRO-API-KEY'] = this.apiKey;
    return headers;
  }

  private checkCooldown(): void {
    const nowMs = this.now();
    if (this.rateLimitedUntilMs > nowMs) {
      const retryAfterSec = Math.max(1, Math.ceil((this.rateLimitedUntilMs - nowMs) / 1000));
      throw new TronProviderError(
        'RATE_LIMITED',
        `Public TRON endpoint is rate-limited. Retry in ${retryAfterSec}s.`,
        429,
        retryAfterSec,
      );
    }
  }

  private async requestJson<T>(
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown; retryable: boolean },
  ): Promise<T> {
    this.checkCooldown();
    const url = `${this.network.rpcBaseUrl.replace(/\/$/, '')}${path}`;
    const attempts = init.retryable ? this.maxRetries + 1 : 1;
    let lastErr: unknown;

    for (let attempt = 0; attempt < attempts; attempt++) {
      const started = this.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url, {
          method: init.method,
          headers: this.getHeaders(init.body !== undefined),
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
          signal: controller.signal,
        });
        this.lastLatencyMs = Math.max(0, this.now() - started);

        if (res.status === 429) {
          this.rateLimitHits++;
          const raHeader = Number.parseInt(res.headers.get('retry-after') || '15', 10);
          const cooldownSec = Number.isFinite(raHeader) && raHeader > 0 ? Math.min(raHeader, 120) : 15;
          this.rateLimitedUntilMs = this.now() + cooldownSec * 1000;
          this.lastAvailability = 'RATE_LIMITED';
          this.lastError = `HTTP 429 rate limited (cooldown ${cooldownSec}s)`;
          throw new TronProviderError(
            'RATE_LIMITED',
            `Public TRON endpoint rate-limited (HTTP 429). Retry in ${cooldownSec}s.`,
            429,
            cooldownSec,
          );
        }

        if (!res.ok) {
          const text = await res.text().catch(() => '');
          this.lastAvailability = res.status >= 500 ? 'DEGRADED' : this.lastAvailability;
          this.lastError = `HTTP ${res.status}${text ? `: ${text.slice(0, 140)}` : ''}`;
          if (init.retryable && res.status >= 500 && attempt + 1 < attempts) {
            await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
            continue;
          }
          throw new TronProviderError(
            'PROVIDER_HTTP_ERROR',
            `TRON provider returned HTTP ${res.status}.`,
            res.status >= 500 ? 502 : res.status,
          );
        }

        const data = (await res.json()) as T;
        this.lastAvailability = 'ONLINE';
        this.lastError = null;
        return data;
      } catch (err) {
        lastErr = err;
        if (err instanceof TronProviderError) {
          if (err.code === 'RATE_LIMITED' || !init.retryable) throw err;
          if (attempt + 1 >= attempts) throw err;
          continue;
        }
        const isAbort = err instanceof Error && err.name === 'AbortError';
        this.lastAvailability = 'OFFLINE';
        this.lastError = isAbort ? 'Request timed out' : err instanceof Error ? err.message : 'Network error';
        if (init.retryable && attempt + 1 < attempts) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          continue;
        }
        throw new TronProviderError(
          isAbort ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNAVAILABLE',
          isAbort
            ? 'Public TRON endpoint timed out. Please try again.'
            : 'Unable to reach public TRON endpoint right now.',
          503,
        );
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastErr instanceof Error ? lastErr : new TronProviderError('PROVIDER_ERROR', 'Unknown TRON provider error.');
  }

  async getHealth(force = false): Promise<WalletProviderHealthDto> {
    const nowMs = this.now();
    if (!force && this.healthCache && this.healthCache.expiresAtMs > nowMs) {
      this.cacheHits++;
      return this.healthCache.value;
    }
    this.cacheMisses++;

    let availability: ProviderAvailability = this.lastAvailability;
    let lastError: string | null = this.lastError;

    try {
      const block = await this.requestJson<{ block_header?: { raw_data?: { number?: number } } }>(
        '/wallet/getnowblock',
        { method: 'POST', body: {}, retryable: true },
      );
      this.lastBlockNumber = block?.block_header?.raw_data?.number ?? this.lastBlockNumber;
      availability = 'ONLINE';
      lastError = null;
    } catch (err) {
      if (err instanceof TronProviderError && err.code === 'RATE_LIMITED') {
        availability = 'RATE_LIMITED';
      } else {
        availability = 'OFFLINE';
      }
      lastError = err instanceof Error ? err.message : 'Provider check failed';
    }

    const dto: WalletProviderHealthDto = {
      providerName: this.name,
      network: this.network.id,
      isTestnet: this.network.isTestnet,
      endpointHost: this.endpointHost,
      availability,
      latencyMs: this.lastLatencyMs,
      latestBlockNumber: this.lastBlockNumber,
      rateLimitedUntilUtc:
        this.rateLimitedUntilMs > this.now()
          ? new Date(this.rateLimitedUntilMs).toISOString()
          : null,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      rateLimitHits: this.rateLimitHits,
      lastError,
      checkedAtUtc: new Date(this.now()).toISOString(),
      uptimeGuarantee: false,
      note: 'Public TRON endpoints are best-effort and rate-limited. Do not assume uninterrupted availability.',
    };

    this.healthCache = { value: dto, expiresAtMs: this.now() + this.healthCacheTtlMs };
    return dto;
  }

  async getAccountBalances(address: string, force = false): Promise<TronAccountBalancesDto> {
    if (!isValidTronAddress(address)) {
      throw new TronProviderError('INVALID_ADDRESS', 'Invalid TRON Base58Check address.', 400);
    }
    const cleanAddr = address.trim();
    const nowMs = this.now();
    const cached = this.balanceCache.get(cleanAddr);
    if (!force && cached && cached.expiresAtMs > nowMs) {
      this.cacheHits++;
      return { ...cached.value, cached: true };
    }
    this.cacheMisses++;

    const accountRes = await this.requestJson<{
      balance?: number;
      create_time?: number;
      address?: string;
    }>('/wallet/getaccount', {
      method: 'POST',
      body: { address: cleanAddr, visible: true },
      retryable: true,
    });

    const accountActivated = Boolean(accountRes && (accountRes.address || accountRes.create_time !== undefined));
    const trxSun = parseHexOrDecBigInt(accountRes?.balance ?? 0);

    let energyAvailable = 0;
    let bandwidthAvailable = 0;
    if (accountActivated) {
      try {
        const resInfo = await this.requestJson<{
          freeNetLimit?: number;
          freeNetUsed?: number;
          NetLimit?: number;
          NetUsed?: number;
          EnergyLimit?: number;
          EnergyUsed?: number;
        }>('/wallet/getaccountresource', {
          method: 'POST',
          body: { address: cleanAddr, visible: true },
          retryable: true,
        });
        bandwidthAvailable = Math.max(
          0,
          (resInfo.freeNetLimit ?? 0) - (resInfo.freeNetUsed ?? 0) + (resInfo.NetLimit ?? 0) - (resInfo.NetUsed ?? 0),
        );
        energyAvailable = Math.max(0, (resInfo.EnergyLimit ?? 0) - (resInfo.EnergyUsed ?? 0));
      } catch {
        // Resource lookup is supplemental; leave 0 if unavailable
      }
    }

    const ownerHex = tronBase58ToHex(cleanAddr);
    const param = ownerHex.slice(2).padStart(64, '0');
    const balCall = await this.requestJson<{ constant_result?: string[] }>(
      '/wallet/triggerconstantcontract',
      {
        method: 'POST',
        body: {
          owner_address: cleanAddr,
          contract_address: this.network.usdtContractAddress,
          function_selector: 'balanceOf(address)',
          parameter: param,
          visible: true,
        },
        retryable: true,
      },
    );

    const rawHexResult = balCall?.constant_result?.[0] ?? '0';
    const usdtUnits = parseHexOrDecBigInt(rawHexResult);

    const dto: TronAccountBalancesDto = {
      address: cleanAddr,
      network: this.network.id,
      isTestnet: this.network.isTestnet,
      usdtContractAddress: this.network.usdtContractAddress,
      trxBalanceSun: trxSun.toString(),
      trxBalance: Number(trxSun) / TRON_SUN_PER_TRX,
      usdtBalanceUnits: usdtUnits.toString(),
      usdtBalance: formatUnitsToUsdt(usdtUnits),
      accountActivated,
      energyAvailable,
      bandwidthAvailable,
      providerName: this.name,
      fetchedAtUtc: new Date(this.now()).toISOString(),
      cached: false,
      availability: this.lastAvailability,
    };

    this.balanceCache.set(cleanAddr, { value: dto, expiresAtMs: this.now() + this.balanceCacheTtlMs });
    return dto;
  }

  async getIncomingTrc20Transfers(
    address: string,
    knownTxIds: Set<string>,
    limit = 25,
    force = false,
  ): Promise<TronDepositsResponseDto> {
    if (!isValidTronAddress(address)) {
      throw new TronProviderError('INVALID_ADDRESS', 'Invalid TRON Base58Check address.', 400);
    }
    const cleanAddr = address.trim();
    const safeLimit = Math.min(Math.max(1, limit), 50);
    const cacheKey = `${cleanAddr}:${safeLimit}`;
    const nowMs = this.now();
    const cached = this.transferCache.get(cacheKey);
    if (!force && cached && cached.expiresAtMs > nowMs) {
      this.cacheHits++;
      return {
        ...cached.value,
        cached: true,
        transfers: cached.value.transfers.map((t) => ({
          ...t,
          duplicate: knownTxIds.has(t.txId),
        })),
      };
    }
    this.cacheMisses++;

    const qs = new URLSearchParams({
      only_to: 'true',
      limit: String(safeLimit),
      contract_address: this.network.usdtContractAddress,
    });
    const res = await this.requestJson<{
      data?: Array<{
        transaction_id?: string;
        from?: string;
        to?: string;
        value?: string;
        block_timestamp?: number;
        type?: string;
        token_info?: { address?: string; decimals?: number; symbol?: string };
      }>;
    }>(`/v1/accounts/${encodeURIComponent(cleanAddr)}/transactions/trc20?${qs.toString()}`, {
      method: 'GET',
      retryable: true,
    });

    const items: TronDepositItemDto[] = [];
    const seenInBatch = new Set<string>();
    for (const row of res.data ?? []) {
      const txId = String(row.transaction_id || '').trim();
      if (!txId) continue;
      const toRaw = String(row.to || '').trim();
      const fromRaw = String(row.from || '').trim();
      const toNormalized = toRaw.startsWith('41') && toRaw.length === 42 ? tronHexToBase58(toRaw) : toRaw;
      const fromNormalized = fromRaw.startsWith('41') && fromRaw.length === 42 ? tronHexToBase58(fromRaw) : fromRaw;
      const contractAddress = String(row.token_info?.address || '').trim();
      const amountUnitsBig = parseHexOrDecBigInt(row.value ?? '0');
      const contractVerified = isOfficialUsdtContract(
        this.network.id,
        contractAddress,
        this.network.usdtContractAddress,
      );
      const recipientVerified = toNormalized === cleanAddr;
      const duplicate = knownTxIds.has(txId) || seenInBatch.has(txId);
      seenInBatch.add(txId);

      const tsMs = typeof row.block_timestamp === 'number' ? row.block_timestamp : this.now();
      items.push({
        txId,
        from: fromNormalized,
        to: toNormalized,
        amountUnits: amountUnitsBig.toString(),
        amountUsdt: formatUnitsToUsdt(amountUnitsBig),
        contractAddress,
        contractVerified,
        recipientVerified,
        duplicate,
        status: 'CONFIRMED',
        blockTimestampMs: tsMs,
        blockTimestampUtc: new Date(tsMs).toISOString(),
        explorerUrl: explorerTxUrl(this.network.id, txId),
      });
    }

    const dto: TronDepositsResponseDto = {
      address: cleanAddr,
      network: this.network.id,
      isTestnet: this.network.isTestnet,
      officialContractAddress: this.network.usdtContractAddress,
      transfers: items,
      providerName: this.name,
      cached: false,
      fetchedAtUtc: new Date(this.now()).toISOString(),
      availability: this.lastAvailability,
      note: 'Only transfers matching the official USDT TRC20 contract and recipient address are marked verified.',
    };

    this.transferCache.set(cacheKey, { value: dto, expiresAtMs: this.now() + this.transferCacheTtlMs });
    return dto;
  }

  async estimateTrc20Transfer(
    from: string,
    to: string,
    amountUnits: bigint,
  ): Promise<TronFeeEstimateDto> {
    if (!isValidTronAddress(from) || !isValidTronAddress(to)) {
      throw new TronProviderError('INVALID_ADDRESS', 'Invalid sender or recipient TRON address.', 400);
    }
    const senderBal = await this.getAccountBalances(from, false);
    const recipientRes = await this.requestJson<{ address?: string; create_time?: number }>(
      '/wallet/getaccount',
      { method: 'POST', body: { address: to.trim(), visible: true }, retryable: true },
    ).catch(() => ({}));
    const recipientActivated = Boolean(
      recipientRes && ('address' in recipientRes && recipientRes.address || 'create_time' in recipientRes && recipientRes.create_time !== undefined),
    );

    // Conservative TRON TRC20 resource estimates (typical: ~65k energy if recipient holds USDT, ~130k if unactivated/empty).
    const estimatedBandwidth = 350;
    const estimatedEnergy = recipientActivated ? 65_000 : 131_000;
    const sunPerEnergy = 210; // conservative Nile/Mainnet upper estimate in sun
    const bandwidthShortfall = Math.max(0, estimatedBandwidth - senderBal.bandwidthAvailable);
    const energyShortfall = Math.max(0, estimatedEnergy - senderBal.energyAvailable);
    const estimatedFeeSun = bandwidthShortfall * 1000 + energyShortfall * sunPerEnergy;
    const estimatedFeeTrx = estimatedFeeSun / TRON_SUN_PER_TRX;

    const senderUsdtUnits = BigInt(senderBal.usdtBalanceUnits || '0');
    const senderTrxSun = BigInt(senderBal.trxBalanceSun || '0');
    const hasEnoughUsdt = senderUsdtUnits >= amountUnits;
    const hasEnoughTrxForFee = senderTrxSun >= BigInt(estimatedFeeSun);

    return {
      estimatedBandwidth,
      estimatedEnergy,
      estimatedFeeSun,
      estimatedFeeTrx,
      recipientActivated,
      senderTrxBalance: senderBal.trxBalance,
      senderUsdtBalance: senderBal.usdtBalance,
      hasEnoughTrxForFee,
      hasEnoughUsdt,
      feeNote:
        'Fee is a conservative estimate based on current account Energy/Bandwidth and recipient activation. Actual on-chain burn may be lower.',
    };
  }

  async buildUnsignedTrc20Transfer(
    from: string,
    to: string,
    amountUnits: bigint,
  ): Promise<UnsignedTronTransactionPayload> {
    if (!isValidTronAddress(from) || !isValidTronAddress(to)) {
      throw new TronProviderError('INVALID_ADDRESS', 'Invalid sender or recipient TRON address.', 400);
    }
    const parameter = encodeTrc20TransferParameter(to.trim(), amountUnits);
    const res = await this.requestJson<{
      result?: { result?: boolean; message?: string };
      transaction?: UnsignedTronTransactionPayload;
    }>('/wallet/triggersmartcontract', {
      method: 'POST',
      body: {
        owner_address: from.trim(),
        contract_address: this.network.usdtContractAddress,
        function_selector: 'transfer(address,uint256)',
        parameter,
        fee_limit: 40_000_000, // 40 TRX safety cap
        call_value: 0,
        visible: true,
      },
      retryable: false,
    });

    if (!res?.result?.result || !res?.transaction?.txID || !res?.transaction?.raw_data_hex) {
      const msg = res?.result?.message
        ? Buffer.from(res.result.message, 'hex').toString('utf8') || res.result.message
        : 'Unable to construct unsigned TRC20 transfer transaction.';
      throw new TronProviderError('TX_BUILD_FAILED', msg, 400);
    }
    return res.transaction;
  }

  async broadcastSignedTransaction(
    signedTx: SignedTronTransactionPayload,
  ): Promise<TronBroadcastResult> {
    if (!signedTx?.txID || !Array.isArray(signedTx.signature) || signedTx.signature.length === 0) {
      throw new TronProviderError('INVALID_SIGNED_TX', 'Transaction signature is missing.', 400);
    }
    // Never retry broadcasts blindly to avoid duplicate submission ambiguity.
    const res = await this.requestJson<{
      result?: boolean;
      txid?: string;
      code?: string;
      message?: string;
    }>('/wallet/broadcasttransaction', {
      method: 'POST',
      body: signedTx,
      retryable: false,
    });

    const txId = String(res.txid || signedTx.txID);
    if (res.result) {
      this.balanceCache.clear();
      this.transferCache.clear();
      return { success: true, txId, errorMessage: null };
    }
    const decodedMsg = res.message
      ? /^[0-9a-f]+$/i.test(res.message)
        ? Buffer.from(res.message, 'hex').toString('utf8') || res.message
        : res.message
      : res.code || 'Broadcast rejected by TRON network.';
    return { success: false, txId, errorMessage: decodedMsg };
  }

  async getTransactionStatus(txId: string): Promise<TronTxLookupResult> {
    const cleanTxId = txId.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanTxId)) {
      throw new TronProviderError('INVALID_TXID', 'Invalid TRON transaction ID format.', 400);
    }
    const info = await this.requestJson<{
      id?: string;
      blockNumber?: number;
      blockTimeStamp?: number;
      receipt?: { result?: string };
      result?: string;
    }>('/wallet/gettransactioninfobyid', {
      method: 'POST',
      body: { value: cleanTxId },
      retryable: true,
    });

    if (!info || !info.id) {
      return {
        txId: cleanTxId,
        status: 'PENDING',
        blockNumber: null,
        confirmedAtUtc: null,
        errorMessage: null,
      };
    }

    const receiptResult = info.receipt?.result;
    const failed = info.result === 'FAILED' || (receiptResult && receiptResult !== 'SUCCESS');
    return {
      txId: cleanTxId,
      status: failed ? 'FAILED' : 'CONFIRMED',
      blockNumber: typeof info.blockNumber === 'number' ? info.blockNumber : null,
      confirmedAtUtc:
        typeof info.blockTimeStamp === 'number'
          ? new Date(info.blockTimeStamp).toISOString()
          : new Date(this.now()).toISOString(),
      errorMessage: failed ? receiptResult || 'Transaction execution failed on-chain.' : null,
    };
  }
}

export function isNetworkMatch(a: TronNetworkId, b: TronNetworkId): boolean {
  return a === b;
}
