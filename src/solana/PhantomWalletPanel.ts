import {
  SolanaApiError,
  fetchSolanaBatchSnapshots,
  fetchSolanaRpcConfig,
  fetchSolanaWalletSnapshot,
  updateSolanaRpcConfig,
} from './solanaApi.ts';
import {
  ADDRESS_TAG_META,
  OFFICIAL_SOLANA_MAINNET_RPC,
  classifySolanaAddressTags,
  computeSolanaPortfolioTotals,
  extractUniqueSolanaAddresses,
  formatSignedLamportsToSol,
} from './solanaClassification.ts';
import {
  MAX_SOLANA_ACCOUNT_INDEX,
  SOLANA_COMPATIBILITY_DISCLAIMER,
  SOLANA_DERIVATION_PRESETS,
  classifySolanaVerificationStatus,
  compareAllSolanaDerivationPaths,
  decryptSolanaWalletBackup,
  deriveSolanaAccountPreview,
  deriveSolanaKeypair,
  deriveTripleSolanaAccountPreviews,
  encryptSolanaWalletBackup,
  formatShortSolanaAddress,
  generateSolanaMnemonic,
  isValidSolanaAddress,
  normalizeSolanaAccountIndex,
  resolveCanonicalDerivationMethod,
  validateSolanaMnemonic,
} from './solanaCrypto.ts';
import {
  appendSolanaHistoryEntry,
  clearSolanaPublicHistory,
  detectHistoryDuplicates,
  loadSolanaPublicHistory,
  updateSolanaHistoryVerification,
} from './solanaHistory.ts';
import { phantomGhostSvg, shieldLockSvg, solanaLogoSvg, trashIconSvg } from './solanaIcons.ts';
import { runPhantomCompatibilitySuite } from './solanaReferenceTests.ts';
import type {
  CanonicalSolanaDerivationMethod,
  EncryptedSolanaBackup,
  MnemonicValidationResult,
  PhantomCompatibilitySuiteReport,
  SolanaAddressCategoryTag,
  SolanaDerivationPreset,
  SolanaPublicHistoryEntry,
  SolanaRpcConfigDto,
  SolanaRpcErrorCode,
  SolanaTripleDerivationItem,
  SolanaTripleDerivationResult,
  SolanaTxDirection,
  SolanaWalletSnapshot,
} from './types.ts';

type V2TabId = 'engine' | 'discovery' | 'scanner' | 'tests' | 'history';
type EngineInputMode = 'import' | 'generate';
type HistoryFilter = 'all' | 'duplicates' | 'GENERATED' | 'IMPORTED' | 'DISCOVERED' | 'READ_ONLY';

interface ScannerEntry {
  address: string;
  ok: boolean;
  snapshot?: SolanaWalletSnapshot;
  errorCode?: SolanaRpcErrorCode;
  errorMessage?: string;
  categoryTags: SolanaAddressCategoryTag[];
  fetchedAtUtc: string;
}

const DEMO_PUBLIC_ADDRESSES = [
  {
    label: 'Démo BIP44 Change #0 (vecteur public)',
    address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
  },
  {
    label: 'Démo BIP44 #0 (vecteur public)',
    address: 'GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL',
  },
];

const BATCH_CHUNK_SIZE = 10;

interface LastRpcError {
  code: SolanaRpcErrorCode;
  message: string;
}

interface DiscoveryRow {
  method: CanonicalSolanaDerivationMethod;
  path: string;
  accountIndex: number;
  publicKeyAddress: string;
  status: 'PENDING' | 'SCANNING' | 'ACTIVE_WITH_HISTORY' | 'VALID_EMPTY_NO_HISTORY' | 'ERROR';
  balanceSol: string | null;
  transactionCount: number | null;
  lastActivityUtc: string | null;
  errorCode: SolanaRpcErrorCode | null;
  errorMessage: string | null;
}

const DISCOVERY_THROTTLE_MS = 350;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function spinnerSvg(size = 14): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" class="animate-spin shrink-0" aria-hidden="true">
    <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.25" stroke-width="3"></circle>
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round"></path>
  </svg>`;
}

function methodBadgeLabel(method: CanonicalSolanaDerivationMethod | 'public-address'): string {
  if (method === 'bip44-change') return 'BIP44 Change';
  if (method === 'bip44') return 'BIP44';
  if (method === 'deprecated') return 'Deprecated';
  return 'Adresse publique';
}

function formatUtcShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.replace('T', ' ').slice(0, 19) + ' UTC';
}

function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * NOVEXIA — PHANTOM COMPATIBILITY ENGINE V2
 *
 * Independent cryptographic engine reproducing all 3 public Phantom/Sollet Solana derivation methods:
 * 1. BIP44 Change : m/44'/501'/{index}'/0' (SLIP-0010 Ed25519)
 * 2. BIP44        : m/44'/501'/{index}'    (SLIP-0010 Ed25519)
 * 3. Deprecated   : m/501'/{index}'/0/0    (BIP32 secp256k1 -> Ed25519 seed)
 *
 * ZERO-TRUST: Secrets stay 100% in volatile browser RAM. Backend and local history receive public data ONLY.
 */
export class PhantomWalletPanel {
  private readonly host: HTMLElement;
  private readonly root: HTMLElement;
  private readonly onClose: () => void;

  private activeTab: V2TabId = 'engine';
  private engineMode: EngineInputMode = 'import';
  private preset: CanonicalSolanaDerivationMethod = 'bip44-change';
  private accountIndex = 0;
  private previewStartIndex = 0;

  // Volatile secret state (zero persistence, wiped on reset/dispose)
  private activeMnemonic = '';
  private activePassphrase = '';
  private importDraft = '';
  private importPassphraseDraft = '';
  private showPassphraseOption = false;
  private revealMnemonic = false;
  private validation: MnemonicValidationResult | null = null;
  private tripleComparison: SolanaTripleDerivationResult | null = null;
  private triplePreviews: SolanaTripleDerivationItem[] = [];

  // Mainnet scanner & Balance Detector state
  private activePublicAddress = '';
  private activeDerivationPath = '';
  private scannerInput = '';
  private walletOrigin: 'LOCAL_PHRASE' | 'READ_ONLY_ADDRESS' | null = null;
  private snapshot: SolanaWalletSnapshot | null = null;
  private loading = false;
  private lastRpcError: LastRpcError | null = null;
  private activeFetchController: AbortController | null = null;
  private scannerResults = new Map<string, ScannerEntry>();
  private refreshingAddresses = new Set<string>();
  private batchInputDraft = '';
  private batchScanning = false;
  private batchProgress = { done: 0, total: 0 };
  private batchAbortController: AbortController | null = null;
  private globalRefreshing = false;
  private lastMainnetRefreshUtc: string | null = null;

  // Admin RPC configuration drawer state
  private rpcConfigOpen = false;
  private rpcConfigLoading = false;
  private rpcConfigSaving = false;
  private rpcConfig: SolanaRpcConfigDto | null = null;
  private rpcConfigDraft = '';
  private rpcConfigMsg: { kind: 'ok' | 'err'; text: string } | null = null;

  // Account discovery state
  private discoveryStartIndex = 0;
  private discoveryCount = 3;
  private discoveryMethodScope: 'all' | CanonicalSolanaDerivationMethod = 'all';
  private discoveryRows: DiscoveryRow[] = [];
  private discoveryRunning = false;
  private discoveryAbortController: AbortController | null = null;
  private discoveryProgress = { done: 0, total: 0 };

  // Cryptographic reference tests state (drives strict COMPATIBLE PHANTOM gate)
  private suiteReport: PhantomCompatibilitySuiteReport | null = null;

  // Public-only local history
  private historyEntries: SolanaPublicHistoryEntry[] = [];
  private historyFilter: HistoryFilter = 'all';

  private statusMsg: { kind: 'ok' | 'warn' | 'err'; text: string } | null = null;
  private showBackupExport = false;
  private showBackupImport = false;
  private txConfirmModalOpen = false;

  constructor(host: HTMLElement, opts: { onClose: () => void }) {
    this.host = host;
    this.onClose = opts.onClose;
    this.root = h(
      'div',
      'w-full max-w-full box-border overflow-x-hidden px-3 sm:px-6 py-5 bg-[#04060A] text-[#E5E7EB]',
    );
    this.root.setAttribute('data-phantom-wallet-panel', '1');
    this.host.replaceChildren(this.root);

    this.historyEntries = loadSolanaPublicHistory();
    // Run the deterministic reference suite on startup so the COMPATIBLE PHANTOM badge is never hardcoded
    this.suiteReport = runPhantomCompatibilitySuite();
    this.render();
  }

  private cancelInFlightLookup(): void {
    if (this.activeFetchController) {
      this.activeFetchController.abort();
      this.activeFetchController = null;
    }
  }

  private stopDiscovery(): void {
    if (this.discoveryAbortController) {
      this.discoveryAbortController.abort();
      this.discoveryAbortController = null;
    }
    this.discoveryRunning = false;
  }

  private stopBatchScan(): void {
    if (this.batchAbortController) {
      this.batchAbortController.abort();
      this.batchAbortController = null;
    }
    this.batchScanning = false;
    this.globalRefreshing = false;
  }

  public wipeMemory(): void {
    this.cancelInFlightLookup();
    this.stopDiscovery();
    this.stopBatchScan();
    this.activeMnemonic = '';
    this.activePassphrase = '';
    this.importDraft = '';
    this.importPassphraseDraft = '';
    this.validation = null;
    this.tripleComparison = null;
    this.triplePreviews = [];
    this.activePublicAddress = '';
    this.activeDerivationPath = '';
    this.scannerInput = '';
    this.walletOrigin = null;
    this.snapshot = null;
    this.lastRpcError = null;
    this.loading = false;
    this.revealMnemonic = false;
    this.showBackupExport = false;
    this.showBackupImport = false;
    this.txConfirmModalOpen = false;
    this.discoveryRows = [];
    this.discoveryProgress = { done: 0, total: 0 };
    this.previewStartIndex = 0;
    this.statusMsg = {
      kind: 'ok',
      text: 'Mémoire volatile effacée : phrase secrète, passphrase, clés dérivées et scans actifs supprimés du navigateur.',
    };
    this.render();
  }

  private runCompatibilityTests(): void {
    this.suiteReport = runPhantomCompatibilitySuite();
    this.statusMsg = this.suiteReport.compatiblePhantom
      ? {
          kind: 'ok',
          text: `Validation cryptographique réussie : ${this.suiteReport.passedTests}/${this.suiteReport.totalTests} tests officiels conformes (${this.suiteReport.durationMs} ms). Badge COMPATIBLE PHANTOM activé.`,
        }
      : {
          kind: 'err',
          text: `Échec de compatibilité : ${this.suiteReport.failedTests} test(s) non conforme(s). Badge COMPATIBLE PHANTOM désactivé.`,
        };
    this.render();
  }

  private applyMnemonic(
    phrase: string,
    sourceKind: 'IMPORTED' | 'GENERATED',
    sourceLabel: string,
    passphrase = '',
    clearDraftInputs = true,
  ): void {
    const val = validateSolanaMnemonic(phrase);
    this.validation = val;
    if (!val.valid) {
      this.statusMsg = { kind: 'err', text: val.error ?? 'Phrase BIP39 invalide.' };
      this.render();
      return;
    }

    this.activeMnemonic = val.normalizedPhrase;
    this.activePassphrase = passphrase;
    if (clearDraftInputs) {
      this.importDraft = '';
      this.importPassphraseDraft = '';
    }
    this.walletOrigin = 'LOCAL_PHRASE';
    this.lastRpcError = null;
    this.snapshot = null;
    this.deriveAndSelectAccount(this.accountIndex, this.preset, false);

    // Log ONLY public derived address for all 3 methods (never the mnemonic!)
    if (this.tripleComparison) {
      const entries = [
        this.tripleComparison.bip44Change,
        this.tripleComparison.bip44,
        this.tripleComparison.deprecated,
      ];
      for (const item of entries) {
        this.historyEntries = appendSolanaHistoryEntry({
          source: sourceKind,
          method: item.method,
          path: item.path,
          accountIndex: item.accountIndex,
          publicKeyAddress: item.publicKeyAddress,
          verificationState: 'PENDING',
        });
      }
    }

    const passNote = this.activePassphrase ? ' · passphrase BIP39 active' : '';
    this.statusMsg = {
      kind: 'ok',
      text: `${sourceLabel} (${val.wordCount} mots, checksum SHA-256 valide${passNote}). 3 chemins dérivés localement sans aucun envoi serveur.`,
    };
    this.render();
    void this.refreshOnChain();
  }

  private deriveAndSelectAccount(
    index: number,
    preset: SolanaDerivationPreset = this.preset,
    triggerRefresh = true,
  ): void {
    if (!this.activeMnemonic) return;
    this.accountIndex = normalizeSolanaAccountIndex(index);
    this.preset = resolveCanonicalDerivationMethod(preset);

    if (
      this.accountIndex < this.previewStartIndex ||
      this.accountIndex >= this.previewStartIndex + 6
    ) {
      this.previewStartIndex = Math.max(
        0,
        Math.min(MAX_SOLANA_ACCOUNT_INDEX - 5, Math.floor(this.accountIndex / 6) * 6),
      );
    }

    const kp = deriveSolanaKeypair(
      this.activeMnemonic,
      this.preset,
      this.accountIndex,
      this.activePassphrase,
    );
    try {
      this.activePublicAddress = kp.publicKeyAddress;
      this.activeDerivationPath = kp.derivationPath;
    } finally {
      kp.wipe();
    }

    this.tripleComparison = compareAllSolanaDerivationPaths(
      this.activeMnemonic,
      this.accountIndex,
      this.activePassphrase,
    );
    this.triplePreviews = deriveTripleSolanaAccountPreviews(
      this.activeMnemonic,
      6,
      this.previewStartIndex,
      this.activePassphrase,
    );

    if (triggerRefresh) {
      this.snapshot = null;
      this.lastRpcError = null;
      void this.refreshOnChain();
    }
  }

  private shiftPreviewWindow(delta: number): void {
    if (!this.activeMnemonic) return;
    this.previewStartIndex = Math.max(
      0,
      Math.min(MAX_SOLANA_ACCOUNT_INDEX - 5, this.previewStartIndex + delta),
    );
    this.triplePreviews = deriveTripleSolanaAccountPreviews(
      this.activeMnemonic,
      6,
      this.previewStartIndex,
      this.activePassphrase,
    );
    this.render();
  }

  private recordScannerSuccess(snap: SolanaWalletSnapshot): void {
    const tags =
      snap.categoryTags && snap.categoryTags.length > 0
        ? snap.categoryTags
        : classifySolanaAddressTags({
            balanceLamports: snap.balanceLamports,
            tokenCount: snap.tokenCount ?? snap.splTokens.length,
            transactionCount: snap.transactionCount ?? snap.transactions.length,
          });
    this.scannerResults.set(snap.address, {
      address: snap.address,
      ok: true,
      snapshot: { ...snap, categoryTags: tags },
      categoryTags: tags,
      fetchedAtUtc: snap.fetchedAtUtc,
    });
    if (!this.lastMainnetRefreshUtc || snap.fetchedAtUtc > this.lastMainnetRefreshUtc) {
      this.lastMainnetRefreshUtc = snap.fetchedAtUtc;
    }
  }

  private recordScannerError(
    address: string,
    errorCode: SolanaRpcErrorCode,
    errorMessage: string,
  ): void {
    const nowUtc = new Date().toISOString();
    this.scannerResults.set(address, {
      address,
      ok: false,
      errorCode,
      errorMessage,
      categoryTags: ['VERIFICATION_ERROR'],
      fetchedAtUtc: nowUtc,
    });
  }

  private async refreshOnChain(force = false): Promise<void> {
    if (!this.activePublicAddress || !isValidSolanaAddress(this.activePublicAddress)) return;

    this.cancelInFlightLookup();
    const controller = new AbortController();
    this.activeFetchController = controller;
    const targetAddress = this.activePublicAddress;

    this.loading = true;
    this.lastRpcError = null;
    this.render();

    try {
      const data = await fetchSolanaWalletSnapshot(targetAddress, {
        signal: controller.signal,
        force,
      });
      if (this.activeFetchController !== controller || this.activePublicAddress !== targetAddress) {
        return;
      }
      this.snapshot = data;
      this.lastRpcError = null;
      this.recordScannerSuccess(data);
      const vStatus =
        data.verificationStatus ??
        classifySolanaVerificationStatus({
          balanceLamports: data.balanceLamports,
          splTokenCount: data.splTokens.length,
          transactionCount: data.transactions.length,
        });
      this.historyEntries = updateSolanaHistoryVerification(targetAddress, {
        verificationState: vStatus,
        balanceSol: data.balanceSol,
        transactionCount: data.transactionCount ?? data.transactions.length,
        lastActivityUtc: data.lastActivityUtc ?? null,
        errorMessage: null,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      if (this.activeFetchController !== controller || this.activePublicAddress !== targetAddress) {
        return;
      }
      this.snapshot = null;
      if (err instanceof SolanaApiError) {
        this.lastRpcError = { code: err.code, message: err.message };
        this.recordScannerError(targetAddress, err.code, err.message);
        this.statusMsg = {
          kind: err.code === 'RPC_TIMEOUT' || err.code === 'RPC_RATE_LIMITED' ? 'warn' : 'err',
          text: err.message,
        };
        this.historyEntries = updateSolanaHistoryVerification(targetAddress, {
          verificationState: 'ERROR',
          errorMessage: `${err.code}: ${err.message}`,
        });
      } else {
        const msg =
          err instanceof Error
            ? err.message
            : 'Impossible de charger les données publiques Solana Mainnet.';
        this.lastRpcError = { code: 'RPC_UNAVAILABLE', message: msg };
        this.recordScannerError(targetAddress, 'RPC_UNAVAILABLE', msg);
        this.historyEntries = updateSolanaHistoryVerification(targetAddress, {
          verificationState: 'ERROR',
          errorMessage: msg,
        });
      }
    } finally {
      if (this.activeFetchController === controller) {
        this.activeFetchController = null;
        this.loading = false;
        this.render();
      }
    }
  }

  private async refreshSingleAddressRow(address: string, force = true): Promise<void> {
    if (!isValidSolanaAddress(address) || this.refreshingAddresses.has(address)) return;
    this.refreshingAddresses.add(address);
    this.render();

    try {
      const snap = await fetchSolanaWalletSnapshot(address, { force });
      this.recordScannerSuccess(snap);
      if (this.activePublicAddress === address) {
        this.snapshot = snap;
        this.lastRpcError = null;
      }
      const vStatus =
        snap.verificationStatus ??
        classifySolanaVerificationStatus({
          balanceLamports: snap.balanceLamports,
          splTokenCount: snap.splTokens.length,
          transactionCount: snap.transactions.length,
        });
      this.historyEntries = updateSolanaHistoryVerification(address, {
        verificationState: vStatus,
        balanceSol: snap.balanceSol,
        transactionCount: snap.transactionCount ?? snap.transactions.length,
        lastActivityUtc: snap.lastActivityUtc ?? null,
        errorMessage: null,
      });
    } catch (err) {
      const code: SolanaRpcErrorCode =
        err instanceof SolanaApiError ? err.code : 'RPC_UNAVAILABLE';
      const msg =
        err instanceof Error ? err.message : 'Erreur de vérification Solana Mainnet.';
      this.recordScannerError(address, code, msg);
      if (this.activePublicAddress === address) {
        this.snapshot = null;
        this.lastRpcError = { code, message: msg };
      }
    } finally {
      this.refreshingAddresses.delete(address);
      this.render();
    }
  }

  private async runBatchScan(addresses: string[], force = false, label = 'Scan par lot'): Promise<void> {
    if (addresses.length === 0) return;
    this.stopBatchScan();
    const controller = new AbortController();
    this.batchAbortController = controller;
    this.batchScanning = true;
    if (force) this.globalRefreshing = true;
    this.batchProgress = { done: 0, total: addresses.length };
    this.render();

    let okCount = 0;
    let errCount = 0;

    try {
      for (let i = 0; i < addresses.length; i += BATCH_CHUNK_SIZE) {
        if (controller.signal.aborted) break;
        const chunk = addresses.slice(i, i + BATCH_CHUNK_SIZE);
        try {
          const resp = await fetchSolanaBatchSnapshots(chunk, {
            force,
            signal: controller.signal,
          });
          if (resp.fetchedAtUtc && (!this.lastMainnetRefreshUtc || resp.fetchedAtUtc > this.lastMainnetRefreshUtc)) {
            this.lastMainnetRefreshUtc = resp.fetchedAtUtc;
          }
          for (const item of resp.results) {
            if (item.ok && item.snapshot) {
              this.recordScannerSuccess(item.snapshot);
              if (this.activePublicAddress === item.address) {
                this.snapshot = item.snapshot;
                this.lastRpcError = null;
              }
              const vStatus =
                item.snapshot.verificationStatus ??
                classifySolanaVerificationStatus({
                  balanceLamports: item.snapshot.balanceLamports,
                  splTokenCount: item.snapshot.splTokens.length,
                  transactionCount: item.snapshot.transactions.length,
                });
              this.historyEntries = appendSolanaHistoryEntry({
                source: 'READ_ONLY',
                method: 'public-address',
                path: 'Balance Detector (lot Mainnet)',
                accountIndex: null,
                publicKeyAddress: item.address,
                verificationState: vStatus,
                balanceSol: item.snapshot.balanceSol,
                transactionCount: item.snapshot.transactionCount ?? item.snapshot.transactions.length,
                lastActivityUtc: item.snapshot.lastActivityUtc ?? null,
              });
              okCount++;
            } else {
              const code: SolanaRpcErrorCode = item.errorCode ?? 'RPC_UNAVAILABLE';
              const msg = item.errorMessage ?? 'Erreur de vérification Solana Mainnet.';
              this.recordScannerError(item.address, code, msg);
              errCount++;
            }
          }
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') break;
          const code: SolanaRpcErrorCode =
            err instanceof SolanaApiError ? err.code : 'RPC_UNAVAILABLE';
          const msg =
            err instanceof Error ? err.message : 'Erreur réseau lors du scan par lot Mainnet.';
          for (const addr of chunk) {
            this.recordScannerError(addr, code, msg);
            errCount++;
          }
          if (code === 'AUTH_REQUIRED') {
            this.statusMsg = {
              kind: 'err',
              text: 'Scan interrompu : session authentifiée requise pour interroger Solana Mainnet.',
            };
            break;
          }
        }
        this.batchProgress = {
          done: Math.min(addresses.length, i + chunk.length),
          total: addresses.length,
        };
        this.render();
      }
      if (!controller.signal.aborted && this.statusMsg?.kind !== 'err') {
        this.statusMsg = {
          kind: errCount > 0 ? 'warn' : 'ok',
          text: `${label} terminé : ${okCount} adresse(s) vérifiée(s) sur Solana Mainnet${errCount > 0 ? ` · ${errCount} erreur(s) RPC` : ''}.`,
        };
      }
    } finally {
      if (this.batchAbortController === controller) {
        this.batchAbortController = null;
        this.batchScanning = false;
        this.globalRefreshing = false;
        this.render();
      }
    }
  }

  private async refreshAllScannedMainnet(): Promise<void> {
    const addresses = Array.from(this.scannerResults.keys());
    if (this.activePublicAddress && !addresses.includes(this.activePublicAddress)) {
      addresses.unshift(this.activePublicAddress);
    }
    if (addresses.length === 0) {
      this.statusMsg = {
        kind: 'warn',
        text: 'Ajoutez d’abord au moins une adresse publique Solana Mainnet à vérifier.',
      };
      this.render();
      return;
    }
    await this.runBatchScan(addresses, true, 'Actualisation Mainnet forcée');
  }

  private async loadAdminRpcConfig(): Promise<void> {
    this.rpcConfigLoading = true;
    this.rpcConfigMsg = null;
    this.render();
    try {
      const cfg = await fetchSolanaRpcConfig();
      this.rpcConfig = cfg;
      this.rpcConfigDraft = cfg.customRpcConfigured && cfg.customRpcHost ? `https://${cfg.customRpcHost}` : '';
    } catch (err) {
      this.rpcConfig = null;
      this.rpcConfigMsg = {
        kind: 'err',
        text:
          err instanceof SolanaApiError && err.code === 'AUTH_REQUIRED'
            ? 'Accès administrateur requis pour lire ou modifier la configuration RPC Mainnet.'
            : err instanceof Error
              ? err.message
              : 'Impossible de charger la configuration RPC.',
      };
    } finally {
      this.rpcConfigLoading = false;
      this.render();
    }
  }

  private async saveAdminRpcConfig(customUrl: string | null): Promise<void> {
    this.rpcConfigSaving = true;
    this.rpcConfigMsg = null;
    this.render();
    try {
      const cfg = await updateSolanaRpcConfig(customUrl);
      this.rpcConfig = cfg;
      this.rpcConfigDraft = customUrl ? customUrl : '';
      this.rpcConfigMsg = {
        kind: 'ok',
        text: customUrl
          ? `Fournisseur RPC Mainnet vérifié (Genesis Hash officiel validé) : ${cfg.customRpcHost}`
          : 'Configuration réinitialisée vers le nœud officiel Solana Mainnet-Beta.',
      };
    } catch (err) {
      this.rpcConfigMsg = {
        kind: 'err',
        text: err instanceof Error ? err.message : 'Échec de mise à jour du RPC Mainnet.',
      };
    } finally {
      this.rpcConfigSaving = false;
      this.render();
    }
  }

  private async runAccountDiscovery(): Promise<void> {
    if (!this.activeMnemonic) {
      this.statusMsg = {
        kind: 'warn',
        text: 'Importez ou générez d’abord votre phrase BIP39 dans l’onglet Moteur & Dérivation.',
      };
      this.render();
      return;
    }

    this.stopDiscovery();
    const controller = new AbortController();
    this.discoveryAbortController = controller;
    this.discoveryRunning = true;

    const start = normalizeSolanaAccountIndex(this.discoveryStartIndex);
    const count = Math.max(1, Math.min(10, Math.trunc(this.discoveryCount)));
    const end = Math.min(MAX_SOLANA_ACCOUNT_INDEX, start + count - 1);
    const methods: CanonicalSolanaDerivationMethod[] =
      this.discoveryMethodScope === 'all'
        ? ['bip44-change', 'bip44', 'deprecated']
        : [this.discoveryMethodScope];

    const rows: DiscoveryRow[] = [];
    for (let idx = start; idx <= end; idx++) {
      for (const method of methods) {
        const preview = deriveSolanaAccountPreview(
          this.activeMnemonic,
          method,
          idx,
          this.activePassphrase,
        );
        rows.push({
          method,
          path: preview.path,
          accountIndex: idx,
          publicKeyAddress: preview.publicKeyAddress,
          status: 'PENDING',
          balanceSol: null,
          transactionCount: null,
          lastActivityUtc: null,
          errorCode: null,
          errorMessage: null,
        });
      }
    }

    this.discoveryRows = rows;
    this.discoveryProgress = { done: 0, total: rows.length };
    this.render();

    for (let i = 0; i < rows.length; i++) {
      if (controller.signal.aborted) break;
      const row = rows[i]!;
      row.status = 'SCANNING';
      this.render();

      try {
        const snap = await fetchSolanaWalletSnapshot(row.publicKeyAddress, controller.signal);
        this.recordScannerSuccess(snap);
        const status =
          snap.verificationStatus ??
          classifySolanaVerificationStatus({
            balanceLamports: snap.balanceLamports,
            splTokenCount: snap.splTokens.length,
            transactionCount: snap.transactions.length,
          });
        row.status = status;
        row.balanceSol = snap.balanceSol;
        row.transactionCount = snap.transactionCount ?? snap.transactions.length;
        row.lastActivityUtc = snap.lastActivityUtc ?? null;
        this.historyEntries = appendSolanaHistoryEntry({
          source: 'DISCOVERED',
          method: row.method,
          path: row.path,
          accountIndex: row.accountIndex,
          publicKeyAddress: row.publicKeyAddress,
          verificationState: status,
          balanceSol: row.balanceSol,
          transactionCount: row.transactionCount,
          lastActivityUtc: row.lastActivityUtc,
        });
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') break;
        if (err instanceof SolanaApiError) {
          row.status = 'ERROR';
          row.errorCode = err.code;
          row.errorMessage = err.message;
          this.recordScannerError(row.publicKeyAddress, err.code, err.message);
          this.historyEntries = appendSolanaHistoryEntry({
            source: 'DISCOVERED',
            method: row.method,
            path: row.path,
            accountIndex: row.accountIndex,
            publicKeyAddress: row.publicKeyAddress,
            verificationState: 'ERROR',
            errorMessage: `${err.code}: ${err.message}`,
          });
          // Back off politely on HTTP 429 or auth stop
          if (err.code === 'AUTH_REQUIRED') {
            this.discoveryProgress = { done: i + 1, total: rows.length };
            this.statusMsg = {
              kind: 'err',
              text: 'Découverte interrompue : session requise pour interroger Solana Mainnet.',
            };
            break;
          }
        } else {
          row.status = 'ERROR';
          row.errorCode = 'RPC_UNAVAILABLE';
          row.errorMessage = err instanceof Error ? err.message : 'Erreur RPC';
          this.recordScannerError(row.publicKeyAddress, 'RPC_UNAVAILABLE', row.errorMessage);
        }
      }

      this.discoveryProgress = { done: i + 1, total: rows.length };
      this.render();

      if (i < rows.length - 1 && !controller.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, DISCOVERY_THROTTLE_MS));
      }
    }

    if (this.discoveryAbortController === controller) {
      this.discoveryAbortController = null;
      this.discoveryRunning = false;
      this.render();
    }
  }

  private openAddressInScanner(addr: string, methodLabel = 'Adresse publique directe'): void {
    const clean = addr.trim();
    if (!isValidSolanaAddress(clean)) {
      this.statusMsg = {
        kind: 'err',
        text: 'Adresse publique Solana invalide (format Base58, 32 octets attendus).',
      };
      this.render();
      return;
    }
    this.scannerInput = clean;
    this.activePublicAddress = clean;
    this.activeDerivationPath = methodLabel;
    this.walletOrigin = 'READ_ONLY_ADDRESS';
    this.snapshot = null;
    this.lastRpcError = null;
    this.activeTab = 'scanner';
    this.historyEntries = appendSolanaHistoryEntry({
      source: 'READ_ONLY',
      method: 'public-address',
      path: methodLabel,
      accountIndex: null,
      publicKeyAddress: clean,
      verificationState: 'PENDING',
    });
    void this.refreshOnChain();
  }

  private async copyText(val: string, label: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(val);
      this.statusMsg = { kind: 'ok', text: `${label} copié.` };
    } catch {
      this.statusMsg = { kind: 'warn', text: 'Copie automatique bloquée par le navigateur.' };
    }
    this.render();
  }

  private render(): void {
    this.root.replaceChildren();
    const wrap = h('div', 'max-w-6xl mx-auto flex flex-col gap-5 min-w-0');

    // Header
    wrap.appendChild(this.renderHeader());

    // Live KPI counters strip
    wrap.appendChild(this.renderKpiStrip());

    // Zero-trust security notice
    const secCard = h(
      'div',
      'rounded-xl border border-[#D4AF37]/30 bg-[#0A0803] px-4 py-2.5 text-[11px] sm:text-xs text-[#CBD5E1] flex items-start gap-2.5',
    );
    const sIcon = h('span', 'text-[#F0D98A] mt-0.5 shrink-0');
    sIcon.innerHTML = shieldLockSvg(15);
    secCard.append(
      sIcon,
      h(
        'div',
        'leading-relaxed',
        'Zero-Trust local : BIP39, SLIP-0010 Ed25519 et BIP32 Deprecated s’exécutent uniquement en RAM locale. Aucune phrase secrète, passphrase ou clé privée n’est envoyée au serveur, à Firebase, aux logs ou dans l’historique local.',
      ),
    );
    wrap.appendChild(secCard);

    // Status message banner
    if (this.statusMsg) {
      const cls =
        this.statusMsg.kind === 'ok'
          ? 'border-[#14F195]/40 bg-[#14F195]/10 text-[#14F195]'
          : this.statusMsg.kind === 'warn'
            ? 'border-[#D4AF37]/55 bg-[#D4AF37]/10 text-[#F0D98A]'
            : 'border-rose-500/45 bg-rose-500/10 text-rose-200';
      const box = h(
        'div',
        `rounded-xl border px-4 py-2.5 text-xs font-semibold transition-all duration-200 ${cls}`,
        this.statusMsg.text,
      );
      box.setAttribute('data-phantom-status-banner', this.statusMsg.kind);
      wrap.appendChild(box);
    }

    // Main V2 navigation tabs
    wrap.appendChild(this.renderTabBar());

    // Active view
    if (this.activeTab === 'engine') {
      wrap.appendChild(this.renderEngineTab());
    } else if (this.activeTab === 'discovery') {
      wrap.appendChild(this.renderDiscoveryTab());
    } else if (this.activeTab === 'scanner') {
      wrap.appendChild(this.renderScannerTab());
    } else if (this.activeTab === 'tests') {
      wrap.appendChild(this.renderReferenceTestsTab());
    } else {
      wrap.appendChild(this.renderHistoryTab());
    }

    // Backup import box (inline)
    if (this.showBackupImport) {
      wrap.appendChild(this.renderBackupImportBox());
    }

    // Tx security modal
    if (this.txConfirmModalOpen) {
      wrap.appendChild(this.renderTxConfirmModal());
    }

    // Transparency footer
    const foot = h(
      'div',
      'rounded-xl border border-[#D4AF37]/25 bg-[#07090F] px-4 py-3 text-[11px] text-[#94A3B8] leading-relaxed flex flex-col gap-1',
    );
    foot.setAttribute('data-phantom-disclaimer', '1');
    foot.append(
      h('div', 'font-black tracking-wider text-[#F0D98A] text-[10px]', 'PORTÉE CRYPTOGRAPHIQUE & TRANSPARENCE'),
      h('p', '', SOLANA_COMPATIBILITY_DISCLAIMER),
      h(
        'p',
        'text-[#94A3B8]/80',
        'NOVEXIA GOLD IA est un moteur indépendant non affilié à Phantom Technologies. Il est strictement interdit d’utiliser le générateur pour rechercher des phrases appartenant à des tiers. Module isolé de TRON TRC20, paiements USDT, Firebase et administration.',
      ),
    );
    wrap.appendChild(foot);

    this.root.appendChild(wrap);
  }

  private renderHeader(): HTMLElement {
    const header = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/55 bg-gradient-to-br from-[#140f05] via-[#06080F] to-[#080B14] p-4 sm:p-6 shadow-[0_0_32px_rgba(212,175,55,0.14)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 min-w-0',
    );
    const titleCol = h('div', 'flex items-start gap-3 min-w-0');
    const logoWrap = h(
      'div',
      'w-12 h-12 rounded-xl border border-[#D4AF37]/60 bg-[#141008] flex items-center justify-center shrink-0 shadow-[0_0_20px_rgba(212,175,55,0.2)]',
    );
    logoWrap.innerHTML = phantomGhostSvg(26);

    const titleText = h('div', 'min-w-0');
    const badges = h('div', 'flex flex-wrap items-center gap-2 mb-1.5');
    // Strict rule: NEVER display COMPATIBLE PHANTOM unless reference tests actually passed
    const compatible = this.suiteReport?.compatiblePhantom === true;
    const compatBadge = h(
      'span',
      `rounded-md border px-2 py-0.5 text-[10px] font-black tracking-[0.1em] ${
        compatible
          ? 'border-[#14F195]/60 bg-[#14F195]/15 text-[#14F195]'
          : 'border-rose-500/60 bg-rose-500/15 text-rose-200'
      }`,
      compatible ? '✓ COMPATIBLE PHANTOM' : 'TESTS REQUIS / NON VALIDÉ',
    );
    compatBadge.setAttribute('data-phantom-compat-badge', compatible ? 'pass' : 'fail');
    badges.append(
      compatBadge,
      h(
        'span',
        'rounded-md border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-2 py-0.5 text-[10px] font-black tracking-[0.1em] text-[#F0D98A]',
        'MOTEUR V2 · 3 MÉTHODES',
      ),
      h(
        'span',
        'rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-black tracking-[0.1em] text-[#CBD5E1]',
        'SOLANA MAINNET',
      ),
    );

    titleText.append(
      badges,
      h(
        'h1',
        'text-lg sm:text-2xl font-black tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-[#F0D98A] via-[#D4AF37] to-[#14F195]',
        'NOVEXIA — PHANTOM COMPATIBILITY ENGINE V2',
      ),
      h(
        'p',
        'text-xs sm:text-sm text-[#CBD5E1]/85 mt-1 leading-relaxed',
        "BIP44 Change (m/44'/501'/i'/0') · BIP44 (m/44'/501'/i') · Deprecated Sollet (m/501'/i'/0/0) — validation mathématique sur vecteurs officiels.",
      ),
    );
    titleCol.append(logoWrap, titleText);

    const actions = h('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const wipeBtn = h(
      'button',
      'inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-[11px] font-black tracking-wider text-rose-200 hover:bg-rose-500/25 cursor-pointer transition-all duration-200',
    );
    wipeBtn.type = 'button';
    wipeBtn.setAttribute('data-phantom-wipe', '1');
    wipeBtn.innerHTML = trashIconSvg(14);
    wipeBtn.appendChild(document.createTextNode('EFFACER MÉMOIRE'));
    wipeBtn.addEventListener('click', () => this.wipeMemory());

    const backBtn = h(
      'button',
      'rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-3 py-2 text-[11px] font-bold tracking-wider text-[#F0D98A] hover:border-[#D4AF37] hover:bg-[#D4AF37]/20 cursor-pointer transition-all duration-200',
      'RETOUR GOLD',
    );
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => {
      this.wipeMemory();
      this.onClose();
    });
    actions.append(wipeBtn, backBtn);
    header.append(titleCol, actions);
    return header;
  }

  private renderKpiStrip(): HTMLElement {
    const strip = h('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3 min-w-0');
    const dupInfo = detectHistoryDuplicates(this.historyEntries);
    const activeCount = this.historyEntries.filter(
      (e) => e.verificationState === 'ACTIVE_WITH_HISTORY',
    ).length;

    const mk = (label: string, val: string, sub: string, accent: string, attr?: string) => {
      const box = h(
        'div',
        'rounded-xl border border-[#D4AF37]/30 bg-[#080B12] px-3.5 py-3 flex flex-col gap-0.5 min-w-0',
      );
      if (attr) box.setAttribute(attr, '1');
      box.append(
        h('span', 'text-[10px] font-black tracking-wider text-[#94A3B8] truncate', label),
        h('span', `text-lg sm:text-xl font-black font-mono ${accent} truncate`, val),
        h('span', 'text-[10px] text-[#64748B] truncate', sub),
      );
      return box;
    };

    const r = this.suiteReport;
    strip.append(
      mk(
        'TESTS DE RÉFÉRENCE',
        r ? `${r.passedTests} / ${r.totalTests}` : '0 / 0',
        r?.allPassed ? `Conforme (${r.durationMs} ms)` : 'Vérification requise',
        r?.allPassed ? 'text-[#14F195]' : 'text-rose-300',
        'data-kpi-tests',
      ),
      mk(
        'COMPTES DÉRIVÉS (ACTIFS)',
        String(this.triplePreviews.length * 3),
        this.activeMnemonic ? `3 méthodes × ${this.triplePreviews.length} index` : 'Importez / générez',
        'text-[#F0D98A]',
      ),
      mk(
        'ACTIFS ON-CHAIN',
        String(activeCount),
        'Comptes avec solde ou tx',
        activeCount > 0 ? 'text-[#14F195]' : 'text-[#CBD5E1]',
      ),
      mk(
        'HISTORIQUE LOCAL',
        String(this.historyEntries.length),
        dupInfo.duplicateAddresses.size > 0
          ? `${dupInfo.duplicateAddresses.size} doublon(s) détecté(s)`
          : '0 doublon · Public uniquement',
        dupInfo.duplicateAddresses.size > 0 ? 'text-amber-300' : 'text-[#CBD5E1]',
      ),
    );
    return strip;
  }

  private renderTabBar(): HTMLElement {
    const bar = h('div', 'flex flex-wrap gap-2 border-b border-[#D4AF37]/25 pb-3');
    const mk = (id: V2TabId, label: string) => {
      const active = this.activeTab === id;
      const b = h(
        'button',
        `rounded-xl px-3.5 py-2 text-[11px] sm:text-xs font-black tracking-wider border cursor-pointer transition-all duration-200 ${
          active
            ? 'border-[#D4AF37] bg-gradient-to-r from-[#D4AF37]/25 to-[#D4AF37]/10 text-[#F0D98A] shadow-[0_0_16px_rgba(212,175,55,0.2)]'
            : 'border-white/10 bg-[#080B12] text-[#94A3B8] hover:border-[#D4AF37]/45 hover:text-[#F0D98A]'
        }`,
        label,
      );
      b.type = 'button';
      b.setAttribute('data-phantom-tab', id);
      b.addEventListener('click', () => {
        this.activeTab = id;
        this.render();
      });
      return b;
    };
    bar.append(
      mk('engine', 'MOTEUR & DÉRIVATION'),
      mk('discovery', 'DÉCOUVERTE'),
      mk('scanner', 'SCANNER MAINNET'),
      mk('tests', 'TESTS OFFICIELS'),
      mk('history', 'HISTORIQUE LOCAL'),
    );
    return bar;
  }

  private renderEngineTab(): HTMLElement {
    const wrap = h('div', 'flex flex-col gap-4 min-w-0');

    // Sub-switch: Import vs Native Generator
    const modeRow = h('div', 'flex flex-wrap gap-2');
    const mkSub = (m: EngineInputMode, label: string) => {
      const active = this.engineMode === m;
      const b = h(
        'button',
        `rounded-lg border px-3.5 py-1.5 text-[11px] font-black tracking-wider cursor-pointer transition-all duration-200 ${
          active
            ? 'border-[#14F195]/60 bg-[#14F195]/15 text-[#14F195]'
            : 'border-white/15 bg-[#080B12] text-[#94A3B8] hover:border-[#D4AF37]/45 hover:text-white'
        }`,
        label,
      );
      b.type = 'button';
      b.setAttribute('data-phantom-mode', m);
      b.addEventListener('click', () => {
        this.engineMode = m;
        this.render();
      });
      return b;
    };
    modeRow.append(
      mkSub('import', 'IMPORTER (12 / 24 MOTS)'),
      mkSub('generate', 'GÉNÉRATEUR NATIF (12 / 24 MOTS)'),
    );
    wrap.appendChild(modeRow);

    wrap.appendChild(
      this.engineMode === 'import' ? this.renderImportSection() : this.renderCreateSection(),
    );

    if (this.walletOrigin === 'LOCAL_PHRASE' && this.tripleComparison) {
      wrap.appendChild(this.renderTripleComparisonCard());
    }

    if (this.activePublicAddress) {
      wrap.appendChild(this.renderWalletScannerCard());
    }

    return wrap;
  }

  private renderMethodSelectorGrid(onSelect: (preset: CanonicalSolanaDerivationMethod) => void): HTMLElement {
    const grid = h('div', 'grid grid-cols-1 md:grid-cols-3 gap-3 min-w-0');
    for (const p of SOLANA_DERIVATION_PRESETS) {
      const selected = this.preset === p.preset;
      const btn = h(
        'button',
        `rounded-xl border p-3.5 text-left cursor-pointer transition-all duration-200 min-w-0 ${
          selected
            ? 'border-[#D4AF37] bg-[#D4AF37]/12 shadow-[0_0_18px_rgba(212,175,55,0.18)]'
            : 'border-white/15 bg-[#04060A] hover:border-[#D4AF37]/50'
        }`,
      );
      btn.type = 'button';
      btn.setAttribute('data-phantom-preset', p.preset);

      const top = h('div', 'flex items-center justify-between gap-2');
      top.append(
        h(
          'span',
          `text-xs font-black tracking-wider ${selected ? 'text-[#F0D98A]' : 'text-white'}`,
          p.shortLabel.toUpperCase(),
        ),
        h(
          'span',
          `rounded px-1.5 py-0.5 text-[9px] font-black tracking-wider shrink-0 ${
            selected
              ? 'border border-[#D4AF37]/60 bg-[#D4AF37]/20 text-[#F0D98A]'
              : 'border border-white/15 bg-white/5 text-[#94A3B8]'
          }`,
          selected ? 'ACTIF' : 'CHOISIR',
        ),
      );
      btn.append(
        top,
        h('div', 'font-mono text-xs text-[#14F195] mt-1.5 break-all', p.template.replace('{i}', String(this.accountIndex))),
        h('div', 'text-[10px] font-semibold text-[#F0D98A]/80 mt-0.5', p.curveScheme),
        h('p', 'text-[11px] text-[#94A3B8] mt-1 leading-snug', p.description),
      );
      btn.addEventListener('click', () => onSelect(p.preset));
      grid.appendChild(btn);
    }
    return grid;
  }

  private renderImportSection(): HTMLElement {
    const card = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/40 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-4 min-w-0',
    );
    const head = h('div', 'flex flex-wrap items-center justify-between gap-2');
    head.appendChild(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', 'IMPORTER & DÉRIVER LES 3 CHEMINS PHANTOM / SOLLET'),
    );
    const impBackupBtn = h(
      'button',
      'rounded-lg border border-[#D4AF37]/45 bg-[#D4AF37]/10 px-3 py-1.5 text-[10px] font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/20 cursor-pointer',
      'SAUVEGARDE CHIFFRÉE (.JSON)',
    );
    impBackupBtn.type = 'button';
    impBackupBtn.addEventListener('click', () => {
      this.showBackupImport = !this.showBackupImport;
      this.render();
    });
    head.appendChild(impBackupBtn);
    card.appendChild(head);

    const ta = h(
      'textarea',
      'w-full rounded-xl border border-[#D4AF37]/40 bg-[#04060A] p-3 text-xs sm:text-sm font-mono text-white placeholder-[#64748B] focus:border-[#F0D98A] outline-none resize-y',
    );
    ta.rows = 3;
    ta.placeholder = 'Phrase BIP39 anglaise (12 ou 24 mots séparés par des espaces)';
    ta.value = this.importDraft;
    ta.setAttribute('autocomplete', 'off');
    ta.setAttribute('autocorrect', 'off');
    ta.setAttribute('autocapitalize', 'off');
    ta.setAttribute('spellcheck', 'false');
    ta.setAttribute('data-phantom-phrase-input', '1');
    ta.addEventListener('input', () => {
      this.importDraft = ta.value;
    });
    card.appendChild(ta);

    // Optional BIP39 passphrase
    const passToggle = h(
      'button',
      'self-start text-[11px] font-bold text-[#94A3B8] hover:text-[#F0D98A] underline cursor-pointer',
      this.showPassphraseOption
        ? 'Masquer la passphrase BIP39 optionnelle'
        : '+ Ajouter une passphrase BIP39 optionnelle (avancé)',
    );
    passToggle.type = 'button';
    passToggle.addEventListener('click', () => {
      this.showPassphraseOption = !this.showPassphraseOption;
      this.render();
    });
    card.appendChild(passToggle);

    let passInputEl: HTMLInputElement | null = null;
    if (this.showPassphraseOption) {
      const pwWrap = h('label', 'flex flex-col gap-1 text-[10px] font-bold tracking-wider text-[#94A3B8]');
      pwWrap.appendChild(document.createTextNode('PASSPHRASE BIP39 (LOCALE UNIQUEMENT)'));
      passInputEl = h(
        'input',
        'w-full sm:max-w-md rounded-xl border border-[#D4AF37]/30 bg-[#04060A] px-3 py-2 text-xs text-white outline-none focus:border-[#F0D98A]',
      );
      passInputEl.type = 'password';
      passInputEl.autocomplete = 'off';
      passInputEl.placeholder = 'Optionnelle — vide par défaut';
      passInputEl.value = this.importPassphraseDraft;
      passInputEl.addEventListener('input', () => {
        if (passInputEl) this.importPassphraseDraft = passInputEl.value;
      });
      pwWrap.appendChild(passInputEl);
      card.appendChild(pwWrap);
    }

    card.appendChild(
      h('div', 'text-[10px] font-black tracking-wider text-[#F0D98A]', '1. MÉTHODE ACTIVE (LES 3 RESTENT INDÉPENDANTES)'),
    );
    card.appendChild(
      this.renderMethodSelectorGrid((preset) => {
        this.preset = preset;
        if (this.activeMnemonic) this.deriveAndSelectAccount(this.accountIndex, preset, true);
        this.render();
      }),
    );

    // Account index selector
    const idxRow = h('div', 'flex flex-wrap items-center gap-2');
    idxRow.appendChild(
      h('span', 'text-[10px] font-black tracking-wider text-[#F0D98A] mr-1', `2. INDEX (0–${MAX_SOLANA_ACCOUNT_INDEX}) :`),
    );
    const idxInput = h(
      'input',
      'w-20 rounded-lg border border-[#D4AF37]/40 bg-[#04060A] px-2.5 py-1.5 text-xs font-mono text-white outline-none focus:border-[#F0D98A]',
    );
    idxInput.type = 'number';
    idxInput.min = '0';
    idxInput.max = String(MAX_SOLANA_ACCOUNT_INDEX);
    idxInput.value = String(this.accountIndex);
    idxInput.setAttribute('data-phantom-index-input', '1');
    idxInput.addEventListener('change', () => {
      const next = normalizeSolanaAccountIndex(Number.parseInt(idxInput.value, 10));
      this.accountIndex = next;
      idxInput.value = String(next);
      if (this.activeMnemonic) this.deriveAndSelectAccount(next, this.preset, true);
      this.render();
    });
    idxRow.appendChild(idxInput);

    for (let i = 0; i < 6; i++) {
      const qb = h(
        'button',
        `rounded-lg border px-2.5 py-1 text-[11px] font-mono font-bold cursor-pointer ${
          this.accountIndex === i
            ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F0D98A]'
            : 'border-white/10 bg-[#04060A] text-[#94A3B8] hover:border-[#D4AF37]/45'
        }`,
        `#${i}`,
      );
      qb.type = 'button';
      qb.addEventListener('click', () => {
        this.accountIndex = i;
        if (this.activeMnemonic) this.deriveAndSelectAccount(i, this.preset, true);
        this.render();
      });
      idxRow.appendChild(qb);
    }
    card.appendChild(idxRow);

    const submitBtn = h(
      'button',
      'self-start rounded-xl border border-[#D4AF37] bg-gradient-to-r from-[#D4AF37]/30 via-[#B89228]/25 to-[#14F195]/20 px-5 py-2.5 text-xs font-black tracking-wider text-[#F0D98A] hover:brightness-110 cursor-pointer shadow-[0_0_20px_rgba(212,175,55,0.2)] transition-all duration-200',
      'VÉRIFIER & DÉRIVER LES 3 MÉTHODES',
    );
    submitBtn.type = 'button';
    submitBtn.setAttribute('data-phantom-import-btn', '1');
    submitBtn.addEventListener('click', () => {
      const rawPhrase = ta.value;
      const rawPass = passInputEl ? passInputEl.value : this.importPassphraseDraft;
      ta.value = '';
      if (passInputEl) passInputEl.value = '';
      this.applyMnemonic(rawPhrase, 'IMPORTED', 'Portefeuille importé localement', rawPass, true);
    });
    card.appendChild(submitBtn);
    return card;
  }

  private renderCreateSection(): HTMLElement {
    const card = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/40 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-3 min-w-0',
    );
    card.append(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', 'GÉNÉRATEUR NATIF BIP39 (ANGLAIS · CSPRNG LOCAL)'),
      h(
        'p',
        'text-xs text-[#94A3B8] leading-relaxed',
        'Créez un nouveau portefeuille personnel avec une entropie cryptographiquement sécurisée (128 bits = 12 mots / 256 bits = 24 mots). Les 3 chemins de dérivation sont affichés localement.',
      ),
      h(
        'div',
        'rounded-lg border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200',
        'Usage légitime uniquement : ne jamais utiliser ce générateur pour rechercher ou deviner des phrases appartenant à des tiers.',
      ),
    );

    const btns = h('div', 'flex flex-wrap gap-2.5');
    const mk = (n: 12 | 24) => {
      const b = h(
        'button',
        'rounded-xl border border-[#D4AF37]/60 bg-[#D4AF37]/15 px-4 py-2.5 text-xs font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/25 cursor-pointer',
        `GÉNÉRER (${n} MOTS)`,
      );
      b.type = 'button';
      b.setAttribute(`data-phantom-generate-${n}`, '1');
      b.addEventListener('click', () => {
        this.revealMnemonic = true;
        this.accountIndex = 0;
        this.preset = 'bip44-change';
        this.applyMnemonic(generateSolanaMnemonic(n), 'GENERATED', 'Nouveau portefeuille généré');
      });
      return b;
    };
    btns.append(mk(12), mk(24));
    card.appendChild(btns);

    if (this.activeMnemonic && this.walletOrigin === 'LOCAL_PHRASE' && this.validation) {
      const pBox = h('div', 'rounded-xl border border-[#D4AF37]/35 bg-[#04060A] p-3 flex flex-col gap-3');
      const top = h('div', 'flex flex-wrap items-center justify-between gap-2');
      top.appendChild(
        h(
          'span',
          'text-[10px] font-black tracking-wider text-[#14F195]',
          `PHRASE ACTIVE (${this.validation.wordCount} MOTS · ${this.validation.entropyBits} BITS · CHECKSUM #${this.validation.checksumHex})`,
        ),
      );
      const tog = h(
        'button',
        'rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-bold text-[#CBD5E1] cursor-pointer',
        this.revealMnemonic ? 'MASQUER' : 'AFFICHER',
      );
      tog.type = 'button';
      tog.addEventListener('click', () => {
        this.revealMnemonic = !this.revealMnemonic;
        this.render();
      });
      top.appendChild(tog);
      pBox.appendChild(top);

      const grid = h('div', 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2');
      this.validation.words.forEach((w, i) => {
        const c = h('div', 'rounded-lg border border-white/10 bg-[#080B12] px-2.5 py-1.5 text-xs font-mono flex gap-2');
        c.append(h('span', 'text-[#F0D98A]/70', `${i + 1}.`), h('span', 'text-white font-bold', this.revealMnemonic ? w : '•••••'));
        grid.appendChild(c);
      });
      pBox.appendChild(grid);
      card.appendChild(pBox);
    }
    return card;
  }

  private renderTripleComparisonCard(): HTMLElement {
    const cmp = this.tripleComparison!;
    const card = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/45 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-4 min-w-0',
    );
    card.setAttribute('data-phantom-comparison', '1');

    const head = h('div', 'flex flex-wrap items-center justify-between gap-2');
    head.append(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', `COMPARAISON DES 3 MÉTHODES · COMPTE #${cmp.accountIndex}`),
      h(
        'span',
        `rounded-md border px-2.5 py-0.5 text-[10px] font-black tracking-wider ${
          cmp.allDistinct
            ? 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F0D98A]'
            : 'border-rose-500/55 bg-rose-500/15 text-rose-200'
        }`,
        cmp.allDistinct
          ? '3 ADRESSES DISTINCTES (CHEMINS INDÉPENDANTS)'
          : `DOUBLON DÉTECTÉ (${cmp.duplicates.length})`,
      ),
    );
    card.appendChild(head);

    const grid = h('div', 'grid grid-cols-1 lg:grid-cols-3 gap-3 min-w-0');
    const mkSide = (
      method: CanonicalSolanaDerivationMethod,
      title: string,
      path: string,
      scheme: string,
      addr: string,
    ) => {
      const selected = this.preset === method;
      const box = h(
        'div',
        `rounded-xl border p-3.5 flex flex-col gap-2 min-w-0 transition-all duration-200 ${
          selected ? 'border-[#D4AF37] bg-[#D4AF37]/10' : 'border-white/10 bg-[#04060A]'
        }`,
      );
      const top = h('div', 'flex items-center justify-between gap-2');
      top.append(
        h('span', `text-xs font-black tracking-wider ${selected ? 'text-[#F0D98A]' : 'text-white'}`, title),
        h('span', 'font-mono text-[10px] text-[#14F195] shrink-0', path),
      );
      box.append(
        top,
        h('span', 'text-[10px] text-[#94A3B8]', scheme),
        h('code', 'text-xs font-mono text-white break-all bg-black/50 rounded-lg border border-white/10 p-2', addr),
      );
      const row = h('div', 'flex flex-wrap gap-2 pt-0.5');
      const vBtn = h(
        'button',
        `rounded-lg border px-2.5 py-1 text-[10px] font-black tracking-wider cursor-pointer ${
          selected
            ? 'border-[#14F195]/60 bg-[#14F195]/15 text-[#14F195]'
            : 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A] hover:bg-[#D4AF37]/25'
        }`,
        selected ? 'ACTIF' : 'VÉRIFIER',
      );
      vBtn.type = 'button';
      vBtn.addEventListener('click', () => this.deriveAndSelectAccount(cmp.accountIndex, method, true));

      const cBtn = h(
        'button',
        'rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-bold text-[#CBD5E1] cursor-pointer',
        'COPIER',
      );
      cBtn.type = 'button';
      cBtn.addEventListener('click', () => void this.copyText(addr, title));
      row.append(vBtn, cBtn);
      box.appendChild(row);
      return box;
    };

    grid.append(
      mkSide('bip44-change', 'BIP44 CHANGE', cmp.bip44Change.path, cmp.bip44Change.curveScheme, cmp.bip44Change.publicKeyAddress),
      mkSide('bip44', 'BIP44', cmp.bip44.path, cmp.bip44.curveScheme, cmp.bip44.publicKeyAddress),
      mkSide('deprecated', 'DEPRECATED (SOLLET)', cmp.deprecated.path, cmp.deprecated.curveScheme, cmp.deprecated.publicKeyAddress),
    );
    card.appendChild(grid);

    // Paginated 3-method table
    if (this.triplePreviews.length > 0) {
      const lh = h('div', 'flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10');
      lh.appendChild(
        h(
          'span',
          'text-xs font-black tracking-wider text-white',
          `TABLEAU COMPARATIF (#${this.previewStartIndex} À #${this.triplePreviews[this.triplePreviews.length - 1]!.accountIndex})`,
        ),
      );
      const nav = h('div', 'flex items-center gap-2');
      const prev = h('button', 'rounded-lg border border-[#D4AF37]/35 bg-[#04060A] px-2.5 py-1 text-[10px] font-bold text-[#F0D98A] disabled:opacity-35 cursor-pointer', '← PRÉCÉDENTS');
      prev.type = 'button';
      prev.disabled = this.previewStartIndex <= 0;
      prev.addEventListener('click', () => this.shiftPreviewWindow(-6));
      const next = h('button', 'rounded-lg border border-[#D4AF37]/35 bg-[#04060A] px-2.5 py-1 text-[10px] font-bold text-[#F0D98A] disabled:opacity-35 cursor-pointer', 'SUIVANTS →');
      next.type = 'button';
      next.disabled = this.previewStartIndex + 6 > MAX_SOLANA_ACCOUNT_INDEX;
      next.addEventListener('click', () => this.shiftPreviewWindow(6));
      nav.append(prev, next);
      lh.appendChild(nav);
      card.appendChild(lh);

      const sc = h('div', 'w-full overflow-x-auto');
      const t = h('table', 'w-full text-left text-xs border-collapse');
      const thead = h('thead', '');
      const thr = h('tr', 'border-b border-[#D4AF37]/25 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Index', 'BIP44 Change', 'BIP44', 'Deprecated (Sollet)', 'Statut'].forEach((c) =>
        thr.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)),
      );
      thead.appendChild(thr);
      const tbody = h('tbody', '');
      for (const r of this.triplePreviews) {
        const tr = h('tr', 'border-b border-white/[0.06]');
        const isIdx = r.accountIndex === this.accountIndex;
        tr.appendChild(h('td', `py-2 pr-3 font-mono font-black ${isIdx ? 'text-[#F0D98A]' : 'text-[#CBD5E1]'}`, `#${r.accountIndex}`));
        const mkCell = (m: CanonicalSolanaDerivationMethod, addr: string) => {
          const td = h('td', 'py-2 pr-3 whitespace-nowrap');
          const act = isIdx && this.preset === m;
          const b = h(
            'button',
            `font-mono text-xs rounded-lg border px-2 py-1 cursor-pointer ${
              act ? 'border-[#14F195]/70 bg-[#14F195]/15 text-[#14F195] font-bold' : 'border-white/10 bg-[#04060A] text-white hover:border-[#D4AF37]/60'
            }`,
            formatShortSolanaAddress(addr, 6, 5),
          );
          b.type = 'button';
          b.title = addr;
          b.addEventListener('click', () => this.deriveAndSelectAccount(r.accountIndex, m, true));
          td.appendChild(b);
          return td;
        };
        tr.append(
          mkCell('bip44-change', r.bip44Change.publicKeyAddress),
          mkCell('bip44', r.bip44.publicKeyAddress),
          mkCell('deprecated', r.deprecated.publicKeyAddress),
          h('td', `py-2 text-[10px] font-black whitespace-nowrap ${r.allDistinct ? 'text-[#14F195]' : 'text-rose-300'}`, r.allDistinct ? 'DISTINCTS' : 'DOUBLON'),
        );
        tbody.appendChild(tr);
      }
      t.append(thead, tbody);
      sc.appendChild(t);
      card.appendChild(sc);
    }
    return card;
  }

  private renderDiscoveryTab(): HTMLElement {
    const card = h('div', 'rounded-2xl border border-[#D4AF37]/40 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-4 min-w-0');
    card.append(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', 'DÉCOUVERTE DES COMPTES (ACTIVITÉ ON-CHAIN RÉELLE)'),
      h(
        'p',
        'text-xs text-[#94A3B8] leading-relaxed',
        'Scanne séquentiellement les index de vos propres comptes avec temporisation anti-rate-limit RPC (350 ms entre requêtes). Aucun résultat fictif.',
      ),
    );

    if (!this.activeMnemonic) {
      const box = h('div', 'rounded-xl border border-amber-400/35 bg-amber-500/10 p-4 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-3');
      box.appendChild(h('span', '', 'Aucune phrase BIP39 chargée en mémoire locale.'));
      const goBtn = h('button', 'rounded-lg border border-[#D4AF37] bg-[#D4AF37]/20 px-3 py-1.5 font-black text-[#F0D98A] cursor-pointer', 'ALLER AU MOTEUR');
      goBtn.type = 'button';
      goBtn.addEventListener('click', () => {
        this.activeTab = 'engine';
        this.render();
      });
      box.appendChild(goBtn);
      card.appendChild(box);
      return card;
    }

    const controls = h('div', 'grid grid-cols-1 sm:grid-cols-3 gap-3');
    const mkNum = (label: string, val: number, min: number, max: number, onChange: (v: number) => void) => {
      const l = h('label', 'flex flex-col gap-1 text-[10px] font-bold tracking-wider text-[#94A3B8]');
      l.appendChild(document.createTextNode(label));
      const inp = h('input', 'rounded-lg border border-[#D4AF37]/35 bg-[#04060A] px-3 py-2 text-xs font-mono text-white outline-none focus:border-[#F0D98A]');
      inp.type = 'number';
      inp.min = String(min);
      inp.max = String(max);
      inp.value = String(val);
      inp.addEventListener('change', () => onChange(Number.parseInt(inp.value, 10) || min));
      l.appendChild(inp);
      return l;
    };

    const scopeLabel = h('label', 'flex flex-col gap-1 text-[10px] font-bold tracking-wider text-[#94A3B8]');
    scopeLabel.appendChild(document.createTextNode('MÉTHODE(S) À SCANNER'));
    const scopeSel = h('select', 'rounded-lg border border-[#D4AF37]/35 bg-[#04060A] px-3 py-2 text-xs text-white outline-none focus:border-[#F0D98A]');
    (
      [
        ['all', 'Toutes (3 méthodes)'],
        ['bip44-change', "BIP44 Change (m/44'/501'/i'/0')"],
        ['bip44', "BIP44 (m/44'/501'/i')"],
        ['deprecated', "Deprecated (m/501'/i'/0/0)"],
      ] as const
    ).forEach(([v, txt]) => {
      const o = h('option', '', txt);
      o.value = v;
      o.selected = this.discoveryMethodScope === v;
      scopeSel.appendChild(o);
    });
    scopeSel.addEventListener('change', () => {
      this.discoveryMethodScope = scopeSel.value as 'all' | CanonicalSolanaDerivationMethod;
    });
    scopeLabel.appendChild(scopeSel);

    controls.append(
      mkNum('INDEX DE DÉPART', this.discoveryStartIndex, 0, MAX_SOLANA_ACCOUNT_INDEX - 1, (v) => {
        this.discoveryStartIndex = normalizeSolanaAccountIndex(v);
      }),
      mkNum('NOMBRE D’INDEX (MAX 10)', this.discoveryCount, 1, 10, (v) => {
        this.discoveryCount = Math.max(1, Math.min(10, v));
      }),
      scopeLabel,
    );
    card.appendChild(controls);

    const btnRow = h('div', 'flex flex-wrap items-center gap-2.5');
    const startBtn = h(
      'button',
      'inline-flex items-center gap-2 rounded-xl border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-2 text-xs font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/30 cursor-pointer disabled:opacity-50',
    );
    startBtn.type = 'button';
    startBtn.disabled = this.discoveryRunning;
    startBtn.innerHTML = this.discoveryRunning ? `${spinnerSvg(13)}<span>SCAN EN COURS…</span>` : 'LANCER LA DÉCOUVERTE MAINNET';
    startBtn.addEventListener('click', () => void this.runAccountDiscovery());
    btnRow.appendChild(startBtn);

    if (this.discoveryRunning) {
      const stopBtn = h('button', 'rounded-xl border border-rose-500/50 bg-rose-500/15 px-3.5 py-2 text-xs font-black text-rose-200 cursor-pointer', 'ARRÊTER');
      stopBtn.type = 'button';
      stopBtn.addEventListener('click', () => {
        this.stopDiscovery();
        this.render();
      });
      btnRow.appendChild(stopBtn);
    }

    if (this.discoveryProgress.total > 0) {
      btnRow.appendChild(
        h('span', 'text-xs font-mono text-[#CBD5E1]', `${this.discoveryProgress.done} / ${this.discoveryProgress.total} vérifiés`),
      );
    }
    card.appendChild(btnRow);

    if (this.discoveryRows.length > 0) {
      const sc = h('div', 'w-full overflow-x-auto');
      const t = h('table', 'w-full text-left text-xs border-collapse');
      const thead = h('thead', '');
      const thr = h('tr', 'border-b border-[#D4AF37]/25 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Méthode', 'Index', 'Adresse publique', 'SOL', 'Tx', 'Statut', 'Action'].forEach((c) =>
        thr.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)),
      );
      thead.appendChild(thr);
      const tbody = h('tbody', '');
      for (const r of this.discoveryRows) {
        const tr = h('tr', 'border-b border-white/[0.06]');
        const stCls =
          r.status === 'ACTIVE_WITH_HISTORY'
            ? 'text-[#14F195]'
            : r.status === 'VALID_EMPTY_NO_HISTORY'
              ? 'text-sky-300'
              : r.status === 'SCANNING'
                ? 'text-[#F0D98A]'
                : r.status === 'ERROR'
                  ? 'text-rose-300'
                  : 'text-[#64748B]';
        const stLabel =
          r.status === 'ACTIVE_WITH_HISTORY'
            ? 'ACTIF'
            : r.status === 'VALID_EMPTY_NO_HISTORY'
              ? 'VALIDE · VIDE'
              : r.status === 'SCANNING'
                ? 'SCAN…'
                : r.status === 'ERROR'
                  ? r.errorCode || 'ERREUR'
                  : 'EN ATTENTE';
        tr.append(
          h('td', 'py-2 pr-3 whitespace-nowrap text-[#F0D98A] font-bold', methodBadgeLabel(r.method)),
          h('td', 'py-2 pr-3 font-mono text-[#CBD5E1]', `#${r.accountIndex}`),
          h('td', 'py-2 pr-3 font-mono text-white whitespace-nowrap', formatShortSolanaAddress(r.publicKeyAddress, 6, 6)),
          h('td', 'py-2 pr-3 font-mono text-[#14F195] whitespace-nowrap', r.balanceSol ?? '—'),
          h('td', 'py-2 pr-3 font-mono text-[#CBD5E1]', r.transactionCount !== null ? String(r.transactionCount) : '—'),
          h('td', `py-2 pr-3 text-[10px] font-black whitespace-nowrap ${stCls}`, stLabel),
        );
        const tdA = h('td', 'py-2 whitespace-nowrap');
        const btn = h('button', 'text-[#F0D98A] hover:underline font-bold cursor-pointer', 'Scanner →');
        btn.type = 'button';
        btn.addEventListener('click', () => this.openAddressInScanner(r.publicKeyAddress, `${methodBadgeLabel(r.method)} (${r.path})`));
        tdA.appendChild(btn);
        tr.appendChild(tdA);
        tbody.appendChild(tr);
      }
      t.append(thead, tbody);
      sc.appendChild(t);
      card.appendChild(sc);
    }

    return card;
  }

  private renderCategoryTagsBar(tags: SolanaAddressCategoryTag[], compact = false): HTMLElement {
    const row = h('div', 'flex flex-wrap items-center gap-1.5');
    row.setAttribute('data-solana-category-tags', tags.join(','));
    for (const tag of tags) {
      const meta = ADDRESS_TAG_META[tag];
      const badge = h(
        'span',
        `rounded-md border px-2 py-0.5 ${compact ? 'text-[9px]' : 'text-[10px]'} font-black tracking-wider whitespace-nowrap ${meta.className}`,
        compact ? meta.shortLabel : meta.label,
      );
      badge.setAttribute('data-solana-tag', tag);
      row.appendChild(badge);
    }
    return row;
  }

  private renderTxDirectionBadge(direction?: SolanaTxDirection): HTMLElement {
    if (direction === 'IN') {
      return h(
        'span',
        'rounded border border-emerald-400/50 bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-black text-emerald-300 whitespace-nowrap',
        '↙ ENTRANTE',
      );
    }
    if (direction === 'OUT') {
      return h(
        'span',
        'rounded border border-rose-400/50 bg-rose-500/15 px-1.5 py-0.5 text-[9px] font-black text-rose-200 whitespace-nowrap',
        '↗ SORTANTE',
      );
    }
    if (direction === 'NEUTRAL') {
      return h(
        'span',
        'rounded border border-slate-400/40 bg-slate-500/15 px-1.5 py-0.5 text-[9px] font-black text-slate-300 whitespace-nowrap',
        '• NEUTRE',
      );
    }
    return h(
      'span',
      'rounded border border-white/15 bg-white/5 px-1.5 py-0.5 text-[9px] font-bold text-[#94A3B8] whitespace-nowrap',
      'NON DÉTERMINÉE',
    );
  }

  private renderBalanceDetectorDashboard(): HTMLElement {
    const entries = Array.from(this.scannerResults.values());
    const totals = computeSolanaPortfolioTotals(
      entries.map((e) => ({
        address: e.address,
        hasError: !e.ok,
        balanceLamports: e.snapshot?.balanceLamports ?? '0',
        tokenCount: e.snapshot?.tokenCount ?? e.snapshot?.splTokens.length ?? 0,
        transactionCount: e.snapshot?.transactionCount ?? e.snapshot?.transactions.length ?? 0,
        fetchedAtUtc: e.fetchedAtUtc,
      })),
    );

    const wrap = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/45 bg-gradient-to-br from-[#100C04] via-[#07090F] to-[#060C0E] p-4 sm:p-5 flex flex-col gap-4 min-w-0',
    );
    wrap.setAttribute('data-solana-balance-dashboard', '1');

    const head = h('div', 'flex flex-wrap items-center justify-between gap-3');
    const titleCol = h('div', 'min-w-0');
    titleCol.append(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', 'TABLEAU DE BORD · DÉTECTEUR DE SOLDES MAINNET'),
      h(
        'p',
        'text-[11px] text-[#94A3B8] mt-0.5',
        `Réseau exclusif : ${OFFICIAL_SOLANA_MAINNET_RPC} · Dernière actualisation : ${formatUtcShort(totals.lastUpdatedUtc ?? this.lastMainnetRefreshUtc)}`,
      ),
    );

    const actionRow = h('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const refreshAllBtn = h(
      'button',
      'inline-flex items-center gap-1.5 rounded-xl border border-[#D4AF37] bg-gradient-to-r from-[#D4AF37]/30 to-[#14F195]/15 px-3.5 py-2 text-[11px] font-black tracking-wider text-[#F0D98A] hover:brightness-110 cursor-pointer disabled:opacity-55 transition-all duration-200',
    );
    refreshAllBtn.type = 'button';
    refreshAllBtn.disabled = this.batchScanning || this.loading;
    refreshAllBtn.setAttribute('data-solana-refresh-all', '1');
    refreshAllBtn.innerHTML = this.globalRefreshing
      ? `${spinnerSvg(12)}<span>ACTUALISATION…</span>`
      : 'ACTUALISER MAINNET';
    refreshAllBtn.addEventListener('click', () => void this.refreshAllScannedMainnet());

    const rpcBtn = h(
      'button',
      'rounded-xl border border-[#D4AF37]/40 bg-[#04060A] px-3 py-2 text-[11px] font-bold tracking-wider text-[#CBD5E1] hover:border-[#F0D98A] hover:text-[#F0D98A] cursor-pointer transition-all duration-200',
      this.rpcConfigOpen ? 'MASQUER RPC ADMIN' : 'CONFIG RPC (ADMIN)',
    );
    rpcBtn.type = 'button';
    rpcBtn.setAttribute('data-solana-rpc-config-toggle', '1');
    rpcBtn.addEventListener('click', () => {
      this.rpcConfigOpen = !this.rpcConfigOpen;
      if (this.rpcConfigOpen && !this.rpcConfig && !this.rpcConfigLoading) {
        void this.loadAdminRpcConfig();
      } else {
        this.render();
      }
    });

    actionRow.append(refreshAllBtn, rpcBtn);
    head.append(titleCol, actionRow);
    wrap.appendChild(head);

    const grid = h('div', 'grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 min-w-0');
    const mkStat = (label: string, val: string, accent: string, borderCls: string, attr: string) => {
      const box = h('div', `rounded-xl border ${borderCls} bg-black/55 px-3 py-2.5 min-w-0`);
      box.setAttribute(attr, '1');
      box.append(
        h('div', 'text-[9px] font-black tracking-wider text-[#94A3B8] truncate', label),
        h('div', `text-base sm:text-lg font-black font-mono mt-0.5 truncate ${accent}`, val),
      );
      return box;
    };

    grid.append(
      mkStat('VÉRIFIÉES', String(totals.totalVerified), 'text-white', 'border-white/15', 'data-dash-total'),
      mkStat('AVEC SOL', String(totals.withSol), 'text-emerald-300', 'border-emerald-400/40', 'data-dash-sol'),
      mkStat('AVEC TOKENS', String(totals.withTokens), 'text-violet-200', 'border-violet-400/40', 'data-dash-tokens'),
      mkStat('HISTORIQUE', String(totals.withHistory), 'text-sky-200', 'border-sky-400/40', 'data-dash-history'),
      mkStat('INACTIVES', String(totals.noActivity), 'text-slate-300', 'border-slate-400/35', 'data-dash-empty'),
      mkStat('ERREURS RPC', String(totals.errors), 'text-rose-200', 'border-rose-500/45', 'data-dash-errors'),
      mkStat('TOTAL SOL', `${totals.totalSolExact}`, 'text-[#F0D98A]', 'border-[#D4AF37]/50', 'data-dash-total-sol'),
    );
    wrap.appendChild(grid);

    // Legend explaining multi-category tags
    const legend = h('div', 'flex flex-wrap items-center gap-1.5 text-[10px] text-[#94A3B8]');
    legend.appendChild(h('span', 'font-bold mr-1', 'Statuts cumulables :'));
    legend.appendChild(
      this.renderCategoryTagsBar(
        ['POSITIVE_SOL', 'TOKENS_DETECTED', 'HISTORY_NO_BALANCE', 'NO_ACTIVITY', 'VERIFICATION_ERROR'],
        true,
      ),
    );
    wrap.appendChild(legend);

    if (this.rpcConfigOpen) {
      wrap.appendChild(this.renderAdminRpcConfigDrawer());
    }

    return wrap;
  }

  private renderAdminRpcConfigDrawer(): HTMLElement {
    const box = h(
      'div',
      'rounded-xl border border-[#D4AF37]/45 bg-[#04060A] p-3.5 sm:p-4 flex flex-col gap-3 min-w-0',
    );
    box.setAttribute('data-solana-rpc-config-drawer', '1');
    box.append(
      h('div', 'text-xs font-black tracking-wider text-[#F0D98A]', 'CONFIGURATION RPC MAINNET ALTERNATIF (ADMINISTRATEUR)'),
      h(
        'p',
        'text-[11px] text-[#94A3B8] leading-relaxed',
        'HTTPS strict uniquement. Les URLs Devnet, Testnet, locales ou privées sont bloquées. Chaque RPC alternatif est vérifié via getGenesisHash officiel avant activation (stockage en mémoire serveur).',
      ),
    );

    if (this.rpcConfigLoading) {
      const ld = h('div', 'flex items-center gap-2 text-xs text-[#F0D98A]');
      ld.innerHTML = `${spinnerSvg(13)}<span>Chargement de la configuration serveur…</span>`;
      box.appendChild(ld);
    }

    if (this.rpcConfig) {
      const info = h('div', 'rounded-lg border border-white/10 bg-[#080B12] px-3 py-2 text-[11px] font-mono text-[#CBD5E1] flex flex-col gap-1 break-all');
      info.append(
        h('div', '', `Officiel : ${this.rpcConfig.officialPrimaryEndpoint}`),
        h('div', '', `Genesis  : ${this.rpcConfig.officialGenesisHash}`),
        h('div', 'text-[#14F195]', `Actifs   : ${this.rpcConfig.activeEndpointHosts.join(' → ')}`),
      );
      if (this.rpcConfig.updatedAtUtc) {
        info.appendChild(h('div', 'text-[#94A3B8]', `Mis à jour : ${formatUtcShort(this.rpcConfig.updatedAtUtc)}`));
      }
      box.appendChild(info);
    }

    if (this.rpcConfigMsg) {
      box.appendChild(
        h(
          'div',
          `rounded-lg border px-3 py-2 text-[11px] font-semibold ${
            this.rpcConfigMsg.kind === 'ok'
              ? 'border-emerald-400/45 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/45 bg-rose-500/10 text-rose-200'
          }`,
          this.rpcConfigMsg.text,
        ),
      );
    }

    const row = h('div', 'flex flex-col sm:flex-row gap-2');
    const urlInp = h(
      'input',
      'flex-1 min-w-0 rounded-lg border border-[#D4AF37]/40 bg-[#080B12] px-3 py-2 text-xs font-mono text-white placeholder-[#64748B] outline-none focus:border-[#F0D98A]',
    );
    urlInp.type = 'url';
    urlInp.placeholder = 'https://votre-fournisseur-mainnet.example.com';
    urlInp.value = this.rpcConfigDraft;
    urlInp.setAttribute('data-solana-rpc-url-input', '1');
    urlInp.addEventListener('input', () => {
      this.rpcConfigDraft = urlInp.value;
    });

    const saveBtn = h(
      'button',
      'rounded-lg border border-[#D4AF37] bg-[#D4AF37]/20 px-3.5 py-2 text-[11px] font-black text-[#F0D98A] hover:bg-[#D4AF37]/30 cursor-pointer disabled:opacity-50 shrink-0',
      this.rpcConfigSaving ? 'VÉRIFICATION…' : 'ENREGISTRER & VÉRIFIER',
    );
    saveBtn.type = 'button';
    saveBtn.disabled = this.rpcConfigSaving;
    saveBtn.addEventListener('click', () => {
      const cleaned = urlInp.value.trim();
      if (!cleaned) {
        this.rpcConfigMsg = { kind: 'err', text: 'Saisissez une URL HTTPS Solana Mainnet valide.' };
        this.render();
        return;
      }
      void this.saveAdminRpcConfig(cleaned);
    });

    const resetBtn = h(
      'button',
      'rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-[11px] font-bold text-[#CBD5E1] hover:border-[#D4AF37]/45 cursor-pointer disabled:opacity-50 shrink-0',
      'RÉINITIALISER',
    );
    resetBtn.type = 'button';
    resetBtn.disabled = this.rpcConfigSaving;
    resetBtn.addEventListener('click', () => void this.saveAdminRpcConfig(null));

    row.append(urlInp, saveBtn, resetBtn);
    box.appendChild(row);
    return box;
  }

  private renderScannedResultsTable(): HTMLElement | null {
    const entries = Array.from(this.scannerResults.values());
    if (entries.length === 0) return null;

    const card = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/35 bg-[#080B12] p-4 flex flex-col gap-3 min-w-0',
    );
    card.setAttribute('data-solana-results-table', '1');
    const head = h('div', 'flex flex-wrap items-center justify-between gap-2');
    head.append(
      h('h3', 'text-sm font-black tracking-wider text-[#F0D98A]', `ADRESSES VÉRIFIÉES (${entries.length})`),
    );
    const clrBtn = h(
      'button',
      'rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-bold text-[#CBD5E1] hover:border-rose-400/50 hover:text-rose-200 cursor-pointer',
      'EFFACER LA LISTE',
    );
    clrBtn.type = 'button';
    clrBtn.addEventListener('click', () => {
      this.scannerResults.clear();
      this.render();
    });
    head.appendChild(clrBtn);
    card.appendChild(head);

    const sc = h('div', 'w-full overflow-x-auto');
    const t = h('table', 'w-full text-left text-[11px] border-collapse');
    const thead = h('thead', '');
    const thr = h('tr', 'border-b border-[#D4AF37]/25 text-[10px] uppercase tracking-wider text-[#94A3B8]');
    ['Adresse publique', 'Statuts', 'SOL exact', 'Tokens', 'Tx', 'Vérifié (UTC)', 'Actions'].forEach((c) =>
      thr.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)),
    );
    thead.appendChild(thr);

    const tbody = h('tbody', '');
    for (const entry of entries) {
      const tr = h('tr', 'border-b border-white/[0.06]');
      const isActive = this.activePublicAddress === entry.address;
      const isRefreshing = this.refreshingAddresses.has(entry.address);

      const addrTd = h('td', 'py-2.5 pr-3 font-mono whitespace-nowrap');
      const addrBtn = h(
        'button',
        `cursor-pointer hover:underline ${isActive ? 'text-[#F0D98A] font-black' : 'text-white'}`,
        formatShortSolanaAddress(entry.address, 6, 5),
      );
      addrBtn.type = 'button';
      addrBtn.title = entry.address;
      addrBtn.addEventListener('click', () => {
        this.activePublicAddress = entry.address;
        this.scannerInput = entry.address;
        this.walletOrigin = 'READ_ONLY_ADDRESS';
        this.snapshot = entry.ok ? (entry.snapshot ?? null) : null;
        this.lastRpcError = entry.ok
          ? null
          : {
              code: entry.errorCode ?? 'RPC_UNAVAILABLE',
              message: entry.errorMessage ?? 'Erreur de vérification RPC.',
            };
        this.render();
      });
      addrTd.appendChild(addrBtn);

      const tagsTd = h('td', 'py-2.5 pr-3');
      tagsTd.appendChild(this.renderCategoryTagsBar(entry.categoryTags, true));
      if (!entry.ok && entry.errorMessage) {
        const errHint = h('div', 'text-[10px] text-rose-300/90 mt-0.5 max-w-[200px] truncate', entry.errorMessage);
        errHint.title = entry.errorMessage;
        tagsTd.appendChild(errHint);
      }

      const solTd = h(
        'td',
        `py-2.5 pr-3 font-mono font-bold whitespace-nowrap ${
          !entry.ok
            ? 'text-rose-300'
            : entry.categoryTags.includes('POSITIVE_SOL')
              ? 'text-emerald-300'
              : 'text-[#94A3B8]'
        }`,
        entry.ok && entry.snapshot ? `${entry.snapshot.balanceSol} SOL` : '—',
      );
      const tokCount = entry.ok && entry.snapshot ? (entry.snapshot.tokenCount ?? entry.snapshot.splTokens.length) : null;
      const tokTd = h(
        'td',
        `py-2.5 pr-3 font-mono whitespace-nowrap ${
          tokCount && tokCount > 0 ? 'text-violet-200 font-bold' : 'text-[#94A3B8]'
        }`,
        tokCount !== null ? String(tokCount) : '—',
      );
      const txCount = entry.ok && entry.snapshot ? (entry.snapshot.transactionCount ?? entry.snapshot.transactions.length) : null;
      const txTd = h('td', 'py-2.5 pr-3 font-mono text-[#CBD5E1] whitespace-nowrap', txCount !== null ? String(txCount) : '—');
      const timeTd = h('td', 'py-2.5 pr-3 font-mono text-[#94A3B8] whitespace-nowrap');
      timeTd.appendChild(document.createTextNode(entry.fetchedAtUtc.replace('T', ' ').slice(11, 19)));
      if (entry.snapshot?.cacheHit) {
        timeTd.appendChild(
          h('span', 'ml-1.5 rounded border border-amber-400/40 bg-amber-500/10 px-1 py-0.5 text-[9px] text-amber-200', `Cache ${entry.snapshot.cacheAgeSec ?? 0}s`),
        );
      }

      const actTd = h('td', 'py-2.5 whitespace-nowrap');
      const actWrap = h('div', 'flex items-center gap-2');
      const refBtn = h(
        'button',
        'rounded border border-[#D4AF37]/45 bg-[#D4AF37]/10 px-2 py-0.5 text-[10px] font-black text-[#F0D98A] hover:bg-[#D4AF37]/20 cursor-pointer disabled:opacity-50',
        isRefreshing ? '…' : '↻',
      );
      refBtn.type = 'button';
      refBtn.title = 'Forcer l’actualisation Solana Mainnet';
      refBtn.disabled = isRefreshing;
      refBtn.addEventListener('click', () => void this.refreshSingleAddressRow(entry.address, true));

      const detBtn = h('button', 'text-[#14F195] hover:underline font-bold cursor-pointer', 'Détails');
      detBtn.type = 'button';
      detBtn.addEventListener('click', () => {
        this.activePublicAddress = entry.address;
        this.scannerInput = entry.address;
        this.walletOrigin = 'READ_ONLY_ADDRESS';
        this.snapshot = entry.ok ? (entry.snapshot ?? null) : null;
        this.lastRpcError = entry.ok
          ? null
          : {
              code: entry.errorCode ?? 'RPC_UNAVAILABLE',
              message: entry.errorMessage ?? 'Erreur de vérification RPC.',
            };
        this.render();
      });
      actWrap.append(refBtn, detBtn);
      actTd.appendChild(actWrap);

      tr.append(addrTd, tagsTd, solTd, tokTd, txTd, timeTd, actTd);
      tbody.appendChild(tr);
    }

    t.append(thead, tbody);
    sc.appendChild(t);
    card.appendChild(sc);
    return card;
  }

  private renderScannerTab(): HTMLElement {
    const wrap = h('div', 'flex flex-col gap-4 min-w-0');

    // Top Balance Detector KPI dashboard
    wrap.appendChild(this.renderBalanceDetectorDashboard());

    // Single public address lookup
    const card = h('div', 'rounded-2xl border border-[#D4AF37]/40 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-3 min-w-0');
    card.append(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', 'SCANNER SOLANA MAINNET (ADRESSE PUBLIQUE UNIQUE)'),
      h(
        'p',
        'text-xs text-[#CBD5E1]/90',
        'Détecte les soldes SOL exacts (lamports), les tokens SPL & Token-2022 non vides, les transactions entrantes/sortantes et les frais réels. Aucune phrase secrète demandée.',
      ),
    );
    const row = h('div', 'flex flex-col sm:flex-row gap-2.5');
    const inp = h('input', 'flex-1 min-w-0 rounded-xl border border-[#D4AF37]/40 bg-[#04060A] px-3 py-2.5 text-xs sm:text-sm font-mono text-white placeholder-[#64748B] outline-none focus:border-[#F0D98A]');
    inp.placeholder = 'Adresse publique Solana Base58 (32–44 caractères)';
    inp.setAttribute('data-phantom-readonly-input', '1');
    inp.value = this.scannerInput;
    inp.addEventListener('input', () => {
      this.scannerInput = inp.value;
    });
    const btn = h('button', 'rounded-xl border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-2.5 text-xs font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/30 cursor-pointer shrink-0', 'SCANNER MAINNET');
    btn.type = 'button';
    btn.setAttribute('data-phantom-readonly-btn', '1');
    btn.addEventListener('click', () => this.openAddressInScanner(inp.value));
    row.append(inp, btn);
    card.appendChild(row);

    // Quick public demo buttons (never client phrases)
    const demoRow = h('div', 'flex flex-wrap items-center gap-2 text-[10px]');
    demoRow.appendChild(h('span', 'text-[#94A3B8] font-bold', 'Adresses publiques de démonstration :'));
    for (const demo of DEMO_PUBLIC_ADDRESSES) {
      const db = h(
        'button',
        'rounded-lg border border-white/15 bg-[#04060A] px-2.5 py-1 font-mono text-[#CBD5E1] hover:border-[#D4AF37]/60 hover:text-[#F0D98A] cursor-pointer',
        `${formatShortSolanaAddress(demo.address, 5, 4)}`,
      );
      db.type = 'button';
      db.title = demo.label;
      db.addEventListener('click', () => this.openAddressInScanner(demo.address, demo.label));
      demoRow.appendChild(db);
    }
    card.appendChild(demoRow);
    wrap.appendChild(card);

    // Batch multi-address scanner
    const parsedBatch = extractUniqueSolanaAddresses(this.batchInputDraft);
    const batchCard = h('div', 'rounded-2xl border border-[#D4AF37]/35 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-3 min-w-0');
    batchCard.setAttribute('data-solana-batch-scanner', '1');
    batchCard.append(
      h('h3', 'text-xs sm:text-sm font-black tracking-wider text-[#F0D98A]', 'SCAN PAR LOT (MULTI-ADRESSES PUBLIQUES)'),
      h(
        'p',
        'text-[11px] text-[#94A3B8]',
        'Collez plusieurs adresses publiques Solana (séparées par lignes, espaces ou virgules). Traitement par lots de 10 avec temporisation anti-rate-limit RPC.',
      ),
    );
    const ta = h(
      'textarea',
      'w-full rounded-xl border border-[#D4AF37]/35 bg-[#04060A] p-3 text-xs font-mono text-white placeholder-[#64748B] outline-none focus:border-[#F0D98A] resize-y',
    );
    ta.rows = 3;
    ta.placeholder = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk\nGjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL';
    ta.value = this.batchInputDraft;
    ta.setAttribute('data-solana-batch-input', '1');
    const previewSpan = h(
      'span',
      'text-[11px] font-mono text-[#CBD5E1]',
      this.batchInputDraft.trim()
        ? `${parsedBatch.valid.length} valide(s)${parsedBatch.invalid.length > 0 ? ` · ${parsedBatch.invalid.length} ignorée(s)` : ''}`
        : 'Aucune adresse collée',
    );
    ta.addEventListener('input', () => {
      this.batchInputDraft = ta.value;
      const p = extractUniqueSolanaAddresses(ta.value);
      previewSpan.textContent = ta.value.trim()
        ? `${p.valid.length} valide(s)${p.invalid.length > 0 ? ` · ${p.invalid.length} ignorée(s)` : ''}`
        : 'Aucune adresse collée';
    });
    batchCard.appendChild(ta);

    const bRow = h('div', 'flex flex-wrap items-center justify-between gap-2.5');
    const bBtns = h('div', 'flex flex-wrap items-center gap-2');
    const scanBatchBtn = h(
      'button',
      'inline-flex items-center gap-1.5 rounded-xl border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-2 text-xs font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/30 cursor-pointer disabled:opacity-50',
    );
    scanBatchBtn.type = 'button';
    scanBatchBtn.disabled = this.batchScanning;
    scanBatchBtn.setAttribute('data-solana-batch-btn', '1');
    scanBatchBtn.innerHTML = this.batchScanning
      ? `${spinnerSvg(12)}<span>SCAN ${this.batchProgress.done}/${this.batchProgress.total}…</span>`
      : 'SCANNER LE LOT';
    scanBatchBtn.addEventListener('click', () => {
      const p = extractUniqueSolanaAddresses(this.batchInputDraft);
      if (p.valid.length === 0) {
        this.statusMsg = {
          kind: 'err',
          text: 'Aucune adresse publique Solana Base58 valide trouvée dans le lot.',
        };
        this.render();
        return;
      }
      void this.runBatchScan(p.valid, false, 'Scan par lot');
    });
    bBtns.appendChild(scanBatchBtn);

    if (this.batchScanning) {
      const stopB = h(
        'button',
        'rounded-xl border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-xs font-black text-rose-200 cursor-pointer',
        'ARRÊTER',
      );
      stopB.type = 'button';
      stopB.addEventListener('click', () => {
        this.stopBatchScan();
        this.render();
      });
      bBtns.appendChild(stopB);
    }

    const loadDemoBtn = h(
      'button',
      'rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-[11px] font-bold text-[#CBD5E1] hover:border-[#D4AF37]/45 cursor-pointer',
      'CHARGER DÉMOS',
    );
    loadDemoBtn.type = 'button';
    loadDemoBtn.addEventListener('click', () => {
      this.batchInputDraft = DEMO_PUBLIC_ADDRESSES.map((d) => d.address).join('\n');
      this.render();
    });
    bBtns.appendChild(loadDemoBtn);

    bRow.append(bBtns, previewSpan);
    batchCard.appendChild(bRow);
    wrap.appendChild(batchCard);

    // Multi-address scanned results table
    const resultsTable = this.renderScannedResultsTable();
    if (resultsTable) {
      wrap.appendChild(resultsTable);
    }

    // Active address detailed breakdown
    if (this.activePublicAddress) {
      wrap.appendChild(this.renderWalletScannerCard());
    }
    return wrap;
  }

  private renderReferenceTestsTab(): HTMLElement {
    const card = h('div', 'rounded-2xl border border-[#D4AF37]/45 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-4 min-w-0');
    card.setAttribute('data-phantom-tests-panel', '1');

    const r = this.suiteReport;
    const head = h('div', 'flex flex-wrap items-center justify-between gap-3');
    const left = h('div', 'flex flex-col gap-1 min-w-0');
    left.append(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', 'SUITE DE TESTS CRYPTOGRAPHIQUES OFFICIELS'),
      h('p', 'text-xs text-[#94A3B8]', 'Vecteurs publics BIP39, Checksums, SLIP-0010, BIP32, RFC 8032 et adresses de référence Solana (jamais de données clients).'),
    );
    const runBtn = h('button', 'rounded-xl border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-2 text-xs font-black tracking-wider text-[#F0D98A] hover:bg-[#D4AF37]/30 cursor-pointer shrink-0', 'RELANCER LES TESTS');
    runBtn.type = 'button';
    runBtn.setAttribute('data-phantom-run-tests', '1');
    runBtn.addEventListener('click', () => this.runCompatibilityTests());
    head.append(left, runBtn);
    card.appendChild(head);

    if (r) {
      const summary = h(
        'div',
        `rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs font-black ${
          r.compatiblePhantom
            ? 'border-[#14F195]/50 bg-[#14F195]/10 text-[#14F195]'
            : 'border-rose-500/50 bg-rose-500/10 text-rose-200'
        }`,
      );
      summary.append(
        h(
          'span',
          '',
          r.compatiblePhantom
            ? `✓ COMPATIBLE PHANTOM — ${r.passedTests}/${r.totalTests} VECTEURS VALIDÉS`
            : `✗ NON VALIDÉ — ${r.failedTests} ÉCHEC(S) SUR ${r.totalTests}`,
        ),
        h('span', 'font-mono text-[10px] text-[#CBD5E1]', `${formatUtcShort(r.executedAtUtc)} · ${r.durationMs} ms`),
      );
      card.appendChild(summary);

      const sc = h('div', 'w-full overflow-x-auto');
      const t = h('table', 'w-full text-left text-[11px] border-collapse');
      const thead = h('thead', '');
      const thr = h('tr', 'border-b border-[#D4AF37]/25 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Test / Méthode', 'Chemin', 'Idx', 'Attendu', 'Obtenu', 'Résultat', 'Erreur'].forEach((c) =>
        thr.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)),
      );
      thead.appendChild(thr);

      const tbody = h('tbody', '');
      for (const row of r.results) {
        const tr = h('tr', 'border-b border-white/[0.06]');
        const fmt = (s: string) => (s.length > 18 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s);
        const expTd = h('td', 'py-2 pr-3 font-mono text-[#CBD5E1] whitespace-nowrap', fmt(row.expected));
        expTd.title = row.expected;
        const actTd = h('td', 'py-2 pr-3 font-mono text-white whitespace-nowrap', row.actual ? fmt(row.actual) : '—');
        actTd.title = row.actual;
        tr.append(
          h('td', 'py-2 pr-3 whitespace-nowrap text-[#F0D98A] font-bold', `${row.label}`),
          h('td', 'py-2 pr-3 font-mono text-[#94A3B8] whitespace-nowrap', row.path),
          h('td', 'py-2 pr-3 font-mono text-[#CBD5E1] whitespace-nowrap', row.accountIndex !== null ? `#${row.accountIndex}` : '—'),
          expTd,
          actTd,
          h('td', `py-2 pr-3 font-black whitespace-nowrap ${row.passed ? 'text-[#14F195]' : 'text-rose-300'}`, row.passed ? 'MATCH' : 'ÉCHEC'),
          h('td', 'py-2 text-rose-300 whitespace-nowrap', row.error ?? '—'),
        );
        tbody.appendChild(tr);
      }
      t.append(thead, tbody);
      sc.appendChild(t);
      card.appendChild(sc);
    }

    return card;
  }

  private renderHistoryTab(): HTMLElement {
    const card = h('div', 'rounded-2xl border border-[#D4AF37]/40 bg-[#080B12] p-4 sm:p-5 flex flex-col gap-4 min-w-0');
    const head = h('div', 'flex flex-wrap items-center justify-between gap-2');
    head.append(
      h('h2', 'text-sm font-black tracking-wider text-[#F0D98A]', 'HISTORIQUE LOCAL (DONNÉES PUBLIQUES UNIQUEMENT)'),
    );
    const acts = h('div', 'flex flex-wrap gap-2');
    const expBtn = h('button', 'rounded-lg border border-[#D4AF37]/45 bg-[#D4AF37]/10 px-3 py-1.5 text-[10px] font-black text-[#F0D98A] cursor-pointer', 'EXPORTER JSON PUBLIC');
    expBtn.type = 'button';
    expBtn.addEventListener('click', () => downloadJsonFile('novexia-solana-public-history.json', this.historyEntries));
    const clrBtn = h('button', 'rounded-lg border border-rose-500/45 bg-rose-500/10 px-3 py-1.5 text-[10px] font-black text-rose-200 cursor-pointer', 'VIDER L’HISTORIQUE');
    clrBtn.type = 'button';
    clrBtn.addEventListener('click', () => {
      clearSolanaPublicHistory();
      this.historyEntries = [];
      this.render();
    });
    acts.append(expBtn, clrBtn);
    head.appendChild(acts);
    card.appendChild(head);

    const dupInfo = detectHistoryDuplicates(this.historyEntries);
    const filterBar = h('div', 'flex flex-wrap gap-1.5');
    (
      [
        ['all', `Tous (${this.historyEntries.length})`],
        ['duplicates', `Doublons (${dupInfo.duplicateEntryCount})`],
        ['GENERATED', 'Générés'],
        ['IMPORTED', 'Importés'],
        ['DISCOVERED', 'Découverts'],
        ['READ_ONLY', 'Lecture seule'],
      ] as ReadonlyArray<[HistoryFilter, string]>
    ).forEach(([f, label]) => {
      const active = this.historyFilter === f;
      const b = h(
        'button',
        `rounded-lg border px-2.5 py-1 text-[10px] font-bold cursor-pointer ${
          active ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F0D98A]' : 'border-white/10 bg-[#04060A] text-[#94A3B8]'
        }`,
        label,
      );
      b.type = 'button';
      b.addEventListener('click', () => {
        this.historyFilter = f;
        this.render();
      });
      filterBar.appendChild(b);
    });
    card.appendChild(filterBar);

    const filtered = this.historyEntries.filter((e) => {
      if (this.historyFilter === 'all') return true;
      if (this.historyFilter === 'duplicates') return dupInfo.duplicateAddresses.has(e.publicKeyAddress);
      return e.source === this.historyFilter;
    });

    if (filtered.length === 0) {
      card.appendChild(h('p', 'text-xs text-[#94A3B8]', 'Aucune entrée publique dans cette vue. Aucune phrase secrète n’est jamais enregistrée.'));
      return card;
    }

    const sc = h('div', 'w-full overflow-x-auto');
    const t = h('table', 'w-full text-left text-[11px] border-collapse');
    const thead = h('thead', '');
    const thr = h('tr', 'border-b border-[#D4AF37]/25 text-[10px] uppercase tracking-wider text-[#94A3B8]');
    ['Date UTC', 'Origine', 'Méthode', 'Idx', 'Adresse publique', 'Vérification', 'Action'].forEach((c) =>
      thr.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)),
    );
    thead.appendChild(thr);
    const tbody = h('tbody', '');
    for (const e of filtered) {
      const dupCount = dupInfo.addressCounts.get(e.publicKeyAddress) ?? 1;
      const tr = h('tr', 'border-b border-white/[0.06]');
      const addrTd = h('td', 'py-2 pr-3 font-mono text-white whitespace-nowrap');
      addrTd.appendChild(document.createTextNode(formatShortSolanaAddress(e.publicKeyAddress, 6, 5)));
      if (dupCount > 1) {
        addrTd.appendChild(h('span', 'ml-1.5 rounded border border-amber-400/50 bg-amber-500/15 px-1 py-0.5 text-[9px] font-black text-amber-200', `×${dupCount}`));
      }
      const vText =
        e.verificationState === 'ACTIVE_WITH_HISTORY'
          ? `${e.balanceSol ?? '0'} SOL (${e.transactionCount ?? 0} tx)`
          : e.verificationState === 'VALID_EMPTY_NO_HISTORY'
            ? 'VALIDE · VIDE'
            : e.verificationState === 'ERROR'
              ? 'ERREUR'
              : 'EN ATTENTE';
      const vCls =
        e.verificationState === 'ACTIVE_WITH_HISTORY'
          ? 'text-[#14F195]'
          : e.verificationState === 'VALID_EMPTY_NO_HISTORY'
            ? 'text-sky-300'
            : e.verificationState === 'ERROR'
              ? 'text-rose-300'
              : 'text-[#64748B]';
      tr.append(
        h('td', 'py-2 pr-3 font-mono text-[#94A3B8] whitespace-nowrap', e.createdAtUtc.replace('T', ' ').slice(0, 19)),
        h('td', 'py-2 pr-3 text-[#CBD5E1] font-bold whitespace-nowrap', e.source),
        h('td', 'py-2 pr-3 text-[#F0D98A] font-bold whitespace-nowrap', methodBadgeLabel(e.method)),
        h('td', 'py-2 pr-3 font-mono text-[#CBD5E1]', e.accountIndex !== null ? `#${e.accountIndex}` : '—'),
        addrTd,
        h('td', `py-2 pr-3 font-bold whitespace-nowrap ${vCls}`, vText),
      );
      const tdA = h('td', 'py-2 whitespace-nowrap');
      const scanB = h('button', 'text-[#F0D98A] hover:underline font-bold cursor-pointer', 'Scanner →');
      scanB.type = 'button';
      scanB.addEventListener('click', () => this.openAddressInScanner(e.publicKeyAddress, `${methodBadgeLabel(e.method)} (${e.path})`));
      tdA.appendChild(scanB);
      tr.appendChild(tdA);
      tbody.appendChild(tr);
    }
    t.append(thead, tbody);
    sc.appendChild(t);
    card.appendChild(sc);
    return card;
  }

  private renderVerificationStatusBadge(): HTMLElement {
    const badgeWrap = h('div', 'rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs');
    badgeWrap.setAttribute('data-phantom-verification-badge', '1');

    if (this.loading) {
      badgeWrap.className += ' border-[#D4AF37]/50 bg-[#D4AF37]/10 text-[#F0D98A]';
      const left = h('div', 'flex items-center gap-2 font-black tracking-wider');
      left.innerHTML = `${spinnerSvg(14)}<span>VÉRIFICATION SOLANA MAINNET EN COURS…</span>`;
      badgeWrap.append(left, h('span', 'text-[10px] font-mono text-[#CBD5E1]', 'mainnet-beta'));
      return badgeWrap;
    }

    if (this.lastRpcError) {
      const warn = this.lastRpcError.code === 'RPC_TIMEOUT' || this.lastRpcError.code === 'RPC_RATE_LIMITED';
      badgeWrap.className += warn
        ? ' border-amber-400/50 bg-amber-500/10 text-amber-200'
        : ' border-rose-500/50 bg-rose-500/10 text-rose-200';
      const info = h('div', 'flex flex-col gap-0.5 min-w-0');
      info.append(
        h('span', 'font-black tracking-wider', `ÉCHEC DE VÉRIFICATION · ${this.lastRpcError.code}`),
        h('span', 'text-[11px] opacity-90', this.lastRpcError.message),
      );
      const retryB = h('button', 'rounded-lg border border-current px-3 py-1 text-[10px] font-black cursor-pointer shrink-0', 'RÉESSAYER');
      retryB.type = 'button';
      retryB.addEventListener('click', () => void this.refreshOnChain());
      badgeWrap.append(info, retryB);
      return badgeWrap;
    }

    if (this.snapshot) {
      const status =
        this.snapshot.verificationStatus ??
        classifySolanaVerificationStatus({
          balanceLamports: this.snapshot.balanceLamports,
          splTokenCount: this.snapshot.splTokens.length,
          transactionCount: this.snapshot.transactions.length,
        });
      if (status === 'ACTIVE_WITH_HISTORY') {
        badgeWrap.className += ' border-[#14F195]/45 bg-[#14F195]/10 text-[#14F195]';
        badgeWrap.append(
          h('span', 'font-black tracking-wider', '● ADRESSE VALIDE · ACTIVE SUR SOLANA MAINNET'),
          h('span', 'text-[10px] font-mono text-[#CBD5E1]', `RPC : ${this.snapshot.rpcSource}`),
        );
      } else {
        badgeWrap.className += ' border-sky-400/45 bg-sky-500/10 text-sky-200';
        const col = h('div', 'flex flex-col gap-0.5');
        col.append(
          h('span', 'font-black tracking-wider', '● ADRESSE VALIDE · SANS HISTORIQUE ON-CHAIN'),
          h('span', 'text-[11px] text-sky-100/90', '0 SOL et aucune transaction publique : cette adresse est VALIDE (ce n’est pas une erreur).'),
        );
        badgeWrap.append(col, h('span', 'text-[10px] font-mono text-[#CBD5E1]', `RPC : ${this.snapshot.rpcSource}`));
      }
      return badgeWrap;
    }

    badgeWrap.className += ' border-white/15 bg-black/40 text-[#94A3B8]';
    badgeWrap.appendChild(h('span', 'font-bold', 'Adresse publique prête pour interrogation Solana Mainnet.'));
    return badgeWrap;
  }

  private renderWalletScannerCard(): HTMLElement {
    const container = h('div', 'flex flex-col gap-4 min-w-0');
    const summary = h(
      'div',
      'rounded-2xl border border-[#D4AF37]/45 bg-gradient-to-br from-[#0E0B05] via-[#06080F] to-[#071112] p-4 sm:p-5 flex flex-col gap-4 min-w-0',
    );
    const sHead = h('div', 'flex flex-wrap items-center justify-between gap-3');
    const sLeft = h('div', 'flex items-center gap-2.5 min-w-0');
    const logo = h('span', 'shrink-0');
    logo.innerHTML = solanaLogoSvg(20);
    const sTitle = h('div', 'min-w-0');
    sTitle.append(
      h(
        'div',
        'text-[10px] font-black tracking-[0.12em] text-[#F0D98A] break-all',
        this.walletOrigin === 'LOCAL_PHRASE'
          ? `${methodBadgeLabel(this.preset).toUpperCase()} · COMPTE #${this.accountIndex} (${this.activeDerivationPath})`
          : this.activeDerivationPath || 'LECTURE SEULE',
      ),
      h('code', 'text-xs sm:text-sm font-mono text-white break-all block mt-0.5', this.activePublicAddress),
    );
    sLeft.append(logo, sTitle);

    const sBtns = h('div', 'flex flex-wrap items-center gap-2 shrink-0');
    const copyB = h('button', 'rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-bold text-[#CBD5E1] cursor-pointer', 'COPIER');
    copyB.type = 'button';
    copyB.addEventListener('click', () => void this.copyText(this.activePublicAddress, 'Adresse publique'));

    const refB = h('button', 'inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/60 bg-[#D4AF37]/15 px-3 py-1.5 text-[11px] font-bold text-[#F0D98A] cursor-pointer disabled:opacity-60');
    refB.type = 'button';
    refB.disabled = this.loading;
    refB.innerHTML = this.loading ? `${spinnerSvg(12)}<span>SCAN…</span>` : 'ACTUALISER MAINNET';
    refB.addEventListener('click', () => void this.refreshOnChain(true));

    const txB = h('button', 'rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-bold text-[#CBD5E1] cursor-pointer', 'SÉCURITÉ TX');
    txB.type = 'button';
    txB.addEventListener('click', () => {
      this.txConfirmModalOpen = true;
      this.render();
    });

    const scanA = h('a', 'rounded-lg border border-[#14F195]/45 bg-[#14F195]/10 px-3 py-1.5 text-[11px] font-bold text-[#14F195]', 'SOLSCAN ↗');
    scanA.href = `https://solscan.io/account/${encodeURIComponent(this.activePublicAddress)}`;
    scanA.target = '_blank';
    scanA.rel = 'noopener noreferrer';
    sBtns.append(copyB, refB, txB, scanA);
    sHead.append(sLeft, sBtns);

    summary.append(sHead);

    // Non-mutually-exclusive color-coded category badges
    const activeTags: SolanaAddressCategoryTag[] = this.lastRpcError
      ? ['VERIFICATION_ERROR']
      : this.snapshot
        ? this.snapshot.categoryTags && this.snapshot.categoryTags.length > 0
          ? this.snapshot.categoryTags
          : classifySolanaAddressTags({
              balanceLamports: this.snapshot.balanceLamports,
              tokenCount: this.snapshot.tokenCount ?? this.snapshot.splTokens.length,
              transactionCount: this.snapshot.transactionCount ?? this.snapshot.transactions.length,
            })
        : [];
    if (activeTags.length > 0) {
      const tagRow = h('div', 'flex flex-wrap items-center justify-between gap-2');
      tagRow.appendChild(this.renderCategoryTagsBar(activeTags));
      if (this.snapshot) {
        const metaRight = h('div', 'flex flex-wrap items-center gap-2 text-[10px] font-mono text-[#94A3B8]');
        if (this.snapshot.cacheHit) {
          metaRight.appendChild(
            h('span', 'rounded border border-amber-400/40 bg-amber-500/10 px-1.5 py-0.5 text-amber-200', `Cache · ${this.snapshot.cacheAgeSec ?? 0}s`),
          );
        } else {
          metaRight.appendChild(
            h('span', 'rounded border border-emerald-400/35 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300', 'En direct Mainnet'),
          );
        }
        metaRight.appendChild(h('span', '', `Vérifié : ${formatUtcShort(this.snapshot.fetchedAtUtc)}`));
        tagRow.appendChild(metaRight);
      }
      summary.appendChild(tagRow);
    }

    summary.appendChild(this.renderVerificationStatusBadge());

    if (this.snapshot?.partialWarnings && this.snapshot.partialWarnings.length > 0) {
      const pw = h('div', 'rounded-xl border border-amber-400/40 bg-amber-500/10 px-3.5 py-2 text-[11px] text-amber-200 flex flex-col gap-0.5');
      pw.appendChild(h('strong', '', 'VÉRIFICATION RPC PARTIELLE :'));
      this.snapshot.partialWarnings.forEach((w) => pw.appendChild(h('span', '', `• ${w}`)));
      summary.appendChild(pw);
    }

    const metrics = h('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
    const mkM = (label: string, val: string, sub: string, accent: string) => {
      const m = h('div', 'rounded-xl border border-[#D4AF37]/20 bg-black/55 p-3 min-w-0');
      m.append(
        h('div', 'text-[10px] font-bold tracking-wider text-[#94A3B8]', label),
        h('div', `text-base sm:text-lg font-black mt-0.5 truncate ${accent}`, val),
        h('div', 'text-[10px] font-mono text-[#64748B] truncate mt-0.5', sub),
      );
      return m;
    };
    const splCount = this.snapshot
      ? (this.snapshot.splTokenCount ?? this.snapshot.splTokens.filter((t) => t.program === 'SPL Token').length)
      : null;
    const t22Count = this.snapshot
      ? (this.snapshot.token2022Count ?? this.snapshot.splTokens.filter((t) => t.program === 'Token-2022').length)
      : null;
    const txCount = this.snapshot ? (this.snapshot.transactionCount ?? this.snapshot.transactions.length) : null;
    metrics.append(
      mkM('SOLDE SOL', this.snapshot ? `${this.snapshot.balanceSol} SOL` : '—', this.snapshot ? `${this.snapshot.balanceLamports} lamports` : 'En attente', 'text-[#14F195]'),
      mkM('TOKENS SPL / 2022', splCount !== null ? `${splCount} / ${t22Count}` : '—', this.snapshot?.emptyTokenAccountsIgnored ? `${this.snapshot.emptyTokenAccountsIgnored} compte(s) vide(s) exclu(s)` : 'SPL · Token-2022', 'text-[#E9D5FF]'),
      mkM('TRANSACTIONS', txCount !== null ? String(txCount) : '—', this.snapshot?.txDetailsFetched ? `${this.snapshot.txDetailsFetched} détail(s) analysé(s)` : 'Max 20 récentes via RPC', 'text-[#F0D98A]'),
      mkM('DERNIÈRE ACTIVITÉ', this.snapshot?.lastActivityUtc ? formatUtcShort(this.snapshot.lastActivityUtc) : '—', this.snapshot ? this.snapshot.rpcSource : 'mainnet-beta', 'text-[#7DD3FC]'),
    );
    summary.appendChild(metrics);

    // Encrypted AES-256-GCM backup export
    if (this.walletOrigin === 'LOCAL_PHRASE' && this.activeMnemonic) {
      const expBtn = h('button', 'self-start rounded-lg border border-[#D4AF37]/50 bg-[#D4AF37]/15 px-3 py-1.5 text-[11px] font-black tracking-wider text-[#F0D98A] cursor-pointer', this.showBackupExport ? 'FERMER EXPORT CHIFFRÉ' : 'EXPORTER SAUVEGARDE CHIFFRÉE (AES-256-GCM)');
      expBtn.type = 'button';
      expBtn.addEventListener('click', () => {
        this.showBackupExport = !this.showBackupExport;
        this.render();
      });
      summary.appendChild(expBtn);

      if (this.showBackupExport) {
        const expBox = h('div', 'rounded-xl border border-[#D4AF37]/35 bg-black/60 p-3 flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end');
        const pw1 = h('input', 'flex-1 rounded-lg border border-white/15 bg-[#04060A] px-3 py-2 text-xs text-white');
        pw1.type = 'password';
        pw1.placeholder = 'Mot de passe (min. 8 car.)';
        const pw2 = h('input', 'flex-1 rounded-lg border border-white/15 bg-[#04060A] px-3 py-2 text-xs text-white');
        pw2.type = 'password';
        pw2.placeholder = 'Confirmer';
        const go = h('button', 'rounded-lg border border-[#D4AF37] bg-[#D4AF37]/25 px-4 py-2 text-xs font-black text-[#F0D98A] cursor-pointer', 'CHIFFRER & EXPORT');
        go.type = 'button';
        go.addEventListener('click', async () => {
          if (pw1.value.length < 8 || pw1.value !== pw2.value) {
            this.statusMsg = { kind: 'err', text: 'Deux mots de passe identiques d’au moins 8 caractères requis.' };
            this.render();
            return;
          }
          try {
            const encrypted = await encryptSolanaWalletBackup({
              mnemonic: this.activeMnemonic,
              password: pw1.value,
              preset: this.preset,
              accountIndex: this.accountIndex,
            });
            pw1.value = '';
            pw2.value = '';
            downloadJsonFile(`novexia-phantom-v2-${formatShortSolanaAddress(this.activePublicAddress, 5, 5).replace('…', '-')}.json`, encrypted);
            this.showBackupExport = false;
            this.statusMsg = { kind: 'ok', text: 'Sauvegarde AES-256-GCM exportée localement.' };
          } catch (err) {
            this.statusMsg = { kind: 'err', text: err instanceof Error ? err.message : 'Erreur de chiffrement.' };
          }
          this.render();
        });
        expBox.append(pw1, pw2, go);
        summary.appendChild(expBox);
      }
    }

    container.appendChild(summary);

    // SPL & Token-2022 table
    const splCard = h('div', 'rounded-2xl border border-[#D4AF37]/25 bg-[#080B12] p-4 flex flex-col gap-3 min-w-0');
    const splHead = h('div', 'flex flex-wrap items-center justify-between gap-2');
    splHead.appendChild(h('h3', 'text-sm font-black tracking-wider text-[#F0D98A]', 'TOKENS SPL & TOKEN-2022'));
    if (this.snapshot?.emptyTokenAccountsIgnored && this.snapshot.emptyTokenAccountsIgnored > 0) {
      splHead.appendChild(
        h(
          'span',
          'rounded border border-slate-400/35 bg-slate-500/10 px-2 py-0.5 text-[10px] font-bold text-slate-300',
          `${this.snapshot.emptyTokenAccountsIgnored} compte(s) vide(s) exclu(s)`,
        ),
      );
    }
    splCard.appendChild(splHead);
    if (this.snapshot && this.snapshot.splTokens.length > 0) {
      const sc = h('div', 'w-full overflow-x-auto');
      const t = h('table', 'w-full text-left text-xs border-collapse');
      const th = h('tr', 'border-b border-[#D4AF37]/20 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Programme', 'Mint', 'Quantité', 'Déc.', 'Valeur USD', 'Lien'].forEach((c) => th.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)));
      const tbody = h('tbody', '');
      for (const tok of this.snapshot.splTokens) {
        const tr = h('tr', 'border-b border-white/[0.06]');
        const mintTd = h('td', 'py-2 pr-3 font-mono text-white whitespace-nowrap', formatShortSolanaAddress(tok.mint, 6, 6));
        mintTd.title = tok.mint;
        const usdText =
          typeof tok.usdValue === 'number' && Number.isFinite(tok.usdValue)
            ? `$${tok.usdValue.toFixed(2)}`
            : 'Prix indisponible';
        tr.append(
          h('td', 'py-2 pr-3 text-[#E9D5FF] font-bold whitespace-nowrap', tok.program),
          mintTd,
          h('td', 'py-2 pr-3 font-mono font-bold text-[#14F195] whitespace-nowrap', tok.uiAmountString),
          h('td', 'py-2 pr-3 font-mono text-[#94A3B8]', String(tok.decimals)),
          h('td', 'py-2 pr-3 text-[10px] text-[#94A3B8] italic whitespace-nowrap', usdText),
        );
        const tdL = h('td', 'py-2 whitespace-nowrap');
        const link = h('a', 'text-[#F0D98A] hover:underline font-bold', 'Solscan ↗');
        link.href = tok.solscanUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        tdL.appendChild(link);
        tr.appendChild(tdL);
        tbody.appendChild(tr);
      }
      t.append(h('thead', ''), tbody);
      t.firstChild!.appendChild(th);
      sc.appendChild(t);
      splCard.appendChild(sc);
    } else {
      splCard.appendChild(h('p', 'text-xs text-[#94A3B8]', this.loading ? 'Chargement…' : 'Aucun token SPL / Token-2022 positif détecté.'));
    }
    container.appendChild(splCard);

    // Transactions table with real direction, SOL delta & fees
    const txCard = h('div', 'rounded-2xl border border-[#D4AF37]/25 bg-[#080B12] p-4 flex flex-col gap-3 min-w-0');
    const txHead = h('div', 'flex flex-wrap items-center justify-between gap-2');
    txHead.appendChild(h('h3', 'text-sm font-black tracking-wider text-[#F0D98A]', 'HISTORIQUE DES TRANSACTIONS (MAINNET-BETA)'));
    if (this.snapshot && this.snapshot.transactions.length > 0) {
      txHead.appendChild(
        h(
          'span',
          'text-[10px] font-mono text-[#94A3B8]',
          `${this.snapshot.txDetailsFetched ?? 0} transaction(s) récente(s) enrichie(s) via getTransaction`,
        ),
      );
    }
    txCard.appendChild(txHead);
    if (this.snapshot && this.snapshot.transactions.length > 0) {
      const sc = h('div', 'w-full overflow-x-auto');
      const t = h('table', 'w-full text-left text-xs border-collapse');
      const th = h('tr', 'border-b border-[#D4AF37]/20 text-[10px] uppercase tracking-wider text-[#94A3B8]');
      ['Signature', 'Sens', 'Variation SOL', 'Frais', 'Date (UTC)', 'Statut', 'Lien'].forEach((c) => th.appendChild(h('th', 'py-2 pr-3 font-bold whitespace-nowrap', c)));
      const tbody = h('tbody', '');
      for (const tx of this.snapshot.transactions) {
        const tr = h('tr', 'border-b border-white/[0.06]');
        const dirTd = h('td', 'py-2 pr-3 whitespace-nowrap');
        dirTd.appendChild(this.renderTxDirectionBadge(tx.direction));

        const deltaText =
          tx.solDeltaSol !== null && tx.solDeltaSol !== undefined
            ? `${tx.direction === 'IN' ? '+' : ''}${tx.solDeltaSol} SOL`
            : '—';
        const deltaCls =
          tx.direction === 'IN'
            ? 'text-emerald-300'
            : tx.direction === 'OUT'
              ? 'text-rose-200'
              : 'text-[#94A3B8]';
        const feeText =
          tx.feeLamports !== null && tx.feeLamports !== undefined
            ? `${formatSignedLamportsToSol(BigInt(tx.feeLamports))} SOL`
            : '—';

        const sigTd = h('td', 'py-2 pr-3 font-mono text-white whitespace-nowrap', formatShortSolanaAddress(tx.signature, 6, 6));
        sigTd.title = tx.signature;
        tr.append(
          sigTd,
          dirTd,
          h('td', `py-2 pr-3 font-mono font-bold whitespace-nowrap ${deltaCls}`, deltaText),
          h('td', 'py-2 pr-3 font-mono text-[10px] text-[#94A3B8] whitespace-nowrap', feeText),
          h('td', 'py-2 pr-3 font-mono text-[#94A3B8] whitespace-nowrap', tx.blockTimeUtc ? tx.blockTimeUtc.replace('T', ' ').slice(0, 19) : '—'),
          h('td', `py-2 pr-3 font-black whitespace-nowrap ${tx.status === 'CONFIRMED' ? 'text-[#14F195]' : 'text-rose-400'}`, tx.status === 'CONFIRMED' ? 'CONFIRMÉE' : 'ÉCHEC'),
        );
        const tdL = h('td', 'py-2 whitespace-nowrap');
        const link = h('a', 'text-[#F0D98A] hover:underline font-bold', 'Solscan ↗');
        link.href = tx.solscanUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        tdL.appendChild(link);
        tr.appendChild(tdL);
        tbody.appendChild(tr);
      }
      t.append(h('thead', ''), tbody);
      t.firstChild!.appendChild(th);
      sc.appendChild(t);
      txCard.appendChild(sc);
    } else {
      txCard.appendChild(h('p', 'text-xs text-[#94A3B8]', this.loading ? 'Chargement…' : 'Aucune transaction publique enregistrée (adresse valide sans historique).'));
    }
    container.appendChild(txCard);
    return container;
  }

  private renderBackupImportBox(): HTMLElement {
    const box = h('div', 'rounded-2xl border border-[#D4AF37]/45 bg-[#0d0a04] p-4 flex flex-col gap-3');
    box.appendChild(h('h3', 'text-xs font-black tracking-wider text-[#F0D98A]', 'DÉCHIFFRER UNE SAUVEGARDE (.JSON AES-256-GCM)'));
    const fInput = h('input', 'text-xs text-[#CBD5E1]');
    fInput.type = 'file';
    fInput.accept = '.json,application/json';
    const pw = h('input', 'rounded-lg border border-white/15 bg-[#04060A] px-3 py-2 text-xs text-white');
    pw.type = 'password';
    pw.placeholder = 'Mot de passe de la sauvegarde';
    const row = h('div', 'flex flex-wrap gap-2');
    const decBtn = h('button', 'rounded-lg border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-2 text-xs font-black text-[#F0D98A] cursor-pointer', 'DÉCHIFFRER LOCALEMENT');
    decBtn.type = 'button';
    const closeBtn = h('button', 'rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs text-[#CBD5E1] cursor-pointer', 'FERMER');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => {
      this.showBackupImport = false;
      this.render();
    });
    decBtn.addEventListener('click', async () => {
      const file = fInput.files?.[0];
      if (!file) {
        this.statusMsg = { kind: 'err', text: 'Sélectionnez un fichier .json.' };
        this.render();
        return;
      }
      try {
        const parsed = JSON.parse(await file.text()) as EncryptedSolanaBackup;
        const result = await decryptSolanaWalletBackup(parsed, pw.value);
        pw.value = '';
        this.preset = result.preset;
        this.accountIndex = result.accountIndex;
        this.showBackupImport = false;
        this.activeTab = 'engine';
        this.applyMnemonic(result.mnemonic, 'IMPORTED', 'Sauvegarde chiffrée déchiffrée localement');
      } catch (err) {
        this.statusMsg = { kind: 'err', text: err instanceof Error ? err.message : 'Échec du déchiffrement.' };
        this.render();
      }
    });
    row.append(decBtn, closeBtn);
    box.append(fInput, pw, row);
    return box;
  }

  private renderTxConfirmModal(): HTMLElement {
    const overlay = h('div', 'fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4');
    const modal = h('div', 'max-w-md w-full rounded-2xl border border-[#D4AF37]/60 bg-[#080B12] p-5 flex flex-col gap-3');
    modal.append(
      h('h3', 'text-sm font-black tracking-wider text-[#F0D98A]', 'SÉCURITÉ & LECTURE SEULE'),
      h('p', 'text-xs text-[#CBD5E1] leading-relaxed', 'Aucune transaction n’est signée ni diffusée par ce module. Les clés restent exclusivement en mémoire locale et seule la consultation publique Solana Mainnet est exécutée.'),
    );
    const closeB = h('button', 'self-end rounded-lg border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-2 text-xs font-black text-[#F0D98A] cursor-pointer', 'J’AI COMPRIS');
    closeB.type = 'button';
    closeB.addEventListener('click', () => {
      this.txConfirmModalOpen = false;
      this.render();
    });
    modal.appendChild(closeB);
    overlay.appendChild(modal);
    return overlay;
  }

  public dispose(): void {
    this.wipeMemory();
    this.root.remove();
  }
}
