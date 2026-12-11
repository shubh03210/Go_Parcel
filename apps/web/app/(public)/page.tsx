// Landing (App Flow §2.4 `/`, Design Brief §3.2): the product promise and Log in. Server-rendered and
// light: it is also the page the bundle budget measures until the handover and recipient pages exist.
import { getTranslations } from 'next-intl/server';
import { Banners } from '../../features/shell/banners';

export default async function LandingPage() {
  const t = await getTranslations();
  return (
    <>
      <Banners />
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
        <div className="flex w-full flex-col items-center gap-2">
          <button
            type="button"
            disabled
            aria-describedby="login-soon"
            className="press min-h-12 w-full rounded-control bg-primary px-6 text-h3 text-white shadow-primary disabled:opacity-60"
          >
            {t('landing.login')}
          </button>
          <p id="login-soon" className="text-small text-muted">
            {t('landing.loginSoon')}
          </p>
        </div>
      </main>
    </>
  );
}
