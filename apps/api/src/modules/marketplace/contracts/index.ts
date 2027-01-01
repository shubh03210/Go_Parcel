// Contracts `marketplace` offers to other modules (marketplace spec §18.1; architecture §6.2). The only files of this
// module another module may import. P4-02 adds `reputation.list`; the booking reads and commands come with their
// tasks (P4-03 onward).
import { Injectable } from '@nestjs/common';
import { type Reputation, Reputations } from '../reputation/application/reputation.js';
import {
  type MonitorBookingFacts,
  MonitorFacts,
  type MonitorPendingReport,
} from '../booking/application/monitor-facts.js';

export type { Reputation } from '../reputation/application/reputation.js';

/** `reputation.*` (§18.1): read by marketplace ranking and by backoffice. */
@Injectable()
export class MarketplaceReputation {
  constructor(private readonly reputations: Reputations) {}

  /**
   * `{ ratingAvg, ratingCount, marksInWindow }` per user (OP-19): visible ratings, and non-voided reliability marks
   * created after `now − CFG-RELIABILITY-WINDOW-DAYS`. Every requested user has an entry.
   */
  list(userIds: readonly string[], now: Date): Promise<ReadonlyMap<string, Reputation>> {
    return this.reputations.list(userIds, now);
  }
}

export type {
  MonitorBookingFacts,
  MonitorPendingReport,
} from '../booking/application/monitor-facts.js';

/**
 * Delivery-monitor reads (custody spec §13, §19; P6-09a), called by backoffice for a page of monitor rows: the booking
 * short code, payment method and status, and `pendingReports.listForMonitor`. One query per call.
 */
@Injectable()
export class MarketplaceMonitor {
  constructor(private readonly facts: MonitorFacts) {}

  /** Booking facts per booking id (lower-case keys). */
  bookingFacts(bookingIds: readonly string[]): Promise<ReadonlyMap<string, MonitorBookingFacts>> {
    return this.facts.bookings(bookingIds);
  }

  /** `pendingReports.listForMonitor`: the bookings' reports, only PENDING ones (deferred included) by default. */
  listPendingReports(
    bookingIds: readonly string[],
    options: { pendingOnly: boolean } = { pendingOnly: true },
  ): Promise<MonitorPendingReport[]> {
    return this.facts.pendingReports(bookingIds, options.pendingOnly);
  }
}
