import { ar } from './ar.ts';
import { de } from './de.ts';
import { en } from './en.ts';
import { es } from './es.ts';
import { fr, type TranslationDict, type TranslationKey } from './fr.ts';
import { ru } from './ru.ts';
import { zh } from './zh.ts';
import {
  SUPPORTED_LANGUAGES,
  getLanguageMeta,
  isSupportedLang,
  type LangCode,
} from './types.ts';

export { SUPPORTED_LANGUAGES, getLanguageMeta, isSupportedLang };
export type { LangCode, TranslationKey };

const STORAGE_KEY = 'novexia_lang';

const DICTS: Record<LangCode, TranslationDict> = {
  fr,
  en,
  ar,
  es,
  de,
  ru,
  zh,
};

type Listener = (lang: LangCode) => void;
const listeners = new Set<Listener>();

function detectInitialLanguage(): LangCode {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (isSupportedLang(saved)) return saved;
  } catch {
    // Ignore storage unavailability
  }
  return 'fr';
}

let currentLang: LangCode = typeof window !== 'undefined' ? detectInitialLanguage() : 'fr';

export function getLanguage(): LangCode {
  return currentLang;
}

export function applyDocumentLanguage(lang: LangCode = currentLang): void {
  if (typeof document === 'undefined') return;
  const meta = getLanguageMeta(lang);
  document.documentElement.lang = meta.code;
  document.documentElement.dir = meta.dir;
  document.title = t('meta.title');
}

export function setLanguage(lang: LangCode): void {
  if (!isSupportedLang(lang) || lang === currentLang) {
    applyDocumentLanguage(currentLang);
    return;
  }
  currentLang = lang;
  try {
    window.localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // Ignore storage quota errors
  }
  applyDocumentLanguage(lang);
  for (const fn of listeners) {
    fn(lang);
  }
}

export function onLanguageChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function t(key: TranslationKey, vars?: Record<string, string | number>): string {
  const dict = DICTS[currentLang] ?? fr;
  let value = dict[key] ?? fr[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      value = value.replaceAll(`{${k}}`, String(v));
    }
  }
  return value;
}

export function createLanguageSelector(options?: { compact?: boolean }): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className =
    'relative inline-flex items-center shrink-0 rounded-lg border border-white/[0.14] bg-[#0B0E14]/90 hover:border-[#D4AF37]/50 transition';

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('class', 'w-3.5 h-3.5 text-[#F0D98A] ms-2 shrink-0 pointer-events-none');
  for (const d of [
    'M12 2a10 10 0 1 0 0 20a10 10 0 0 0 0-20Z',
    'M2 12h20',
    'M12 2a15.3 15.3 0 0 1 4 10a15.3 15.3 0 0 1-4 10a15.3 15.3 0 0 1-4-10a15.3 15.3 0 0 1 4-10Z',
  ]) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }

  const select = document.createElement('select');
  select.setAttribute('data-lang-selector', '1');
  select.setAttribute('aria-label', t('lang.label'));
  select.className = options?.compact
    ? 'bg-transparent text-[#F8FAFC] text-[11px] font-semibold ps-1.5 pe-2.5 py-1.5 rounded-lg focus:outline-none cursor-pointer appearance-auto max-w-[116px] sm:max-w-none'
    : 'bg-transparent text-[#F8FAFC] text-xs font-semibold ps-1.5 pe-2.5 py-1.5 rounded-lg focus:outline-none cursor-pointer appearance-auto';

  for (const lang of SUPPORTED_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = lang.nativeLabel;
    opt.className = 'bg-[#0B0E14] text-white';
    opt.selected = lang.code === currentLang;
    select.appendChild(opt);
  }

  select.addEventListener('change', () => {
    const next = select.value;
    if (isSupportedLang(next)) {
      setLanguage(next);
    }
  });

  wrap.append(svg, select);
  return wrap;
}
