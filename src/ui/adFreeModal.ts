import { el } from './dom.ts';
import { t } from '../i18n/index.ts';
import { AD_FREE_PRICE_USD } from '../saas/types.ts';

/**
 * Displays the official one-time lifetime NOVEXIA AD-FREE purchase modal.
 * Mandatory commercial copy:
 * - Title: NOVEXIA AD-FREE
 * - Price: 15 USD
 * - Label: PAIEMENT UNIQUE — ACCÈS À VIE
 * - Description: Profitez de NOVEXIA sans aucune publicité...
 * - Primary button: SUPPRIMER LES PUBLICITÉS
 * Never displays monthly or annual pricing.
 */
export function openAdFreeModal(options: {
  onProceedToPayment: () => void;
}): () => void {
  const overlay = el(
    'div',
    'fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4',
  );
  overlay.setAttribute('data-adfree-modal', '1');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', t('adfree.title'));

  const card = el(
    'div',
    'relative w-full max-w-lg rounded-3xl border border-[#D4AF37]/50 bg-gradient-to-b from-[#131722] via-[#0D1119] to-[#080B11] p-7 sm:p-8 text-center shadow-2xl shadow-black/80 space-y-5',
  );

  const close = () => {
    window.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  const closeBtn = el(
    'button',
    'absolute top-4 end-4 w-8 h-8 rounded-full border border-white/[0.14] text-[#CBD5E1] hover:text-white hover:border-[#D4AF37]/60 text-base font-bold flex items-center justify-center cursor-pointer transition',
    '×',
  );
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', t('common.close'));
  closeBtn.addEventListener('click', close);
  card.appendChild(closeBtn);

  const badge = el(
    'div',
    'inline-flex items-center px-3.5 py-1.5 rounded-full border border-[#D4AF37]/45 bg-[#D4AF37]/12 text-[#F0D98A] text-[10px] sm:text-[11px] font-extrabold tracking-[0.14em] uppercase',
    t('adfree.badge'),
  );

  const title = el(
    'h2',
    'font-[Manrope] text-2xl sm:text-3xl font-extrabold text-white tracking-tight',
    t('adfree.title'),
  );

  const priceRow = el('div', 'flex items-baseline justify-center gap-2 py-1');
  priceRow.append(
    el('span', 'font-[Manrope] text-5xl font-extrabold text-[#F0D98A] tabular-nums', `${AD_FREE_PRICE_USD}`),
    el('span', 'text-lg font-bold text-white uppercase tracking-wide', 'USD'),
  );

  const desc = el(
    'p',
    'text-sm text-[#CBD5E1] leading-relaxed max-w-md mx-auto',
    t('adfree.desc'),
  );

  const benefits = el(
    'div',
    'rounded-2xl bg-[#06080D]/90 border border-white/[0.08] p-4 text-start space-y-2 text-xs text-[#E2E8F0]',
  );
  for (const item of [
    t('price.f1'),
    t('price.f2'),
    t('price.f3'),
    t('price.f4'),
    t('price.f5'),
  ]) {
    benefits.appendChild(el('div', 'flex items-center gap-2', `✓ ${item}`));
  }

  const netRow = el('div', 'flex flex-wrap justify-center gap-2');
  for (const net of ['TRON TRC20 · 15 USDT', 'BNB BEP20 · 15 USDT', 'ETH ERC20 · 15 USDT']) {
    netRow.appendChild(
      el(
        'span',
        'px-2.5 py-1 rounded-full border border-white/[0.12] bg-white/[0.04] text-[10px] font-mono text-[#CBD5E1]',
        net,
      ),
    );
  }

  const ctaBtn = el(
    'button',
    'w-full py-3.5 px-6 rounded-xl bg-gradient-to-r from-[#F0D98A] via-[#D4AF37] to-[#C29A2B] text-[#06080D] text-sm font-extrabold tracking-wide hover:brightness-110 active:scale-[0.99] transition cursor-pointer shadow-xl shadow-[#D4AF37]/25',
    t('adfree.cta'),
  );
  ctaBtn.type = 'button';
  ctaBtn.setAttribute('data-adfree-cta', '1');
  ctaBtn.addEventListener('click', () => {
    close();
    options.onProceedToPayment();
  });

  const note = el('p', 'text-[11px] text-[#94A3B8]', t('adfree.note'));

  card.append(badge, title, priceRow, desc, benefits, netRow, ctaBtn, note);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  return close;
}
