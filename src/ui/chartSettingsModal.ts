import { el } from './dom.ts';
import {
  DEFAULT_CHART_PREFERENCES,
  type ChartPreferences,
  type TvChartStyle,
} from './chartSettingsStore.ts';

export function renderChartSettingsModal(options: {
  prefs: ChartPreferences;
  onApply: (next: ChartPreferences) => void;
  onClose: () => void;
}): HTMLElement {
  const draft: ChartPreferences = structuredClone(options.prefs);

  const backdrop = el(
    'div',
    'fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4',
  );
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) options.onClose();
  });

  const modal = el(
    'div',
    'w-full max-w-2xl max-h-[90vh] flex flex-col bg-[#11161F] border border-white/[0.12] rounded-xl shadow-2xl overflow-hidden',
  );

  const header = el(
    'div',
    'shrink-0 flex items-center justify-between px-5 py-3.5 bg-[#11161F] border-b border-white/[0.08]',
  );
  header.append(
    el('div', '', undefined),
  );
  const titleWrap = header.firstChild as HTMLElement;
  titleWrap.append(
    el('h2', 'font-[Manrope] text-base font-bold text-[#E6E9EF]', 'Paramètres du Graphique XAUUSD'),
    el('p', 'text-xs text-[#98A2B3]', 'Les modifications s’appliquent instantanément et sont sauvegardées localement.'),
  );
  const closeBtn = el(
    'button',
    'px-2.5 py-1 text-xs rounded border border-white/[0.12] text-[#98A2B3] hover:text-[#E6E9EF] cursor-pointer',
    'Fermer',
  );
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', options.onClose);
  header.appendChild(closeBtn);

  const body = el('div', 'flex-1 overflow-y-auto p-4 sm:p-5 space-y-3.5 text-xs');

  // 1. Style
  const styleSec = el('section', 'space-y-2');
  styleSec.appendChild(el('h3', 'uppercase tracking-wider text-[11px] font-semibold text-[#F0D98A]', '1. Style de graphique'));
  const styleGrid = el('div', 'grid grid-cols-2 sm:grid-cols-4 gap-2');
  const styles: Array<{ id: TvChartStyle; label: string }> = [
    { id: 'candles', label: 'Chandeliers' },
    { id: 'ohlc', label: 'Barres OHLC' },
    { id: 'line', label: 'Ligne' },
    { id: 'area', label: 'Aire' },
  ];
  const styleBtns = new Map<TvChartStyle, HTMLButtonElement>();
  const syncStyleBtns = () => {
    for (const [id, b] of styleBtns.entries()) {
      b.className =
        draft.style === id
          ? 'px-3 py-2 rounded-md border border-[#D4AF37] bg-[#D4AF37]/15 text-[#F0D98A] font-semibold cursor-pointer'
          : 'px-3 py-2 rounded-md border border-white/[0.1] bg-[#0B0E14] text-[#98A2B3] hover:text-[#E6E9EF] cursor-pointer';
    }
  };
  for (const s of styles) {
    const b = el('button', '', s.label);
    b.type = 'button';
    b.addEventListener('click', () => {
      draft.style = s.id;
      syncStyleBtns();
    });
    styleBtns.set(s.id, b);
    styleGrid.appendChild(b);
  }
  syncStyleBtns();
  styleSec.appendChild(styleGrid);

  // 2. Colors
  const colorSec = el('section', 'space-y-2');
  colorSec.appendChild(el('h3', 'uppercase tracking-wider text-[11px] font-semibold text-[#F0D98A]', '2. Couleurs'));
  const colorGrid = el('div', 'grid grid-cols-2 sm:grid-cols-5 gap-3');
  const colorDefs: Array<{ key: keyof ChartPreferences['colors']; label: string }> = [
    { key: 'bullish', label: 'Haussière' },
    { key: 'bearish', label: 'Baissière' },
    { key: 'background', label: 'Fond' },
    { key: 'grid', label: 'Grille' },
    { key: 'text', label: 'Texte' },
  ];
  for (const cd of colorDefs) {
    const lbl = el('label', 'flex flex-col gap-1.5 bg-[#0B0E14] border border-white/[0.08] rounded-md p-2');
    lbl.appendChild(el('span', 'text-[#98A2B3]', cd.label));
    const inp = document.createElement('input');
    inp.type = 'color';
    inp.value = draft.colors[cd.key];
    inp.className = 'w-full h-7 rounded cursor-pointer bg-transparent border-0';
    inp.addEventListener('input', () => {
      draft.colors[cd.key] = inp.value;
    });
    lbl.appendChild(inp);
    colorGrid.appendChild(lbl);
  }
  colorSec.appendChild(colorGrid);

  // Helper for checkbox sections
  const makeCheckboxGroup = <T extends Record<string, boolean>>(
    title: string,
    target: T,
    items: Array<{ key: keyof T; label: string }>,
  ): HTMLElement => {
    const sec = el('section', 'space-y-2');
    sec.appendChild(el('h3', 'uppercase tracking-wider text-[11px] font-semibold text-[#F0D98A]', title));
    const grid = el('div', 'grid grid-cols-2 sm:grid-cols-3 gap-2');
    for (const item of items) {
      const lbl = el('label', 'flex items-center gap-2 bg-[#0B0E14] border border-white/[0.08] rounded-md px-2.5 py-2 cursor-pointer text-[#E6E9EF]');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(target[item.key]);
      cb.className = 'accent-[#D4AF37]';
      cb.addEventListener('change', () => {
        (target as Record<string, boolean>)[item.key as string] = cb.checked;
      });
      lbl.append(cb, el('span', '', item.label));
      grid.appendChild(lbl);
    }
    sec.appendChild(grid);
    return sec;
  };

  const indSec = makeCheckboxGroup('3. Indicateurs techniques', draft.indicators, [
    { key: 'ema', label: 'EMA (20/50/200)' },
    { key: 'sma', label: 'SMA (20/50)' },
    { key: 'bb', label: 'Bollinger Bands' },
    { key: 'vwap', label: 'VWAP' },
    { key: 'ichimoku', label: 'Ichimoku' },
    { key: 'rsi', label: 'RSI (14)' },
    { key: 'macd', label: 'MACD (12/26/9)' },
    { key: 'stochastic', label: 'Stochastic (14/3)' },
    { key: 'adx', label: 'ADX (14)' },
    { key: 'atr', label: 'ATR (14)' },
    { key: 'volume', label: 'Volume (tick)' },
  ]);

  const dispSec = makeCheckboxGroup('4. Affichage & Niveaux', draft.display, [
    { key: 'supportsResistances', label: 'Supports / Résist.' },
    { key: 'orderBlocks', label: 'Order Blocks' },
    { key: 'fvg', label: 'FVG' },
    { key: 'fibonacci', label: 'Fibonacci' },
    { key: 'liquidity', label: 'Zones de liquidité' },
    { key: 'entry', label: 'Ligne Entrée' },
    { key: 'stopLoss', label: 'Ligne Stop Loss' },
    { key: 'takeProfits', label: 'Lignes TP1/TP2/TP3' },
  ]);

  const optSec = makeCheckboxGroup('5. Options du graphique', draft.options, [
    { key: 'gridVisible', label: 'Grille activée' },
    { key: 'autoScale', label: 'Échelle automatique' },
    { key: 'autoScroll', label: 'Auto-scroll live' },
    { key: 'compactMode', label: 'Mode compact' },
    { key: 'showCurrentPriceLine', label: 'Ligne prix actuel' },
  ]);

  body.append(styleSec, colorSec, indSec, dispSec, optSec);

  const footer = el(
    'div',
    'shrink-0 flex flex-wrap items-center justify-between gap-2 px-5 py-3 bg-[#11161F] border-t border-white/[0.08]',
  );
  const resetBtn = el(
    'button',
    'px-3 py-2 text-xs rounded-md border border-white/[0.12] text-[#98A2B3] hover:text-[#E6E9EF] cursor-pointer',
    'Réinitialiser',
  );
  resetBtn.type = 'button';
  resetBtn.addEventListener('click', () => {
    options.onApply(structuredClone(DEFAULT_CHART_PREFERENCES));
    options.onClose();
  });

  const applyBtn = el(
    'button',
    'px-4 py-2 text-xs font-semibold rounded-md bg-[#D4AF37] text-[#0B0E14] hover:bg-[#E5C65C] cursor-pointer',
    'Appliquer & Sauvegarder',
  );
  applyBtn.type = 'button';
  applyBtn.addEventListener('click', () => {
    options.onApply(draft);
    options.onClose();
  });

  footer.append(resetBtn, applyBtn);
  modal.append(header, body, footer);
  backdrop.appendChild(modal);
  return backdrop;
}
