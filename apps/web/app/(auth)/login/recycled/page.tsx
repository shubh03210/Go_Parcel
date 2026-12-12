// /login/recycled (App Flow §3.1, PD-13): selfie step for a long-inactive number, and its no-match result.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RecycledStep } from '../../../../features/auth/recycled';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: t('recycledTitle') };
}

export default function RecycledPage() {
  return <RecycledStep />;
}
