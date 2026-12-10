// 404 for every unknown route (App Flow §9; Design Brief W13).
import { SearchX } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';

export default async function NotFound() {
  const t = await getTranslations('errors');
  return (
    <main
      id="content"
      className="mx-auto flex min-h-[70dvh] max-w-task flex-col items-center justify-center gap-4 px-4 text-center"
    >
      <span className="flex size-14 items-center justify-center rounded-control bg-primary-light text-primary">
        <SearchX aria-hidden="true" className="size-7" />
      </span>
      <h1 className="text-h1">{t('notFoundTitle')}</h1>
      <p className="text-body text-muted">{t('notFoundBody')}</p>
      <Link
        href="/home"
        className="press inline-flex min-h-12 items-center justify-center rounded-control bg-primary px-6 text-h3 text-white shadow-primary"
      >
        {t('goHome')}
      </Link>
    </main>
  );
}
