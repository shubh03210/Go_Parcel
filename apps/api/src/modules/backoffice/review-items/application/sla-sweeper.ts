// `backoffice.sweep-review-item-sla` (backoffice spec §5.2; architecture §7.6): every 15 min, open review items past
// `sla_due_at` that have not alerted in this SLA period. Alert and escalation only, never a status change: the
// sweeper sets `sla_alerted_at` (so each item alerts once per period), emits `backoffice.review_item.sla_breached`,
// counts `backoffice.review_item.sla_breached_total{type}` and raises the interim ops alert (an error log line naming
// the alert and a Sentry event grouped by type; platform spec §9.3, TD-21), like the comms and messaging alerts.
// Each run also reports the queue gauges `backoffice.review_item.open{type}` and `.oldest_age_seconds{type}` (§15).
import { REVIEW_ITEM_TYPES, type ReviewItemType } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { reportAlert } from '../../../../platform/logging/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import type { SweeperSpec } from '../../../../platform/sweep/index.js';
import {
  listReviewItemSlaDue,
  markReviewItemSlaAlerted,
  openReviewItemsByType,
} from '../infrastructure/review-items.sql.js';

export const BACKOFFICE_ALERTS = {
  /** A review item passed its SLA (§15: warning to the ops channel), grouped by type in Sentry. */
  reviewItemSlaBreached: 'backoffice.review-item-sla-breached',
} as const;

@Injectable()
export class ReviewItemSlaSweeper implements SweeperSpec {
  readonly name = 'backoffice.sweep-review-item-sla';
  readonly cron = '*/15 * * * *';
  private readonly logger = new Logger('BackofficeAlert');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
  ) {}

  /** Due ids from the due index, oldest due first (once per run, so the queue gauges are reported here too). */
  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    await this.reportGauges(now);
    const rows = await this.db.query(listReviewItemSlaDue, now, limit);
    return rows.map((r) => r.id);
  }

  /** One item in its own short transaction: rank-0 lock, re-check, `sla_alerted_at`, the event (§5.2). */
  async work(id: string): Promise<void> {
    const now = this.clock.now();
    const alerted = await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'ops_review_item', keys: [id] }]);
      const [row] = await this.db.query(markReviewItemSlaAlerted, id, now);
      if (row === undefined) return null; // decided, closed, already alerted or given a later due time
      const overdueSeconds = Math.max(
        0,
        Math.floor((now.getTime() - row.sla_due_at.getTime()) / 1000),
      );
      await this.outbox.emit({
        name: 'backoffice.review_item.sla_breached',
        aggregateType: 'ops_review_item',
        aggregateId: id,
        payload: { reviewItemId: id, type: row.type, overdueSeconds },
      });
      return { type: row.type, overdueSeconds };
    });
    if (alerted !== null) this.alert(id, alerted.type, alerted.overdueSeconds);
  }

  /** After the commit: the counter and the interim alert (ids, type and seconds only). */
  private alert(reviewItemId: string, type: ReviewItemType, overdueSeconds: number): void {
    this.metrics.emit('backoffice.review_item.sla_breached_total', 1, 'Count', { type });
    const key = BACKOFFICE_ALERTS.reviewItemSlaBreached;
    const extra = { reviewItemId, type, overdueSeconds };
    this.logger.error({ msg: `alert ${key}: review item past its SLA`, alert: key, ...extra });
    reportAlert(`${key}:${type}`, `review item ${type} past its SLA`, extra);
  }

  private async reportGauges(now: Date): Promise<void> {
    const byType = new Map<string, { open: number; oldest: Date }>(
      (await this.db.query(openReviewItemsByType)).map((r) => [r.type, r]),
    );
    for (const type of REVIEW_ITEM_TYPES) {
      const row = byType.get(type);
      this.metrics.emit('backoffice.review_item.open', row?.open ?? 0, 'Count', { type });
      const age =
        row === undefined ? 0 : Math.max(0, (now.getTime() - row.oldest.getTime()) / 1000);
      this.metrics.emit('backoffice.review_item.oldest_age_seconds', Math.floor(age), 'Seconds', {
        type,
      });
    }
  }
}
