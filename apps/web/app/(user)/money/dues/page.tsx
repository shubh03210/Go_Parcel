// /money/dues (App Flow §2.4, §6.9; money spec §14; PAY-009/010): dues breakdown and the payment link. Linked from
// the dues banners (App Flow §2.2), /more and the §9 dues errors; served to SUSPENDED and RESTRICTED accounts.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DuesScreen } from '../../../../features/money/dues';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('money');
  return { title: t('duesTitle') };
}

export default function Page() {
  return <DuesScreen />;
}
