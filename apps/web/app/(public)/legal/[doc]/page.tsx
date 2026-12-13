// Legal pages (App Flow §2.4, PRIV-001; Design Brief W7 text variant): back link, H1, "last updated", body at
// most 640 px, no sticky bar. The Terms and Privacy Notice versions are the ones recorded at sign-up and
// re-consent (contracts LEGAL_DOCUMENTS). The final texts come from counsel; until then each page carries the
// Stage A notice and the summary in the copy file.
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import { BackLink } from '@goparcel/ui';
import type { Metadata } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Banners } from '../../../../features/shell/banners';

const DOCS = {
  terms: LEGAL_DOCUMENTS.TERMS.current,
  privacy: LEGAL_DOCUMENTS.PRIVACY.current,
  refunds: undefined,
  'recipient-privacy': LEGAL_DOCUMENTS.PRIVACY.current,
} as const;

type Doc = keyof typeof DOCS;

const isDoc = (value: string): value is Doc => Object.hasOwn(DOCS, value);

const KEYS: Readonly<Record<Doc, 'terms' | 'privacy' | 'refunds' | 'recipientPrivacy'>> = {
  terms: 'terms',
  privacy: 'privacy',
  refunds: 'refunds',
  'recipient-privacy': 'recipientPrivacy',
};

interface Props {
  params: Promise<{ doc: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { doc } = await params;
  if (!isDoc(doc)) return {};
  const t = await getTranslations('legal');
  return { title: t(`${KEYS[doc]}.title`) };
}

export default async function LegalPage({ params }: Props) {
  const { doc } = await params;
  if (!isDoc(doc)) notFound();
  const t = await getTranslations('legal');
  const format = await getFormatter();
  const key = KEYS[doc];
  const version = DOCS[doc];
  return (
    <>
      <Banners />
      <main id="content" className="mx-auto flex max-w-[40rem] flex-col gap-5 px-4 py-8">
        <BackLink href="/" as={Link}>
          {t('back')}
        </BackLink>
        <h1 className="text-h1">{t(`${key}.title`)}</h1>
        {version !== undefined && (
          <p className="text-small text-muted">
            {t('updated', { date: format.dateTime(new Date(version), { dateStyle: 'long' }) })}
          </p>
        )}
        <p className="rounded-control bg-warning-light px-4 py-3 text-body font-semibold text-warning-text">
          {t('draftNotice')}
        </p>
        <div className="flex flex-col gap-4 text-body text-dark">
          <p>{t(`${key}.summary`)}</p>
        </div>
      </main>
    </>
  );
}
