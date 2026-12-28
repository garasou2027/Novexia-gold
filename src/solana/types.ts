export type SolanaDerivationPreset = 'phantom-standard' | 'phantom-legacy';

export interface SolanaDerivationInfo {
  preset: SolanaDerivationPreset;
  accountIndex: number;
  path: string;
  label: string;
}

export interface MnemonicValidationResult {
  valid: boolean;
  wordCount: number;
  expectedWordCount: 12 | 24 | null;
  normalizedPhrase: string;
  words: string[];
  invalidWords: string[];
  checksumValid: boolean;
  checksumHex: string | null;
  entropyBits: number | null;
  error: string | null;
}

export interface DerivedSolanaKeypair {
  publicKeyAddress: string;
  publicKeyHex: string;
  derivationPath: string;
  preset: SolanaDerivationPreset;
  accountIndex: number;
  secretSeed: Uint8Array;
  wipe: () => void;
}

export interface SolanaAccountPreview {
  accountIndex: number;
  path: string;
  publicKeyAddress: string;
  publicKeyHex: string;
}

export interface EncryptedSolanaBackup {
  format: 'novexia-solana-phantom-backup';
  version: 1;
  network: 'mainnet-beta';
  compatibility: 'phantom-bip39-slip0010-ed25519';
  derivationPath: string;
  publicKeyAddress: string;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-256-GCM';
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  exportedAtUtc: string;
}

export interface SolanaSplTokenInfo {
  mint: string;
  tokenAccount: string;
  program: 'SPL Token' | 'Token-2022';
  amountRaw: string;
  uiAmountString: string;
  decimals: number;
  solscanUrl: string;
}

export interface SolanaTransactionInfo {
  signature: string;
  slot: number;
  blockTimeUtc: string | null;
  status: 'CONFIRMED' | 'FAILED';
  confirmationStatus: string | null;
  errorSummary: string | null;
  memo: string | null;
  solscanUrl: string;
}

export interface SolanaWalletSnapshot {
  network: 'mainnet-beta';
  address: string;
  balanceLamports: string;
  balanceSol: string;
  splTokens: SolanaSplTokenInfo[];
  transactions: SolanaTransactionInfo[];
  rpcSource: string;
  fetchedAtUtc: string;
  solscanUrl: string;
}
