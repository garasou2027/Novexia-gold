import { el } from './dom.ts';
import { createLanguageSelector, t } from '../i18n/index.ts';
import { saasApi } from '../services/saasApi.ts';

function clearLocalUserData(): void {
  try {
    localStorage.removeItem('novexia_chart_prefs_v2');
    localStorage.removeItem('novexia_ad_consent_v1');
    localStorage.removeItem('novexia_alerts_v1');
    localStorage.removeItem('novexia_journal_v1');
  } catch {
    // Ignore storage access errors
  }
}

function sectionCard(title: string, items: string[], tone: 'default' | 'warn' | 'info' = 'default'): HTMLElement {
  const borderCls =
    tone === 'warn'
      ? 'border-[#F59E0B]/45 bg-[#F59E0B]/[0.07]'
      : tone === 'info'
        ? 'border-[#38BDF8]/35 bg-[#38BDF8]/[0.06]'
        : 'border-white/[0.1] bg-[#0D1119]';
  const card = el('section', `rounded-2xl border ${borderCls} p-5 space-y-2.5`);
  card.appendChild(
    el(
      'h2',
      `font-[Manrope] text-sm font-extrabold ${
        tone === 'warn' ? 'text-[#FCD34D]' : tone === 'info' ? 'text-[#7DD3FC]' : 'text-[#F0D98A]'
      }`,
      title,
    ),
  );
  const ul = el('ul', 'space-y-1.5 text-xs text-[#CBD5E1] leading-relaxed list-disc ps-5');
  for (const text of items) {
    ul.appendChild(el('li', '', text));
  }
  card.appendChild(ul);
  return card;
}

export function renderPrivacyPolicyView(options: {
  onBack: () => void;
  onOpenDeleteRequest: () => void;
}): HTMLElement {
  const wrap = el('div', 'min-h-screen bg-[#06080D] text-[#E2E8F0] px-4 sm:px-6 py-8');
  const inner = el('div', 'max-w-4xl mx-auto space-y-6');

  const top = el('div', 'flex flex-wrap items-center justify-between gap-3');
  const backBtn = el(
    'button',
    'px-3.5 py-2 rounded-lg border border-white/[0.14] text-xs font-semibold text-[#CBD5E1] hover:text-white hover:border-[#D4AF37]/50 cursor-pointer',
    t('common.backHome'),
  );
  backBtn.type = 'button';
  backBtn.addEventListener('click', options.onBack);
  top.append(backBtn, createLanguageSelector({ compact: true }));
  inner.appendChild(top);

  const header = el('header', 'rounded-2xl border border-[#D4AF37]/30 bg-gradient-to-br from-[#0D1119] to-[#080B12] p-6 space-y-3');
  header.append(
    el(
      'span',
      'inline-flex items-center gap-2 px-3 py-1 rounded-full border border-[#F59E0B]/45 bg-[#F59E0B]/12 text-[#FCD34D] text-[11px] font-bold',
      `⚠ ${t('privacy.playStatusBadge')}`,
    ),
    el('h1', 'font-[Manrope] text-2xl sm:text-3xl font-extrabold text-white', t('privacy.title')),
    el(
      'p',
      'text-xs text-[#94A3B8] leading-relaxed',
      'Dernière mise à jour documentaire : 2026-12-22 — Ce document décrit fidèlement les services réellement intégrés dans NOVEXIA GOLD IA et les vérifications encore requises avant toute publication sur Google Play. L’application n’est pas présentée comme certifiée conforme tant que ces vérifications restent ouvertes.',
    ),
  );
  inner.appendChild(header);

  inner.appendChild(
    sectionCard('1. Données des comptes authentifiés par e-mail ou Google', [
      'Identité du compte : adresse e-mail, nom complet affiché, identifiant interne (userId), fournisseur (email ou google), état de vérification e-mail.',
      'Sécurité des mots de passe : hachage salé côté serveur via scrypt (aucun mot de passe stocké en clair). Jetons de session opaques et jetons de réinitialisation expirant après 30 minutes.',
      'Préférences & activité : unité de temps préférée, fuseau horaire, historique des signaux XAUUSD générés, solde de tentatives quotidiennes gratuites et crédits publicitaires vérifiés (SSV), notifications liées au compte.',
      'Isolation stricte : les notifications administrateur (nouvelles demandes de paiement TXID, nouvelles demandes de suppression) sont réservées au rôle ADMIN et bloquées côté serveur, interface client et règles Firestore.',
      'Suppression : vous pouvez supprimer votre compte à tout moment depuis votre Profil / Paramètres ou soumettre une demande via le formulaire web public sans connexion.',
    ]),
  );

  inner.appendChild(
    sectionCard(
      '2. Données transmises à l’API Google Gemini (serveur uniquement)',
      [
        'Moteur d’analyse XAUUSD (server/analysis/aiEngine.ts) : uniquement un instantané technique en lecture seule (symbole XAUUSD, prix de marché, horodatage, direction quantitative, indicateurs techniques, 12 derniers événements de structure, zones S/R, Entry/SL/TP1–TP3, R:R, score de confluence, risque macro, invalidation).',
        'Assistante IA Trading 24/24 (server/analysis/tradingAssistant.ts) : le message saisi par l’utilisateur, l’historique récent de la conversation (max 8 tours), la langue choisie (7 langues) et, uniquement si la case est cochée, l’instantané technique XAUUSD en lecture seule.',
        'Garantie Zéro PII & non-conservation : aucune adresse e-mail, nom, mot de passe, UID, adresse wallet, TXID ni clé API n’est transmis à Google Gemini. Les appels utilisent store: false côté serveur afin d’éviter la rétention des requêtes.',
        'Clé protégée : GEMINI_API_KEY reste exclusivement côté serveur (Node.js/Express) et n’est jamais exposée au navigateur.',
      ],
      'info',
    ),
  );

  inner.appendChild(
    sectionCard('3. Google AdMob & système de consentement (UMP)', [
      'Application Web vs APK Android : le SDK officiel Google Mobile Ads fonctionne exclusivement dans l’application Android native (APK compilé). Aucune publicité AdMob factice n’est affichée sur le navigateur web.',
      'Données potentiellement collectées par AdMob sur Android (à déclarer dans Data Safety Google Play) : identifiant publicitaire Android (AAID), adresse IP (localisation approximative), interactions publicitaires et diagnostics techniques selon le consentement utilisateur.',
      'Consentement RGPD / UMP : un réglage de consentement est disponible dans le Profil. Avant publication Google Play, le SDK natif Android Google UMP (User Messaging Platform) doit être intégré pour recueillir et respecter le choix EEA/UK.',
      'Utilisateurs NOVEXIA AD-FREE : aucune publicité n’est affichée après validation de l’accès AD-FREE à vie.',
      'Publicités récompensées : validées uniquement via Google AdMob Server-Side Verification (SSV), plafond strict de 10 récompenses/jour pour les comptes FREE.',
    ]),
  );

  inner.appendChild(
    sectionCard(
      '4. Paiement en cryptomonnaie (15 USDT) & règles Google Play',
      [
        'Constat de risque majeur : NOVEXIA GOLD IA propose actuellement un paiement unique de 15 USDT (TRC20 / BEP20 / ERC20) pour débloquer l’accès numérique « NOVEXIA AD-FREE à vie » (suppression des publicités).',
        'Règle Google Play Payments : la suppression des publicités dans une application Android distribuée sur Google Play constitue un bien/avantage numérique in-app. En règle générale, Google Play impose Google Play Billing pour ce type d’achat (sauf éligibilité documentée à un programme de facturation alternative ou achat strictement web hors flux in-app).',
        'Décision actuelle : aucune nouvelle fonctionnalité de paiement externe n’a été ajoutée et le système existant est conservé en attente de votre arbitrage produit et juridique avant soumission Google Play.',
        'Conservation comptable / anti-fraude : en cas de suppression de compte, l’adresse e-mail et le nom sont anonymisés dans les journaux de paiement tandis que l’empreinte TXID/montant est conservée sous forme pseudonymisée afin d’empêcher la réutilisation frauduleuse d’une transaction.',
      ],
      'warn',
    ),
  );

  inner.appendChild(
    sectionCard('5. Services tiers & conservation', [
      'Firebase Authentication & Cloud Firestore : gestion des connexions Google et synchronisation protégée par règles Firestore.',
      'Fournisseurs de données de marché XAUUSD (ex. Twelve Data côté serveur) : seuls le symbole XAUUSD et l’unité de temps sont demandés (aucune donnée personnelle).',
      'Suppression & délais : suppression immédiate depuis l’application (Profil → Zone dangereuse) ou sous 30 jours maximum via le formulaire web public.',
      'Note SMTP & Firebase Auth : si vous utilisez également Firebase Authentication côté client, la suppression complète de l’identité Firebase Auth et l’envoi automatique d’e-mails de confirmation nécessitent la configuration serveur SMTP et la Cloud Function / Admin SDK dédiée avant la mise en production.',
    ]),
  );

  const actionRow = el('div', 'flex flex-wrap items-center gap-3 pt-2');
  const delBtn = el(
    'button',
    'px-5 py-2.5 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/45 text-[#FCA5A5] text-xs font-extrabold hover:bg-[#EF4444]/25 cursor-pointer',
    t('privacy.deleteLink'),
  );
  delBtn.type = 'button';
  delBtn.addEventListener('click', options.onOpenDeleteRequest);
  const homeBtn = el(
    'button',
    'px-5 py-2.5 rounded-xl border border-[#D4AF37]/40 text-[#F0D98A] text-xs font-bold hover:bg-[#D4AF37]/10 cursor-pointer',
    t('common.backHome'),
  );
  homeBtn.type = 'button';
  homeBtn.addEventListener('click', options.onBack);
  actionRow.append(delBtn, homeBtn);
  inner.appendChild(actionRow);

  wrap.appendChild(inner);
  return wrap;
}

export function renderAccountDeletionRequestView(options: {
  onBack: () => void;
  onOpenPrivacy: () => void;
}): HTMLElement {
  const wrap = el('div', 'min-h-screen bg-[#06080D] text-[#E2E8F0] px-4 sm:px-6 py-8');
  const inner = el('div', 'max-w-xl mx-auto space-y-6');

  const top = el('div', 'flex flex-wrap items-center justify-between gap-3');
  const backBtn = el(
    'button',
    'px-3.5 py-2 rounded-lg border border-white/[0.14] text-xs font-semibold text-[#CBD5E1] hover:text-white cursor-pointer',
    t('common.backHome'),
  );
  backBtn.type = 'button';
  backBtn.addEventListener('click', options.onBack);
  top.append(backBtn, createLanguageSelector({ compact: true }));
  inner.appendChild(top);

  const card = el('div', 'rounded-2xl border border-[#EF4444]/35 bg-[#0D1119] p-6 sm:p-7 space-y-5');
  card.append(
    el(
      'span',
      'inline-flex items-center px-3 py-1 rounded-full border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D] text-[10px] font-bold',
      t('privacy.playStatusBadge'),
    ),
    el('h1', 'font-[Manrope] text-2xl font-extrabold text-white', t('del.webTitle')),
    el('p', 'text-xs text-[#94A3B8] leading-relaxed', t('del.webSub')),
  );

  const statusBox = el('div', 'hidden px-4 py-3 rounded-xl text-xs border leading-relaxed');
  card.appendChild(statusBox);

  const form = document.createElement('form');
  form.className = 'space-y-4';

  const emailIn = document.createElement('input');
  emailIn.type = 'email';
  emailIn.required = true;
  emailIn.placeholder = 'vous@exemple.com';
  emailIn.className =
    'w-full px-3.5 py-2.5 rounded-xl bg-[#06080D] border border-white/[0.14] text-sm text-white focus:border-[#D4AF37] focus:outline-none';

  const reasonIn = document.createElement('textarea');
  reasonIn.rows = 3;
  reasonIn.placeholder = t('del.reasonPh');
  reasonIn.className =
    'w-full px-3.5 py-2.5 rounded-xl bg-[#06080D] border border-white/[0.14] text-xs text-white focus:border-[#D4AF37] focus:outline-none';

  // Hidden honeypot anti-spam field
  const honey = document.createElement('input');
  honey.type = 'text';
  honey.name = 'website';
  honey.tabIndex = -1;
  honey.autocomplete = 'off';
  honey.className = 'hidden';

  const ackLbl = el('label', 'flex items-start gap-2.5 text-xs text-[#CBD5E1] cursor-pointer leading-relaxed');
  const ackCb = document.createElement('input');
  ackCb.type = 'checkbox';
  ackCb.required = true;
  ackCb.className = 'mt-0.5 w-4 h-4 accent-[#EF4444] shrink-0';
  ackLbl.append(ackCb, el('span', '', t('del.webAck')));

  const submitBtn = el(
    'button',
    'w-full py-3 rounded-xl bg-[#EF4444] text-white text-xs font-extrabold hover:bg-[#DC2626] cursor-pointer transition',
    t('del.webSubmit'),
  );
  submitBtn.type = 'submit';

  const emailField = el('div', 'space-y-1.5');
  emailField.append(el('label', 'block text-xs font-semibold text-[#E2E8F0]', t('auth.accountEmail')), emailIn);

  const reasonField = el('div', 'space-y-1.5');
  reasonField.append(el('label', 'block text-xs font-semibold text-[#E2E8F0]', t('del.reasonPh')), reasonIn);

  form.append(emailField, reasonField, honey, ackLbl, submitBtn);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    statusBox.classList.add('hidden');
    submitBtn.disabled = true;
    try {
      const res = await saasApi.submitWebDeletionRequest({
        email: emailIn.value.trim(),
        reason: reasonIn.value.trim(),
        acknowledged: ackCb.checked,
        website: honey.value,
      });
      statusBox.className =
        'px-4 py-3 rounded-xl text-xs border border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7] leading-relaxed';
      statusBox.textContent = res.message;
      form.reset();
    } catch (err) {
      statusBox.className =
        'px-4 py-3 rounded-xl text-xs border border-[#EF4444]/40 bg-[#EF4444]/12 text-[#FCA5A5] leading-relaxed';
      statusBox.textContent = err instanceof Error ? err.message : t('common.error');
    } finally {
      submitBtn.disabled = false;
    }
  });

  const privRow = el('div', 'pt-2 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]');
  privRow.appendChild(el('span', '', 'Traitement sous 30 jours maximum. Les preuves de paiement sont anonymisées.'));
  const privBtn = el(
    'button',
    'text-[#F0D98A] font-semibold hover:underline cursor-pointer',
    t('privacy.link'),
  );
  privBtn.type = 'button';
  privBtn.addEventListener('click', options.onOpenPrivacy);
  privRow.appendChild(privBtn);

  card.append(form, privRow);
  inner.appendChild(card);
  wrap.appendChild(inner);
  return wrap;
}

export function openDeleteAccountModal(options: {
  email: string;
  onDeleted: () => void;
}): void {
  const backdrop = el(
    'div',
    'fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4',
  );
  const dialog = el(
    'div',
    'w-full max-w-md rounded-2xl border border-[#EF4444]/50 bg-[#0D1119] p-6 space-y-4 shadow-2xl',
  );
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');

  dialog.append(
    el('h2', 'font-[Manrope] text-lg font-extrabold text-white', t('del.title')),
    el('p', 'text-xs text-[#CBD5E1] leading-relaxed', t('del.subtitle')),
    el(
      'div',
      'rounded-xl border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-[11px] text-[#FDE68A] leading-relaxed',
      `Compte ciblé : ${options.email}. Vos données personnelles applicatives (profil, sessions, notifications, historique de signaux, crédits) seront effacées définitivement. Les journaux de paiement USDT sont pseudonymisés à des fins anti-fraude.`,
    ),
  );

  const errBox = el('div', 'hidden px-3 py-2 rounded-lg text-xs border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]');
  dialog.appendChild(errBox);

  const confirmWord = t('del.confirmWord');
  const confirmIn = document.createElement('input');
  confirmIn.type = 'text';
  confirmIn.placeholder = confirmWord;
  confirmIn.className =
    'w-full px-3.5 py-2.5 rounded-xl bg-[#06080D] border border-[#EF4444]/40 text-sm font-mono text-white focus:outline-none';

  const reasonIn = document.createElement('input');
  reasonIn.type = 'text';
  reasonIn.placeholder = t('del.reasonPh');
  reasonIn.className =
    'w-full px-3.5 py-2 rounded-xl bg-[#06080D] border border-white/[0.14] text-xs text-white focus:outline-none';

  const btnRow = el('div', 'flex flex-wrap justify-end gap-2 pt-2');
  const cancelBtn = el(
    'button',
    'px-4 py-2.5 rounded-xl border border-white/[0.15] text-xs font-semibold text-[#CBD5E1] hover:text-white cursor-pointer',
    t('common.close'),
  );
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => backdrop.remove());

  const delBtn = el(
    'button',
    'px-4 py-2.5 rounded-xl bg-[#EF4444] text-white text-xs font-extrabold hover:bg-[#DC2626] cursor-pointer disabled:opacity-50',
    t('del.submitBtn'),
  );
  delBtn.type = 'button';
  delBtn.disabled = true;

  confirmIn.addEventListener('input', () => {
    const val = confirmIn.value.trim().toUpperCase();
    delBtn.disabled = val !== 'SUPPRIMER' && val !== 'DELETE';
  });

  delBtn.addEventListener('click', async () => {
    delBtn.disabled = true;
    errBox.classList.add('hidden');
    try {
      await saasApi.deleteAccount({
        confirmation: confirmIn.value.trim().toUpperCase(),
        reason: reasonIn.value.trim(),
      });
      clearLocalUserData();
      backdrop.remove();
      options.onDeleted();
    } catch (err) {
      errBox.classList.remove('hidden');
      errBox.textContent = err instanceof Error ? err.message : t('common.error');
      delBtn.disabled = false;
    }
  });

  btnRow.append(cancelBtn, delBtn);
  dialog.append(
    el('label', 'block text-[11px] font-semibold text-[#FCA5A5]', t('del.confirmLabel')),
    confirmIn,
    reasonIn,
    btnRow,
  );
  backdrop.appendChild(dialog);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) backdrop.remove();
  });
  document.body.appendChild(backdrop);
}
