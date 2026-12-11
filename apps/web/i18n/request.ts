// next-intl request config (TRD §4.2: every string through next-intl). No locale in the URL: the language
// is a user setting kept in a cookie, so routes stay as App Flow §2.4 lists them.
import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import en from '../messages/en.json';
import { LOCALE_COOKIE, TIME_ZONE, resolveLocale } from './locales';

type Messages = { [key: string]: string | Messages };

/** Hindi falls back to English key by key until the copy file (DD-6) is complete. */
function withFallback(base: Messages, over: Messages): Messages {
  const out: Messages = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const fallback = base[key];
    out[key] =
      typeof value === 'object' && typeof fallback === 'object'
        ? withFallback(fallback, value)
        : value;
  }
  return out;
}

export default getRequestConfig(async () => {
  const locale = resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  const messages =
    locale === 'en'
      ? en
      : withFallback(
          en,
          ((await import(`../messages/${locale}.json`)) as { default: Messages }).default,
        );
  return { locale, messages, timeZone: TIME_ZONE };
});
