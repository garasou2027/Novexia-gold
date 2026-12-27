import type { DormancyPeriodYears } from './types.ts';

export class DormancyAnalyzer {
  static readonly PERIOD_OPTIONS: readonly { years: DormancyPeriodYears; label: string }[] = [
    { years: 1, label: '1 an' },
    { years: 3, label: '3 ans' },
    { years: 5, label: '5 ans' },
    { years: 10, label: '10 ans' },
  ];

  static describeThreshold(years: DormancyPeriodYears): string {
    return `Classe comme DORMANT après ${years} an${years > 1 ? 's' : ''} sans transaction confirmée (HISTORIC à 10 ans).`;
  }
}
