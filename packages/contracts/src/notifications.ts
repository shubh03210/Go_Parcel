// Notification names and the template registry (comms specification §3.2, §12; schema §8.5; NOTIF-001, USER-002).
// Each value list is exactly a CHECK constraint of `ntf_template` / `ntf_notification`; the database test compares
// them. A template code is added here, with its params schema, WhatsApp parameter order and deep link, by the task
// that adds the notification (comms spec §3.4); its `ntf_template` rows come with a seed migration.
import { z } from 'zod';
import { RESTRICTION_REASONS } from './access.js';
import { FORBIDDEN_PAYLOAD_WORDS } from './events.js';
import { MESSAGE_FAILURES } from './messaging.js';
import { CASH_STAGES, HANDOVER_STAGES } from './custody.js';
import { TICKET_REJECT_REASONS } from './network.js';

/** `ntf_notification.status` (schema §8.5; transitions in comms spec §4). DELIVERED and DEAD are final. */
export const NOTIFICATION_STATUSES = ['QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'DEAD'] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

/** `ntf_template.channel` and `ntf_notification.channel`. No SMS (PD-59); `EMAIL` has no adapter in the MVP. */
export const NOTIFICATION_CHANNELS = ['WHATSAPP', 'EMAIL', 'IN_APP'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/** `ntf_notification.recipient_type`: an account, a parcel recipient without one (from P6), or staff. */
export const NOTIFICATION_RECIPIENT_TYPES = ['USER', 'RECIPIENT', 'STAFF'] as const;
export type NotificationRecipientType = (typeof NOTIFICATION_RECIPIENT_TYPES)[number];

/** USER-002: transactional notifications cannot be switched off; marketing needs its own opt-in. */
export const TEMPLATE_CATEGORIES = ['TRANSACTIONAL', 'MARKETING'] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

/**
 * Outcome dimension of the metric `comms.whatsapp_attempts` (comms spec §10): `SENT`, the messaging failure, or
 * comms' own reasons for an attempt that never reached the provider: no active template row
 * (`TEMPLATE_UNAVAILABLE`, §3.3) or no number to send to (`NO_CONTACT`, §5.4 step 3).
 */
export const NOTIFICATION_ATTEMPT_OUTCOMES = [
  'SENT',
  ...MESSAGE_FAILURES,
  'TEMPLATE_UNAVAILABLE',
  'NO_CONTACT',
] as const;
export type NotificationAttemptOutcome = (typeof NOTIFICATION_ATTEMPT_OUTCOMES)[number];

// Constants of comms spec §3.2 (not config keys) [PROPOSED; tune before Stage P].
/** Retry n is due `NOTIF_RETRY_BASE_MINUTES × 2^(n−1)` after the failure: 1, 2, 4 … minutes (§5.5). */
export const NOTIF_RETRY_BASE_MINUTES = 1;
/** A QUEUED row untouched this long had its send job lost; the sweeper queues it again (§5.5). */
export const NOTIF_QUEUED_STALE_MINUTES = 10;
/** Largest page of `GET /notifications` (§8; built in P7-07). */
export const NOTIF_PAGE_SIZE_MAX = 50;
/**
 * Notification failure-rate alert (NFR-OBS-01; comms spec OP-14) [PROPOSED; a constant until real data]: alert when
 * more than `failingShare` of at least `minAttempts` WhatsApp attempts in the last `windowMinutes` failed.
 */
export const NOTIF_FAILURE_RATE_ALERT = {
  windowMinutes: 15,
  minAttempts: 20,
  failingShare: 0.2,
} as const;
/** Retention of `ntf_notification` (schema §10 [PROPOSED]); purged by `backoffice.retention` (P9, OP-15). */
export const NOTIF_RETENTION_MONTHS = 12;

/** The deep link of a recipient row: `recipient:<deliveryId>`, resolved to `r/<token>` at send time (§6.2). */
export const RECIPIENT_LINK = 'RECIPIENT_LINK';

/** Shape of `ntf_notification.deep_link_path` (the table CHECK): an app path or `recipient:<uuid>`. */
export const DEEP_LINK_PATH = /^(\/[A-Za-z0-9\-._~/]*|recipient:[0-9a-f-]{36})$/;

export interface NotificationTemplateSpec<P extends z.ZodObject = z.ZodObject> {
  readonly code: string;
  readonly category: TemplateCategory;
  /** Zod schema of `params`: ids, amounts, dates, reason codes; never personal data (field names checked). */
  readonly params: P;
  /** The `params` fields that fill `{{1}}`, `{{2}}` … of the WhatsApp body, in order. */
  readonly whatsappParams: readonly (keyof z.infer<P> & string)[];
  /** The App Flow §10 "Opens" path for these params, or RECIPIENT_LINK (comms spec §6). */
  readonly deepLink: (params: z.infer<P>) => string;
}

const template = <P extends z.ZodObject>(spec: NotificationTemplateSpec<P>) => spec;
const none = z.object({}).strict();
const shipmentAndTrip = z.object({ shipmentId: z.uuid(), tripId: z.uuid() }).strict();
const bookingOnly = z.object({ bookingId: z.uuid() }).strict();
/** A booking message (marketplace spec §16): the booking id only; opens `/bookings/:id` (App Flow §10). */
const bookingTemplate = (code: string) =>
  template({
    code,
    category: 'TRANSACTIONAL',
    params: bookingOnly,
    whatsappParams: [],
    deepLink: (p) => `/bookings/${p.bookingId}`,
  });

/**
 * A delivery message to a signed-in party (custody spec §17; App Flow §10 "Picked up, delivered", "Delivery overdue"):
 * the delivery id only; opens `/deliveries/:id`. The recipient's row of the same template opens `/r/:token` instead
 * (`deep_link_path = recipient:<deliveryId>`, resolved at send time, comms spec §6.2).
 */
const deliveryTemplate = (code: string) =>
  template({
    code,
    category: 'TRANSACTIONAL',
    params: z.object({ deliveryId: z.uuid() }).strict(),
    whatsappParams: [],
    deepLink: (p) => `/deliveries/${p.deliveryId}`,
  });

/**
 * A handover-stage message to the sender as the stage's counterparty (custody spec §17; App Flow §10 "Seat / meeting
 * point revealed", "30 min away, arrived"): the PICKUP stage opens the pickup screen `/deliveries/:id/pickup`, the
 * RETURN stage the return screen `/deliveries/:id/return` (P6-05 decision, custody spec v1.3 §17). The DELIVERY
 * stage's counterparty is the recipient, whose row opens `/r/:token`; a user row of that stage opens the delivery.
 */
const stageDeepLink = (p: { deliveryId: string; stage: string }): string =>
  p.stage === 'PICKUP'
    ? `/deliveries/${p.deliveryId}/pickup`
    : p.stage === 'RETURN'
      ? `/deliveries/${p.deliveryId}/return`
      : `/deliveries/${p.deliveryId}`;
const stageTemplate = (code: string) =>
  template({
    code,
    category: 'TRANSACTIONAL',
    params: z.object({ deliveryId: z.uuid(), stage: z.enum(HANDOVER_STAGES) }).strict(),
    whatsappParams: [],
    deepLink: stageDeepLink,
  });

/**
 * A refund result message (money spec §18): an attempt refund names its booking and opens `/bookings/:id`; a dues-link
 * refund has no booking and opens `/money/dues` (P5-07).
 */
const refundTemplate = (code: string) =>
  template({
    code,
    category: 'TRANSACTIONAL',
    params: z.object({ bookingId: z.uuid().optional() }).strict(),
    whatsappParams: [],
    deepLink: (p) => (p.bookingId === undefined ? '/money/dues' : `/bookings/${p.bookingId}`),
  });

/**
 * The template registry (comms spec §3.2, §7.1). P2-09: the access notifications (KYC result, account status);
 * P3-10a: the ticket review result (`TRIP_VERIFIED`, `TICKET_REJECTED`); P4-06: match alerts and the booking messages
 * of marketplace spec §16 (OP-31). Later phases add their codes here (§3.4).
 */
export const NOTIFICATION_TEMPLATES = {
  KYC_VERIFIED: template({
    code: 'KYC_VERIFIED',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => '/kyc/status',
  }),
  KYC_REJECTED: template({
    code: 'KYC_REJECTED',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => '/kyc/status',
  }),
  ACCOUNT_RESTRICTED: template({
    code: 'ACCOUNT_RESTRICTED',
    category: 'TRANSACTIONAL',
    params: z.object({ reason: z.enum(RESTRICTION_REASONS) }).strict(),
    whatsappParams: [],
    deepLink: () => '/account/status',
  }),
  ACCOUNT_SUSPENDED: template({
    code: 'ACCOUNT_SUSPENDED',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => '/account/status',
  }),
  KYC_REVERIFY_REQUIRED: template({
    code: 'KYC_REVERIFY_REQUIRED',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => '/kyc',
  }),
  ACCOUNT_REINSTATED: template({
    code: 'ACCOUNT_REINSTATED',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => '/account/status',
  }),
  // P3-10a (network spec §13.3, OP-15; TRIP-002): the trip is live after ticket verification; the ticket was not
  // accepted (reject or ask for a new upload) and the trip is back in DRAFT.
  TRIP_VERIFIED: template({
    code: 'TRIP_VERIFIED',
    category: 'TRANSACTIONAL',
    params: z.object({ tripId: z.uuid() }).strict(),
    whatsappParams: [],
    deepLink: (p) => `/trips/${p.tripId}`,
  }),
  TICKET_REJECTED: template({
    code: 'TICKET_REJECTED',
    category: 'TRANSACTIONAL',
    params: z
      .object({
        tripId: z.uuid(),
        reason: z.enum(TICKET_REJECT_REASONS),
        reuploadAllowed: z.boolean(),
      })
      .strict(),
    whatsappParams: [],
    deepLink: (p) => `/trips/${p.tripId}/ticket`,
  }),
  // P4-06 (marketplace spec §11, §16, OP-31, OP-32; MATCH-005, NOTIF-001): match alerts both ways, then the booking
  // messages. Params are ids only; every booking message opens the booking (App Flow §10).
  MATCH_TRIP_FOR_PARCEL: template({
    code: 'MATCH_TRIP_FOR_PARCEL',
    category: 'TRANSACTIONAL',
    params: shipmentAndTrip,
    whatsappParams: [],
    deepLink: (p) => `/parcels/${p.shipmentId}/matches`,
  }),
  MATCH_PARCEL_FOR_TRIP: template({
    code: 'MATCH_PARCEL_FOR_TRIP',
    category: 'TRANSACTIONAL',
    params: shipmentAndTrip,
    whatsappParams: [],
    deepLink: (p) => `/trips/${p.tripId}/open-parcels`,
  }),
  BOOKING_REQUESTED: bookingTemplate('BOOKING_REQUESTED'),
  BOOKING_OFFERED: bookingTemplate('BOOKING_OFFERED'),
  BOOKING_ACCEPTED: bookingTemplate('BOOKING_ACCEPTED'),
  BOOKING_REJECTED: bookingTemplate('BOOKING_REJECTED'),
  BOOKING_EXPIRED: bookingTemplate('BOOKING_EXPIRED'),
  BOOKING_CONFIRMED: bookingTemplate('BOOKING_CONFIRMED'),
  BOOKING_CANCELLED: bookingTemplate('BOOKING_CANCELLED'),
  PARCEL_EXPIRED: template({
    code: 'PARCEL_EXPIRED',
    category: 'TRANSACTIONAL',
    params: z.object({ shipmentId: z.uuid() }).strict(),
    whatsappParams: [],
    deepLink: (p) => `/parcels/${p.shipmentId}`,
  }),
  // Seeded in P4-06; its event and comms handler come with the restriction cascade (P4-07, marketplace spec §12.2).
  BOOKING_OPS_ATTENTION: bookingTemplate('BOOKING_OPS_ATTENTION'),
  // P5-04 (money spec §18, OP-13; PD-31): the booking was released at the payment deadline (both parties); a capture
  // that cannot be used is refunded in full (the sender). Both open the booking.
  BOOKING_PAYMENT_EXPIRED: bookingTemplate('BOOKING_PAYMENT_EXPIRED'),
  REFUND_AUTOMATIC: bookingTemplate('REFUND_AUTOMATIC'),
  // P5-05 (money spec §7.3, §7.4, §18): the refund reached the payer, or failed on its last attempt and is with finance.
  // Attempt refunds open the booking; dues-link overpayment refunds (P5-07, no booking) open `/money/dues`.
  REFUND_SUCCEEDED: refundTemplate('REFUND_SUCCEEDED'),
  REFUND_DELAYED: refundTemplate('REFUND_DELAYED'),
  // P5-07 (money spec §10, §18, OP-13): dues added, dues paid by link (both open `/money/dues`), and a traveler's
  // contingent credit lapsed after the sender's dues were written off (PD-35; opens `/money`).
  DUES_ADDED: template({
    code: 'DUES_ADDED',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => '/money/dues',
  }),
  DUES_PAID: template({
    code: 'DUES_PAID',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => '/money/dues',
  }),
  CREDIT_LAPSED: template({
    code: 'CREDIT_LAPSED',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => '/money',
  }),
  // P5-08 (money spec §12.1 step 3, §18): security notice when a verified payout account was replaced (the payout
  // cooling period started, PD-56). Opens `/money/payout-account`.
  PAYOUT_ACCOUNT_CHANGED: template({
    code: 'PAYOUT_ACCOUNT_CHANGED',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => '/money/payout-account',
  }),
  // P5-10 (money spec §18, App Flow §10 "Payment due"): an online booking was accepted and waits for the sender's
  // payment. Opens the pay screen `/bookings/:id/pay`.
  PAYMENT_DUE: template({
    code: 'PAYMENT_DUE',
    category: 'TRANSACTIONAL',
    params: bookingOnly,
    whatsappParams: [],
    deepLink: (p) => `/bookings/${p.bookingId}/pay`,
  }),
  // P6-04 (custody spec §7.1, §7.3, §17; App Flow §10 "Report held for the handover check", "Report applied or
  // superseded"): both parties of a booking whose report waits for the sync deadline, and when it was discarded
  // because the handover was verified. Both open the booking.
  REPORT_HELD: bookingTemplate('REPORT_HELD'),
  REPORT_SUPERSEDED: bookingTemplate('REPORT_SUPERSEDED'),
  // P6-05 (custody spec §8.1, §8.2, §8.4, §17; App Flow §10). No message names a person, a seat, an amount or a code
  // (BR-42): the page shows them. Seat or meeting point revealed (sender for PICKUP/RETURN, recipient for DELIVERY);
  // "30 min away" and "Arrived" as two templates (one approved Meta text each, no enum value rendered into a message;
  // custody spec v1.3 §17); delivery overdue (sender and traveler).
  SEAT_REVEALED: stageTemplate('SEAT_REVEALED'),
  TRAVELER_APPROACHING: stageTemplate('TRAVELER_APPROACHING'),
  TRAVELER_ARRIVED: stageTemplate('TRAVELER_ARRIVED'),
  DELIVERY_OVERDUE: deliveryTemplate('DELIVERY_OVERDUE'),
  // Left over from P6-03, built with P6-05 (custody spec §17): the traveler confirmed the cash (the payer: sender for
  // PICKUP → the pickup screen, recipient for COD → `/r/:token`); picked up and delivered (sender, traveler, recipient).
  CASH_CONFIRMED: template({
    code: 'CASH_CONFIRMED',
    category: 'TRANSACTIONAL',
    params: z.object({ deliveryId: z.uuid(), stage: z.enum(CASH_STAGES) }).strict(),
    whatsappParams: [],
    deepLink: stageDeepLink,
  }),
  PICKED_UP: deliveryTemplate('PICKED_UP'),
  DELIVERED: deliveryTemplate('DELIVERED'),
  // P6-02 (custody spec §4.5, §17, OP-24; comms spec §6.2): the recipient's link, WhatsApp only (no account, no in-app
  // list). No params: the row's `deep_link_path` is `recipient:<deliveryId>`, resolved to `r/<token>` at send time.
  RECIPIENT_LINK: template({
    code: 'RECIPIENT_LINK',
    category: 'TRANSACTIONAL',
    params: none,
    whatsappParams: [],
    deepLink: () => RECIPIENT_LINK,
  }),
} as const;

export type NotificationTemplateCode = keyof typeof NOTIFICATION_TEMPLATES;
export const NOTIFICATION_TEMPLATE_CODES = Object.keys(
  NOTIFICATION_TEMPLATES,
) as NotificationTemplateCode[];
export type NotificationParams<C extends NotificationTemplateCode> = z.infer<
  (typeof NOTIFICATION_TEMPLATES)[C]['params']
>;

export function isNotificationTemplateCode(value: string): value is NotificationTemplateCode {
  return Object.hasOwn(NOTIFICATION_TEMPLATES, value);
}

/** Words of a field name (camelCase or snake_case), as the event payload check (T-EVT-01). */
export function fieldWords(field: string): string[] {
  return field
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_\W]+/)
    .filter(Boolean);
}

/** Params field names that contain a forbidden word (comms spec §3.2, T-NTF-06); empty when the schema is clean. */
export function forbiddenParamFields(spec: Pick<NotificationTemplateSpec, 'params'>): string[] {
  const forbidden = new Set<string>(FORBIDDEN_PAYLOAD_WORDS);
  return Object.keys(spec.params.shape).filter((field) =>
    fieldWords(field).some((w) => forbidden.has(w)),
  );
}
