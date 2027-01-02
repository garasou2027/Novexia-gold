import { el } from './dom.ts';
import { createLanguageSelector, t } from '../i18n/index.ts';
import { saasApi } from '../services/saasApi.ts';
import {
  formatFirebaseAuthError,
  getFirebaseAuthErrorCode,
  loginWithFirebaseEmail,
  registerWithFirebaseEmail,
  sendFirebasePasswordReset,
  signInWithGoogle,
} from '../firebase.ts';
import { syncClientLoginToFirestore } from '../services/firestoreSync.ts';
import { syncFirebaseUserProfile } from '../services/userWorkspaceService.ts';
import { NOVEXIA_BRAND } from '../config/brand.ts';
import type { AuthSessionPayload } from '../saas/types.ts';

export type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

const REMEMBER_EMAIL_KEY = 'novexia_remember_email';

function createFinancialBackdrop(): HTMLElement {
  const bg = el('div', 'pointer-events-none fixed inset-0 overflow-hidden select-none');
  bg.setAttribute('aria-hidden', 'true');

  // Deep radial obsidian lighting
  const glowTop = el(
    'div',
    'absolute -top-32 left-1/2 -translate-x-1/2 w-[780px] h-[420px] rounded-full blur-3xl opacity-45',
  );
  glowTop.style.background =
    'radial-gradient(ellipse at center, rgba(212,175,55,0.28) 0%, rgba(212,175,55,0.06) 48%, transparent 74%)';

  const glowBottom = el(
    'div',
    'absolute -bottom-40 right-[-80px] w-[520px] h-[520px] rounded-full blur-3xl opacity-25',
  );
  glowBottom.style.background =
    'radial-gradient(circle, rgba(56,189,248,0.18) 0%, rgba(212,175,55,0.08) 50%, transparent 72%)';

  // Subtle geometric financial grid
  const grid = el('div', 'absolute inset-0 opacity-[0.06]');
  grid.style.backgroundImage =
    'linear-gradient(to right, rgba(212,175,55,0.4) 1px, transparent 1px), linear-gradient(to bottom, rgba(212,175,55,0.3) 1px, transparent 1px)';
  grid.style.backgroundSize = '56px 56px';

  // Subtle drifting financial wave SVG
  const waveWrap = el('div', 'absolute inset-x-0 bottom-0 h-[44%] opacity-25 nx-chart-bg-wave');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 1440 320');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'w-full h-full');

  const defs = document.createElementNS(ns, 'defs');
  const grad = document.createElementNS(ns, 'linearGradient');
  grad.setAttribute('id', 'nxLineGrad');
  grad.setAttribute('x1', '0%');
  grad.setAttribute('y1', '0%');
  grad.setAttribute('x2', '100%');
  grad.setAttribute('y2', '0%');
  for (const [off, col, op] of [
    ['0%', '#D4AF37', '0'],
    ['35%', '#F0D98A', '0.7'],
    ['70%', '#D4AF37', '0.45'],
    ['100%', '#D4AF37', '0'],
  ] as const) {
    const stop = document.createElementNS(ns, 'stop');
    stop.setAttribute('offset', off);
    stop.setAttribute('stop-color', col);
    stop.setAttribute('stop-opacity', op);
    grad.appendChild(stop);
  }
  defs.appendChild(grad);
  svg.appendChild(defs);

  const line1 = document.createElementNS(ns, 'path');
  line1.setAttribute(
    'd',
    'M0,220 L90,206 L160,218 L240,174 L330,188 L420,140 L510,164 L610,118 L700,136 L790,94 L890,122 L980,78 L1080,104 L1170,66 L1280,88 L1440,42',
  );
  line1.setAttribute('fill', 'none');
  line1.setAttribute('stroke', 'url(#nxLineGrad)');
  line1.setAttribute('stroke-width', '2');

  const line2 = document.createElementNS(ns, 'path');
  line2.setAttribute(
    'd',
    'M0,260 L140,248 L260,256 L380,226 L520,238 L660,196 L820,212 L960,172 L1120,188 L1280,148 L1440,134',
  );
  line2.setAttribute('fill', 'none');
  line2.setAttribute('stroke', '#D4AF37');
  line2.setAttribute('stroke-opacity', '0.25');
  line2.setAttribute('stroke-width', '1.2');
  svg.append(line1, line2);
  waveWrap.appendChild(svg);

  // Lightweight gold floating particles (12 only — fast on low-end Android)
  const particles = el('div', 'absolute inset-0');
  const specs = [
    { left: '16%', top: '34%', size: 4, dx: '18px', dy: '-76px', dur: '5.2s', delay: '0s' },
    { left: '26%', top: '58%', size: 3, dx: '-14px', dy: '-62px', dur: '4.6s', delay: '1.1s' },
    { left: '42%', top: '24%', size: 5, dx: '22px', dy: '-58px', dur: '5.8s', delay: '0.4s' },
    { left: '54%', top: '68%', size: 3, dx: '-18px', dy: '-80px', dur: '4.9s', delay: '1.8s' },
    { left: '66%', top: '30%', size: 4, dx: '16px', dy: '-64px', dur: '5.4s', delay: '0.8s' },
    { left: '78%', top: '50%', size: 3, dx: '-20px', dy: '-72px', dur: '5.1s', delay: '2.1s' },
    { left: '84%', top: '28%', size: 4, dx: '14px', dy: '-54px', dur: '4.7s', delay: '0.3s' },
    { left: '34%', top: '76%', size: 3, dx: '24px', dy: '-68px', dur: '6.0s', delay: '1.5s' },
  ];
  for (const s of specs) {
    const dot = el('span', 'nx-login-particle');
    dot.style.left = s.left;
    dot.style.top = s.top;
    dot.style.width = `${s.size}px`;
    dot.style.height = `${s.size}px`;
    dot.style.setProperty('--nx-px', s.dx);
    dot.style.setProperty('--nx-py', s.dy);
    dot.style.setProperty('--nx-dur', s.dur);
    dot.style.setProperty('--nx-delay', s.delay);
    particles.appendChild(dot);
  }

  bg.append(glowTop, glowBottom, grid, waveWrap, particles);
  return bg;
}

function createEyeSvg(open: boolean): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute(
    'd',
    open
      ? 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z'
      : 'M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a18.4 18.4 0 0 1 5.06-5.94M9.9 4.24A10.94 10.94 0 0 1 12 5c6.5 0 10 7 10 7a18.4 18.4 0 0 1-2.16 3.19M1 1l22 22',
  );
  svg.appendChild(p);
  if (open) {
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', '12');
    c.setAttribute('cy', '12');
    c.setAttribute('r', '3');
    svg.appendChild(c);
  }
  return svg;
}

function makePasswordInput(placeholder: string): {
  wrap: HTMLElement;
  input: HTMLInputElement;
} {
  const wrap = el('div', 'relative');
  const input = document.createElement('input');
  input.type = 'password';
  input.placeholder = placeholder;
  input.autocomplete = 'current-password';
  input.className =
    'w-full px-3.5 py-2.5 pe-11 rounded-xl bg-[#05070B]/90 border border-white/[0.12] text-sm text-white placeholder-[#64748B] transition focus:outline-none focus:border-[#D4AF37] focus:ring-2 focus:ring-[#D4AF37]/20';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.setAttribute('aria-label', t('common.show'));
  toggle.className =
    'absolute end-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[#94A3B8] hover:text-[#F0D98A] hover:bg-white/[0.06] transition-transform duration-150 active:scale-90 cursor-pointer';
  toggle.appendChild(createEyeSvg(true));
  toggle.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-label', show ? t('common.hide') : t('common.show'));
    toggle.replaceChildren(createEyeSvg(!show));
  });
  wrap.append(input, toggle);
  return { wrap, input };
}

function createSpinner(): HTMLElement {
  return el(
    'span',
    'inline-block w-4 h-4 rounded-full border-2 border-[#05070B]/30 border-t-[#05070B] animate-spin align-middle',
  );
}

export function renderAuthView(options: {
  mode: AuthMode;
  initialResetToken?: string;
  onSwitchMode: (mode: AuthMode) => void;
  onBackHome: () => void;
  onSuccess: (payload: AuthSessionPayload, notice?: string) => void;
}): HTMLElement {
  const page = el(
    'div',
    'relative min-h-screen bg-[#05070B] text-[#F8FAFC] flex flex-col items-center justify-center px-4 py-8 sm:py-12 overflow-hidden',
  );
  page.appendChild(createFinancialBackdrop());

  const inner = el('div', 'relative z-10 w-full max-w-md flex flex-col items-center');

  // Top navigation bar
  const topBar = el('div', 'w-full mb-5 flex items-center justify-between gap-2');
  const backBtn = el(
    'button',
    'text-xs font-medium text-[#94A3B8] hover:text-[#F0D98A] transition cursor-pointer whitespace-nowrap px-2 py-1 rounded-lg hover:bg-white/[0.04]',
    t('common.backHome'),
  );
  backBtn.type = 'button';
  backBtn.addEventListener('click', options.onBackHome);
  topBar.append(backBtn, createLanguageSelector({ compact: true }));
  inner.appendChild(topBar);

  // Animated NOVEXIA brand logo with golden halo
  const brandHeader = el('div', 'flex flex-col items-center text-center mb-6 nx-anim-logo');
  const logoStage = el('div', 'relative w-20 h-20 flex items-center justify-center mb-3');
  const aura = el('div', 'absolute inset-0 rounded-full nx-gold-aura');
  const ring = el(
    'div',
    'absolute inset-1 rounded-full border border-[#D4AF37]/40 novexia-radar-sweep-idle opacity-65',
  );
  const logoImg = document.createElement('img');
  logoImg.src = '/icon.svg';
  logoImg.alt = NOVEXIA_BRAND.name;
  logoImg.width = 64;
  logoImg.height = 64;
  logoImg.className = 'relative z-10 w-16 h-16 rounded-2xl shadow-xl shadow-black/70 border border-[#D4AF37]/35';
  logoStage.append(aura, ring, logoImg);

  brandHeader.append(
    logoStage,
    el('div', 'font-[Manrope] text-2xl sm:text-[28px] font-extrabold tracking-[0.22em] nx-gold-text', NOVEXIA_BRAND.name),
    el('p', 'text-[11px] uppercase tracking-[0.18em] text-[#94A3B8] mt-1', 'AI Trading & Digital Finance'),
  );
  inner.appendChild(brandHeader);

  // Glassmorphic login card
  const card = el('section', 'w-full rounded-2xl p-6 sm:p-7 nx-glass-panel nx-anim-panel');

  const titles: Record<AuthMode, { title: string; sub: string }> = {
    login: { title: t('auth.loginTitle'), sub: t('auth.loginSub') },
    register: { title: t('auth.registerTitle'), sub: t('auth.registerSub') },
    forgot: { title: t('auth.forgotTitle'), sub: t('auth.forgotSub') },
    reset: { title: t('auth.resetTitle'), sub: t('auth.resetSub') },
  };
  card.append(
    el('h1', 'font-[Manrope] text-xl font-extrabold text-white', titles[options.mode].title),
    el('p', 'text-xs text-[#94A3B8] mt-1 mb-5', titles[options.mode].sub),
  );

  const alertBox = el('div', 'hidden mb-4 px-3.5 py-2.5 rounded-xl text-xs border');
  const showAlert = (kind: 'error' | 'success' | 'info', msg: string) => {
    alertBox.className =
      kind === 'error'
        ? 'mb-4 px-3.5 py-2.5 rounded-xl text-xs border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]'
        : kind === 'info'
          ? 'mb-4 px-3.5 py-2.5 rounded-xl text-xs border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F0D98A]'
          : 'mb-4 px-3.5 py-2.5 rounded-xl text-xs border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]';
    alertBox.textContent = msg;
  };
  card.appendChild(alertBox);

  const form = document.createElement('form');
  form.className = 'space-y-4';
  form.noValidate = true;

  const inputBaseClass =
    'w-full px-3.5 py-2.5 rounded-xl bg-[#05070B]/90 border border-white/[0.12] text-sm text-white placeholder-[#64748B] transition focus:outline-none focus:border-[#D4AF37] focus:ring-2 focus:ring-[#D4AF37]/20';

  const makeField = (label: string, control: HTMLElement) => {
    const f = el('div', 'space-y-1.5');
    f.append(el('label', 'block text-xs font-medium text-[#CBD5E1]', label), control);
    return f;
  };

  if (options.mode === 'register') {
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.placeholder = t('auth.fullNamePh');
    nameInput.className = inputBaseClass;

    const emailInput = document.createElement('input');
    emailInput.type = 'email';
    emailInput.placeholder = 'name@domain.com';
    emailInput.className = inputBaseClass;

    const hp = document.createElement('input');
    hp.type = 'text';
    hp.tabIndex = -1;
    hp.setAttribute('aria-hidden', 'true');
    hp.className = 'hidden';

    const pw1 = makePasswordInput(t('auth.passwordMinPh'));
    pw1.input.autocomplete = 'new-password';
    const pw2 = makePasswordInput(t('auth.confirmPasswordPh'));
    pw2.input.autocomplete = 'new-password';

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className =
      'w-full py-3 rounded-xl nx-gold-btn text-sm font-extrabold cursor-pointer disabled:opacity-55 flex items-center justify-center gap-2';
    submit.textContent = t('auth.registerSubmit');

    form.append(
      makeField(t('auth.fullName'), nameInput),
      makeField(t('auth.email'), emailInput),
      hp,
      makeField(t('auth.password'), pw1.wrap),
      makeField(t('auth.confirmPassword'), pw2.wrap),
      submit,
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (nameInput.value.trim().length < 2) {
        showAlert('error', t('auth.errName'));
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailInput.value.trim())) {
        showAlert('error', t('auth.errEmail'));
        return;
      }
      if (pw1.input.value !== pw2.input.value) {
        showAlert('error', t('auth.errPwMatch'));
        return;
      }
      submit.disabled = true;
      submit.replaceChildren(createSpinner(), el('span', '', t('auth.registerLoading')));
      try {
        const cleanName = nameInput.value.trim();
        const cleanEmail = emailInput.value.trim();
        const password = pw1.input.value;
        try {
          const fbUser = await registerWithFirebaseEmail(cleanEmail, password, cleanName);
          const idToken = await fbUser.getIdToken();
          const res = await saasApi.loginWithFirebaseIdToken(idToken, cleanName);
          void syncClientLoginToFirestore(cleanName);
          if (fbUser.emailVerified) {
            void syncFirebaseUserProfile(cleanName);
          }
          options.onSuccess(
            res,
            'Compte créé. Un e-mail de vérification a été envoyé par Firebase. Vérifiez votre boîte de réception pour activer la synchronisation cloud.',
          );
        } catch (fbErr) {
          const code = getFirebaseAuthErrorCode(fbErr);
          if (code === 'auth/operation-not-allowed') {
            const res = await saasApi.register({
              fullName: cleanName,
              email: cleanEmail,
              password,
              confirmPassword: pw2.input.value,
              website: hp.value,
            });
            options.onSuccess(
              res,
              res.emailVerificationNotice ||
                'Compte créé via le serveur applicatif (activez Email/Password dans la console Firebase pour activer Firebase Auth).',
            );
          } else {
            throw new Error(formatFirebaseAuthError(fbErr));
          }
        }
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : t('common.error'));
      } finally {
        submit.disabled = false;
        submit.textContent = t('auth.registerSubmit');
      }
    });
  } else if (options.mode === 'login') {
    const emailInput = document.createElement('input');
    emailInput.type = 'email';
    emailInput.placeholder = 'name@domain.com';
    emailInput.autocomplete = 'email';
    emailInput.className = inputBaseClass;
    try {
      const remembered = window.localStorage.getItem(REMEMBER_EMAIL_KEY);
      if (remembered) emailInput.value = remembered;
    } catch {
      // Ignore storage access restrictions
    }

    const pw = makePasswordInput(t('auth.passwordPh'));

    const optionsRow = el('div', 'flex items-center justify-between gap-2 text-xs');
    const rememberLbl = el('label', 'inline-flex items-center gap-2 text-[#94A3B8] cursor-pointer select-none');
    const rememberCb = document.createElement('input');
    rememberCb.type = 'checkbox';
    rememberCb.checked = Boolean(emailInput.value);
    rememberCb.className = 'accent-[#D4AF37] rounded cursor-pointer';
    rememberLbl.append(rememberCb, el('span', '', 'Remember email'));

    const forgotBtn = el(
      'button',
      'text-xs text-[#F0D98A] hover:underline cursor-pointer whitespace-nowrap',
      t('auth.forgotLink'),
    );
    forgotBtn.type = 'button';
    forgotBtn.addEventListener('click', () => options.onSwitchMode('forgot'));
    optionsRow.append(rememberLbl, forgotBtn);

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className =
      'w-full py-3 rounded-xl nx-gold-btn text-sm font-extrabold cursor-pointer disabled:opacity-55 flex items-center justify-center gap-2';
    submit.textContent = t('auth.loginSubmit');

    form.append(
      makeField(t('auth.email'), emailInput),
      makeField(t('auth.password'), pw.wrap),
      optionsRow,
      submit,
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!emailInput.value.trim() || !pw.input.value) {
        showAlert('error', t('auth.errEmpty'));
        return;
      }
      submit.disabled = true;
      submit.replaceChildren(createSpinner(), el('span', '', t('auth.loginLoading')));
      try {
        const cleanEmail = emailInput.value.trim();
        try {
          if (rememberCb.checked) window.localStorage.setItem(REMEMBER_EMAIL_KEY, cleanEmail);
          else window.localStorage.removeItem(REMEMBER_EMAIL_KEY);
        } catch {
          // Ignore storage access errors
        }
        try {
          const fbUser = await loginWithFirebaseEmail(cleanEmail, pw.input.value);
          const idToken = await fbUser.getIdToken();
          const res = await saasApi.loginWithFirebaseIdToken(idToken);
          void syncClientLoginToFirestore(res.user.fullName);
          if (fbUser.emailVerified) {
            void syncFirebaseUserProfile(res.user.fullName);
          }
          options.onSuccess(res);
        } catch (fbErr) {
          const code = getFirebaseAuthErrorCode(fbErr);
          if (
            code === 'auth/operation-not-allowed' ||
            code === 'auth/user-not-found' ||
            code === 'auth/invalid-credential' ||
            code === 'auth/wrong-password'
          ) {
            const res = await saasApi.login(cleanEmail, pw.input.value);
            options.onSuccess(res);
          } else {
            throw new Error(formatFirebaseAuthError(fbErr));
          }
        }
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : t('common.error'));
      } finally {
        submit.disabled = false;
        submit.textContent = t('auth.loginSubmit');
      }
    });
  } else if (options.mode === 'forgot') {
    const emailInput = document.createElement('input');
    emailInput.type = 'email';
    emailInput.placeholder = 'name@domain.com';
    emailInput.className = inputBaseClass;

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className =
      'w-full py-3 rounded-xl nx-gold-btn text-sm font-extrabold cursor-pointer disabled:opacity-55 flex items-center justify-center gap-2';
    submit.textContent = t('auth.forgotSubmit');

    const haveTokenBtn = el(
      'button',
      'w-full py-2 text-xs text-[#94A3B8] hover:text-[#F0D98A] cursor-pointer',
      t('auth.haveToken'),
    );
    haveTokenBtn.type = 'button';
    haveTokenBtn.addEventListener('click', () => options.onSwitchMode('reset'));

    form.append(makeField(t('auth.accountEmail'), emailInput), submit, haveTokenBtn);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      submit.disabled = true;
      submit.replaceChildren(createSpinner(), el('span', '', 'Sending...'));
      try {
        const cleanEmail = emailInput.value.trim();
        let fbSent = false;
        try {
          await sendFirebasePasswordReset(cleanEmail);
          fbSent = true;
        } catch (fbErr) {
          const code = getFirebaseAuthErrorCode(fbErr);
          if (code === 'auth/invalid-email') {
            throw new Error(formatFirebaseAuthError(fbErr));
          }
          // Ignore operation-not-allowed / user-not-found to prevent account enumeration
        }
        try {
          const res = await saasApi.forgotPassword(cleanEmail);
          showAlert(
            'success',
            fbSent
              ? 'Si un compte existe avec cet e-mail, un lien de réinitialisation a été envoyé.'
              : res.message,
          );
        } catch (apiErr) {
          if (fbSent) {
            showAlert('success', 'Si un compte existe avec cet e-mail, un lien de réinitialisation a été envoyé.');
          } else {
            throw apiErr;
          }
        }
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : t('common.error'));
      } finally {
        submit.disabled = false;
        submit.textContent = t('auth.forgotSubmit');
      }
    });
  } else {
    const tokenInput = document.createElement('input');
    tokenInput.type = 'text';
    tokenInput.value = options.initialResetToken ?? '';
    tokenInput.placeholder = t('auth.resetTokenPh');
    tokenInput.className = `${inputBaseClass} font-mono`;
    const pw1 = makePasswordInput(t('auth.newPassword'));
    pw1.input.autocomplete = 'new-password';
    const pw2 = makePasswordInput(t('auth.confirmNewPassword'));
    pw2.input.autocomplete = 'new-password';

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className =
      'w-full py-3 rounded-xl nx-gold-btn text-sm font-extrabold cursor-pointer disabled:opacity-55 flex items-center justify-center gap-2';
    submit.textContent = t('auth.resetSubmit');

    form.append(
      makeField(t('auth.resetToken'), tokenInput),
      makeField(t('auth.newPassword'), pw1.wrap),
      makeField(t('auth.confirmShort'), pw2.wrap),
      submit,
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      submit.disabled = true;
      submit.replaceChildren(createSpinner(), el('span', '', 'Updating...'));
      try {
        const res = await saasApi.resetPassword({
          token: tokenInput.value.trim(),
          newPassword: pw1.input.value,
          confirmPassword: pw2.input.value,
        });
        showAlert('success', res.message);
        setTimeout(() => options.onSwitchMode('login'), 1200);
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : t('common.error'));
      } finally {
        submit.disabled = false;
        submit.textContent = t('auth.resetSubmit');
      }
    });
  }

  card.appendChild(form);

  // Google Sign-In & optional biometric capability check
  if (options.mode === 'login' || options.mode === 'register') {
    const divider = el('div', 'flex items-center gap-3 my-4 text-[11px] text-[#64748B]');
    divider.append(
      el('div', 'flex-1 h-px bg-white/[0.08]'),
      el('span', '', t('common.or')),
      el('div', 'flex-1 h-px bg-white/[0.08]'),
    );
    const googleBtn = el(
      'button',
      'w-full py-2.5 rounded-xl border border-white/[0.14] bg-white/[0.03] text-sm font-semibold text-white hover:bg-white/[0.07] hover:border-[#D4AF37]/35 transition cursor-pointer flex items-center justify-center gap-2',
      t('auth.googleBtn'),
    );
    googleBtn.type = 'button';
    googleBtn.addEventListener('click', async () => {
      try {
        const cred = await signInWithGoogle();
        const idToken = await cred.user.getIdToken();
        const session = await saasApi.loginWithFirebaseIdToken(idToken);
        void syncClientLoginToFirestore(session.user.fullName);
        if (cred.user.emailVerified) {
          void syncFirebaseUserProfile(session.user.fullName);
        }
        options.onSuccess(session);
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : t('common.error'));
      }
    });
    card.append(divider, googleBtn);

    if (options.mode === 'login') {
      const bioBtn = el(
        'button',
        'w-full mt-2.5 py-2 rounded-xl border border-[#D4AF37]/25 bg-[#D4AF37]/[0.05] text-xs font-semibold text-[#F0D98A] hover:bg-[#D4AF37]/10 transition cursor-pointer',
        'Biometric Sign-In (When Supported)',
      );
      bioBtn.type = 'button';
      bioBtn.addEventListener('click', async () => {
        try {
          if (
            typeof window.PublicKeyCredential !== 'undefined' &&
            typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
          ) {
            const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
            showAlert(
              'info',
              available
                ? 'Device biometric hardware is available. Server-side WebAuthn passkey registration must be enabled before biometric sign-in can unlock accounts—use email/password or Google Sign-In for now.'
                : 'Biometric authentication is not available on this browser/device. Use email/password or Google Sign-In.',
            );
          } else {
            showAlert(
              'info',
              'Biometric authentication is not supported in this browser environment. Please sign in with email/password or Google.',
            );
          }
        } catch {
          showAlert('info', 'Unable to verify biometric hardware right now. Use email/password or Google Sign-In.');
        }
      });
      card.appendChild(bioBtn);
    }
  }

  // Footer switch link
  const switchRow = el('div', 'mt-5 pt-4 border-t border-white/[0.07] text-center text-xs text-[#94A3B8]');
  if (options.mode === 'login') {
    const btn = el(
      'button',
      'text-[#F0D98A] font-semibold hover:underline cursor-pointer ms-1',
      t('auth.createAccountLink'),
    );
    btn.type = 'button';
    btn.addEventListener('click', () => options.onSwitchMode('register'));
    switchRow.append(el('span', '', t('auth.noAccount')), btn);
  } else {
    const btn = el(
      'button',
      'text-[#F0D98A] font-semibold hover:underline cursor-pointer ms-1',
      t('auth.loginLink'),
    );
    btn.type = 'button';
    btn.addEventListener('click', () => options.onSwitchMode('login'));
    switchRow.append(el('span', '', t('auth.alreadyMember')), btn);
  }
  card.appendChild(switchRow);

  inner.append(
    card,
    el(
      'p',
      'mt-5 text-[11px] text-[#64748B] text-center',
      `Encrypted session · Non-custodial key isolation · v${NOVEXIA_BRAND.appVersion}`,
    ),
  );
  page.appendChild(inner);
  return page;
}
