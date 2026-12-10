// Banner stack directly under the header, in App Flow §2.2 priority order. P1-20 provides SIMULATION and
// offline; the account banners (suspended, restricted, dues, KYC, payout account, paused, deletion) read
// GET /me and are added with those features from P2.
import { FlaskConical } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { OfflineBanner } from './offline-banner';
import { isSimulation } from './stage';

export async function Banners() {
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
    </div>
  );
}
