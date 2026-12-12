'use client';
// The gates of App Flow §3.3, applied before a signed-in page shows: changed legal texts → re-consent screen;
// no profile → /onboarding/profile; SUSPENDED → /account/status except the routes it keeps;
// PENDING_DELETION → /settings/privacy.
import { useTranslations } from 'next-intl';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import type { Me } from '../auth/client';
import { currentLocation, withReturnTo } from '../auth/navigation';
import { ErrorView } from '../shell/error-view';
import { PageSkeleton } from '../shell/skeleton';
import { Reconsent } from './reconsent';
import { useSessionLoad } from './session';

/** Routes a SUSPENDED account keeps (App Flow §3.3; BR-41 handovers). */
function servesSuspended(path: string): boolean {
  return (
    path === '/account/status' ||
    path === '/money/dues' ||
    path === '/money/payout-account' ||
    path === '/help' ||
    path.startsWith('/help/') ||
    path.startsWith('/deliveries/') ||
    /^\/trips\/[^/]+\/handovers$/.test(path)
  );
}

/** Where the gates send this user from `path`, or undefined to show the page. */
function gateTarget(me: Me, path: string): string | undefined {
  if (me.status === 'SUSPENDED') return servesSuspended(path) ? undefined : '/account/status';
  if (me.status === 'PENDING_DELETION') {
    return path === '/settings/privacy' ? undefined : '/settings/privacy';
  }
  if (me.profile.needsProfile && path !== '/onboarding/profile') {
    return withReturnTo('/onboarding/profile', currentLocation());
  }
  return undefined;
}

export function SessionGate({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const router = useRouter();
  const path = usePathname();
  const { load, retry } = useSessionLoad();
  const target = load.kind === 'ready' ? gateTarget(load.me, path) : undefined;
  const reconsent = load.kind === 'ready' && load.me.reconsent.length > 0;

  useEffect(() => {
    if (target !== undefined && !reconsent) router.replace(target);
  }, [target, reconsent, router]);

  if (load.kind === 'error') {
    return (
      <ErrorView
        inline
        text={{
          title: t('errors.genericTitle'),
          body: t('errors.genericBody', {
            code: load.status === 0 ? 'NET' : String(load.status),
          }),
          tryAgain: t('errors.tryAgain'),
        }}
        onRetry={retry}
      />
    );
  }
  if (load.kind === 'loading' || (target !== undefined && !reconsent)) {
    return <PageSkeleton label={t('loading.label')} />;
  }
  if (reconsent) return <Reconsent />;
  return children;
}
