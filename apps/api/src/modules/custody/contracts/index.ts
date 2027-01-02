// Contracts `custody` offers to other modules (custody spec §19.1; architecture §6.2). The only file of this module
// another module may import. Commands join the caller's transaction (`db.tx` joins). P4-04 created the skeleton with
// stubs; P6-02 completes `createDelivery` and `tripDeliveriesTerminal` (custody spec §4.1, §4.6, §19.3) and adds the
// reads `byBooking` / `get` and the recipient-link read for comms (§4.5). P6-03 adds the handover commands
// (`CustodyHandover`, §5.4, §6) and the exception-report read (`CustodyReports`, OP-18). P6-07 adds recipient access
// (`RecipientAccess`, `RecipientSessionGuard`, §10.1) and the recipient-report read (`CustodyReports.get`, OP-7).
import type {
  Actor,
  EvidenceAccessReason,
  EvidenceStage,
  EvidenceStatus,
  HandoverStage,
  PaymentMethod,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Deliveries, type DeliveryView } from '../application/deliveries.js';
import {
  type ClaimInput,
  type ClaimResult,
  OfflineHandovers,
  type StageStatus,
} from '../application/offline.js';
import { Approaches } from '../application/reveal-alerts.js';
import {
  type CustodyMonitorView,
  DeliveryMonitor,
  type MonitorDelivery,
  type MonitorDetail,
  type MonitorPage,
} from '../application/monitor.js';
import {
  RecipientReports,
  type RecipientReportView,
  type RecipientSession,
  RecipientSessions,
} from '../application/recipient-access.js';
import { Evidence, type EvidencePhoto } from '../application/evidence.js';
import { EvidenceExport, type ExportResult } from '../application/evidence-export.js';
import {
  type ExceptionInput,
  type ExceptionReportView,
  type HandoverLock,
  Handovers,
  type MarkInput,
  type VerifyCodeInput,
  type VerifyCodeResult,
} from '../application/handover.js';

export type { DeliveryView } from '../application/deliveries.js';

/** What `createDelivery` needs from a CONFIRMED booking (ids and non-personal facts; custody spec §4.1, OP-1). */
export interface DeliveryRequest {
  readonly bookingId: string;
  readonly shipmentId: string;
  readonly tripId: string;
  readonly senderId: string;
  readonly travelerId: string;
  readonly pickupStopId: string;
  readonly deliveryStopId: string;
  readonly paymentMethod: PaymentMethod;
}

/** `custody.deliveries.*` (custody spec §19.1; marketplace spec §18.3). */
@Injectable()
export class CustodyDeliveries {
  constructor(private readonly deliveries: Deliveries) {}

  /**
   * `custody.createDelivery(booking)` (custody spec §4.1): the delivery PENDING_PICKUP, the PICKUP and DELIVERY stage
   * rounds with their times, two codes per round and the recipient token, on the caller's transaction (cash accept,
   * capture, backfill; the caller holds shipment → booking → trip share). Idempotent per booking; returns the delivery
   * id, which the caller writes to `bkg_booking.delivery_id` in the same transaction.
   */
  createDelivery(booking: DeliveryRequest): Promise<{ deliveryId: string }> {
    return this.deliveries.create(booking);
  }

  /**
   * `custody.tripDeliveriesTerminal(tripId, liveBookingIds)` (custody spec §4.6, OP-26): true when every listed booking
   * (the trip's AAP, CONFIRMED and IN_FULFILMENT bookings) has a delivery in DELIVERED, RETURNED, LOST, ABANDONED or
   * CANCELLED; a booking without a delivery or with a live one → false. Read by `marketplace.sweep-trip-progress`.
   */
  tripDeliveriesTerminal(tripId: string, liveBookingIds: readonly string[]): Promise<boolean> {
    return this.deliveries.tripDeliveriesTerminal(tripId, liveBookingIds);
  }

  /** The delivery of a booking (status, parties, stops, stage rounds, flags), or null. */
  byBooking(bookingId: string): Promise<DeliveryView | null> {
    return this.deliveries.byBooking(bookingId);
  }

  /** One delivery, or null. */
  get(deliveryId: string): Promise<DeliveryView | null> {
    return this.deliveries.get(deliveryId);
  }
}

/** `custody.getRecipientLink` (custody spec §4.5, §19.1): read by comms when it sends a recipient message. */
@Injectable()
export class CustodyRecipient {
  constructor(private readonly deliveries: Deliveries) {}

  /**
   * The recipient token of the delivery, logged in `cur_sensitive_access` (`RECIPIENT_LINK_READ`, viewer SYSTEM,
   * `purpose`, e.g. `notification:<id>`) on the caller's transaction. Null for an unknown delivery or an expired link.
   * The token goes only into the message's URL button (`r/<token>`); never into logs, rows or events.
   */
  getRecipientLink(deliveryId: string, purpose: string): Promise<{ token: string } | null> {
    return this.deliveries.getRecipientLink(deliveryId, purpose);
  }
}

export type { ClaimInput, ClaimResult, StageStatus } from '../application/offline.js';

export type {
  ExceptionInput,
  ExceptionReportView,
  HandoverLock,
  MarkInput,
  VerifyCodeInput,
  VerifyCodeResult,
} from '../application/handover.js';

/**
 * `custody.handover.*` (custody spec §5.4, §6, §19.1; P6-03): what the marketplace handover use cases call, each on the
 * caller's transaction and in the arch §7.2 order (the caller has locked users, shipment, booking and trip first).
 */
@Injectable()
export class CustodyHandover {
  constructor(
    private readonly handovers: Handovers,
    private readonly offline: OfflineHandovers,
    private readonly approaches: Approaches,
  ) {}

  /**
   * §8.1 seat gate (P6-05): the trip's coach, seat and seat position for `viewer` (already authorised by the caller as
   * the stage's counterparty) through `trips.revealSeat` — logged `SEAT_REVEAL` — only after the stage's
   * `seat_revealed_at`; null before (nothing decrypted or logged) and for an unknown delivery. For the delivery view
   * (`GET /deliveries/{id}`) and the recipient page (P6-07).
   */
  seatFor(
    deliveryId: string,
    stage: HandoverStage,
    viewer: Actor,
  ): Promise<{ coach: string | null; seat: string | null; seatPosition: string | null } | null> {
    return this.approaches.seatFor(deliveryId, stage, viewer);
  }

  /** Delivery (8) → the stage's latest round (9) → its codes (9.1), re-read under the locks. */
  lockForHandover(deliveryId: string, stage: HandoverStage): Promise<HandoverLock> {
    return this.handovers.lockForHandover(deliveryId, stage);
  }

  /**
   * §5.4: `ALREADY_VERIFIED` (the caller returns the original success, nothing else changes) or `VERIFIED` (the
   * round is verified; the caller runs the transitions and money). Errors: `CODE_INVALID` (`attemptsLeft`; counted
   * after the 4xx rollback), `CODE_LOCKED` (`regenerationsLeft`), `STATE_CONFLICT` (`currentStatus`).
   */
  verifyCode(input: VerifyCodeInput): Promise<VerifyCodeResult> {
    return this.handovers.verifyCode(input);
  }

  /** PENDING_PICKUP → IN_TRANSIT (§6.2 step 5). */
  markPickedUp(input: MarkInput): Promise<void> {
    return this.handovers.markPickedUp(input);
  }

  /** IN_TRANSIT → DELIVERED (§6.3 step 4); the early-delivery check of step 6 (flag + event), returned to the caller. */
  markDelivered(input: MarkInput): Promise<{ early: boolean }> {
    return this.handovers.markDelivered(input);
  }

  /** RETURN_IN_TRANSIT → RETURNED (§6.4). */
  markReturned(input: MarkInput): Promise<void> {
    return this.handovers.markReturned(input);
  }

  /** IN_TRANSIT → EXCEPTION with the encrypted report (§6.5, OP-18); locks the delivery (8). */
  openException(input: ExceptionInput): Promise<{ reportId: string }> {
    return this.handovers.openException(input);
  }

  /**
   * §7.1, §7.3 (P6-04): the delivery (8) and the stage's latest round (9) under their locks — window, sync deadline,
   * verification, lockout and `report_pending_at`. Unknown delivery → `NOT_FOUND`.
   */
  stageStatus(deliveryId: string, stage: HandoverStage): Promise<StageStatus> {
    return this.offline.stageStatus(deliveryId, stage);
  }

  /** OP-11: the round holds a pending-sync report (`report_pending_at`, kept at the first); after `stageStatus`. */
  noteStageReport(deliveryId: string, stage: HandoverStage, at: Date): Promise<void> {
    return this.offline.noteStageReport(deliveryId, stage, at);
  }

  /** OP-11: the stage's last pending report was resolved; after `stageStatus`. */
  clearStageReport(deliveryId: string, stage: HandoverStage): Promise<void> {
    return this.offline.clearStageReport(deliveryId, stage);
  }

  /**
   * §7.2 (P6-04): a handover claim by `party` (the caller decided who it is: the custody route for sender and
   * traveler, the recipient route with the recipient session in P6-07). Not custody: no transition, no money.
   */
  claim(input: ClaimInput): Promise<ClaimResult> {
    return this.offline.claim(input);
  }
}

/** `custody.reports.*` (custody spec §19.1): reports read by backoffice (support cases, P6-07) and trust (P8). */
@Injectable()
export class CustodyReports {
  constructor(
    private readonly handovers: Handovers,
    private readonly recipientReports: RecipientReports,
  ) {}

  /** The recipient's report with its description decrypted (OP-7), or null. */
  get(reportId: string): Promise<RecipientReportView | null> {
    return this.recipientReports.get(reportId);
  }

  /** The traveler's exception report with its description decrypted (OP-18), or null. */
  getException(reportId: string): Promise<ExceptionReportView | null> {
    return this.handovers.getException(reportId);
  }
}

export type { EvidencePhoto } from '../application/evidence.js';
export type { ExportResult } from '../application/evidence-export.js';

/**
 * `custody.evidence.*` (custody spec §9.4, §9.6, §19.1; P6-06): the staff evidence commands behind the backoffice admin
 * routes (the route checks the staff command and writes the audit entry), and the recipient's delivery photo (P6-07).
 */
@Injectable()
export class CustodyEvidence {
  constructor(private readonly evidence: Evidence) {}

  /**
   * §9.4 `viewForStaff`: one `cur_evidence_access` row (reason, note) on the caller's transaction and a signed URL of
   * ≤ 5 minutes (the replica for an INTEGRITY_FAILED photo). `NOT_FOUND`, `STATE_CONFLICT` (no photo yet).
   */
  viewForStaff(
    deliveryId: string,
    evidenceId: string,
    staff: Actor,
    reasonCode: EvidenceAccessReason,
    note: string | null,
  ): Promise<EvidencePhoto> {
    return this.evidence.viewForStaff(deliveryId, evidenceId, staff, reasonCode, note);
  }

  /** §9.4 recipient row: the latest stored DELIVERY photo with a signed URL, or null (for the P6-07 recipient page). */
  recipientDeliveryPhoto(deliveryId: string): Promise<{ url: string; expiresAt: Date } | null> {
    return this.evidence.recipientDeliveryPhoto(deliveryId);
  }
}

/**
 * `custody.exportEvidence` (custody spec §9.6, OP-13; HTTP process only: it holds the export signing key). Builds,
 * signs and stores the ZIP, then writes the access rows and calls `record(result)` — the caller's audit entry — in one
 * transaction. `NOT_FOUND`, `STATE_CONFLICT` (`NO_EVIDENCE`, `INTEGRITY_FAILED`).
 */
@Injectable()
export class CustodyEvidenceExport {
  constructor(private readonly exporter: EvidenceExport) {}

  exportEvidence(
    deliveryId: string,
    staff: Actor,
    reasonCode: EvidenceAccessReason,
    record: (result: ExportResult) => Promise<void>,
  ): Promise<ExportResult> {
    return this.exporter.export({ deliveryId, staff, reasonCode }, record);
  }
}

export type { RecipientReportView, RecipientSession } from '../application/recipient-access.js';
export { recipientActor } from '../application/recipient-access.js';
export { RecipientSessionGuard, recipientSessionOf } from '../http/recipient.controller.js';

/**
 * `RecipientAccess.resolve(token, sessionCookie)` (custody spec §10.1, §19.1; P6-07): the guard contract of the
 * marketplace recipient routes (`GET /recipient/{token}`, `POST /recipient/{token}/deliver`). The session only when the
 * link is live and the cookie names a live session of that link's delivery; null otherwise (HAND-006 AC 1).
 */
@Injectable()
export class RecipientAccess {
  constructor(private readonly sessions: RecipientSessions) {}

  resolve(token: string, sessionCookie: string | undefined): Promise<RecipientSession | null> {
    return this.sessions.resolve(token, sessionCookie);
  }
}
export { cookieOf as recipientSessionCookie } from '../application/recipient-access.js';

export type {
  CustodyMonitorView,
  MonitorDelivery,
  MonitorDetail,
  MonitorPage,
  MonitorStage,
} from '../application/monitor.js';

/**
 * `custody.monitor.*` (custody spec §13, §19.1; P6-09a): the delivery monitor reads behind backoffice's
 * `GET /admin/deliveries` (the route checks `DELIVERY_VIEW` and audits the detail). Ids, statuses, times, counts and
 * flags only; keyset pages oldest first.
 */
@Injectable()
export class CustodyMonitor {
  constructor(private readonly monitor: DeliveryMonitor) {}

  /** One page of a view (`today`, `overdue`, `pending-sync`, `claims`, `exceptions`); `VALIDATION_FAILED` cursor. */
  list(view: CustodyMonitorView, cursor: string | undefined, limit: number): Promise<MonitorPage> {
    return this.monitor.list(view, cursor, limit);
  }

  /** The rows of the listed deliveries in the given order (backoffice's `early` view); unknown ids left out. */
  summaries(deliveryIds: readonly string[]): Promise<MonitorDelivery[]> {
    return this.monitor.summaries(deliveryIds);
  }

  /** The row and its custody timeline, or null for an unknown delivery. */
  detail(deliveryId: string): Promise<MonitorDetail | null> {
    return this.monitor.detail(deliveryId);
  }

  /**
   * Evidence counts by stage and status (the evidence summary of the party view `GET /deliveries/{id}`, marketplace;
   * P6-09a). The party view also reads its stage times through `summaries([deliveryId])`.
   */
  evidenceCounts(
    deliveryId: string,
  ): Promise<{ stage: EvidenceStage; status: EvidenceStatus; count: number }[]> {
    return this.monitor.evidenceCounts(deliveryId);
  }
}
