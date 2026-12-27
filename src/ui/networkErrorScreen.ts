import { el } from './dom.ts';
import { createLanguageSelector, t } from '../i18n/index.ts';
import type { NetworkErrorKind } from '../config/apiConfig.ts';

function pickCopy(kind: NetworkErrorKind): { title: string; desc: string; tone: string } {
  if (kind === 'OFFLINE') {
    return {
      title: t('net.titleOffline'),
      desc: t('net.descOffline'),
      tone: 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]',
    };
  }
  if (kind === 'TIMEOUT') {
    return {
      title: t('net.titleTimeout'),
      desc: t('net.descTimeout'),
      tone: 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A]',
    };
  }
  if (kind === 'AUTH_GATE') {
    return {
      title: t('net.titleAuthGate'),
      desc: t('net.descAuthGate'),
      tone: 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]',
    };
  }
  return {
    title: t('net.titleUnreachable'),
    desc: t('net.descUnreachable'),
    tone: 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A]',
  };
}

function createNetworkIconSvg(kind: NetworkErrorKind): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('class', 'w-7 h-7');

  const addPath = (d: string) => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  };

  if (kind === 'OFFLINE') {
    addPath('M2 2l20 20');
    addPath('M8.5 16.5a5 5 0 0 1 7 0');
    addPath('M5 12.8a10 10 0 0 1 5.17-2.69');
    addPath('M19 12.8a10 10 0 0 0-2.16-1.64');
    addPath('M2 8.82a15 15 0 0 1 4.17-2.65');
    addPath('M10.66 5c4.01-.36 8.14.9 11.34 3.76');
    addPath('M12 20h.01');
  } else if (kind === 'TIMEOUT') {
    addPath('M12 6v6l4 2');
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', '12');
    c.setAttribute('cy', '12');
    c.setAttribute('r', '9');
    svg.appendChild(c);
  } else {
    addPath('M12 9v4');
    addPath('M12 17h.01');
    addPath('M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z');
  }
  return svg;
}

export interface NetworkErrorScreenOptions {
  kind: NetworkErrorKind;
  retrying: boolean;
  retryInSec: number | null;
  onRetry: () => void;
}

/**
 * Full-screen dark-gold connection recovery screen shown whenever the backend
 * cannot be reached at startup (offline, DNS failure, timeout, or preview gate).
 * Never exposes raw technical codes, stack traces, or white browser error pages.
 */
export function renderNetworkErrorScreen(options: NetworkErrorScreenOptions): HTMLElement {
  const copy = pickCopy(options.kind);

  const page = el(
    'div',
    'min-h-screen bg-[#06080D] text-[#E6E9EF] flex flex-col justify-between px-4 py-6',
  );
  page.setAttribute('data-network-error-screen', options.kind);

  // Header with brand & language switcher
  const header = el('div', 'w-full max-w-4xl mx-auto flex items-center justify-between gap-3');
  const brand = el('div', 'flex items-center gap-2.5');
  const logo = el(
    'div',
    'w-8 h-8 rounded-lg bg-[#D4AF37] text-[#06080D] font-[Manrope] font-black text-sm flex items-center justify-center',
    'N',
  );
  brand.append(
    logo,
    el('span', 'font-[Manrope] font-extrabold text-sm tracking-[0.06em] text-white', 'CRYPTOSCAN IA SIGNAL TRADING'),
  );
  header.append(brand, createLanguageSelector());
  page.appendChild(header);

  // Centered recovery card
  const main = el('main', 'flex-1 flex items-center justify-center py-10');
  const card = el(
    'div',
    'w-full max-w-md rounded-2xl border border-white/[0.10] bg-[#0D1119] p-6 sm:p-8 text-center shadow-2xl space-y-5',
  );

  const iconWrap = el(
    'div',
    `mx-auto w-14 h-14 rounded-2xl border flex items-center justify-center ${copy.tone}`,
  );
  iconWrap.appendChild(createNetworkIconSvg(options.kind));

  const title = el('h1', 'font-[Manrope] text-xl sm:text-2xl font-extrabold text-white leading-snug', copy.title);
  const desc = el('p', 'text-sm text-[#94A3B8] leading-relaxed', copy.desc);

  const statusLine = el('p', 'text-xs font-mono text-[#F0D98A] min-h-[18px]');
  if (options.retrying) {
    statusLine.textContent = t('net.retrying');
  } else if (options.retryInSec !== null && options.retryInSec > 0) {
    statusLine.textContent = t('net.autoRetry', { sec: String(options.retryInSec) });
  }

  const retryBtn = el(
    'button',
    'w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#D4AF37] hover:bg-[#E2C258] disabled:opacity-60 text-[#06080D] font-[Manrope] text-sm font-extrabold transition cursor-pointer',
    options.retrying ? t('net.retrying') : t('net.retry'),
  );
  retryBtn.type = 'button';
  retryBtn.disabled = options.retrying;
  retryBtn.setAttribute('data-network-retry-btn', '1');
  retryBtn.addEventListener('click', () => {
    if (!options.retrying) options.onRetry();
  });

  card.append(iconWrap, title, desc, statusLine, retryBtn);
  main.appendChild(card);
  page.appendChild(main);

  // Subtle footer
  const footer = el(
    'footer',
    'w-full max-w-4xl mx-auto text-center text-[11px] text-[#475569]',
    '© CRYPTOSCAN IA SIGNAL TRADING — AI Trading & Digital Finance',
  );
  page.appendChild(footer);

  return page;
}
