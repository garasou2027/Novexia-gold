import {
  BINANCE_TIMEFRAMES,
  type BinanceCatalogResponseDto,
  type BinancePairDto,
  type BinanceTimeframe,
} from '../binance/types.ts';
import { binanceApi } from '../services/binanceApi.ts';
import { el } from './dom.ts';

export type AssetSelectorMode = 'GOLD' | 'CRYPTO';

export function formatCryptoPrice(price: number | null | undefined, decimals?: number): string {
  if (price === null || price === undefined || !Number.isFinite(price)) return '—';
  const d =
    decimals !== undefined
      ? decimals
      : price >= 1000
        ? 2
        : price >= 1
          ? 4
          : price >= 0.01
            ? 5
            : 6;
  return price.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(d, 2),
    maximumFractionDigits: Math.max(0, Math.min(8, d)),
  });
}

export function formatQuoteVolume(vol: number | null | undefined): string {
  if (vol === null || vol === undefined || !Number.isFinite(vol) || vol <= 0) return '—';
  if (vol >= 1_000_000_000) return `$${(vol / 1_000_000_000).toFixed(2)}B`;
  if (vol >= 1_000_000) return `$${(vol / 1_000_000).toFixed(1)}M`;
  if (vol >= 1_000) return `$${(vol / 1_000).toFixed(0)}K`;
  return `$${vol.toFixed(0)}`;
}

export interface AssetSelectorOptions {
  mode: AssetSelectorMode;
  selectedCryptoSymbol: string;
  selectedCryptoTf: BinanceTimeframe;
  selectedGoldTf: string;
  goldPrice: number | null;
  goldFeedLabel: string;
  cachedCatalog: BinanceCatalogResponseDto | null;
  onCatalogLoaded: (catalog: BinanceCatalogResponseDto) => void;
  onSelectGold: () => void;
  onSelectCrypto: (pair: BinancePairDto) => void;
  onChangeCryptoTimeframe: (tf: BinanceTimeframe) => void;
  onChangeGoldTimeframe: (tf: BinanceTimeframe) => void;
}

export class AssetSelectorWidget {
  private root: HTMLElement;
  private listHost: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private goldHintEl: HTMLElement | null = null;
  private searchInput: HTMLInputElement | null = null;
  private toggleAllBtn: HTMLButtonElement | null = null;
  private catalog: BinanceCatalogResponseDto | null = null;
  private showAll = false;
  private searchQuery = '';
  private loading = false;
  private errorMsg: string | null = null;
  private searchTimer: number | null = null;
  private disposed = false;
  private opts: AssetSelectorOptions;

  constructor(opts: AssetSelectorOptions) {
    this.opts = opts;
    this.catalog = opts.cachedCatalog;
    this.root = el('section', 'mb-5 rounded-2xl border border-[#D4AF37]/25 bg-[#0B0D12]/95 p-3.5 sm:p-4 shadow-xl');
    this.root.setAttribute('data-testid', 'asset-selector');
    this.render();
    if (opts.mode === 'CRYPTO' || !this.catalog) {
      void this.loadCatalog(false);
    }
  }

  getElement(): HTMLElement {
    return this.root;
  }

  updateGoldPrice(price: number | null, label: string): void {
    this.opts.goldPrice = price;
    this.opts.goldFeedLabel = label;
    if (this.goldHintEl) {
      this.goldHintEl.textContent = `Active asset: XAU/USD (Gold Spot) ${price !== null ? `· $${price.toFixed(2)}` : ''} · ${label}`;
    }
  }

  updateSelection(opts: Partial<AssetSelectorOptions>): void {
    this.opts = { ...this.opts, ...opts };
    if (opts.cachedCatalog) this.catalog = opts.cachedCatalog;
    this.render();
  }

  dispose(): void {
    this.disposed = true;
    if (this.searchTimer !== null) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
  }

  private async loadCatalog(force: boolean): Promise<void> {
    if (this.disposed) return;
    this.loading = true;
    this.errorMsg = null;
    this.renderCatalogList();

    try {
      const data = await binanceApi.getCatalog({
        search: this.searchQuery,
        showAll: this.showAll,
        force,
      });
      if (this.disposed) return;
      this.catalog = data;
      this.opts.onCatalogLoaded(data);
    } catch (err) {
      if (this.disposed) return;
      this.errorMsg =
        err instanceof Error ? err.message : 'Unable to reach Binance public Spot catalog.';
    } finally {
      if (!this.disposed) {
        this.loading = false;
        this.renderCatalogList();
      }
    }
  }

  private render(): void {
    this.root.replaceChildren();

    // Top row: Category tabs + Active Source + Timeframe pills
    const topRow = el('div', 'flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3');

    const tabsWrap = el('div', 'flex flex-wrap items-center gap-2');
    const goldActive = this.opts.mode === 'GOLD';
    const cryptoActive = this.opts.mode === 'CRYPTO';

    const goldBtn = el(
      'button',
      `px-4 py-2 rounded-xl text-xs font-semibold tracking-wider uppercase transition cursor-pointer border flex items-center gap-2 ${
        goldActive
          ? 'bg-gradient-to-r from-[#D4AF37] to-[#B8860B] text-[#050608] border-[#F3D98B]/60 shadow-[0_0_20px_rgba(212,175,55,0.28)]'
          : 'bg-[#11151E] text-[#CBD5E1] border-white/10 hover:border-[#D4AF37]/40 hover:text-white'
      }`,
    );
    goldBtn.type = 'button';
    goldBtn.setAttribute('data-testid', 'asset-tab-gold');
    goldBtn.append(el('span', 'text-sm leading-none', '◆'), el('span', '', 'GOLD (XAUUSD)'));
    goldBtn.addEventListener('click', () => {
      if (this.opts.mode !== 'GOLD') {
        this.opts.mode = 'GOLD';
        this.opts.onSelectGold();
        this.render();
      }
    });

    const cryptoBtn = el(
      'button',
      `px-4 py-2 rounded-xl text-xs font-semibold tracking-wider uppercase transition cursor-pointer border flex items-center gap-2 ${
        cryptoActive
          ? 'bg-gradient-to-r from-[#D4AF37] to-[#B8860B] text-[#050608] border-[#F3D98B]/60 shadow-[0_0_20px_rgba(212,175,55,0.28)]'
          : 'bg-[#11151E] text-[#CBD5E1] border-white/10 hover:border-[#D4AF37]/40 hover:text-white'
      }`,
    );
    cryptoBtn.type = 'button';
    cryptoBtn.setAttribute('data-testid', 'asset-tab-crypto');
    cryptoBtn.append(
      el('span', 'text-sm leading-none', '₿'),
      el('span', '', 'CRYPTOCURRENCIES'),
    );
    if (this.catalog?.totalEligible) {
      cryptoBtn.append(
        el(
          'span',
          `text-[10px] font-mono px-1.5 py-0.5 rounded ${
            cryptoActive ? 'bg-black/20 text-[#050608]' : 'bg-white/10 text-[#94A3B8]'
          }`,
          `${this.catalog.totalEligible}`,
        ),
      );
    }
    cryptoBtn.addEventListener('click', () => {
      if (this.opts.mode !== 'CRYPTO') {
        this.opts.mode = 'CRYPTO';
        this.render();
        const pair =
          this.catalog?.pairs.find((p) => p.symbol === this.opts.selectedCryptoSymbol) ??
          this.catalog?.pairs[0];
        if (pair) {
          this.opts.onSelectCrypto(pair);
        } else {
          void this.loadCatalog(false).then(() => {
            const first =
              this.catalog?.pairs.find((p) => p.symbol === this.opts.selectedCryptoSymbol) ??
              this.catalog?.pairs[0];
            if (first && !this.disposed) this.opts.onSelectCrypto(first);
          });
        }
      }
    });

    tabsWrap.append(goldBtn, cryptoBtn);

    // Timeframe selector pills (shared visual strip right inside Asset Selector)
    const activeTf = cryptoActive ? this.opts.selectedCryptoTf : this.opts.selectedGoldTf;
    const tfWrap = el('div', 'flex items-center gap-1 overflow-x-auto pb-0.5');
    tfWrap.append(el('span', 'text-[10px] uppercase tracking-widest text-[#64748B] mr-1.5 shrink-0', 'TF'));
    for (const tf of BINANCE_TIMEFRAMES) {
      const isSelected = activeTf === tf;
      const btn = el(
        'button',
        `px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold transition cursor-pointer shrink-0 border ${
          isSelected
            ? 'bg-[#D4AF37]/20 text-[#F3D98B] border-[#D4AF37]/60'
            : 'bg-[#11151E] text-[#94A3B8] border-white/5 hover:border-white/20 hover:text-white'
        }`,
        tf,
      );
      btn.type = 'button';
      btn.setAttribute('data-tf', tf);
      btn.addEventListener('click', () => {
        if (this.opts.mode === 'CRYPTO') {
          this.opts.selectedCryptoTf = tf;
          this.opts.onChangeCryptoTimeframe(tf);
        } else {
          this.opts.selectedGoldTf = tf;
          this.opts.onChangeGoldTimeframe(tf);
        }
        this.render();
      });
      tfWrap.append(btn);
    }

    topRow.append(tabsWrap, tfWrap);
    this.root.append(topRow);

    // Expandable Binance Spot USDT Picker when CRYPTO mode is active
    if (cryptoActive) {
      const controlsRow = el(
        'div',
        'mt-3.5 pt-3.5 border-t border-white/10 flex flex-col sm:flex-row sm:items-center gap-2.5 justify-between',
      );

      const searchWrap = el('div', 'relative flex-1 max-w-md');
      const input = document.createElement('input');
      input.type = 'search';
      input.value = this.searchQuery;
      input.placeholder = 'Search Bitcoin, BTCUSDT, SOL, XRP, ETH...';
      input.setAttribute('data-testid', 'crypto-search-input');
      input.className =
        'w-full rounded-xl bg-[#07090D] border border-white/15 focus:border-[#D4AF37]/60 px-3.5 py-2 text-xs text-white placeholder-[#64748B] outline-none transition';
      input.addEventListener('input', () => {
        this.searchQuery = input.value;
        if (this.searchTimer !== null) clearTimeout(this.searchTimer);
        this.searchTimer = window.setTimeout(() => {
          void this.loadCatalog(false);
        }, 260);
      });
      this.searchInput = input;
      searchWrap.append(input);

      const rightControls = el('div', 'flex flex-wrap items-center gap-2');
      const status = el('span', 'text-[10px] font-mono text-[#94A3B8]');
      this.statusEl = status;

      const toggleBtn = el(
        'button',
        'px-3 py-1.5 rounded-lg text-[11px] font-medium border border-[#D4AF37]/30 bg-[#11151E] text-[#F3D98B] hover:bg-[#D4AF37]/15 transition cursor-pointer',
        this.showAll ? 'Show Top 50' : 'All USDT Pairs',
      );
      toggleBtn.type = 'button';
      toggleBtn.setAttribute('data-testid', 'toggle-all-pairs');
      toggleBtn.addEventListener('click', () => {
        this.showAll = !this.showAll;
        toggleBtn.textContent = this.showAll ? 'Show Top 50' : 'All USDT Pairs';
        void this.loadCatalog(false);
      });
      this.toggleAllBtn = toggleBtn;

      const refreshBtn = el(
        'button',
        'px-2.5 py-1.5 rounded-lg text-[11px] font-medium border border-white/15 bg-[#11151E] text-[#CBD5E1] hover:border-[#D4AF37]/40 hover:text-white transition cursor-pointer',
        '↻',
      );
      refreshBtn.type = 'button';
      refreshBtn.title = 'Refresh active Binance Spot pairs';
      refreshBtn.addEventListener('click', () => {
        void this.loadCatalog(true);
      });

      rightControls.append(status, toggleBtn, refreshBtn);
      controlsRow.append(searchWrap, rightControls);
      this.root.append(controlsRow);

      const listHost = el('div', 'mt-3');
      this.listHost = listHost;
      this.root.append(listHost);
      this.renderCatalogList();
    } else {
      const hint = el(
        'div',
        'mt-2.5 pt-2.5 border-t border-white/5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]',
      );
      const goldHint = el(
        'span',
        '',
        `Active asset: XAU/USD (Gold Spot) ${this.opts.goldPrice !== null ? `· $${this.opts.goldPrice.toFixed(2)}` : ''} · ${this.opts.goldFeedLabel}`,
      );
      this.goldHintEl = goldHint;
      hint.append(
        goldHint,
        el('span', 'font-mono text-[#D4AF37]/80', 'Switch to CRYPTOCURRENCIES for live Binance Spot USDT pairs'),
      );
      this.root.append(hint);
    }
  }

  private renderCatalogList(): void {
    if (!this.listHost) return;
    this.listHost.replaceChildren();

    if (this.statusEl) {
      if (this.loading) {
        this.statusEl.textContent = 'Syncing Binance Spot…';
      } else if (this.catalog) {
        this.statusEl.textContent = `${this.catalog.returnedCount} / ${this.catalog.totalEligible} pairs · Vol. 24h`;
      } else {
        this.statusEl.textContent = 'Binance Public API';
      }
    }
    if (this.toggleAllBtn) {
      this.toggleAllBtn.textContent = this.showAll ? 'Show Top 50' : 'All USDT Pairs';
    }

    if (this.errorMsg) {
      const errBox = el(
        'div',
        'rounded-xl border border-[#EF4444]/35 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5] flex items-center justify-between gap-2',
      );
      errBox.append(el('span', '', this.errorMsg));
      const retry = el(
        'button',
        'px-2.5 py-1 rounded bg-[#EF4444]/20 hover:bg-[#EF4444]/35 text-white text-[11px] cursor-pointer',
        'Retry',
      );
      retry.type = 'button';
      retry.addEventListener('click', () => void this.loadCatalog(true));
      errBox.append(retry);
      this.listHost.append(errBox);
      return;
    }

    if (this.loading && !this.catalog) {
      this.listHost.append(
        el(
          'div',
          'py-4 text-center text-xs text-[#94A3B8] font-mono',
          'Loading active Spot USDT pairs from data-api.binance.vision…',
        ),
      );
      return;
    }

    const pairs = this.catalog?.pairs ?? [];
    if (pairs.length === 0) {
      this.listHost.append(
        el(
          'div',
          'py-4 text-center text-xs text-[#94A3B8]',
          'No eligible Binance Spot USDT pair matches your search.',
        ),
      );
      return;
    }

    const scroller = el(
      'div',
      this.showAll
        ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2 max-h-64 overflow-y-auto pr-1'
        : 'flex items-stretch gap-2 overflow-x-auto pb-2 pr-1',
    );
    scroller.setAttribute('data-testid', 'crypto-pairs-list');

    for (const pair of pairs) {
      const active = pair.symbol === this.opts.selectedCryptoSymbol;
      const up = pair.changePercent24h >= 0;
      const card = el(
        'button',
        `text-left rounded-xl px-3 py-2 border transition cursor-pointer ${
          this.showAll ? 'w-full min-w-0' : 'min-w-[148px] shrink-0'
        } ${
          active
            ? 'bg-[#D4AF37]/15 border-[#D4AF37]/70 shadow-[0_0_14px_rgba(212,175,55,0.2)]'
            : 'bg-[#07090D] border-white/10 hover:border-[#D4AF37]/40 hover:bg-[#11151E]'
        }`,
      );
      card.type = 'button';
      card.setAttribute('data-symbol', pair.symbol);

      const line1 = el('div', 'flex items-center justify-between gap-2');
      line1.append(
        el('span', 'text-xs font-bold text-white truncate', pair.baseAsset),
        el(
          'span',
          `text-[10px] font-mono font-semibold shrink-0 ${up ? 'text-[#22C55E]' : 'text-[#EF4444]'}`,
          `${up ? '+' : ''}${pair.changePercent24h.toFixed(2)}%`,
        ),
      );

      const line2 = el('div', 'text-[10px] text-[#94A3B8] truncate mt-0.5', `${pair.name} · ${pair.symbol}`);

      const line3 = el('div', 'flex items-center justify-between gap-2 mt-1.5 font-mono');
      line3.append(
        el('span', 'text-[11px] font-semibold text-[#F3D98B]', `$${formatCryptoPrice(pair.price, pair.decimals)}`),
        el('span', 'text-[9px] text-[#64748B]', formatQuoteVolume(pair.quoteVolume24h)),
      );

      card.append(line1, line2, line3);
      card.addEventListener('click', () => {
        this.opts.selectedCryptoSymbol = pair.symbol;
        this.opts.onSelectCrypto(pair);
        this.renderCatalogList();
      });
      scroller.append(card);
    }

    this.listHost.append(scroller);

    // Subtle attribution footer
    const foot = el(
      'div',
      'mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#64748B] font-mono',
    );
    foot.append(
      el('span', '', 'Source: Binance Public Spot (data-api.binance.vision)'),
      el(
        'span',
        '',
        this.searchInput && this.searchQuery
          ? `Filtered by "${this.searchQuery}"`
          : this.showAll
            ? `Showing all ${pairs.length} eligible USDT pairs`
            : `Sorted by 24h quote volume (Top ${pairs.length})`,
      ),
    );
    this.listHost.append(foot);
  }
}
