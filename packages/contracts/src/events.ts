// Integration events (architecture §7.5; platform spec §5). Name = `<module>.<aggregate>.<fact>`; the payload
// schema is the contract. Payloads carry ids and non-personal facts only: never a token, code, phone
// number or name (checked by test T-EVT-01 against FORBIDDEN_PAYLOAD_WORDS).
import { z } from 'zod';
import {
  KYC_IN_REVIEW_CAUSES,
  KYC_OUTCOME_REASONS,
  KYC_RESUME_ACTIONS,
  KYC_REVERIFY_CAUSES,
  REINSTATED_STATUSES,
  REMATCH_FAILURE_CAUSES,
  RESTRICTION_REASONS,
  SELFIE_STEP_PURPOSES,
  SESSION_SUBJECT_TYPES,
} from './access.js';
import { REVIEW_ITEM_TYPES } from './backoffice.js';
import {
  APPROACH_KINDS,
  CASH_STAGES,
  CODE_REGENERATED_BY,
  EXCEPTION_REPORT_CAUSES,
  HANDOVER_CLAIM_PARTIES,
  EVIDENCE_STAGES,
  HANDOVER_STAGES,
  RECIPIENT_REPORT_TYPES,
  SYNC_OVERDUE_CAUSES,
} from './custody.js';
import {
  ALERT_DIRECTIONS,
  BOOKING_CANCEL_REASONS,
  BOOKING_INITIATORS,
  BOOKING_STATUSES,
  CASCADE_KINDS,
  CASCADE_TRIGGERS,
  PENDING_REPORT_TYPES,
} from './marketplace.js';
import { DUES_ROLES, DUES_SOURCES, REFUND_KINDS } from './money.js';
import { FILE_PURPOSE_NAMES, parseObjectKey, SHA256_HEX } from './files.js';
import {
  DELIVERY_REPORT_STATUSES,
  MESSAGE_FAILURE_CLASSES,
  MESSAGE_SUBJECT_TYPES,
} from './messaging.js';
import { SIZE_CLASSES, TRAVEL_MODES } from './config.js';
import { PAYMENT_METHODS } from './shipments.js';
import {
  DELAY_MAX_MINUTES,
  TICKET_REJECT_REASONS,
  TICKET_VERIFIERS,
  TRIP_DELAY_REASONS,
  TRIP_DELAY_SOURCES,
} from './network.js';

export const SWITCH_STATES = ['ON', 'PAUSED'] as const;
export type SwitchState = (typeof SWITCH_STATES)[number];

/**
 * The common booking payload `B` (marketplace spec §15.1): ids and non-personal facts only (arch §7.5).
 */
const bookingFacts = {
  bookingId: z.uuid(),
  shipmentId: z.uuid(),
  tripId: z.uuid(),
  senderId: z.uuid(),
  travelerId: z.uuid(),
  initiator: z.enum(BOOKING_INITIATORS),
  status: z.enum(BOOKING_STATUSES),
};

const refundResult = z
  .object({
    refundId: z.uuid(),
    bookingId: z.uuid().optional(),
    personId: z.uuid().optional(),
    kind: z.enum(REFUND_KINDS),
    amountPaise: z.int().positive(),
  })
  .strict();

export const EVENTS = {
  // Platform events (platform spec §5.6). Domain events are added by their modules' tasks.
  'platform.config.changed': z
    .object({ key: z.string(), version: z.number().int().nonnegative() })
    .strict(),
  'platform.switch.changed': z
    .object({ key: z.string(), scopeId: z.string().nullable(), state: z.enum(SWITCH_STATES) })
    .strict(),
  /**
   * A module verified an uploaded object (platform spec §8); the worker's `files.replicate` copies it to the
   * replica bucket. The purpose names the bucket pair, so environment-specific bucket names stay out of it.
   */
  'platform.file.verified': z
    .object({
      purpose: z.enum(FILE_PURPOSE_NAMES),
      objectKey: z.string().refine((key) => parseObjectKey(key) !== null, 'not an object key'),
      sha256: z.string().regex(SHA256_HEX),
    })
    .strict(),
  /**
   * A message first reached DELIVERED (directly or through READ) or FAILED (platform spec §14.8). Ids and
   * facts only: the subject names the caller's own record; `providerMessageId` lets a caller that sent several
   * attempts for one subject ignore a report for an older one. `failureClass` is null unless FAILED.
   */
  'platform.message.delivery_reported': z
    .object({
      messageId: z.uuid(),
      providerMessageId: z.string().min(1),
      subjectType: z.enum(MESSAGE_SUBJECT_TYPES),
      subjectId: z.uuid(),
      status: z.enum(DELIVERY_REPORT_STATUSES),
      failureClass: z.enum(MESSAGE_FAILURE_CLASSES).nullable(),
    })
    .strict()
    .refine((p) => (p.status === 'FAILED') === (p.failureClass !== null), {
      error: 'failureClass is set exactly when status is FAILED',
    }),

  // access (access spec §13.1)
  /**
   * A rotated refresh token was presented again (access spec §5.2): the whole session family was revoked with
   * `REUSE`. Trust raises the FRAUD-001 `REFRESH_TOKEN_REUSE` flag (P8).
   */
  'access.session.reuse_detected': z
    .object({
      subjectType: z.enum(SESSION_SUBJECT_TYPES),
      subjectId: z.uuid(),
      familyId: z.uuid(),
    })
    .strict(),
  /**
   * KYC → VERIFIED (access spec §8.3, §8.4, §8.5). `reverification` is true after a re-verification (KYC-003). The
   * resume fields come from the session's `resume` (OP-12), so the owning module can resume the action and comms
   * can deep-link the notification; both or neither are present.
   */
  'access.kyc.verified': z
    .object({
      userId: z.uuid(),
      kycRecordId: z.uuid(),
      reverification: z.boolean(),
      resumeAction: z.enum(KYC_RESUME_ACTIONS).optional(),
      resumeEntityId: z.uuid().optional(),
    })
    .strict()
    .refine((p) => (p.resumeAction === undefined) === (p.resumeEntityId === undefined), {
      error: 'resumeAction and resumeEntityId come together',
    }),
  /** KYC → IN_REVIEW (access spec §8.3): inconclusive, name unreadable or a duplicate identity (trust flag, P8). */
  'access.kyc.in_review': z
    .object({
      userId: z.uuid(),
      kycRecordId: z.uuid(),
      cause: z.enum(KYC_IN_REVIEW_CAUSES),
      matchedKycRecordId: z.uuid().optional(),
    })
    .strict()
    .refine((p) => (p.cause === 'DUPLICATE_IDENTITY') === (p.matchedKycRecordId !== undefined), {
      error: 'matchedKycRecordId is set exactly for DUPLICATE_IDENTITY',
    }),
  /** KYC → REJECTED (access spec §8.3): the reason category and the self-service retries left (KYC-001). */
  'access.kyc.rejected': z
    .object({
      userId: z.uuid(),
      kycRecordId: z.uuid(),
      outcomeReason: z.enum(KYC_OUTCOME_REASONS),
      retriesLeft: z.int().nonnegative(),
    })
    .strict(),
  /** VERIFIED → REVERIFY_REQUIRED (access spec §8.5; KYC-003). */
  'access.kyc.reverify_required': z
    .object({
      userId: z.uuid(),
      kycRecordId: z.uuid(),
      cause: z.enum(KYC_REVERIFY_CAUSES),
    })
    .strict(),
  /**
   * ACTIVE or RESTRICTED → SUSPENDED (access spec §9.4; AUTH-003): every session was revoked. The state event id is
   * the appeal subject (arch §8.1). Marketplace runs its cascade (P4-07); comms notifies.
   */
  'access.user.suspended': z.object({ userId: z.uuid(), stateEventId: z.uuid() }).strict(),
  /**
   * ACTIVE → RESTRICTED (access spec §10): the first open restriction row. Not emitted for a second open reason,
   * so the marketplace cascade runs once (arch §8.1; P4-07); comms notifies.
   */
  'access.user.restricted': z
    .object({ userId: z.uuid(), reason: z.enum(RESTRICTION_REASONS), restrictionId: z.uuid() })
    .strict(),
  /**
   * SUSPENDED → ACTIVE or RESTRICTED (reinstatement, access spec §9.4), or RESTRICTED → ACTIVE (last lift, §10):
   * the status the user is in now.
   */
  'access.user.reinstated': z
    .object({ userId: z.uuid(), status: z.enum(REINSTATED_STATUSES) })
    .strict(),
  /**
   * PD-42 reset of a recycled number without KYC (access spec §9.2): profile personal fields cleared and saved
   * recipients deleted. Shipments deletes the never-published drafts (P3, OP-22).
   */
  'access.user.personal_data_reset': z.object({ userId: z.uuid() }).strict(),
  /**
   * A recovery, phone change or recycled-number sign-in ended without access (access spec §9.1, §9.3): the selfie
   * did not match (`NO_MATCH`, with the re-match attempt) or the account has no KYC face reference
   * (`NO_KYC_ON_FILE`). Backoffice opens a support case (arch §8.1; P6).
   */
  'access.recovery.rematch_failed': z
    .object({
      userId: z.uuid(),
      kycAttemptId: z.uuid().optional(),
      purpose: z.enum(SELFIE_STEP_PURPOSES),
      cause: z.enum(REMATCH_FAILURE_CAUSES),
    })
    .strict()
    .refine((p) => (p.cause === 'NO_MATCH') === (p.kycAttemptId !== undefined), {
      error: 'kycAttemptId is set exactly for NO_MATCH',
    }),

  // comms (comms specification §7.3, OP-16): comms' own event, consumed only by comms.
  /**
   * A WhatsApp notification row is due for send attempt `attempt` (1 for the first; the retry sweeper emits the next
   * ones). `comms.send-whatsapp` sends only if the row's `attempts` is `attempt − 1` (§5.3).
   */
  'comms.notification.queued': z
    .object({ notificationId: z.uuid(), attempt: z.int().positive() })
    .strict(),

  // network (network specification §13.1). Ids, sequence numbers, minutes and codes only (§11.4).
  /**
   * A trip reached PUBLISHED (network spec §4.3, §4.5, §9, §5 restore): it is matchable from now. Marketplace sends
   * alerts (P4); comms notifies.
   */
  'network.trip.published': z
    .object({
      tripId: z.uuid(),
      travelerId: z.uuid(),
      mode: z.enum(TRAVEL_MODES),
      firstDepartureAt: z.iso.datetime(),
    })
    .strict(),
  /** A PUBLISHED trip offers more capacity (network spec §4.4; arch §7.5): marketplace re-checks waiting parcels. */
  'network.trip.capacity_increased': z.object({ tripId: z.uuid() }).strict(),
  /**
   * PENDING_VERIFICATION → PUBLISHED because the ticket was verified (network spec §4.5, §9, OP-15), by OCR or by
   * staff: comms tells the traveler the trip is live.
   */
  'network.trip.verified': z
    .object({ tripId: z.uuid(), travelerId: z.uuid(), by: z.enum(TICKET_VERIFIERS) })
    .strict(),
  /**
   * Staff rejected a ticket or asked for a new upload (network spec §9, OP-15; TRIP-002): the trip is back in DRAFT
   * and comms tells the traveler. `reuploadAllowed` is true for ASK_REUPLOAD.
   */
  'network.trip.ticket_rejected': z
    .object({
      tripId: z.uuid(),
      travelerId: z.uuid(),
      proofId: z.uuid(),
      reason: z.enum(TICKET_REJECT_REASONS),
      reuploadAllowed: z.boolean(),
    })
    .strict(),
  /** A ticket upload was verified (network spec §4.5 step 2, OP-15): network's own OCR handler reads it. */
  'network.ticket.submitted': z.object({ tripId: z.uuid(), proofId: z.uuid() }).strict(),
  /**
   * New estimates for a trip's stops from `fromSeq` on (network spec §4.7, §12.1; TRIP-005): reported by the
   * traveler (`TRAVELER`, reason as chosen) or by the train-status job (`RUNNING_STATUS`, always `OUTSIDE_CONTROL`).
   */
  'network.trip.delay_reported': z
    .object({
      tripId: z.uuid(),
      fromSeq: z.int().nonnegative(),
      delayMinutes: z.int().min(1).max(DELAY_MAX_MINUTES),
      reason: z.enum(TRIP_DELAY_REASONS),
      source: z.enum(TRIP_DELAY_SOURCES),
    })
    .strict()
    .refine((p) => p.source !== 'RUNNING_STATUS' || p.reason === 'OUTSIDE_CONTROL', {
      error: 'a running-status delay is always OUTSIDE_CONTROL',
    }),
  /**
   * A trip's route distance fell back to the city-pair table for these segments (network spec §7.3; arch §8.2);
   * backoffice opens one `ROUTE_DISTANCE_FALLBACK` review item. A segment runs from stop `fromSeq` to `toSeq`.
   */
  'network.trip.distance_fallback': z
    .object({
      tripId: z.uuid(),
      fallbackSegments: z
        .array(
          z
            .object({ fromSeq: z.int().nonnegative(), toSeq: z.int().positive() })
            .strict()
            .refine((s) => s.toSeq > s.fromSeq, { error: 'toSeq must follow fromSeq' }),
        )
        .min(1),
    })
    .strict(),

  // shipments (shipments specification §13, OP-18). Ids and non-personal facts only (§11).
  /**
   * A parcel was published, DRAFT → OPEN (shipments spec §5.3 step 7; SHIP-003): marketplace alerts travelers with
   * matching trips (P4).
   */
  'shipments.shipment.published': z
    .object({
      shipmentId: z.uuid(),
      originCityId: z.uuid(),
      destinationCityId: z.uuid(),
      sizeClass: z.enum(SIZE_CLASSES),
    })
    .strict(),

  // marketplace (marketplace specification §15.1, OP-23). Ids and non-personal facts only (§17).
  /** A sender requested a leg (marketplace spec §5.1; BOOK-001): REQUESTED. comms notifies the traveler. */
  'marketplace.booking.requested': z.object(bookingFacts).strict(),
  /** A traveler offered to carry a parcel (marketplace spec §5.2; BOOK-008): OFFERED. comms notifies the sender. */
  'marketplace.booking.offered': z.object(bookingFacts).strict(),
  /**
   * The receiving party rejected a request or declined an offer (marketplace spec §5.3; BOOK-002, BOOK-008): REJECTED.
   * comms notifies the initiator.
   */
  'marketplace.booking.rejected': z.object(bookingFacts).strict(),
  /**
   * A request or offer reached `request_expires_at` unanswered (marketplace spec §10.1 `sweep-requests`; BOOK-004):
   * EXPIRED. comms notifies the initiator (P4-06). From P5-04 also an awaiting-payment booking past `payment_due_at`
   * (`marketplace.sweep-payment-due`, money spec §6.4): `status: PAYMENT_EXPIRED` with `fromStatus` (money OP-11);
   * comms notifies both parties.
   */
  'marketplace.booking.expired': z
    .object({ ...bookingFacts, fromStatus: z.enum(BOOKING_STATUSES).optional() })
    .strict(),
  /**
   * An OPEN parcel passed its window and was expired by `sweep-shipment-expiry` (marketplace spec §10.2; SHIP-005).
   * comms sends the sender's "parcel expired" message (P4-06).
   */
  'marketplace.shipment.expired': z.object({ shipmentId: z.uuid(), senderId: z.uuid() }).strict(),
  /**
   * The receiving party accepted a request or an offer (marketplace spec §6; BOOK-002, BOOK-008):
   * ACCEPTED_AWAITING_PAYMENT with `paymentDueAt` (online) or CONFIRMED (cash). comms notifies the initiator.
   */
  'marketplace.booking.accepted': z
    .object({
      ...bookingFacts,
      paymentMethod: z.enum(PAYMENT_METHODS),
      paymentDueAt: z.iso.datetime().optional(),
    })
    .strict(),
  /**
   * A booking reached CONFIRMED (marketplace spec §6: cash accept in P4; capture from P5). comms notifies both parties
   * (the recipient link from P6).
   */
  'marketplace.booking.confirmed': z
    .object({ ...bookingFacts, paymentMethod: z.enum(PAYMENT_METHODS) })
    .strict(),
  /**
   * The pickup code was verified (custody spec §6.2; HAND-004): booking IN_FULFILMENT, delivery IN_TRANSIT. comms
   * notifies sender, traveler and recipient (custody spec §17, with the P6 notification work).
   */
  'marketplace.booking.picked_up': z.object(bookingFacts).strict(),
  /**
   * The delivery code was verified (custody spec §6.3; HAND-006): delivery DELIVERED, the dispute window started.
   * comms notifies sender, traveler and recipient (custody spec §17).
   */
  'marketplace.booking.delivered': z.object(bookingFacts).strict(),
  /**
   * The traveler confirmed the cash of a cash-at-pickup (PICKUP) or COD (DELIVERY) booking (custody spec §6.1, OP-3;
   * PAY-003/004). No posting: E8/E9 follow at verification. comms tells the payer (`CASH_CONFIRMED`).
   */
  'marketplace.cash.confirmed': z
    .object({
      bookingId: z.uuid(),
      deliveryId: z.uuid(),
      stage: z.enum(CASH_STAGES),
      amountPaise: z.int().positive(),
      senderId: z.uuid(),
      travelerId: z.uuid(),
    })
    .strict(),
  /**
   * A report was held until the handover's sync deadline (custody spec §7.1, §16.1, OP-16; PD-27; P6-04): `202
   * PENDING_SYNC`. The party ids let comms tell both parties (`REPORT_HELD`) without a read, as
   * `marketplace.cash.confirmed` does. Emitted once per held report (a repeat returns the same report, no event).
   */
  'marketplace.pending_report.held': z
    .object({
      pendingReportId: z.uuid(),
      bookingId: z.uuid(),
      type: z.enum(PENDING_REPORT_TYPES),
      applyAt: z.iso.datetime(),
      senderId: z.uuid(),
      travelerId: z.uuid(),
    })
    .strict(),
  /**
   * A held report was discarded because the handover was verified (custody spec §7.3, §16.1; PRD HAND-004 AC
   * "report discarded"; P6-04), by `marketplace.sweep-pending-reports`. comms tells both parties (`REPORT_SUPERSEDED`).
   */
  'marketplace.pending_report.superseded': z
    .object({
      pendingReportId: z.uuid(),
      bookingId: z.uuid(),
      type: z.enum(PENDING_REPORT_TYPES),
      applyAt: z.iso.datetime(),
      senderId: z.uuid(),
      travelerId: z.uuid(),
    })
    .strict(),
  /**
   * A booking reached a CANCELLED_* state (marketplace spec §5.4, later §6, §7, §9, §12), with the state it left and
   * the reason. comms notifies the party that did not cancel.
   */
  'marketplace.booking.cancelled': z
    .object({
      ...bookingFacts,
      fromStatus: z.enum(BOOKING_STATUSES),
      cancelReason: z.enum(BOOKING_CANCEL_REASONS),
    })
    .strict(),
  /**
   * The restriction cascade flagged a CONFIRMED or IN_FULFILMENT booking for custody resolution (marketplace spec
   * §12.2 step 4; AUTH-005 AC 1): `ops_attention = CUSTODY_RESOLUTION`, never cancelled. `userId` is the restricted,
   * suspended or re-verifying party; the booking facts `B` let comms tell the other party. Trust opens the case (P8).
   */
  'marketplace.booking.custody_resolution_required': z
    .object({ ...bookingFacts, userId: z.uuid(), trigger: z.enum(CASCADE_TRIGGERS) })
    .strict(),
  /**
   * One aggregate of a restriction cascade (marketplace spec §12.2, OP-29): the trigger handler emits one per
   * aggregate so that `marketplace.cascade-item` handles each in its own transaction. Marketplace's own event.
   */
  'marketplace.cascade.item_due': z
    .object({
      userId: z.uuid(),
      trigger: z.enum(CASCADE_TRIGGERS),
      kind: z.enum(CASCADE_KINDS),
      aggregateId: z.uuid(),
    })
    .strict(),
  /**
   * A reliability mark was inserted for a traveler (marketplace spec §7, §8.1; BOOK-006, PD-17, OP-20): in P4 the
   * traveler's withdrawal while awaiting payment. Emitted in the same transaction as the mark; marketplace's own
   * `check-reliability` handler (P4-08a) counts the marks against the threshold. Marketplace's own event.
   */
  'marketplace.reliability.mark_recorded': z
    .object({
      markId: z.uuid(),
      travelerId: z.uuid(),
    })
    .strict(),
  /**
   * A traveler's non-voided reliability marks within `CFG-RELIABILITY-WINDOW-DAYS` reached
   * `CFG-RELIABILITY-SUSPEND-THRESHOLD` and `marketplace.check-reliability` opened the `RELIABILITY` restriction
   * (marketplace spec §8.2, OP-23; arch §8.3; RATE-002). Emitted once per opened restriction, never while a
   * `RELIABILITY` row is already open. Backoffice opens a `RELIABILITY_REVIEW` item (§8.3, OP-21); comms does not
   * subscribe (access already sends "account restricted").
   */
  'marketplace.reliability.threshold_reached': z
    .object({
      travelerId: z.uuid(),
      restrictionId: z.uuid(),
      markCount: z.int().positive(),
    })
    .strict(),
  /**
   * A match alert was logged for one (parcel, trip) pair (marketplace spec §11; MATCH-005): `userId` is the sender
   * (`TO_SENDER`) or the traveler (`TO_TRAVELER`). At most once per pair and direction, within the daily cap. comms
   * sends it (P4-06).
   */
  'marketplace.match_alert.created': z
    .object({
      alertId: z.uuid(),
      userId: z.uuid(),
      shipmentId: z.uuid(),
      tripId: z.uuid(),
      direction: z.enum(ALERT_DIRECTIONS),
    })
    .strict(),

  // backoffice (backoffice specification §13, OP-5). Ids and non-personal facts only.
  /**
   * A review item passed its `sla_due_at` while OPEN or IN_PROGRESS (backoffice spec §5.2; arch §7.6): emitted once
   * per SLA period by `backoffice.sweep-review-item-sla`, which changes no state. No subscriber in P3 (metric, alert
   * and the queue's overdue flag); a staff alert channel can subscribe later.
   */
  'backoffice.review_item.sla_breached': z
    .object({
      reviewItemId: z.uuid(),
      type: z.enum(REVIEW_ITEM_TYPES),
      overdueSeconds: z.int().nonnegative(),
    })
    .strict(),

  // --- money (money spec §17.1; arch §7.5; OP-11) ---------------------------------------------------------------
  /**
   * A person's outstanding dues changed (arch §8.5.4 "Outstanding dues"): emitted in the transaction of every posting
   * that changes them — from P5-02 a new dues item (`MoneyLedger.postDuesCharge`, money spec §4.4). Subscriber:
   * money's own `money.dues-policy` (P5-07a). From P5-07 also by a link payment (§10.5) and by `money.dues-age` (§10.6).
   */
  'money.dues.changed': z.object({ personId: z.uuid() }).strict(),
  /**
   * A dues item was created (money spec §4.4, §17.1, OP-11). Subscriber: comms (dues message, money spec §18).
   */
  'money.dues.item_created': z
    .object({
      personId: z.uuid(),
      duesItemId: z.uuid(),
      role: z.enum(DUES_ROLES),
      source: z.enum(DUES_SOURCES),
      amountPaise: z.int().positive(),
    })
    .strict(),
  /**
   * A signed provider webhook was stored (money spec §5.5 step 2, §17.1; own event, OP-11): emitted once per
   * `(provider, event_id)`. Subscriber: money's own `money.apply-provider-event`.
   */
  'money.provider_event.received': z.object({ providerEventId: z.uuid() }).strict(),
  /**
   * An attempt became SUCCEEDED (money spec §6.2; emitted only by the winning transition, so at most once per attempt).
   * `capturedAt` is the provider's capture time (PD-31). Subscriber: marketplace `marketplace.confirm-on-capture`.
   */
  'money.attempt.captured': z
    .object({
      attemptId: z.uuid(),
      bookingId: z.uuid(),
      amountPaise: z.int().positive(),
      capturedAt: z.iso.datetime(),
    })
    .strict(),
  /**
   * A refund was requested (money spec §7.1, §17.1, OP-11). `personId` is the payer (P5-04: the sender of an attempt
   * refund). Subscribers: comms (AUTOMATIC only, PD-31); money's own `money.submit-refund` (P5-05).
   */
  'money.refund.requested': z
    .object({
      refundId: z.uuid(),
      bookingId: z.uuid().optional(),
      personId: z.uuid().optional(),
      kind: z.enum(REFUND_KINDS),
      reason: z.string().max(60),
      amountPaise: z.int().positive(),
    })
    .strict(),
  /**
   * A refund reached a terminal result (money spec §7.3, §7.4, §17.1; P5-05): SUCCEEDED (E11 posted) or FAILED after
   * the last attempt (`RETRIES_EXHAUSTED`). `personId` is the payer. Subscribers: comms (`REFUND_SUCCEEDED`,
   * `REFUND_DELAYED`); backoffice (none yet).
   */
  /**
   * A platform-share or retained-fee release instruction was planned (money spec §8.3, §17.1; own event, OP-11):
   * emitted once per instruction, in the caller's transaction. Subscriber: money's own `money.submit-release`
   * (P5-06a).
   */
  'money.release.planned': z.object({ instructionId: z.uuid() }).strict(),
  'money.refund.succeeded': refundResult,
  'money.refund.failed': refundResult,
  /**
   * A dues link payment was applied (money spec §10.5, §17.1; P5-07): what was paid and what is still owed after it.
   * Subscriber: comms (`DUES_PAID`); marketplace none (OP-12: the cash throttle is read live).
   */
  'money.dues.paid': z
    .object({
      personId: z.uuid(),
      linkId: z.uuid(),
      amountPaise: z.int().positive(),
      outstandingAfterPaise: z.int().nonnegative(),
    })
    .strict(),
  /**
   * An OPEN dues link was replaced and must be cancelled at the provider (money spec §10.3, §17.1, OP-11; own event,
   * P5-07). Subscriber: money's own `money.cancel-link`.
   */
  'money.link.cancel_due': z.object({ linkId: z.uuid() }).strict(),
  /**
   * A traveler's contingent credit lapsed because the sender dues it depended on were written off (money spec §10.8,
   * §17.1, OP-11; PD-35 "the traveler is told"; P5-07). `amountPaise` is the unfunded part that lapsed.
   * Subscriber: comms (`CREDIT_LAPSED`).
   */
  'money.credit.lapsed': z
    .object({
      travelerId: z.uuid(),
      contingentCreditId: z.uuid(),
      bookingId: z.uuid().optional(),
      amountPaise: z.int().positive(),
    })
    .strict(),
  /**
   * A payout account was verified (money spec §12.1 step 3, §17.1, OP-11; P5-08). `replaced` is true when it replaced
   * an earlier verified account (the cooling period started, PD-56). Subscriber: comms (`PAYOUT_ACCOUNT_CHANGED`, only
   * when `replaced`).
   */
  'money.beneficiary.verified': z
    .object({ personId: z.uuid(), beneficiaryId: z.uuid(), replaced: z.boolean() })
    .strict(),
  /**
   * The name at the bank does not match the KYC legal name (money spec §12.1 step 2, §17.1, OP-11, OP-14; P5-08): the
   * account stays PENDING. Subscriber: backoffice (`BENEFICIARY_NAME_REVIEW` item).
   */
  'money.beneficiary.name_review_needed': z
    .object({ personId: z.uuid(), beneficiaryId: z.uuid() })
    .strict(),
  /**
   * Both codes of a locked-out stage round were replaced (custody spec §5.3, §10.5, §16.1, OP-16; P6-02): attempts
   * reset, code entry unlocked. No subscriber in P6 (audit trail, monitor).
   */
  'custody.handover.codes_regenerated': z
    .object({
      deliveryId: z.uuid(),
      stage: z.enum(HANDOVER_STAGES),
      round: z.int().min(1),
      by: z.enum(CODE_REGENERATED_BY),
    })
    .strict(),
  /**
   * Code entry of a stage round locked out at `CFG-HANDOVER-CODE-MAX-ATTEMPTS` (custody spec §5.4 step 5, OP-23;
   * P6-03). No subscriber in P6 (metric, ops alert, monitor); trust's repeated-lockout flag in P8.
   */
  'custody.handover.locked_out': z
    .object({
      deliveryId: z.uuid(),
      bookingId: z.uuid(),
      stage: z.enum(HANDOVER_STAGES),
      round: z.int().min(1),
    })
    .strict(),
  /**
   * A party tapped "Handed over — waiting for network" (custody spec §7.2, §16.1; arch §8.9 offline step 4; PD-27;
   * P6-04). Not custody: no transition, no money. No subscriber in P6 (monitor, timelines).
   */
  'custody.delivery.handover_claimed': z
    .object({
      deliveryId: z.uuid(),
      bookingId: z.uuid(),
      stage: z.enum(HANDOVER_STAGES),
      party: z.enum(HANDOVER_CLAIM_PARTIES),
    })
    .strict(),
  /**
   * A stage was not synced in time (custody spec §5.4 step 6 `LATE_VERIFICATION`, P6-03; §8.3 `DEADLINE_PASSED`,
   * P6-05). Subscriber: backoffice (`HANDOVER_SYNC_OVERDUE`, P6-05).
   */
  'custody.delivery.sync_overdue': z
    .object({
      deliveryId: z.uuid(),
      bookingId: z.uuid(),
      stage: z.enum(HANDOVER_STAGES),
      cause: z.enum(SYNC_OVERDUE_CAUSES),
    })
    .strict(),
  /**
   * A delivery verified earlier than `expected_arrival_at − CFG-DELIVERY-EARLY-TOLERANCE` (custody spec §6.3 step 6;
   * arch §8.9), in the marketplace delivery transaction. Subscribers: backoffice (`EARLY_DELIVERY`, P6-05); trust (P8).
   */
  'custody.delivery.early_delivered': z
    .object({
      deliveryId: z.uuid(),
      bookingId: z.uuid(),
      expectedArrivalAt: z.iso.datetime(),
      verifiedAt: z.iso.datetime(),
    })
    .strict(),
  /**
   * The traveler reported the parcel lost or damaged in transit (custody spec §6.5, OP-18; HAND-012): delivery
   * EXCEPTION. The description stays in `cur_exception_report` (`reportId`). Subscriber: backoffice (support case,
   * P6-07).
   */
  'custody.delivery.exception_opened': z
    .object({
      deliveryId: z.uuid(),
      bookingId: z.uuid(),
      cause: z.enum(EXCEPTION_REPORT_CAUSES),
      reportId: z.uuid(),
    })
    .strict(),
  /**
   * A recipient's report (custody spec §10.6, OP-7, OP-8; arch §7.5, §8.11; DISP-001, SUP-001; P6-07), stored in
   * `cur_recipient_report` (the text stays there: read through `CustodyReports.get(reportId)`). `isClaimType`: one of
   * the DISP-001 claim types; `withinClaimWindow`: inside the DISP-001 windows at the time of the report (custody spec
   * §10.6). Subscribers: backoffice (support case for every report until P8-03, OP-8); trust (P8-03).
   */
  'custody.recipient.report_submitted': z
    .object({
      reportId: z.uuid(),
      deliveryId: z.uuid(),
      bookingId: z.uuid(),
      type: z.enum(RECIPIENT_REPORT_TYPES),
      isClaimType: z.boolean(),
      withinClaimWindow: z.boolean(),
    })
    .strict(),
  /**
   * A stage round's seat or meeting point became visible to the counterparty (custody spec §8.1; HAND-001; P6-05):
   * `custody.sweep-reveal` set `seat_revealed_at`, once per round. Never carries the coach or seat (read on the page
   * through `trips.revealSeat`, logged). Subscriber: comms (`SEAT_REVEALED`).
   */
  'custody.delivery.seat_revealed': z
    .object({ deliveryId: z.uuid(), bookingId: z.uuid(), stage: z.enum(HANDOVER_STAGES) })
    .strict(),
  /**
   * The traveler tapped "30 min away" or "Arrived" (custody spec §8.2, OP-16; HAND-002; P6-05), once per kind and
   * stage round. Subscriber: comms (`TRAVELER_APPROACHING` / `TRAVELER_ARRIVED` to the counterparty).
   */
  'custody.delivery.approach_reported': z
    .object({
      deliveryId: z.uuid(),
      bookingId: z.uuid(),
      stage: z.enum(HANDOVER_STAGES),
      kind: z.enum(APPROACH_KINDS),
    })
    .strict(),
  /**
   * An IN_TRANSIT delivery passed `expected_arrival_at + CFG-DELIVERY-OVERDUE-GRACE` (custody spec §8.4; HAND-013;
   * P6-05), once per delivery (`overdue_alerted_at`). Never a state change. Subscribers: comms (`DELIVERY_OVERDUE` to
   * sender and traveler), backoffice (`DELIVERY_OVERDUE` review item).
   */
  'custody.delivery.overdue': z
    .object({ deliveryId: z.uuid(), bookingId: z.uuid(), expectedArrivalAt: z.iso.datetime() })
    .strict(),
  /**
   * A handover photo slot stayed PENDING past `due_at` (custody spec §9.3; HAND-004 AC 4; emitted by
   * `custody.sweep-photos` from P6-06). Custody is never reversed (BR-29). Subscriber: backoffice (`PHOTO_MISSING`,
   * P6-05).
   */
  'custody.delivery.photo_missing': z
    .object({ deliveryId: z.uuid(), bookingId: z.uuid(), stage: z.enum(HANDOVER_STAGES) })
    .strict(),
  /**
   * The sealed-parcel photo was stored more than `CFG-PACKING-MAX-GAP-MINUTES` after the first contents photo (server
   * times; custody spec §8.5; arch §8.10 step 4; P6-05), once per delivery. The sender is not blocked. Subscriber:
   * backoffice (`PACKING_GAP`).
   */
  'custody.delivery.packing_gap': z
    .object({ deliveryId: z.uuid(), bookingId: z.uuid(), gapSeconds: z.int().positive() })
    .strict(),
  /**
   * An evidence photo was verified and stored (custody spec §9.2; arch §8.10 step 3; P6-06), in the transaction that
   * set STORED and scheduled its replication. Ids and the stage only. No subscriber in P6.
   */
  'custody.evidence.stored': z
    .object({ evidenceId: z.uuid(), deliveryId: z.uuid(), stage: z.enum(EVIDENCE_STAGES) })
    .strict(),
} as const satisfies Record<string, z.ZodType>;

export type EventName = keyof typeof EVENTS;
export type EventPayload<N extends EventName> = z.infer<(typeof EVENTS)[N]>;

export function isEventName(value: string): value is EventName {
  return Object.hasOwn(EVENTS, value);
}

/** A payload field is refused if any word of its name (camelCase or snake_case) is one of these. */
export const FORBIDDEN_PAYLOAD_WORDS = [
  'phone',
  'name',
  'token',
  'code',
  'otp',
  'pnr',
  'seat',
  'email',
  'address',
] as const;
