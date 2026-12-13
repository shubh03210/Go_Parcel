// Landing (App Flow §2.4 `/`, Design Brief §3.2, W1): the product promise and Log in; a browser that is
// signed in goes on to /home. Server-rendered and light: it is also a page the bundle budget measures.
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { SignedInRedirect } from '../../features/auth/signed-in-redirect';
import { Banners } from '../../features/shell/banners';

export default async function LandingPage() {
  const t = await getTranslations();
  return (
    <>
      <Banners />
      <SignedInRedirect />
      <main
        id="content"
        className="mx-auto flex min-h-[80dvh] max-w-task animate-fade-in flex-col items-center justify-center gap-6 px-4 py-12 text-center"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- static SVG; next/image would add JavaScript (TD-13) */}
        <img src="/brand/goparcel-mark.svg" alt="" width={96} height={96} fetchPriority="high" />
        <div className="flex flex-col gap-1">
          <p className="text-h1">
            <span className="text-primary">Go</span>
            <span className="text-dark">Parcel</span>
          </p>
          <p className="text-small text-muted">{t('brand.line')}</p>
        </div>
        <h1 className="text-display">{t('brand.promise')}</h1>
        <div className="flex w-full flex-col items-center gap-3">
          <Link
            href="/login"
            className="press inline-flex min-h-12 w-full items-center justify-center rounded-control bg-primary px-6 text-h3 text-white shadow-primary"
          >
            {t('landing.login')}
          </Link>
          <p className="text-small text-muted">{t('landing.newHere')}</p>
        </div>
        <nav
          aria-label={t('landing.legal')}
          className="flex flex-wrap justify-center gap-x-4 gap-y-1"
        >
          <Link href="/legal/terms" className="text-small text-muted underline">
            {t('legal.terms.title')}
          </Link>
          <Link href="/legal/privacy" className="text-small text-muted underline">
            {t('legal.privacy.title')}
          </Link>
          <Link href="/legal/refunds" className="text-small text-muted underline">
            {t('legal.refunds.title')}
          </Link>
        </nav>
      </main>
    </>
  );
}
