// Pending-sync reports (custody spec §7.1, §7.3, OP-10, OP-11; arch §8.9; PD-27; HAND-004 AC 6, HAND-008/009,
// BOOK-005/006; P6-04). Between a stage's `window_starts_at` and `sync_due_at` a report that would end or change the
// booking because of that handover is held in `bkg_pending_report` and answered `202 PENDING_SYNC`; the other phone
// may still sync a verification made offline. `marketplace.sweep-pending-reports` looks at each report at its
// `apply_at` (= the stage's sync deadline):
//   - stage verified → SUPERSEDED, both parties told (PRD HAND-004 "report discarded");
//   - stage not verified → P6 stub (Plan "Stub →"): stays PENDING, re-checked hourly; P7-02/P7-03 apply it (APPLIED).
// OP-10 (P6): before the window the no-show / missed routes answer `STATE_CONFLICT NOT_YET` and a CONFIRMED cancel
// `CANCEL_NOT_ALLOWED`; at or after the deadline every report answers `CANCEL_NOT_ALLOWED` (the immediate flows are
// P7-02/P7-03). A repeat of a held report (new key, other phone of the same party) returns the same report, no event.
// Locks (arch §7.2): shipment (3) → booking (4) → pending report (5; the sweep) → delivery (8) → stage (9, custody).
import {
  type Actor,
  type BookingStatus,
  type BookingViewerRole,
  type HandoverStage,
  PENDING_REPORT_RECHECK_MS,
  type PendingReportType,
  type PendingSync,
  STAGE_LIVE_STATUS,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Idempotency } from '../../../../platform/idempotency/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Sweep, type SweeperSpec } from '../../../../platform/sweep/index.js';
import { CustodyDeliveries, CustodyHandover } from '../../../custody/contracts/index.js';
import type { BookingRow } from '../infrastructure/booking.sql.js';
import {
  duePendingReportIds,
  insertPendingReport,
  pendingCountOnStage,
  pendingReportById,
  pendingReportOf,
  type PendingReportRow,
  rebasePendingReport,
  supersedePendingReport,
} from '../infrastructure/pending-report.sql.js';
import { BookingRecords } from './booking-records.js';

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The delivery routes (custody spec §7.1): who may report, the stage and the booking status it belongs to. */
const DELIVERY_REPORTS = {
  TRAVELER_NO_SHOW: { reporter: 'SENDER', stage: 'PICKUP', bookingStatus: 'CONFIRMED' },
  SENDER_NO_SHOW: { reporter: 'TRAVELER', stage: 'PICKUP', bookingStatus: 'CONFIRMED' },
  RECIPIENT_MISSED: { reporter: 'TRAVELER', stage: 'DELIVERY', bookingStatus: 'IN_FULFILMENT' },
} as const satisfies Record<
  string,
  { reporter: BookingViewerRole; stage: HandoverStage; bookingStatus: BookingStatus }
>;
export type DeliveryReportType = keyof typeof DELIVERY_REPORTS;

/** What the sweep did with one due report. */
export type SettleOutcome = 'SUPERSEDED' | 'DEFERRED' | 'REBASED' | 'NONE';

@Injectable()
export class PendingReports {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly metrics: Metrics,
    private readonly records: BookingRecords,
    private readonly deliveries: CustodyDeliveries,
    private readonly custody: CustodyHandover,
  ) {}

  /**
   * `POST /deliveries/{id}/traveler-no-show | sender-no-show | recipient-missed` (§7.1). Not the reporting party of
   * the delivery → `NOT_FOUND`; booking not in the stage's status → `STATE_CONFLICT` (`currentStatus`).
   */
  async reportForDelivery(
    userId: string,
    deliveryId: string,
    type: DeliveryReportType,
  ): Promise<PendingSync> {
    const rule = DELIVERY_REPORTS[type];
    return this.db.tx(async () => {
      const delivery = await this.deliveries.get(deliveryId);
      if (delivery === null) throw new DomainError('NOT_FOUND');
      const reporterId = rule.reporter === 'SENDER' ? delivery.senderId : delivery.travelerId;
      if (!same(reporterId, userId)) throw new DomainError('NOT_FOUND');
      const unlocked = await this.records.row(delivery.bookingId);
      await this.db.lockSet([
        { table: 'shp_shipment', keys: [unlocked.shipment_id] },
        { table: 'bkg_booking', keys: [unlocked.id] },
      ]);
      const booking = await this.records.row(unlocked.id);
      const repeat = await this.repeatOf(booking, type);
      if (repeat !== null) return repeat;
      if (booking.status !== rule.bookingStatus) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: booking.status });
      }
      return this.hold(booking, delivery.id, type, rule.stage, userId, 'NOT_YET');
    });
  }

  /**
   * `POST /bookings/{id}/cancel` on a CONFIRMED booking (§7.1; BOOK-005): the caller (`BookingCancellation`) has locked
   * shipment → booking and checked the party. Inside the PICKUP window → held; before it or at/after the deadline →
   * `CANCEL_NOT_ALLOWED` until P7-02 (OP-10).
   */
  async cancelConfirmed(
    booking: BookingRow,
    role: BookingViewerRole,
    userId: string,
  ): Promise<PendingSync> {
    const type: PendingReportType = role === 'SENDER' ? 'SENDER_CANCEL' : 'TRAVELER_CANCEL';
    const repeat = await this.repeatOf(booking, type);
    if (repeat !== null) return repeat;
    // A CONFIRMED booking without a delivery (confirmed before P6-02 and not yet backfilled) has no handover window.
    const delivery = await this.deliveries.byBooking(booking.id);
    if (delivery === null) {
      throw new DomainError('CANCEL_NOT_ALLOWED', { currentStatus: booking.status });
    }
    return this.hold(booking, delivery.id, type, 'PICKUP', userId, 'CANCEL');
  }

  /**
   * §7.3 `work(id)`: one transaction, shipment → booking → pending report → delivery → stage. Verified → SUPERSEDED
   * (state event `REPORT_SUPERSEDED:<type>`, `report_pending_at` cleared with the stage's last report, event
   * `marketplace.pending_report.superseded`). Unverified and the stage's deadline moved later (trip delay) → `apply_at`
   * follows it (REBASED). Otherwise the P6 stub: PENDING stays, `deferred_total{type}` (DEFERRED).
   */
  async settle(id: string): Promise<SettleOutcome> {
    return this.db.tx(async () => {
      const [unlocked] = await this.db.query(pendingReportById, id);
      if (unlocked?.status !== 'PENDING') return 'NONE';
      const bookingUnlocked = await this.records.row(unlocked.booking_id);
      await this.db.lockSet([
        { table: 'shp_shipment', keys: [bookingUnlocked.shipment_id] },
        { table: 'bkg_booking', keys: [bookingUnlocked.id] },
        { table: 'bkg_pending_report', keys: [id] },
      ]);
      const [report] = await this.db.query(pendingReportById, id);
      if (report?.status !== 'PENDING') return 'NONE';
      const booking = await this.records.row(report.booking_id);
      const delivery = await this.deliveries.byBooking(booking.id);
      if (delivery === null) throw new Error(`booking ${booking.id} has no delivery`);
      const status = await this.custody.stageStatus(delivery.id, report.stage);
      const round = status.round;
      if (round !== null && round.verifiedAt !== null) {
        await this.supersede(booking, delivery.id, report);
        return 'SUPERSEDED';
      }
      if (round !== null && round.syncDueAt > report.apply_at) {
        await this.db.execute(rebasePendingReport, report.id, round.syncDueAt, this.clock.now());
        return 'REBASED';
      }
      this.metrics.emit('marketplace.pending_report.deferred_total', 1, 'Count', {
        type: report.type,
      });
      return 'DEFERRED';
    });
  }

  listDue(now: Date, limit: number): Promise<readonly string[]> {
    return this.db.query(duePendingReportIds, now, limit).then((r) => r.map((x) => x.id));
  }

  // --- helpers ----------------------------------------------------------------------------------------------------

  /** A PENDING report of the type on the (locked) booking → the same 202 body, counted as a repeat. */
  private async repeatOf(
    booking: BookingRow,
    type: PendingReportType,
  ): Promise<PendingSync | null> {
    const [existing] = await this.db.query(pendingReportOf, booking.id, type);
    if (existing === undefined) return null;
    this.metrics.emit('marketplace.pending_report.total', 1, 'Count', { type, outcome: 'REPEAT' });
    Idempotency.respondWith(202);
    return this.body(existing);
  }

  /** §7.1 under shipment → booking: the stage (custody, 8 → 9), the window checks, the insert, OP-11, event. */
  private async hold(
    booking: BookingRow,
    deliveryId: string,
    type: PendingReportType,
    stage: HandoverStage,
    userId: string,
    beforeWindow: 'NOT_YET' | 'CANCEL',
  ): Promise<PendingSync> {
    const status = await this.custody.stageStatus(deliveryId, stage);
    const round = status.round;
    if (round === null) throw new DomainError('STATE_CONFLICT', { currentStatus: 'NONE' });
    if (round.verifiedAt !== null) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: 'VERIFIED' });
    }
    if (status.deliveryStatus !== STAGE_LIVE_STATUS[stage]) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: status.deliveryStatus });
    }
    const now = this.clock.now();
    if (now < round.windowStartsAt) {
      if (beforeWindow === 'NOT_YET') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: 'NOT_YET' });
      }
      throw new DomainError('CANCEL_NOT_ALLOWED', { currentStatus: booking.status });
    }
    if (now >= round.syncDueAt) {
      throw new DomainError('CANCEL_NOT_ALLOWED', { currentStatus: booking.status });
    }
    const actor: Actor = { type: 'USER', id: userId };
    const [inserted] = await this.db.query(
      insertPendingReport,
      this.records.newId(),
      now,
      booking.id,
      stage,
      type,
      'USER',
      userId,
      round.syncDueAt,
    );
    if (inserted === undefined)
      throw new Error(`pending report ${type} on ${booking.id} raced its lock`);
    await this.custody.noteStageReport(deliveryId, stage, now);
    await this.records.stateEvent(
      booking.id,
      booking.status,
      booking.status,
      `REPORT_HELD:${type}`,
      actor,
    );
    await this.records.emit('marketplace.pending_report.held', booking.id, {
      pendingReportId: inserted.id,
      bookingId: booking.id,
      type,
      applyAt: inserted.apply_at.toISOString(),
      senderId: booking.sender_id,
      travelerId: booking.traveler_id,
    });
    this.metrics.emit('marketplace.pending_report.total', 1, 'Count', { type, outcome: 'HELD' });
    Idempotency.respondWith(202);
    return this.body(inserted);
  }

  private async supersede(
    booking: BookingRow,
    deliveryId: string,
    report: PendingReportRow,
  ): Promise<void> {
    const [done] = await this.db.query(supersedePendingReport, report.id, this.clock.now());
    if (done === undefined) throw new Error(`pending report ${report.id} changed under its lock`);
    await this.records.stateEvent(
      booking.id,
      booking.status,
      booking.status,
      `REPORT_SUPERSEDED:${report.type}`,
      SYSTEM,
    );
    const [left] = await this.db.query(pendingCountOnStage, booking.id, report.stage);
    if ((left?.n ?? 0) === 0) await this.custody.clearStageReport(deliveryId, report.stage);
    await this.records.emit('marketplace.pending_report.superseded', booking.id, {
      pendingReportId: report.id,
      bookingId: booking.id,
      type: report.type,
      applyAt: report.apply_at.toISOString(),
      senderId: booking.sender_id,
      travelerId: booking.traveler_id,
    });
    this.metrics.emit('marketplace.pending_report.total', 1, 'Count', {
      type: report.type,
      outcome: 'SUPERSEDED',
    });
  }

  private body(row: PendingReportRow): PendingSync {
    return {
      status: 'PENDING_SYNC',
      pendingReportId: row.id,
      bookingId: row.booking_id,
      type: row.type,
      applyAt: row.apply_at.toISOString(),
    };
  }
}

/**
 * `marketplace.sweep-pending-reports` (custody spec §7.3; arch §7.6; 1 min). The claim lasts `PENDING_REPORT_RECHECK`
 * (1 h), so a deferred report is looked at hourly; a report whose deadline moved, or a failed run, is released at once
 * so the next run (or its new `apply_at`) picks it up.
 */
@Injectable()
export class PendingReportSweeper implements SweeperSpec {
  readonly name = 'marketplace.sweep-pending-reports';
  readonly cron = '* * * * *';
  readonly leaseMs = PENDING_REPORT_RECHECK_MS;

  constructor(
    private readonly sweep: Sweep,
    private readonly reports: PendingReports,
  ) {}

  listDue(now: Date, limit: number): Promise<readonly string[]> {
    return this.reports.listDue(now, limit);
  }

  async work(id: string): Promise<void> {
    let outcome: SettleOutcome;
    try {
      outcome = await this.reports.settle(id);
    } catch (error) {
      await this.sweep.release(this.name, id);
      throw error;
    }
    if (outcome === 'REBASED') await this.sweep.release(this.name, id);
  }
}
