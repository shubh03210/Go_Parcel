// /money/payout-account (App Flow §2.4, §6.9; money spec §12.1, §14; KYC-004, PD-56): add or change the UPI ID or
// bank account payouts go to. `returnTo` (a path on this site) is where "Done" leads; /money otherwise. In Stage A
// the selfie step is the in-page stub panel (access spec OP-16).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { safeReturnTo } from '../../../../features/auth/navigation';
import { PayoutAccountScreen } from '../../../../features/money/payout-account';
import { isSimulation } from '../../../../features/shell/stage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('money');
  return { title: t('payoutTitle') };
}

interface Props {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}

export default async function Page({ searchParams }: Props) {
  const { returnTo } = await searchParams;
  return (
    <PayoutAccountScreen
      returnTo={safeReturnTo(typeof returnTo === 'string' ? returnTo : undefined)}
      stubSelfie={isSimulation()}
    />
  );
}
