// Custody module value lists (deliveries, handover stages and codes, evidence, recipient access): Database Schema
// §8.1; docs/approved/modules/custody.md §2, §3, §20. Each list is exactly a CHECK constraint of the P6-01 migration
// (`20261231170000_custody_tables`); the database test compares them.

/** `cur_delivery.status` (schema §8.1; architecture §7.1; custody spec §3.1). */
export const DELIVERY_STATUSES = [
  'PENDING_PICKUP',
  'IN_TRANSIT',
  'DELIVERED',
  'EXCEPTION',
  'RETURN_IN_TRANSIT',
  'RETURNED',
  'LOST',
  'ABANDONED',
  'CANCELLED',
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** `cur_delivery.exception_cause` (schema §8.1); required while the delivery is EXCEPTION. */
export const EXCEPTION_CAUSES = [
  'RECIPIENT_MISSED',
  'RECIPIENT_REFUSED',
  'COD_REFUSED',
  'DAMAGE_REPORTED',
  'LOSS_REPORTED',
  'TRAVELER_MISSED',
  'CUSTODY_RESOLUTION',
  'CUSTODY_DISPUTED',
] as const;
export type ExceptionCause = (typeof EXCEPTION_CAUSES)[number];

/** `cur_delivery.missed_choice` (schema §8.1; PD-51; P7). */
export const MISSED_CHOICES = ['LATER_STOP', 'FINAL_DESTINATION'] as const;
export type MissedChoice = (typeof MISSED_CHOICES)[number];

/** `cur_delivery.missed_choice_by` (schema §8.1; PD-51; P7). */
export const MISSED_CHOICE_BY = ['SENDER', 'RECIPIENT'] as const;
export type MissedChoiceBy = (typeof MISSED_CHOICE_BY)[number];

/** `cur_handover_stage.stage` (schema §8.1). */
export const HANDOVER_STAGES = ['PICKUP', 'DELIVERY', 'RETURN'] as const;
export type HandoverStage = (typeof HANDOVER_STAGES)[number];

/** `cur_handover_code.side` (schema §8.1; custody spec §5.1). */
export const HANDOVER_SIDES = ['COUNTERPARTY', 'TRAVELER'] as const;
export type HandoverSide = (typeof HANDOVER_SIDES)[number];

/** `cur_handover_stage.verified_by_side` (schema §8.1): which code verified the stage round. */
export const VERIFIED_BY_SIDES = ['COUNTERPARTY', 'TRAVELER', 'OPS_CODE'] as const;
export type VerifiedBySide = (typeof VERIFIED_BY_SIDES)[number];

/** `cur_handover_claim.claimed_by_party` (schema §8.1; PD-27). */
export const HANDOVER_CLAIM_PARTIES = ['SENDER', 'TRAVELER', 'RECIPIENT'] as const;
export type HandoverClaimParty = (typeof HANDOVER_CLAIM_PARTIES)[number];

/** `cur_custody_event.type` (schema §8.1); P6 writes PICKED_UP, DELIVERED, RETURNED and EXCEPTION_OPENED. */
export const CUSTODY_EVENT_TYPES = [
  'PICKED_UP',
  'DELIVERED',
  'RETURNED',
  'EXCEPTION_OPENED',
  'RESUMED',
  'REOPENED',
  'RETURN_STARTED',
  'LOST_DECLARED',
  'ABANDONED',
] as const;
export type CustodyEventType = (typeof CUSTODY_EVENT_TYPES)[number];

/** `cur_custody_event.flags` values (custody spec §2.1). */
export const CUSTODY_FLAGS = ['LATE_SYNC', 'EARLY_DELIVERY', 'OPS_CODE', 'OFFLINE'] as const;
export type CustodyFlag = (typeof CUSTODY_FLAGS)[number];

/** `cur_evidence.stage` (schema §8.1). */
export const EVIDENCE_STAGES = [
  'PACK_CONTENTS',
  'PACK_SEALED',
  'PICKUP',
  'DELIVERY',
  'RETURN',
  'MISMATCH',
  'EXCEPTION',
  'DISPUTE',
] as const;
export type EvidenceStage = (typeof EVIDENCE_STAGES)[number];

/** `cur_evidence.status` (schema §8.1; custody spec §3.3). */
export const EVIDENCE_STATUSES = ['PENDING', 'STORED', 'INTEGRITY_FAILED'] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

/** `cur_evidence_access.reason_code` (custody spec §2.1, OP-36): why a staff member viewed evidence. */
export const EVIDENCE_ACCESS_REASONS = [
  'DISPUTE',
  'SUPPORT_CASE',
  'REVIEW_ITEM',
  'CUSTODY_RESOLUTION',
  'LEGAL',
  'INTEGRITY',
  'EXPORT',
] as const;
export type EvidenceAccessReason = (typeof EVIDENCE_ACCESS_REASONS)[number];

/** `cur_recipient_otp.purpose` (schema §8.1). */
export const RECIPIENT_OTP_PURPOSES = ['VIEW', 'CODE_REGEN'] as const;
export type RecipientOtpPurpose = (typeof RECIPIENT_OTP_PURPOSES)[number];

/**
 * `cur_sensitive_access.kind` (schema §8.1). Named `CUSTODY_SENSITIVE_ACCESS_KINDS` because access already exports
 * `SENSITIVE_ACCESS_KINDS` for `idn_sensitive_access` (custody spec §20 lists the name without the prefix).
 */
export const CUSTODY_SENSITIVE_ACCESS_KINDS = [
  'CODE_DISPLAY',
  'RECIPIENT_LINK_READ',
  'RECIPIENT_LINK_ROTATE',
  'OPS_CODE_ISSUE',
] as const;
export type CustodySensitiveAccessKind = (typeof CUSTODY_SENSITIVE_ACCESS_KINDS)[number];

/** The DISP-001 claim types a recipient may report (custody spec §10.6; trust P8 opens disputes from them). */
export const CLAIM_REPORT_TYPES = [
  'DAMAGED',
  'MISSING_CONTENTS',
  'NOT_DELIVERED',
  'WRONG_PARCEL',
  'CASH',
  'MISDECLARED',
  'BEHAVIOUR_SAFETY',
] as const;
export type ClaimReportType = (typeof CLAIM_REPORT_TYPES)[number];

/** `cur_recipient_report.type` (custody spec §2.1, §10.6, OP-7): the claim types plus the non-claim types. */
export const RECIPIENT_REPORT_TYPES = [
  ...CLAIM_REPORT_TYPES,
  'CANNOT_FIND_TRAVELER',
  'OTHER',
] as const;
export type RecipientReportType = (typeof RECIPIENT_REPORT_TYPES)[number];

/** `cur_exception_report.cause` (custody spec §6.5, OP-18): the traveler's exception report types. */
export const EXCEPTION_REPORT_CAUSES = [
  'LOSS_REPORTED',
  'DAMAGE_REPORTED',
] as const satisfies readonly ExceptionCause[];
export type ExceptionReportCause = (typeof EXCEPTION_REPORT_CAUSES)[number];

/** Who submitted a handover code (custody spec §5.4): the traveler or the stage's counterparty. */
export const HANDOVER_SUBMITTERS = ['TRAVELER', 'COUNTERPARTY'] as const;
export type HandoverSubmitter = (typeof HANDOVER_SUBMITTERS)[number];

/** `custody.delivery.sync_overdue.cause` (custody spec §5.4, §8.3, OP-23). */
export const SYNC_OVERDUE_CAUSES = ['DEADLINE_PASSED', 'LATE_VERIFICATION'] as const;
export type SyncOverdueCause = (typeof SYNC_OVERDUE_CAUSES)[number];

/** The delivery status each stage's verification leads to (custody spec §3.1). */
export const STAGE_VERIFIED_STATUS = {
  PICKUP: 'IN_TRANSIT',
  DELIVERY: 'DELIVERED',
  RETURN: 'RETURNED',
} as const satisfies Record<HandoverStage, DeliveryStatus>;

/** Stages whose code display and submission a cash confirmation belongs to (`pay_cash_confirmation.stage`). */
export const CASH_STAGES = ['PICKUP', 'DELIVERY'] as const satisfies readonly HandoverStage[];
export type CashStage = (typeof CASH_STAGES)[number];

/** `cur_state_event.aggregate_type` (custody spec §2.1). */
export const CUSTODY_STATE_AGGREGATES = ['delivery', 'handover_stage', 'evidence'] as const;
export type CustodyStateAggregate = (typeof CUSTODY_STATE_AGGREGATES)[number];

/** Outbox aggregate of custody events (custody spec §16.1). */
export const DELIVERY_AGGREGATE = 'delivery';

/** Who replaced a stage round's codes (`custody.handover.codes_regenerated.by`; custody spec §5.3, §10.5; P9-03). */
export const CODE_REGENERATED_BY = ['COUNTERPARTY', 'RECIPIENT', 'STAFF'] as const;
export type CodeRegeneratedBy = (typeof CODE_REGENERATED_BY)[number];

/** Bytes of a recipient token from the CSPRNG, base64url (43 characters) (custody spec §4.4, §20 [PROPOSED]). */
export const RECIPIENT_TOKEN_BYTES = 32;

/** Digits of a handover code (custody spec §4.3, §20 [PROPOSED]). */
export const HANDOVER_CODE_DIGITS = 6;

/** Delivery statuses after which a trip may complete (custody spec §4.6, OP-26); every other status keeps it going. */
export const TRIP_TERMINAL_DELIVERY_STATUSES = [
  'DELIVERED',
  'RETURNED',
  'LOST',
  'ABANDONED',
  'CANCELLED',
] as const satisfies readonly DeliveryStatus[];

/** The delivery status in which each stage's codes are live (custody spec §3.2). */
export const STAGE_LIVE_STATUS = {
  PICKUP: 'PENDING_PICKUP',
  DELIVERY: 'IN_TRANSIT',
  RETURN: 'RETURN_IN_TRANSIT',
} as const satisfies Record<HandoverStage, DeliveryStatus>;

/**
 * `POST /deliveries/{id}/approach` `kind` and `custody.delivery.approach_reported.kind` (custody spec §8.2, HAND-002):
 * "30 min away" sets `approach_30_at`, "Arrived" sets `arrived_at`; each once per stage round.
 */
export const APPROACH_KINDS = ['THIRTY_MIN', 'ARRIVED'] as const;
export type ApproachKind = (typeof APPROACH_KINDS)[number];

/** Trip modes whose traveler sends approach taps (custody spec §8.2): trains use the running status instead. */
export const APPROACH_TRIP_MODES = ['BUS', 'CAR'] as const;

/**
 * `cur_state_event.cause` of the packing-gap guard (custody spec §8.5): one `custody.delivery.packing_gap` per
 * delivery — the state event on the delivery is written in the same transaction as the outbox row.
 */
export const PACKING_GAP_CAUSE = 'PACKING_GAP';

// --- Evidence (custody spec §9; arch §8.10; HAND-003, HAND-007; P6-06) -----------------------------------------

/** Evidence stages whose photo is a handover photo: one PENDING slot opened at verification (§9.1, OP-12). */
export const HANDOVER_EVIDENCE_STAGES = [
  'PICKUP',
  'DELIVERY',
  'RETURN',
] as const satisfies readonly EvidenceStage[];

/** Stages a party uploads through `POST /deliveries/{id}/evidence` in P6 (§9.1; MISMATCH is P7-02, DISPUTE P8-03). */
export const UPLOADABLE_EVIDENCE_STAGES = [
  'PACK_CONTENTS',
  'PACK_SEALED',
  'PICKUP',
  'DELIVERY',
  'RETURN',
  'EXCEPTION',
] as const satisfies readonly EvidenceStage[];
export type UploadableEvidenceStage = (typeof UPLOADABLE_EVIDENCE_STAGES)[number];

/** The traveler's own photos (§9.4): the sender sees every photo of the delivery. */
export const TRAVELER_EVIDENCE_STAGES = [
  'PICKUP',
  'DELIVERY',
  'RETURN',
  'EXCEPTION',
  'MISMATCH',
] as const satisfies readonly EvidenceStage[];

/** Photo types accepted for evidence (§9.2; the browser re-encodes on a canvas, arch §8.10 step 1). */
export const EVIDENCE_CONTENT_TYPES = ['image/jpeg', 'image/webp'] as const;

/** `EVIDENCE_PER_STAGE_MAX` [PROPOSED] (§9.1, §20): at most 4 photos per delivery and stage (`VALIDATION_FAILED`). */
export const EVIDENCE_PER_STAGE_MAX = 4;

/** `EVIDENCE_URL_TTL_SECONDS` [PROPOSED] (§9.4, §20): signed evidence and export URLs live at most 5 minutes. */
export const EVIDENCE_URL_TTL_SECONDS = 300;

/**
 * `EVIDENCE_INTEGRITY_SAMPLE` [PROPOSED] (§9.5, §20): the daily rolling sample of the integrity sweep — 2 % of STORED
 * evidence per day (a different 2 % each day, so every photo is re-hashed within 50 days), at least 20.
 */
export const EVIDENCE_INTEGRITY_SAMPLE = { percent: 2, min: 20 } as const;

/** `CHECKSUM_MISMATCH.reason` (§9.2, §15): why a completed upload was not stored. */
export const EVIDENCE_UPLOAD_FAILURES = [
  'CHECKSUM_MISMATCH',
  'TOO_LARGE',
  'WRONG_TYPE',
  'MISSING',
  /** The photo carries EXIF/XMP metadata (a location can hide there): not from the in-page camera (P6-06 decision). */
  'METADATA',
] as const;
export type EvidenceUploadFailure = (typeof EVIDENCE_UPLOAD_FAILURES)[number];

/** `cur_state_event.cause` of STORED → INTEGRITY_FAILED (§3.3, §9.5). */
export const INTEGRITY_FAILED_CAUSE = 'INTEGRITY_MISMATCH';

/** The export's manifest format (§9.6, OP-13): bumped only with a new verifier. */
export const EVIDENCE_MANIFEST_FORMAT = 'goparcel-evidence-export/1';

/**
 * `state` of the recipient page (custody spec §10.2, §10.3; P6-07): `UNAVAILABLE` for an unknown or expired link (the
 * generic answer: never "expired" vs "unknown", arch §9.3), `OTP_REQUIRED` without a recipient session on this device,
 * `READY` with one.
 */
export const RECIPIENT_VIEW_STATES = ['UNAVAILABLE', 'OTP_REQUIRED', 'READY'] as const;
export type RecipientViewState = (typeof RECIPIENT_VIEW_STATES)[number];

/**
 * The recipient session cookie (custody spec §10.2; arch §9.3 step 3): `gp_rs`, HttpOnly, Secure, SameSite=Strict, path
 * `/api/v1/recipient/{token}` (bound to one link), holding 32 random bytes in base64url; only its blind index
 * (`RECIPIENT_SESSION`) is stored.
 */
export const RECIPIENT_SESSION_COOKIE = 'gp_rs';

/** Length of a recipient report description (custody spec §10.6). */
export const RECIPIENT_REPORT_DESCRIPTION_LENGTH = { min: 10, max: 1000 } as const;

/**
 * Version of the recipient privacy notice shown above the OTP step (App Flow §7, `/legal/recipient-privacy`; custody
 * spec §10.3; PRIV-001). The notice text itself comes from the team (legal review); bump this when it changes.
 */
export const RECIPIENT_PRIVACY_NOTICE_VERSION = '2027-01-01';

/**
 * `GET /admin/deliveries?view=` (custody spec §13, App Flow §11.1; P6-09a): the delivery monitor's views. Custody
 * answers every view but `early`, which backoffice drives from its open `EARLY_DELIVERY` review items.
 */
export const DELIVERY_MONITOR_VIEWS = [
  'today',
  'overdue',
  'pending-sync',
  'claims',
  'exceptions',
  'early',
] as const;
export type DeliveryMonitorView = (typeof DELIVERY_MONITOR_VIEWS)[number];

/**
 * Flags of a delivery monitor row (custody spec §13), derived from the delivery and the latest round of each stage:
 * `EARLY` early-delivery flag; `OVERDUE` IN_TRANSIT past `expected_arrival_at` + `CFG-DELIVERY-OVERDUE-GRACE`;
 * `SYNC_OVERDUE` a live stage past `sync_due_at` unverified; `PENDING_REPORT` a stage holds a pending-sync report
 * (OP-11); `CLAIMED` a live stage has a handover claim and no verification; `LOCKED` a live stage's code entry is
 * locked out; `EXCEPTION` status EXCEPTION.
 */
export const DELIVERY_MONITOR_FLAGS = [
  'EARLY',
  'OVERDUE',
  'SYNC_OVERDUE',
  'PENDING_REPORT',
  'CLAIMED',
  'LOCKED',
  'EXCEPTION',
] as const;
export type DeliveryMonitorFlag = (typeof DELIVERY_MONITOR_FLAGS)[number];
