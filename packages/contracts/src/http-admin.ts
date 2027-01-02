// HTTP schemas of the backoffice review queues on the admin host (`admin.<domain>/api/v1/admin`; backoffice spec
// §6 … §11, P3-10a; App Flow §11.1–§11.2). Lists carry ids, codes, numbers and times only — never names, phones, PNR
// or legal names (backoffice spec §15 privacy); detail reads decrypt only what the decision needs and are logged by
// the owning module. Every decision takes a reason code (or the per-decision reason enum) and an optional note.
import { z } from 'zod';
import {
  KYC_IN_REVIEW_CAUSES,
  KYC_METHODS,
  KYC_RESUBMISSION_REASONS,
  KYC_REVIEW_REJECT_REASONS,
  KYC_STATUSES,
  LEGAL_NAME_COMPARISONS,
} from './access.js';
import {
  REVIEW_ITEM_DECISIONS,
  REVIEW_ITEM_STATUSES,
  REVIEW_ITEM_TYPES,
  REVIEW_NOTE_MAX,
  REVIEW_PAGE_SIZE_MAX,
  SEGMENT_OVERRIDE_MAX_M,
  SUPPORT_AUTHOR_TYPES,
  SUPPORT_CASE_CATEGORIES,
  SUPPORT_CASE_RAISED_BY_TYPES,
  SUPPORT_CASE_STATUSES,
} from './backoffice.js';
import { TRAVEL_MODES } from './config.js';
import {
  STOP_DISTANCE_SOURCES,
  TICKET_OCR_STATUSES,
  TICKET_REJECT_REASONS,
  TICKET_VERIFICATION_STATUSES,
  TRIP_STATUSES,
  VEHICLE_DOCUMENT_KINDS,
  VEHICLE_DOCUMENT_REJECT_REASONS,
  VEHICLE_DOCUMENT_STATUSES,
  VEHICLE_STATUSES,
} from './network.js';
import { STAFF_REASON_CODE } from './permissions.js';
import {
  DELIVERY_MONITOR_FLAGS,
  DELIVERY_MONITOR_VIEWS,
  DELIVERY_STATUSES,
  EVIDENCE_ACCESS_REASONS,
  EVIDENCE_STAGES,
  EVIDENCE_STATUSES,
  EXCEPTION_CAUSES,
  HANDOVER_CLAIM_PARTIES,
  HANDOVER_STAGES,
  VERIFIED_BY_SIDES,
} from './custody.js';
import {
  BOOKING_STATUSES,
  PENDING_REPORT_STAGES,
  PENDING_REPORT_STATUSES,
  PENDING_REPORT_TYPES,
} from './marketplace.js';
import { PAYMENT_METHODS } from './shipments.js';

const instant = z.iso.datetime({ offset: true });
const reasonCode = z
  .string()
  .regex(STAFF_REASON_CODE, { error: 'must be an UPPER_SNAKE_CASE reason code' })
  .meta({ description: 'Reason code of the decision (PRD §3.5 rule 3); a code, never free text.' });
const note = z.string().trim().min(1).max(REVIEW_NOTE_MAX).optional().meta({
  description: 'Optional staff note, stored in the audit row. Never personal data.',
});

/** Cursor pagination of every queue list (backoffice spec §11). */
export const reviewPageQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(REVIEW_PAGE_SIZE_MAX).optional(),
  })
  .strict()
  .meta({ id: 'ReviewPageQuery' });

export type ReviewPageQuery = z.infer<typeof reviewPageQuerySchema>;

/** A decision that needs only a reason code (accept fallback, close, ticket approve, KYC approve base). */
export const reviewDecisionRequestSchema = z
  .object({ reason: reasonCode, note })
  .strict()
  .meta({ id: 'ReviewDecisionRequest' });

export type ReviewDecisionRequest = z.infer<typeof reviewDecisionRequestSchema>;

// --- Route-distance queue (backoffice spec §6; App Flow §11.2) ---------------------------------------------

export const reviewItemListQuerySchema = z
  .object({
    type: z.enum(REVIEW_ITEM_TYPES).optional(),
    status: z
      .string()
      .max(60)
      .optional()
      .meta({ description: 'Comma-separated statuses; default `OPEN,IN_PROGRESS`.' }),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(REVIEW_PAGE_SIZE_MAX).optional(),
  })
  .strict()
  .meta({ id: 'ReviewItemListQuery' });

export type ReviewItemListQuery = z.infer<typeof reviewItemListQuerySchema>;

const segmentRefSchema = z
  .object({ fromSeq: z.int().nonnegative(), toSeq: z.int().positive() })
  .meta({ id: 'SegmentRef' });

export const fallbackSegmentSchema = z
  .object({
    fromSeq: z.int().nonnegative(),
    toSeq: z.int().positive(),
    fromPlaceId: z.uuid(),
    toPlaceId: z.uuid(),
    distanceM: z.int().nonnegative().meta({ description: 'The city-pair distance used, metres.' }),
  })
  .meta({ id: 'FallbackSegment' });

/** The trip facts of a route-distance item (`network.routes.listReview`). */
export const routeReviewFactsSchema = z
  .object({
    tripId: z.uuid(),
    mode: z.enum(TRAVEL_MODES),
    tripStatus: z.enum(TRIP_STATUSES),
    distanceReview: z.boolean(),
    originCityId: z.uuid().nullable(),
    destinationCityId: z.uuid().nullable(),
    stopCount: z.int().nonnegative(),
    firstDepartureAt: instant.nullable(),
    fallbackSegments: z.array(fallbackSegmentSchema),
  })
  .meta({ id: 'RouteReviewFacts' });

export const reviewItemSummarySchema = z
  .object({
    id: z.uuid(),
    type: z.enum(REVIEW_ITEM_TYPES),
    status: z.enum(REVIEW_ITEM_STATUSES),
    tripId: z.uuid().nullable(),
    slaDueAt: instant,
    overdue: z
      .boolean()
      .meta({ description: 'The SLA sweeper alerted on it (`sla_alerted_at` set).' }),
    createdAt: instant,
    facts: routeReviewFactsSchema.nullable(),
  })
  .meta({ id: 'ReviewItemSummary' });

/** `GET /api/v1/admin/review-items`: open items, overdue first, then oldest. */
export const reviewItemListSchema = z
  .object({
    items: z.array(reviewItemSummarySchema),
    nextCursor: z.string().nullable(),
    counts: z.object({ open: z.int().nonnegative(), overdue: z.int().nonnegative() }),
  })
  .meta({ id: 'ReviewItemList' });

export type ReviewItemListResponse = z.infer<typeof reviewItemListSchema>;

export const reviewItemDetailSchema = z
  .object({
    item: reviewItemSummarySchema.extend({
      decision: z.enum(REVIEW_ITEM_DECISIONS).nullable(),
      decidedByStaffId: z.uuid().nullable(),
      decidedAt: instant.nullable(),
    }),
    stateEvents: z.array(
      z.object({
        fromStatus: z.enum(REVIEW_ITEM_STATUSES).nullable(),
        toStatus: z.enum(REVIEW_ITEM_STATUSES),
        cause: z.string(),
        actorType: z.string(),
        actorId: z.uuid().nullable(),
        createdAt: instant,
      }),
    ),
    stops: z.array(
      z.object({
        seq: z.int().nonnegative(),
        placeId: z.uuid(),
        cityId: z.uuid(),
        cumDistanceM: z.int().nonnegative().nullable(),
        distanceSource: z.enum(STOP_DISTANCE_SOURCES).nullable(),
      }),
    ),
  })
  .meta({ id: 'ReviewItemDetail' });

export type ReviewItemDetailResponse = z.infer<typeof reviewItemDetailSchema>;

export const reviewItemStatusSchema = z
  .object({ status: z.enum(REVIEW_ITEM_STATUSES) })
  .meta({ id: 'ReviewItemStatus' });

export type ReviewItemStatusResponse = z.infer<typeof reviewItemStatusSchema>;

/** `POST /api/v1/admin/review-items/{id}/route-distance/override` (backoffice spec §6, network spec §7.4). */
export const segmentOverrideRequestSchema = z
  .object({
    fromSeq: z.int().nonnegative(),
    toSeq: z.int().positive(),
    distanceM: z.int().min(1).max(SEGMENT_OVERRIDE_MAX_M),
    reason: reasonCode,
    note,
  })
  .strict()
  .refine((b) => b.toSeq === b.fromSeq + 1, {
    path: ['toSeq'],
    error: 'toSeq must be fromSeq + 1',
  })
  .meta({ id: 'SegmentOverrideRequest' });

export type SegmentOverrideRequest = z.infer<typeof segmentOverrideRequestSchema>;

export const segmentOverrideSchema = z
  .object({
    status: z.enum(REVIEW_ITEM_STATUSES),
    remainingFallbackSegments: z.array(segmentRefSchema),
  })
  .meta({
    id: 'SegmentOverrideResult',
    description:
      'The item closes when no fallback segment is left; otherwise it stays open (OP-7).',
  });

export type SegmentOverrideResponse = z.infer<typeof segmentOverrideSchema>;

// --- Ticket queue (backoffice spec §7; TRIP-002) ------------------------------------------------------------

export const ticketHintsSchema = z
  .object({
    nameMatch: z.enum(LEGAL_NAME_COMPARISONS).meta({
      description: 'KYC legal-name comparison of the name read from the ticket (never the name).',
    }),
    dateMatch: z.boolean(),
    numberMatch: z.boolean().nullable().meta({ description: 'Null for a bus ticket.' }),
    routeMatch: z.boolean(),
    confident: z
      .boolean()
      .meta({ description: 'OCR confidence at or above the auto-verify level.' }),
  })
  .meta({ id: 'TicketHints' });

const ticketFacts = {
  proofId: z.uuid(),
  tripId: z.uuid(),
  mode: z.enum(TRAVEL_MODES),
  tripStatus: z.enum(TRIP_STATUSES),
  trainNumber: z.string().nullable(),
  travelDate: z.iso.date().nullable(),
  originPlaceId: z.uuid().nullable(),
  destinationPlaceId: z.uuid().nullable(),
  ocrStatus: z.enum(TICKET_OCR_STATUSES),
  hints: ticketHintsSchema.nullable().meta({ description: 'Null when OCR read nothing.' }),
  submittedAt: instant,
};

export const pendingTicketSchema = z
  .object({ ...ticketFacts, ageSeconds: z.int().nonnegative() })
  .meta({ id: 'PendingTicket' });

/** `GET /api/v1/admin/tickets`: current PENDING proofs whose OCR finished, oldest first. No PNR, no names. */
export const pendingTicketListSchema = z
  .object({
    items: z.array(pendingTicketSchema),
    nextCursor: z.string().nullable(),
    counts: z.object({ pending: z.int().nonnegative() }),
  })
  .meta({ id: 'PendingTicketList' });

export type PendingTicketListResponse = z.infer<typeof pendingTicketListSchema>;

/** `GET /api/v1/admin/tickets/{proofId}`: decrypts the PNR (one `PNR_VIEW` row per read). */
export const ticketReviewSchema = z
  .object({
    ...ticketFacts,
    travelerId: z.uuid(),
    ocr: z
      .object({
        confidence: z.number(),
        name: z.string().nullable(),
        date: z.string().nullable(),
        number: z.string().nullable(),
        origin: z.string().nullable(),
        destination: z.string().nullable(),
      })
      .nullable(),
    downloadUrl: z.string().meta({ description: 'Ticket image, valid for 5 minutes.' }),
    pnr: z.string().nullable(),
  })
  .meta({ id: 'TicketReview' });

export type TicketReviewResponse = z.infer<typeof ticketReviewSchema>;

/** `POST …/tickets/{proofId}/reject` and `/request-reupload`: the reason is a ticket reject reason. */
export const ticketRejectRequestSchema = z
  .object({ reason: z.enum(TICKET_REJECT_REASONS), note })
  .strict()
  .meta({ id: 'TicketRejectRequest' });

export type TicketRejectRequest = z.infer<typeof ticketRejectRequestSchema>;

export const ticketDecisionSchema = z
  .object({
    proofStatus: z.enum(TICKET_VERIFICATION_STATUSES),
    tripStatus: z.enum(TRIP_STATUSES),
  })
  .meta({ id: 'TicketDecisionResult' });

export type TicketDecisionResponse = z.infer<typeof ticketDecisionSchema>;

// --- KYC review queue (backoffice spec §8; KYC-002) ---------------------------------------------------------

export const kycReviewSummarySchema = z
  .object({
    kycRecordId: z.uuid(),
    userId: z.uuid(),
    cause: z.enum(KYC_IN_REVIEW_CAUSES),
    method: z.enum(KYC_METHODS).nullable(),
    faceScoreBp: z.int().min(0).max(10_000).nullable(),
    docType: z.string().nullable(),
    docLast4: z.string().nullable(),
    duplicateMatches: z.int().nonnegative(),
    inReviewSince: instant,
    slaDueAt: instant.meta({ description: '`inReviewSince + CFG-KYC-REVIEW-SLA`.' }),
    overdue: z.boolean(),
  })
  .meta({ id: 'KycReviewSummary' });

/** `GET /api/v1/admin/kyc/reviews`: IN_REVIEW records, oldest first. No names. */
export const kycReviewListSchema = z
  .object({
    items: z.array(kycReviewSummarySchema),
    nextCursor: z.string().nullable(),
    counts: z.object({ inReview: z.int().nonnegative(), overdue: z.int().nonnegative() }),
  })
  .meta({ id: 'KycReviewList' });

export type KycReviewListResponse = z.infer<typeof kycReviewListSchema>;

/** `GET /api/v1/admin/kyc/reviews/{kycRecordId}`: reveals legal name and birth date (logged `STAFF_REVEAL`). */
export const kycReviewDetailSchema = kycReviewSummarySchema
  .extend({
    status: z.enum(KYC_STATUSES),
    legalName: z.string().nullable(),
    dob: z.iso.date().nullable(),
    provider: z.string().nullable(),
    retriesUsed: z.int().nonnegative(),
    retriesLeft: z.int().nonnegative(),
    attempts: z.array(
      z.object({
        attemptId: z.uuid(),
        status: z.string(),
        faceScoreBp: z.int().min(0).max(10_000).nullable(),
        failureReason: z.string().nullable(),
        createdAt: instant,
        completedAt: instant.nullable(),
      }),
    ),
    duplicates: z.array(
      z.object({
        kycRecordId: z.uuid(),
        signalType: z.string(),
        status: z.enum(KYC_STATUSES),
        docLast4: z.string().nullable(),
        createdAt: instant,
      }),
    ),
    documentImages: z.array(z.object({ label: z.string(), url: z.string() })).meta({
      description: 'Short-lived URLs where the provider returns images; empty with the stub.',
    }),
  })
  .meta({ id: 'KycReviewDetail' });

export type KycReviewDetailResponse = z.infer<typeof kycReviewDetailSchema>;

/** `POST …/kyc/reviews/{id}/approve`: `legalName` and `dob` are required when the record has none. */
export const kycApproveRequestSchema = z
  .object({
    reason: reasonCode,
    legalName: z.string().trim().min(2).max(100).optional(),
    dob: z.iso.date().optional(),
    note,
  })
  .strict()
  .meta({ id: 'KycApproveRequest' });

export type KycApproveRequest = z.infer<typeof kycApproveRequestSchema>;

export const kycRejectRequestSchema = z
  .object({ reason: z.enum(KYC_REVIEW_REJECT_REASONS), note })
  .strict()
  .meta({ id: 'KycRejectRequest' });

export type KycRejectRequest = z.infer<typeof kycRejectRequestSchema>;

export const kycResubmissionRequestSchema = z
  .object({ reason: z.enum(KYC_RESUBMISSION_REASONS), note })
  .strict()
  .meta({ id: 'KycResubmissionRequest' });

export type KycResubmissionRequest = z.infer<typeof kycResubmissionRequestSchema>;

export const kycReviewDecisionSchema = z
  .object({ status: z.enum(KYC_STATUSES), retriesLeft: z.int().nonnegative() })
  .meta({ id: 'KycReviewDecisionResult' });

export type KycReviewDecisionResponse = z.infer<typeof kycReviewDecisionSchema>;

// --- Vehicle-document queue (backoffice spec §9; network OP-14) ---------------------------------------------

export const pendingVehicleDocumentSchema = z
  .object({
    documentId: z.uuid(),
    vehicleId: z.uuid(),
    ownerId: z.uuid(),
    kind: z.enum(VEHICLE_DOCUMENT_KINDS),
    submittedAt: instant,
  })
  .meta({ id: 'PendingVehicleDocument' });

export const pendingVehicleDocumentListSchema = z
  .object({ items: z.array(pendingVehicleDocumentSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'PendingVehicleDocumentList' });

export type PendingVehicleDocumentListResponse = z.infer<typeof pendingVehicleDocumentListSchema>;

/** `GET /api/v1/admin/vehicle-documents/{id}`: decrypted number and name; audited by network. */
export const vehicleDocumentReviewSchema = z
  .object({
    documentId: z.uuid(),
    vehicleId: z.uuid(),
    ownerId: z.uuid(),
    kind: z.enum(VEHICLE_DOCUMENT_KINDS),
    status: z.enum(VEHICLE_DOCUMENT_STATUSES),
    expiresOn: z.iso.date().nullable(),
    vehicleStatus: z.enum(VEHICLE_STATUSES),
    makeModel: z.string(),
    colour: z.string(),
    registration: z.string(),
    number: z.string().nullable(),
    nameOnDocument: z.string().nullable(),
    nameComparison: z.enum(LEGAL_NAME_COMPARISONS).nullable(),
    downloadUrl: z.string(),
  })
  .meta({ id: 'VehicleDocumentReview' });

export type VehicleDocumentReviewResponse = z.infer<typeof vehicleDocumentReviewSchema>;

export const vehicleDocumentApproveRequestSchema = z
  .object({ reason: reasonCode, nameMatchConfirmed: z.boolean().optional(), note })
  .strict()
  .meta({ id: 'VehicleDocumentApproveRequest' });

export type VehicleDocumentApproveRequest = z.infer<typeof vehicleDocumentApproveRequestSchema>;

export const vehicleDocumentRejectRequestSchema = z
  .object({ reason: z.enum(VEHICLE_DOCUMENT_REJECT_REASONS), note })
  .strict()
  .meta({ id: 'VehicleDocumentRejectRequest' });

export type VehicleDocumentRejectRequest = z.infer<typeof vehicleDocumentRejectRequestSchema>;

export const vehicleDocumentDecisionSchema = z
  .object({
    documentStatus: z.enum(VEHICLE_DOCUMENT_STATUSES),
    vehicleStatus: z.enum(VEHICLE_STATUSES),
  })
  .meta({ id: 'VehicleDocumentDecisionResult' });

export type VehicleDocumentDecisionResponse = z.infer<typeof vehicleDocumentDecisionSchema>;

export type ReviewItemSummary = z.infer<typeof reviewItemSummarySchema>;
export type PendingTicketSummary = z.infer<typeof pendingTicketSchema>;
export type KycReviewSummary = z.infer<typeof kycReviewSummarySchema>;

// --- Evidence (custody spec §9.4, §9.6, OP-13, OP-36; P6-06; HAND-007, BR-15) ---------------------------------

/** Why staff reach evidence (`cur_evidence_access.reason_code`); `EXPORT` is written by the export itself. */
const evidenceReason = z
  .enum(EVIDENCE_ACCESS_REASONS)
  .exclude(['EXPORT'])
  .meta({ description: 'Why the photo is viewed (BR-15); logged with every view.' });

/** `POST /admin/deliveries/{id}/evidence/{eid}/view` (support, ops, senior admin; reason required). */
export const evidenceViewRequestSchema = z
  .object({ reasonCode: evidenceReason, note })
  .strict()
  .meta({ id: 'EvidenceViewRequest' });

export type EvidenceViewRequest = z.infer<typeof evidenceViewRequestSchema>;

export const evidenceViewSchema = z
  .object({
    evidenceId: z.uuid(),
    deliveryId: z.uuid(),
    stage: z.enum(EVIDENCE_STAGES),
    status: z.enum(EVIDENCE_STATUSES),
    capturedAt: z.iso.datetime().nullable(),
    uploadedAt: z.iso.datetime().nullable(),
    integrityFailed: z.boolean(),
    /** Signed URL of at most 5 minutes (the replica when the primary failed its integrity check). */
    url: z.string(),
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'EvidenceView' });

export type EvidenceViewResponse = z.infer<typeof evidenceViewSchema>;

/** `POST /admin/deliveries/{id}/evidence-export` (ops, senior admin; reason required; OP-13). */
export const evidenceExportRequestSchema = z
  .object({ reasonCode: evidenceReason, note })
  .strict()
  .meta({ id: 'EvidenceExportRequest' });

export type EvidenceExportRequest = z.infer<typeof evidenceExportRequestSchema>;

export const evidenceExportSchema = z
  .object({
    exportId: z.uuid(),
    /** Signed URL of the ZIP, at most 5 minutes. */
    downloadUrl: z.string(),
    expiresAt: z.iso.datetime(),
    /** Photos in the export. */
    fileCount: z.int().nonnegative(),
    /** SHA-256 of `manifest.json` (hex), also in the audit entry: names exactly what was handed over. */
    manifestSha256: z.string(),
    /** Key id of the signing key; its public key is in `PUBLIC_KEY.txt`. */
    keyId: z.string(),
  })
  .meta({ id: 'EvidenceExport' });

export type EvidenceExportResponse = z.infer<typeof evidenceExportSchema>;

/**
 * `GET /admin/support-cases` (custody spec §11.3, OP-29; backoffice spec §2.4; P6-07): support cases filtered by
 * delivery, user and status (one status or a comma list; default every status), newest first. S, O, SA
 * (`SUPPORT_CASE_VIEW`). The list carries ids, codes and times only; message text only in the audited detail.
 */
export const supportCaseListQuerySchema = z
  .object({
    deliveryId: z.uuid().optional(),
    userId: z.uuid().optional(),
    status: z
      .string()
      .max(80)
      .optional()
      .meta({ description: 'Comma-separated statuses; default every status.' }),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(REVIEW_PAGE_SIZE_MAX).optional(),
  })
  .strict()
  .meta({ id: 'SupportCaseListQuery' });

export type SupportCaseListQuery = z.infer<typeof supportCaseListQuerySchema>;

export const supportCaseSummarySchema = z
  .object({
    id: z.uuid(),
    createdAt: z.iso.datetime(),
    raisedByType: z.enum(SUPPORT_CASE_RAISED_BY_TYPES),
    userId: z.uuid().nullable(),
    deliveryId: z.uuid().nullable(),
    bookingId: z.uuid().nullable(),
    tripId: z.uuid().nullable(),
    category: z.enum(SUPPORT_CASE_CATEGORIES),
    status: z.enum(SUPPORT_CASE_STATUSES),
    assignedStaffId: z.uuid().nullable(),
    resolvedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'SupportCaseSummary' });

export type SupportCaseSummary = z.infer<typeof supportCaseSummarySchema>;

export const supportCaseListSchema = z
  .object({
    items: z.array(supportCaseSummarySchema),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'SupportCaseList' });

export type SupportCaseListResponse = z.infer<typeof supportCaseListSchema>;

/** `GET /admin/support-cases/{id}`: the case with its messages decrypted for staff; each read is audited. */
export const supportCaseDetailSchema = supportCaseSummarySchema
  .extend({
    messages: z.array(
      z.object({
        id: z.uuid(),
        createdAt: z.iso.datetime(),
        authorType: z.enum(SUPPORT_AUTHOR_TYPES),
        authorId: z.uuid().nullable(),
        body: z.string(),
      }),
    ),
    history: z.array(
      z.object({
        fromStatus: z.enum(SUPPORT_CASE_STATUSES).nullable(),
        toStatus: z.enum(SUPPORT_CASE_STATUSES),
        cause: z.string(),
        actorType: z.string(),
        at: z.iso.datetime(),
      }),
    ),
  })
  .meta({ id: 'SupportCaseDetail' });

export type SupportCaseDetailResponse = z.infer<typeof supportCaseDetailSchema>;

// --- Delivery monitor (custody spec §13, App Flow §11.1, OP-33; P6-09a) -----------------------------------------

/** `GET /admin/deliveries?view=&cursor=&limit=` (`DELIVERY_VIEW`: S, O, F, SA). */
export const deliveryMonitorQuerySchema = z
  .object({
    view: z.enum(DELIVERY_MONITOR_VIEWS),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(REVIEW_PAGE_SIZE_MAX).optional(),
  })
  .strict()
  .meta({ id: 'DeliveryMonitorQuery' });

export type DeliveryMonitorQuery = z.infer<typeof deliveryMonitorQuerySchema>;

const monitorStageSchema = z
  .object({
    stage: z.enum(HANDOVER_STAGES),
    round: z.int(),
    windowStartsAt: z.iso.datetime(),
    seatRevealAt: z.iso.datetime(),
    seatRevealedAt: z.iso.datetime().nullable(),
    syncDueAt: z.iso.datetime(),
    syncAlertedAt: z.iso.datetime().nullable(),
    approach30At: z.iso.datetime().nullable(),
    arrivedAt: z.iso.datetime().nullable(),
    verifiedAt: z.iso.datetime().nullable(),
    verifiedBySide: z.enum(VERIFIED_BY_SIDES).nullable(),
    claimedAt: z.iso.datetime().nullable(),
    attempts: z.int(),
    lockedAt: z.iso.datetime().nullable(),
    regeneratedCount: z.int(),
    reportPendingAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'DeliveryMonitorStage' });

const monitorPendingReportSchema = z
  .object({
    id: z.uuid(),
    stage: z.enum(PENDING_REPORT_STAGES),
    type: z.enum(PENDING_REPORT_TYPES),
    status: z.enum(PENDING_REPORT_STATUSES),
    reporterActorType: z.string(),
    reportedAt: z.iso.datetime(),
    applyAt: z.iso.datetime(),
    /** Still PENDING after its deadline: the P6 stub keeps it for the hourly re-check (custody spec §7.3). */
    deferred: z.boolean(),
  })
  .meta({ id: 'DeliveryMonitorPendingReport' });

/**
 * One monitor row: ids, statuses, times, flags and counts — never a name, phone, code or PNR (custody spec §13).
 * `shortCode`, `paymentMethod`, `bookingStatus` come from marketplace; `tripMode` from network.
 */
export const deliveryMonitorRowSchema = z
  .object({
    deliveryId: z.uuid(),
    bookingId: z.uuid(),
    shortCode: z.string().nullable(),
    bookingStatus: z.enum(BOOKING_STATUSES).nullable(),
    paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
    tripId: z.uuid(),
    tripMode: z.enum(TRAVEL_MODES).nullable(),
    status: z.enum(DELIVERY_STATUSES),
    exceptionCause: z.enum(EXCEPTION_CAUSES).nullable(),
    expectedArrivalAt: z.iso.datetime(),
    overdueAlertedAt: z.iso.datetime().nullable(),
    terminalAt: z.iso.datetime().nullable(),
    flags: z.array(z.enum(DELIVERY_MONITOR_FLAGS)),
    stages: z.array(monitorStageSchema),
    pendingReports: z.array(monitorPendingReportSchema),
    openReviewItems: z.array(
      z.object({
        id: z.uuid(),
        type: z.enum(REVIEW_ITEM_TYPES),
        status: z.enum(REVIEW_ITEM_STATUSES),
      }),
    ),
    supportCases: z.object({ open: z.int(), total: z.int() }),
  })
  .meta({ id: 'DeliveryMonitorRow' });

export type DeliveryMonitorRow = z.infer<typeof deliveryMonitorRowSchema>;

export const deliveryMonitorListSchema = z
  .object({
    view: z.enum(DELIVERY_MONITOR_VIEWS),
    /** Server time of the read (the views are relative to it: today in IST, overdue, past the sync deadline). */
    asOf: z.iso.datetime(),
    items: z.array(deliveryMonitorRowSchema),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'DeliveryMonitorList' });

export type DeliveryMonitorListResponse = z.infer<typeof deliveryMonitorListSchema>;

/**
 * `GET /admin/deliveries/{id}`: the row, the timeline (every stage round, claims, state and custody events, evidence
 * metadata, report ids, every pending-sync report), review items and support cases; the read is audited
 * (`DELIVERY_VIEW`). Evidence photos only through `POST …/evidence/{eid}/view` with a reason (§9.4); report and
 * support-case text only on the support case (`SUPPORT_CASE_VIEW`).
 */
export const deliveryMonitorDetailSchema = z
  .object({
    delivery: deliveryMonitorRowSchema,
    rounds: z.array(monitorStageSchema),
    claims: z.array(
      z.object({
        id: z.uuid(),
        stage: z.enum(HANDOVER_STAGES),
        round: z.int(),
        party: z.enum(HANDOVER_CLAIM_PARTIES),
        claimedAt: z.iso.datetime().nullable(),
        receivedAt: z.iso.datetime(),
      }),
    ),
    stateEvents: z.array(
      z.object({
        at: z.iso.datetime(),
        fromStatus: z.string().nullable(),
        toStatus: z.string(),
        cause: z.string(),
        actorType: z.string(),
      }),
    ),
    custodyEvents: z.array(
      z.object({
        at: z.iso.datetime(),
        type: z.string(),
        actorType: z.string(),
        verifiedAt: z.iso.datetime().nullable(),
        claimedAt: z.iso.datetime().nullable(),
        flags: z.array(z.string()),
      }),
    ),
    evidence: z.array(
      z.object({
        id: z.uuid(),
        stage: z.enum(EVIDENCE_STAGES),
        status: z.enum(EVIDENCE_STATUSES),
        uploadedByActorType: z.string(),
        capturedAt: z.iso.datetime().nullable(),
        uploadedAt: z.iso.datetime().nullable(),
        dueAt: z.iso.datetime().nullable(),
        flaggedAt: z.iso.datetime().nullable(),
        sizeBytes: z.int().nullable(),
        legalHold: z.boolean(),
      }),
    ),
    reports: z.array(
      z.object({
        id: z.uuid(),
        kind: z.enum(['EXCEPTION', 'RECIPIENT']),
        type: z.string(),
        createdAt: z.iso.datetime(),
      }),
    ),
    pendingReports: z.array(monitorPendingReportSchema),
    reviewItems: z.array(
      z.object({
        id: z.uuid(),
        type: z.enum(REVIEW_ITEM_TYPES),
        status: z.enum(REVIEW_ITEM_STATUSES),
        slaDueAt: z.iso.datetime(),
        createdAt: z.iso.datetime(),
      }),
    ),
    supportCases: z.array(supportCaseSummarySchema),
  })
  .meta({ id: 'DeliveryMonitorDetail' });

export type DeliveryMonitorDetailResponse = z.infer<typeof deliveryMonitorDetailSchema>;
