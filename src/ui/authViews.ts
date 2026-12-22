import { el } from './dom.ts';
import { createLanguageSelector, t } from '../i18n/index.ts';
import { saasApi } from '../services/saasApi.ts';
import { signInWithGoogle } from '../firebase.ts';
import type { AuthSessionPayload } from '../saas/types.ts';

export type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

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
    'w-full px-3.5 py-2.5 pe-16 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37]';
  const toggle = el(
    'button',
    'absolute end-2.5 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-[#F0D98A] hover:underline cursor-pointer px-1',
    t('common.show'),
  );
  toggle.type = 'button';
  toggle.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.textContent = show ? t('common.hide') : t('common.show');
  });
  wrap.append(input, toggle);
  return { wrap, input };
}

export function renderAuthView(options: {
  mode: AuthMode;
  initialResetToken?: string;
  onSwitchMode: (mode: AuthMode) => void;
  onBackHome: () => void;
  onSuccess: (payload: AuthSessionPayload, notice?: string) => void;
}): HTMLElement {
  const page = el('div', 'min-h-screen bg-[#06080D] text-[#F8FAFC] flex flex-col items-center justify-center px-4 py-10');

  const topBar = el('div', 'w-full max-w-md mb-6 flex flex-wrap items-center justify-between gap-2');
  const backBtn = el('button', 'text-xs text-[#94A3B8] hover:text-[#F0D98A] cursor-pointer whitespace-nowrap', t('common.backHome'));
  backBtn.type = 'button';
  backBtn.addEventListener('click', options.onBackHome);
  const topRight = el('div', 'flex items-center gap-2');
  topRight.append(
    createLanguageSelector({ compact: true }),
  );
  topBar.append(backBtn, topRight);
  page.appendChild(topBar);

  const card = el(
    'section',
    'w-full max-w-md rounded-2xl border border-[#D4AF37]/30 bg-[#0D1119] p-6 sm:p-8 shadow-2xl shadow-black/60',
  );

  const titles: Record<AuthMode, { title: string; sub: string }> = {
    login: { title: t('auth.loginTitle'), sub: t('auth.loginSub') },
    register: { title: t('auth.registerTitle'), sub: t('auth.registerSub') },
    forgot: { title: t('auth.forgotTitle'), sub: t('auth.forgotSub') },
    reset: { title: t('auth.resetTitle'), sub: t('auth.resetSub') },
  };
  card.append(
    el('h1', 'font-[Manrope] text-2xl font-extrabold text-white', titles[options.mode].title),
    el('p', 'text-xs text-[#94A3B8] mt-1 mb-6', titles[options.mode].sub),
  );

  const alertBox = el('div', 'hidden mb-4 px-3.5 py-2.5 rounded-lg text-xs border');
  const showAlert = (kind: 'error' | 'success', msg: string) => {
    alertBox.className =
      kind === 'error'
        ? 'mb-4 px-3.5 py-2.5 rounded-lg text-xs border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]'
        : 'mb-4 px-3.5 py-2.5 rounded-lg text-xs border border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]';
    alertBox.textContent = msg;
  };
  card.appendChild(alertBox);

  const form = document.createElement('form');
  form.className = 'space-y-4';
  form.noValidate = true;

  const makeField = (label: string, control: HTMLElement) => {
    const f = el('div', 'space-y-1.5');
    f.append(el('label', 'block text-xs font-medium text-[#CBD5E1]', label), control);
    return f;
  };

  if (options.mode === 'register') {
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.placeholder = t('auth.fullNamePh');
    nameInput.className =
      'w-full px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37]';

    const emailInput = document.createElement('input');
    emailInput.type = 'email';
    emailInput.placeholder = 'nom@domaine.com';
    emailInput.className = nameInput.className;

    // Honeypot anti-bot field hidden visually
    const hp = document.createElement('input');
    hp.type = 'text';
    hp.tabIndex = -1;
    hp.setAttribute('aria-hidden', 'true');
    hp.className = 'hidden';

    const pw1 = makePasswordInput(t('auth.passwordMinPh'));
    pw1.input.autocomplete = 'new-password';
    const pw2 = makePasswordInput(t('auth.confirmPasswordPh'));
    pw2.input.autocomplete = 'new-password';

    const submit = el(
      'button',
      'w-full py-3 rounded-lg bg-[#D4AF37] text-[#06080D] text-sm font-extrabold hover:bg-[#E5C65C] transition cursor-pointer disabled:opacity-50',
      t('auth.registerSubmit'),
    );
    submit.type = 'submit';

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
      submit.textContent = t('auth.registerLoading');
      try {
        const res = await saasApi.register({
          fullName: nameInput.value.trim(),
          email: emailInput.value.trim(),
          password: pw1.input.value,
          confirmPassword: pw2.input.value,
          website: hp.value,
        });
        options.onSuccess(res, res.emailVerificationNotice);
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
    emailInput.placeholder = 'nom@domaine.com';
    emailInput.autocomplete = 'email';
    emailInput.className =
      'w-full px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37]';

    const pw = makePasswordInput(t('auth.passwordPh'));

    const forgotRow = el('div', 'flex justify-end');
    const forgotBtn = el('button', 'text-xs text-[#F0D98A] hover:underline cursor-pointer', t('auth.forgotLink'));
    forgotBtn.type = 'button';
    forgotBtn.addEventListener('click', () => options.onSwitchMode('forgot'));
    forgotRow.appendChild(forgotBtn);

    const submit = el(
      'button',
      'w-full py-3 rounded-lg bg-[#D4AF37] text-[#06080D] text-sm font-extrabold hover:bg-[#E5C65C] transition cursor-pointer disabled:opacity-50',
      t('auth.loginSubmit'),
    );
    submit.type = 'submit';

    form.append(
      makeField(t('auth.email'), emailInput),
      makeField(t('auth.password'), pw.wrap),
      forgotRow,
      submit,
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!emailInput.value.trim() || !pw.input.value) {
        showAlert('error', t('auth.errEmpty'));
        return;
      }
      submit.disabled = true;
      submit.textContent = t('auth.loginLoading');
      try {
        const res = await saasApi.login(emailInput.value.trim(), pw.input.value);
        options.onSuccess(res);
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
    emailInput.placeholder = 'nom@domaine.com';
    emailInput.className =
      'w-full px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37]';

    const submit = el(
      'button',
      'w-full py-3 rounded-lg bg-[#D4AF37] text-[#06080D] text-sm font-extrabold hover:bg-[#E5C65C] transition cursor-pointer disabled:opacity-50',
      t('auth.forgotSubmit'),
    );
    submit.type = 'submit';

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
      try {
        const res = await saasApi.forgotPassword(emailInput.value.trim());
        showAlert('success', res.message);
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : t('common.error'));
      } finally {
        submit.disabled = false;
      }
    });
  } else {
    const tokenInput = document.createElement('input');
    tokenInput.type = 'text';
    tokenInput.value = options.initialResetToken ?? '';
    tokenInput.placeholder = t('auth.resetTokenPh');
    tokenInput.className =
      'w-full px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37] font-mono';
    const pw1 = makePasswordInput(t('auth.newPassword'));
    pw1.input.autocomplete = 'new-password';
    const pw2 = makePasswordInput(t('auth.confirmNewPassword'));
    pw2.input.autocomplete = 'new-password';
    const submit = el(
      'button',
      'w-full py-3 rounded-lg bg-[#D4AF37] text-[#06080D] text-sm font-extrabold hover:bg-[#E5C65C] transition cursor-pointer disabled:opacity-50',
      t('auth.resetSubmit'),
    );
    submit.type = 'submit';
    form.append(
      makeField(t('auth.resetToken'), tokenInput),
      makeField(t('auth.newPassword'), pw1.wrap),
      makeField(t('auth.confirmShort'), pw2.wrap),
      submit,
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      submit.disabled = true;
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
      }
    });
  }

  card.appendChild(form);

  // Google Sign-In option on Login & Register
  if (options.mode === 'login' || options.mode === 'register') {
    const divider = el('div', 'flex items-center gap-3 my-5 text-[11px] text-[#64748B]');
    divider.append(
      el('div', 'flex-1 h-px bg-white/[0.08]'),
      el('span', '', t('common.or')),
      el('div', 'flex-1 h-px bg-white/[0.08]'),
    );
    const googleBtn = el(
      'button',
      'w-full py-2.5 rounded-lg border border-white/[0.16] bg-white/[0.03] text-sm font-semibold text-white hover:bg-white/[0.08] transition cursor-pointer flex items-center justify-center gap-2',
      t('auth.googleBtn'),
    );
    googleBtn.type = 'button';
    googleBtn.addEventListener('click', async () => {
      try {
        const cred = await signInWithGoogle();
        const idToken = await cred.user.getIdToken();
        const session = await saasApi.loginWithGoogleIdToken(idToken);
        options.onSuccess(session);
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : t('common.error'));
      }
    });
    card.append(divider, googleBtn);
  }

  // Footer switch link
  const switchRow = el('div', 'mt-6 text-center text-xs text-[#94A3B8]');
  if (options.mode === 'login') {
    const btn = el('button', 'text-[#F0D98A] font-semibold hover:underline cursor-pointer ms-1', t('auth.createAccountLink'));
    btn.type = 'button';
    btn.addEventListener('click', () => options.onSwitchMode('register'));
    switchRow.append(el('span', '', t('auth.noAccount')), btn);
  } else {
    const btn = el('button', 'text-[#F0D98A] font-semibold hover:underline cursor-pointer ms-1', t('auth.loginLink'));
    btn.type = 'button';
    btn.addEventListener('click', () => options.onSwitchMode('login'));
    switchRow.append(el('span', '', t('auth.alreadyMember')), btn);
  }
  card.appendChild(switchRow);

  page.appendChild(card);
  return page;
}
