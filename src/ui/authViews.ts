import { el } from './dom.ts';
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
    'w-full px-3.5 py-2.5 pr-16 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37]';
  const toggle = el(
    'button',
    'absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-[#F0D98A] hover:underline cursor-pointer px-1',
    'Afficher',
  );
  toggle.type = 'button';
  toggle.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Masquer' : 'Afficher';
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

  const topBar = el('div', 'w-full max-w-md mb-6 flex items-center justify-between');
  const backBtn = el('button', 'text-xs text-[#94A3B8] hover:text-[#F0D98A] cursor-pointer', '← Retour à l’accueil');
  backBtn.type = 'button';
  backBtn.addEventListener('click', options.onBackHome);
  topBar.append(
    backBtn,
    el('span', 'font-[Manrope] font-bold tracking-[0.1em] text-xs text-[#F0D98A]', 'NOVEXIA GOLD IA'),
  );
  page.appendChild(topBar);

  const card = el(
    'section',
    'w-full max-w-md rounded-2xl border border-[#D4AF37]/30 bg-[#0D1119] p-6 sm:p-8 shadow-2xl shadow-black/60',
  );

  const titles: Record<AuthMode, { title: string; sub: string }> = {
    login: { title: 'Connexion Membre', sub: 'Accédez à votre espace NOVEXIA GOLD IA.' },
    register: { title: 'Créer un compte', sub: 'Rejoignez la plateforme d’analyse XAUUSD Premium.' },
    forgot: { title: 'Mot de passe oublié', sub: 'Recevez un lien sécurisé de réinitialisation (valable 30 min).' },
    reset: { title: 'Nouveau mot de passe', sub: 'Choisissez un mot de passe robuste (8+ caractères, lettre + chiffre).' },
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
    nameInput.placeholder = 'Ex: Karim Benali';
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

    const pw1 = makePasswordInput('Minimum 8 caractères (lettre + chiffre)');
    pw1.input.autocomplete = 'new-password';
    const pw2 = makePasswordInput('Confirmez le mot de passe');
    pw2.input.autocomplete = 'new-password';

    const submit = el(
      'button',
      'w-full py-3 rounded-lg bg-[#D4AF37] text-[#06080D] text-sm font-extrabold hover:bg-[#E5C65C] transition cursor-pointer disabled:opacity-50',
      'CRÉER MON COMPTE',
    );
    submit.type = 'submit';

    form.append(
      makeField('Nom complet', nameInput),
      makeField('Adresse email', emailInput),
      hp,
      makeField('Mot de passe', pw1.wrap),
      makeField('Confirmation du mot de passe', pw2.wrap),
      submit,
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (nameInput.value.trim().length < 2) {
        showAlert('error', 'Veuillez saisir votre nom complet.');
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailInput.value.trim())) {
        showAlert('error', 'Format d’adresse email invalide.');
        return;
      }
      if (pw1.input.value !== pw2.input.value) {
        showAlert('error', 'Les mots de passe ne correspondent pas.');
        return;
      }
      submit.disabled = true;
      submit.textContent = 'Création en cours…';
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
        showAlert('error', err instanceof Error ? err.message : 'Erreur d’inscription.');
      } finally {
        submit.disabled = false;
        submit.textContent = 'CRÉER MON COMPTE';
      }
    });
  } else if (options.mode === 'login') {
    const emailInput = document.createElement('input');
    emailInput.type = 'email';
    emailInput.placeholder = 'nom@domaine.com';
    emailInput.autocomplete = 'email';
    emailInput.className =
      'w-full px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37]';

    const pw = makePasswordInput('Votre mot de passe');

    const forgotRow = el('div', 'flex justify-end');
    const forgotBtn = el('button', 'text-xs text-[#F0D98A] hover:underline cursor-pointer', 'MOT DE PASSE OUBLIÉ ?');
    forgotBtn.type = 'button';
    forgotBtn.addEventListener('click', () => options.onSwitchMode('forgot'));
    forgotRow.appendChild(forgotBtn);

    const submit = el(
      'button',
      'w-full py-3 rounded-lg bg-[#D4AF37] text-[#06080D] text-sm font-extrabold hover:bg-[#E5C65C] transition cursor-pointer disabled:opacity-50',
      'SE CONNECTER',
    );
    submit.type = 'submit';

    form.append(
      makeField('Adresse email', emailInput),
      makeField('Mot de passe', pw.wrap),
      forgotRow,
      submit,
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!emailInput.value.trim() || !pw.input.value) {
        showAlert('error', 'Veuillez remplir votre email et votre mot de passe.');
        return;
      }
      submit.disabled = true;
      submit.textContent = 'Connexion…';
      try {
        const res = await saasApi.login(emailInput.value.trim(), pw.input.value);
        options.onSuccess(res);
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : 'Identifiants invalides.');
      } finally {
        submit.disabled = false;
        submit.textContent = 'SE CONNECTER';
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
      'ENVOYER LE LIEN DE RÉINITIALISATION',
    );
    submit.type = 'submit';

    const haveTokenBtn = el(
      'button',
      'w-full py-2 text-xs text-[#94A3B8] hover:text-[#F0D98A] cursor-pointer',
      'J’ai déjà un jeton de réinitialisation →',
    );
    haveTokenBtn.type = 'button';
    haveTokenBtn.addEventListener('click', () => options.onSwitchMode('reset'));

    form.append(makeField('Adresse email du compte', emailInput), submit, haveTokenBtn);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        const res = await saasApi.forgotPassword(emailInput.value.trim());
        showAlert('success', res.message);
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : 'Erreur lors de la demande.');
      } finally {
        submit.disabled = false;
      }
    });
  } else {
    const tokenInput = document.createElement('input');
    tokenInput.type = 'text';
    tokenInput.value = options.initialResetToken ?? '';
    tokenInput.placeholder = 'Collez votre jeton sécurisé';
    tokenInput.className =
      'w-full px-3.5 py-2.5 rounded-lg bg-[#06080D] border border-white/[0.14] text-sm text-white placeholder-[#64748B] focus:outline-none focus:border-[#D4AF37] font-mono';
    const pw1 = makePasswordInput('Nouveau mot de passe');
    pw1.input.autocomplete = 'new-password';
    const pw2 = makePasswordInput('Confirmer le nouveau mot de passe');
    pw2.input.autocomplete = 'new-password';
    const submit = el(
      'button',
      'w-full py-3 rounded-lg bg-[#D4AF37] text-[#06080D] text-sm font-extrabold hover:bg-[#E5C65C] transition cursor-pointer disabled:opacity-50',
      'RÉINITIALISER LE MOT DE PASSE',
    );
    submit.type = 'submit';
    form.append(
      makeField('Jeton de réinitialisation', tokenInput),
      makeField('Nouveau mot de passe', pw1.wrap),
      makeField('Confirmation', pw2.wrap),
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
        showAlert('error', err instanceof Error ? err.message : 'Échec de réinitialisation.');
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
      el('span', '', 'OU'),
      el('div', 'flex-1 h-px bg-white/[0.08]'),
    );
    const googleBtn = el(
      'button',
      'w-full py-2.5 rounded-lg border border-white/[0.16] bg-white/[0.03] text-sm font-semibold text-white hover:bg-white/[0.08] transition cursor-pointer flex items-center justify-center gap-2',
      'Continuer avec Google',
    );
    googleBtn.type = 'button';
    googleBtn.addEventListener('click', async () => {
      try {
        const cred = await signInWithGoogle();
        const idToken = await cred.user.getIdToken();
        const session = await saasApi.loginWithGoogleIdToken(idToken);
        options.onSuccess(session);
      } catch (err) {
        showAlert('error', err instanceof Error ? err.message : 'Connexion Google annulée ou refusée.');
      }
    });
    card.append(divider, googleBtn);
  }

  // Footer switch link
  const switchRow = el('div', 'mt-6 text-center text-xs text-[#94A3B8]');
  if (options.mode === 'login') {
    const btn = el('button', 'text-[#F0D98A] font-semibold hover:underline cursor-pointer ml-1', 'Créer un compte');
    btn.type = 'button';
    btn.addEventListener('click', () => options.onSwitchMode('register'));
    switchRow.append(el('span', '', 'Pas encore membre ?'), btn);
  } else {
    const btn = el('button', 'text-[#F0D98A] font-semibold hover:underline cursor-pointer ml-1', 'Se connecter');
    btn.type = 'button';
    btn.addEventListener('click', () => options.onSwitchMode('login'));
    switchRow.append(el('span', '', 'Déjà inscrit ?'), btn);
  }
  card.appendChild(switchRow);

  page.appendChild(card);
  return page;
}
