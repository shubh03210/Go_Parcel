// /kyc (App Flow §3.3 KYC gate, KYC-001; Design Brief W5): purpose notice, document choice, Start. Keeps
// `returnTo` and `resume` (App Flow §0.1) for the action that resumes once verified.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { safeReturnTo } from '../../../features/auth/navigation';
import { KycStart } from '../../../features/kyc/kyc';
import { resumeOf } from '../../../features/kyc/resume';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('kyc');
  return { title: t('title') };
}

type Param = string | string[] | undefined;
const one = (value: Param): string | undefined => (typeof value === 'string' ? value : undefined);

interface Props {
  searchParams: Promise<{ returnTo?: Param; resume?: Param; entityId?: Param }>;
}

export default async function KycPage({ searchParams }: Props) {
  const t = await getTranslations('kyc');
  const params = await searchParams;
  return (
    <div className="mx-auto flex max-w-task animate-fade-in flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">{t('title')}</h1>
        <p className="text-body text-muted">{t('intro')}</p>
      </div>
      <KycStart
        returnTo={safeReturnTo(one(params.returnTo))}
        resume={resumeOf(one(params.resume), one(params.entityId))}
      />
    </div>
  );
}
