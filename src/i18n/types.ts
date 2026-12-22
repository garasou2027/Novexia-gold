export type LangCode = 'fr' | 'en' | 'ar' | 'es' | 'de' | 'ru' | 'zh';

export interface LanguageMeta {
  code: LangCode;
  nativeLabel: string;
  shortCode: string;
  dir: 'ltr' | 'rtl';
}

export const SUPPORTED_LANGUAGES: readonly LanguageMeta[] = [
  { code: 'fr', nativeLabel: 'Français', shortCode: 'FR', dir: 'ltr' },
  { code: 'en', nativeLabel: 'English', shortCode: 'EN', dir: 'ltr' },
  { code: 'ar', nativeLabel: 'العربية', shortCode: 'AR', dir: 'rtl' },
  { code: 'es', nativeLabel: 'Español', shortCode: 'ES', dir: 'ltr' },
  { code: 'de', nativeLabel: 'Deutsch', shortCode: 'DE', dir: 'ltr' },
  { code: 'ru', nativeLabel: 'Русский', shortCode: 'RU', dir: 'ltr' },
  { code: 'zh', nativeLabel: '中文', shortCode: 'ZH', dir: 'ltr' },
] as const;

export function isSupportedLang(value: string | null | undefined): value is LangCode {
  return SUPPORTED_LANGUAGES.some((l) => l.code === value);
}

export function getLanguageMeta(code: LangCode): LanguageMeta {
  return SUPPORTED_LANGUAGES.find((l) => l.code === code) ?? SUPPORTED_LANGUAGES[0];
}
