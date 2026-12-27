import type {
  BtcAddressAnalysis,
  BtcAddressType,
  BtcCrossCheckSummary,
  BtcTransactionSummary,
  BtcUtxoSummary,
  DataVerificationStatus,
  DormancyClassification,
  DormancyPeriodYears,
} from '../../src/btcRecovery/types.ts';
import type {
  EsploraAddressResponse,
  EsploraTx,
  EsploraUtxo,
} from './blockchainApiService.ts';
import { formatSatsToBtc, satsToNumberBtc, toSafeBigInt } from './btcValidator.ts';

const DUST_THRESHOLD_SATS = 546n;
const SECONDS_PER_DAY = 86_400;

export function parseDormancyPeriodYears(raw: unknown): DormancyPeriodYears {
  const num = Number(raw);
  if (num === 1 || num === 3 || num === 5 || num === 10) return num;
  return 5;
}

export class TransactionAnalyzer {
  static summarize(address: string, txs: EsploraTx[]): BtcTransactionSummary[] {
    const lowerTarget = address.toLowerCase();
    const summaries = txs.map((tx): BtcTransactionSummary => {
      let received = 0n;
      let sent = 0n;
      for (const vout of tx.vout ?? []) {
        if ((vout.scriptpubkey_address ?? '').toLowerCase() === lowerTarget) {
          received += toSafeBigInt(vout.value);
        }
      }
      for (const vin of tx.vin ?? []) {
        if ((vin.prevout?.scriptpubkey_address ?? '').toLowerCase() === lowerTarget) {
          sent += toSafeBigInt(vin.prevout?.value);
        }
      }
      const net = received - sent;
      const direction: 'IN' | 'OUT' | 'SELF' =
        received > 0n && sent > 0n && net === 0n
          ? 'SELF'
          : net >= 0n
            ? 'IN'
            : 'OUT';
      const confirmed = Boolean(tx.status?.confirmed);
      const blockTimeUnix =
        typeof tx.status?.block_time === 'number' && tx.status.block_time > 0
          ? tx.status.block_time
          : null;
      return {
        txid: tx.txid,
        confirmed,
        blockHeight: typeof tx.status?.block_height === 'number' ? tx.status.block_height : null,
        blockTimeUnix,
        blockTimeUtc: blockTimeUnix ? new Date(blockTimeUnix * 1000).toISOString() : null,
        feeSats: toSafeBigInt(tx.fee).toString(),
        sizeBytes: typeof tx.size === 'number' ? tx.size : 0,
        receivedSats: received.toString(),
        sentSats: sent.toString(),
        netChangeSats: net.toString(),
        netChangeBtc: formatSatsToBtc(net),
        direction,
        explorerUrl: `https://blockstream.info/tx/${encodeURIComponent(tx.txid)}`,
      };
    });

    summaries.sort((a, b) => {
      if (a.confirmed !== b.confirmed) return a.confirmed ? 1 : -1;
      return (b.blockTimeUnix ?? 0) - (a.blockTimeUnix ?? 0);
    });
    return summaries;
  }

  static extractActivityBounds(summaries: BtcTransactionSummary[]): {
    lastActivityUnix: number | null;
    firstObservedUnix: number | null;
  } {
    let last: number | null = null;
    let first: number | null = null;
    for (const tx of summaries) {
      if (tx.blockTimeUnix === null) continue;
      if (last === null || tx.blockTimeUnix > last) last = tx.blockTimeUnix;
      if (first === null || tx.blockTimeUnix < first) first = tx.blockTimeUnix;
    }
    return { lastActivityUnix: last, firstObservedUnix: first };
  }
}

export class UTXOAnalyzer {
  static summarize(utxos: EsploraUtxo[]): {
    items: BtcUtxoSummary[];
    count: number;
    totalSats: bigint;
    unconfirmedCount: number;
    dustCount: number;
    largestSats: bigint;
  } {
    let totalSats = 0n;
    let unconfirmedCount = 0;
    let dustCount = 0;
    let largestSats = 0n;

    const items = utxos.map((u): BtcUtxoSummary => {
      const value = toSafeBigInt(u.value);
      totalSats += value;
      const confirmed = Boolean(u.status?.confirmed);
      if (!confirmed) unconfirmedCount += 1;
      if (value <= DUST_THRESHOLD_SATS) dustCount += 1;
      if (value > largestSats) largestSats = value;
      const bt =
        typeof u.status?.block_time === 'number' && u.status.block_time > 0
          ? u.status.block_time
          : null;
      return {
        txid: u.txid,
        vout: typeof u.vout === 'number' ? u.vout : 0,
        valueSats: value.toString(),
        valueBtc: formatSatsToBtc(value),
        confirmed,
        blockHeight: typeof u.status?.block_height === 'number' ? u.status.block_height : null,
        blockTimeUtc: bt ? new Date(bt * 1000).toISOString() : null,
      };
    });

    items.sort((a, b) => (toSafeBigInt(b.valueSats) > toSafeBigInt(a.valueSats) ? 1 : -1));
    return {
      items,
      count: items.length,
      totalSats,
      unconfirmedCount,
      dustCount,
      largestSats,
    };
  }
}

export class DormancyAnalyzer {
  static formatDuration(days: number | null): string {
    if (days === null || !Number.isFinite(days) || days < 0) return 'Indéterminée';
    const years = Math.floor(days / 365.25);
    const remainingDays = Math.floor(days - years * 365.25);
    const months = Math.floor(remainingDays / 30.44);
    const d = Math.floor(remainingDays - months * 30.44);
    const parts: string[] = [];
    if (years > 0) parts.push(`${years} an${years > 1 ? 's' : ''}`);
    if (months > 0) parts.push(`${months} mois`);
    if (parts.length === 0 || d > 0 && years === 0) parts.push(`${Math.max(0, d)} jour${d > 1 ? 's' : ''}`);
    return parts.join(' ');
  }

  static classify(params: {
    txCount: number;
    mempoolTxCount: number;
    confirmedBalanceSats: bigint;
    lastActivityUnix: number | null;
    referenceYears: DormancyPeriodYears;
    nowUnix?: number;
  }): {
    classification: DormancyClassification;
    dormancyDays: number | null;
    dormancyLabel: string;
    reason: string;
  } {
    const nowUnix = params.nowUnix ?? Math.floor(Date.now() / 1000);
    if (params.mempoolTxCount > 0) {
      return {
        classification: 'ACTIVE ADDRESS',
        dormancyDays: 0,
        dormancyLabel: 'En cours (mempool)',
        reason: 'Transaction(s) non confirmée(s) détectée(s) dans la mempool.',
      };
    }

    if (params.txCount === 0) {
      return {
        classification: 'UNKNOWN STATUS',
        dormancyDays: null,
        dormancyLabel: 'Aucune transaction on-chain',
        reason: 'Adresse valide mais sans aucune activité enregistrée sur la blockchain.',
      };
    }

    if (params.lastActivityUnix === null) {
      return {
        classification: 'UNKNOWN STATUS',
        dormancyDays: null,
        dormancyLabel: 'Horodatage indisponible',
        reason: 'Impossible de déterminer la dernière date d’activité avec certitude.',
      };
    }

    const elapsedSeconds = Math.max(0, nowUnix - params.lastActivityUnix);
    const dormancyDays = Math.floor(elapsedSeconds / SECONDS_PER_DAY);
    const dormancyLabel = DormancyAnalyzer.formatDuration(dormancyDays);
    const refDays = Math.round(params.referenceYears * 365.25);

    if (dormancyDays >= Math.round(10 * 365.25) || (params.referenceYears >= 10 && dormancyDays >= refDays)) {
      return {
        classification: 'HISTORIC ADDRESS',
        dormancyDays,
        dormancyLabel,
        reason: `Aucune transaction confirmée depuis ${dormancyLabel} (seuil historique atteint).`,
      };
    }

    if (dormancyDays >= refDays) {
      return {
        classification: 'DORMANT ADDRESS',
        dormancyDays,
        dormancyLabel,
        reason: `Inactivité confirmée ≥ ${params.referenceYears} an${params.referenceYears > 1 ? 's' : ''} (${dormancyLabel}).`,
      };
    }

    if (dormancyDays >= 180) {
      return {
        classification: 'INACTIVE ADDRESS',
        dormancyDays,
        dormancyLabel,
        reason: `Dernière activité il y a ${dormancyLabel} (sous le seuil dormant de ${params.referenceYears} an${params.referenceYears > 1 ? 's' : ''}).`,
      };
    }

    return {
      classification: 'ACTIVE ADDRESS',
      dormancyDays,
      dormancyLabel,
      reason: `Activité récente observée il y a ${dormancyLabel}.`,
    };
  }
}

export class AddressAnalyzer {
  static buildAnalysis(params: {
    address: string;
    addressType: BtcAddressType;
    info: EsploraAddressResponse;
    txSummaries: BtcTransactionSummary[];
    utxoSummary: ReturnType<typeof UTXOAnalyzer.summarize>;
    usdPrice: number | null;
    referenceYears: DormancyPeriodYears;
    nowUnix?: number;
  }): BtcAddressAnalysis {
    const chain = params.info.chain_stats;
    const mempool = params.info.mempool_stats;

    const totalReceivedSats = toSafeBigInt(chain.funded_txo_sum);
    const totalSentSats = toSafeBigInt(chain.spent_txo_sum);
    const confirmedBalanceSats = totalReceivedSats - totalSentSats;
    const mempoolBalanceDeltaSats =
      toSafeBigInt(mempool.funded_txo_sum) - toSafeBigInt(mempool.spent_txo_sum);

    const bounds = TransactionAnalyzer.extractActivityBounds(params.txSummaries);
    const nowUnix = params.nowUnix ?? Math.floor(Date.now() / 1000);
    const addressAgeDays =
      bounds.firstObservedUnix !== null
        ? Math.max(0, Math.floor((nowUnix - bounds.firstObservedUnix) / SECONDS_PER_DAY))
        : null;

    const dormancy = DormancyAnalyzer.classify({
      txCount: chain.tx_count ?? 0,
      mempoolTxCount: mempool.tx_count ?? 0,
      confirmedBalanceSats,
      lastActivityUnix: bounds.lastActivityUnix,
      referenceYears: params.referenceYears,
      nowUnix,
    });

    const balanceBtcNum = satsToNumberBtc(confirmedBalanceSats);
    const usdValue =
      params.usdPrice !== null && Number.isFinite(params.usdPrice)
        ? Math.round(balanceBtcNum * params.usdPrice * 100) / 100
        : null;

    return {
      address: params.address,
      valid: true,
      addressType: params.addressType,
      validationError: null,
      txCount: chain.tx_count ?? 0,
      mempoolTxCount: mempool.tx_count ?? 0,
      totalReceivedSats: totalReceivedSats.toString(),
      totalReceivedBtc: formatSatsToBtc(totalReceivedSats),
      totalSentSats: totalSentSats.toString(),
      totalSentBtc: formatSatsToBtc(totalSentSats),
      confirmedBalanceSats: confirmedBalanceSats.toString(),
      confirmedBalanceBtc: formatSatsToBtc(confirmedBalanceSats),
      mempoolBalanceDeltaSats: mempoolBalanceDeltaSats.toString(),
      mempoolBalanceDeltaBtc: formatSatsToBtc(mempoolBalanceDeltaSats),
      unspentUtxoCount: params.utxoSummary.count,
      unspentUtxoTotalSats: params.utxoSummary.totalSats.toString(),
      unspentUtxoTotalBtc: formatSatsToBtc(params.utxoSummary.totalSats),
      unconfirmedUtxoCount: params.utxoSummary.unconfirmedCount,
      dustUtxoCount: params.utxoSummary.dustCount,
      largestUtxoSats: params.utxoSummary.largestSats.toString(),
      largestUtxoBtc: formatSatsToBtc(params.utxoSummary.largestSats),
      usdPrice: params.usdPrice,
      usdValue,
      lastActivityUnix: bounds.lastActivityUnix,
      lastActivityUtc: bounds.lastActivityUnix
        ? new Date(bounds.lastActivityUnix * 1000).toISOString()
        : null,
      firstObservedUnix: bounds.firstObservedUnix,
      firstObservedUtc: bounds.firstObservedUnix
        ? new Date(bounds.firstObservedUnix * 1000).toISOString()
        : null,
      addressAgeDays,
      dormancyDays: dormancy.dormancyDays,
      dormancyLabel: dormancy.dormancyLabel,
      referenceYears: params.referenceYears,
      classification: dormancy.classification,
      classificationReason: dormancy.reason,
    };
  }

  static buildCrossCheck(params: {
    blockstreamOk: boolean;
    mempoolOk: boolean;
    blockstreamHeight: number | null;
    mempoolHeight: number | null;
    blockstreamInfo: EsploraAddressResponse | null;
    mempoolInfo: EsploraAddressResponse | null;
    tipHash: string | null;
    errors: string[];
  }): BtcCrossCheckSummary {
    const bsBal = params.blockstreamInfo
      ? (
          toSafeBigInt(params.blockstreamInfo.chain_stats.funded_txo_sum) -
          toSafeBigInt(params.blockstreamInfo.chain_stats.spent_txo_sum)
        ).toString()
      : null;
    const mpBal = params.mempoolInfo
      ? (
          toSafeBigInt(params.mempoolInfo.chain_stats.funded_txo_sum) -
          toSafeBigInt(params.mempoolInfo.chain_stats.spent_txo_sum)
        ).toString()
      : null;

    const bsTx = params.blockstreamInfo ? params.blockstreamInfo.chain_stats.tx_count : null;
    const mpTx = params.mempoolInfo ? params.mempoolInfo.chain_stats.tx_count : null;

    const heightMatch =
      params.blockstreamHeight !== null && params.mempoolHeight !== null
        ? Math.abs(params.blockstreamHeight - params.mempoolHeight) <= 1
        : null;
    const balanceMatch = bsBal !== null && mpBal !== null ? bsBal === mpBal : null;
    const txCountMatch = bsTx !== null && mpTx !== null ? bsTx === mpTx : null;

    const sourcesUsed: string[] = [];
    if (params.blockstreamOk) sourcesUsed.push('Blockstream Esplora API');
    if (params.mempoolOk) sourcesUsed.push('Mempool.space API');

    let verification: DataVerificationStatus = 'Unavailable';
    if (params.blockstreamOk && params.mempoolOk && balanceMatch === true && txCountMatch === true) {
      verification = 'Verified';
    } else if (params.blockstreamOk || params.mempoolOk) {
      verification = 'Partial';
    }

    return {
      blockstreamOk: params.blockstreamOk,
      mempoolOk: params.mempoolOk,
      heightMatch,
      blockstreamHeight: params.blockstreamHeight,
      mempoolHeight: params.mempoolHeight,
      blockstreamBalanceSats: bsBal,
      mempoolBalanceSats: mpBal,
      balanceMatch,
      blockstreamTxCount: bsTx,
      mempoolTxCount: mpTx,
      txCountMatch,
      tipHash: params.tipHash,
      verification,
      sourcesUsed,
      errors: params.errors,
    };
  }
}
