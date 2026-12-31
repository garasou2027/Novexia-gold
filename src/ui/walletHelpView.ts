import { el } from './dom.ts';

/**
 * Purely static, offline educational page: « Aide wallet ».
 * Contains zero input fields, zero wallet connections, and zero network requests.
 */
export function renderWalletHelpView(options: { onBack: () => void }): HTMLElement {
  const root = el('div', 'min-h-screen bg-[#06080D] text-[#F8FAFC] flex flex-col');

  const header = el(
    'header',
    'w-full border-b border-[#D4AF37]/25 bg-[#0A0D14]/95 px-4 sm:px-6 py-4',
  );
  const headerInner = el('div', 'max-w-4xl mx-auto flex items-center justify-between gap-4');

  const brand = el('div', 'flex items-center gap-3 min-w-0');
  const mark = el(
    'div',
    'h-9 w-9 shrink-0 rounded-xl border border-[#D4AF37]/50 bg-[#121008] flex items-center justify-center font-[Manrope] text-sm font-black text-[#F0D98A]',
    'N',
  );
  const brandText = el('div', 'min-w-0');
  brandText.append(
    el(
      'div',
      'font-[Manrope] text-xs font-black uppercase tracking-[0.18em] text-[#F0D98A] truncate',
      'NOVEXIA SIGNAL TRADING',
    ),
    el('div', 'text-[11px] text-[#94A3B8] truncate', 'Aide wallet — Guide hors ligne'),
  );
  brand.append(mark, brandText);

  const backBtn = el(
    'button',
    'px-3.5 py-2 rounded-lg border border-[#D4AF37]/45 bg-[#0D1119] text-xs font-bold text-[#F0D98A] hover:border-[#D4AF37] hover:bg-[#D4AF37]/15 transition cursor-pointer whitespace-nowrap',
    '← Retour',
  );
  backBtn.type = 'button';
  backBtn.addEventListener('click', options.onBack);

  headerInner.append(brand, backBtn);
  header.appendChild(headerInner);
  root.appendChild(header);

  const main = el('main', 'flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-6');

  // Title block
  const intro = el('section', 'space-y-2');
  intro.append(
    el(
      'div',
      'inline-block rounded-full border border-[#D4AF37]/45 bg-[#D4AF37]/12 px-3 py-1 text-[10px] font-black uppercase tracking-[0.18em] text-[#F0D98A]',
      'GUIDE DE SÉCURITÉ',
    ),
    el(
      'h1',
      'font-[Manrope] text-2xl sm:text-3xl font-black tracking-tight text-white',
      'Aide wallet',
    ),
    el(
      'p',
      'text-sm text-[#CBD5E1] leading-relaxed max-w-2xl',
      'Cette page est strictement informative : elle ne comporte aucun champ de saisie, aucune connexion de portefeuille et n’effectue aucune requête réseau.',
    ),
  );
  main.appendChild(intro);

  // Prominent warning banner with exact requested sentence
  const warningCard = el(
    'section',
    'rounded-2xl border border-[#D4AF37] bg-gradient-to-r from-[#1A1407] via-[#221908] to-[#1A1407] p-5 sm:p-6 shadow-[0_0_28px_rgba(212,175,55,0.18)] space-y-2',
  );
  warningCard.setAttribute('role', 'alert');
  warningCard.append(
    el(
      'div',
      'text-[10px] font-black uppercase tracking-[0.18em] text-[#D4AF37]',
      'AVERTISSEMENT IMPORTANT',
    ),
    el(
      'p',
      'font-[Manrope] text-base sm:text-lg font-black text-[#F0D98A] leading-snug',
      'Novexia ne vous demandera jamais votre phrase secrète.',
    ),
    el(
      'p',
      'text-xs sm:text-sm text-[#E2E8F0] leading-relaxed',
      'Ne partagez jamais vos 12 ou 24 mots par message, par e-mail, sur un site web ou avec un prétendu support technique.',
    ),
  );
  main.appendChild(warningCard);

  // Section 1: Finding your public address
  const addressCard = el(
    'section',
    'rounded-2xl border border-[#D4AF37]/30 bg-[#0D1119] p-5 sm:p-6 space-y-4',
  );
  addressCard.append(
    el(
      'h2',
      'font-[Manrope] text-lg font-black text-[#F0D98A]',
      '1. Comment retrouver son adresse',
    ),
    el(
      'p',
      'text-sm text-[#CBD5E1] leading-relaxed',
      'Pour retrouver une adresse publique que vous avez déjà utilisée sans manipuler vos clés privées, vérifiez les sources suivantes :',
    ),
  );

  const addressList = el('ul', 'space-y-3 text-sm text-[#E2E8F0]');
  const addressItems: Array<{ title: string; body: string }> = [
    {
      title: 'Historique de la plateforme d’échange',
      body: 'Consultez l’historique des dépôts et des retraits sur vos plateformes d’échange habituelles pour retrouver l’adresse de destination et le réseau utilisé.',
    },
    {
      title: 'E-mails de confirmation',
      body: 'Recherchez dans votre messagerie les anciens reçus de transfert, confirmations de retrait ou notifications de transaction mentionnant votre adresse ou un identifiant de transaction (TXID).',
    },
    {
      title: 'Anciens appareils',
      body: 'Vérifiez vos anciens téléphones, tablettes ou ordinateurs (applications de portefeuille encore installées, captures d’écran archivées ou gestionnaire de mots de passe sécurisé) sur lesquels l’adresse a pu être enregistrée.',
    },
  ];
  for (const item of addressItems) {
    const li = el(
      'li',
      'rounded-xl border border-white/[0.08] bg-[#06080D] p-4 space-y-1',
    );
    li.append(
      el('div', 'font-bold text-white', item.title),
      el('p', 'text-xs sm:text-sm text-[#CBD5E1] leading-relaxed', item.body),
    );
    addressList.appendChild(li);
  }
  addressCard.appendChild(addressList);
  main.appendChild(addressCard);

  // Section 2: Self-recovery of an incomplete seed phrase with btcrecover offline
  const recoverCard = el(
    'section',
    'rounded-2xl border border-[#D4AF37]/30 bg-[#0D1119] p-5 sm:p-6 space-y-4',
  );
  recoverCard.append(
    el(
      'h2',
      'font-[Manrope] text-lg font-black text-[#F0D98A]',
      '2. Comment récupérer une phrase incomplète soi-même',
    ),
    el(
      'p',
      'text-sm text-[#CBD5E1] leading-relaxed',
      'S’il vous manque un ou deux mots, ou si un mot contient une faute de frappe, vous pouvez tenter la récupération vous-même avec l’outil open source btcrecover, strictement hors ligne et sur un ordinateur fiable.',
    ),
  );

  const stepsList = el('ol', 'space-y-3 text-sm text-[#E2E8F0]');
  const steps: Array<{ title: string; body: string }> = [
    {
      title: 'Préparer un ordinateur fiable et hors ligne',
      body: 'Utilisez un ordinateur personnel sain (à jour, sans logiciels douteux) et coupez complètement la connexion Internet (Wi-Fi désactivé, câble Ethernet débranché) avant toute saisie de votre phrase partielle.',
    },
    {
      title: 'Récupérer btcrecover depuis le dépôt officiel avant de se déconnecter',
      body: 'Téléchargez l’outil open source btcrecover depuis sa source officielle, vérifiez son intégrité si possible, puis transférez-le sur l’ordinateur hors ligne.',
    },
    {
      title: 'Exécuter la recherche localement avec votre adresse connue',
      body: 'Lancez btcrecover en local sur votre machine déconnectée en indiquant uniquement votre phrase incomplète et votre adresse publique connue (ou votre clé publique étendue) afin qu’il vérifie les combinaisons possibles sans rien transmettre à l’extérieur.',
    },
    {
      title: 'Sécuriser les fonds une fois l’accès retrouvé',
      body: 'Une fois la phrase complète retrouvée, importez-la dans un portefeuille légitime hors ligne ou sur un appareil matériel, puis notez les mots sur papier en lieu sûr. Si vous craignez une exposition, transférez vos fonds vers une toute nouvelle phrase secrète créée hors ligne.',
    },
  ];
  steps.forEach((step, idx) => {
    const li = el(
      'li',
      'rounded-xl border border-white/[0.08] bg-[#06080D] p-4 flex items-start gap-3',
    );
    const num = el(
      'span',
      'h-6 w-6 shrink-0 rounded-full border border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F0D98A] text-xs font-black flex items-center justify-center mt-0.5',
      String(idx + 1),
    );
    const txt = el('div', 'space-y-1 min-w-0');
    txt.append(
      el('div', 'font-bold text-white', step.title),
      el('p', 'text-xs sm:text-sm text-[#CBD5E1] leading-relaxed', step.body),
    );
    li.append(num, txt);
    stepsList.appendChild(li);
  });
  recoverCard.appendChild(stepsList);

  const note = el(
    'p',
    'rounded-xl border border-white/[0.08] bg-[#080B11] px-4 py-3 text-xs text-[#94A3B8] leading-relaxed',
    'Rappel : ne confiez jamais une phrase même incomplète à un service en ligne, à un forum ou à un inconnu proposant de la retrouver à votre place.',
  );
  recoverCard.appendChild(note);
  main.appendChild(recoverCard);

  root.appendChild(main);
  return root;
}
