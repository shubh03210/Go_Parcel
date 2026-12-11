// Languages of the app (Design Brief §13). English is complete; Hindi strings come from the copy file
// (DD-6), written and reviewed by a native speaker, never machine-translated. Until a Hindi string exists
// the English one is shown.
export const LOCALES = ['en', 'hi'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

/** Cookie holding the chosen language (set by the language switch in /more and on the landing page). */
export const LOCALE_COOKIE = 'NEXT_LOCALE';

export function resolveLocale(value: string | undefined): Locale {
  return (LOCALES as readonly string[]).includes(value ?? '') ? (value as Locale) : DEFAULT_LOCALE;
}

/** India time for every date and time shown (Design Brief §5). */
export const TIME_ZONE = 'Asia/Kolkata';
