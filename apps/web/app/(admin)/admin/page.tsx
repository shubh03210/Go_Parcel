// Staff console home (App Flow §11), served only on the admin host (proxy.ts). Placeholder until the
// console shell (P1-22).
import { getTranslations } from 'next-intl/server';
import { Logo } from '../../../features/shell/logo';

export default async function AdminHomePage() {
  const t = await getTranslations('admin');
  return (
    <main id="content" className="mx-auto flex max-w-page flex-col gap-4 px-6 py-10">
      <Logo />
      <h1 className="text-h1">{t('title')}</h1>
      <p className="text-body text-muted">{t('comingSoon')}</p>
    </main>
  );
}
