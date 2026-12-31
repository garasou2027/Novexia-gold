import type { ServerConfig } from '../config.ts';
import { logger } from '../logger.ts';
import {
  type ApiNewsResponse,
  type EconomicCalendarEvent,
  type EconomicImpact,
  type EconomicIndicatorSnapshot,
  type MarketNewsItem,
  type NewsCategory,
  type NewsProviderDescriptor,
} from '../../src/xauusd/types.ts';
import { formatDualTimestamp } from '../../src/xauusd/timeframes.ts';
import { analysisJournal } from '../history/journal.ts';

const TRACKED_TOPICS: NewsCategory[] = [
  'FED',
  'INTEREST_RATES',
  'CPI',
  'PCE',
  'NFP',
  'UNEMPLOYMENT',
  'FOMC',
  'TREASURY_YIELDS',
  'USD',
  'GEOPOLITICS',
  'GOLD_MACRO',
];

const FRED_SERIES: Array<{
  seriesId: string;
  label: string;
  category: NewsCategory;
  unit: string;
}> = [
  { seriesId: 'FEDFUNDS', label: 'Federal Funds Effective Rate', category: 'INTEREST_RATES', unit: '%' },
  { seriesId: 'DGS10', label: 'US 10-Year Treasury Yield', category: 'TREASURY_YIELDS', unit: '%' },
  { seriesId: 'CPIAUCSL', label: 'US CPI (All Urban Consumers)', category: 'CPI', unit: 'Index' },
  { seriesId: 'PCEPI', label: 'US PCE Price Index', category: 'PCE', unit: 'Index' },
  { seriesId: 'PAYEMS', label: 'US Nonfarm Payrolls (NFP)', category: 'NFP', unit: 'Thousands' },
  { seriesId: 'UNRATE', label: 'US Unemployment Rate', category: 'UNEMPLOYMENT', unit: '%' },
  { seriesId: 'DTWEXBGS', label: 'US Dollar Index (Broad Goods)', category: 'USD', unit: 'Index' },
];

function classifyHeadline(text: string): { categories: NewsCategory[]; impact: EconomicImpact } {
  const lower = text.toLowerCase();
  const categories = new Set<NewsCategory>();

  if (/\bfomc\b/.test(lower)) categories.add('FOMC');
  if (/\bfed\b|federal reserve|powell/.test(lower)) categories.add('FED');
  if (/interest rate|rate cut|rate hike|bps/.test(lower)) categories.add('INTEREST_RATES');
  if (/\bcpi\b|consumer price|inflation/.test(lower)) categories.add('CPI');
  if (/\bpce\b/.test(lower)) categories.add('PCE');
  if (/\bnfp\b|nonfarm|payroll/.test(lower)) categories.add('NFP');
  if (/unemployment|jobless|labor market/.test(lower)) categories.add('UNEMPLOYMENT');
  if (/treasury|yield|10-year|bond/.test(lower)) categories.add('TREASURY_YIELDS');
  if (/dollar|dxy|\busd\b|greenback/.test(lower)) categories.add('USD');
  if (/war|conflict|sanction|tariff|middle east|ukraine|geopolit|central bank/.test(lower)) {
    categories.add('GEOPOLITICS');
  }
  if (/gold|xau|bullion/.test(lower)) categories.add('GOLD_MACRO');

  const list = [...categories];
  const highImpact = list.some((c) =>
    ['FOMC', 'FED', 'CPI', 'PCE', 'NFP', 'INTEREST_RATES', 'GEOPOLITICS'].includes(c),
  );
  const mediumImpact = list.some((c) => ['UNEMPLOYMENT', 'TREASURY_YIELDS', 'USD', 'GOLD_MACRO'].includes(c));

  return {
    categories: list.length > 0 ? list : ['GOLD_MACRO'],
    impact: highImpact ? 'HIGH' : mediumImpact ? 'MEDIUM' : 'LOW',
  };
}

function isSafeHttpUrl(raw: string | undefined): string {
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

export class EconomicNewsService {
  private readonly config: ServerConfig;
  private cache: { expiresAt: number; payload: ApiNewsResponse } | null = null;
  private fredError: string | null = null;
  private finnhubError: string | null = null;
  private newsApiError: string | null = null;

  constructor(config: ServerConfig) {
    this.config = config;
  }

  describeProviders(): NewsProviderDescriptor[] {
    return [
      {
        id: 'fred',
        name: 'FRED (Federal Reserve Economic Data)',
        configured: this.config.fredApiKey.length > 0,
        envKey: 'FRED_API_KEY',
        docsUrl: 'https://fred.stlouisfed.org/docs/api/fred/',
        coverage: 'FEDFUNDS, 10Y Treasury Yield (DGS10), CPI, PCE, NFP, Unemployment, Broad USD Index.',
        limitations: 'Official macro release cadence (daily/monthly); not a breaking headline wire.',
        status:
          this.config.fredApiKey.length === 0
            ? 'NOT CONFIGURED'
            : this.fredError
              ? 'ERROR'
              : 'CONFIGURED',
        lastError: this.fredError,
      },
      {
        id: 'finnhub',
        name: 'Finnhub News & Macro',
        configured: this.config.finnhubApiKey.length > 0,
        envKey: 'FINNHUB_API_KEY',
        docsUrl: 'https://finnhub.io/docs/api',
        coverage: 'Global macro, USD, Fed, and geopolitical market headlines.',
        limitations: 'Economic calendar endpoint requires a paid Finnhub tier; free tier serves general news only.',
        status:
          this.config.finnhubApiKey.length === 0
            ? 'NOT CONFIGURED'
            : this.finnhubError
              ? 'ERROR'
              : 'CONFIGURED',
        lastError: this.finnhubError,
      },
      {
        id: 'newsapi',
        name: 'NewsAPI',
        configured: this.config.newsApiKey.length > 0,
        envKey: 'NEWSAPI_API_KEY',
        docsUrl: 'https://newsapi.org/docs',
        coverage: 'Targeted XAUUSD, Gold, Federal Reserve, FOMC, CPI, and geopolitical headlines.',
        limitations: 'Developer plan has 24-hour article delay and 100 requests/day quota.',
        status:
          this.config.newsApiKey.length === 0
            ? 'NOT CONFIGURED'
            : this.newsApiError
              ? 'ERROR'
              : 'CONFIGURED',
        lastError: this.newsApiError,
      },
    ];
  }

  private async fetchFredSeries(): Promise<EconomicIndicatorSnapshot[]> {
    if (!this.config.fredApiKey) {
      return FRED_SERIES.map((s) => ({
        ...s,
        latestDate: null,
        latestDateAlgiers: null,
        value: null,
        previousValue: null,
        source: 'FRED',
        status: 'NOT CONFIGURED',
        note: 'Set FRED_API_KEY on the server to retrieve official Federal Reserve series.',
      }));
    }

    const results: EconomicIndicatorSnapshot[] = [];
    this.fredError = null;

    for (const item of FRED_SERIES) {
      try {
        const url = new URL('https://api.stlouisfed.org/fred/series/observations');
        url.searchParams.set('series_id', item.seriesId);
        url.searchParams.set('api_key', this.config.fredApiKey);
        url.searchParams.set('file_type', 'json');
        url.searchParams.set('sort_order', 'desc');
        url.searchParams.set('limit', '5');

        const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(8_000) });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as {
          observations?: Array<{ date: string; value: string }>;
        };
        const validObs = (json.observations ?? []).filter(
          (o) => o.value !== '.' && Number.isFinite(Number.parseFloat(o.value)),
        );
        const latest = validObs[0];
        const prev = validObs[1];
        const dual = latest ? formatDualTimestamp(`${latest.date}T00:00:00Z`) : null;

        results.push({
          ...item,
          latestDate: dual?.utc ?? null,
          latestDateAlgiers: dual?.algiers ?? null,
          value: latest ? Number.parseFloat(latest.value) : null,
          previousValue: prev ? Number.parseFloat(prev.value) : null,
          source: 'FRED',
          status: latest ? 'AVAILABLE' : 'UNAVAILABLE',
          note: latest ? 'Official Federal Reserve Economic Data observation.' : 'No numeric observation returned.',
        });
      } catch (err) {
        this.fredError = err instanceof Error ? err.message : 'FRED request failed.';
        results.push({
          ...item,
          latestDate: null,
          latestDateAlgiers: null,
          value: null,
          previousValue: null,
          source: 'FRED',
          status: 'UNAVAILABLE',
          note: `Failed to fetch ${item.seriesId}: ${this.fredError}`,
        });
      }
    }
    return results;
  }

  private async fetchFinnhubNewsAndCalendar(): Promise<{
    news: MarketNewsItem[];
    calendar: EconomicCalendarEvent[];
  }> {
    if (!this.config.finnhubApiKey) {
      return { news: [], calendar: [] };
    }
    this.finnhubError = null;
    const news: MarketNewsItem[] = [];
    const calendar: EconomicCalendarEvent[] = [];

    try {
      const newsUrl = new URL('https://finnhub.io/api/v1/news');
      newsUrl.searchParams.set('category', 'general');
      newsUrl.searchParams.set('token', this.config.finnhubApiKey);

      const resp = await fetch(newsUrl.toString(), { signal: AbortSignal.timeout(8_000) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} from Finnhub news`);
      const items = (await resp.json()) as Array<{
        id?: number;
        headline?: string;
        summary?: string;
        source?: string;
        url?: string;
        datetime?: number;
      }>;

      const relevant = items
        .filter((i) => {
          const text = `${i.headline ?? ''} ${i.summary ?? ''}`.toLowerCase();
          return /gold|xau|fed|fomc|cpi|pce|nfp|inflation|dollar|usd|treasury|yield|rate|powell|geopolit|tariff|war/.test(
            text,
          );
        })
        .slice(0, 20);

      for (const item of relevant) {
        const tsMs = (item.datetime ?? 0) * 1000 || Date.now();
        const dual = formatDualTimestamp(tsMs);
        const cls = classifyHeadline(`${item.headline ?? ''} ${item.summary ?? ''}`);
        news.push({
          id: `finnhub-${item.id ?? tsMs}`,
          title: item.headline ?? 'Untitled release',
          summary: item.summary ?? '',
          source: item.source ?? 'Finnhub',
          url: isSafeHttpUrl(item.url),
          publishedAtUtc: dual.utc,
          publishedAtAlgiers: dual.algiers,
          categories: cls.categories,
          impact: cls.impact,
          currency: cls.categories.some((c) => ['USD', 'FED', 'FOMC', 'CPI', 'PCE', 'NFP'].includes(c))
            ? 'USD'
            : 'GLOBAL',
        });
      }
    } catch (err) {
      this.finnhubError = err instanceof Error ? err.message : 'Finnhub news request failed.';
      logger.warn('news', `Finnhub news failed: ${this.finnhubError}`);
    }

    // Best-effort economic calendar fetch (gracefully skipped on free-tier 403).
    try {
      const now = new Date();
      const from = new Date(now.getTime() - 24 * 3_600_000).toISOString().slice(0, 10);
      const to = new Date(now.getTime() + 7 * 24 * 3_600_000).toISOString().slice(0, 10);
      const calUrl = new URL('https://finnhub.io/api/v1/calendar/economic');
      calUrl.searchParams.set('from', from);
      calUrl.searchParams.set('to', to);
      calUrl.searchParams.set('token', this.config.finnhubApiKey);

      const calResp = await fetch(calUrl.toString(), { signal: AbortSignal.timeout(8_000) });
      if (calResp.ok) {
        const data = (await calResp.json()) as {
          economicCalendar?: Array<{
            event?: string;
            country?: string;
            impact?: string;
            time?: string;
            actual?: number | null;
            estimate?: number | null;
            prev?: number | null;
          }>;
        };
        for (const ev of (data.economicCalendar ?? [])
          // Filtrer AVANT de limiter, sinon les événements US peuvent disparaître.
          .filter((e) => e.country === 'US' || /fed|fomc|cpi|pce|nfp|gold|usd/i.test(e.event ?? ''))
          // Garder les plus proches de maintenant.
          .sort((x, y) => {
            const d = (t?: string) => Math.abs(Date.parse(`${(t ?? '').replace(' ', 'T')}Z`) - now.getTime()) || Infinity;
            return d(x.time) - d(y.time);
          })
          .slice(0, 40)) {
          const tsMs = ev.time ? Date.parse(`${ev.time.replace(' ', 'T')}Z`) : Date.now();
          const dual = formatDualTimestamp(tsMs);
          const cls = classifyHeadline(ev.event ?? '');
          const impactRaw = (ev.impact ?? '').toUpperCase();
          calendar.push({
            id: `cal-${ev.country ?? 'US'}-${ev.time ?? ''}-${ev.event ?? ''}`,
            title: ev.event ?? 'Economic Event',
            country: ev.country ?? 'US',
            currency: ev.country === 'US' ? 'USD' : ev.country ?? 'USD',
            impact: impactRaw === 'HIGH' ? 'HIGH' : impactRaw === 'MEDIUM' ? 'MEDIUM' : 'LOW',
            category: cls.categories[0] ?? 'USD',
            scheduledAtUtc: dual.utc,
            scheduledAtAlgiers: dual.algiers,
            actual: ev.actual !== null && ev.actual !== undefined ? String(ev.actual) : null,
            forecast: ev.estimate !== null && ev.estimate !== undefined ? String(ev.estimate) : null,
            previous: ev.prev !== null && ev.prev !== undefined ? String(ev.prev) : null,
            source: 'Finnhub Calendar',
          });
        }
      }
    } catch {
      // Economic calendar is a paid Finnhub tier; fail silently without fabricating events.
    }

    return { news, calendar };
  }

  private async fetchNewsApi(): Promise<MarketNewsItem[]> {
    if (!this.config.newsApiKey) return [];
    this.newsApiError = null;
    try {
      const url = new URL('https://newsapi.org/v2/everything');
      url.searchParams.set('q', '(XAUUSD OR "gold price" OR FOMC OR "Federal Reserve" OR CPI OR NFP OR "Treasury yield")');
      url.searchParams.set('language', 'en');
      url.searchParams.set('sortBy', 'publishedAt');
      url.searchParams.set('pageSize', '15');

      const resp = await fetch(url.toString(), {
        headers: { 'X-Api-Key': this.config.newsApiKey },
        signal: AbortSignal.timeout(8_000),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} from NewsAPI`);
      const json = (await resp.json()) as {
        articles?: Array<{
          title?: string;
          description?: string;
          url?: string;
          publishedAt?: string;
          source?: { name?: string };
        }>;
      };

      return (json.articles ?? []).map((a, idx) => {
        const dual = formatDualTimestamp(a.publishedAt ?? Date.now());
        const cls = classifyHeadline(`${a.title ?? ''} ${a.description ?? ''}`);
        return {
          id: `newsapi-${idx}-${a.publishedAt ?? ''}`,
          title: a.title ?? 'Untitled article',
          summary: a.description ?? '',
          source: a.source?.name ?? 'NewsAPI',
          url: isSafeHttpUrl(a.url),
          publishedAtUtc: dual.utc,
          publishedAtAlgiers: dual.algiers,
          categories: cls.categories,
          impact: cls.impact,
          currency: cls.categories.some((c) => ['USD', 'FED', 'FOMC', 'CPI', 'PCE', 'NFP'].includes(c))
            ? 'USD'
            : 'GLOBAL',
        };
      });
    } catch (err) {
      this.newsApiError = err instanceof Error ? err.message : 'NewsAPI request failed.';
      logger.warn('news', `NewsAPI failed: ${this.newsApiError}`);
      return [];
    }
  }

  async getNews(forceRefresh = false): Promise<ApiNewsResponse> {
    const nowMs = Date.now();
    if (!forceRefresh && this.cache && this.cache.expiresAt > nowMs) {
      return this.cache.payload;
    }

    const anyConfigured =
      this.config.fredApiKey.length > 0 ||
      this.config.finnhubApiKey.length > 0 ||
      this.config.newsApiKey.length > 0;

    const dual = formatDualTimestamp(nowMs);
    const [macroIndicators, finnhub, newsApiItems] = await Promise.all([
      this.fetchFredSeries(),
      this.fetchFinnhubNewsAndCalendar(),
      this.fetchNewsApi(),
    ]);

    const combinedNews = [...finnhub.news, ...newsApiItems].slice(0, 30);
    const providers = this.describeProviders();

    let status: ApiNewsResponse['status'] = 'NEWS FEED NOT CONFIGURED';
    let message =
      'NEWS FEED NOT CONFIGURED — No external economic data or news API key is set. Configure FRED_API_KEY, FINNHUB_API_KEY, or NEWSAPI_API_KEY on the server. No economic results are ever fabricated.';

    if (anyConfigured) {
      const hasAnyData =
        macroIndicators.some((m) => m.status === 'AVAILABLE') ||
        combinedNews.length > 0 ||
        finnhub.calendar.length > 0;
      const hasError = Boolean(this.fredError || this.finnhubError || this.newsApiError);
      if (hasAnyData && !hasError) {
        status = 'AVAILABLE';
        message = 'Live macro series and financial news loaded from configured providers.';
      } else if (hasAnyData) {
        status = 'PARTIAL';
        message = 'Partial economic feed available. Check provider status for rate limits or missing plans.';
      } else if (hasError) {
        status = 'ERROR';
        message = 'Configured economic news providers returned errors. See provider details.';
      }
    }

    const payload: ApiNewsResponse = {
      status,
      message,
      fetchedAtUtc: dual.utc,
      fetchedAtAlgiers: dual.algiers,
      providers,
      macroIndicators,
      news: combinedNews,
      calendar: finnhub.calendar,
      trackedTopics: TRACKED_TOPICS,
    };

    this.cache = { expiresAt: nowMs + 5 * 60_000, payload };

    if (anyConfigured) {
      analysisJournal.record({
        timeframe: null,
        eventType: 'NEWS_FETCH',
        status: status === 'ERROR' ? 'ERROR' : 'OK',
        provider: providers.filter((p) => p.configured).map((p) => p.name).join(', '),
        publishAllowed: status === 'AVAILABLE' || status === 'PARTIAL',
        summary: `Economic news fetch completed (${combinedNews.length} headlines, ${finnhub.calendar.length} events).`,
      });
    }

    return payload;
  }
}
