'use client';
// /money/dues (P5-10; money spec §10, §14; App Flow §2.2, §6.9, §9; PAY-009/010) ⇢ GET /me/dues: the total, the
// amounts by role and the items oldest first with their age. **Pay ₹X** ⇢ POST /me/dues/payment-link → the provider's
// payment page (a top-level navigation, OP-16). The link has no return address, so the screen remembers the payment
// in this tab: back here it shows "Payment received — updating" and polls GET /me/dues (every 3 s, 30 s at most),
// then reloads GET /me so the dues banner (App Flow §2.2) goes once the restriction is lifted. Served to SUSPENDED and
// RESTRICTED accounts (App Flow §3.3).
import { Button, Card, EmptyState } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { call, codeOf } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useSession } from '../account/session';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { Facts, FormMessage, LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import { openProviderPage, useMoneyProblem } from './shared';

type Summary = Schemas['DuesSummary'];

/** sessionStorage key: a dues payment started in this tab (link id and start time). */
const PAYING_KEY = 'goparcel.duesPayment';
const POLL_MS = 3000;
const UPDATE_MAX_MS = 30_000;
/** A remembered payment older than this is ignored (the link's own expiry is longer; the user came back later). */
const PAYING_MAX_AGE_MS = 60 * 60_000;
const DAY_MS = 86_400_000;

interface Paying {
  readonly linkId: string;
  readonly at: number;
  readonly totalPaise: number;
}

function readPaying(): Paying | undefined {
  try {
    const raw = window.sessionStorage.getItem(PAYING_KEY);
    if (raw === null) return undefined;
    const value = JSON.parse(raw) as Paying;
    return Date.now() - value.at < PAYING_MAX_AGE_MS ? value : undefined;
  } catch {
    return undefined;
  }
}

function clearPaying(): void {
  try {
    window.sessionStorage.removeItem(PAYING_KEY);
  } catch {
    // Storage unavailable: nothing to clear.
  }
}

export function DuesScreen() {
  const t = useTranslations('money');
  const tl = useTranslations('loading');
  const { state, reload, set } = useApi(() => api.GET('/api/v1/me/dues'), []);
  const session = useSession();
  // undefined: no payment to follow; 'updating': polling after the return; 'slow': 30 s passed.
  const [follow, setFollow] = useState<'updating' | 'slow' | undefined>();

  useEffect(() => {
    const paying = readPaying();
    if (paying === undefined) return;
    let live = true;
    let timer: number | undefined;
    const started = Date.now();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the remembered payment is read once on arrival
    setFollow('updating');
    const poll = async (): Promise<void> => {
      const result = await call(api.GET('/api/v1/me/dues'));
      if (!live) return;
      if (result.ok) {
        set(result.data);
        if (result.data.totalPaise < paying.totalPaise || result.data.totalPaise === 0) {
          clearPaying();
          setFollow(undefined);
          void session.reload(); // the DUES restriction may be lifted: refresh the banners
          return;
        }
      }
      if (Date.now() - started >= UPDATE_MAX_MS) {
        clearPaying();
        setFollow('slow');
        return;
      }
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    timer = window.setTimeout(() => void poll(), POLL_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once when the screen opens
  }, []);

  return (
    <PageFrame title={t('duesTitle')} intro={t('duesIntro')}>
      {follow === 'updating' && <FormMessage tone="info">{t('updating')}</FormMessage>}
      {follow === 'slow' && (
        <div className="flex flex-col gap-2">
          <FormMessage tone="info">{t('updatingSlow')}</FormMessage>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setFollow(undefined);
              reload();
            }}
          >
            {t('refresh')}
          </Button>
        </div>
      )}
      {state.kind === 'error' ? (
        <LoadFailed failure={state.failure} onRetry={reload} />
      ) : state.kind === 'loading' ? (
        <Loading label={tl('label')} rows={3} />
      ) : (
        <DuesView summary={state.data} paying={follow === 'updating'} onNoDues={reload} />
      )}
    </PageFrame>
  );
}

function DuesView({
  summary: s,
  paying,
  onNoDues,
}: {
  summary: Summary;
  paying: boolean;
  onNoDues: () => void;
}) {
  const t = useTranslations('money');
  const tc = useTranslations('common');
  const f = useFormat();
  const problemText = useMoneyProblem();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [now] = useState(() => Date.now());

  if (s.totalPaise === 0) {
    return <EmptyState title={t('noDues')}>{t('duesIntro')}</EmptyState>;
  }

  const pay = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const result = await call(api.POST('/api/v1/me/dues/payment-link'));
    if (result.ok) {
      try {
        window.sessionStorage.setItem(
          PAYING_KEY,
          JSON.stringify({
            linkId: result.data.linkId,
            at: Date.now(),
            totalPaise: s.totalPaise,
          } satisfies Paying),
        );
      } catch {
        // Storage unavailable: the screen still updates when it is opened again.
      }
      if (openProviderPage(result.data.url)) return; // the page unloads
      clearPaying();
    }
    setBusy(false);
    if (!result.ok && codeOf(result) === 'NO_DUES_OWED') onNoDues();
    setError(
      problemText(
        result.ok ? { ok: false, problem: undefined, status: 502, retryAfter: undefined } : result,
      ),
    );
  };

  return (
    <>
      <Card className="flex flex-col gap-3">
        <span className="text-body text-muted">{t('totalDues')}</span>
        <span className="text-h1 tabular-nums" data-testid="dues-total">
          {f.money(s.totalPaise)}
        </span>
        <Facts
          rows={[
            s.senderPaise > 0 && [t('asSender'), f.money(s.senderPaise)],
            s.travelerPaise > 0 && [t('asTraveler'), f.money(s.travelerPaise)],
          ]}
        />
      </Card>
      <FormMessage tone="error">{error}</FormMessage>
      <Button
        size="lg"
        fullWidth
        loading={busy}
        disabled={paying}
        loadingText={tc('pleaseWait')}
        onClick={() => void pay()}
      >
        {t('payDues', { amount: f.money(s.totalPaise) })}
      </Button>
      <p className="-mt-2 text-small text-muted">{t('duesPayNote')}</p>
      <Section title={t('itemsTitle')}>
        <ul className="flex flex-col divide-y divide-border">
          {s.items.map((item) => (
            <li key={item.id} className="flex items-start justify-between gap-3 py-3 first:pt-0">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-body font-semibold">{t(`source.${item.source}`)}</span>
                <span className="text-small text-muted">
                  {item.role === 'SENDER' ? t('asSender') : t('asTraveler')} ·{' '}
                  {t('itemAge', {
                    days: Math.max(0, Math.floor((now - Date.parse(item.createdAt)) / DAY_MS)),
                  })}
                  {item.writtenOff && ` · ${t('writtenOff')}`}
                </span>
                {item.bookingId !== null && (
                  <Link
                    href={`/bookings/${item.bookingId}`}
                    className="text-small font-semibold text-primary underline"
                  >
                    {t('viewBookingLink')}
                  </Link>
                )}
              </div>
              <div className="flex flex-col items-end gap-0.5 text-right">
                <span className="text-body font-semibold tabular-nums">
                  {f.money(item.outstandingPaise)}
                </span>
                {item.outstandingPaise !== item.amountPaise && (
                  <span className="text-small text-muted">
                    {t('outstandingOf', {
                      outstanding: f.money(item.outstandingPaise),
                      amount: f.money(item.amountPaise),
                    })}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
