import {
  OFFICIAL_USDT_CONTRACTS,
  type TxVerificationStatus,
  type UsdtNetwork,
} from '../../src/saas/types.ts';

const ERC20_TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export interface VerifyUsdtInput {
  network: UsdtNetwork;
  txHash: string;
  expectedRecipient: string;
  expectedAmountUsdt: number;
  minConfirmations: number;
  fetcher?: typeof fetch;
}

export interface VerifyUsdtResult {
  status: TxVerificationStatus;
  amountUsdt: number;
  fromAddress: string;
  toAddress: string;
  tokenContract: string;
  confirmations: number;
  blockNumber: number | null;
  summary: string;
}

function toBaseUnits(amountUsdt: number, decimals: number): bigint {
  // exact decimal scaling via string to avoid float drift
  const fixed = amountUsdt.toFixed(6);
  const [intPart, fracPart = ''] = fixed.split('.');
  const fracPadded = (fracPart + '0'.repeat(decimals)).slice(0, decimals);
  return BigInt(intPart) * 10n ** BigInt(decimals) + BigInt(fracPadded || '0');
}

function fromBaseUnits(raw: bigint, decimals: number): number {
  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const rem = raw % scale;
  const fracStr = rem.toString().padStart(decimals, '0').slice(0, 6);
  return Number(`${whole}.${fracStr}`);
}

function normalizeEvmAddressFromTopic(topic: string): string {
  return `0x${topic.slice(-40)}`.toLowerCase();
}

async function fetchJsonWithTimeout(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = 10_000,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function verifyEvmUsdt(input: VerifyUsdtInput): Promise<VerifyUsdtResult> {
  const fetcher = input.fetcher ?? fetch;
  const meta = OFFICIAL_USDT_CONTRACTS[input.network];
  const rpcUrl =
    input.network === 'BEP20'
      ? (process.env.BSC_RPC_URL?.trim() || 'https://bsc-dataseed.binance.org')
      : (process.env.ETH_RPC_URL?.trim() || 'https://ethereum-rpc.publicnode.com');

  const callRpc = async (method: string, params: unknown[]) => {
    const payload = (await fetchJsonWithTimeout(fetcher, rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })) as { result?: unknown; error?: { message?: string } };
    if (payload.error) {
      throw new Error(payload.error.message || 'RPC error');
    }
    return payload.result;
  };

  try {
    const receipt = (await callRpc('eth_getTransactionReceipt', [input.txHash])) as {
      status?: string;
      blockNumber?: string;
      logs?: Array<{ address?: string; topics?: string[]; data?: string }>;
    } | null;

    if (!receipt) {
      return {
        status: 'PENDING_VERIFICATION',
        amountUsdt: 0,
        fromAddress: '',
        toAddress: '',
        tokenContract: meta.tokenContract,
        confirmations: 0,
        blockNumber: null,
        summary: `Transaction introuvable ou pas encore minée sur ${meta.chainName}. En attente de vérification.`,
      };
    }

    if (receipt.status !== '0x1') {
      return {
        status: 'REJECTED',
        amountUsdt: 0,
        fromAddress: '',
        toAddress: '',
        tokenContract: meta.tokenContract,
        confirmations: 0,
        blockNumber: receipt.blockNumber ? Number.parseInt(receipt.blockNumber, 16) : null,
        summary: `Transaction échouée on-chain sur ${meta.chainName} (status != 0x1).`,
      };
    }

    const txBlock = receipt.blockNumber ? Number.parseInt(receipt.blockNumber, 16) : null;
    const latestHex = (await callRpc('eth_blockNumber', [])) as string;
    const latestBlock = latestHex ? Number.parseInt(latestHex, 16) : 0;
    const confirmations = txBlock !== null && latestBlock >= txBlock ? latestBlock - txBlock + 1 : 0;

    const officialContract = meta.tokenContract.toLowerCase();
    const expectedRecipient = input.expectedRecipient.toLowerCase();
    const logs = Array.isArray(receipt.logs) ? receipt.logs : [];

    // Filter strictly to official USDT contract Transfer events
    const usdtTransfers = logs.filter(
      (log) =>
        typeof log.address === 'string' &&
        log.address.toLowerCase() === officialContract &&
        Array.isArray(log.topics) &&
        log.topics.length >= 3 &&
        log.topics[0]?.toLowerCase() === ERC20_TRANSFER_TOPIC,
    );

    if (usdtTransfers.length === 0) {
      return {
        status: 'REJECTED',
        amountUsdt: 0,
        fromAddress: '',
        toAddress: '',
        tokenContract: meta.tokenContract,
        confirmations,
        blockNumber: txBlock,
        summary: `Aucun transfert du contrat officiel ${meta.label} (${meta.tokenContract}) détecté dans cette transaction.`,
      };
    }

    let matchedUnits = 0n;
    let fromAddr = '';
    for (const log of usdtTransfers) {
      const toAddr = normalizeEvmAddressFromTopic(log.topics![2]);
      if (toAddr === expectedRecipient) {
        const val = log.data && log.data !== '0x' ? BigInt(log.data) : 0n;
        matchedUnits += val;
        fromAddr = normalizeEvmAddressFromTopic(log.topics![1]);
      }
    }

    if (matchedUnits === 0n) {
      return {
        status: 'REJECTED',
        amountUsdt: 0,
        fromAddress: fromAddr,
        toAddress: '',
        tokenContract: meta.tokenContract,
        confirmations,
        blockNumber: txBlock,
        summary: `Adresse destinataire incorrecte : aucun transfert ${meta.label} vers le portefeuille configuré.`,
      };
    }

    const receivedUsdt = fromBaseUnits(matchedUnits, meta.decimals);
    const requiredUnits = toBaseUnits(input.expectedAmountUsdt, meta.decimals);

    if (matchedUnits < requiredUnits) {
      return {
        status: 'UNDERPAID',
        amountUsdt: receivedUsdt,
        fromAddress: fromAddr,
        toAddress: input.expectedRecipient,
        tokenContract: meta.tokenContract,
        confirmations,
        blockNumber: txBlock,
        summary: `Montant insuffisant : ${receivedUsdt.toFixed(2)} USDT reçu sur ${input.expectedAmountUsdt.toFixed(2)} USDT requis.`,
      };
    }

    if (confirmations < input.minConfirmations) {
      return {
        status: 'PENDING_VERIFICATION',
        amountUsdt: receivedUsdt,
        fromAddress: fromAddr,
        toAddress: input.expectedRecipient,
        tokenContract: meta.tokenContract,
        confirmations,
        blockNumber: txBlock,
        summary: `Transaction reçue (${receivedUsdt.toFixed(2)} USDT) mais en attente de confirmations (${confirmations}/${input.minConfirmations}).`,
      };
    }

    return {
      status: 'CONFIRMED',
      amountUsdt: receivedUsdt,
      fromAddress: fromAddr,
      toAddress: input.expectedRecipient,
      tokenContract: meta.tokenContract,
      confirmations,
      blockNumber: txBlock,
      summary: `Paiement ${meta.label} confirmé : ${receivedUsdt.toFixed(2)} USDT (${confirmations} confirmations).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Erreur RPC inconnue';
    return {
      status: 'PENDING_VERIFICATION',
      amountUsdt: 0,
      fromAddress: '',
      toAddress: '',
      tokenContract: meta.tokenContract,
      confirmations: 0,
      blockNumber: null,
      summary: `API ${meta.chainName} temporairement indisponible (${msg}). En attente de vérification.`,
    };
  }
}

async function verifyTrc20Usdt(input: VerifyUsdtInput): Promise<VerifyUsdtResult> {
  const fetcher = input.fetcher ?? fetch;
  const meta = OFFICIAL_USDT_CONTRACTS.TRC20;
  const baseUrl = (process.env.TRONGRID_API_URL?.trim() || 'https://api.trongrid.io').replace(/\/$/, '');
  const headers: Record<string, string> = { Accept: 'application/json' };
  const apiKey = process.env.TRONGRID_API_KEY?.trim();
  if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;

  try {
    const eventsResp = (await fetchJsonWithTimeout(
      fetcher,
      `${baseUrl}/v1/transactions/${encodeURIComponent(input.txHash)}/events`,
      { method: 'GET', headers },
    )) as {
      data?: Array<{
        contract_address?: string;
        event_name?: string;
        block_number?: number;
        result?: { from?: string; to?: string; value?: string };
      }>;
    };

    const events = Array.isArray(eventsResp.data) ? eventsResp.data : [];
    if (events.length === 0) {
      return {
        status: 'PENDING_VERIFICATION',
        amountUsdt: 0,
        fromAddress: '',
        toAddress: '',
        tokenContract: meta.tokenContract,
        confirmations: 0,
        blockNumber: null,
        summary: 'Transaction TRON introuvable ou en attente de finalisation. En attente de vérification.',
      };
    }

    const officialContract = meta.tokenContract.trim();
    const expectedRecipient = input.expectedRecipient.trim();

    const transferEvents = events.filter(
      (ev) =>
        ev.event_name === 'Transfer' &&
        typeof ev.contract_address === 'string' &&
        ev.contract_address === officialContract,
    );

    if (transferEvents.length === 0) {
      return {
        status: 'REJECTED',
        amountUsdt: 0,
        fromAddress: '',
        toAddress: '',
        tokenContract: meta.tokenContract,
        confirmations: 0,
        blockNumber: events[0]?.block_number ?? null,
        summary: `Aucun transfert du contrat officiel USDT TRC20 (${officialContract}) détecté.`,
      };
    }

    let matchedUnits = 0n;
    let fromAddr = '';
    let txBlock: number | null = null;
    for (const ev of transferEvents) {
      if (ev.result?.to === expectedRecipient && ev.result?.value) {
        matchedUnits += BigInt(ev.result.value);
        fromAddr = ev.result.from ?? '';
        if (typeof ev.block_number === 'number') txBlock = ev.block_number;
      }
    }

    if (matchedUnits === 0n) {
      return {
        status: 'REJECTED',
        amountUsdt: 0,
        fromAddress: fromAddr,
        toAddress: '',
        tokenContract: meta.tokenContract,
        confirmations: 0,
        blockNumber: txBlock,
        summary: 'Adresse destinataire TRC20 incorrecte : les fonds ne correspondent pas au portefeuille configuré.',
      };
    }

    const nowBlockResp = (await fetchJsonWithTimeout(
      fetcher,
      `${baseUrl}/wallet/getnowblock`,
      { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' },
    )) as { block_header?: { raw_data?: { number?: number } } };
    const latestBlock = nowBlockResp.block_header?.raw_data?.number ?? 0;
    const confirmations = txBlock !== null && latestBlock >= txBlock ? latestBlock - txBlock + 1 : 0;

    const receivedUsdt = fromBaseUnits(matchedUnits, meta.decimals);
    const requiredUnits = toBaseUnits(input.expectedAmountUsdt, meta.decimals);

    if (matchedUnits < requiredUnits) {
      return {
        status: 'UNDERPAID',
        amountUsdt: receivedUsdt,
        fromAddress: fromAddr,
        toAddress: expectedRecipient,
        tokenContract: meta.tokenContract,
        confirmations,
        blockNumber: txBlock,
        summary: `Montant insuffisant : ${receivedUsdt.toFixed(2)} USDT reçu sur ${input.expectedAmountUsdt.toFixed(2)} USDT requis.`,
      };
    }

    if (confirmations < input.minConfirmations) {
      return {
        status: 'PENDING_VERIFICATION',
        amountUsdt: receivedUsdt,
        fromAddress: fromAddr,
        toAddress: expectedRecipient,
        tokenContract: meta.tokenContract,
        confirmations,
        blockNumber: txBlock,
        summary: `Transfert TRC20 détecté (${receivedUsdt.toFixed(2)} USDT) en attente de confirmations (${confirmations}/${input.minConfirmations}).`,
      };
    }

    return {
      status: 'CONFIRMED',
      amountUsdt: receivedUsdt,
      fromAddress: fromAddr,
      toAddress: expectedRecipient,
      tokenContract: meta.tokenContract,
      confirmations,
      blockNumber: txBlock,
      summary: `Paiement USDT TRC20 confirmé : ${receivedUsdt.toFixed(2)} USDT (${confirmations} confirmations).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Erreur TronGrid inconnue';
    return {
      status: 'PENDING_VERIFICATION',
      amountUsdt: 0,
      fromAddress: '',
      toAddress: '',
      tokenContract: meta.tokenContract,
      confirmations: 0,
      blockNumber: null,
      summary: `API TRON temporairement indisponible (${msg}). En attente de vérification.`,
    };
  }
}

export async function verifyUsdtOnChain(input: VerifyUsdtInput): Promise<VerifyUsdtResult> {
  if (!input.expectedRecipient || !input.expectedRecipient.trim()) {
    return {
      status: 'REJECTED',
      amountUsdt: 0,
      fromAddress: '',
      toAddress: '',
      tokenContract: OFFICIAL_USDT_CONTRACTS[input.network].tokenContract,
      confirmations: 0,
      blockNumber: null,
      summary: `Portefeuille administrateur ${input.network} non configuré.`,
    };
  }
  if (input.network === 'TRC20') {
    return verifyTrc20Usdt(input);
  }
  return verifyEvmUsdt(input);
}
