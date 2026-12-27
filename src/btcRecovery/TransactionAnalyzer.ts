import type { BtcTransactionSummary } from './types.ts';

export class TransactionAnalyzer {
  static formatDate(isoUtc: string | null): string {
    if (!isoUtc) return 'En attente (mempool)';
    const d = new Date(isoUtc);
    if (Number.isNaN(d.getTime())) return isoUtc;
    return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  }

  static shortTxid(txid: string): string {
    if (txid.length <= 18) return txid;
    return `${txid.slice(0, 10)}…${txid.slice(-8)}`;
  }

  static directionBadge(direction: BtcTransactionSummary['direction']): {
    label: string;
    className: string;
  } {
    if (direction === 'IN') {
      return {
        label: 'REÇU',
        className: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15',
      };
    }
    if (direction === 'OUT') {
      return {
        label: 'ENVOYÉ',
        className: 'text-rose-300 border-rose-500/40 bg-rose-500/15',
      };
    }
    return {
      label: 'AUTO',
      className: 'text-cyan-300 border-cyan-500/40 bg-cyan-500/15',
    };
  }
}
