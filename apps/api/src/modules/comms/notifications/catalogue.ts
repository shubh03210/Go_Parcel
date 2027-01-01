// The comms catalogue (comms spec §3.4 step 4, §7): which event creates which notification, for whom, with which
// params. Each entry has exactly one `@OnEvent` handler in `NotificationConsumer` (checked by a test). Later phases
// add their rows here with their templates.
import type {
  BookingStatus,
  EventName,
  EventPayload,
  NotificationParams,
  NotificationTemplateCode,
} from '@goparcel/contracts';

/** A recipient of a notification. P2: accounts only (`RECIPIENT` from P6, `STAFF` when a template needs it). */
export interface UserRecipient {
  readonly type: 'USER';
  readonly userId: string;
}

export interface CatalogueEntry<E extends EventName, C extends NotificationTemplateCode> {
  readonly event: E;
  /** `comms.notify-<event>` (platform spec §5.3); also the queue name. */
  readonly handler: string;
  readonly template: C;
  readonly recipients: (payload: EventPayload<E>) => readonly UserRecipient[];
  readonly params: (payload: EventPayload<E>) => NotificationParams<C>;
}

const entry = <E extends EventName, C extends NotificationTemplateCode>(e: CatalogueEntry<E, C>) =>
  e;
const theUser = (payload: { userId: string }): readonly UserRecipient[] => [
  { type: 'USER', userId: payload.userId },
];

const user = (userId: string): UserRecipient => ({ type: 'USER', userId });

/** The payer of a refund (money spec §18): the booking's sender, or the person of a dues link (P5-07); none if unknown. */
const refundPayer = (payload: { personId?: string | undefined }): readonly UserRecipient[] =>
  payload.personId !== undefined ? [user(payload.personId)] : [];
/** A refund message's params: the booking when there is one (link refunds open `/money/dues`). */
const refundParams = (payload: { bookingId?: string | undefined }) =>
  payload.bookingId === undefined ? {} : { bookingId: payload.bookingId };

/** The booking parties of a marketplace booking event (marketplace spec §15.1 payload `B`). */
interface BookingParties {
  readonly bookingId: string;
  readonly senderId: string;
  readonly travelerId: string;
  readonly initiator: 'SENDER' | 'TRAVELER';
}
const initiatorOf = (p: BookingParties): readonly UserRecipient[] => [
  user(p.initiator === 'SENDER' ? p.senderId : p.travelerId),
];
const bothOf = (p: BookingParties): readonly UserRecipient[] => [
  user(p.senderId),
  user(p.travelerId),
];
/** The booking party that is not `userId` (the restricted party of a cascade event). */
const otherPartyOf = (p: BookingParties & { userId: string }): readonly UserRecipient[] => [
  user(p.userId.toLowerCase() === p.senderId.toLowerCase() ? p.travelerId : p.senderId),
];
const booking = (p: { bookingId: string }) => ({ bookingId: p.bookingId });

/**
 * `BOOKING_CANCELLED` recipients (marketplace spec §16): the party that did not cancel; both for system causes, except
 * `ANOTHER_ACCEPTED` (another booking of the parcel was accepted), which goes to the initiator only.
 */
export function cancelledRecipients(
  p: BookingParties & { status: BookingStatus; cancelReason: string },
): readonly UserRecipient[] {
  if (p.status === 'CANCELLED_BY_SENDER') return [user(p.travelerId)];
  if (p.status === 'CANCELLED_BY_TRAVELER') return [user(p.senderId)];
  if (p.cancelReason === 'ANOTHER_ACCEPTED') return initiatorOf(p);
  return bothOf(p);
}

/**
 * §7.1: the access events of P2, the ticket-review events of P3-10a and the marketplace events of P4-06 and P4-07
 * (marketplace spec §16). All TRANSACTIONAL.
 */
export const CATALOGUE = {
  'comms.notify-kyc-verified': entry({
    event: 'access.kyc.verified',
    handler: 'comms.notify-kyc-verified',
    template: 'KYC_VERIFIED',
    recipients: theUser,
    params: () => ({}),
  }),
  'comms.notify-kyc-rejected': entry({
    event: 'access.kyc.rejected',
    handler: 'comms.notify-kyc-rejected',
    template: 'KYC_REJECTED',
    recipients: theUser,
    params: () => ({}),
  }),
  'comms.notify-user-restricted': entry({
    event: 'access.user.restricted',
    handler: 'comms.notify-user-restricted',
    template: 'ACCOUNT_RESTRICTED',
    recipients: theUser,
    params: (payload) => ({ reason: payload.reason }),
  }),
  'comms.notify-user-suspended': entry({
    event: 'access.user.suspended',
    handler: 'comms.notify-user-suspended',
    template: 'ACCOUNT_SUSPENDED',
    recipients: theUser,
    params: () => ({}),
  }),
  'comms.notify-kyc-reverify': entry({
    event: 'access.kyc.reverify_required',
    handler: 'comms.notify-kyc-reverify',
    template: 'KYC_REVERIFY_REQUIRED',
    recipients: theUser,
    params: () => ({}),
  }),
  'comms.notify-user-reinstated': entry({
    event: 'access.user.reinstated',
    handler: 'comms.notify-user-reinstated',
    template: 'ACCOUNT_REINSTATED',
    recipients: theUser,
    params: () => ({}),
  }),
  // P3-10a (network spec §13.1, §13.3, OP-15; TRIP-002): the traveler of the trip.
  'comms.notify-trip-verified': entry({
    event: 'network.trip.verified',
    handler: 'comms.notify-trip-verified',
    template: 'TRIP_VERIFIED',
    recipients: (payload) => [{ type: 'USER', userId: payload.travelerId }],
    params: (payload) => ({ tripId: payload.tripId }),
  }),
  'comms.notify-ticket-rejected': entry({
    event: 'network.trip.ticket_rejected',
    handler: 'comms.notify-ticket-rejected',
    template: 'TICKET_REJECTED',
    recipients: (payload) => [{ type: 'USER', userId: payload.travelerId }],
    params: (payload) => ({
      tripId: payload.tripId,
      reason: payload.reason,
      reuploadAllowed: payload.reuploadAllowed,
    }),
  }),
  // P4-06 (marketplace spec §11, §16, OP-31): match alerts — one handler per direction on the same event, each sending
  // only for its own direction — and the booking messages.
  'comms.notify-match-alert-to-sender': entry({
    event: 'marketplace.match_alert.created',
    handler: 'comms.notify-match-alert-to-sender',
    template: 'MATCH_TRIP_FOR_PARCEL',
    recipients: (payload) => (payload.direction === 'TO_SENDER' ? [user(payload.userId)] : []),
    params: (payload) => ({ shipmentId: payload.shipmentId, tripId: payload.tripId }),
  }),
  'comms.notify-match-alert-to-traveler': entry({
    event: 'marketplace.match_alert.created',
    handler: 'comms.notify-match-alert-to-traveler',
    template: 'MATCH_PARCEL_FOR_TRIP',
    recipients: (payload) => (payload.direction === 'TO_TRAVELER' ? [user(payload.userId)] : []),
    params: (payload) => ({ shipmentId: payload.shipmentId, tripId: payload.tripId }),
  }),
  'comms.notify-booking-requested': entry({
    event: 'marketplace.booking.requested',
    handler: 'comms.notify-booking-requested',
    template: 'BOOKING_REQUESTED',
    recipients: (payload) => [user(payload.travelerId)],
    params: booking,
  }),
  'comms.notify-booking-offered': entry({
    event: 'marketplace.booking.offered',
    handler: 'comms.notify-booking-offered',
    template: 'BOOKING_OFFERED',
    recipients: (payload) => [user(payload.senderId)],
    params: booking,
  }),
  'comms.notify-booking-accepted': entry({
    event: 'marketplace.booking.accepted',
    handler: 'comms.notify-booking-accepted',
    template: 'BOOKING_ACCEPTED',
    recipients: initiatorOf,
    params: booking,
  }),
  // P5-10 (money spec §18, App Flow §10 "Payment due"): an online booking was accepted; the sender is asked to pay.
  'comms.notify-payment-due': entry({
    event: 'marketplace.booking.accepted',
    handler: 'comms.notify-payment-due',
    template: 'PAYMENT_DUE',
    recipients: (payload) => (payload.paymentMethod === 'ONLINE' ? [user(payload.senderId)] : []),
    params: booking,
  }),
  'comms.notify-booking-rejected': entry({
    event: 'marketplace.booking.rejected',
    handler: 'comms.notify-booking-rejected',
    template: 'BOOKING_REJECTED',
    recipients: initiatorOf,
    params: booking,
  }),
  'comms.notify-booking-expired': entry({
    event: 'marketplace.booking.expired',
    handler: 'comms.notify-booking-expired',
    template: 'BOOKING_EXPIRED',
    // An unanswered request or offer; a payment expiry has its own message (below).
    recipients: (payload) => (payload.status === 'PAYMENT_EXPIRED' ? [] : initiatorOf(payload)),
    params: booking,
  }),
  // P5-04 (money spec §6.4, §18, OP-13): the booking was released at the payment deadline — both parties.
  'comms.notify-booking-payment-expired': entry({
    event: 'marketplace.booking.expired',
    handler: 'comms.notify-booking-payment-expired',
    template: 'BOOKING_PAYMENT_EXPIRED',
    recipients: (payload) => (payload.status === 'PAYMENT_EXPIRED' ? bothOf(payload) : []),
    params: booking,
  }),
  'comms.notify-booking-confirmed': entry({
    event: 'marketplace.booking.confirmed',
    handler: 'comms.notify-booking-confirmed',
    template: 'BOOKING_CONFIRMED',
    recipients: bothOf,
    params: booking,
  }),
  'comms.notify-booking-cancelled': entry({
    event: 'marketplace.booking.cancelled',
    handler: 'comms.notify-booking-cancelled',
    template: 'BOOKING_CANCELLED',
    recipients: cancelledRecipients,
    params: booking,
  }),
  'comms.notify-shipment-expired': entry({
    event: 'marketplace.shipment.expired',
    handler: 'comms.notify-shipment-expired',
    template: 'PARCEL_EXPIRED',
    recipients: (payload) => [user(payload.senderId)],
    params: (payload) => ({ shipmentId: payload.shipmentId }),
  }),
  // P4-07 (marketplace spec §12.2 step 4, §16; AUTH-005 AC 1): the party who was not restricted, suspended or sent to
  // re-verification hears that ops will resolve the booking.
  'comms.notify-booking-ops-attention': entry({
    event: 'marketplace.booking.custody_resolution_required',
    handler: 'comms.notify-booking-ops-attention',
    template: 'BOOKING_OPS_ATTENTION',
    recipients: otherPartyOf,
    params: booking,
  }),
  // P5-04 (money spec §6.3, §7.1, §18; PD-31): a capture that cannot be used is refunded in full — the payer.
  'comms.notify-refund-automatic': entry({
    event: 'money.refund.requested',
    handler: 'comms.notify-refund-automatic',
    template: 'REFUND_AUTOMATIC',
    recipients: (payload) =>
      payload.kind === 'AUTOMATIC' &&
      payload.personId !== undefined &&
      payload.bookingId !== undefined
        ? [user(payload.personId)]
        : [],
    params: (payload) => ({ bookingId: payload.bookingId ?? '' }),
  }),
  // P5-05 (money spec §7.3, §7.4, §18): the refund reached the payer, or failed on its last attempt (with finance).
  // Attempt refunds open the booking; dues-link overpayment refunds (P5-07) open /money/dues.
  'comms.notify-refund-succeeded': entry({
    event: 'money.refund.succeeded',
    handler: 'comms.notify-refund-succeeded',
    template: 'REFUND_SUCCEEDED',
    recipients: refundPayer,
    params: refundParams,
  }),
  'comms.notify-refund-delayed': entry({
    event: 'money.refund.failed',
    handler: 'comms.notify-refund-delayed',
    template: 'REFUND_DELAYED',
    recipients: refundPayer,
    params: refundParams,
  }),
  // P5-07 (money spec §10, §18): dues added and dues paid (the person), a lapsed contingent credit (the traveler).
  'comms.notify-dues-added': entry({
    event: 'money.dues.item_created',
    handler: 'comms.notify-dues-added',
    template: 'DUES_ADDED',
    recipients: (payload) => [user(payload.personId)],
    params: () => ({}),
  }),
  'comms.notify-dues-paid': entry({
    event: 'money.dues.paid',
    handler: 'comms.notify-dues-paid',
    template: 'DUES_PAID',
    recipients: (payload) => [user(payload.personId)],
    params: () => ({}),
  }),
  'comms.notify-credit-lapsed': entry({
    event: 'money.credit.lapsed',
    handler: 'comms.notify-credit-lapsed',
    template: 'CREDIT_LAPSED',
    recipients: (payload) => [user(payload.travelerId)],
    params: () => ({}),
  }),
  // P5-08 (money spec §12.1 step 3, §18): the security notice, only when a verified account was replaced (PD-56).
  'comms.notify-payout-account-changed': entry({
    event: 'money.beneficiary.verified',
    handler: 'comms.notify-payout-account-changed',
    template: 'PAYOUT_ACCOUNT_CHANGED',
    recipients: (payload) => (payload.replaced ? [user(payload.personId)] : []),
    params: () => ({}),
  }),
  // P6-04 (custody spec §7.1, §7.3, §17; App Flow §10): a report held until the handover check, and one discarded
  // because the handover was verified — both parties.
  'comms.notify-report-held': entry({
    event: 'marketplace.pending_report.held',
    handler: 'comms.notify-report-held',
    template: 'REPORT_HELD',
    recipients: (payload) => [user(payload.senderId), user(payload.travelerId)],
    params: booking,
  }),
  'comms.notify-report-superseded': entry({
    event: 'marketplace.pending_report.superseded',
    handler: 'comms.notify-report-superseded',
    template: 'REPORT_SUPERSEDED',
    recipients: (payload) => [user(payload.senderId), user(payload.travelerId)],
    params: booking,
  }),
} as const;

export type CatalogueHandler = keyof typeof CATALOGUE;

/** The events that create notifications of a template (for the dead-letter alert, §5.6). */
export function eventsOfTemplate(code: string): string[] {
  return Object.values(CATALOGUE)
    .filter((e) => e.template === code)
    .map((e) => e.event);
}
