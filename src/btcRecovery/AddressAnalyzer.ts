import type { BtcAddressAnalysis, DormancyClassification } from './types.ts';

export class AddressAnalyzer {
  static quickValidateFormat(raw: string): { valid: boolean; hint: string } {
    const addr = (raw ?? '').trim();
    if (!addr) return { valid: false, hint: 'Saisissez une adresse Bitcoin (1..., 3..., bc1q..., bc1p...).' };
    if (/\s/.test(addr)) return { valid: false, hint: 'Les espaces ne sont pas autorisés.' };
    if (addr.length < 26 || addr.length > 90) {
      return { valid: false, hint: 'Longueur invalide (26–90 caractères).' };
    }
    if (/^(1|3)[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(addr)) {
      return { valid: true, hint: addr.startsWith('1') ? 'Format Legacy (P2PKH)' : 'Format Script (P2SH)' };
    }
    if (/^(bc1|BC1)[qpzry9x8gf2tvdw0s3jn54khce6mua7lQPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{25,87}$/.test(addr)) {
      const lower = addr.toLowerCase();
      if (addr !== lower && addr !== addr.toUpperCase()) {
        return { valid: false, hint: 'Bech32 ne doit pas mélanger majuscules et minuscules.' };
      }
      return {
        valid: true,
        hint: lower.startsWith('bc1p') ? 'Format Taproot (P2TR)' : 'Format SegWit (Bech32)',
      };
    }
    return { valid: false, hint: 'Préfixe non mainnet. Attendu : 1..., 3..., bc1q..., bc1p...' };
  }

  static formatUsd(value: number | null): string {
    if (value === null || !Number.isFinite(value)) return 'Unavailable';
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 2,
    }).format(value);
  }

  static statusColorClass(classification: DormancyClassification): string {
    switch (classification) {
      case 'ACTIVE ADDRESS':
        return 'text-emerald-300 border-emerald-400/50 bg-emerald-500/15';
      case 'INACTIVE ADDRESS':
        return 'text-amber-300 border-amber-400/50 bg-amber-500/15';
      case 'DORMANT ADDRESS':
        return 'text-orange-300 border-orange-400/50 bg-orange-500/15';
      case 'HISTORIC ADDRESS':
        return 'text-cyan-200 border-cyan-400/50 bg-cyan-500/15';
      default:
        return 'text-zinc-300 border-zinc-500/50 bg-zinc-700/30';
    }
  }

  static shortAddress(address: string): string {
    if (address.length <= 16) return address;
    return `${address.slice(0, 9)}…${address.slice(-7)}`;
  }

  static summarizeLine(a: BtcAddressAnalysis): string {
    return `${a.confirmedBalanceBtc} BTC · ${a.txCount} tx · ${a.unspentUtxoCount} UTXO · ${a.classification}`;
  }
}
