import {
  TIMEFRAMES,
  type ApiCandlesResponse,
  type ApiHistoryResponse,
  type ApiNewsResponse,
  type ApiPriceResponse,
  type ApiStatusResponse,
  type OhlcCandle,
  type Timeframe,
} from '../xauusd/types.ts';
import { formatDualTimestamp } from '../xauusd/timeframes.ts';
import {
  loadLastValidCandles,
  saveLastValidCandles,
  xauusdApi,
  type ConnectionTestResult,
} from '../services/xauusdApi.ts';
import { adMobService } from '../services/adMobService.ts';
import { API_ENDPOINTS, apiUrl } from '../config/apiConfig.ts';
import {
  TradingViewXauusdChart,
} from './tradingViewChart.ts';
import {
  loadChartPreferences,
  saveChartPreferences,
  type ChartPreferences,
  type TvChartStyle,
} from './chartSettingsStore.ts';
import { renderChartSettingsModal } from './chartSettingsModal.ts';
import {
  FIFTEEN_ANALYSIS_STEPS,
  renderSignalGeneratorView,
} from './signalGenerator.ts';
import { TradingAssistantWidget } from './tradingAssistantWidget.ts';
import { MarketsViewController } from './marketsView.ts';
import { NovexiaWalletViewController } from './walletView.ts';
import { QuantDashboardController } from './quantDashboard.ts';
import { AssetSelectorWidget, type AssetSelectorMode } from './assetSelector.ts';
import { CryptoSignalPanelController } from './cryptoSignalPanel.ts';
import {
  CryptoMarketStore,
  GoldMarketStore,
  type HonestLiveState,
} from '../services/marketStores.ts';
import type {
  BinanceCatalogResponseDto,
  BinancePairDto,
  BinanceTimeframe,
} from '../binance/types.ts';
import {
  applyLiveTickToCandles,
  evaluateWatchLevel,
  type WatchEvaluation,
} from '../xauusd/liveSync.ts';
import { el, formatNumber, statusColorClass, statusSymbol } from './dom.ts';
import { t } from '../i18n/index.ts';
import { renderBacktestView } from './analysisViews.ts';
import {
  renderSettingsView,
  renderSignalHistoryView,
} from './proViews.ts';
import {
  createNotification,
  loadNotifications,
  loadSettings,
  persistNotifications,
  saveSettings,
  type NotificationItem,
  type NovexiaSettings,
} from './settingsStore.ts';
import type {
  AnalysisProgressStep,
  BacktestReport,
  ChartOverlaysResponse,
  SignalHistoryStats,
  SignalTrackingStatus,
  TrackedSignalRecord,
  XauusdAnalysisResult,
} from '../xauusd/analysisTypes.ts';

type ActiveTab = 'terminal' | 'markets' | 'analysis' | 'quant' | 'wallet' | 'history' | 'calendar' | 'backtest' | 'providers' | 'settings' | 'journal';
type NewsFilter = 'all' | 'high' | 'usd_fed' | 'macro' | 'geopolitics';
type JournalFilter = 'all' | 'PRICE_FETCH' | 'CANDLE_VALIDATION' | 'SYMBOL_REJECTED' | 'CONNECTION_TEST' | 'PROVIDER_ERROR';

const ENV_SETUP_SNIPPET = `# Server-side .env variables (NEVER expose with VITE_ prefix)
XAUUSD_PROVIDER=auto
TWELVEDATA_API_KEY=your_twelve_data_key
GOLDAPI_API_KEY=your_goldapi_key
ALPHAVANTAGE_API_KEY=your_alpha_vantage_key

# Independent Economic News & Macro Data
FRED_API_KEY=your_fred_key
FINNHUB_API_KEY=your_finnhub_key
NEWSAPI_API_KEY=your_newsapi_key

# Optional Controls
XAUUSD_CACHE_TTL_MS=15000
XAUUSD_DELAYED_AFTER_SEC=120
XAUUSD_STALE_AFTER_SEC=600
XAUUSD_ENABLE_WS=false`;

export class NovexiaTerminalApp {
  private readonly root: HTMLElement;
  private activeTab: ActiveTab = 'terminal';
  private timeframe: Timeframe = 'M15';
  private newsFilter: NewsFilter = 'all';
  private journalFilter: JournalFilter = 'all';
  private loading = false;
  private testingConnection = false;
  private errorMessage: string | null = null;

  private statusData: ApiStatusResponse | null = null;
  private priceData: ApiPriceResponse | null = null;
  private candlesData: ApiCandlesResponse | null = null;
  private overlaysData: ChartOverlaysResponse | null = null;
  private newsData: ApiNewsResponse | null = null;
  private historyData: ApiHistoryResponse | null = null;
  private signalsHistoryData: { records: TrackedSignalRecord[]; stats: SignalHistoryStats } | null = null;
  private analysisData: XauusdAnalysisResult | null = null;
  private analysisSteps: AnalysisProgressStep[] = [];
  private analyzingStream = false;
  private includeAiOnRun = true;
  private stopStreamFn: (() => void) | null = null;
  private backtestData: BacktestReport | null = null;
  private backtestParams = { spread: 0.35, slippage: 0.1, commission: 0.05, latencyBars: 1 };
  private chartPrefs: ChartPreferences = loadChartPreferences();
  private chartSettingsOpen = false;
  private chartSettingsModalEl: HTMLElement | null = null;
  private watchEval: WatchEvaluation | null = null;
  private lastWatchNotifyKey = '';
  private lastTickReceivedUtc: string | null = null;
  private lastTickSourceUtc: string | null = null;
  private settings: NovexiaSettings = loadSettings();
  private notifications: NotificationItem[] = loadNotifications();
  private notifOpen = false;
  private connectionTest: ConnectionTestResult | null = null;
  private guardCheckResult: { httpStatus: number; rejected: boolean; message: string } | null = null;
  private hoveredCandle: OhlcCandle | null = null;
  private sseState: 'connecting' | 'connected' | 'disconnected' = 'connecting';

  private chartInstance: TradingViewXauusdChart | null = null;
  private marketsCtrl: MarketsViewController | null = null;
  private walletCtrl: NovexiaWalletViewController | null = null;
  private quantCtrl: QuantDashboardController | null = null;
  private readonly goldStore = new GoldMarketStore();
  private readonly cryptoStore = new CryptoMarketStore();
  private selectedAssetMode: AssetSelectorMode = 'GOLD';
  private selectedCryptoPair: BinancePairDto | null = null;
  private selectedCryptoSymbol = 'BTCUSDT';
  private selectedCryptoTf: BinanceTimeframe = 'M15';
  private cryptoCatalog: BinanceCatalogResponseDto | null = null;
  private assetSelectorWidget: AssetSelectorWidget | null = null;
  private cryptoPanelCtrl: CryptoSignalPanelController | null = null;
  private assistantWidget: TradingAssistantWidget | null = null;
  private clockTimer: number | null = null;
  private pollTimer: number | null = null;
  private signalCooldownUntilMs = 0;
  private signalCooldownTimer: number | null = null;
  private eventSource: EventSource | null = null;
  private contentHost!: HTMLElement;
  private utcClockEl!: HTMLElement;
  private dzClockEl!: HTMLElement;
  private headerStatusEl!: HTMLElement;
  private navButtons = new Map<ActiveTab, HTMLButtonElement>();
  private refreshBtn!: HTMLButtonElement;
  private notifBtn!: HTMLButtonElement;
  private notifPanel!: HTMLElement;
  private ohlcBarEl: HTMLElement | null = null;
  private livePriceKpiEl: HTMLElement | null = null;
  private liveTickMetaEl: HTMLElement | null = null;
  private chartLiveBadgeEl: HTMLElement | null = null;
  private copyStatusText = 'Copy .env template';

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async mount(): Promise<void> {
    this.timeframe = this.settings.primaryTimeframe;
    this.buildShell();
    this.startClock();
    this.connectStream();
    await this.refreshAll(false);
    this.pollTimer = window.setInterval(() => {
      void this.refreshMarketData(false);
    }, 30_000);

    // Mount floating 24/7 Trading-Only AI Assistant (7 languages, read-only snapshot)
    this.assistantWidget = new TradingAssistantWidget({
      getSnapshot: () => {
        const a = this.analysisData;
        const p = this.priceData?.quote?.price ?? a?.market_price ?? null;
        if (!a && p === null) return null;
        return {
          symbol: 'XAUUSD',
          timeframe: a?.timeframe ?? this.timeframe,
          price: p,
          direction: a?.direction,
          entryZone: a?.entry_zone ? `${a.entry_zone.low.toFixed(2)}-${a.entry_zone.high.toFixed(2)}` : null,
          stopLoss: a?.stop_loss ?? null,
          tp1: a?.take_profit_1 ?? null,
          tp2: a?.take_profit_2 ?? null,
          tp3: a?.take_profit_3 ?? null,
          riskReward: a?.risk_reward?.tp2 ?? null,
          confluenceScore: a?.confluence_score?.total ?? null,
          trendSummary: a?.trend_analysis?.dominant ?? null,
          newsRisk: a?.news_risk?.level ?? null,
          invalidation: a?.invalidation ?? null,
        };
      },
    });
    document.body.appendChild(this.assistantWidget.getElement());
  }

  dispose(): void {
    if (this.clockTimer !== null) clearInterval(this.clockTimer);
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    if (this.signalCooldownTimer !== null) {
      clearInterval(this.signalCooldownTimer);
      this.signalCooldownTimer = null;
    }
    this.stopStreamFn?.();
    this.eventSource?.close();
    this.goldStore.disconnect();
    this.chartInstance?.dispose();
    this.marketsCtrl?.dispose();
    this.marketsCtrl = null;
    this.walletCtrl?.dispose();
    this.walletCtrl = null;
    this.quantCtrl = null;
    this.assetSelectorWidget?.dispose();
    this.assetSelectorWidget = null;
    this.cryptoPanelCtrl?.dispose();
    this.cryptoPanelCtrl = null;
    this.assistantWidget?.dispose();
    this.assistantWidget = null;
    adMobService.setAnalysisInProgress(false);
  }

  private pushNotification(kind: NotificationItem['kind'], title: string, message: string): void {
    if (!this.settings.notificationsEnabled) return;
    const item = createNotification(kind, title, message);
    this.notifications = [item, ...this.notifications].slice(0, 40);
    persistNotifications(this.notifications);
    this.syncNotifBadge();
    this.renderNotifPanel();
  }

  private syncNotifBadge(): void {
    if (!this.notifBtn) return;
    const unread = this.notifications.filter((n) => !n.read).length;
    this.notifBtn.textContent = unread > 0 ? `${t('term.alerts')} (${unread})` : t('term.alerts');
    this.notifBtn.setAttribute('aria-label', `${t('term.notifTitle')} (${unread})`);
  }

  private renderNotifPanel(): void {
    if (!this.notifPanel) return;
    this.notifPanel.className = this.notifOpen
      ? 'fixed top-14 end-4 z-50 w-[340px] max-w-[calc(100vw-2rem)] max-h-[420px] overflow-y-auto bg-[#11161F] border border-white/[0.14] rounded-lg shadow-2xl p-3'
      : 'hidden';
    this.notifPanel.replaceChildren();
    if (!this.notifOpen) return;

    const head = el('div', 'flex items-center justify-between gap-2 pb-2 mb-2 border-b border-white/[0.08]');
    head.append(el('span', 'font-[Manrope] text-xs font-semibold text-[#E6E9EF]', t('term.notifTitle')));
    const hActions = el('div', 'flex items-center gap-2');
    const markBtn = el('button', 'text-[11px] text-[#F0D98A] hover:underline cursor-pointer', t('term.markAllRead'));
    markBtn.type = 'button';
    markBtn.addEventListener('click', () => {
      this.notifications = this.notifications.map((n) => ({ ...n, read: true }));
      persistNotifications(this.notifications);
      this.syncNotifBadge();
      this.renderNotifPanel();
    });
    const closeNotifBtn = el(
      'button',
      'w-6 h-6 flex items-center justify-center rounded-md text-[#98A2B3] hover:text-[#E6E9EF] hover:bg-white/[0.08] cursor-pointer text-base leading-none font-bold',
      '×',
    );
    closeNotifBtn.type = 'button';
    closeNotifBtn.setAttribute('aria-label', t('common.close'));
    closeNotifBtn.addEventListener('click', () => {
      this.notifOpen = false;
      this.renderNotifPanel();
    });
    hActions.append(markBtn, closeNotifBtn);
    head.appendChild(hActions);
    this.notifPanel.appendChild(head);

    if (this.notifications.length === 0) {
      this.notifPanel.appendChild(
        el('p', 'text-xs text-[#98A2B3] py-4 text-center', t('term.noNotifs')),
      );
      return;
    }

    for (const n of this.notifications.slice(0, 20)) {
      const item = el('div', `py-2 border-b border-white/[0.06] text-xs ${n.read ? 'opacity-70' : ''}`);
      item.append(
        el('div', 'flex items-center justify-between gap-2 font-semibold text-[#E6E9EF]', n.title),
        el('p', 'text-[#C9D1DF] mt-0.5 leading-snug', n.message),
        el('div', 'text-[10px] font-mono text-[#6E788A] mt-1', `${n.createdAtAlgiers} · ${n.disclaimer}`),
      );
      this.notifPanel.appendChild(item);
    }
  }

  private buildShell(): void {
    this.root.replaceChildren();
    const wrapper = el('div', 'min-h-screen flex flex-col bg-[#0B0E14] text-[#E6E9EF]');

    // Top Bar Contract: 3 clean zones (Brand wordmark — 5 single-line nav links — 1 primary CTA)
    const header = el(
      'header',
      'sticky top-0 z-30 h-14 bg-[#0B0E14]/95 border-b border-white/[0.08] px-4 md:px-6 flex items-center justify-between gap-4 md:gap-8',
    );

    const brand = el(
      'a',
      'font-[Manrope] text-lg font-bold tracking-[0.06em] text-[#E6E9EF] whitespace-nowrap shrink-0 hover:text-[#F0D98A] transition-colors',
      'CRYPTOSCAN IA SIGNAL TRADING',
    );
    brand.setAttribute('href', '#terminal');
    brand.addEventListener('click', (e) => {
      e.preventDefault();
      this.switchTab('terminal');
    });

    const nav = el('nav', 'hidden md:flex items-center gap-3 lg:gap-3.5 overflow-x-auto min-w-0');
    nav.setAttribute('aria-label', 'Primary');
    const tabs: Array<{ id: ActiveTab; label: string }> = [
      { id: 'terminal', label: t('term.dashboard') },
      { id: 'markets', label: 'Marchés' },
      { id: 'analysis', label: t('term.analysis') },
      { id: 'quant', label: 'Quant AI v2' },
      { id: 'wallet', label: 'Wallet' },
      { id: 'history', label: t('term.history') },
      { id: 'calendar', label: t('term.calendar') },
      { id: 'backtest', label: t('term.backtest') },
      { id: 'providers', label: t('term.providers') },
      { id: 'settings', label: t('term.settings') },
      { id: 'journal', label: t('term.journal') },
    ];
    for (const tab of tabs) {
      const btn = el(
        'button',
        'relative py-4 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#D4AF37]',
        tab.label,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => this.switchTab(tab.id));
      this.navButtons.set(tab.id, btn);
      nav.appendChild(btn);
    }

    const rightControls = el('div', 'flex items-center gap-2 shrink-0');
    this.notifBtn = el(
      'button',
      'px-2.5 py-2 text-xs font-medium text-[#C9D1DF] border border-white/[0.12] rounded-md hover:bg-white/[0.06] whitespace-nowrap cursor-pointer',
      t('term.alerts'),
    );
    this.notifBtn.type = 'button';
    this.notifBtn.addEventListener('click', () => {
      this.notifOpen = !this.notifOpen;
      this.renderNotifPanel();
    });

    this.refreshBtn = el(
      'button',
      'px-3.5 py-2 text-xs font-semibold bg-[#D4AF37] text-[#0B0E14] rounded-md hover:bg-[#E5C65C] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D4AF37]',
      t('term.refresh'),
    );
    this.refreshBtn.type = 'button';
    this.refreshBtn.addEventListener('click', () => {
      void this.refreshAll(true);
    });
    rightControls.append(this.notifBtn, this.refreshBtn);

    header.append(brand, nav, rightControls);
    this.notifPanel = el('aside', 'hidden');
    this.notifPanel.setAttribute('aria-label', 'Notifications panel');
    wrapper.appendChild(this.notifPanel);
    this.syncNotifBadge();

    // Compact mobile nav strip (single horizontal row)
    const mobileNav = el(
      'nav',
      'md:hidden flex items-center gap-4 px-4 h-10 overflow-x-auto border-b border-white/[0.08] bg-[#0F131B]',
    );
    mobileNav.setAttribute('aria-label', 'Mobile navigation');
    for (const tab of tabs) {
      const btn = el(
        'button',
        'text-xs font-medium whitespace-nowrap shrink-0 py-2 text-[#98A2B3] hover:text-[#E6E9EF] cursor-pointer',
        tab.label,
      );
      btn.type = 'button';
      btn.dataset.mobileTab = tab.id;
      btn.addEventListener('click', () => this.switchTab(tab.id));
      mobileNav.appendChild(btn);
    }

    // Instrument Workspace Toolbar (below <header>)
    const toolbar = el(
      'div',
      'bg-[#11161F] border-b border-white/[0.08] px-4 md:px-6 py-2.5 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs',
    );

    const instrumentMeta = el('div', 'flex flex-wrap items-center gap-x-2.5 gap-y-1');
    instrumentMeta.append(
      el('span', 'font-[Manrope] font-semibold text-sm text-[#F0D98A] tracking-wide', 'XAUUSD'),
      el('span', 'text-[#6E788A]', '·'),
      el('span', 'text-[#C9D1DF]', t('term.spotLabel')),
      el('span', 'text-[#6E788A] hidden sm:inline', '·'),
      el('span', 'text-[#98A2B3] w-full sm:w-auto', t('term.analysisOnly')),
    );

    const clockAndStatus = el('div', 'flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums');
    this.headerStatusEl = el('span', 'font-medium text-[#F59E0B] w-full sm:w-auto', '▲ CHECKING FEED…');
    this.utcClockEl = el('span', 'text-[#C9D1DF]', '— UTC');
    this.dzClockEl = el('span', 'text-[#98A2B3]', '— DZ (UTC+1)');
    clockAndStatus.append(
      this.headerStatusEl,
      el('span', 'text-[#6E788A] hidden sm:inline', '|'),
      this.utcClockEl,
      el('span', 'text-[#6E788A] hidden sm:inline', '·'),
      this.dzClockEl,
    );
    toolbar.append(instrumentMeta, clockAndStatus);

    this.contentHost = el('main', 'flex-1 px-4 md:px-6 py-4 max-w-[1600px] w-full mx-auto');

    // Dedicated native Android AdMob bottom container (strictly hidden & empty on web — zero fake ads)
    const adMobSlot = el('div', 'hidden w-full max-w-[1600px] mx-auto px-4 pb-3 flex justify-center');
    adMobSlot.setAttribute('data-admob-banner-slot', '1');
    if (adMobService.canShowRewarded()) {
      const rewardBtn = el(
        'button',
        'px-3 py-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A] text-[11px] font-semibold cursor-pointer',
        t('admob.rewardedCta'),
      );
      rewardBtn.type = 'button';
      rewardBtn.addEventListener('click', () => {
        void adMobService.showOptionalRewarded();
      });
      adMobSlot.appendChild(rewardBtn);
      adMobSlot.classList.remove('hidden');
    }

    wrapper.append(header, mobileNav, toolbar, this.contentHost, adMobSlot);
    this.root.appendChild(wrapper);
    this.syncNavStyles();
  }

  private syncNavStyles(): void {
    for (const [id, btn] of this.navButtons.entries()) {
      const active = id === this.activeTab;
      btn.setAttribute('aria-current', active ? 'page' : 'false');
      btn.className = active
        ? 'relative py-4 text-sm font-semibold text-[#E6E9EF] whitespace-nowrap shrink-0 cursor-pointer border-b-2 border-[#D4AF37] focus-visible:outline-2 focus-visible:outline-[#D4AF37]'
        : 'relative py-4 text-sm font-medium text-[#98A2B3] hover:text-[#E6E9EF] whitespace-nowrap shrink-0 cursor-pointer border-b-2 border-transparent focus-visible:outline-2 focus-visible:outline-[#D4AF37]';
    }
    const mobileButtons = this.root.querySelectorAll<HTMLButtonElement>('[data-mobile-tab]');
    mobileButtons.forEach((btn) => {
      const active = btn.dataset.mobileTab === this.activeTab;
      btn.className = active
        ? 'text-xs font-semibold whitespace-nowrap shrink-0 py-2 text-[#F0D98A] border-b-2 border-[#D4AF37] cursor-pointer'
        : 'text-xs font-medium whitespace-nowrap shrink-0 py-2 text-[#98A2B3] border-b-2 border-transparent cursor-pointer';
    });
  }

  private switchTab(tab: ActiveTab): void {
    this.activeTab = tab;
    this.notifOpen = false;
    this.renderNotifPanel();
    this.syncNavStyles();
    this.renderCurrentTab();
    if (tab === 'history') {
      void (async () => {
        try {
          this.signalsHistoryData = await xauusdApi.getSignalsHistory(50);
          if (this.activeTab === 'history') this.renderCurrentTab();
        } catch (err) {
          this.errorMessage = err instanceof Error ? err.message : 'Unable to load signal history.';
          if (this.activeTab === 'history') this.renderCurrentTab();
        }
      })();
    }
  }

  private startClock(): void {
    const update = () => {
      const dual = formatDualTimestamp(Date.now());
      this.utcClockEl.textContent = dual.utc;
      this.dzClockEl.textContent = dual.algiers;
    };
    update();
    this.clockTimer = window.setInterval(update, 1000);
  }

  private connectStream(): void {
    this.eventSource?.close();
    this.eventSource = null;

    this.goldStore.connect({
      onStateChange: (honestState) => {
        this.sseState =
          this.goldStore.sseState === 'connected'
            ? 'connected'
            : this.goldStore.sseState === 'connecting' || this.goldStore.sseState === 'reconnecting'
              ? 'connecting'
              : 'disconnected';
        this.syncGoldLiveIndicators(honestState);
      },
      onStatus: (data) => {
        if (data.lastTickSourceUtc) this.lastTickSourceUtc = data.lastTickSourceUtc;
        if (data.lastTickReceivedUtc) this.lastTickReceivedUtc = data.lastTickReceivedUtc;
        if (this.goldStore.statusData) {
          this.statusData = this.goldStore.statusData;
        } else if (this.statusData) {
          this.statusData = {
            ...this.statusData,
            ...(data.status ? { status: data.status } : {}),
            ...(data.wsState ? { wsState: data.wsState } : {}),
          };
          this.goldStore.statusData = this.statusData;
        }
        this.syncGoldLiveIndicators(this.goldStore.getDisplayState());
      },
      onTick: (quote) => {
        if (quote.symbol !== 'XAUUSD') return; // Strict GOLD-only guard
        this.lastTickSourceUtc = quote.timestampUtc ?? this.lastTickSourceUtc;
        this.lastTickReceivedUtc =
          quote.receivedAtUtc ?? quote.provenance?.fetchedAtUtc ?? this.lastTickReceivedUtc;
        const nextStatus = quote.status as ApiStatusResponse['status'];
        this.priceData = this.priceData
          ? { ...this.priceData, quote, status: nextStatus }
          : {
              instrument: 'XAUUSD',
              status: nextStatus,
              message: 'Live WebSocket quote.',
              quote,
              validation: {
                instrument: 'XAUUSD',
                timeframe: null,
                isValidForAnalysis: nextStatus === 'LIVE' || nextStatus === 'DATA DELAYED',
                status: nextStatus,
                checkedAtUtc: quote.timestampUtc,
                checkedAtAlgiers: quote.timestampAlgiers,
                totalCandles: 0,
                missingGapCount: 0,
                duplicateCount: 0,
                incoherentCount: 0,
                outlierCount: 0,
                missingFieldCount: 0,
                outOfOrderCount: 0,
                blockingReasons: [],
                checks: [],
              },
            };
        this.goldStore.priceData = this.priceData;
        if (this.statusData) {
          const isWsTick = quote?.provenance?.endpointType === 'websocket';
          this.statusData = {
            ...this.statusData,
            status: nextStatus,
            ...(isWsTick ? { wsState: 'connected' as const } : {}),
          };
          this.goldStore.statusData = this.statusData;
        }

        // In-place forming candle update (ZERO chart destruction / ZERO pan reset!)
        if (this.candlesData && this.candlesData.candles.length > 0) {
          const res = applyLiveTickToCandles(
            this.candlesData.candles,
            quote.price,
            quote.timestampMs,
            this.timeframe,
          );
          if (res) {
            this.candlesData = { ...this.candlesData, candles: res.candles, status: nextStatus };
            this.goldStore.candlesData = this.candlesData;
            if (this.activeTab === 'terminal') {
              this.chartInstance?.updateLatestCandle(res.updatedCandle, res.openedNewBar);
              this.renderOhlcSummary();
            }
          }
        }

        // Update live Gold price & honest badge in-place across Terminal AND Analysis views
        const honestState = this.goldStore.getDisplayState();
        this.syncGoldLiveIndicators(honestState, quote.price, quote.timestampUtc);

        // Real-time PATIENTER watch-level evaluation (never auto-executes BUY/SELL)
        if (this.analysisData?.direction === 'NO TRADE' && this.analysisData.wait_plan) {
          const prevState = this.watchEval?.state;
          const nextEval = evaluateWatchLevel(
            this.analysisData.wait_plan,
            quote.price,
            this.candlesData?.candles ?? [],
            this.timeframe,
          );
          this.watchEval = nextEval;
          const notifyKey = `${this.analysisData.snapshotId}:${nextEval.crossedDirection ?? ''}:${nextEval.state}`;
          if (nextEval.shouldNotifyReanalyze && this.lastWatchNotifyKey !== notifyKey) {
            this.lastWatchNotifyKey = notifyKey;
            this.pushNotification('TRIGGERED', 'Niveau surveillé clôturé — Réanalyse', nextEval.detail);
          }
          if (
            this.activeTab === 'analysis' &&
            this.selectedAssetMode === 'GOLD' &&
            !this.analyzingStream &&
            prevState !== nextEval.state
          ) {
            this.renderCurrentTab();
          }
        }
      },
      onHeartbeat: (data) => {
        this.sseState = 'connected';
        if (data.lastTickSourceUtc) this.lastTickSourceUtc = data.lastTickSourceUtc;
        if (data.lastTickReceivedUtc) this.lastTickReceivedUtc = data.lastTickReceivedUtc;
        if (data.status && this.statusData) {
          this.statusData = {
            ...this.statusData,
            status: data.status,
            ...(data.wsState ? { wsState: data.wsState } : {}),
            ...(this.statusData.wsDiagnostics
              ? {
                  wsDiagnostics: {
                    ...this.statusData.wsDiagnostics,
                    ...(data.wsState ? { state: data.wsState } : {}),
                    ...(typeof data.wsSubscribed === 'boolean' ? { subscribed: data.wsSubscribed } : {}),
                    ...(typeof data.wsTicksReceived === 'number' ? { ticksReceived: data.wsTicksReceived } : {}),
                    ...(data.wsLastError !== undefined ? { lastError: data.wsLastError } : {}),
                  },
                }
              : {}),
          };
          this.goldStore.statusData = this.statusData;
        }
        this.syncGoldLiveIndicators(this.goldStore.getDisplayState());
      },
    });
  }

  private syncGoldLiveIndicators(
    honestState: HonestLiveState,
    price?: number | null,
    sourceUtc?: string | null,
  ): void {
    const resolvedPrice =
      price !== undefined
        ? price
        : this.priceData?.quote?.price ?? this.candlesData?.candles.at(-1)?.close ?? null;
    this.updateHeaderStatus(honestState);

    if (this.livePriceKpiEl && resolvedPrice !== null) {
      this.livePriceKpiEl.textContent = `$${formatNumber(resolvedPrice, 2)}`;
    }
    if (this.liveTickMetaEl && sourceUtc) {
      this.liveTickMetaEl.textContent = `Tick ${this.shortUtc(sourceUtc)} · WS live`;
    }
    if (this.chartLiveBadgeEl) {
      const cls =
        honestState === 'LIVE'
          ? 'text-[#10B981]'
          : honestState === 'DATA DELAYED'
            ? 'text-[#F59E0B]'
            : honestState === 'RECONNECTING'
              ? 'text-[#38BDF8]'
              : 'text-[#EF4444]';
      const sym = honestState === 'LIVE' ? '●' : honestState === 'RECONNECTING' ? '◌' : '▲';
      this.chartLiveBadgeEl.className = `${cls} text-[11px] font-medium`;
      this.chartLiveBadgeEl.textContent = `${sym} ${honestState}`;
    }

    // Update Analysis -> GOLD hero badge & live price in-place (never touches Crypto!)
    if (this.activeTab === 'analysis') {
      this.assetSelectorWidget?.updateGoldPrice(resolvedPrice, honestState);
      if (this.selectedAssetMode === 'GOLD') {
        const dotEl = this.contentHost?.querySelector<HTMLElement>('[data-gold-live-dot]');
        const labelEl = this.contentHost?.querySelector<HTMLElement>('[data-gold-live-label]');
        const priceEl = this.contentHost?.querySelector<HTMLElement>('[data-gold-live-price]');
        if (dotEl) {
          const dotCls =
            honestState === 'LIVE'
              ? 'bg-[#10B981] animate-pulse'
              : honestState === 'DATA DELAYED'
                ? 'bg-[#F59E0B]'
                : honestState === 'RECONNECTING'
                  ? 'bg-[#38BDF8]'
                  : 'bg-[#EF4444]';
          dotEl.className = `w-2 h-2 rounded-full ${dotCls}`;
        }
        if (labelEl) {
          const wsTxt = (this.statusData?.wsState ?? 'inactive').toUpperCase();
          labelEl.textContent = `XAUUSD · ${honestState} · WS ${wsTxt}`;
        }
        if (priceEl && resolvedPrice !== null) {
          priceEl.textContent = `$${resolvedPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        }
      }
    }
  }

  private shortUtc(utc: string | null | undefined): string {
    if (!utc) return '—';
    const m = utc.match(/(\d{2}:\d{2}:\d{2})/);
    return m ? `${m[1]} UTC` : utc;
  }

  private getEffectiveFeedStatus(): ApiStatusResponse['status'] {
    if (
      this.statusData?.wsState === 'connected' &&
      this.statusData.wsDiagnostics?.subscribed !== false &&
      this.statusData.status === 'LIVE'
    ) {
      return 'LIVE';
    }
    return this.statusData?.status ?? this.priceData?.status ?? this.candlesData?.status ?? 'DATA FEED NOT CONFIGURED';
  }

  private updateHeaderStatus(status: string): void {
    const colorCls =
      status === 'LIVE'
        ? 'text-[#10B981]'
        : status === 'DATA DELAYED'
          ? 'text-[#F59E0B]'
          : status === 'RECONNECTING'
            ? 'text-[#38BDF8]'
            : statusColorClass(status);
    const sym = status === 'RECONNECTING' ? '◌' : statusSymbol(status);
    this.headerStatusEl.className = `font-medium ${colorCls}`;
    this.headerStatusEl.textContent = `${sym} XAUUSD: ${status}`;
  }

  private async refreshMarketData(forceRefresh: boolean): Promise<void> {
    try {
      const [status, price, candles] = await Promise.all([
        xauusdApi.getStatus(),
        xauusdApi.getPrice(forceRefresh),
        xauusdApi.getCandles(this.timeframe, 120, forceRefresh),
      ]);
      this.statusData = status;
      this.priceData = price;
      this.candlesData = candles;
      this.goldStore.statusData = status;
      this.goldStore.priceData = price;
      this.goldStore.candlesData = candles;
      this.goldStore.lastError = null;
      if (status.lastTickReceivedUtc) this.goldStore.lastTickReceivedUtc = status.lastTickReceivedUtc;
      if (status.lastTickSourceUtc) this.goldStore.lastTickSourceUtc = status.lastTickSourceUtc;
      if (status.status === 'LIVE' && status.wsState === 'connected') {
        this.goldStore.lastTickReceivedAtMs = Date.now();
      }
      if (candles.candles.length > 0) {
        saveLastValidCandles(
          this.timeframe,
          candles.candles,
          candles.provenance.sourceTimestampUtc ?? candles.provenance.fetchedAtUtc,
          candles.provenance.sourceTimestampAlgiers ?? candles.provenance.fetchedAtAlgiers,
        );
        try {
          this.overlaysData = await xauusdApi.getChartOverlays(this.timeframe, 120);
          this.goldStore.overlaysData = this.overlaysData;
        } catch {
          // Keep chart running even if overlays request is throttled
        }
      } else if (candles.status === 'ERROR') {
        this.pushNotification('DATA_ISSUE', 'Problème de flux XAUUSD', candles.message);
      }
      if (price.status === 'ERROR') {
        this.errorMessage = price.message;
        this.goldStore.lastError = price.message;
      } else if (candles.status === 'ERROR') {
        this.errorMessage = candles.message;
        this.goldStore.lastError = candles.message;
      } else {
        this.errorMessage = null;
      }
      this.syncGoldLiveIndicators(this.goldStore.getDisplayState());
      // CRITICAL ISOLATION: Never tear down or re-render Binance Crypto panel during 30s Gold polling!
      if (this.activeTab === 'analysis' && this.selectedAssetMode === 'CRYPTO') {
        return;
      }
      this.renderCurrentTab();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Impossible de joindre le backend CRYPTOSCAN IA SIGNAL TRADING.';
      const isAuthErr =
        (err instanceof Error && 'code' in err && (err as { code?: string }).code === 'AUTH_REQUIRED') ||
        /connexion requise|session a expiré|auth_required/i.test(msg);
      this.errorMessage = msg;
      this.goldStore.lastError = msg;
      this.pushNotification(
        'DATA_ISSUE',
        isAuthErr ? 'Connexion requise' : 'API backend indisponible',
        msg,
      );
      this.syncGoldLiveIndicators('CONNECTION ERROR');
      // Keep active Crypto panel alive even if Gold encounters an independent error!
      if (this.activeTab === 'analysis' && this.selectedAssetMode === 'CRYPTO') {
        return;
      }
      this.renderCurrentTab();
    }
  }

  private async refreshAll(forceRefresh: boolean): Promise<void> {
    this.loading = true;
    this.refreshBtn.disabled = true;
    this.refreshBtn.textContent = 'Refreshing…';
    try {
      const [status, price, candles, news, history] = await Promise.all([
        xauusdApi.getStatus(),
        xauusdApi.getPrice(forceRefresh),
        xauusdApi.getCandles(this.timeframe, 120, forceRefresh),
        xauusdApi.getNews(forceRefresh),
        xauusdApi.getHistory(80),
      ]);
      this.statusData = status;
      this.priceData = price;
      this.candlesData = candles;
      this.goldStore.statusData = status;
      this.goldStore.priceData = price;
      this.goldStore.candlesData = candles;
      this.goldStore.lastError = null;
      if (status.lastTickReceivedUtc) this.goldStore.lastTickReceivedUtc = status.lastTickReceivedUtc;
      if (status.lastTickSourceUtc) this.goldStore.lastTickSourceUtc = status.lastTickSourceUtc;
      if (status.status === 'LIVE' && status.wsState === 'connected') {
        this.goldStore.lastTickReceivedAtMs = Date.now();
      }
      this.newsData = news;
      this.historyData = history;

      if (candles.candles.length > 0) {
        saveLastValidCandles(
          this.timeframe,
          candles.candles,
          candles.provenance.sourceTimestampUtc ?? candles.provenance.fetchedAtUtc,
          candles.provenance.sourceTimestampAlgiers ?? candles.provenance.fetchedAtAlgiers,
        );
        try {
          this.overlaysData = await xauusdApi.getChartOverlays(this.timeframe, 120);
          this.goldStore.overlaysData = this.overlaysData;
        } catch {
          this.overlaysData = null;
        }
      }
      if (news.calendar.some((e) => e.impact === 'HIGH')) {
        this.pushNotification(
          'NEWS_ALERT',
          'Événement macro à fort impact',
          'Une annonce économique importante figure au calendrier XAUUSD. Consultez l’onglet Calendar.',
        );
      }
      if (this.activeTab === 'analysis') {
        this.analysisData = await xauusdApi.getAnalysis(this.timeframe, false);
        this.goldStore.analysisData = this.analysisData;
      } else if (this.activeTab === 'history') {
        this.signalsHistoryData = await xauusdApi.getSignalsHistory(50);
      } else if (this.activeTab === 'backtest') {
        this.backtestData = await xauusdApi.getBacktest(this.timeframe, this.backtestParams);
      }
      this.errorMessage = null;
      this.syncGoldLiveIndicators(this.goldStore.getDisplayState());
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : 'Backend API unreachable.';
      this.goldStore.lastError = this.errorMessage;
      this.syncGoldLiveIndicators('CONNECTION ERROR');
    } finally {
      this.loading = false;
      this.refreshBtn.disabled = false;
      this.refreshBtn.textContent = t('term.refresh');
      if (!(this.activeTab === 'analysis' && this.selectedAssetMode === 'CRYPTO')) {
        this.renderCurrentTab();
      }
    }
  }

  private async changeTimeframe(tf: Timeframe): Promise<void> {
    this.timeframe = tf;
    this.hoveredCandle = null;
    if (this.analysisData && this.analysisData.timeframe !== tf) {
      this.analysisData = null;
      this.watchEval = null;
    }
    try {
      const candles = await xauusdApi.getCandles(tf, 120, false);
      this.candlesData = candles;
      if (candles.candles.length > 0) {
        saveLastValidCandles(
          tf,
          candles.candles,
          candles.provenance.sourceTimestampUtc ?? candles.provenance.fetchedAtUtc,
          candles.provenance.sourceTimestampAlgiers ?? candles.provenance.fetchedAtAlgiers,
        );
        try {
          this.overlaysData = await xauusdApi.getChartOverlays(tf, 120);
        } catch {
          this.overlaysData = null;
        }
      } else {
        this.overlaysData = null;
      }
      if (this.activeTab === 'analysis') {
        this.analysisData = await xauusdApi.getAnalysis(tf, false);
      } else if (this.activeTab === 'backtest') {
        this.backtestData = await xauusdApi.getBacktest(tf, this.backtestParams);
      }
      this.historyData = await xauusdApi.getHistory(80);
      this.updateHeaderStatus(this.getEffectiveFeedStatus());
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : 'Failed to load timeframe candles.';
    }
    this.renderCurrentTab();
  }

  private getSignalCooldownSec(): number {
    return Math.max(0, Math.ceil((this.signalCooldownUntilMs - Date.now()) / 1000));
  }

  private startSignalCooldown(seconds = 10): void {
    this.signalCooldownUntilMs = Date.now() + seconds * 1000;
    if (this.signalCooldownTimer !== null) clearInterval(this.signalCooldownTimer);
    const syncButtons = () => {
      const left = this.getSignalCooldownSec();
      const btns = this.contentHost?.querySelectorAll<HTMLButtonElement>('[data-generate-btn]');
      btns?.forEach((btn) => {
        if (this.analyzingStream) return;
        const kind = btn.getAttribute('data-generate-btn');
        if (left > 0) {
          btn.disabled = true;
          btn.textContent = `PATIENTEZ ${left}s…`;
        } else {
          btn.disabled = this.getEffectiveFeedStatus() === 'DATA FEED NOT CONFIGURED';
          btn.textContent = kind === 'wait' ? 'RÉANALYSER MAINTENANT' : 'GÉNÉRER UN SIGNAL';
        }
      });
      if (left <= 0 && this.signalCooldownTimer !== null) {
        clearInterval(this.signalCooldownTimer);
        this.signalCooldownTimer = null;
        if (this.activeTab === 'analysis') this.renderCurrentTab();
      }
    };
    this.signalCooldownTimer = window.setInterval(syncButtons, 1_000);
  }

  private startDeepAnalysisStream(): void {
    if (this.analyzingStream) return;
    const waitLeft = this.getSignalCooldownSec();
    if (waitLeft > 0) {
      this.pushNotification('DATA_ISSUE', 'Patientez avant un nouveau signal', `Veuillez attendre encore ${waitLeft}s.`);
      return;
    }
    this.stopStreamFn?.();
    this.analyzingStream = true;
    this.chartInstance?.setAnalyzing(true);
    adMobService.setAnalysisInProgress(true);
    this.analysisSteps = FIFTEEN_ANALYSIS_STEPS.map((s, idx) => ({
      ...s,
      status: idx === 0 ? 'running' : 'pending',
      detail: idx === 0 ? 'Connexion au pipeline SSE temps réel…' : 'En attente.',
    }));
    this.renderCurrentTab();

    this.stopStreamFn = xauusdApi.streamAnalysis(
      {
        timeframe: this.timeframe,
        includeAi: this.includeAiOnRun,
        minConfluence: this.settings.minConfluence,
        minRiskReward: this.settings.minRiskReward,
        newsBlackoutMin: this.settings.newsFilterEnabled ? this.settings.newsBlackoutMinutes : 0,
      },
      {
        onStep: (step) => {
          const idx = this.analysisSteps.findIndex((s) => s.step === step.step);
          if (idx >= 0) this.analysisSteps[idx] = step;
          if (this.activeTab === 'analysis') this.renderCurrentTab();
        },
        onResult: (result) => {
          this.analyzingStream = false;
          this.chartInstance?.setAnalyzing(false);
          adMobService.setAnalysisInProgress(false);
          this.startSignalCooldown(10);
          this.analysisData = result;
          this.watchEval =
            result.direction === 'NO TRADE' && result.wait_plan
              ? evaluateWatchLevel(
                  result.wait_plan,
                  this.priceData?.quote?.price ?? result.market_price,
                  this.candlesData?.candles ?? [],
                  this.timeframe,
                )
              : null;
          if (result.direction === 'BUY') {
            this.pushNotification('NEW_BUY', 'BUY — Signal haussier XAUUSD', `Zone ${result.entry_zone?.low}–${result.entry_zone?.high} · Confluence ${result.confluence_score.total}/100`);
          } else if (result.direction === 'SELL') {
            this.pushNotification('NEW_SELL', 'SELL — Signal baissier XAUUSD', `Zone ${result.entry_zone?.low}–${result.entry_zone?.high} · Confluence ${result.confluence_score.total}/100`);
          } else if (result.data_status === 'ERROR' || result.data_status === 'DATA FEED NOT CONFIGURED') {
            this.pushNotification('DATA_ISSUE', 'Analyse bloquée — Données non valides', `${result.data_status} · PATIENTER.`);
          } else {
            this.pushNotification('CANCELLED', 'PATIENTER — Aucune entrée validée', result.wait_plan?.waitReason ?? result.contradictions[0] ?? 'Confluence insuffisante.');
          }
          window.dispatchEvent(new CustomEvent('novexia:quota-changed'));
          if (this.activeTab === 'analysis') this.renderCurrentTab();
          else if (this.activeTab === 'terminal') {
            this.chartInstance?.setSignalOverlay({
              analysis: result,
              expired: this.isSignalExpired(result),
            });
          }
        },
        onError: (msg) => {
          this.analyzingStream = false;
          this.chartInstance?.setAnalyzing(false);
          adMobService.setAnalysisInProgress(false);
          this.startSignalCooldown(10);
          this.errorMessage = msg;
          this.pushNotification('DATA_ISSUE', 'Erreur du pipeline d’analyse', msg);
          window.dispatchEvent(new CustomEvent('novexia:quota-changed'));
          this.renderCurrentTab();
        },
      },
    );
  }

  private isSignalExpired(analysis: XauusdAnalysisResult | null): boolean {
    if (!analysis) return false;
    if (analysis.data_status === 'STALE' || analysis.data_status === 'ERROR') return true;
    const raw = analysis.market_timestamp;
    if (!raw) return false;
    // Parse DD/MM/YYYY HH:MM:SS UTC format produced by formatDualTimestamp
    const m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})/);
    if (!m) return false;
    const parsedMs = Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +m[6]);
    return Date.now() - parsedMs > 90 * 60_000;
  }

  private openChartSettingsModal(): void {
    this.closeChartSettingsModal();
    this.chartSettingsOpen = true;
    const modal = renderChartSettingsModal({
      prefs: this.chartPrefs,
      onApply: (next) => {
        this.chartPrefs = next;
        saveChartPreferences(next);
        this.chartInstance?.applyPreferences(next);
        if (this.activeTab === 'terminal') this.renderCurrentTab();
      },
      onClose: () => this.closeChartSettingsModal(),
    });
    this.chartSettingsModalEl = modal;
    document.body.appendChild(modal);
  }

  private closeChartSettingsModal(): void {
    this.chartSettingsOpen = false;
    this.chartSettingsModalEl?.remove();
    this.chartSettingsModalEl = null;
  }

  private renderCurrentTab(): void {
    this.chartInstance?.dispose();
    this.chartInstance = null;
    if (this.activeTab !== 'markets' && this.marketsCtrl) {
      this.marketsCtrl.dispose();
      this.marketsCtrl = null;
    }
    if (this.activeTab !== 'wallet' && this.walletCtrl) {
      this.walletCtrl.dispose();
      this.walletCtrl = null;
    }
    if (this.activeTab !== 'quant') {
      this.quantCtrl = null;
    }
    if (this.activeTab !== 'analysis') {
      this.assetSelectorWidget?.dispose();
      this.assetSelectorWidget = null;
      this.cryptoPanelCtrl?.dispose();
      this.cryptoPanelCtrl = null;
    }
    this.ohlcBarEl = null;
    this.livePriceKpiEl = null;
    this.liveTickMetaEl = null;
    this.chartLiveBadgeEl = null;

    this.contentHost.replaceChildren();

    if (this.errorMessage && this.activeTab !== 'markets') {
      const errBanner = el(
        'div',
        'relative mb-4 px-4 py-3 pr-11 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/35 text-sm text-[#FCA5A5] flex flex-wrap items-center justify-between gap-3',
      );
      errBanner.append(
        el('span', 'leading-snug', `Alerte API : ${this.errorMessage}`),
        el('span', 'text-xs font-mono text-[#FCA5A5]/80', 'Aucun prix inventé'),
      );
      const closeErrBtn = el(
        'button',
        'absolute top-2 right-2 w-7 h-7 flex items-center justify-center rounded-md text-[#FCA5A5] hover:text-white hover:bg-[#EF4444]/25 transition cursor-pointer text-lg leading-none font-bold',
        '×',
      );
      closeErrBtn.type = 'button';
      closeErrBtn.setAttribute('aria-label', 'Fermer l’alerte');
      closeErrBtn.addEventListener('click', () => {
        this.errorMessage = null;
        errBanner.remove();
      });
      errBanner.appendChild(closeErrBtn);
      this.contentHost.appendChild(errBanner);
    }

    switch (this.activeTab) {
      case 'terminal':
        this.renderTerminalTab();
        break;
      case 'markets': {
        this.marketsCtrl?.dispose();
        const ctrl = new MarketsViewController();
        this.marketsCtrl = ctrl;
        void ctrl.mount(this.contentHost);
        break;
      }
      case 'wallet': {
        this.walletCtrl?.dispose();
        const ctrl = new NovexiaWalletViewController();
        this.walletCtrl = ctrl;
        void ctrl.mount(this.contentHost);
        break;
      }
      case 'analysis': {
        this.assetSelectorWidget?.dispose();
        this.cryptoPanelCtrl?.dispose();
        this.cryptoPanelCtrl = null;

        const genHost = el('div', 'w-full');
        const renderGoldGenerator = () => {
          this.cryptoPanelCtrl?.dispose();
          this.cryptoPanelCtrl = null;
          genHost.replaceChildren(
            renderSignalGeneratorView({
              timeframe: this.timeframe,
              feedStatus: this.getEffectiveFeedStatus(),
              livePrice: this.priceData?.quote?.price ?? this.candlesData?.candles.at(-1)?.close ?? null,
              lastTickSourceUtc: this.lastTickSourceUtc ?? this.statusData?.lastTickSourceUtc ?? null,
              lastTickReceivedUtc: this.lastTickReceivedUtc ?? this.statusData?.lastTickReceivedUtc ?? null,
              wsState: this.statusData?.wsState ?? 'inactive',
              wsLastError: this.statusData?.wsDiagnostics?.lastError ?? null,
              quotaCooldownSec: this.statusData?.quota?.retryAfterSec ?? 0,
              quotaUsed: this.statusData?.quota?.creditsUsedInWindow,
              quotaMax: this.statusData?.quota?.maxCreditsPerMinute,
              candlesCount: this.candlesData?.candles.length ?? 0,
              dataDiagnosticMessage:
                this.errorMessage ??
                (this.candlesData?.status === 'ERROR' ? this.candlesData.message : null) ??
                (this.priceData?.status === 'ERROR' ? this.priceData.message : null),
              cooldownSec: this.getSignalCooldownSec(),
              analyzing: this.analyzingStream,
              steps: this.analysisSteps,
              analysis: this.analysisData,
              watchEval: this.watchEval,
              includeAi: this.includeAiOnRun,
              signalExpired: this.isSignalExpired(this.analysisData),
              onToggleAi: (checked) => {
                this.includeAiOnRun = checked;
              },
              onGenerate: () => this.startDeepAnalysisStream(),
              onRetry: () => {
                void this.refreshMarketData(false);
              },
              onOpenChart: () => this.switchTab('terminal'),
              onChangeTimeframe: (tf) => {
                void this.changeTimeframe(tf);
              },
            }),
          );
        };

        const mountCryptoGenerator = (pair: BinancePairDto) => {
          this.selectedCryptoPair = pair;
          this.selectedCryptoSymbol = pair.symbol;
          this.cryptoStore.selectedPair = pair;
          this.cryptoStore.selectedSymbol = pair.symbol;
          if (!this.cryptoPanelCtrl) {
            const ctrl = new CryptoSignalPanelController(this.cryptoStore);
            this.cryptoPanelCtrl = ctrl;
            void ctrl.mount(genHost, pair, this.selectedCryptoTf);
          } else {
            void this.cryptoPanelCtrl.setPair(pair);
          }
        };

        const selector = new AssetSelectorWidget({
          mode: this.selectedAssetMode,
          selectedCryptoSymbol: this.selectedCryptoSymbol,
          selectedCryptoTf: this.selectedCryptoTf,
          selectedGoldTf: this.timeframe,
          goldPrice: this.priceData?.quote?.price ?? this.candlesData?.candles.at(-1)?.close ?? null,
          goldFeedLabel: this.getEffectiveFeedStatus(),
          cachedCatalog: this.cryptoCatalog,
          onCatalogLoaded: (cat) => {
            this.cryptoCatalog = cat;
          },
          onSelectGold: () => {
            this.selectedAssetMode = 'GOLD';
            renderGoldGenerator();
          },
          onSelectCrypto: (pair) => {
            this.selectedAssetMode = 'CRYPTO';
            mountCryptoGenerator(pair);
          },
          onChangeCryptoTimeframe: (tf) => {
            this.selectedCryptoTf = tf;
            if (this.cryptoPanelCtrl) {
              void this.cryptoPanelCtrl.setTimeframe(tf);
            }
          },
          onChangeGoldTimeframe: (tf) => {
            void this.changeTimeframe(tf);
          },
        });
        this.assetSelectorWidget = selector;

        this.contentHost.appendChild(selector.getElement());
        this.contentHost.appendChild(genHost);

        if (this.selectedAssetMode === 'CRYPTO' && this.selectedCryptoPair) {
          mountCryptoGenerator(this.selectedCryptoPair);
        } else {
          renderGoldGenerator();
        }
        break;
      }
      case 'history':
        renderSignalHistoryView(this.contentHost, this.signalsHistoryData, (snapshotId, nextStatus: SignalTrackingStatus) => {
          void (async () => {
            try {
              await xauusdApi.updateSignalStatus(snapshotId, nextStatus);
              this.signalsHistoryData = await xauusdApi.getSignalsHistory(50);
              if (nextStatus === 'DECLENCHE') {
                this.pushNotification('TRIGGERED', 'Entrée déclenchée (suivi manuel)', `Snapshot ${snapshotId.slice(0, 8)} marqué Déclenché.`);
              } else if (nextStatus === 'ANNULE' || nextStatus === 'EXPIRE') {
                this.pushNotification('INVALIDATION', `Scénario ${nextStatus}`, `Snapshot ${snapshotId.slice(0, 8)} mis à jour.`);
              }
              this.renderCurrentTab();
            } catch (err) {
              this.errorMessage = err instanceof Error ? err.message : 'Failed to update signal status.';
              this.renderCurrentTab();
            }
          })();
        });
        break;
      case 'quant': {
        this.quantCtrl = new QuantDashboardController(this.contentHost);
        void this.quantCtrl.load();
        break;
      }
      case 'backtest':
        renderBacktestView(this.contentHost, this.backtestData, this.backtestParams, (next) => {
          this.backtestParams = next;
          void (async () => {
            this.backtestData = await xauusdApi.getBacktest(this.timeframe, next);
            this.renderCurrentTab();
          })();
        });
        break;
      case 'calendar':
        this.renderCalendarTab();
        break;
      case 'providers':
        this.renderProvidersTab();
        break;
      case 'settings':
        renderSettingsView(this.contentHost, this.settings, (next) => {
          this.settings = next;
          saveSettings(next);
          if (next.primaryTimeframe !== this.timeframe) {
            void this.changeTimeframe(next.primaryTimeframe);
          } else {
            this.renderCurrentTab();
          }
        });
        break;
      case 'journal':
        this.renderJournalTab();
        break;
    }
  }

  private renderOhlcSummary(): void {
    if (!this.ohlcBarEl) return;
    const candles = this.candlesData?.candles ?? [];
    const target = this.hoveredCandle ?? (candles.length > 0 ? candles[candles.length - 1] : null);
    this.ohlcBarEl.replaceChildren();

    if (!target) {
      this.ohlcBarEl.append(
        el('span', 'text-[#6E788A]', 'O —'),
        el('span', 'text-[#6E788A]', 'H —'),
        el('span', 'text-[#6E788A]', 'L —'),
        el('span', 'text-[#6E788A]', 'C —'),
        el('span', 'text-[#6E788A]', 'Vol —'),
      );
      return;
    }
    const bull = target.close >= target.open;
    const color = bull ? 'text-[#10B981]' : 'text-[#EF4444]';
    this.ohlcBarEl.append(
      el('span', 'text-[#98A2B3]', `O ${target.open.toFixed(2)}`),
      el('span', 'text-[#98A2B3]', `H ${target.high.toFixed(2)}`),
      el('span', 'text-[#98A2B3]', `L ${target.low.toFixed(2)}`),
      el('span', color, `C ${target.close.toFixed(2)}`),
      el('span', 'text-[#98A2B3]', `Vol ${target.volume !== null ? target.volume.toFixed(0) : '—'}`),
    );
  }

  private renderTerminalTab(): void {
    const liveStatus = this.getEffectiveFeedStatus();
    const quote = this.priceData?.quote ?? null;
    const validation = this.candlesData?.validation;
    const signalExpired = this.isSignalExpired(this.analysisData);

    const layout = el('div', 'grid grid-cols-1 xl:grid-cols-[1fr_340px] gap-4 items-start');

    // LEFT COLUMN: TradingView Lightweight Charts v5 Frame + Quote KPI Strip
    const leftCol = el('div', 'flex flex-col gap-4 min-w-0');

    const chartCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-xl overflow-hidden');
    chartCard.setAttribute('aria-label', 'XAUUSD TradingView Live Chart');

    // Chart Controls Bar
    const controls = el(
      'div',
      'px-3 sm:px-4 py-2.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-2',
    );

    const tfGroup = el('div', 'flex items-center gap-1 overflow-x-auto');
    tfGroup.setAttribute('role', 'group');
    tfGroup.setAttribute('aria-label', 'Chart timeframe');
    for (const tf of TIMEFRAMES) {
      const active = tf === this.timeframe;
      const btn = el(
        'button',
        active
          ? 'px-2.5 py-1.5 text-xs font-mono font-semibold text-[#0B0E14] bg-[#D4AF37] rounded cursor-pointer whitespace-nowrap shrink-0'
          : 'px-2.5 py-1.5 text-xs font-mono font-medium text-[#98A2B3] hover:text-[#E6E9EF] hover:bg-white/[0.05] rounded cursor-pointer whitespace-nowrap shrink-0',
        tf,
      );
      btn.type = 'button';
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.addEventListener('click', () => {
        void this.changeTimeframe(tf);
      });
      tfGroup.appendChild(btn);
    }

    const modeGroup = el('div', 'flex flex-wrap items-center gap-1.5');
    const styleDefs: Array<{ id: TvChartStyle; label: string }> = [
      { id: 'candles', label: 'Candles' },
      { id: 'ohlc', label: 'OHLC' },
      { id: 'line', label: 'Line' },
      { id: 'area', label: 'Area' },
    ];
    for (const st of styleDefs) {
      const active = st.id === this.chartPrefs.style;
      const btn = el(
        'button',
        active
          ? 'px-2 py-1 text-[11px] font-medium text-[#F0D98A] border border-[#D4AF37]/50 bg-[#D4AF37]/10 rounded cursor-pointer whitespace-nowrap'
          : 'px-2 py-1 text-[11px] font-medium text-[#98A2B3] border border-white/[0.08] hover:text-[#E6E9EF] rounded cursor-pointer whitespace-nowrap',
        st.label,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.chartPrefs = { ...this.chartPrefs, style: st.id };
        saveChartPreferences(this.chartPrefs);
        this.chartInstance?.applyPreferences(this.chartPrefs);
        this.renderCurrentTab();
      });
      modeGroup.appendChild(btn);
    }

    const liveCandles = this.candlesData?.candles ?? [];
    const cachedFallback = liveCandles.length === 0 ? loadLastValidCandles(this.timeframe) : null;
    const candles = liveCandles.length > 0 ? liveCandles : cachedFallback?.candles ?? [];
    const cachedBanner =
      liveCandles.length === 0 && cachedFallback
        ? `DERNIER HISTORIQUE VALIDE — ${cachedFallback.savedAtAlgiers} (NON EN DIRECT)`
        : null;

    const zIn = el('button', 'px-2 py-1 text-xs font-mono text-[#98A2B3] border border-white/[0.08] rounded hover:text-[#E6E9EF] cursor-pointer', '+');
    zIn.type = 'button';
    zIn.title = 'Zoom +';
    zIn.addEventListener('click', () => this.chartInstance?.zoomIn());

    const zOut = el('button', 'px-2 py-1 text-xs font-mono text-[#98A2B3] border border-white/[0.08] rounded hover:text-[#E6E9EF] cursor-pointer', '−');
    zOut.type = 'button';
    zOut.title = 'Zoom −';
    zOut.addEventListener('click', () => this.chartInstance?.zoomOut());

    const resetBtn = el('button', 'px-2 py-1 text-[11px] font-medium text-[#98A2B3] hover:text-[#E6E9EF] border border-white/[0.08] rounded cursor-pointer whitespace-nowrap', 'Reset');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => this.chartInstance?.resetView());

    const liveScrollBtn = el('button', 'px-2 py-1 text-[11px] font-medium text-[#98A2B3] hover:text-[#F0D98A] border border-white/[0.08] rounded cursor-pointer whitespace-nowrap', 'Auto');
    liveScrollBtn.type = 'button';
    liveScrollBtn.title = 'Aller à la bougie en cours';
    liveScrollBtn.addEventListener('click', () => this.chartInstance?.scrollToLatest());

    const fsBtn = el('button', 'px-2 py-1 text-[11px] font-medium text-[#98A2B3] hover:text-[#E6E9EF] border border-white/[0.08] rounded cursor-pointer whitespace-nowrap', 'Plein écran');
    fsBtn.type = 'button';
    fsBtn.addEventListener('click', () => {
      if (document.fullscreenElement) {
        void document.exitFullscreen?.();
      } else {
        void chartCard.requestFullscreen?.().catch(() => {});
      }
    });

    const gearBtn = el(
      'button',
      'px-2.5 py-1 text-[11px] font-semibold text-[#F0D98A] border border-[#D4AF37]/40 bg-[#D4AF37]/10 hover:bg-[#D4AF37]/20 rounded cursor-pointer whitespace-nowrap',
      '⚙ Réglages',
    );
    gearBtn.type = 'button';
    gearBtn.addEventListener('click', () => this.openChartSettingsModal());

    modeGroup.append(zIn, zOut, resetBtn, liveScrollBtn, fsBtn, gearBtn);
    controls.append(tfGroup, modeGroup);

    // Quick Indicator & Overlay Toggle Strip (synchronized with ChartPreferences)
    const toggleRow = el(
      'div',
      'px-3 py-2 border-b border-white/[0.06] flex items-center gap-1.5 overflow-x-auto bg-[#0C1017]',
    );
    const addIndChip = (label: string, on: boolean, onToggle: () => void) => {
      const b = el(
        'button',
        on
          ? 'px-2 py-0.5 text-[10px] font-mono font-semibold text-[#0B0E14] bg-[#D4AF37] rounded cursor-pointer whitespace-nowrap shrink-0'
          : 'px-2 py-0.5 text-[10px] font-mono text-[#98A2B3] border border-white/[0.08] hover:text-[#E6E9EF] rounded cursor-pointer whitespace-nowrap shrink-0',
        label,
      );
      b.type = 'button';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.addEventListener('click', () => {
        onToggle();
        saveChartPreferences(this.chartPrefs);
        this.chartInstance?.applyPreferences(this.chartPrefs);
        this.renderCurrentTab();
      });
      toggleRow.appendChild(b);
    };

    const ind = this.chartPrefs.indicators;
    const disp = this.chartPrefs.display;
    addIndChip('EMA', ind.ema, () => { ind.ema = !ind.ema; });
    addIndChip('SMA', ind.sma, () => { ind.sma = !ind.sma; });
    addIndChip('BB', ind.bb, () => { ind.bb = !ind.bb; });
    addIndChip('VWAP', ind.vwap, () => { ind.vwap = !ind.vwap; });
    addIndChip('Ichimoku', ind.ichimoku, () => { ind.ichimoku = !ind.ichimoku; });
    addIndChip('RSI', ind.rsi, () => { ind.rsi = !ind.rsi; });
    addIndChip('MACD', ind.macd, () => { ind.macd = !ind.macd; });
    addIndChip('Stoch', ind.stochastic, () => { ind.stochastic = !ind.stochastic; });
    addIndChip('ADX', ind.adx, () => { ind.adx = !ind.adx; });
    addIndChip('ATR', ind.atr, () => { ind.atr = !ind.atr; });
    addIndChip('Vol', ind.volume, () => { ind.volume = !ind.volume; });
    addIndChip('S/R', disp.supportsResistances, () => { disp.supportsResistances = !disp.supportsResistances; });
    addIndChip('OB', disp.orderBlocks, () => { disp.orderBlocks = !disp.orderBlocks; });
    addIndChip('FVG', disp.fvg, () => { disp.fvg = !disp.fvg; });
    addIndChip('Fib', disp.fibonacci, () => { disp.fibonacci = !disp.fibonacci; });
    addIndChip('Liq.', disp.liquidity, () => { disp.liquidity = !disp.liquidity; });
    addIndChip(t('chart.aiVisuals'), disp.aiVisuals, () => { disp.aiVisuals = !disp.aiVisuals; });

    // OHLC Live Readout Strip + Signal Active/Expired Badge
    const ohlcRow = el(
      'div',
      'px-4 py-2 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums bg-[#0E131B]',
    );
    this.ohlcBarEl = el('div', 'flex flex-wrap items-center gap-3');
    this.renderOhlcSummary();

    const rightHints = el('div', 'flex flex-wrap items-center gap-2');
    const matchedAnalysis =
      this.analysisData && this.analysisData.timeframe === this.timeframe ? this.analysisData : null;
    if (matchedAnalysis) {
      const d = matchedAnalysis.direction;
      const sigTxt = matchedAnalysis.is_countertrend && matchedAnalysis.countertrend_label
        ? `${d} (CT)`
        : d === 'BUY'
          ? `BUY ${signalExpired ? 'EXPIRÉ' : 'ACTIF'}`
          : d === 'SELL'
            ? `SELL ${signalExpired ? 'EXPIRÉ' : 'ACTIF'}`
            : `WAIT ${signalExpired ? '(EXPIRÉ)' : '(VEILLE)'}`;
      const sigCls = signalExpired
        ? 'text-[#98A2B3] border-white/[0.12] bg-white/[0.04]'
        : matchedAnalysis.is_countertrend
          ? 'text-[#FCD34D] border-[#F59E0B]/50 bg-[#F59E0B]/15'
          : d === 'BUY'
            ? 'text-[#34D399] border-[#10B981]/40 bg-[#10B981]/10'
            : d === 'SELL'
              ? 'text-[#F87171] border-[#EF4444]/40 bg-[#EF4444]/10'
              : 'text-[#FCD34D] border-[#F59E0B]/40 bg-[#F59E0B]/10';
      rightHints.appendChild(el('span', `px-2 py-0.5 rounded border text-[10px] font-semibold ${sigCls}`, sigTxt));
    }
    this.chartLiveBadgeEl = el(
      'span',
      `${cachedBanner ? 'text-[#F59E0B]' : statusColorClass(liveStatus)} text-[11px] font-medium`,
      cachedBanner
        ? '▲ CACHE HORS LIGNE'
        : `${statusSymbol(liveStatus)} ${liveStatus === 'LIVE' ? 'LIVE' : liveStatus === 'DATA DELAYED' ? 'DELAYED' : 'DISCONNECTED'}`,
    );
    rightHints.appendChild(this.chartLiveBadgeEl);
    ohlcRow.append(this.ohlcBarEl, rightHints);

    // Lightweight Charts Host Container
    const chartHost = el(
      'div',
      `relative w-full overflow-hidden ${this.chartPrefs.options.compactMode ? 'h-[390px]' : 'h-[500px]'}`,
    );
    chartHost.style.backgroundColor = this.chartPrefs.colors.background;
    chartHost.setAttribute('data-testid', 'xauusd-chart-canvas');

    if (candles.length === 0) {
      const overlay = el(
        'div',
        'absolute inset-0 z-20 flex flex-col items-center justify-center p-6 text-center pointer-events-none',
      );
      const card = el(
        'div',
        'max-w-md bg-[#11161F]/95 border border-white/[0.1] rounded-lg px-6 py-5 pointer-events-auto',
      );
      card.append(
        el(
          'p',
          `text-xs font-mono font-semibold tracking-wider mb-2 ${statusColorClass(liveStatus)}`,
          liveStatus,
        ),
        el('h2', 'font-[Manrope] text-lg font-semibold text-[#E6E9EF] mb-2', 'Live XAUUSD feed required'),
        el(
          'p',
          'text-sm text-[#98A2B3] leading-relaxed mb-4',
          this.candlesData?.message ?? 'No authorized market data provider is configured on the server.',
        ),
      );
      const setupBtn = el(
        'button',
        'px-4 py-2 text-xs font-semibold bg-[#D4AF37] text-[#0B0E14] rounded-md hover:bg-[#E5C65C] cursor-pointer',
        'Configure Data Provider',
      );
      setupBtn.type = 'button';
      setupBtn.addEventListener('click', () => this.switchTab('providers'));
      card.appendChild(setupBtn);
      overlay.appendChild(card);
      chartHost.appendChild(overlay);
    }

    chartCard.append(controls, toggleRow, ohlcRow, chartHost);

    // Dashboard KPI Strip
    const metricsStrip = el(
      'div',
      'grid grid-cols-2 lg:grid-cols-5 bg-[#11161F] border border-white/[0.08] rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-white/[0.08]',
    );
    const makeMetric = (label: string, value: string, sub: string, valClass = 'text-[#E6E9EF]') => {
      const box = el('div', 'px-4 py-3');
      const valEl = el('div', `font-mono tabular-nums text-base font-semibold ${valClass}`, value);
      const subEl = el('div', 'text-[10px] text-[#6E788A] mt-0.5 truncate', sub);
      box.append(el('div', 'text-[11px] text-[#98A2B3] mb-0.5', label), valEl, subEl);
      return { box, valEl, subEl };
    };

    const chgColor =
      quote && quote.change !== null ? (quote.change >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]') : 'text-[#E6E9EF]';
    const lastAtr =
      this.overlaysData && this.overlaysData.series.atr14.length > 0
        ? this.overlaysData.series.atr14[this.overlaysData.series.atr14.length - 1]
        : null;

    const priceKpi = makeMetric(
      'Prix XAUUSD (USD/oz)',
      quote ? `$${formatNumber(quote.price, 2)}` : candles.length > 0 ? `$${formatNumber(candles[candles.length - 1].close, 2)}` : '—',
      quote ? `${quote.provenance.providerName} (${quote.provenance.endpointType.toUpperCase()})` : cachedBanner ? 'Cache local' : 'Flux requis',
      'text-[#F0D98A]',
    );
    this.livePriceKpiEl = priceKpi.valEl;
    this.liveTickMetaEl = priceKpi.subEl;
    if (this.lastTickSourceUtc) {
      this.liveTickMetaEl.textContent = `Tick ${this.shortUtc(this.lastTickSourceUtc)} · ${this.statusData?.wsState === 'connected' ? 'WS live' : 'REST'}`;
    }

    metricsStrip.append(
      priceKpi.box,
      makeMetric(
        'Variation Jour',
        quote && quote.change !== null ? `${quote.change >= 0 ? '+' : ''}${quote.change.toFixed(2)}` : '—',
        quote && quote.changePercent !== null ? `${quote.changePercent >= 0 ? '+' : ''}${quote.changePercent.toFixed(2)}%` : 'Indisponible WS',
        chgColor,
      ).box,
      makeMetric(
        'Bid / Ask',
        quote && quote.bid !== null && quote.ask !== null
          ? `${formatNumber(quote.bid, 2)} / ${formatNumber(quote.ask, 2)}`
          : '—',
        quote?.provenance.provider === 'twelvedata' ? 'Exclu par Twelve Data' : 'GoldAPI requis',
      ).box,
      makeMetric(
        'Spread',
        quote && quote.spread !== null ? `$${formatNumber(quote.spread, 3)}` : '—',
        `WS: ${this.statusData?.wsState ?? 'inactive'}`,
      ).box,
      makeMetric(
        `Volatilité (${this.timeframe})`,
        lastAtr !== null ? `ATR ${lastAtr.toFixed(2)}` : '—',
        `${candles.length} bougies chargées`,
      ).box,
    );

    leftCol.append(chartCard, metricsStrip);

    // RIGHT RAIL: Source/WS Telemetry, Next Level / Signal Generator CTA, MTF & Quality
    const rightCol = el('aside', 'flex flex-col gap-4');

    const provCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-xl p-4');
    provCard.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF] mb-3', 'Flux LIVE & Provenance'));
    const provList = el('dl', 'space-y-2 text-xs');
    const addKv = (k: string, v: string, mono = true) => {
      const row = el('div', 'flex items-start justify-between gap-2 border-b border-white/[0.05] pb-1.5');
      row.append(
        el('dt', 'text-[#98A2B3] shrink-0 text-[11px]', k),
        el('dd', `text-right text-[#E6E9EF] text-[11px] leading-snug ${mono ? 'font-mono tabular-nums' : ''}`, v),
      );
      provList.appendChild(row);
    };
    const prov = this.candlesData?.provenance;
    addKv('Actif autorisé', 'XAUUSD (Or)');
    addKv('Fournisseur', this.statusData?.activeProviderName ?? 'Non configuré', false);
    addKv('WebSocket', `${this.statusData?.wsState ?? 'inactive'} · SSE ${this.sseState}`, false);
    addKv('Dernier tick', this.lastTickSourceUtc ?? prov?.sourceTimestampUtc ?? '—');
    addKv('Reçu (UTC)', this.lastTickReceivedUtc ?? prov?.fetchedAtUtc ?? '—');
    addKv('Actualités', this.newsData?.status ?? 'Non vérifié', false);
    provCard.appendChild(provList);

    // Synchronized Signal / Watch Level card
    const mtfCard = el('section', 'bg-[#11161F] border border-[#D4AF37]/25 rounded-xl p-4');
    mtfCard.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#F0D98A] mb-2', 'CRYPTOSCAN IA SIGNAL TRADING Generator'));
    if (matchedAnalysis) {
      const a = matchedAnalysis;
      const badgeColor = a.is_countertrend
        ? 'text-[#FCD34D]'
        : a.direction === 'BUY' ? 'text-[#34D399]' : a.direction === 'SELL' ? 'text-[#F87171]' : 'text-[#F59E0B]';
      if (a.market_trend_label) {
        mtfCard.append(
          el('div', 'text-[10px] font-mono uppercase tracking-wider text-[#98A2B3]', `Market Trend: ${a.market_trend_label.toUpperCase()}`),
        );
      }
      mtfCard.append(
        el(
          'div',
          `font-[Manrope] text-lg font-extrabold ${badgeColor}`,
          a.is_countertrend && a.countertrend_label
            ? a.countertrend_label
            : a.direction === 'NO TRADE' ? 'WAIT' : `${a.direction} (${signalExpired ? 'EXPIRÉ' : 'ACTIF'})`,
        ),
      );
      if (a.direction === 'NO TRADE' && a.wait_plan?.watchPrice !== null && a.wait_plan?.watchPrice !== undefined) {
        mtfCard.append(
          el('div', 'text-[11px] text-[#98A2B3] mt-1', 'PROCHAIN NIVEAU À SURVEILLER'),
          el('div', 'font-mono text-base font-bold text-[#F0D98A]', `$${a.wait_plan.watchPrice.toFixed(2)} (${a.wait_plan.watchTimeframe})`),
        );
      } else if (a.entry_price_indicative !== null) {
        mtfCard.append(
          el('div', 'text-[11px] font-mono text-[#CBD5E1] mt-1', `Entrée $${a.entry_price_indicative.toFixed(2)} · SL $${a.stop_loss?.toFixed(2) ?? '—'} · TP2 $${a.take_profit_2?.toFixed(2) ?? '—'}`),
        );
      }
    } else {
      mtfCard.append(el('p', 'text-xs text-[#98A2B3] mb-3', 'Lancez le générateur 15 étapes pour afficher les niveaux BUY / SELL / WAIT sur le graphique.'));
    }
    const goAnalyzeBtn = el(
      'button',
      'mt-3 w-full px-3 py-2.5 text-xs font-extrabold bg-[#D4AF37] text-[#0B0E14] rounded-md hover:bg-[#E5C65C] cursor-pointer',
      'GÉNÉRER UN SIGNAL →',
    );
    goAnalyzeBtn.type = 'button';
    goAnalyzeBtn.addEventListener('click', () => this.switchTab('analysis'));
    mtfCard.appendChild(goAnalyzeBtn);

    const gateCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-xl p-4');
    const gateAllowed = Boolean(validation?.isValidForAnalysis);
    gateCard.append(
      el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF] mb-2', 'Contrôle Qualité'),
      el(
        'p',
        `text-xs font-mono font-semibold mb-2 ${gateAllowed ? 'text-[#10B981]' : 'text-[#F59E0B]'}`,
        gateAllowed ? '● VALIDÉ — Données exploitables' : '▲ BLOQUÉ — Données insuffisantes',
      ),
    );
    const guardBtn = el(
      'button',
      'mt-2 w-full px-3 py-2 text-xs font-medium text-[#E6E9EF] border border-white/[0.12] rounded-md hover:bg-white/[0.05] cursor-pointer',
      'Tester blocage EURUSD',
    );
    guardBtn.type = 'button';
    guardBtn.addEventListener('click', async () => {
      this.guardCheckResult = await xauusdApi.verifySymbolRejection('EURUSD');
      this.historyData = await xauusdApi.getHistory(80);
      this.renderCurrentTab();
    });
    gateCard.appendChild(guardBtn);
    if (this.guardCheckResult) {
      gateCard.append(
        el(
          'p',
          `mt-2 text-[11px] font-mono ${this.guardCheckResult.rejected ? 'text-[#10B981]' : 'text-[#EF4444]'}`,
          `HTTP ${this.guardCheckResult.httpStatus}: ${this.guardCheckResult.message}`,
        ),
      );
    }

    rightCol.append(provCard, mtfCard, gateCard);
    layout.append(leftCol, rightCol);
    this.contentHost.appendChild(layout);

    this.chartInstance = new TradingViewXauusdChart(chartHost, this.chartPrefs, ({ candle }) => {
      this.hoveredCandle = candle;
      this.renderOhlcSummary();
    });
    this.chartInstance.setData(candles, this.overlaysData, cachedBanner);
    this.chartInstance.setSignalOverlay({ analysis: this.analysisData, expired: signalExpired });
    this.chartInstance.setAnalyzing(this.analyzingStream);
  }

  private renderQualityTab(): void {
    const report = this.candlesData?.validation;
    const header = el('div', 'mb-4 flex flex-wrap items-end justify-between gap-3');
    header.append(
      el('div', '', undefined),
    );
    const titleWrap = header.firstElementChild as HTMLElement;
    titleWrap.append(
      el('h1', 'font-[Manrope] text-2xl font-semibold text-[#E6E9EF]', 'Data Quality & Validation Control'),
      el(
        'p',
        'text-sm text-[#98A2B3] mt-1',
        `11 mandatory integrity checks run server-side for XAUUSD (${this.timeframe}) before any analysis can be published.`,
      ),
    );
    header.append(
      el(
        'div',
        `font-mono text-xs font-semibold ${statusColorClass(report?.status ?? 'DATA FEED NOT CONFIGURED')}`,
        `${statusSymbol(report?.status ?? 'DATA FEED NOT CONFIGURED')} ${report?.status ?? 'DATA FEED NOT CONFIGURED'}`,
      ),
    );

    const kpis = el(
      'div',
      'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 bg-[#11161F] border border-white/[0.08] rounded-lg divide-y md:divide-y-0 md:divide-x divide-white/[0.08] mb-5',
    );
    const kpiItems = [
      ['Total Candles', String(report?.totalCandles ?? 0)],
      ['Non-Weekend Gaps', String(report?.missingGapCount ?? 0)],
      ['Duplicates', String(report?.duplicateCount ?? 0)],
      ['OHLC Errors', String(report?.incoherentCount ?? 0)],
      ['Outliers', String(report?.outlierCount ?? 0)],
      ['Publish Gate', report?.isValidForAnalysis ? 'ALLOWED' : 'BLOCKED'],
    ];
    for (const [label, value] of kpiItems) {
      const cell = el('div', 'px-4 py-3');
      cell.append(
        el('div', 'text-[11px] text-[#98A2B3]', label),
        el('div', 'font-mono tabular-nums text-base font-semibold text-[#E6E9EF] mt-0.5', value),
      );
      kpis.appendChild(cell);
    }

    const tableWrap = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg overflow-x-auto');
    const table = el('table', 'w-full text-left border-collapse text-sm');
    const thead = el('thead', 'border-b border-white/[0.08] text-xs text-[#98A2B3]');
    const hRow = el('tr');
    for (const col of ['Check', 'Status', 'Result Summary', 'Details']) {
      hRow.appendChild(el('th', 'px-4 py-3 font-medium whitespace-nowrap', col));
    }
    thead.appendChild(hRow);

    const tbody = el('tbody', 'divide-y divide-white/[0.06]');
    const checks = report?.checks ?? [];
    if (checks.length === 0) {
      const emptyRow = el('tr');
      const td = el('td', 'px-4 py-8 text-center text-[#98A2B3]', this.loading ? 'Running checks…' : 'No validation report loaded yet.');
      td.colSpan = 4;
      emptyRow.appendChild(td);
      tbody.appendChild(emptyRow);
    } else {
      for (const check of checks) {
        const tr = el('tr', 'hover:bg-white/[0.02]');
        tr.append(
          el('td', 'px-4 py-3 font-medium text-[#E6E9EF] whitespace-nowrap', check.label),
          el(
            'td',
            `px-4 py-3 font-mono text-xs font-semibold whitespace-nowrap ${statusColorClass(check.severity)}`,
            `${statusSymbol(check.severity)} ${check.severity.toUpperCase()}`,
          ),
          el('td', 'px-4 py-3 text-[#C9D1DF]', check.summary),
          el('td', 'px-4 py-3 text-xs text-[#98A2B3]', check.details ?? '—'),
        );
        tbody.appendChild(tr);
      }
    }
    table.append(thead, tbody);
    tableWrap.appendChild(table);

    this.contentHost.append(header, kpis, tableWrap);
  }

  private renderCalendarTab(): void {
    const newsResp = this.newsData;
    const header = el('div', 'mb-4 flex flex-wrap items-end justify-between gap-3');
    const titleWrap = el('div');
    titleWrap.append(
      el('h1', 'font-[Manrope] text-2xl font-semibold text-[#E6E9EF]', 'Economic Calendar & Gold Macro Feed'),
      el(
        'p',
        'text-sm text-[#98A2B3] mt-1',
        'Independent module tracking Fed, FOMC, rates, CPI, PCE, NFP, unemployment, Treasury yields, USD, and geopolitics in UTC and Algeria time (UTC+1).',
      ),
    );
    const statusText = newsResp?.status ?? 'NEWS FEED NOT CONFIGURED';
    header.append(
      titleWrap,
      el('span', `font-mono text-xs font-semibold ${statusColorClass(statusText)}`, `${statusSymbol(statusText)} ${statusText}`),
    );

    const filterBar = el('div', 'flex flex-wrap items-center gap-1.5 mb-5');
    const filters: Array<{ id: NewsFilter; label: string }> = [
      { id: 'all', label: 'All Topics' },
      { id: 'high', label: 'High Impact' },
      { id: 'usd_fed', label: 'USD & Fed' },
      { id: 'macro', label: 'CPI / PCE / NFP' },
      { id: 'geopolitics', label: 'Geopolitics' },
    ];
    for (const f of filters) {
      const active = f.id === this.newsFilter;
      const btn = el(
        'button',
        active
          ? 'px-3 py-1.5 text-xs font-semibold bg-[#D4AF37] text-[#0B0E14] rounded-md cursor-pointer whitespace-nowrap'
          : 'px-3 py-1.5 text-xs font-medium text-[#98A2B3] bg-[#11161F] border border-white/[0.08] hover:text-[#E6E9EF] rounded-md cursor-pointer whitespace-nowrap',
        f.label,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.newsFilter = f.id;
        this.renderCurrentTab();
      });
      filterBar.appendChild(btn);
    }

    const highImpactAlerts = (newsResp?.calendar ?? []).filter((e) => e.impact === 'HIGH');
    if (highImpactAlerts.length > 0) {
      const banner = el(
        'div',
        'mb-4 px-4 py-3 rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/40 text-xs text-[#FCD34D] flex flex-wrap items-center justify-between gap-2',
      );
      banner.append(
        el(
          'span',
          'font-semibold',
          `▲ ALERTE ÉCONOMIQUE : ${highImpactAlerts.length} événement(s) à fort impact détecté(s) (${highImpactAlerts[0].title} · ${highImpactAlerts[0].scheduledAtAlgiers})`,
        ),
        el('span', 'font-mono text-[11px] opacity-90', 'Analyse uniquement — filtre blackout actif'),
      );
      this.contentHost.appendChild(banner);
    }

    // Macro Indicators Table (FRED)
    const macroCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg overflow-x-auto mb-5');
    const macroHead = el('div', 'px-4 py-3 border-b border-white/[0.08] flex items-center justify-between');
    macroHead.append(
      el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF]', 'US Macro Indicators (FRED)'),
      el('span', 'text-xs text-[#98A2B3]', 'No announcement results are ever fabricated'),
    );
    const table = el('table', 'w-full text-left border-collapse text-sm');
    const thead = el('thead', 'border-b border-white/[0.08] text-xs text-[#98A2B3]');
    const trHead = el('tr');
    for (const col of ['Series', 'Latest Value', 'Previous', 'UTC Date', 'Algeria (UTC+1)', 'Status']) {
      trHead.appendChild(el('th', 'px-4 py-2.5 font-medium whitespace-nowrap', col));
    }
    thead.appendChild(trHead);
    const tbody = el('tbody', 'divide-y divide-white/[0.06]');
    for (const ind of newsResp?.macroIndicators ?? []) {
      const tr = el('tr', 'hover:bg-white/[0.02]');
      tr.append(
        el('td', 'px-4 py-2.5 text-[#E6E9EF]', `${ind.label} (${ind.seriesId})`),
        el('td', 'px-4 py-2.5 font-mono tabular-nums text-[#E6E9EF]', ind.value !== null ? `${ind.value} ${ind.unit}` : '—'),
        el('td', 'px-4 py-2.5 font-mono tabular-nums text-[#98A2B3]', ind.previousValue !== null ? `${ind.previousValue} ${ind.unit}` : '—'),
        el('td', 'px-4 py-2.5 font-mono text-xs text-[#98A2B3] whitespace-nowrap', ind.latestDate ?? '—'),
        el('td', 'px-4 py-2.5 font-mono text-xs text-[#98A2B3] whitespace-nowrap', ind.latestDateAlgiers ?? '—'),
        el('td', `px-4 py-2.5 font-mono text-xs whitespace-nowrap ${statusColorClass(ind.status)}`, `${statusSymbol(ind.status)} ${ind.status}`),
      );
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    macroCard.append(macroHead, table);

    // Filter headlines
    const allHeadlines = newsResp?.news ?? [];
    const filteredNews = allHeadlines.filter((item) => {
      if (this.newsFilter === 'all') return true;
      if (this.newsFilter === 'high') return item.impact === 'HIGH';
      if (this.newsFilter === 'usd_fed') {
        return item.categories.some((c) => ['USD', 'FED', 'FOMC', 'INTEREST_RATES'].includes(c));
      }
      if (this.newsFilter === 'macro') {
        return item.categories.some((c) => ['CPI', 'PCE', 'NFP', 'UNEMPLOYMENT', 'TREASURY_YIELDS'].includes(c));
      }
      if (this.newsFilter === 'geopolitics') {
        return item.categories.includes('GEOPOLITICS');
      }
      return true;
    });

    const newsGrid = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');

    const calPanel = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
    calPanel.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF] mb-3', 'Economic Calendar Releases'));
    const events = newsResp?.calendar ?? [];
    if (events.length === 0) {
      calPanel.append(
        el(
          'p',
          'text-sm text-[#98A2B3] leading-relaxed',
          'No live calendar events loaded. Configure FINNHUB_API_KEY (calendar tier) to display scheduled Fed, CPI, PCE, NFP, and FOMC releases in UTC and Algeria time.',
        ),
      );
    } else {
      const list = el('div', 'divide-y divide-white/[0.06]');
      for (const ev of events.slice(0, 15)) {
        const row = el('div', 'py-3');
        row.append(
          el('div', 'flex items-center justify-between gap-2 text-xs mb-1'),
        );
        const top = row.firstElementChild as HTMLElement;
        top.append(
          el('span', 'text-[#E6E9EF] font-medium', ev.title),
          el('span', `font-mono ${statusColorClass(ev.impact === 'HIGH' ? 'FAIL' : 'WARN')}`, ev.impact),
        );
        row.append(
          el(
            'div',
            'font-mono text-[11px] text-[#98A2B3]',
            `${ev.scheduledAtUtc} · ${ev.scheduledAtAlgiers} · Actual: ${ev.actual ?? '—'} · Forecast: ${ev.forecast ?? '—'} · Prev: ${ev.previous ?? '—'}`,
          ),
        );
        list.appendChild(row);
      }
      calPanel.appendChild(list);
    }

    const headlinesPanel = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
    headlinesPanel.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF] mb-3', 'Gold & USD Headlines'));
    if (filteredNews.length === 0) {
      headlinesPanel.append(
        el(
          'p',
          'text-sm text-[#98A2B3] leading-relaxed',
          newsResp?.message ??
            'No financial headlines available. Configure FINNHUB_API_KEY or NEWSAPI_API_KEY on the server.',
        ),
      );
    } else {
      const list = el('div', 'divide-y divide-white/[0.06]');
      for (const item of filteredNews) {
        const row = el('article', 'py-3');
        const link = el('a', 'text-sm font-medium text-[#E6E9EF] hover:text-[#F0D98A] transition-colors', item.title);
        if (item.url) {
          link.href = item.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
        }
        row.append(
          link,
          el('p', 'text-xs text-[#98A2B3] mt-1 line-clamp-2', item.summary),
          el(
            'div',
            'mt-1.5 font-mono text-[11px] text-[#6E788A]',
            `${item.source} · ${item.impact} · ${item.publishedAtUtc} · ${item.publishedAtAlgiers}`,
          ),
        );
        list.appendChild(row);
      }
      headlinesPanel.appendChild(list);
    }

    newsGrid.append(calPanel, headlinesPanel);
    this.contentHost.append(header, filterBar, macroCard, newsGrid);
  }

  private renderProvidersTab(): void {
    const header = el('div', 'mb-5 flex flex-wrap items-end justify-between gap-4');
    const titleWrap = el('div');
    titleWrap.append(
      el('h1', 'font-[Manrope] text-2xl font-semibold text-[#E6E9EF]', 'Interchangeable Market Data Providers'),
      el(
        'p',
        'text-sm text-[#98A2B3] mt-1',
        'All API credentials remain exclusively server-side in environment variables. Zero TradingView, MT5, or broker logins are used.',
      ),
    );

    const testBtn = el(
      'button',
      'px-4 py-2 text-xs font-semibold bg-[#D4AF37] text-[#0B0E14] rounded-md hover:bg-[#E5C65C] transition-colors cursor-pointer whitespace-nowrap',
      this.testingConnection ? 'Testing…' : 'Run Connection Test',
    );
    testBtn.type = 'button';
    testBtn.disabled = this.testingConnection;
    testBtn.addEventListener('click', async () => {
      this.testingConnection = true;
      this.renderCurrentTab();
      try {
        this.connectionTest = await xauusdApi.testConnection();
        this.statusData = await xauusdApi.getStatus();
        this.historyData = await xauusdApi.getHistory(80);
      } catch (err) {
        this.errorMessage = err instanceof Error ? err.message : 'Connection test failed.';
      } finally {
        this.testingConnection = false;
        this.renderCurrentTab();
      }
    });
    header.append(titleWrap, testBtn);
    this.contentHost.appendChild(header);

    if (this.connectionTest) {
      const box = el('section', 'mb-5 bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
      box.append(
        el(
          'div',
          'flex flex-wrap items-center justify-between gap-2 mb-2',
        ),
      );
      const top = box.firstElementChild as HTMLElement;
      top.append(
        el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF]', 'Latest Connection Audit'),
        el(
          'span',
          'font-mono text-xs text-[#98A2B3]',
          `${this.connectionTest.status === 'DATA FEED NOT CONFIGURED' ? 'local check' : `${this.connectionTest.latencyMs}ms`} · ${this.connectionTest.testedAtUtc} · ${this.connectionTest.testedAtAlgiers}`,
        ),
      );
      box.append(
        el('p', `text-xs font-mono mb-1 ${statusColorClass(this.connectionTest.quoteCheck.status)}`, `Quote check: ${this.connectionTest.quoteCheck.message}`),
        el('p', `text-xs font-mono ${statusColorClass(this.connectionTest.candleCheck.status)}`, `Candles (M15): ${this.connectionTest.candleCheck.message}`),
      );
      this.contentHost.appendChild(box);
    }

    const marketGrid = el('div', 'grid grid-cols-1 lg:grid-cols-3 gap-4 mb-5');
    for (const p of this.statusData?.providers ?? []) {
      const card = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4 flex flex-col gap-2');
      const top = el('div', 'flex items-center justify-between gap-2');
      top.append(
        el('h2', 'font-[Manrope] text-base font-semibold text-[#E6E9EF]', p.name),
        el('span', `font-mono text-[11px] font-semibold ${statusColorClass(p.configured ? p.status : 'WARN')}`, p.configured ? p.status : 'NOT CONFIGURED'),
      );
      card.append(
        top,
        el('div', 'text-xs font-mono text-[#F0D98A]', p.envKey),
        el('p', 'text-xs text-[#C9D1DF] leading-relaxed', p.rateLimitSummary),
        el('p', 'text-xs text-[#98A2B3] leading-relaxed', p.latencyProfile),
        el('div', 'text-[11px] text-[#98A2B3] pt-1 border-t border-white/[0.06]', `Spot: ${p.supportsSpot ? 'Yes' : 'No'} · Bid/Ask: ${p.supportsBidAsk ? 'Yes' : 'No'} · OHLC: ${p.supportsCandles ? p.supportedTimeframes.join(', ') : 'No'} · WS: ${p.supportsWebSocket ? 'Supported' : 'No'}`),
        el('p', 'text-[11px] text-[#6E788A]', p.limitations),
      );
      marketGrid.appendChild(card);
    }
    this.contentHost.appendChild(marketGrid);

    const newsProvidersSection = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4 mb-5');
    newsProvidersSection.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF] mb-3', 'Independent Economic News Adapters'));
    const npGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-4');
    for (const np of this.statusData?.newsProviders ?? []) {
      const item = el('div', 'border-t border-white/[0.06] pt-3');
      item.append(
        el('div', 'flex items-center justify-between gap-2 text-sm font-medium text-[#E6E9EF]', undefined),
      );
      const head = item.firstElementChild as HTMLElement;
      head.append(
        el('span', '', np.name),
        el('span', `font-mono text-[10px] ${statusColorClass(np.status)}`, np.status),
      );
      item.append(
        el('div', 'text-xs font-mono text-[#F0D98A] mt-1', np.envKey),
        el('p', 'text-xs text-[#98A2B3] mt-1', np.coverage),
        el('p', 'text-[11px] text-[#6E788A] mt-1', np.limitations),
      );
      npGrid.appendChild(item);
    }
    newsProvidersSection.appendChild(npGrid);
    this.contentHost.appendChild(newsProvidersSection);

    const envBox = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg p-4');
    const envHeader = el('div', 'flex items-center justify-between gap-3 mb-3');
    envHeader.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF]', 'Environment Configuration (.env.example)'));
    const copyBtn = el(
      'button',
      'px-3 py-1.5 text-xs font-medium text-[#E6E9EF] border border-white/[0.12] rounded hover:bg-white/[0.05] cursor-pointer',
      this.copyStatusText,
    );
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(ENV_SETUP_SNIPPET);
        this.copyStatusText = 'Copied';
      } catch {
        this.copyStatusText = 'Copy unavailable';
      }
      this.renderCurrentTab();
      setTimeout(() => {
        this.copyStatusText = 'Copy .env template';
      }, 2000);
    });
    envHeader.appendChild(copyBtn);
    const pre = el('pre', 'bg-[#0B0E14] border border-white/[0.06] rounded p-3 text-xs font-mono text-[#C9D1DF] overflow-x-auto leading-relaxed', ENV_SETUP_SNIPPET);
    envBox.append(envHeader, pre);
    this.contentHost.appendChild(envBox);
  }

  private renderJournalTab(): void {
    const history = this.historyData;
    const header = el('div', 'mb-4');
    header.append(
      el('h1', 'font-[Manrope] text-2xl font-semibold text-[#E6E9EF]', 'Analysis Journal & 9-Layer Architecture'),
      el('p', 'text-sm text-[#98A2B3] mt-1', 'Audit trail of market data requests, validation verdicts, rejected symbols, and modular backend readiness.'),
    );

    const archCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg overflow-x-auto mb-5');
    const archHead = el('div', 'px-4 py-3 border-b border-white/[0.08]');
    archHead.append(el('h2', 'font-[Manrope] text-sm font-semibold text-[#E6E9EF]', 'Separated Backend Architecture (9 Layers)'));
    const archTable = el('table', 'w-full text-left border-collapse text-sm');
    const aHead = el('thead', 'border-b border-white/[0.08] text-xs text-[#98A2B3]');
    const ahRow = el('tr');
    for (const c of ['#', 'Layer', 'Module Path', 'Phase', 'State', 'Responsibility']) {
      ahRow.appendChild(el('th', 'px-4 py-2.5 font-medium whitespace-nowrap', c));
    }
    aHead.appendChild(ahRow);
    const aBody = el('tbody', 'divide-y divide-white/[0.06]');
    for (const mod of history?.architectureModules ?? []) {
      const tr = el('tr', 'hover:bg-white/[0.02]');
      tr.append(
        el('td', 'px-4 py-2.5 font-mono text-xs text-[#98A2B3]', String(mod.order)),
        el('td', 'px-4 py-2.5 font-medium text-[#E6E9EF] whitespace-nowrap', mod.name),
        el('td', 'px-4 py-2.5 font-mono text-xs text-[#F0D98A] whitespace-nowrap', mod.path),
        el('td', 'px-4 py-2.5 font-mono text-xs text-[#98A2B3] whitespace-nowrap', mod.phase),
        el('td', `px-4 py-2.5 font-mono text-xs whitespace-nowrap ${statusColorClass(mod.state === 'ACTIVE' ? 'ACTIVE' : 'WARN')}`, mod.state),
        el('td', 'px-4 py-2.5 text-xs text-[#C9D1DF]', mod.description),
      );
      aBody.appendChild(tr);
    }
    archTable.append(aHead, aBody);
    archCard.append(archHead, archTable);

    const filterRow = el('div', 'flex flex-wrap items-center gap-1.5 mb-3');
    const filters: Array<{ id: JournalFilter; label: string }> = [
      { id: 'all', label: 'All Events' },
      { id: 'PRICE_FETCH', label: 'Price' },
      { id: 'CANDLE_VALIDATION', label: 'Validation' },
      { id: 'SYMBOL_REJECTED', label: 'Rejected Symbols' },
      { id: 'CONNECTION_TEST', label: 'Connection Tests' },
      { id: 'PROVIDER_ERROR', label: 'Errors' },
    ];
    for (const f of filters) {
      const active = this.journalFilter === f.id;
      const btn = el(
        'button',
        active
          ? 'px-3 py-1.5 text-xs font-semibold bg-[#D4AF37] text-[#0B0E14] rounded-md cursor-pointer whitespace-nowrap'
          : 'px-3 py-1.5 text-xs font-medium text-[#98A2B3] bg-[#11161F] border border-white/[0.08] hover:text-[#E6E9EF] rounded-md cursor-pointer whitespace-nowrap',
        f.label,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.journalFilter = f.id;
        this.renderCurrentTab();
      });
      filterRow.appendChild(btn);
    }

    const journalCard = el('section', 'bg-[#11161F] border border-white/[0.08] rounded-lg overflow-x-auto');
    const jTable = el('table', 'w-full text-left border-collapse text-sm');
    const jHead = el('thead', 'border-b border-white/[0.08] text-xs text-[#98A2B3]');
    const jhRow = el('tr');
    for (const c of ['UTC / Algeria Time', 'Type', 'Provider', 'Status', 'Summary']) {
      jhRow.appendChild(el('th', 'px-4 py-2.5 font-medium whitespace-nowrap', c));
    }
    jHead.appendChild(jhRow);
    const jBody = el('tbody', 'divide-y divide-white/[0.06]');
    const filtered = (history?.entries ?? []).filter((e) =>
      this.journalFilter === 'all' ? true : e.eventType === this.journalFilter,
    );
    if (filtered.length === 0) {
      const empty = el('tr');
      const td = el(
        'td',
        'px-4 py-8 text-center text-[#98A2B3]',
        'No journal events match this filter yet. Run a Connection Test or test the EURUSD exclusion guard to record real audit entries.',
      );
      td.colSpan = 5;
      empty.appendChild(td);
      jBody.appendChild(empty);
    } else {
      for (const entry of filtered) {
        const tr = el('tr', 'hover:bg-white/[0.02]');
        tr.append(
          el('td', 'px-4 py-2.5 font-mono text-[11px] text-[#98A2B3] whitespace-nowrap', `${entry.createdAtUtc} · ${entry.createdAtAlgiers}`),
          el('td', 'px-4 py-2.5 font-mono text-xs text-[#E6E9EF] whitespace-nowrap', entry.eventType),
          el('td', 'px-4 py-2.5 text-xs text-[#C9D1DF] whitespace-nowrap', entry.provider),
          el('td', `px-4 py-2.5 font-mono text-xs whitespace-nowrap ${statusColorClass(entry.status)}`, entry.status),
          el('td', 'px-4 py-2.5 text-xs text-[#C9D1DF]', entry.details ? `${entry.summary} — ${entry.details}` : entry.summary),
        );
        jBody.appendChild(tr);
      }
    }
    jTable.append(jHead, jBody);
    journalCard.appendChild(jTable);

    this.contentHost.append(header, archCard, filterRow, journalCard);
  }
}
