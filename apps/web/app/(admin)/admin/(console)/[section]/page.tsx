// One page per console menu entry (App Flow §11.1). Each becomes its queue or monitor with the feature that
// fills it; unknown sections are 404.
import { EmptyState } from '@goparcel/ui';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { CONSOLE_SECTIONS } from '../../../../../features/admin/console-nav';

interface Props {
  params: Promise<{ section: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { section } = await params;
  if (!CONSOLE_SECTIONS.has(section)) return {};
  const t = await getTranslations('admin');
  return { title: t(`nav.${section}`) };
}

export default async function ConsoleSectionPage({ params }: Props) {
  const { section } = await params;
  if (!CONSOLE_SECTIONS.has(section)) notFound();
  const t = await getTranslations('admin');
  return (
    <div className="flex animate-fade-in flex-col gap-6">
      <h1 className="text-h1">{t(`nav.${section}`)}</h1>
      <EmptyState title={t('emptyTitle')}>{t('comingSoon')}</EmptyState>
    </div>
  );
}
