import { el } from './dom.ts';
import { NOVEXIA_BRAND } from '../config/brand.ts';
import type { AuthSessionPayload } from '../saas/types.ts';

export function renderWelcomeScreen(options: {
  session: AuthSessionPayload;
  goldBalance: number;
  onContinue: () => void;
  onOpenAdmin?: () => void;
}): HTMLElement {
  const { session } = options;
  const isAdmin = session.user.role === 'ADMIN';
  const displayName = session.profile.displayName || session.user.fullName;

  const page = el(
    'div',
    'relative min-h-screen bg-[#05070B] text-[#F8FAFC] flex items-center justify-center px-4 py-10 overflow-hidden',
  );

  // Subtle ambient halo
  const halo = el(
    'div',
    'pointer-events-none absolute w-[680px] h-[680px] rounded-full blur-3xl nx-gold-aura',
  );
  halo.style.top = '50%';
  halo.style.left = '50%';
  halo.style.transform = 'translate(-50%, -50%)';
  page.appendChild(halo);

  const card = el(
    'section',
    'relative z-10 w-full max-w-2xl rounded-3xl p-7 sm:p-10 nx-glass-panel nx-anim-panel space-y-6 text-center',
  );

  // Emblem
  const emblem = document.createElement('img');
  emblem.src = '/icon.svg';
  emblem.alt = NOVEXIA_BRAND.name;
  emblem.className = 'w-16 h-16 mx-auto rounded-2xl border border-[#D4AF37]/40 shadow-lg nx-anim-logo';

  const titles = el('div', 'space-y-2');
  titles.append(
    el(
      'h1',
      'font-[Manrope] text-2xl sm:text-4xl font-extrabold tracking-[0.14em] nx-gold-text',
      NOVEXIA_BRAND.welcomeHeadline,
    ),
    el(
      'div',
      'flex flex-wrap items-center justify-center gap-3 text-[11px] sm:text-xs font-mono tracking-[0.18em] text-[#CBD5E1]',
    ),
  );
  const pillarsRow = titles.lastChild as HTMLElement;
  pillarsRow.append(
    el('span', 'text-[#F0D98A]', NOVEXIA_BRAND.welcomePillars[0]),
    el('span', 'text-white/25', '•'),
    el('span', 'text-[#F0D98A]', NOVEXIA_BRAND.welcomePillars[1]),
  );

  // User account snapshot
  const acct = el(
    'div',
    'rounded-2xl border border-white/[0.08] bg-[#05070B]/70 px-5 py-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-left',
  );
  const cell = (label: string, val: string, valCls = 'text-white') => {
    const d = el('div', 'space-y-0.5 min-w-0');
    d.append(
      el('div', 'text-[10px] uppercase tracking-wider text-[#94A3B8]', label),
      el('div', `text-xs sm:text-sm font-semibold truncate ${valCls}`, val),
    );
    return d;
  };
  acct.append(
    cell('Account', displayName, 'text-white'),
    cell('Email', session.user.email, 'text-[#CBD5E1] font-mono'),
    cell(
      'Status & GOLD',
      isAdmin
        ? 'ADMIN · UNLIMITED'
        : `${session.subscription.isPremiumActive ? 'PREMIUM' : 'STANDARD'} · ${options.goldBalance} GOLD`,
      'text-[#F0D98A]',
    ),
  );

  // Available modules grid
  const mods = el('div', 'grid grid-cols-1 sm:grid-cols-3 gap-3 text-left');
  const modCard = (title: string, desc: string) => {
    const m = el(
      'div',
      'rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-1',
    );
    m.append(
      el('div', 'text-xs font-bold text-[#F0D98A]', title),
      el('div', 'text-[11px] text-[#94A3B8] leading-snug', desc),
    );
    return m;
  };
  mods.append(
    modCard('XAUUSD AI Engine', 'Live Twelve Data feed & multi-timeframe analysis.'),
    modCard('Crypto Spot Scanner', 'Live Binance public pairs & BUY/SELL/WAIT signals.'),
    modCard('CRYPTOSCAN IA Wallet', 'Non-custodial TRON TRC20 (Nile testnet).'),
  );

  // Actions
  const actions = el('div', 'flex flex-wrap items-center justify-center gap-3 pt-1');
  const enterBtn = el(
    'button',
    'px-7 py-3 rounded-xl nx-gold-btn text-sm font-extrabold cursor-pointer',
    'Enter Dashboard',
  );
  enterBtn.type = 'button';
  enterBtn.addEventListener('click', options.onContinue);
  actions.appendChild(enterBtn);

  if (isAdmin && options.onOpenAdmin) {
    const admBtn = el(
      'button',
      'px-5 py-3 rounded-xl border border-[#D4AF37]/35 bg-[#D4AF37]/10 text-xs font-bold text-[#F0D98A] hover:bg-[#D4AF37]/20 transition cursor-pointer',
      'Open Admin Console',
    );
    admBtn.type = 'button';
    admBtn.addEventListener('click', options.onOpenAdmin);
    actions.appendChild(admBtn);
  }

  card.append(emblem, titles, acct, mods, actions);
  page.appendChild(card);
  return page;
}
