// Root layout: fonts (Design Brief §5), tokens (DD-2), next-intl, PWA icons and the service worker.
import { colors } from '@goparcel/ui';
import type { Metadata, Viewport } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import { Manrope, Noto_Sans_Devanagari } from 'next/font/google';
import type { ReactNode } from 'react';
import { RegisterServiceWorker } from '../features/shell/register-sw';
import './globals.css';

// Two variable font files in total, self-hosted by next/font (Design Brief §5, §14).
const manrope = Manrope({ subsets: ['latin'], variable: '--font-manrope', display: 'swap' });
const devanagari = Noto_Sans_Devanagari({
  subsets: ['devanagari'],
  variable: '--font-devanagari',
  display: 'swap',
  // Only Hindi text uses it; browsers fetch it when such text appears.
  preload: false,
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('meta');
  return {
    title: { default: t('title'), template: `%s · ${t('title')}` },
    description: t('description'),
    applicationName: t('title'),
    icons: {
      icon: [
        { url: '/brand/goparcel-mark.svg', type: 'image/svg+xml' },
        { url: '/icons/icon-32.png', sizes: '32x32', type: 'image/png' },
        { url: '/icons/icon-16.png', sizes: '16x16', type: 'image/png' },
      ],
      apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
    },
    // Link-preview crawlers see a generic page (architecture §9.3 item 5); nothing personal is indexed.
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: colors.primary,
};

/** Message groups client components read; the rest stays on the server (JavaScript budget, TD-13). */
const CLIENT_MESSAGES = ['nav', 'shell', 'errors', 'common'] as const;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  const messages = await getMessages();
  const clientMessages = Object.fromEntries(CLIENT_MESSAGES.map((key) => [key, messages[key]]));
  return (
    <html lang={locale} className={`${manrope.variable} ${devanagari.variable}`}>
      <body className="min-h-dvh bg-bg antialiased">
        <NextIntlClientProvider messages={clientMessages}>{children}</NextIntlClientProvider>
        {/* Production builds only, so development always sees fresh files. */}
        <RegisterServiceWorker enabled={process.env.NODE_ENV === 'production'} />
      </body>
    </html>
  );
}
