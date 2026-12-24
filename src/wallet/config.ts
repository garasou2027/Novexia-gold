import type { TronNetworkConfig, WalletPublicConfigDto } from './types.ts';

export const TRON_DERIVATION_PATH = "m/44'/195'/0'/0/0";
export const TRON_USDT_DECIMALS = 6;
export const TRON_SUN_PER_TRX = 1_000_000;

/**
 * Active Stage 1 & 2 default: TRON Nile Testnet (NO REAL VALUE).
 * Uses public community/official endpoints — zero mandatory paid subscriptions.
 */
export const TRON_NILE_CONFIG: TronNetworkConfig = {
  id: 'nile',
  name: 'TRON Nile Testnet',
  isTestnet: true,
  enabled: true,
  rpcBaseUrl: 'https://nile.trongrid.io',
  explorerBaseUrl: 'https://nile.tronscan.org',
  usdtContractAddress: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',
  usdtDecimals: TRON_USDT_DECIMALS,
  chainLabel: 'TRC20 · TESTNET',
  warningBanner: 'TRON NILE TESTNET — NO REAL VALUE · NON-CUSTODIAL FREE EDITION',
  disclaimer:
    'Public TRON Nile endpoints are rate-limited and do not guarantee uninterrupted uptime.',
};

/**
 * Separate Mainnet production configuration template.
 * Strictly disabled by default: never activate real-money transactions without
 * independent external security audit, legal/compliance review, and explicit env opt-in.
 */
export const TRON_MAINNET_TEMPLATE: TronNetworkConfig = {
  id: 'mainnet',
  name: 'TRON Mainnet (Production Template — DISABLED)',
  isTestnet: false,
  enabled: false,
  rpcBaseUrl: 'https://api.trongrid.io',
  explorerBaseUrl: 'https://tronscan.org',
  usdtContractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  usdtDecimals: TRON_USDT_DECIMALS,
  chainLabel: 'TRC20 · MAINNET (LOCKED)',
  warningBanner: 'MAINNET DISABLED — AUTHORIZATION & SECURITY AUDIT REQUIRED',
  disclaimer:
    'Mainnet is locked in this Free Edition. Requires independent security audit, legal approval, and explicit server configuration before activation.',
};

export const ALLOWED_TRON_RPC_HOSTS = new Set([
  'nile.trongrid.io',
  'api.trongrid.io',
  'nileapi.tronscan.org',
  'apilist.tronscanapi.com',
]);

export function buildWalletStageChecklist(): WalletPublicConfigDto['stageChecklist'] {
  return [
    {
      stage: 1,
      title: 'Wallet UI & Local Non-Custodial Keys (Nile Testnet)',
      status: 'IMPLEMENTED',
      detail:
        'BIP39/BIP44 local key generation, QR deposits, verified TRC20 monitoring, local signing, AES-256-GCM backups, and admin monitoring.',
    },
    {
      stage: 2,
      title: 'Automated Security & Adapter Test Suite',
      status: 'IMPLEMENTED',
      detail:
        'Unit & integration tests covering derivation, recovery, backups, checksums, duplicate tx detection, rate limits, and zero-secret rejection.',
    },
    {
      stage: 3,
      title: 'Independent External Security Audit & Native Android Keystore',
      status: 'PENDING_EXTERNAL',
      detail:
        'Required before real funds: third-party cryptographic audit, Capacitor/Android Keystore secure wrapper, and compliance review.',
    },
    {
      stage: 4,
      title: 'TRON Mainnet Real-Value Activation',
      status: 'DISABLED',
      detail:
        'Kept strictly locked until Stage 3 completes and legal/regulatory authorization is explicitly confirmed.',
    },
  ];
}

export function buildWalletCostSummary(): WalletPublicConfigDto['costSummary'] {
  return {
    activeTier: 'FREE_OPEN_SOURCE',
    mandatoryMonthlyCostUsd: 0,
    optionalFutureCosts: [
      'TronGrid Pro API key (optional for higher Mainnet rate limits)',
      'Dedicated TRON Full Node VPS (optional if public RPCs are too slow)',
      'Independent external security audit (mandatory before Mainnet funds)',
      'Legal & regulatory licensing review (varies by jurisdiction)',
      'Google Play / native Android wrapper build & hosting for hardware Keystore',
    ],
  };
}

export function explorerTxUrl(network: 'nile' | 'mainnet', txId: string): string {
  const base = network === 'mainnet' ? TRON_MAINNET_TEMPLATE.explorerBaseUrl : TRON_NILE_CONFIG.explorerBaseUrl;
  return `${base}/#/transaction/${encodeURIComponent(txId)}`;
}

export function explorerAddressUrl(network: 'nile' | 'mainnet', address: string): string {
  const base = network === 'mainnet' ? TRON_MAINNET_TEMPLATE.explorerBaseUrl : TRON_NILE_CONFIG.explorerBaseUrl;
  return `${base}/#/address/${encodeURIComponent(address)}`;
}

export function isOfficialUsdtContract(network: 'nile' | 'mainnet', contractAddress: string, customNileContract?: string): boolean {
  const expected =
    network === 'mainnet'
      ? TRON_MAINNET_TEMPLATE.usdtContractAddress
      : customNileContract?.trim() || TRON_NILE_CONFIG.usdtContractAddress;
  return Boolean(contractAddress && contractAddress.trim() === expected);
}
