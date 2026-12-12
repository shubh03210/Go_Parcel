// Banner stack directly under the header, in App Flow §2.2 priority order: SIMULATION and offline here; the
// account banners (suspended, restricted, KYC, deletion; P2-10) read GET /me and come in through `account`,
// so they always follow these two.
import { FlaskConical } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { OfflineBanner } from './offline-banner';
import { isSimulation } from './stage';

export async function Banners({ account }: { account?: ReactNode } = {}) {
  const t = await getTranslations();
  return (
    <div aria-label={t('shell.notices')} role="region" className="flex flex-col">
      {isSimulation() && (
        // Design Brief §4.1: dark background, white text, amber left stripe.
        <p
          data-testid="simulation-banner"
          className="flex items-center gap-2 border-l-4 border-accent bg-dark px-4 py-2 text-small font-bold text-white sm:px-6"
        >
          <FlaskConical aria-hidden="true" className="size-4 shrink-0" />
          {t('banners.simulation')}
        </p>
      )}
      <OfflineBanner label={t('banners.offline')} />
      {account}
    </div>
  );
}
