'use client';
// Building blocks of the marketplace screens (P4-09; App Flow §4, §5.1, §6.4, §9; Design Brief W3, W7): the other
// party's public identity, a leg (pickup stop → delivery stop with times and halts), booking status badges, the §9
// texts with their next step, and the booking card used by the lists.
import { Card, StatusBadge, type BadgeTone, buttonClasses } from '@goparcel/ui';
import { BadgeCheck, ChevronRight } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import type { Failure } from '../auth/call';
import type { Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { localName, type MasterData } from '../data/master-data';
import { useMarketProblem } from '../data/problems';

export type Booking = Schemas['Booking'];
export type BookingStatus = Booking['status'];
type Stop = Schemas['MatchStop'];

export const BOOKING_TONE: Readonly<Record<BookingStatus, BadgeTone>> = {
  REQUESTED: 'attention',
  OFFERED: 'attention',
  REJECTED: 'neutral',
  EXPIRED: 'neutral',
  ACCEPTED_AWAITING_PAYMENT: 'attention',
  PAYMENT_EXPIRED: 'neutral',
  CONFIRMED: 'active',
  IN_FULFILMENT: 'active',
  COMPLETED: 'success',
  CANCELLED_BY_SENDER: 'problem',
  CANCELLED_BY_TRAVELER: 'problem',
  CANCELLED_BY_SYSTEM: 'problem',
  CANCELLED_AT_PICKUP: 'problem',
  CLOSED_RETURNED: 'neutral',
  CLOSED_LOST: 'problem',
  CLOSED_ABANDONED: 'neutral',
};

/** Statuses of a booking that still needs or holds the parcel (the "Active" filter and the detail-page lists). */
export const ACTIVE_STATUSES: readonly BookingStatus[] = [
  'REQUESTED',
  'OFFERED',
  'ACCEPTED_AWAITING_PAYMENT',
  'CONFIRMED',
  'IN_FULFILMENT',
];

export const PAST_STATUSES: readonly BookingStatus[] = [
  'REJECTED',
  'EXPIRED',
  'PAYMENT_EXPIRED',
  'COMPLETED',
  'CANCELLED_BY_SENDER',
  'CANCELLED_BY_TRAVELER',
  'CANCELLED_BY_SYSTEM',
  'CANCELLED_AT_PICKUP',
  'CLOSED_RETURNED',
  'CLOSED_LOST',
  'CLOSED_ABANDONED',
];

/** "Asha V." from the public identity (USER-001 "What others see": first name and last-name initial only). */
export function partyName(
  p: { firstName: string | null; lastNameInitial: string | null },
  fallback: string,
): string {
  if (p.firstName === null) return fallback;
  return p.lastNameInitial === null ? p.firstName : `${p.firstName} ${p.lastNameInitial}.`;
}

/** Name, KYC badge, rating and (for a Travel Partner in a match list) completed deliveries. */
export function PartyLine({
  party,
  fallback,
  completed,
}: {
  party: {
    firstName: string | null;
    lastNameInitial: string | null;
    kycVerified: boolean;
    ratingAvg: number | null;
    ratingCount: number;
  };
  fallback: string;
  completed?: number;
}) {
  const t = useTranslations('market');
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body">
      <span className="font-semibold">{partyName(party, fallback)}</span>
      {party.kycVerified && (
        <span className="inline-flex items-center gap-1 text-small font-semibold text-success-text">
          <BadgeCheck aria-hidden="true" className="size-4" />
          {t('kycVerified')}
        </span>
      )}
      <span className="text-small text-muted tabular-nums">
        {party.ratingAvg === null || party.ratingCount === 0
          ? t('noRating')
          : t('rating', { avg: party.ratingAvg.toFixed(1), count: party.ratingCount })}
        {completed !== undefined && ` · ${t('completed', { count: completed })}`}
      </span>
    </span>
  );
}

const timeOf = (s: Stop, which: 'arr' | 'dep'): string | null =>
  which === 'dep'
    ? (s.estDeparture ?? s.schedDeparture ?? s.estArrival ?? s.schedArrival)
    : (s.estArrival ?? s.schedArrival ?? s.estDeparture ?? s.schedDeparture);

/** Pickup stop → delivery stop with times and halt minutes (MATCH-001 display). */
export function Leg({
  pickup,
  delivery,
  shortHalt,
}: {
  pickup: Stop;
  delivery: Stop;
  shortHalt: boolean;
}) {
  const t = useTranslations('market');
  const f = useFormat();
  const row = (s: Stop, which: 'arr' | 'dep') => {
    const at = timeOf(s, which);
    return (
      <li className="flex flex-col gap-0.5">
        <span className="text-body font-semibold">{s.placeName}</span>
        <span className="text-small text-muted tabular-nums">
          {at !== null &&
            (which === 'dep'
              ? t('departs', { time: f.dateTime(at) })
              : t('arrives', { time: f.dateTime(at) }))}
          {s.haltMinutes !== null && ` · ${t('halt', { minutes: s.haltMinutes })}`}
        </span>
      </li>
    );
  };
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col gap-2 border-l-2 border-primary-light pl-3">
        {row(pickup, 'dep')}
        {row(delivery, 'arr')}
      </ol>
      {shortHalt && (
        <span>
          <StatusBadge tone="attention">{t('shortHalt')}</StatusBadge>
        </span>
      )}
    </div>
  );
}

/** The shorter of the two halts (the short-halt checkbox names it). */
export const shortestHalt = (a: Stop, b: Stop): number =>
  Math.min(a.haltMinutes ?? Number.POSITIVE_INFINITY, b.haltMinutes ?? Number.POSITIVE_INFINITY);

/** "hh:mm" (or "m min") until an instant; "0:00" once passed. */
export function timeLeft(iso: string, now: number): string {
  const ms = Math.max(0, Date.parse(iso) - now);
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h)}:${String(m).padStart(2, '0')}`;
}

export interface NextStep {
  href: string;
  label: string;
}

export interface MarketFailure {
  text: string;
  next?: NextStep | undefined;
}

/**
 * App Flow §9 for the marketplace codes, with the role's text and next step. `ids` give the routes of the next
 * step; codes this table does not name fall back to the trip and parcel texts and the generic ones.
 */
export function useMarketFailure(): (
  failure: Failure,
  ctx: { role: 'SENDER' | 'TRAVELER'; shipmentId?: string; tripId?: string; counterpart?: string },
) => MarketFailure {
  const t = useTranslations('market');
  const fallback = useMarketProblem();
  const f = useFormat();
  return (failure, { role, shipmentId, tripId, counterpart }) => {
    const p = failure.problem;
    const code = p?.code;
    const sender = role === 'SENDER';
    const parcel: NextStep | undefined =
      shipmentId === undefined
        ? undefined
        : { href: `/parcels/${shipmentId}`, label: t('next.parcel') };
    const matches: NextStep | undefined =
      shipmentId === undefined
        ? undefined
        : { href: `/parcels/${shipmentId}/matches`, label: t('next.matches') };
    const offers: NextStep | undefined =
      shipmentId === undefined
        ? undefined
        : { href: `/parcels/${shipmentId}/offers`, label: t('next.offers') };
    const trip: NextStep | undefined =
      tripId === undefined ? undefined : { href: `/trips/${tripId}`, label: t('next.trip') };
    const openParcels: NextStep | undefined =
      tripId === undefined
        ? undefined
        : { href: `/trips/${tripId}/open-parcels`, label: t('next.openParcels') };
    switch (code) {
      case 'MAX_REQUESTS_REACHED': {
        const max = typeof p?.['max'] === 'number' ? p['max'] : 3;
        return { text: t('errors.MAX_REQUESTS_REACHED', { max }), next: parcel };
      }
      case 'OFFER_LIMIT_REACHED':
        return { text: t('errors.OFFER_LIMIT_REACHED'), next: openParcels };
      case 'SHORT_HALT_NOT_ACKNOWLEDGED':
        return { text: t('errors.SHORT_HALT_NOT_ACKNOWLEDGED') };
      case 'NO_LONGER_MATCHES':
        return { text: t('errors.NO_LONGER_MATCHES'), next: sender ? matches : openParcels };
      case 'ALREADY_BOOKED':
        return sender
          ? { text: t('errors.ALREADY_BOOKED_SENDER'), next: parcel }
          : { text: t('errors.ALREADY_BOOKED_TRAVELER'), next: openParcels };
      case 'CAPACITY_UNAVAILABLE':
        return { text: t('errors.CAPACITY_UNAVAILABLE'), next: sender ? matches : trip };
      case 'JOURNEY_TOO_SOON':
        return { text: t('errors.JOURNEY_TOO_SOON'), next: sender ? matches : trip };
      case 'CUSTODY_CAP_REACHED':
        return {
          text: sender
            ? t('errors.CUSTODY_CAP_REACHED_SENDER')
            : t('errors.CUSTODY_CAP_REACHED_TRAVELER'),
        };
      case 'REQUEST_EXPIRED':
        return { text: t('errors.REQUEST_EXPIRED') };
      case 'CANCEL_NOT_ALLOWED':
        return {
          text: t('errors.CANCEL_NOT_ALLOWED'),
          next: { href: '/help', label: t('next.help') },
        };
      case 'KYC_REQUIRED':
        if (p?.['party'] === 'OTHER') {
          return sender
            ? { text: t('errors.KYC_OTHER_SENDER'), next: offers }
            : {
                text: t('errors.KYC_OTHER_TRAVELER', {
                  name: counterpart ?? t('detail.senderUnknown'),
                }),
                next: trip,
              };
        }
        return {
          text: fallback(failure),
          next: { href: '/kyc', label: t('next.kyc') },
        };
      case 'DUES_BLOCKED': {
        const amount = p?.['amountPaise'];
        return {
          text:
            typeof amount === 'number'
              ? t('errors.DUES_BLOCKED', { amount: f.money(amount) })
              : fallback(failure),
          next: { href: '/money/dues', label: t('next.dues') },
        };
      }
      case 'ACCOUNT_RESTRICTED': {
        const reasons = p?.['restrictionReasons'];
        const dues = Array.isArray(reasons) && reasons[0] === 'DUES';
        return {
          text: fallback(failure),
          next: dues
            ? { href: '/money/dues', label: t('next.dues') }
            : { href: '/account/status', label: t('next.status') },
        };
      }
      case 'ACCOUNT_SUSPENDED':
        return {
          text: fallback(failure),
          next: { href: '/account/status', label: t('next.status') },
        };
      default:
        return { text: fallback(failure) };
    }
  };
}

/** A §9 failure with its next step as a link. */
export function FailureNote({ failure }: { failure: MarketFailure | undefined }) {
  return (
    <div role="alert" className="empty:hidden">
      {failure !== undefined && (
        <div className="flex flex-col gap-2 rounded-control bg-danger-light px-4 py-3 text-body text-danger-text">
          <span>{failure.text}</span>
          {failure.next !== undefined && (
            <Link
              href={failure.next.href}
              className={buttonClasses({ variant: 'outline', size: 'sm' })}
            >
              {failure.next.label}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

/** One booking in a list (W3): route, leg, the other party, status, price or earning. */
export function BookingCard({ booking, master }: { booking: Booking; master: MasterData }) {
  const t = useTranslations('market');
  const locale = useLocale();
  const f = useFormat();
  const from = localName(master.city(booking.parcel.originCityId), locale) ?? '—';
  const to = localName(master.city(booking.parcel.destinationCityId), locale) ?? '—';
  const sender = booking.viewerRole === 'SENDER';
  const amount = sender ? booking.pricePaise : booking.earningPaise;
  return (
    <Link
      href={`/bookings/${booking.id}`}
      className="block rounded-card focus-visible:ring-2 focus-visible:ring-primary"
    >
      <Card interactive className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-body font-semibold">{t('routeName', { from, to })}</span>
            <StatusBadge tone={BOOKING_TONE[booking.status]}>
              {t(`bookingStatus.${booking.status}`)}
            </StatusBadge>
          </span>
          <span className="text-small text-muted">
            {sender ? t('asSender') : t('asTraveler')} · {booking.shortCode} ·{' '}
            {partyName(
              booking.counterpart,
              sender ? t('detail.nameUnknown') : t('detail.senderUnknown'),
            )}
          </span>
          <span className="text-small text-muted tabular-nums">
            {booking.trip.pickupStop.placeName} → {booking.trip.deliveryStop.placeName}
            {amount !== undefined &&
              ` · ${sender ? f.money(amount) : t('youEarn', { amount: f.money(amount) })}`}
          </span>
        </div>
        <ChevronRight aria-hidden="true" className="size-4 text-muted" />
      </Card>
    </Link>
  );
}

/**
 * The §3.3 KYC gate for an own KYC that is not VERIFIED: `/kyc?returnTo=…&resume=<action>&entityId=…`, or
 * `/kyc/status` while it is in review. Undefined for any other failure (the other party's KYC is a §9 text).
 */
export function kycGateHref(
  failure: Failure,
  returnTo: string,
  action: 'REQUEST' | 'SEND_OFFER' | 'ACCEPT' | 'ACCEPT_OFFER',
  entityId: string,
): string | undefined {
  const p = failure.problem;
  if (p?.code !== 'KYC_REQUIRED' || p['party'] === 'OTHER') return undefined;
  if (p['kycStatus'] === 'IN_REVIEW') return '/kyc/status';
  return `/kyc?returnTo=${encodeURIComponent(returnTo)}&resume=${action}&entityId=${entityId}`;
}
