'use client';
import { useTranslations } from 'next-intl';
import { ErrorView, errorCode } from '../features/shell/error-view';

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('errors');
  return (
    <ErrorView
      text={{
        title: t('genericTitle'),
        body: t('genericBody', { code: errorCode(error) }),
        tryAgain: t('tryAgain'),
      }}
      onRetry={reset}
    />
  );
}
