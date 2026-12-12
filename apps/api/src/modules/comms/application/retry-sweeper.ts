// `comms.sweep-retry` (comms spec §5.5, OP-1; NOTIF-002): retries driven by the row, so the attempt count survives
// restarts and delivery-report failures use the same budget. Every minute: FAILED rows whose backoff ended and
// QUEUED rows whose send job never ran get a new `comms.notification.queued` for their next attempt. Comms sweeps
// its own table, so it needs no other module's `listDue…` contract.
import { NOTIF_QUEUED_STALE_MINUTES, NOTIF_RETRY_BASE_MINUTES } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Db } from '../../../platform/db/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import type { SweeperSpec } from '../../../platform/sweep/index.js';
import {
  listRetryDue,
  lockNotification,
  type NotificationRow,
  setStatus,
  touch,
} from '../infrastructure/notification.sql.js';
import { CommsAlerts } from './comms-alerts.js';
import { retryBackoffMs } from './rules.js';

const STALE_MS = NOTIF_QUEUED_STALE_MINUTES * 60_000;

@Injectable()
export class RetrySweeper implements SweeperSpec {
  readonly name = 'comms.sweep-retry';
  readonly cron = '* * * * *';
  readonly leaseMs = 2 * 60_000;
  private readonly logger = new Logger('Comms');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly outbox: Outbox,
    private readonly alerts: CommsAlerts,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    const rows = await this.db.query(
      listRetryDue,
      now,
      new Date(now.getTime() - STALE_MS),
      NOTIF_RETRY_BASE_MINUTES,
      limit,
    );
    return rows.map((r) => r.id);
  }

  /** One row, in its own transaction: re-check it is still due, then queue its next attempt. */
  async work(id: string): Promise<void> {
    await this.db.tx(async () => {
      const [row] = await this.db.query(lockNotification, id);
      const now = this.clock.now();
      if (row === undefined || !this.isDue(row, now)) return;
      // CFG-NOTIF-RETRIES lowered after the failure: the budget is already spent.
      const retries = await this.config.get('CFG-NOTIF-RETRIES');
      if (row.status === 'FAILED' && row.attempts >= 1 + retries) {
        await this.db.execute(setStatus, row.id, 'DEAD', now);
        this.alerts.dead({
          notificationId: row.id,
          templateCode: row.template_code,
          attempts: row.attempts,
          errorClass: 'RETRIES_EXHAUSTED',
        });
        return;
      }
      await this.db.execute(touch, row.id, now);
      await this.outbox.emit({
        name: 'comms.notification.queued',
        aggregateType: 'ntf_notification',
        aggregateId: row.id,
        payload: { notificationId: row.id, attempt: row.attempts + 1 },
      });
      this.logger.log({
        msg: 'notification queued again',
        notificationId: row.id,
        templateCode: row.template_code,
        attempt: row.attempts + 1,
      });
    });
  }

  private isDue(row: NotificationRow, now: Date): boolean {
    const since = now.getTime() - row.updated_at.getTime();
    if (row.status === 'FAILED') return since >= retryBackoffMs(row.attempts);
    if (row.status === 'QUEUED') return since >= STALE_MS;
    return false;
  }
}
