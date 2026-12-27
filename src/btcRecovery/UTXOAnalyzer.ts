import type { BtcUtxoSummary } from './types.ts';

export class UTXOAnalyzer {
  static isDust(utxo: BtcUtxoSummary): boolean {
    try {
      return BigInt(utxo.valueSats) <= 546n;
    } catch {
      return false;
    }
  }

  static formatOutpoint(utxo: BtcUtxoSummary): string {
    const short = utxo.txid.length > 14 ? `${utxo.txid.slice(0, 8)}…${utxo.txid.slice(-4)}` : utxo.txid;
    return `${short}:${utxo.vout}`;
  }

  static confirmationLabel(utxo: BtcUtxoSummary): string {
    if (!utxo.confirmed) return 'Mempool';
    return utxo.blockHeight ? `Bloc #${utxo.blockHeight}` : 'Confirmé';
  }
}
