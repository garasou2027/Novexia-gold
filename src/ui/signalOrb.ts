import type { MarketStance } from '../markets/types.ts';
import { getLanguage } from '../i18n/index.ts';
import { el } from './dom.ts';

function orbLabels(): { bullish: string; bearish: string; neutral: string; engine: string } {
  const lang = getLanguage();
  if (lang === 'en') return { bullish: 'BULLISH', bearish: 'BEARISH', neutral: 'NEUTRAL', engine: 'AI ENGINE' };
  if (lang === 'ar') return { bullish: 'صاعد', bearish: 'هابط', neutral: 'محايد', engine: 'AI ENGINE' };
  if (lang === 'es') return { bullish: 'ALCISTA', bearish: 'BAJISTA', neutral: 'NEUTRO', engine: 'AI ENGINE' };
  if (lang === 'de') return { bullish: 'BULLISCH', bearish: 'BÄRISCH', neutral: 'NEUTRAL', engine: 'AI ENGINE' };
  if (lang === 'ru') return { bullish: 'БЫЧИЙ', bearish: 'МЕДВЕЖИЙ', neutral: 'НЕЙТРАЛЬНО', engine: 'AI ENGINE' };
  if (lang === 'zh') return { bullish: '看涨', bearish: '看跌', neutral: '中性', engine: 'AI ENGINE' };
  return { bullish: 'HAUSSIER', bearish: 'BAISSIER', neutral: 'NEUTRE', engine: 'AI ENGINE' };
}

function makeWingBadge(options: {
  side: 'left' | 'right';
  label: string;
  active: boolean;
  sublabel?: string;
  compact?: boolean;
}): HTMLElement {
  const isBull = options.side === 'left';
  const activeCls = isBull ? 'nx-wing-bullish-active' : 'nx-wing-bearish-active';
  const idleCls = isBull ? 'nx-wing-bullish-idle' : 'nx-wing-bearish-idle';
  const wing = el(
    'div',
    `nx-wing flex flex-col items-center justify-center rounded-2xl border backdrop-blur-sm ${
      options.compact ? 'min-w-[82px] px-2.5 py-2' : 'min-w-[104px] sm:min-w-[128px] px-3.5 py-3'
    } ${options.active ? activeCls : idleCls}`,
  );
  wing.setAttribute('data-orb-wing', isBull ? 'bullish' : 'bearish');
  wing.setAttribute('data-active', options.active ? 'true' : 'false');

  const dotRow = el('div', 'flex items-center gap-1.5');
  const dot = el(
    'span',
    `rounded-full ${options.compact ? 'w-1.5 h-1.5' : 'w-2 h-2'} ${
      options.active
        ? isBull
          ? 'bg-[#34D399] shadow-[0_0_10px_#34D399] animate-pulse'
          : 'bg-[#F87171] shadow-[0_0_10px_#F87171] animate-pulse'
        : isBull
          ? 'bg-[#10B981]/60'
          : 'bg-[#EF4444]/60'
    }`,
  );
  const arrow = el(
    'span',
    options.compact ? 'text-[10px] font-bold' : 'text-xs font-bold',
    isBull ? '▲' : '▼',
  );
  dotRow.append(dot, arrow);

  wing.append(
    dotRow,
    el(
      'span',
      `font-[Manrope] font-extrabold tracking-[0.12em] uppercase mt-1 ${
        options.compact ? 'text-[9px]' : 'text-[11px] sm:text-xs'
      }`,
      options.label,
    ),
  );
  if (options.sublabel && !options.compact) {
    wing.append(el('span', 'text-[10px] font-mono opacity-80 mt-0.5', options.sublabel));
  }
  return wing;
}

/**
 * Reusable GPU-friendly tri-indicator central orb:
 *   [ HAUSSIER (green) ] — [ NOVEXIA AI ENGINE (gold/neutral) ] — [ BAISSIER (red) ]
 */
export function createTriIndicatorOrb(options: {
  stance: MarketStance;
  symbol: string;
  priceText?: string;
  timeframe?: string;
  loading?: boolean;
  justCompleted?: boolean;
  bullishCount?: number;
  bearishCount?: number;
  centerLabel?: string;
  trendHeaderLabel?: string;
  compact?: boolean;
  existingCore?: HTMLElement;
}): HTMLElement {
  const lbl = orbLabels();
  const isBull = !options.loading && options.stance === 'BULLISH';
  const isBear = !options.loading && options.stance === 'BEARISH';

  const row = el(
    'div',
    `nx-orb-stage flex items-center justify-center ${
      options.compact ? 'gap-2.5 sm:gap-3 w-full' : 'gap-3 sm:gap-6 md:gap-8 w-full flex-wrap sm:flex-nowrap'
    }`,
  );
  row.setAttribute('data-orb-stance', options.loading ? 'LOADING' : options.stance);
  if (options.trendHeaderLabel) {
    row.setAttribute('data-market-trend', options.trendHeaderLabel);
  }

  const leftWing = makeWingBadge({
    side: 'left',
    label: lbl.bullish,
    active: isBull,
    sublabel: options.bullishCount !== undefined ? `${options.bullishCount} signaux` : undefined,
    compact: options.compact,
  });

  const rightWing = makeWingBadge({
    side: 'right',
    label: lbl.bearish,
    active: isBear,
    sublabel: options.bearishCount !== undefined ? `${options.bearishCount} signaux` : undefined,
    compact: options.compact,
  });

  let centerEl: HTMLElement;
  if (options.existingCore) {
    centerEl = options.existingCore;
  } else {
    const sizeCls = options.compact ? 'w-32 h-32 sm:w-36 sm:h-36' : 'w-44 h-44 sm:w-52 sm:h-52';
    const stage = el('div', `relative ${sizeCls} flex items-center justify-center shrink-0`);

    stage.appendChild(
      el(
        'div',
        `absolute inset-[-14px] rounded-full blur-xl pointer-events-none ${
          isBull ? 'nx-orb-aura-bull' : isBear ? 'nx-orb-aura-bear' : 'nx-orb-aura-neutral'
        }`,
      ),
    );

    if (options.loading) {
      stage.append(
        el('div', 'absolute inset-0 rounded-full border-2 border-[#F0D98A]/60 novexia-pulse-ring'),
        el('div', 'absolute inset-0 rounded-full border border-[#38BDF8]/45 novexia-pulse-ring-delayed'),
      );
    } else if (options.justCompleted) {
      stage.appendChild(
        el(
          'div',
          `absolute inset-0 rounded-full border-2 pointer-events-none nx-orb-complete-ring ${
            isBull ? 'border-[#34D399]' : isBear ? 'border-[#F87171]' : 'border-[#F0D98A]'
          }`,
        ),
      );
    }

    const orbit = el('div', 'absolute inset-1.5 rounded-full border border-dashed border-[#D4AF37]/45 novexia-orbit-reverse');
    orbit.append(
      el(
        'span',
        `absolute -top-1 left-1/2 -translate-x-1/2 w-2 h-2 rounded-full ${
          isBull
            ? 'bg-[#34D399] shadow-[0_0_10px_#34D399]'
            : isBear
              ? 'bg-[#F87171] shadow-[0_0_10px_#F87171]'
              : 'bg-[#F0D98A] shadow-[0_0_10px_#F0D98A]'
        }`,
      ),
    );

    const sweepCls = options.loading
      ? 'novexia-radar-sweep'
      : isBull
        ? 'nx-sweep-bull'
        : isBear
          ? 'nx-sweep-bear'
          : 'novexia-radar-sweep-idle';

    stage.append(
      el('div', 'absolute inset-0 rounded-full border border-[#D4AF37]/25'),
      orbit,
      el('div', `absolute inset-2 rounded-full ${sweepCls}`),
    );

    const coreSize = options.compact ? 'w-[92px] h-[92px] sm:w-24 sm:h-24' : 'w-28 h-28 sm:w-32 sm:h-32';
    const borderCls = isBull
      ? 'border-[#34D399]/80'
      : isBear
        ? 'border-[#F87171]/80'
        : 'border-[#F0D98A]/65';
    const core = el(
      'div',
      `relative z-10 ${coreSize} rounded-full bg-gradient-to-b from-[#131926] to-[#080B12] border ${borderCls} flex flex-col items-center justify-center text-center novexia-core-luminous px-1`,
    );

    const stateText =
      options.centerLabel ??
      (options.loading ? '…' : isBull ? lbl.bullish : isBear ? lbl.bearish : lbl.neutral);
    const stateColor = options.loading
      ? 'text-[#F0D98A]'
      : isBull
        ? 'text-[#6EE7B7]'
        : isBear
          ? 'text-[#FCA5A5]'
          : 'text-[#F0D98A]';

    core.append(
      el('span', 'text-[8px] font-mono tracking-[0.16em] uppercase text-[#F0D98A]/90', lbl.engine),
      el(
        'span',
        `font-[Manrope] font-extrabold tracking-tight text-white mt-0.5 truncate max-w-full ${
          options.compact ? 'text-[11px]' : 'text-sm sm:text-base'
        }`,
        options.symbol,
      ),
      el('span', `text-[9px] sm:text-[10px] font-mono font-bold mt-0.5 ${stateColor}`, stateText),
    );
    if (options.priceText && !options.compact) {
      core.append(el('span', 'text-[10px] font-mono tabular-nums text-[#E2E8F0] mt-0.5', options.priceText));
    }
    if (options.timeframe && !options.compact) {
      core.append(el('span', 'text-[9px] font-mono text-[#64748B]', options.timeframe));
    }
    stage.appendChild(core);
    centerEl = stage;
  }

  row.append(leftWing, centerEl, rightWing);
  return row;
}
