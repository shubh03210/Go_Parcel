// The language cookie (i18n/locales.ts LOCALE_COOKIE) set from the browser when the user picks a language.
import { LOCALE_COOKIE } from '../../i18n/locales';

export function setLocaleCookie(language: 'en' | 'hi'): void {
  // A year; read by next-intl on the server for every page (i18n/request.ts).
  document.cookie = `${LOCALE_COOKIE}=${language}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
