import { getTranslations } from 'next-intl/server';
import { PageSkeleton } from '../../features/shell/skeleton';

export default async function Loading() {
  const t = await getTranslations('loading');
  return <PageSkeleton label={t('label')} />;
}
