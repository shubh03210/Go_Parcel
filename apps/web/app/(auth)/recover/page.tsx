// /recover (App Flow §3.2, AUTH-004): "I changed my number" — old and new number, code, selfie.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NumberChangeFlow } from '../../../features/auth/number-change';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: t('recoverTitle') };
}

export default async function RecoverPage() {
  const t = await getTranslations('auth');
  return (
    <>
      <h1 className="text-h1">{t('recoverTitle')}</h1>
      <p className="text-body text-muted">{t('recoverIntro')}</p>
      <NumberChangeFlow mode="recover" />
    </>
  );
}
