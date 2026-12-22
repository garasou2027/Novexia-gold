import { el } from './dom.ts';
import type { PublicOverviewDto } from '../services/saasApi.ts';

export function renderLandingPage(options: {
  overview: PublicOverviewDto | null;
  onLogin: () => void;
  onRegister: () => void;
  onSubscribe: () => void;
  onOpenAdmin: () => void;
}): HTMLElement {
  const root = el('div', 'min-h-screen bg-[#06080D] text-[#F8FAFC] flex flex-col overflow-x-clip');
  const dlData = options.overview?.appDistribution;
  const siteConfigured = Boolean(dlData?.officialSiteConfigured && dlData.officialSiteUrl);

  // ── Header (3 clean zones, single line) ────────────────────────────
  const header = el(
    'header',
    'sticky top-0 z-30 h-16 bg-[#06080D]/90 backdrop-blur-md border-b border-white/[0.08] px-4 sm:px-8 flex items-center justify-between gap-3 sm:gap-4',
  );

  const brand = el('div', 'flex items-center gap-2.5 shrink-0');
  const mark = el(
    'div',
    'w-8 h-8 rounded-lg bg-gradient-to-br from-[#F4DF8F] via-[#D4AF37] to-[#8C6B14] flex items-center justify-center text-[#06080D] font-extrabold text-sm shadow-lg shadow-[#D4AF37]/25',
    'N',
  );
  const brandText = el('div', 'flex flex-col leading-none');
  brandText.append(
    el('span', 'font-[Manrope] font-extrabold tracking-[0.08em] text-sm sm:text-base text-white whitespace-nowrap', 'NOVEXIA GOLD IA'),
    el('span', 'text-[10px] tracking-[0.18em] uppercase text-[#F0D98A]', 'XAUUSD PREMIUM'),
  );
  brand.append(mark, brandText);

  const nav = el('nav', 'hidden md:flex items-center gap-4 lg:gap-6 text-xs lg:text-sm text-[#CBD5E1]');
  const scrollLink = (label: string, targetId: string) => {
    const a = el('a', 'hover:text-[#F0D98A] transition-colors whitespace-nowrap cursor-pointer', label);
    a.setAttribute('href', `#${targetId}`);
    a.addEventListener('click', (e) => {
      e.preventDefault();
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth' });
    });
    return a;
  };
  let officialNavEl: HTMLElement;
  if (siteConfigured && dlData) {
    officialNavEl = el(
      'a',
      'inline-flex items-center gap-1.5 text-[#F0D98A] hover:text-white transition-colors whitespace-nowrap cursor-pointer font-semibold',
      'Site Officiel ↗',
    );
    officialNavEl.setAttribute('href', dlData.officialSiteUrl);
    officialNavEl.setAttribute('target', '_blank');
    officialNavEl.setAttribute('rel', 'noopener noreferrer');
  } else {
    officialNavEl = scrollLink('Télécharger', 'download');
  }
  nav.append(
    scrollLink('Fonctionnalités', 'features'),
    scrollLink('Intelligence IA', 'ai-engine'),
    scrollLink('Tarif 9 USD', 'pricing'),
    officialNavEl,
  );

  const actions = el('div', 'flex items-center gap-2 shrink-0');
  if (siteConfigured && dlData) {
    const mobileSiteLink = el(
      'a',
      'md:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border border-[#D4AF37]/40 text-[#F0D98A] hover:bg-[#D4AF37]/10 transition cursor-pointer shrink-0',
    );
    mobileSiteLink.setAttribute('href', dlData.officialSiteUrl);
    mobileSiteLink.setAttribute('target', '_blank');
    mobileSiteLink.setAttribute('rel', 'noopener noreferrer');
    mobileSiteLink.setAttribute('aria-label', 'Site Officiel NOVEXIA GOLD IA');
    mobileSiteLink.setAttribute('title', 'Site Officiel');
    const globeSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    globeSvg.setAttribute('viewBox', '0 0 24 24');
    globeSvg.setAttribute('fill', 'none');
    globeSvg.setAttribute('stroke', 'currentColor');
    globeSvg.setAttribute('stroke-width', '1.8');
    globeSvg.setAttribute('stroke-linecap', 'round');
    globeSvg.setAttribute('stroke-linejoin', 'round');
    globeSvg.setAttribute('class', 'w-4 h-4');
    for (const d of [
      'M12 2a10 10 0 1 0 0 20a10 10 0 0 0 0-20Z',
      'M2 12h20',
      'M12 2a15.3 15.3 0 0 1 4 10a15.3 15.3 0 0 1-4 10a15.3 15.3 0 0 1-4-10a15.3 15.3 0 0 1 4-10Z',
    ]) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      globeSvg.appendChild(p);
    }
    mobileSiteLink.appendChild(globeSvg);
    actions.appendChild(mobileSiteLink);
  }
  const loginBtn = el(
    'button',
    'px-3 sm:px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg border border-white/[0.16] text-white hover:border-[#D4AF37]/60 hover:text-[#F0D98A] transition whitespace-nowrap cursor-pointer',
    'CONNEXION',
  );
  loginBtn.type = 'button';
  loginBtn.addEventListener('click', options.onLogin);

  const signupBtn = el(
    'button',
    'hidden sm:inline-flex px-4 py-2 text-xs sm:text-sm font-bold rounded-lg bg-[#D4AF37] text-[#06080D] hover:bg-[#E5C65C] transition whitespace-nowrap cursor-pointer shadow-lg shadow-[#D4AF37]/20',
    'CRÉER UN COMPTE',
  );
  signupBtn.type = 'button';
  signupBtn.addEventListener('click', options.onRegister);

  actions.append(loginBtn, signupBtn);
  header.append(brand, nav, actions);
  root.appendChild(header);

  // ── Hero Section with Animated AI Presentation ─────────────────────
  const hero = el(
    'section',
    'relative overflow-hidden px-4 sm:px-8 pt-14 pb-20 sm:pt-20 sm:pb-24 max-w-7xl w-full mx-auto',
  );
  const ambient = el(
    'div',
    'pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[780px] h-[380px] rounded-full bg-[#D4AF37]/10 blur-[110px]',
  );
  hero.appendChild(ambient);

  const heroGrid = el('div', 'relative grid grid-cols-1 lg:grid-cols-12 gap-12 items-center');

  const left = el('div', 'lg:col-span-7 space-y-6 text-center lg:text-left');
  left.append(
    el(
      'div',
      'inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-[#D4AF37]/35 bg-[#D4AF37]/10 text-[#F0D98A] text-[10px] sm:text-[11px] font-semibold tracking-[0.1em] sm:tracking-[0.14em] uppercase whitespace-nowrap',
      '● Intelligence Quantitative XAUUSD',
    ),
    el(
      'h1',
      'font-[Manrope] text-3xl sm:text-5xl xl:text-[56px] font-extrabold tracking-tight leading-[1.08] text-white',
      'Analysez l’or XAUUSD avec une précision institutionnelle.',
    ),
    el(
      'p',
      'text-base sm:text-lg text-[#CBD5E1] max-w-2xl mx-auto lg:mx-0 leading-relaxed',
      'NOVEXIA GOLD IA combine analyse multi-timeframes (D1 à M1), structure de marché, générateur de signaux BUY / SELL / PATIENTER et calcul exact Entry, Stop Loss et Take Profit 1–3.',
    ),
  );

  const ctaRow = el('div', 'flex flex-wrap items-center justify-center lg:justify-start gap-3 pt-2');
  const subCta = el(
    'button',
    'px-7 py-3.5 text-sm font-extrabold tracking-wide rounded-xl bg-gradient-to-r from-[#F0D98A] via-[#D4AF37] to-[#C29A2B] text-[#06080D] hover:brightness-110 active:scale-[0.98] transition cursor-pointer shadow-xl shadow-[#D4AF37]/25',
    "S'ABONNER — 9 USD / MOIS",
  );
  subCta.type = 'button';
  subCta.addEventListener('click', options.onSubscribe);

  const regCta = el(
    'button',
    'px-6 py-3.5 text-sm font-semibold rounded-xl border border-white/[0.18] text-white hover:border-[#D4AF37]/60 hover:text-[#F0D98A] transition cursor-pointer',
    'CRÉER UN COMPTE',
  );
  regCta.type = 'button';
  regCta.addEventListener('click', options.onRegister);

  const loginCta = el(
    'button',
    'px-5 py-3.5 text-sm font-medium text-[#94A3B8] hover:text-white transition cursor-pointer',
    'Déjà membre ? Connexion →',
  );
  loginCta.type = 'button';
  loginCta.addEventListener('click', options.onLogin);

  ctaRow.append(subCta, regCta, loginCta);
  left.appendChild(ctaRow);

  const trustRow = el('div', 'flex flex-wrap items-center justify-center lg:justify-start gap-x-6 gap-y-2 pt-3 text-xs text-[#94A3B8]');
  trustRow.append(
    el('span', '', '✓ USDT TRC20 · BEP20 · ERC20'),
    el('span', '', '✓ Validation blockchain serveur'),
    el('span', '', '✓ Analyse seule — zéro connexion courtier'),
  );
  left.appendChild(trustRow);

  // Right: Animated AI Presentation Orb + Illustrative Signal Card
  const right = el('div', 'lg:col-span-5 flex flex-col items-center');
  const orbWrap = el(
    'div',
    'relative w-full max-w-[390px] rounded-2xl border border-[#D4AF37]/30 bg-gradient-to-b from-[#11151E] to-[#090C12] p-6 shadow-2xl shadow-black/60',
  );

  const radarStage = el('div', 'relative mx-auto w-44 h-44 flex items-center justify-center mb-5');
  radarStage.append(
    el('div', 'absolute inset-0 rounded-full border border-[#D4AF37]/20'),
    el('div', 'absolute inset-3 rounded-full border border-dashed border-[#D4AF37]/30 novexia-radar-sweep'),
    el('div', 'absolute inset-6 rounded-full border border-[#D4AF37]/40 novexia-pulse-ring'),
  );
  const core = el(
    'div',
    'relative z-10 w-28 h-28 rounded-full bg-[#0A0D14] border border-[#D4AF37]/60 flex flex-col items-center justify-center text-center shadow-inner',
  );
  core.append(
    el('span', 'text-[10px] font-mono tracking-widest uppercase text-[#F0D98A]', 'AI ENGINE'),
    el('span', 'font-[Manrope] text-lg font-extrabold text-white mt-0.5', 'XAUUSD'),
    el('span', 'text-[10px] text-[#94A3B8] mt-0.5', '15 vérifications'),
  );
  radarStage.appendChild(core);
  orbWrap.appendChild(radarStage);

  const sampleList = el('div', 'space-y-2.5 text-xs font-mono');
  const row = (lbl: string, val: string, valCls: string) => {
    const r = el('div', 'flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-[#06080D]/80 border border-white/[0.06]');
    r.append(el('span', 'text-[#94A3B8] shrink-0', lbl), el('span', `font-semibold text-right whitespace-nowrap text-[11px] ${valCls}`, val));
    return r;
  };
  sampleList.append(
    row('Verdicts', 'BUY · SELL · PATIENTER', 'text-[#F0D98A]'),
    row('Niveaux', 'Entry · SL · TP1 · TP2 · TP3', 'text-white'),
    row('Timeframes', 'M1 · M5 · M15 · H1 · H4 · D1', 'text-[#CBD5E1]'),
    row('Accès membre', '9 USD / 30 jours', 'text-[#34D399]'),
  );
  orbWrap.appendChild(sampleList);
  orbWrap.appendChild(
    el('p', 'text-[10px] text-center text-[#64748B] mt-3', 'Aperçu fonctionnel. Les prix et signaux réels sont réservés aux membres actifs.'),
  );

  right.appendChild(orbWrap);
  heroGrid.append(left, right);
  hero.appendChild(heroGrid);
  root.appendChild(hero);

  // ── Download & Official Site Section (Right below Hero, before Pricing) ──
  const dlSec = el(
    'section',
    'relative overflow-hidden scroll-mt-16 px-4 sm:px-8 py-16 max-w-7xl w-full mx-auto border-t border-[#D4AF37]/20',
  );
  dlSec.id = 'download';
  const dlGlow = el(
    'div',
    'pointer-events-none absolute top-10 left-1/2 -translate-x-1/2 w-[620px] h-[220px] rounded-full bg-[#D4AF37]/8 blur-[100px]',
  );
  dlSec.appendChild(dlGlow);

  const dlHead = el('div', 'relative text-center mb-10 space-y-2');
  dlHead.append(
    el(
      'p',
      'text-[11px] font-semibold tracking-[0.18em] uppercase text-[#F0D98A]',
      'Accès Officiel Multi-Supports',
    ),
    el(
      'h2',
      'font-[Manrope] text-2xl sm:text-4xl font-extrabold tracking-tight text-white text-balance',
      'TÉLÉCHARGEZ NOVEXIA GOLD IA',
    ),
    el(
      'p',
      'text-sm text-[#94A3B8] max-w-2xl mx-auto',
      'Installez l’application officielle Android ou accédez directement au site officiel depuis votre navigateur.',
    ),
  );
  dlSec.appendChild(dlHead);

  const dlGrid = el('div', 'relative grid grid-cols-1 lg:grid-cols-2 gap-6');

  const makeSvgIcon = (markup: string): HTMLElement => {
    const iconBox = el(
      'div',
      'w-12 h-12 rounded-xl bg-gradient-to-br from-[#D4AF37]/25 to-[#D4AF37]/5 border border-[#D4AF37]/40 flex items-center justify-center text-[#F0D98A] shrink-0 shadow-lg shadow-[#D4AF37]/10',
    );
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'w-6 h-6');
    const paths = markup.split('|');
    for (const d of paths) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    iconBox.appendChild(svg);
    return iconBox;
  };

  // CARTE 1 — APPLICATION ANDROID (APK)
  const apkCard = el(
    'article',
    'group relative rounded-2xl border border-[#D4AF37]/30 bg-gradient-to-b from-[#11151E] to-[#080B11] p-6 sm:p-8 flex flex-col justify-between gap-6 hover:border-[#D4AF37]/60 hover:-translate-y-0.5 transition-all duration-300 shadow-xl shadow-black/50',
  );
  const apkTop = el('div', 'space-y-4');
  const apkHeadRow = el('div', 'flex flex-wrap items-start justify-between gap-3');
  const apkTitleWrap = el('div', 'flex items-center gap-3.5');
  apkTitleWrap.appendChild(
    makeSvgIcon(
      'M7 10v7a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-7|M7 10h10a5 5 0 0 0-10 0Z|M9 4l1 2|M15 4l-1 2|M4.5 11v4|M19.5 11v4|M9.5 18v3|M14.5 18v3',
    ),
  );
  const apkTitles = el('div', '');
  apkTitles.append(
    el('p', 'text-[10px] font-semibold tracking-[0.16em] uppercase text-[#F0D98A]', 'Application Android'),
    el('h3', 'font-[Manrope] text-lg sm:text-xl font-extrabold text-white', 'NOVEXIA GOLD IA APK'),
  );
  apkTitleWrap.appendChild(apkTitles);

  const apkAvailable = Boolean(dlData?.apkAvailable && dlData.apkDownloadUrl);
  apkHeadRow.append(
    apkTitleWrap,
    el(
      'span',
      `px-2.5 py-1 rounded-full text-[10px] font-bold border whitespace-nowrap ${
        apkAvailable
          ? 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]'
          : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]'
      }`,
      apkAvailable ? 'OFFICIEL · DISPONIBLE' : 'EN ATTENTE',
    ),
  );
  apkTop.append(
    apkHeadRow,
    el(
      'p',
      'text-sm text-[#CBD5E1] leading-relaxed',
      'Téléchargez notre application officielle Android et profitez de NOVEXIA GOLD IA depuis votre téléphone.',
    ),
  );

  // Metadata grid (Version, Taille, Date, Nom officiel)
  const metaGrid = el('div', 'grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs');
  const metaBox = (label: string, val: string) => {
    const b = el('div', 'min-w-0 rounded-xl bg-[#06080D]/90 border border-white/[0.08] px-3 py-2.5');
    b.append(
      el('div', 'text-[10px] text-[#94A3B8]', label),
      el('div', 'font-mono font-semibold text-white mt-0.5 truncate', val || '—'),
    );
    return b;
  };
  metaGrid.append(
    metaBox('Version', dlData?.apkVersion || '—'),
    metaBox('Taille', dlData?.apkSizeLabel || '—'),
    metaBox('Mise à jour', dlData?.apkUpdatedAt || '—'),
  );
  apkTop.appendChild(metaGrid);

  if (dlData?.apkOfficialFileName || dlData?.apkSha256) {
    const secInfo = el('div', 'rounded-xl bg-[#06080D]/70 border border-white/[0.06] px-3.5 py-2.5 space-y-1 text-[11px] font-mono');
    if (dlData.apkOfficialFileName) {
      secInfo.appendChild(
        el('div', 'text-[#CBD5E1] break-all', `Fichier : ${dlData.apkOfficialFileName}`),
      );
    }
    if (dlData.apkSha256) {
      const shaRow = el('div', 'flex items-center justify-between gap-2 text-[10px] text-[#94A3B8]');
      shaRow.appendChild(el('span', 'truncate', `SHA-256 : ${dlData.apkSha256}`));
      const cpSha = el('button', 'text-[#F0D98A] font-semibold hover:underline cursor-pointer shrink-0', 'Copier');
      cpSha.type = 'button';
      cpSha.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(dlData.apkSha256);
          cpSha.textContent = 'Copié ✓';
          setTimeout(() => (cpSha.textContent = 'Copier'), 1800);
        } catch {
          cpSha.textContent = 'Erreur';
        }
      });
      shaRow.appendChild(cpSha);
      secInfo.appendChild(shaRow);
    }
    apkTop.appendChild(secInfo);
  }

  if (dlData?.apkChangelog) {
    apkTop.appendChild(
      el('p', 'text-xs text-[#94A3B8] border-l-2 border-[#D4AF37]/50 pl-3', `Notes : ${dlData.apkChangelog}`),
    );
  }

  const apkFoot = el('div', 'space-y-2.5');
  if (apkAvailable && dlData) {
    const dlLink = el(
      'a',
      'w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-gradient-to-r from-[#F0D98A] via-[#D4AF37] to-[#C29A2B] text-[#06080D] text-xs sm:text-sm font-extrabold tracking-wide hover:brightness-110 active:scale-[0.98] transition shadow-xl shadow-[#D4AF37]/20',
      "TÉLÉCHARGER L'APPLICATION APK",
    );
    dlLink.setAttribute('href', dlData.apkDownloadUrl);
    dlLink.setAttribute('download', dlData.apkOfficialFileName || 'novexia-gold-ia-official.apk');
    dlLink.setAttribute('rel', 'noopener noreferrer');
    apkFoot.appendChild(dlLink);
  } else {
    const disabledBtn = el(
      'button',
      'w-full inline-flex items-center justify-center px-6 py-3.5 rounded-xl bg-white/[0.06] border border-white/[0.12] text-[#94A3B8] text-xs sm:text-sm font-bold cursor-not-allowed',
      "TÉLÉCHARGER L'APPLICATION APK",
    );
    disabledBtn.type = 'button';
    disabledBtn.disabled = true;
    apkFoot.appendChild(disabledBtn);
  }
  apkFoot.appendChild(
    el(
      'p',
      `text-[11px] text-center ${apkAvailable ? 'text-[#6EE7B7]' : 'text-[#FCD34D]'}`,
      dlData?.apkStatusMessage || 'APK officiel en attente de publication par l’administrateur.',
    ),
  );
  apkFoot.appendChild(
    el(
      'p',
      'text-[10px] text-center text-[#64748B]',
      'Téléchargement public gratuit · L’accès aux signaux Premium nécessite un abonnement actif (9 USD / 30 jours).',
    ),
  );
  apkCard.append(apkTop, apkFoot);

  // CARTE 2 — SITE OFFICIEL
  const siteCard = el(
    'article',
    'group relative rounded-2xl border border-[#D4AF37]/30 bg-gradient-to-b from-[#11151E] to-[#080B11] p-6 sm:p-8 flex flex-col justify-between gap-6 hover:border-[#D4AF37]/60 hover:-translate-y-0.5 transition-all duration-300 shadow-xl shadow-black/50',
  );
  const siteTop = el('div', 'space-y-4');
  const siteHeadRow = el('div', 'flex flex-wrap items-start justify-between gap-3');
  const siteTitleWrap = el('div', 'flex items-center gap-3.5');
  siteTitleWrap.appendChild(
    makeSvgIcon(
      'M12 2a10 10 0 1 0 0 20a10 10 0 0 0 0-20Z|M2 12h20|M12 2a15.3 15.3 0 0 1 4 10a15.3 15.3 0 0 1-4 10a15.3 15.3 0 0 1-4-10a15.3 15.3 0 0 1 4-10Z',
    ),
  );
  const siteTitles = el('div', '');
  siteTitles.append(
    el('p', 'text-[10px] font-semibold tracking-[0.16em] uppercase text-[#F0D98A]', 'Plateforme Web'),
    el('h3', 'font-[Manrope] text-lg sm:text-xl font-extrabold text-white', 'SITE OFFICIEL NOVEXIA GOLD IA'),
  );
  siteTitleWrap.appendChild(siteTitles);

  siteHeadRow.append(
    siteTitleWrap,
    el(
      'span',
      `px-2.5 py-1 rounded-full text-[10px] font-bold border whitespace-nowrap ${
        siteConfigured
          ? 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]'
          : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]'
      }`,
      siteConfigured ? 'HTTPS · OFFICIEL' : 'EN ATTENTE',
    ),
  );
  siteTop.append(
    siteHeadRow,
    el(
      'p',
      'text-sm text-[#CBD5E1] leading-relaxed',
      'Accédez à notre plateforme officielle depuis votre navigateur.',
    ),
  );

  // Official URL + Copy Button
  const urlBox = el('div', 'space-y-1.5');
  urlBox.appendChild(el('label', 'text-[11px] font-medium text-[#94A3B8]', 'Adresse officielle'));
  const urlRow = el('div', 'flex flex-col sm:flex-row gap-2');
  const urlInput = document.createElement('input');
  urlInput.type = 'text';
  urlInput.readOnly = true;
  urlInput.value = siteConfigured && dlData ? dlData.officialSiteUrl : 'Non configurée par l’administrateur';
  urlInput.className =
    'flex-1 min-w-0 px-3 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.12] text-xs font-mono text-white';

  const copySiteBtn = el(
    'button',
    'px-4 py-2.5 rounded-lg border border-[#D4AF37]/50 text-[#F0D98A] text-xs font-bold hover:bg-[#D4AF37]/10 transition cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed',
    'COPIER LE LIEN',
  );
  copySiteBtn.type = 'button';
  copySiteBtn.disabled = !siteConfigured;
  copySiteBtn.addEventListener('click', async () => {
    if (!siteConfigured || !dlData) return;
    try {
      await navigator.clipboard.writeText(dlData.officialSiteUrl);
      copySiteBtn.textContent = 'LIEN COPIÉ ✓';
      setTimeout(() => (copySiteBtn.textContent = 'COPIER LE LIEN'), 2000);
    } catch {
      urlInput.select();
    }
  });
  urlRow.append(urlInput, copySiteBtn);
  urlBox.appendChild(urlRow);
  siteTop.appendChild(urlBox);

  const siteTips = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-[#CBD5E1]');
  siteTips.append(
    el('div', 'rounded-lg bg-[#06080D]/70 border border-white/[0.06] px-3 py-2', '✓ Compatible Android, iPhone & PC'),
    el('div', 'rounded-lg bg-[#06080D]/70 border border-white/[0.06] px-3 py-2', '✓ Connexion HTTPS sécurisée'),
  );
  siteTop.appendChild(siteTips);

  const siteFoot = el('div', 'space-y-2.5');
  if (siteConfigured && dlData) {
    const visitLink = el(
      'a',
      'w-full inline-flex items-center justify-center px-6 py-3.5 rounded-xl border border-[#D4AF37]/60 bg-[#D4AF37]/12 text-[#F0D98A] text-xs sm:text-sm font-extrabold tracking-wide hover:bg-[#D4AF37] hover:text-[#06080D] active:scale-[0.98] transition',
      'VISITER LE SITE OFFICIEL',
    );
    visitLink.setAttribute('href', dlData.officialSiteUrl);
    visitLink.setAttribute('target', '_blank');
    visitLink.setAttribute('rel', 'noopener noreferrer');
    siteFoot.appendChild(visitLink);
  } else {
    const disabledVisit = el(
      'button',
      'w-full inline-flex items-center justify-center px-6 py-3.5 rounded-xl bg-white/[0.06] border border-white/[0.12] text-[#94A3B8] text-xs sm:text-sm font-bold cursor-not-allowed',
      'VISITER LE SITE OFFICIEL',
    );
    disabledVisit.type = 'button';
    disabledVisit.disabled = true;
    siteFoot.appendChild(disabledVisit);
  }
  siteFoot.appendChild(
    el(
      'p',
      `text-[11px] text-center ${siteConfigured ? 'text-[#6EE7B7]' : 'text-[#FCD34D]'}`,
      siteConfigured
        ? 'Adresse officielle validée en HTTPS. Ouvre dans un nouvel onglet.'
        : 'Configurez l’URL officielle depuis le panneau Administrateur.',
    ),
  );
  siteCard.append(siteTop, siteFoot);

  dlGrid.append(apkCard, siteCard);
  dlSec.appendChild(dlGrid);
  root.appendChild(dlSec);

  // ── Features Grid ──────────────────────────────────────────────────
  const features = el('section', 'px-4 sm:px-8 py-16 max-w-7xl w-full mx-auto border-t border-white/[0.06]');
  features.id = 'features';
  features.append(
    el('div', 'text-center mb-12', undefined),
  );
  const fHead = features.lastChild as HTMLElement;
  fHead.append(
    el('p', 'text-xs font-semibold tracking-[0.18em] uppercase text-[#F0D98A] mb-2', 'Architecture Premium'),
    el('h2', 'font-[Manrope] text-2xl sm:text-4xl font-bold text-white', 'Tout ce qu’il faut pour analyser l’or avec discipline'),
  );

  const fGrid = el('div', 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5');
  const cards = [
    {
      title: 'Analyse Intelligente XAUUSD',
      desc: 'Validation multi-timeframes descendante D1 → H4 → H1 → M15 → M5 avec indicateurs réels (EMA, SMA, RSI, MACD, Bollinger, Ichimoku, ADX, Stochastic, ATR).',
    },
    {
      title: 'Générateur BUY / SELL / PATIENTER',
      desc: 'Un pipeline déterministe en 15 étapes réelles. Aucun signal forcé : en cas de conflit ou de blackout macro, le moteur affiche PATIENTER et le niveau exact à surveiller.',
    },
    {
      title: 'Calculateur Entry / SL / TP1–TP3',
      desc: 'Chaque scénario directionnel inclut zone d’entrée, Stop Loss structuré, trois Take Profits monotones, ratio Risque/Rendement et condition d’invalidation.',
    },
    {
      title: 'Graphique XAUUSD Temps Réel',
      desc: 'Moteur TradingView Lightweight Charts avec chandeliers, OHLC, ligne, aire, réglages persistés, S/R, Order Blocks, FVG et niveaux de signaux synchronisés.',
    },
    {
      title: 'Paiement USDT 3 Réseaux',
      desc: 'Abonnement direct en USDT sur TRON (TRC20), BNB Smart Chain (BEP20) ou Ethereum (ERC20) avec QR code unique et vérification blockchain serveur.',
    },
    {
      title: 'Sécurité & Contrôle d’Accès',
      desc: 'Mots de passe hachés (scrypt), sessions protégées, journal d’audit administrateur et vérification stricte de l’abonnement côté serveur sur chaque route.',
    },
  ];
  for (const c of cards) {
    const card = el('article', 'rounded-2xl bg-[#0D1119] border border-white/[0.08] p-6 hover:border-[#D4AF37]/40 transition-colors');
    card.append(
      el('div', 'w-2 h-2 rounded-full bg-[#D4AF37] mb-4'),
      el('h3', 'font-[Manrope] text-lg font-bold text-white mb-2', c.title),
      el('p', 'text-sm text-[#94A3B8] leading-relaxed', c.desc),
    );
    fGrid.appendChild(card);
  }
  features.appendChild(fGrid);
  root.appendChild(features);

  // ── AI Process Strip ───────────────────────────────────────────────
  const aiSec = el('section', 'px-4 sm:px-8 py-16 max-w-7xl w-full mx-auto border-t border-white/[0.06]');
  aiSec.id = 'ai-engine';
  const aiBox = el(
    'div',
    'rounded-2xl border border-[#D4AF37]/25 bg-gradient-to-r from-[#0E121B] via-[#131722] to-[#0E121B] p-8 sm:p-10 grid grid-cols-1 lg:grid-cols-3 gap-8 items-center',
  );
  const aiCopy = el('div', 'lg:col-span-2 space-y-3');
  aiCopy.append(
    el('p', 'text-xs font-semibold tracking-[0.16em] uppercase text-[#F0D98A]', 'Pipeline Déterministe + Explication IA'),
    el('h2', 'font-[Manrope] text-2xl sm:text-3xl font-bold text-white', 'Zéro prix fictif. Zéro exécution automatique.'),
    el('p', 'text-sm sm:text-base text-[#CBD5E1] leading-relaxed', 'NOVEXIA GOLD IA est une plateforme d’analyse et d’aide à la décision. Vous conservez le contrôle total de vos ordres sur votre propre courtier.'),
  );
  const stepsList = el('div', 'space-y-2 text-xs text-[#E2E8F0]');
  for (const s of ['1. Vérification du flux XAUUSD & clôtures', '2. Structure institutionnelle & S/R', '3. Filtre actualités macroéconomiques', '4. Contrôle Risque/Rendement & invalidation']) {
    stepsList.appendChild(el('div', 'px-3.5 py-2.5 rounded-lg bg-[#06080D]/80 border border-white/[0.08]', s));
  }
  aiBox.append(aiCopy, stepsList);
  aiSec.appendChild(aiBox);
  root.appendChild(aiSec);

  // ── Pricing Section ($9 USD / Month) ───────────────────────────────
  const pricing = el('section', 'px-4 sm:px-8 py-16 max-w-4xl w-full mx-auto border-t border-white/[0.06]');
  pricing.id = 'pricing';
  const priceCard = el(
    'div',
    'rounded-3xl border border-[#D4AF37]/45 bg-gradient-to-b from-[#13161F] to-[#090B11] p-8 sm:p-10 text-center shadow-2xl shadow-[#D4AF37]/10',
  );
  priceCard.append(
    el('p', 'text-xs font-semibold tracking-[0.2em] uppercase text-[#F0D98A] mb-3', 'Abonnement Unique Premium'),
    el('h2', 'font-[Manrope] text-2xl sm:text-3xl font-extrabold text-white', 'NOVEXIA GOLD IA — Accès Complet'),
  );
  const priceLine = el('div', 'flex items-baseline justify-center gap-2 mt-5 mb-2');
  priceLine.append(
    el('span', 'font-[Manrope] text-5xl sm:text-6xl font-extrabold text-white tabular-nums', '$9'),
    el('span', 'text-base font-medium text-[#F0D98A]', 'USD / 30 jours'),
  );
  priceCard.appendChild(priceLine);
  priceCard.appendChild(
    el('p', 'text-xs text-[#94A3B8] mb-7', 'Paiement manuel en USDT (aucun prélèvement automatique). Renouvelable à tout moment.'),
  );

  const feats = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-3 text-left max-w-xl mx-auto mb-8 text-sm text-[#E2E8F0]');
  for (const f of [
    'Tableau de bord XAUUSD temps réel',
    'Générateur BUY / SELL / PATIENTER',
    'Entry, Stop Loss et TP1 / TP2 / TP3',
    'Graphique TradingView personnalisable',
    'Historique des signaux & backtesting',
    'Calendrier macro & alertes d’expiration',
  ]) {
    feats.appendChild(el('div', 'flex items-center gap-2', `✓ ${f}`));
  }
  priceCard.appendChild(feats);

  const netRow = el('div', 'flex flex-wrap justify-center gap-2 mb-7');
  const nets = options.overview?.networks ?? [
    { network: 'TRC20', enabled: false },
    { network: 'BEP20', enabled: false },
    { network: 'ERC20', enabled: false },
  ];
  for (const n of nets) {
    netRow.appendChild(
      el(
        'span',
        `px-3 py-1 rounded-full text-xs font-mono border ${n.enabled ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]' : 'border-white/[0.12] bg-white/[0.04] text-[#CBD5E1]'}`,
        `USDT ${n.network}${n.enabled ? ' ●' : ''}`,
      ),
    );
  }
  priceCard.appendChild(netRow);

  const subNow = el(
    'button',
    'px-9 py-4 text-sm font-extrabold tracking-wide rounded-xl bg-gradient-to-r from-[#F0D98A] via-[#D4AF37] to-[#C29A2B] text-[#06080D] hover:brightness-110 transition cursor-pointer shadow-xl shadow-[#D4AF37]/25',
    "S'ABONNER MAINTENANT",
  );
  subNow.type = 'button';
  subNow.addEventListener('click', options.onSubscribe);
  priceCard.appendChild(subNow);
  pricing.appendChild(priceCard);
  root.appendChild(pricing);

  // ── Footer ─────────────────────────────────────────────────────────
  const footer = el(
    'footer',
    'mt-auto border-t border-white/[0.08] px-4 sm:px-8 py-6 text-xs text-[#64748B] flex flex-wrap items-center justify-between gap-3 max-w-7xl w-full mx-auto',
  );
  footer.append(
    el('span', '', '© NOVEXIA GOLD IA — Outil d’analyse XAUUSD uniquement. Aucun conseil financier ni exécution d’ordre.'),
  );
  const admLink = el('button', 'text-[#64748B] hover:text-[#F0D98A] transition cursor-pointer', 'Administration');
  admLink.type = 'button';
  admLink.addEventListener('click', options.onOpenAdmin);
  footer.appendChild(admLink);
  root.appendChild(footer);

  return root;
}
