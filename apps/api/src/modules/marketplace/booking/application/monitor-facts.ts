// Booking facts for the delivery monitor (custody spec §13; P6-09a): the booking's short code, payment method and
// status, and its pending-sync reports (`pendingReports.listForMonitor`; deferred = still PENDING after `apply_at`,
// custody spec §7.3). One query per page, never per row. Ids, codes, types and times only.
import type {
  BookingStatus,
  PaymentMethod,
  PendingReportStage,
  PendingReportStatus,
  PendingReportType,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Db } from '../../../../platform/db/index.js';
import { bookingFactsForMonitor } from '../infrastructure/booking.sql.js';
import { pendingReportsForMonitor } from '../infrastructure/pending-report.sql.js';

export interface MonitorBookingFacts {
  readonly bookingId: string;
  readonly shortCode: string;
  readonly paymentMethod: PaymentMethod;
  readonly status: BookingStatus;
}

export interface MonitorPendingReport {
  readonly id: string;
  readonly bookingId: string;
  readonly stage: PendingReportStage;
  readonly type: PendingReportType;
  readonly status: PendingReportStatus;
  readonly reporterActorType: string;
  readonly reportedAt: Date;
  readonly applyAt: Date;
}

const ids = (list: readonly string[]): string[] => [...new Set(list.map((i) => i.toLowerCase()))];

@Injectable()
export class MonitorFacts {
  constructor(private readonly db: Db) {}

  /** Facts per booking id (lower-case keys); unknown ids are absent. */
  async bookings(bookingIds: readonly string[]): Promise<ReadonlyMap<string, MonitorBookingFacts>> {
    if (bookingIds.length === 0) return new Map();
    const rows = await this.db.query(bookingFactsForMonitor, ids(bookingIds));
    return new Map(
      rows.map((r) => [
        r.id.toLowerCase(),
        {
          bookingId: r.id,
          shortCode: r.short_code,
          paymentMethod: r.payment_method,
          status: r.status,
        },
      ]),
    );
  }

  /** The reports of the listed bookings (PENDING only when `pendingOnly`), oldest first. */
  async pendingReports(
    bookingIds: readonly string[],
    pendingOnly: boolean,
  ): Promise<MonitorPendingReport[]> {
    if (bookingIds.length === 0) return [];
    const rows = await this.db.query(pendingReportsForMonitor, ids(bookingIds), pendingOnly);
    return rows.map((r) => ({
      id: r.id,
      bookingId: r.booking_id,
      stage: r.stage,
      type: r.type,
      status: r.status,
      reporterActorType: r.reporter_actor_type,
      reportedAt: r.reported_at,
      applyAt: r.apply_at,
    }));
  }
}
