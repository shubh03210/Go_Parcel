// /home (App Flow §2.4, USER-003, Design Brief W2): Send and Travel tabs.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HomeTabs } from '../../../features/account/home-tabs';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: t('home') };
}

interface Props {
  searchParams: Promise<{ tab?: string | string[] }>;
}

export default async function HomePage({ searchParams }: Props) {
  const { tab } = await searchParams;
  return <HomeTabs tab={tab === 'travel' ? 'travel' : 'send'} />;
}
