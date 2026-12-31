'use client';
// Online payment of a booking (P5-10; money spec §14, OP-15, OP-16; App Flow §5.2, §9; PAY-001/002, BR-06):
// - `/bookings/:id/pay` ⇢ GET /bookings/:id: amount P, countdown to `paymentDueAt`, **Pay ₹X** ⇢ POST
//   /bookings/:id/payments → top-level redirect to `checkout.url` (the provider returns to /pay/status). Not awaiting
//   payment (or not the sender) → /bookings/:id. PAYMENT_WINDOW_CLOSED → "Payment time ran out" → the parcel's
//   matches; PAYMENT_UNAVAILABLE → retry text (the window does not extend).
// - `/bookings/:id/pay/status` polls GET /bookings/:id every 3 s until `paymentDueAt` + 2 min: CONFIRMED →
//   /bookings/:id "Pack your parcel"; latest attempt FAILED (window open) → **Try again**; PAYMENT_EXPIRED →
//   "Time ran out. Any amount taken is refunded automatically." The provider's return never counts as success.
import { BackLink, Button, buttonClasses } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { call, codeOf } from '../auth/call';
import { api } from '../auth/client';
import { useFormat } from '../data/format';
import { useApi } from '../data/use-api';
import { Facts, FormMessage, LoadFailed, Loading, PageFrame } from '../data/ui';
import { countdown, openProviderPage, useMoneyProblem, useNow } from './shared';

const POLL_MS = 3000;
const GRACE_MS = 2 * 60_000;

function useBooking(bookingId: string) {
  return useApi(
    () => api.GET('/api/v1/bookings/{id}', { params: { path: { id: bookingId } } }),
    [bookingId],
  );
}

function Frame({
  bookingId,
  title,
  children,
}: {
  bookingId: string;
  title: string;
  children: ReactNode;
}) {
  const t = useTranslations('money');
  return (
    <PageFrame
      back={
        <BackLink href={`/bookings/${bookingId}`} as={Link}>
          {t('backToBooking')}
        </BackLink>
      }
      title={title}
    >
      {children}
    </PageFrame>
  );
}

export function PayScreen({ bookingId }: { bookingId: string }) {
  const t = useTranslations('money');
  const tl = useTranslations('loading');
  const tc = useTranslations('common');
  const f = useFormat();
  const router = useRouter();
  const now = useNow();
  const problemText = useMoneyProblem();
  const { state, reload } = useBooking(bookingId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [closed, setClosed] = useState(false);

  const b = state.kind === 'ready' ? state.data : undefined;
  const payable = b?.viewerRole === 'SENDER' && b.status === 'ACCEPTED_AWAITING_PAYMENT';
  useEffect(() => {
    if (b !== undefined && !payable) router.replace(`/bookings/${bookingId}`);
  }, [b, payable, bookingId, router]);

  if (state.kind !== 'ready' || !payable) {
    return (
      <Frame bookingId={bookingId} title={t('payTitle')}>
        {state.kind === 'error' ? (
          <LoadFailed failure={state.failure} onRetry={reload} />
        ) : (
          <Loading label={tl('label')} rows={2} />
        )}
      </Frame>
    );
  }

  const booking = state.data;
  const amount = booking.pricePaise ?? 0;
  const due = booking.paymentDueAt;
  const timeUp = closed || (due !== null && Date.parse(due) <= now);

  const pay = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    const result = await call(
      api.POST('/api/v1/bookings/{id}/payments', { params: { path: { id: bookingId } } }),
    );
    if (result.ok && openProviderPage(result.data.checkout.url)) return; // the page unloads
    setBusy(false);
    if (result.ok) {
      setError(problemText({ ok: false, problem: undefined, status: 502, retryAfter: undefined }));
      return;
    }
    const code = codeOf(result);
    if (code === 'PAYMENT_WINDOW_CLOSED') {
      setClosed(true);
      return;
    }
    if (code === 'STATE_CONFLICT') {
      reload();
      return;
    }
    setError(problemText(result));
  };

  return (
    <Frame bookingId={bookingId} title={t('payTitle')}>
      <p className="-mt-3 text-body text-muted">{t('payIntro', { code: booking.shortCode })}</p>
      <div className="flex flex-col gap-4 rounded-card border border-border bg-surface px-4 py-4">
        <Facts
          rows={[
            [t('amount'), f.money(amount)],
            [t('method'), t('online')],
            due !== null && [
              t('timeLeft'),
              <span key="left" data-testid="pay-countdown">
                {countdown(due, now)}
              </span>,
            ],
          ]}
        />
      </div>
      {timeUp ? (
        <>
          <FormMessage tone="error">{t('windowClosed')}</FormMessage>
          <Link
            href={`/parcels/${booking.parcel.id}/matches`}
            className={buttonClasses({ variant: 'secondary', fullWidth: true })}
          >
            {t('findAnother')}
          </Link>
        </>
      ) : (
        <>
          <FormMessage tone="error">{error}</FormMessage>
          <Button
            size="lg"
            fullWidth
            loading={busy}
            loadingText={tc('pleaseWait')}
            onClick={() => void pay()}
          >
            {t('pay', { amount: f.money(amount) })}
          </Button>
          <p className="text-small text-muted">{t('payNote')}</p>
        </>
      )}
    </Frame>
  );
}

type StatusView = 'confirming' | 'failed' | 'expired' | 'timeout';

export function PayStatus({ bookingId }: { bookingId: string }) {
  const t = useTranslations('money');
  const router = useRouter();
  const [view, setView] = useState<StatusView>('confirming');
  const [parcelId, setParcelId] = useState<string | undefined>();
  const [windowOpen, setWindowOpen] = useState(false);

  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let deadline = Number.POSITIVE_INFINITY;
    const poll = async (): Promise<void> => {
      const result = await call(
        api.GET('/api/v1/bookings/{id}', { params: { path: { id: bookingId } } }),
      );
      if (!live) return;
      if (result.ok) {
        const b = result.data;
        setParcelId(b.parcel.id);
        if (b.paymentDueAt !== null) deadline = Date.parse(b.paymentDueAt) + GRACE_MS;
        if (b.status === 'PAYMENT_EXPIRED') {
          setView('expired');
          return;
        }
        if (b.status !== 'ACCEPTED_AWAITING_PAYMENT') {
          // CONFIRMED (or any later or ended state): the booking screen tells the rest.
          router.replace(
            b.status === 'CONFIRMED' ? `/bookings/${bookingId}?paid=1` : `/bookings/${bookingId}`,
          );
          return;
        }
        const attempt = b.payment.latestAttempt?.status;
        if (attempt === 'FAILED' || attempt === 'EXPIRED') {
          setWindowOpen(b.paymentDueAt !== null && Date.parse(b.paymentDueAt) > Date.now());
          setView('failed');
          return;
        }
      }
      if (Date.now() > deadline) {
        setView('timeout');
        return;
      }
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [bookingId, router]);

  return (
    <Frame bookingId={bookingId} title={t('statusTitle')}>
      {view === 'confirming' && (
        <div className="flex flex-col gap-2">
          <FormMessage tone="info">{t('confirming')}</FormMessage>
          <p className="text-small text-muted">{t('confirmingNote')}</p>
        </div>
      )}
      {view === 'failed' && (
        <>
          <FormMessage tone="error">{t('failed')}</FormMessage>
          {windowOpen ? (
            <Link
              href={`/bookings/${bookingId}/pay`}
              className={buttonClasses({ size: 'lg', fullWidth: true })}
            >
              {t('tryAgain')}
            </Link>
          ) : (
            <FormMessage tone="info">{t('windowClosed')}</FormMessage>
          )}
        </>
      )}
      {view === 'expired' && (
        <>
          <FormMessage tone="info">{t('expired')}</FormMessage>
          {parcelId !== undefined && (
            <Link
              href={`/parcels/${parcelId}/matches`}
              className={buttonClasses({ variant: 'secondary', fullWidth: true })}
            >
              {t('findAnother')}
            </Link>
          )}
        </>
      )}
      {view === 'timeout' && (
        <>
          <FormMessage tone="info">{t('stillConfirming')}</FormMessage>
          <Link
            href={`/bookings/${bookingId}`}
            className={buttonClasses({ variant: 'secondary', fullWidth: true })}
          >
            {t('viewBooking')}
          </Link>
        </>
      )}
    </Frame>
  );
}
