// Staff console dashboard (ADMIN-002, Design Brief §11.17 dashboard variant): one tile per queue with its
// count and oldest-item age. Counts come from the queue read models added with each feature (P2–P9): KYC, tickets
// and route distance since P3-10 (read in the browser with the staff session); the other tiles show "—".
import { Card } from '@goparcel/ui';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { CONSOLE_ITEMS, consoleHref, navKey } from '../../../../features/admin/console-nav';
import { type CountedQueue, QueueCount } from '../../../../features/review/queue-count';

const COUNTED: ReadonlySet<string> = new Set<CountedQueue>(['kyc', 'tickets', 'routes']);

export async function generateMetadata() {
  const t = await getTranslations('admin');
  return { title: t('nav.dashboard') };
}

export default async function AdminDashboardPage() {
  const t = await getTranslations('admin');
  const queues = CONSOLE_ITEMS.filter((i) => i.queue === true);
  return (
    <div className="flex animate-fade-in flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">{t('nav.dashboard')}</h1>
        <p className="text-body text-muted">{t('dashboardIntro')}</p>
      </div>
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {queues.map(({ slug, icon: Icon }) => (
          <li key={slug}>
            <Link
              href={consoleHref(slug)}
              className="block rounded-card"
              data-testid={`queue-${slug}`}
            >
              <Card interactive className="flex flex-col gap-3">
                <span className="flex items-center gap-2 text-body font-semibold text-dark">
                  <Icon aria-hidden="true" className="size-4.5 text-primary" strokeWidth={2.2} />
                  {t(`nav.${navKey(slug)}`)}
                </span>
                {COUNTED.has(slug) ? (
                  <QueueCount queue={slug as CountedQueue} />
                ) : (
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-amount text-dark" aria-label={t('noCount')}>
                      —
                    </span>
                    <span className="rounded-control bg-border px-2 py-0.5 text-small text-dark">
                      {t('noData')}
                    </span>
                  </span>
                )}
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
