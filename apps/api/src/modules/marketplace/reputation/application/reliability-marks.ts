// Reliability marks (marketplace spec §7, §8.1; BOOK-006, PD-17, RATE-002; P4-08). Inserted in the caller's
// transaction together with `marketplace.reliability.mark_recorded`, whose handler `marketplace.check-reliability`
// (P4-08a) counts the traveler's marks in its own transaction (arch §8.3, §7.2: `idn_user` ranks before the booking).
import type { ReliabilityMarkType } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { insertReliabilityMark } from '../infrastructure/reputation.sql.js';

/** The outbox aggregate type of a mark. */
const MARK_AGGREGATE = 'rep_reliability_mark';

@Injectable()
export class ReliabilityMarks {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
  ) {}

  /** Inserts one mark and emits `marketplace.reliability.mark_recorded`; returns the mark id. Needs a transaction. */
  async record(travelerId: string, bookingId: string, type: ReliabilityMarkType): Promise<string> {
    const markId = uuidv7();
    await this.db.execute(
      insertReliabilityMark,
      markId,
      this.clock.now(),
      travelerId,
      bookingId,
      type,
    );
    await this.outbox.emit({
      name: 'marketplace.reliability.mark_recorded',
      aggregateType: MARK_AGGREGATE,
      aggregateId: markId,
      payload: { markId, travelerId },
    });
    return markId;
  }
}
