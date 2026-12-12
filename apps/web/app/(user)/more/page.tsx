// /more (App Flow §2.1, §8; Design Brief W14).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MoreMenu } from '../../../features/account/more-menu';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: t('more') };
}

export default function MorePage() {
  return <MoreMenu />;
}
