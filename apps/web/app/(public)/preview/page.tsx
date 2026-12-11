// Component preview (DD-3, Plan P1-21): every base component of @goparcel/ui in its states, for the design
// pass and for the accessibility checks in e2e/components.spec.ts. Alpha only: a 404 in pilot.
import {
  Banner,
  Button,
  Card,
  EmptyState,
  HeroCard,
  Input,
  Select,
  Skeleton,
  StatTile,
  StatusBadge,
  Textarea,
  buttonClasses,
} from '@goparcel/ui';
import { CircleCheck, FlaskConical, Info, Package, TriangleAlert, Wallet } from 'lucide-react';
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { CodeDemo, DialogDemo, LoadingButtonDemo } from '../../../features/preview/interactive';
import { isSimulation } from '../../../features/shell/stage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('preview');
  return { title: t('title') };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-h2">{title}</h2>
      {children}
    </section>
  );
}

const PREVIEW_MESSAGES = ['common', 'preview'] as const;

export default async function PreviewPage() {
  if (!isSimulation()) notFound();
  const t = await getTranslations('preview');
  const messages = await getMessages();
  const clientMessages = Object.fromEntries(PREVIEW_MESSAGES.map((key) => [key, messages[key]]));
  return (
    <NextIntlClientProvider messages={clientMessages}>
      <main id="content" className="mx-auto flex max-w-page flex-col gap-10 px-4 py-8 sm:px-6">
        <header className="flex flex-col gap-2">
          <h1 className="text-h1">{t('title')}</h1>
          <p className="text-body text-muted">{t('intro')}</p>
        </header>

        <Section title={t('buttons')}>
          <div className="flex flex-wrap items-center gap-3">
            <Button>{t('primary')}</Button>
            <Button variant="secondary">{t('secondary')}</Button>
            <Button variant="outline">{t('outline')}</Button>
            <Button variant="ghost">{t('ghost')}</Button>
            <Button variant="danger">{t('danger')}</Button>
            <Button disabled>{t('disabled')}</Button>
            <Button size="sm">{t('small')}</Button>
            <LoadingButtonDemo />
          </div>
          <div className="max-w-task">
            <Button size="lg" fullWidth>
              {t('large')}
            </Button>
          </div>
          <a href="#fields" className={buttonClasses({ variant: 'secondary' })}>
            {t('fields')}
          </a>
        </Section>

        <Section title={t('fields')}>
          <div id="fields" className="grid max-w-task gap-4">
            <Input label={t('name')} hint={t('nameHint')} autoComplete="name" />
            <Input
              label={t('phone')}
              inputMode="numeric"
              defaultValue="98765"
              error={t('phoneError')}
            />
            <Select label={t('city')} defaultValue="">
              <option value="" disabled>
                {t('choose')}
              </option>
              <option value="DEL">{t('delhi')}</option>
              <option value="JAI">{t('jaipur')}</option>
            </Select>
            <Textarea label={t('notes')} />
            <Input label={t('name')} disabled defaultValue="Asha K." />
          </div>
        </Section>

        <Section title={t('code')}>
          <CodeDemo />
        </Section>

        <Section title={t('cards')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Card>
              <p className="text-h3">{t('cardTitle')}</p>
              <p className="text-small text-muted">{t('cardBody')}</p>
            </Card>
            <Card interactive>
              <p className="text-h3">{t('cardTitle')}</p>
              <p className="text-small text-muted">{t('cardBody')}</p>
            </Card>
          </div>
          <HeroCard
            icon={<Package className="size-6" />}
            title={t('heroTitle')}
            description={t('heroBody')}
            action={
              <Button variant="outline" className="self-start text-primary">
                {t('heroAction')}
              </Button>
            }
          />
          <div className="grid grid-cols-3 gap-3">
            <StatTile value="3" label={t('statTrips')} />
            <StatTile value="12" label={t('statParcels')} />
            <StatTile value="₹1,640" label={t('statEarned')} />
          </div>
        </Section>

        <Section title={t('badges')}>
          <div className="flex flex-wrap gap-2">
            <StatusBadge tone="neutral">{t('bNeutral')}</StatusBadge>
            <StatusBadge tone="attention">{t('bAttention')}</StatusBadge>
            <StatusBadge tone="active">{t('bActive')}</StatusBadge>
            <StatusBadge tone="success">{t('bSuccess')}</StatusBadge>
            <StatusBadge tone="problem">{t('bProblem')}</StatusBadge>
          </div>
        </Section>

        <Section title={t('banners')}>
          <div className="flex flex-col gap-3">
            <Banner tone="info" icon={<Info />}>
              {t('info')}
            </Banner>
            <Banner tone="success" icon={<CircleCheck />}>
              {t('success')}
            </Banner>
            <Banner tone="warning" icon={<Wallet />}>
              {t('warning')}
            </Banner>
            <Banner
              tone="error"
              icon={<TriangleAlert />}
              action={
                <a href="#fields" className="underline underline-offset-2">
                  {t('payDues')}
                </a>
              }
            >
              {t('error')}
            </Banner>
            <Banner tone="system" icon={<FlaskConical />}>
              {t('system')}
            </Banner>
          </div>
        </Section>

        <Section title={t('dialog')}>
          <div>
            <DialogDemo />
          </div>
        </Section>

        <Section title={t('states')}>
          <EmptyState
            icon={<Package />}
            title={t('emptyTitle')}
            action={<Button variant="secondary">{t('emptyAction')}</Button>}
          >
            {t('emptyBody')}
          </EmptyState>
          <div className="flex flex-col gap-3" aria-hidden="true">
            <Skeleton className="h-8 w-1/2" />
            <Skeleton className="h-24 w-full rounded-card" />
          </div>
        </Section>
      </main>
    </NextIntlClientProvider>
  );
}
