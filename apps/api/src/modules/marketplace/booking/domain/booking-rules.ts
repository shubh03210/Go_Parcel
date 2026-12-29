// Pure booking rules (marketplace spec §3, §5, §13.2; BOOK-001, BOOK-002, BOOK-008). No I/O, no clock.
import type {
  BookingAction,
  BookingInitiator,
  BookingStatus,
  BookingViewerRole,
} from '@goparcel/contracts';

const HOUR_MS = 3_600_000;

/**
 * `request_expires_at` (arch §7.3; BOOK-001 step 5, BOOK-008 step 3): the earlier of `now + TTL` and the departure
 * from the pickup stop minus `CFG-BOOKING-CUTOFF`.
 */
export function requestExpiry(
  now: Date,
  ttlHours: number,
  pickupDeparture: Date,
  cutoffHours: number,
): Date {
  const byTtl = now.getTime() + ttlHours * HOUR_MS;
  const byDeparture = pickupDeparture.getTime() - cutoffHours * HOUR_MS;
  return new Date(Math.min(byTtl, byDeparture));
}

/** The party who answers a pending booking: the traveler for a request, the sender for an offer (§5.3). */
export function receivingRole(initiator: BookingInitiator): BookingViewerRole {
  return initiator === 'SENDER' ? 'TRAVELER' : 'SENDER';
}

/**
 * `allowedActions` (§13.2; App Flow §4): the receiving party may accept or reject a pending booking, the initiator
 * may withdraw it; either party may cancel while awaiting payment (§7, P4-08). Later states add actions with their
 * tasks.
 */
export function allowedActions(
  status: BookingStatus,
  initiator: BookingInitiator,
  viewer: BookingViewerRole,
  expired: boolean,
): BookingAction[] {
  if (status === 'REQUESTED' || status === 'OFFERED') {
    if (viewer === receivingRole(initiator)) return expired ? [] : ['ACCEPT', 'REJECT'];
    return ['WITHDRAW'];
  }
  if (status === 'ACCEPTED_AWAITING_PAYMENT') return ['CANCEL'];
  return [];
}

/**
 * Withdraw by the initiator (§5.4; BOOK-001, BOOK-008 5): REQUESTED → CANCELLED_BY_SENDER (`SENDER_WITHDREW`),
 * OFFERED → CANCELLED_BY_TRAVELER (`OFFER_WITHDRAWN`, no reliability mark, BOOK-006). Null for any other status.
 */
export function withdrawalOf(status: BookingStatus) {
  if (status === 'REQUESTED') {
    return { to: 'CANCELLED_BY_SENDER', reason: 'SENDER_WITHDREW' } as const;
  }
  if (status === 'OFFERED') {
    return { to: 'CANCELLED_BY_TRAVELER', reason: 'OFFER_WITHDRAWN' } as const;
  }
  return null;
}

/**
 * Cancel while ACCEPTED_AWAITING_PAYMENT (§7; BOOK-005, BOOK-006, PD-17, OP-14), by the cancelling party: the sender →
 * CANCELLED_BY_SENDER (`SENDER_WITHDREW`); the traveler → CANCELLED_BY_TRAVELER (`TRAVELER_CANCELLED`) with one
 * `WITHDREW_AWAITING_PAYMENT` reliability mark. Null for any other status (CONFIRMED until P7-02, OP-15).
 */
export function awaitingPaymentCancelOf(status: BookingStatus, viewer: BookingViewerRole) {
  if (status !== 'ACCEPTED_AWAITING_PAYMENT') return null;
  if (viewer === 'SENDER') {
    return { to: 'CANCELLED_BY_SENDER', reason: 'SENDER_WITHDREW', mark: null } as const;
  }
  return {
    to: 'CANCELLED_BY_TRAVELER',
    reason: 'TRAVELER_CANCELLED',
    mark: 'WITHDREW_AWAITING_PAYMENT',
  } as const;
}
