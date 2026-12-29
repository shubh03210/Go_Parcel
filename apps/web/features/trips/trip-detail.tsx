'use client';
// /trips/:id (App Flow §6.3; Design Brief W7; TRIP-001 … TRIP-006): status, stops with times, halts and route
// distance, seat (owner only; the PNR is never shown — only that it is saved, D-07), ticket check, capacity used and
// cash. Actions by status: **Edit** (DRAFT, PENDING_VERIFICATION, PUBLISHED), **Report delay** (PUBLISHED,
// WITHDRAWN, IN_PROGRESS), **Upload new ticket** (ticket rejected or re-upload asked), **Cancel trip** ▣ with a
// reason (DRAFT, PENDING_VERIFICATION, PUBLISHED; ⇢ POST /trips/:id/cancel → /trips), otherwise **Contact support**.
// PUBLISHED: **See matching parcels** → /trips/:id/open-parcels; the requests and bookings of the trip (⇢ GET
// /bookings?tripId=, App Flow §6.3, P4-09) → /bookings/:id. Handovers arrive with custody (P6).
import { TRIP_CANCEL_REASONS } from '@goparcel/contracts/network';
import { BackLink, Button, Select, StatusBadge, Textarea, buttonClasses } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { call } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { Confirm } from '../data/confirm';
import { useFormat } from '../data/format';
import { type MasterData, useMasterData } from '../data/master-data';
import { useMarketProblem } from '../data/problems';
import { TRIP_TONE } from '../data/status';
import { useApi } from '../data/use-api';
import { LiveBookings } from '../market/booking-list';
import { Facts, FormMessage, LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import { StopList } from './stops';
import { TicketState } from './ticket-upload';

type Trip = Schemas['Trip'];
type CancelReason = (typeof TRIP_CANCEL_REASONS)[number];

const EDITABLE: readonly Trip['status'][] = ['DRAFT', 'PENDING_VERIFICATION', 'PUBLISHED'];
const DELAYABLE: readonly Trip['status'][] = ['PUBLISHED', 'WITHDRAWN', 'IN_PROGRESS'];

export function TripDetail({
  tripId,
  published,
}: {
  tripId: string;
  published: string | undefined;
}) {
  const t = useTranslations('trips');
  const tl = useTranslations('loading');
  const master = useMasterData();
  const { state, reload } = useApi(
    () => api.GET('/api/v1/trips/{id}', { params: { path: { id: tripId } } }),
    [tripId],
  );
  const back = (
    <BackLink href="/trips" as={Link}>
      {t('listTitle')}
    </BackLink>
  );
  if (state.kind !== 'ready' || master.state.kind !== 'ready') {
    return (
      <PageFrame back={back} title={t('detailTitle')}>
        {state.kind === 'error' ? (
          <LoadFailed failure={state.failure} onRetry={reload} />
        ) : master.state.kind === 'error' ? (
          <LoadFailed failure={master.state.failure} onRetry={master.retry} />
        ) : (
          <Loading label={tl('label')} />
        )}
      </PageFrame>
    );
  }
  return (
    <TripView trip={state.data} master={master.state.data} back={back} published={published} />
  );
}

function TripView({
  trip,
  master,
  back,
  published,
}: {
  trip: Trip;
  master: MasterData;
  back: ReactNode;
  published: string | undefined;
}) {
  const t = useTranslations('trips');
  const tn = useTranslations('network');
  const tm = useTranslations('market');
  const f = useFormat();
  const cap = trip.capacity;
  const ticketProblem =
    trip.ticket !== null &&
    (trip.ticket.status === 'REJECTED' || trip.ticket.status === 'NEEDS_REUPLOAD');
  const cancellable = EDITABLE.includes(trip.status);

  return (
    <PageFrame
      back={back}
      title={
        trip.trainNumber === null
          ? tn(`mode.${trip.mode}`)
          : t('trainTitle', { number: trip.trainNumber })
      }
      badge={
        <span>
          <StatusBadge tone={TRIP_TONE[trip.status]}>{tn(`tripStatus.${trip.status}`)}</StatusBadge>
        </span>
      }
      intro={trip.firstDepartureAt === null ? undefined : f.dateTime(trip.firstDepartureAt)}
    >
      {published === 'PENDING_VERIFICATION' && (
        <FormMessage tone="success">{t('detail.submitted')}</FormMessage>
      )}
      {published === 'PUBLISHED' && (
        <FormMessage tone="success">{t('detail.published')}</FormMessage>
      )}
      {trip.status === 'PENDING_VERIFICATION' && published === undefined && (
        <FormMessage tone="info">{t('detail.inReview')}</FormMessage>
      )}
      {trip.status === 'DRAFT' && ticketProblem && (
        <FormMessage>{t('detail.ticketRejected')}</FormMessage>
      )}
      {trip.distanceReview && <FormMessage tone="info">{t('detail.distanceReview')}</FormMessage>}
      {trip.status === 'PUBLISHED' && (
        <Section title={tm('section.tripParcels')}>
          <Link
            href={`/trips/${trip.id}/open-parcels`}
            className={buttonClasses({ size: 'lg', fullWidth: true })}
          >
            {tm('section.seeOpenParcels')}
          </Link>
        </Section>
      )}
      {(trip.status === 'PUBLISHED' ||
        trip.status === 'WITHDRAWN' ||
        trip.status === 'IN_PROGRESS') && (
        <LiveBookings query={{ tripId: trip.id }} title={tm('section.tripBookings')} />
      )}
      <Section title={t('review.route')}>
        {trip.stops.length > 0 ? (
          <StopList stops={trip.stops} master={master} showDistance />
        ) : (
          <p className="text-body text-muted">{t('review.noStops')}</p>
        )}
      </Section>
      {trip.mode !== 'CAR' && (
        <Section title={t('seat.title')}>
          <Facts
            rows={[
              [
                trip.mode === 'TRAIN' ? t('seat.coach') : t('seat.busCoach'),
                trip.coach ?? t('review.notSet'),
              ],
              trip.seatPosition !== null
                ? [t('seat.position'), trip.seatPosition]
                : [t('seat.seat'), trip.seat ?? t('review.notSet')],
              trip.mode === 'TRAIN' && [
                t('seat.pnr'),
                trip.pnrSet ? t('review.pnrSaved') : t('review.notSet'),
              ],
              [t('ticket.title'), <TicketState key="ticket" ticket={trip.ticket} />],
            ]}
          />
          <p className="text-small text-muted">{t('detail.seatPrivate')}</p>
        </Section>
      )}
      <Section title={t('capacity.title')}>
        <Facts
          rows={
            cap === null
              ? [[t('review.slots'), t('review.notSet')]]
              : [
                  ...(['S', 'M', 'L'] as const)
                    .filter((s) => cap[s].total > 0)
                    .map(
                      (s) =>
                        [
                          t('capacity.slots', { size: s }),
                          t('detail.used', { used: cap[s].used, total: cap[s].total }),
                        ] as const,
                    ),
                  [
                    t('capacity.weight'),
                    `${f.kg(cap.weightUsedG)} / ${f.kg(cap.weightCapG)}`,
                  ] as const,
                  [
                    t('capacity.cash'),
                    trip.cashEnabled ? t('review.yes') : t('review.no'),
                  ] as const,
                ]
          }
        />
      </Section>
      <div className="flex flex-col gap-2">
        {EDITABLE.includes(trip.status) && (
          <Link
            href={`/trips/${trip.id}/edit${trip.status === 'DRAFT' ? '' : '?step=route'}`}
            className={buttonClasses({ fullWidth: true, size: 'lg' })}
          >
            {trip.status === 'DRAFT' ? t('detail.continue') : t('detail.edit')}
          </Link>
        )}
        {ticketProblem && (
          <Link
            href={`/trips/${trip.id}/ticket`}
            className={buttonClasses({ variant: 'secondary', fullWidth: true })}
          >
            {t('detail.newTicket')}
          </Link>
        )}
        {DELAYABLE.includes(trip.status) && (
          <Link
            href={`/trips/${trip.id}/delay`}
            className={buttonClasses({ variant: 'outline', fullWidth: true })}
          >
            {t('detail.delay')}
          </Link>
        )}
        {cancellable ? (
          <CancelTrip tripId={trip.id} />
        ) : (
          trip.status !== 'CANCELLED' &&
          trip.status !== 'EXPIRED' &&
          trip.status !== 'COMPLETED' && (
            <Link
              href={`/help/cases/new?trip=${trip.id}`}
              className={buttonClasses({ variant: 'ghost', fullWidth: true })}
            >
              {t('detail.support')}
            </Link>
          )
        )}
      </div>
    </PageFrame>
  );
}

function CancelTrip({ tripId }: { tripId: string }) {
  const t = useTranslations('trips');
  const tc = useTranslations('common');
  const router = useRouter();
  const problemText = useMarketProblem();
  const [reason, setReason] = useState<CancelReason | ''>('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Partial<Record<'reason' | 'note', string>>>({});
  const [message, setMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const cancel = async (): Promise<void> => {
    const next: typeof errors = {};
    if (reason === '') next.reason = t('cancel.errors.reason');
    if (reason === 'OTHER' && note.trim().length === 0) next.note = t('cancel.errors.note');
    setErrors(next);
    if (Object.keys(next).length > 0 || reason === '') return;
    setBusy(true);
    const result = await call(
      api.POST('/api/v1/trips/{id}/cancel', {
        params: { path: { id: tripId } },
        body: { reason, ...(note.trim() === '' ? {} : { note: note.trim() }) },
      }),
    );
    setBusy(false);
    if (result.ok) router.push('/trips');
    else setMessage(problemText(result));
  };

  return (
    <>
      <Button
        variant="ghost"
        fullWidth
        onClick={() => {
          setOpen(true);
        }}
      >
        {t('cancel.button')}
      </Button>
      <Confirm
        open={open}
        onOpenChange={setOpen}
        title={t('cancel.title')}
        description={t('cancel.body')}
        closeLabel={t('cancel.keep')}
        action={
          <Button
            variant="danger"
            loading={busy}
            loadingText={tc('pleaseWait')}
            onClick={() => void cancel()}
          >
            {t('cancel.confirm')}
          </Button>
        }
      >
        <Select
          label={t('cancel.reason')}
          value={reason}
          error={errors.reason}
          onChange={(e) => {
            setReason(e.target.value as CancelReason | '');
          }}
        >
          <option value="">{t('route.choose')}</option>
          {TRIP_CANCEL_REASONS.map((r) => (
            <option key={r} value={r}>
              {t(`cancel.reasons.${r}`)}
            </option>
          ))}
        </Select>
        <Textarea
          label={reason === 'OTHER' ? t('cancel.noteRequired') : t('cancel.note')}
          maxLength={200}
          rows={3}
          value={note}
          error={errors.note}
          onChange={(e) => {
            setNote(e.target.value);
          }}
        />
        <FormMessage>{message}</FormMessage>
      </Confirm>
    </>
  );
}
