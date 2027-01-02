'use client';
// /bookings/:id (App Flow §4, §6.5; BOOK-001 … BOOK-008; marketplace spec §13.2) ⇢ GET /bookings/:id: parcel, trip,
// the concrete pickup and delivery stops with halts, price (sender) or "You earn ₹X" (Travel Partner), payment
// method, the other party's first name + initial + KYC badge + rating, and the status timeline. Buttons follow the
// booking's `allowedActions` and the viewer (App Flow §4 rows built in P4):
//   REQUESTED   sender: "Waiting for {name} · expires in hh:mm" · Withdraw request ▣ ⟳
//               Travel Partner: Accept ▣ ⟳ · Reject ▣ → /trips/:id
//   OFFERED     sender: Accept offer ▣ (short-halt checkbox) ⟳ · Decline ▣ → /parcels/:id/offers
//               Travel Partner: "Waiting for sender" · Withdraw offer ▣ → /trips/:id/open-parcels
//   AWAITING PAYMENT  sender: Pay ₹X now → /bookings/:id/pay (P5-10) · Cancel ▣ → /parcels/:id; Travel Partner: Withdraw ▣ (mark) → /trips/:id
//   ended       reason · Find another trip → /parcels/:id/matches (sender) / Back to trip → /trips/:id
// Ops attention: "GoParcel support is handling this booking" · Help. Failures show the §9 text and next step.
import { BackLink, Button, StatusBadge, buttonClasses } from '@goparcel/ui';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { call } from '../auth/call';
import { api } from '../auth/client';
import { Confirm } from '../data/confirm';
import { useFormat } from '../data/format';
import { localName, type MasterData, useMasterData } from '../data/master-data';
import { useApi } from '../data/use-api';
import { Checkbox, Facts, FormMessage, LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import {
  BOOKING_TONE,
  type Booking,
  FailureNote,
  kycGateHref,
  Leg,
  type MarketFailure,
  PartyLine,
  partyName,
  shortestHalt,
  timeLeft,
  useMarketFailure,
} from './shared';

type Command = 'accept' | 'reject' | 'withdraw' | 'cancel';

export function BookingDetail({ bookingId, paid = false }: { bookingId: string; paid?: boolean }) {
  const t = useTranslations('market');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const { state, reload, set } = useApi(
    () => api.GET('/api/v1/bookings/{id}', { params: { path: { id: bookingId } } }),
    [bookingId],
  );
  const back = (
    <BackLink href="/bookings" as={Link}>
      {t('backToBookings')}
    </BackLink>
  );
  if (state.kind !== 'ready' || master.state.kind !== 'ready') {
    return (
      <PageFrame back={back} title={t('bookingsTitle')}>
        {state.kind === 'error' ? (
          <LoadFailed failure={state.failure} onRetry={reload} />
        ) : master.state.kind === 'error' ? (
          <LoadFailed failure={master.state.failure} onRetry={master.retry} />
        ) : (
          <Loading label={tl('label')} rows={4} />
        )}
      </PageFrame>
    );
  }
  return (
    <BookingView
      booking={state.data}
      master={master.state.data}
      back={back}
      paid={paid}
      onChange={set}
    />
  );
}

/** "now" for the countdowns, refreshed every 15 s. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 15_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

function BookingView({
  booking: b,
  master,
  back,
  paid,
  onChange,
}: {
  booking: Booking;
  master: MasterData;
  back: ReactNode;
  paid: boolean;
  onChange: (b: Booking) => void;
}) {
  const t = useTranslations('market');
  const tn = useTranslations('network');
  const tp = useTranslations('parcels');
  const tc = useTranslations('common');
  const locale = useLocale();
  const f = useFormat();
  const router = useRouter();
  const now = useNow();
  const failureOf = useMarketFailure();
  const [failure, setFailure] = useState<MarketFailure | undefined>();
  const [command, setCommand] = useState<Command>('accept');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState(false);
  const [ackError, setAckError] = useState<string | undefined>();

  const sender = b.viewerRole === 'SENDER';
  const name = partyName(
    b.counterpart,
    sender ? t('detail.nameUnknown') : t('detail.senderUnknown'),
  );
  const from = localName(master.city(b.parcel.originCityId), locale) ?? '—';
  const to = localName(master.city(b.parcel.destinationCityId), locale) ?? '—';
  const amount = sender ? b.pricePaise : b.earningPaise;
  const can = (a: Booking['allowedActions'][number]) => b.allowedActions.includes(a);
  const pending = b.status === 'REQUESTED' || b.status === 'OFFERED';
  const receiving = pending && (b.initiator === 'SENDER') !== sender;
  const expired = b.requestExpiresAt !== null && pending && Date.parse(b.requestExpiresAt) <= now;
  const halt = shortestHalt(b.trip.pickupStop, b.trip.deliveryStop);
  const expiredPay = b.paymentDueAt !== null && Date.parse(b.paymentDueAt) <= now;
  const needsAck = sender && b.status === 'OFFERED' && b.trip.shortHalt && !b.shortHaltAck;
  const ended =
    !pending && !['ACCEPTED_AWAITING_PAYMENT', 'CONFIRMED', 'IN_FULFILMENT'].includes(b.status);

  const after: Record<Command, string | null> = {
    accept: null,
    reject: sender ? `/parcels/${b.parcel.id}/offers` : `/trips/${b.trip.id}`,
    withdraw: sender ? null : `/trips/${b.trip.id}/open-parcels`,
    cancel: sender ? `/parcels/${b.parcel.id}` : `/trips/${b.trip.id}`,
  };

  const run = async (): Promise<void> => {
    if (command === 'accept' && needsAck && !ack) {
      setAckError(t('shortHaltAckRequired'));
      return;
    }
    setBusy(true);
    const path = { params: { path: { id: b.id } } };
    const result = await call(
      command === 'accept'
        ? api.POST('/api/v1/bookings/{id}/accept', {
            ...path,
            body: needsAck ? { shortHaltAck: ack } : {},
          })
        : command === 'reject'
          ? api.POST('/api/v1/bookings/{id}/reject', path)
          : command === 'withdraw'
            ? api.POST('/api/v1/bookings/{id}/withdraw', path)
            : api.POST('/api/v1/bookings/{id}/cancel', path),
    );
    setBusy(false);
    setOpen(false);
    if (result.ok) {
      // P6-04: a CONFIRMED cancel inside the pickup sync window is held (202 PENDING_SYNC); the booking is unchanged
      // until the handover check, so stay on it (the pending-sync badge comes with the handover screens, P6-09).
      if (result.data.status === 'PENDING_SYNC') {
        router.refresh();
        return;
      }
      const next = after[command];
      if (next === null) onChange(result.data);
      else router.push(next);
      return;
    }
    const kyc = kycGateHref(result, `/bookings/${b.id}`, sender ? 'ACCEPT_OFFER' : 'ACCEPT', b.id);
    if (command === 'accept' && kyc !== undefined) {
      router.push(kyc);
      return;
    }
    if (result.problem?.code === 'SHORT_HALT_NOT_ACKNOWLEDGED') {
      setAckError(t('shortHaltAckRequired'));
    }
    setFailure(
      failureOf(result, {
        role: b.viewerRole,
        shipmentId: b.parcel.id,
        tripId: b.trip.id,
        counterpart: name,
      }),
    );
  };

  const ask = (which: Command) => {
    setFailure(undefined);
    setCommand(which);
    setOpen(true);
  };

  const dialog = (() => {
    switch (command) {
      case 'accept':
        return sender
          ? {
              title: t('actions.acceptOfferTitle'),
              body: t('actions.acceptOfferBody', {
                name,
                from,
                to,
                price: amount === undefined ? '' : f.money(amount),
              }),
              confirm: t('actions.acceptOfferConfirm'),
              danger: false,
            }
          : {
              title: t('actions.acceptTitle'),
              body: t('actions.acceptBody', {
                from,
                to,
                amount: amount === undefined ? '' : f.money(amount),
              }),
              confirm: t('actions.acceptConfirm'),
              danger: false,
            };
      case 'reject':
        return sender
          ? {
              title: t('actions.declineTitle'),
              body: t('actions.declineBody'),
              confirm: t('actions.declineConfirm'),
              danger: true,
            }
          : {
              title: t('actions.rejectTitle'),
              body: t('actions.rejectBody'),
              confirm: t('actions.rejectConfirm'),
              danger: true,
            };
      case 'withdraw':
        return sender
          ? {
              title: t('actions.withdrawRequestTitle'),
              body: t('actions.withdrawRequestBody'),
              confirm: t('actions.withdrawConfirm'),
              danger: true,
            }
          : {
              title: t('actions.withdrawOfferTitle'),
              body: t('actions.withdrawOfferBody'),
              confirm: t('actions.withdrawConfirm'),
              danger: true,
            };
      case 'cancel':
        return sender
          ? {
              title: t('actions.cancelTitle'),
              body: t('actions.cancelBody'),
              confirm: t('actions.cancelConfirm'),
              danger: true,
            }
          : {
              title: t('actions.withdrawPaidTitle'),
              body: t('actions.withdrawPaidBody'),
              confirm: t('actions.withdrawPaidConfirm'),
              danger: true,
            };
    }
  })();

  const left = b.requestExpiresAt === null ? '' : timeLeft(b.requestExpiresAt, now);
  const statusLine = (() => {
    if (b.opsAttention !== null) return undefined;
    if (pending && expired) return t('detail.expired');
    if (pending && !receiving) {
      return sender
        ? t('detail.waitingFor', { name, left })
        : t('detail.waitingForSender', { left });
    }
    if (pending && receiving) return t('detail.expiresIn', { left });
    if (b.status === 'ACCEPTED_AWAITING_PAYMENT') {
      return sender && b.paymentDueAt !== null
        ? t('detail.payWithin', { left: timeLeft(b.paymentDueAt, now) })
        : t('detail.waitingPayment');
    }
    if (b.status === 'CONFIRMED') return paid ? t('detail.paid') : t('detail.confirmed');
    return undefined;
  })();

  return (
    <PageFrame
      back={back}
      title={t('bookingTitle', { code: b.shortCode })}
      badge={
        <span>
          <StatusBadge tone={BOOKING_TONE[b.status]}>{t(`bookingStatus.${b.status}`)}</StatusBadge>
        </span>
      }
      intro={t('routeName', { from, to })}
    >
      {b.opsAttention !== null && (
        <div className="flex flex-col gap-2 rounded-control bg-primary-light px-4 py-3 text-body text-primary">
          <span role="status">{t('detail.opsAttention')}</span>
          <Link href="/help" className={buttonClasses({ variant: 'outline', size: 'sm' })}>
            {t('detail.help')}
          </Link>
        </div>
      )}
      {statusLine !== undefined && (
        <FormMessage tone={b.status === 'CONFIRMED' ? 'success' : 'info'}>{statusLine}</FormMessage>
      )}
      {ended && (
        <FormMessage tone="info">
          {b.cancelReason !== null
            ? t(`cancelReason.${b.cancelReason}`)
            : b.status === 'REJECTED' || b.status === 'EXPIRED' || b.status === 'PAYMENT_EXPIRED'
              ? t(`endReason.${b.status}`)
              : t(`bookingStatus.${b.status}`)}
        </FormMessage>
      )}
      <FailureNote failure={failure} />

      <div className="flex flex-col gap-2">
        {can('ACCEPT') && (
          <>
            {needsAck && Number.isFinite(halt) && (
              <Checkbox
                label={t('shortHaltAck', { minutes: halt })}
                checked={ack}
                error={ackError}
                onChange={(v) => {
                  setAck(v);
                  setAckError(undefined);
                }}
              />
            )}
            <Button
              size="lg"
              fullWidth
              onClick={() => {
                if (needsAck && !ack) {
                  setAckError(t('shortHaltAckRequired'));
                  return;
                }
                ask('accept');
              }}
            >
              {sender ? t('actions.acceptOffer') : t('actions.accept')}
            </Button>
          </>
        )}
        {can('REJECT') && (
          <Button
            variant="outline"
            fullWidth
            onClick={() => {
              ask('reject');
            }}
          >
            {sender ? t('actions.decline') : t('actions.reject')}
          </Button>
        )}
        {b.status === 'ACCEPTED_AWAITING_PAYMENT' && sender && !expiredPay && (
          <>
            <Link
              href={`/bookings/${b.id}/pay`}
              className={buttonClasses({ size: 'lg', fullWidth: true })}
            >
              {t('detail.payNow', { price: amount === undefined ? '' : f.money(amount) })}
            </Link>
          </>
        )}
        {can('WITHDRAW') && (
          <Button
            variant="outline"
            fullWidth
            onClick={() => {
              ask('withdraw');
            }}
          >
            {sender ? t('actions.withdrawRequest') : t('actions.withdrawOffer')}
          </Button>
        )}
        {can('CANCEL') && (
          <Button
            variant="ghost"
            fullWidth
            onClick={() => {
              ask('cancel');
            }}
          >
            {sender ? t('actions.cancel') : t('actions.withdrawPaid')}
          </Button>
        )}
        {ended &&
          (sender ? (
            <Link
              href={`/parcels/${b.parcel.id}/matches`}
              className={buttonClasses({ variant: 'secondary', fullWidth: true })}
            >
              {t('detail.findAnother')}
            </Link>
          ) : (
            <Link
              href={`/trips/${b.trip.id}`}
              className={buttonClasses({ variant: 'secondary', fullWidth: true })}
            >
              {t('detail.backToTrip')}
            </Link>
          ))}
      </div>

      {b.deliveryId !== null && (
        <HandoverLinks deliveryId={b.deliveryId} tripId={b.trip.id} sender={sender} />
      )}
      <Section title={t('detail.otherParty')}>
        <PartyLine
          party={b.counterpart}
          fallback={sender ? t('detail.nameUnknown') : t('detail.senderUnknown')}
        />
      </Section>
      <Section title={t('detail.trip')}>
        <Facts rows={[[t('facts.mode'), tn(`mode.${b.trip.mode}`)]]} />
        <Leg
          pickup={b.trip.pickupStop}
          delivery={b.trip.deliveryStop}
          shortHalt={b.trip.shortHalt}
        />
      </Section>
      <Section title={t('detail.money')}>
        <Facts
          rows={[
            amount !== undefined && [
              sender ? t('facts.price') : t('facts.earning'),
              f.money(amount),
            ],
            [t('facts.payment'), tp(`payment.${b.paymentMethod}`)],
            // OP-15: the sender's refunds (amount and status); the traveler's body has none.
            ...b.payment.refunds.map(
              (r, i) =>
                [
                  `${t('detail.refund', { amount: f.money(r.amountPaise) })}${i > 0 ? ` (${String(i + 1)})` : ''}`,
                  t(`detail.refundStatus.${r.status}`),
                ] as const,
            ),
          ]}
        />
      </Section>
      <Section title={t('detail.parcel')}>
        <Facts
          rows={[
            [t('facts.size'), tp(`size.${b.parcel.sizeClass}`)],
            [t('facts.weight'), f.kg(b.parcel.weightG)],
            [t('facts.category'), b.parcel.categoryName ?? t('facts.notGiven')],
            [t('facts.contents'), b.parcel.description ?? t('facts.notGiven')],
            [t('facts.value'), f.money(b.parcel.declaredValuePaise)],
            [t('facts.fragile'), b.parcel.fragile ? t('facts.yes') : t('facts.no')],
            [
              t('facts.window'),
              t('window', {
                start: f.dateTime(b.parcel.windowStart),
                end: f.dateTime(b.parcel.windowEnd),
              }),
            ],
          ]}
        />
      </Section>
      <Section title={t('timelineTitle')}>
        <ol className="flex flex-col gap-2 text-body">
          {b.timeline.map((e) => (
            <li key={`${e.at}-${e.status}`} className="flex justify-between gap-3">
              <span>
                {causeOf(e.cause) === undefined
                  ? t(`bookingStatus.${e.status}`)
                  : t(`cause.${causeOf(e.cause) ?? 'CANCELLED'}`)}
              </span>
              <span className="text-muted tabular-nums">{f.dateTime(e.at)}</span>
            </li>
          ))}
        </ol>
      </Section>

      <Confirm
        open={open}
        onOpenChange={setOpen}
        title={dialog.title}
        description={dialog.body}
        closeLabel={t('actions.keep')}
        action={
          <Button
            variant={dialog.danger ? 'danger' : 'primary'}
            loading={busy}
            loadingText={tc('pleaseWait')}
            onClick={() => void run()}
          >
            {dialog.confirm}
          </Button>
        }
      />
    </PageFrame>
  );
}

const CAUSES = {
  REQUESTED: true,
  OFFERED: true,
  REJECTED: true,
  DECLINED: true,
  EXPIRED: true,
  ACCEPTED: true,
  CANCELLED: true,
  OPS_ATTENTION: true,
} as const;
type Cause = keyof typeof CAUSES;

/** The timeline cause without its detail (`CANCELLED:<reason>`), when it is one the copy names. */
function causeOf(cause: string): Cause | undefined {
  const head = cause.split(':')[0] ?? '';
  return head in CAUSES ? (head as Cause) : undefined;
}

/**
 * The handover screens of a confirmed booking (App Flow §5.2 "Pack your parcel", §5.3–§5.6, §6.6–§6.8; P6-09): the
 * sender packs, hands over and sees the photos; the Travel Partner opens the day of travel, the pickup and delivery
 * screens, and reports loss or damage.
 */
function HandoverLinks({
  deliveryId,
  tripId,
  sender,
}: {
  deliveryId: string;
  tripId: string;
  sender: boolean;
}) {
  const t = useTranslations('market.handover');
  const links = sender
    ? [
        [`/deliveries/${deliveryId}/pack`, t('pack')],
        [`/deliveries/${deliveryId}/pickup`, t('pickup')],
        [`/deliveries/${deliveryId}/return`, t('return')],
        [`/deliveries/${deliveryId}/evidence`, t('photos')],
      ]
    : [
        [`/trips/${tripId}/handovers`, t('dayOfTravel')],
        [`/deliveries/${deliveryId}/pickup`, t('pickup')],
        [`/deliveries/${deliveryId}/deliver`, t('deliver')],
        [`/deliveries/${deliveryId}/report`, t('report')],
        [`/deliveries/${deliveryId}/evidence`, t('photos')],
      ];
  return (
    <Section title={t('title')}>
      <ul className="flex flex-col gap-2">
        {links.map(([href, label], i) => (
          <li key={href}>
            <Link
              href={href ?? '/'}
              className={buttonClasses({
                variant: i === 0 ? 'primary' : 'outline',
                fullWidth: true,
              })}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}
