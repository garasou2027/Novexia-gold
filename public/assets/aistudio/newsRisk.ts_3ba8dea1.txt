import type { ApiNewsResponse } from '../../src/xauusd/types.ts';
import type { NewsRiskAssessment } from '../../src/xauusd/analysisTypes.ts';

const MAJOR_TOPICS = new Set(['FOMC', 'FED', 'CPI', 'PCE', 'NFP', 'INTEREST_RATES', 'GEOPOLITICS']);

/**
 * Evaluates macro/news risk for XAUUSD, strictly separating published facts,
 * forecasts, interpretations, and potential risks without claiming certainty.
 */
export function assessNewsRisk(
  newsResponse: ApiNewsResponse | null,
  blockWindowMinutes = 30,
  nowMs = Date.now(),
): NewsRiskAssessment {
  if (!newsResponse || newsResponse.status === 'NEWS FEED NOT CONFIGURED') {
    return {
      level: 'UNKNOWN',
      blockNewSetups: false,
      activeEvents: [],
      factsPublished: [],
      forecasts: [],
      interpretations: [],
      potentialRisks: [
        'External economic calendar/news feed is not configured; check Fed, CPI, PCE, NFP, and FOMC schedule manually before entering any trade.',
      ],
      disclaimer:
        'Macro reaction of XAUUSD cannot be predicted with certainty. Unconfigured feeds are flagged transparently as UNKNOWN risk.',
    };
  }

  const factsPublished: string[] = [];
  const forecasts: string[] = [];
  const interpretations: string[] = [];
  const potentialRisks: string[] = [];
  const activeEvents: NewsRiskAssessment['activeEvents'] = [];

  let blackoutTriggered = false;
  let elevatedRisk = false;

  for (const ind of newsResponse.macroIndicators) {
    if (ind.status === 'AVAILABLE' && ind.value !== null) {
      factsPublished.push(
        `${ind.label} (${ind.seriesId}): ${ind.value} ${ind.unit}${ind.previousValue !== null ? ` vs prior ${ind.previousValue} ${ind.unit}` : ''} (${ind.latestDate ?? 'date n/a'}).`,
      );
    }
  }

  for (const ev of newsResponse.calendar) {
    const evMs = Date.parse(ev.scheduledAtUtc.replace(' UTC', 'Z'));
    const minutesDiff = Number.isFinite(evMs) ? Math.abs(evMs - nowMs) / 60_000 : Infinity;
    const isMajor = ev.impact === 'HIGH' || MAJOR_TOPICS.has(ev.category);

    if (isMajor && minutesDiff <= 180) {
      elevatedRisk = true;
      activeEvents.push({
        title: ev.title,
        impact: ev.impact,
        category: ev.category,
        scheduledAtUtc: ev.scheduledAtUtc,
        scheduledAtAlgiers: ev.scheduledAtAlgiers,
        actual: ev.actual,
        forecast: ev.forecast,
        previous: ev.previous,
      });
      if (minutesDiff <= blockWindowMinutes) {
        blackoutTriggered = true;
        potentialRisks.push(
          `HIGH-IMPACT BLACKOUT: "${ev.title}" scheduled within ${blockWindowMinutes}m window (${ev.scheduledAtUtc} / ${ev.scheduledAtAlgiers}). Spread spikes and whipsaws possible.`,
        );
      }
    }

    if (ev.actual !== null) {
      factsPublished.push(`Released: ${ev.title} = ${ev.actual} (${ev.scheduledAtUtc}).`);
    }
    if (ev.forecast !== null) {
      forecasts.push(`Consensus forecast: ${ev.title} = ${ev.forecast} (prior ${ev.previous ?? 'n/a'}).`);
    }
  }

  for (const item of newsResponse.news.slice(0, 6)) {
    if (item.impact === 'HIGH' && item.categories.some((c) => MAJOR_TOPICS.has(c))) {
      elevatedRisk = true;
      interpretations.push(
        `Headline (${item.source}, ${item.publishedAtUtc}): ${item.title}`,
      );
    }
  }

  if (interpretations.length > 0) {
    potentialRisks.push(
      'Active high-impact macro/geopolitical headlines may induce sudden XAUUSD repricing independent of technical levels.',
    );
  }

  // Sans calendrier, on ne peut pas affirmer que le risque est faible.
  const calendarMissing = newsResponse.calendar.length === 0;
  if (calendarMissing) {
    potentialRisks.push('Economic calendar unavailable: check CPI, NFP and FOMC times manually before entering.');
  }

  return {
    level: blackoutTriggered ? 'BLACKOUT' : elevatedRisk ? 'ELEVATED' : calendarMissing ? 'UNKNOWN' : 'LOW',
    blockNewSetups: blackoutTriggered,
    activeEvents,
    factsPublished,
    forecasts,
    interpretations,
    potentialRisks,
    disclaimer:
      'Separates published facts from forecasts and commentary. No macro event guarantees XAUUSD direction.',
  };
}
