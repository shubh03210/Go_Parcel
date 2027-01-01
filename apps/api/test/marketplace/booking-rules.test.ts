// Pure booking rules (marketplace spec §3, §5, §13.2; P4-03): the request/offer expiry (arch §7.3), who answers a
// pending booking, the allowed actions per viewer, the withdraw transitions (BOOK-006: an offer withdrawal is not a
// traveler cancellation) and the transition table (T-BKG-14 unit part; its integration part ends concurrency.test.ts).
// The HTTP behaviour is in bookings.test.ts.
import { BOOKING_STATUSES, BOOKING_TRANSITIONS, isBookingTransition } from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import {
  allowedActions,
  awaitingPaymentCancelOf,
  receivingRole,
  requestExpiry,
  withdrawalOf,
} from '../../src/modules/marketplace/booking/domain/booking-rules.js';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-29T00:00:00Z');

describe('booking rules (P4-03)', () => {
  it('expiry is the earlier of now + TTL and departure − cutoff', () => {
    expect(requestExpiry(NOW, 6, new Date(NOW.getTime() + 24 * HOUR), 2)).toEqual(
      new Date(NOW.getTime() + 6 * HOUR),
    );
    expect(requestExpiry(NOW, 6, new Date(NOW.getTime() + 7 * HOUR), 2)).toEqual(
      new Date(NOW.getTime() + 5 * HOUR),
    );
  });

  it('the traveler answers a request, the sender an offer; actions follow the viewer', () => {
    expect(receivingRole('SENDER')).toBe('TRAVELER');
    expect(receivingRole('TRAVELER')).toBe('SENDER');
    expect(allowedActions('REQUESTED', 'SENDER', 'TRAVELER', false)).toEqual(['ACCEPT', 'REJECT']);
    expect(allowedActions('REQUESTED', 'SENDER', 'TRAVELER', true)).toEqual([]);
    expect(allowedActions('REQUESTED', 'SENDER', 'SENDER', false)).toEqual(['WITHDRAW']);
    expect(allowedActions('OFFERED', 'TRAVELER', 'SENDER', false)).toEqual(['ACCEPT', 'REJECT']);
    expect(allowedActions('ACCEPTED_AWAITING_PAYMENT', 'SENDER', 'TRAVELER', false)).toEqual([
      'CANCEL',
    ]);
    expect(allowedActions('REJECTED', 'SENDER', 'SENDER', false)).toEqual([]);
  });

  it('withdraw: REQUESTED → CANCELLED_BY_SENDER, OFFERED → CANCELLED_BY_TRAVELER (OFFER_WITHDRAWN); nothing else', () => {
    expect(withdrawalOf('REQUESTED')).toEqual({
      to: 'CANCELLED_BY_SENDER',
      reason: 'SENDER_WITHDREW',
    });
    expect(withdrawalOf('OFFERED')).toEqual({
      to: 'CANCELLED_BY_TRAVELER',
      reason: 'OFFER_WITHDRAWN',
    });
    for (const status of BOOKING_STATUSES.filter((s) => s !== 'REQUESTED' && s !== 'OFFERED')) {
      expect(withdrawalOf(status)).toBeNull();
    }
  });

  it('every P4-03 transition is in BOOKING_TRANSITIONS; a finished booking has none', () => {
    expect(isBookingTransition('REQUESTED', 'REJECTED')).toBe(true);
    expect(isBookingTransition('OFFERED', 'REJECTED')).toBe(true);
    expect(isBookingTransition('REQUESTED', 'CANCELLED_BY_SENDER')).toBe(true);
    expect(isBookingTransition('OFFERED', 'CANCELLED_BY_TRAVELER')).toBe(true);
    expect(isBookingTransition('REQUESTED', 'CANCELLED_BY_TRAVELER')).toBe(false);
    expect(isBookingTransition('OFFERED', 'CANCELLED_BY_SENDER')).toBe(false);
    expect(isBookingTransition('REJECTED', 'REQUESTED')).toBe(false);
  });

  it('T-BKG-14 (Unit): isBookingTransition is exactly the BOOKING_TRANSITIONS table over every pair of statuses; only REQUESTED, OFFERED, ACCEPTED_AWAITING_PAYMENT and (from P6-03, the pickup) CONFIRMED have successors', () => {
    const table = BOOKING_TRANSITIONS as Partial<Record<string, readonly string[]>>;
    for (const from of BOOKING_STATUSES) {
      for (const to of BOOKING_STATUSES) {
        expect(isBookingTransition(from, to), `${from} → ${to}`).toBe(
          table[from]?.includes(to) ?? false,
        );
      }
    }
    expect(Object.keys(table).sort()).toEqual([
      'ACCEPTED_AWAITING_PAYMENT',
      'CONFIRMED',
      'OFFERED',
      'REQUESTED',
    ]);
    expect(BOOKING_TRANSITIONS.CONFIRMED).toEqual(['IN_FULFILMENT']);
  });

  it('cancel while awaiting payment (P4-08, §7): the sender without a mark, the traveler with one; any other status → null', () => {
    expect(awaitingPaymentCancelOf('ACCEPTED_AWAITING_PAYMENT', 'SENDER')).toEqual({
      to: 'CANCELLED_BY_SENDER',
      reason: 'SENDER_WITHDREW',
      mark: null,
    });
    expect(awaitingPaymentCancelOf('ACCEPTED_AWAITING_PAYMENT', 'TRAVELER')).toEqual({
      to: 'CANCELLED_BY_TRAVELER',
      reason: 'TRAVELER_CANCELLED',
      mark: 'WITHDREW_AWAITING_PAYMENT',
    });
    for (const status of BOOKING_STATUSES.filter((s) => s !== 'ACCEPTED_AWAITING_PAYMENT')) {
      expect(awaitingPaymentCancelOf(status, 'SENDER')).toBeNull();
      expect(awaitingPaymentCancelOf(status, 'TRAVELER')).toBeNull();
    }
    for (const to of ['CANCELLED_BY_SENDER', 'CANCELLED_BY_TRAVELER'] as const) {
      expect(isBookingTransition('ACCEPTED_AWAITING_PAYMENT', to)).toBe(true);
    }
  });
});
