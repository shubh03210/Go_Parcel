// /account/status (App Flow §8, AUTH-005, Design Brief W13).
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AccountStatus } from '../../../../features/account/account-status';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account');
  return { title: t('statusTitle') };
}

export default function AccountStatusPage() {
  return <AccountStatus />;
}
