// /login/verify (App Flow §3.1, Design Brief W1 OTP variant): "Enter the code".
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VerifyForm } from '../../../../features/auth/verify-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: t('verifyTitle') };
}

export default async function VerifyPage() {
  const t = await getTranslations('auth');
  return (
    <>
      <h1 className="text-h1">{t('verifyTitle')}</h1>
      <VerifyForm
        consent={{
          terms: LEGAL_DOCUMENTS.TERMS.current,
          privacy: LEGAL_DOCUMENTS.PRIVACY.current,
        }}
      />
    </>
  );
}
