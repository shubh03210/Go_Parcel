// Staff sign-in, `/login` on the admin host (App Flow §11.1 `/admin/login`; ADMIN-001): WhatsApp code +
// authenticator code, and the authenticator set-up at the first sign-in.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { StaffLogin } from '../../../../features/admin/staff-login';
import { Banners } from '../../../../features/shell/banners';
import { Logo } from '../../../../features/shell/logo';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('staffLogin');
  return { title: t('title') };
}

export default async function StaffLoginPage() {
  const t = await getTranslations();
  return (
    <>
      <Banners />
      <main id="content" className="mx-auto flex max-w-task flex-col gap-6 px-4 py-10">
        <div className="flex flex-col items-center gap-2 text-center">
          <Logo size={32} />
          <span className="text-small font-semibold text-muted">{t('admin.badge')}</span>
        </div>
        <h1 className="text-h1">{t('staffLogin.title')}</h1>
        <StaffLogin />
      </main>
    </>
  );
}
