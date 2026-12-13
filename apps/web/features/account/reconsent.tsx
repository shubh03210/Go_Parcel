'use client';
// Re-consent screen (App Flow §3.1, PRIV-001, access spec §7.3): each legal text in GET /me `reconsent[]`,
// **Agree** ⇢ PATCH /me { consents } (allowed in every status) → continue; **Log out** → `/`. The web enforces
// it; the server only reports (OP-18).
import { Banner, Button, Card } from '@goparcel/ui';
import { FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { call } from '../auth/call';
import { api } from '../auth/client';
import { useProblemText } from '../auth/problem-text';
import { useSession } from './session';

const LINKS: Readonly<Record<string, string | undefined>> = {
  TERMS: '/legal/terms',
  PRIVACY: '/legal/privacy',
};

export function Reconsent() {
  const t = useTranslations('account');
  const tc = useTranslations('common');
  const problemText = useProblemText();
  const { me, legal, setMe, logout } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const agree = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const result = await call(
      api.PATCH('/api/v1/me', {
        body: { consents: me.reconsent.map((kind) => ({ kind, version: legal[kind] })) },
      }),
    );
    setBusy(false);
    if (result.ok) setMe(result.data);
    else setError(problemText(result));
  };

  return (
    <section aria-labelledby="reconsent-title" className="mx-auto flex max-w-task flex-col gap-5">
      <h1 id="reconsent-title" className="text-h1">
        {t('reconsentTitle')}
      </h1>
      <p className="text-body text-muted">{t('reconsentBody')}</p>
      <Card className="flex flex-col gap-3">
        <ul className="flex flex-col gap-3">
          {me.reconsent.map((kind) => {
            const href = LINKS[kind];
            return (
              <li key={kind} className="flex items-center gap-3">
                <FileText aria-hidden="true" className="size-5 shrink-0 text-primary" />
                {href === undefined ? (
                  <span className="text-body font-semibold">{t(`legalText.${kind}`)}</span>
                ) : (
                  <Link href={href} className="text-body font-semibold text-primary underline">
                    {t(`legalText.${kind}`)}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </Card>
      {error !== undefined && (
        <Banner tone="error" live>
          {error}
        </Banner>
      )}
      <div className="flex flex-col gap-2">
        <Button
          size="lg"
          fullWidth
          loading={busy}
          loadingText={tc('pleaseWait')}
          onClick={() => void agree()}
        >
          {t('agree')}
        </Button>
        <Button variant="outline" size="lg" fullWidth onClick={() => void logout(false, '/')}>
          {t('logOut')}
        </Button>
      </div>
    </section>
  );
}
