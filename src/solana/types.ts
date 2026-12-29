export type SolanaDerivationPreset =
  | 'bip44-change'
  | 'bip44'
  | 'deprecated'
  // Backward-compatible aliases kept for V1 callers and encrypted backups
  | 'phantom-standard'
  | 'phantom-legacy';

export type CanonicalSolanaDerivationMethod = 'bip44-change' | 'bip44' | 'deprecated';

export type SolanaVerificationStatus = 'ACTIVE_WITH_HISTORY' | 'VALID_EMPTY_NO_HISTORY';

export type SolanaRpcErrorCode =
  | 'INVALID_SOLANA_ADDRESS'
  | 'RPC_TIMEOUT'
  | 'RPC_RATE_LIMITED'
  | 'RPC_UNAVAILABLE'
  | 'ZERO_TRUST_SECRET_REJECTED'
  | 'NETWORK_ERROR'
  | 'AUTH_REQUIRED';

export interface SolanaDerivationInfo {
  preset: CanonicalSolanaDerivationMethod;
  accountIndex: number;
  path: string;
  label: string;
  curveScheme: 'SLIP-0010 Ed25519' | 'BIP32 secp256k1 → Ed25519';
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
  preset: CanonicalSolanaDerivationMethod;
  accountIndex: number;
  curveScheme: 'SLIP-0010 Ed25519' | 'BIP32 secp256k1 → Ed25519';
  secretSeed: Uint8Array;
  wipe: () => void;
}

export interface SolanaAccountPreview {
  method: CanonicalSolanaDerivationMethod;
  accountIndex: number;
  path: string;
  curveScheme: 'SLIP-0010 Ed25519' | 'BIP32 secp256k1 → Ed25519';
  publicKeyAddress: string;
  publicKeyHex: string;
}

export interface SolanaDerivationComparisonItem {
  accountIndex: number;
  standard: SolanaAccountPreview;
  legacy: SolanaAccountPreview;
  differs: boolean;
}

export interface SolanaDualDerivationResult extends SolanaDerivationComparisonItem {
  disclaimer: string;
}

export interface SolanaTripleDerivationItem {
  accountIndex: number;
  bip44Change: SolanaAccountPreview;
  bip44: SolanaAccountPreview;
  deprecated: SolanaAccountPreview;
  allDistinct: boolean;
  duplicates: string[];
}

export interface SolanaTripleDerivationResult extends SolanaTripleDerivationItem {
  disclaimer: string;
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

export type SolanaAddressCategoryTag =
  | 'POSITIVE_SOL'
  | 'TOKENS_DETECTED'
  | 'HISTORY_NO_BALANCE'
  | 'NO_ACTIVITY'
  | 'VERIFICATION_ERROR';

export type SolanaTxDirection = 'IN' | 'OUT' | 'NEUTRAL' | 'UNKNOWN';

export interface SolanaSplTokenInfo {
  mint: string;
  tokenAccount: string;
  program: 'SPL Token' | 'Token-2022';
  amountRaw: string;
  uiAmountString: string;
  decimals: number;
  solscanUrl: string;
  usdValue?: number | null;
  priceSource?: string | null;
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
  direction?: SolanaTxDirection;
  solDeltaLamports?: string | null;
  solDeltaSol?: string | null;
  feeLamports?: string | null;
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
  hasOnChainHistory?: boolean;
  verificationStatus?: SolanaVerificationStatus;
  partialWarnings?: string[];
  tokenCount?: number;
  splTokenCount?: number;
  token2022Count?: number;
  emptyTokenAccountsIgnored?: number;
  transactionCount?: number;
  txDetailsFetched?: number;
  lastActivityUtc?: string | null;
  categoryTags?: SolanaAddressCategoryTag[];
  cacheHit?: boolean;
  cacheAgeSec?: number;
  genesisHashVerified?: boolean;
}

export interface SolanaRpcConfigDto {
  network: 'mainnet-beta';
  officialPrimaryEndpoint: string;
  officialGenesisHash: string;
  customRpcConfigured: boolean;
  customRpcHost: string | null;
  activeEndpointHosts: string[];
  updatedAtUtc: string | null;
}

export interface SolanaBatchWalletResultItem {
  address: string;
  ok: boolean;
  snapshot?: SolanaWalletSnapshot;
  errorCode?: SolanaRpcErrorCode;
  errorMessage?: string;
  categoryTags: SolanaAddressCategoryTag[];
}

export interface SolanaBatchScanResponse {
  network: 'mainnet-beta';
  totalRequested: number;
  succeeded: number;
  failed: number;
  fetchedAtUtc: string;
  results: SolanaBatchWalletResultItem[];
}

export interface ReferenceTestResult {
  id: string;
  category: 'BIP39' | 'SLIP-0010' | 'BIP32' | 'RFC8032' | 'SOLANA_REF' | 'CHECKSUM';
  label: string;
  method: string;
  path: string;
  accountIndex: number | null;
  expected: string;
  actual: string;
  passed: boolean;
  error: string | null;
}

export interface PhantomCompatibilitySuiteReport {
  executedAtUtc: string;
  totalTests: number;
  passedTests: number;
  failedTests: number;
  allPassed: boolean;
  compatiblePhantom: boolean;
  durationMs: number;
  results: ReferenceTestResult[];
}

export type SolanaHistorySource =
  | 'GENERATED'
  | 'IMPORTED'
  | 'DISCOVERED'
  | 'TEST_VECTOR'
  | 'READ_ONLY';

export type SolanaHistoryVerificationState =
  | 'PENDING'
  | 'ACTIVE_WITH_HISTORY'
  | 'VALID_EMPTY_NO_HISTORY'
  | 'ERROR';

export interface SolanaPublicHistoryEntry {
  id: string;
  createdAtUtc: string;
  source: SolanaHistorySource;
  method: CanonicalSolanaDerivationMethod | 'public-address';
  path: string;
  accountIndex: number | null;
  publicKeyAddress: string;
  verificationState: SolanaHistoryVerificationState;
  balanceSol: string | null;
  transactionCount: number | null;
  lastActivityUtc: string | null;
  errorMessage: string | null;
}
