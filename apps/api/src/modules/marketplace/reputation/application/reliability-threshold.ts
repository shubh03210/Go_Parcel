// Reliability threshold (marketplace spec §8.2; arch §8.3, §6.3 row 13; RATE-002; Plan P4-08a). Every flow that
// inserts a `rep_reliability_mark` goes through `ReliabilityMarks.record`, which emits
// `marketplace.reliability.mark_recorded` in the mark's transaction (P4-08 now, the P6/P7 no-show, cancel and miss
// marks later); `marketplace.check-reliability` then runs `ReliabilityThreshold.check` in its own transaction after
// the mark commits (arch §7.2: `idn_user` ranks before the booking, so it cannot run inside the booking transaction).
// The check counts the traveler's non-voided marks within `CFG-RELIABILITY-WINDOW-DAYS`; at or above
// `CFG-RELIABILITY-SUSPEND-THRESHOLD` it calls `access.restrict(travelerId, 'RELIABILITY', SYSTEM)` and, only when
// that opened a new row, emits `marketplace.reliability.threshold_reached` (once per restriction: an already-open
// `RELIABILITY` row makes `restrict` a no-op, which also covers redelivery and two marks checked at once — `restrict`
// locks the user row). Ids only in events and logs.
import { type Actor, type EventPayload, SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { OnEvent, Outbox } from '../../../../platform/outbox/index.js';
import { AccessAccounts } from '../../../access/contracts/index.js';
import { reliabilityMarksInWindow } from '../infrastructure/reputation.sql.js';

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const DAY_MS = 24 * 60 * 60 * 1000;

/** What one check found (§8.2). */
export interface ReliabilityCheckResult {
  /** Non-voided marks within the window. */
  readonly markCount: number;
  /** The threshold was reached and this check opened the `RELIABILITY` restriction (the event was emitted). */
  readonly restricted: boolean;
}

/** The §8.2 check, on the caller's transaction (`db.tx` joins); reusable by every mark writer's handler. */
@Injectable()
export class ReliabilityThreshold {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly accounts: AccessAccounts,
  ) {}

  async check(travelerId: string): Promise<ReliabilityCheckResult> {
    return this.db.tx(async () => {
      const [windowDays, threshold] = await Promise.all([
        this.config.get('CFG-RELIABILITY-WINDOW-DAYS'),
        this.config.get('CFG-RELIABILITY-SUSPEND-THRESHOLD'),
      ]);
      const windowStart = new Date(this.clock.now().getTime() - windowDays * DAY_MS);
      const [row] = await this.db.query(reliabilityMarksInWindow, travelerId, windowStart);
      const markCount = row?.marks ?? 0;
      if (markCount < threshold) return { markCount, restricted: false };
      const { restrictionId, opened } = await this.accounts.restrict(
        travelerId,
        'RELIABILITY',
        SYSTEM,
        `marks:${markCount}`,
      );
      if (!opened) return { markCount, restricted: false }; // a RELIABILITY row is already open (arch §8.3)
      await this.outbox.emit({
        name: 'marketplace.reliability.threshold_reached',
        aggregateType: 'idn_user',
        aggregateId: travelerId,
        payload: { travelerId, restrictionId, markCount },
      });
      this.metrics.emit('marketplace.reliability.threshold_reached_total', 1, 'Count');
      return { markCount, restricted: true };
    });
  }
}

/** `marketplace.check-reliability` (§8.1): the threshold check after each mark commits. Worker only. */
@Injectable()
export class ReliabilityCheckHandler {
  private readonly logger = new Logger('ReliabilityThreshold');

  constructor(private readonly threshold: ReliabilityThreshold) {}

  @OnEvent('marketplace.reliability.mark_recorded', { handler: 'marketplace.check-reliability' })
  async onMarkRecorded(
    payload: EventPayload<'marketplace.reliability.mark_recorded'>,
  ): Promise<void> {
    const result = await this.threshold.check(payload.travelerId);
    if (result.restricted) {
      this.logger.log(
        `traveler ${payload.travelerId} restricted for reliability (${result.markCount} marks)`,
      );
    }
  }
}
