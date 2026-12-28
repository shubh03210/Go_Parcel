// Deleting never-published drafts (shipments spec §7; schema §10; PD-42; access OP-22; OP-11). Drafts that were
// published once (withdrawn or unpublished back to DRAFT) are kept: they have declarations and state history. The
// state events of a deleted draft stay (they hold no personal data).
//   `shipments.sweep-draft-retention` — daily 03:30 IST: drafts untouched for CFG-DRAFT-RETENTION-DAYS.
//   `shipments.delete-reset-drafts`   — on `access.user.personal_data_reset`: every never-published draft of the user.
import type { EventPayload } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { OnEvent } from '../../../../platform/outbox/index.js';
import type { SweeperSpec } from '../../../../platform/sweep/index.js';
import {
  deleteResetDrafts,
  deleteRetentionDraft,
  listDraftRetentionDue,
} from '../infrastructure/shipments.sql.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** `shipments.sweep-draft-retention` (§7.1, §12; OP-11): leases through the kernel `sweep`. */
@Injectable()
export class DraftRetentionSweeper implements SweeperSpec {
  readonly name = 'shipments.sweep-draft-retention';
  readonly cron = '30 3 * * *';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
  ) {}

  private async cutoff(now: Date): Promise<Date> {
    const days = await this.config.get('CFG-DRAFT-RETENTION-DAYS');
    return new Date(now.getTime() - days * DAY_MS);
  }

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    const rows = await this.db.query(listDraftRetentionDue, await this.cutoff(now), limit);
    return rows.map((r) => r.id);
  }

  /** One draft, in its own transaction; re-checks it is still a never-published draft past retention. */
  async work(id: string): Promise<void> {
    const cutoff = await this.cutoff(this.clock.now());
    const deleted = await this.db.tx(() => this.db.query(deleteRetentionDraft, id, cutoff));
    if (deleted.length > 0) {
      this.metrics.emit('shipments.drafts_deleted_total', deleted.length, 'Count', {
        cause: 'RETENTION',
      });
    }
  }
}

/** `shipments.delete-reset-drafts` (§7.2): AUTH-004 AC 3 "drafts cleared" once it has run. */
@Injectable()
export class ResetDraftsHandler {
  private readonly logger = new Logger('Shipments');

  constructor(
    private readonly db: Db,
    private readonly metrics: Metrics,
  ) {}

  /** In the handler's transaction; a replay finds nothing left to delete (and `plt_processed_event` dedupes). */
  @OnEvent('access.user.personal_data_reset', { handler: 'shipments.delete-reset-drafts' })
  async onPersonalDataReset(
    payload: EventPayload<'access.user.personal_data_reset'>,
  ): Promise<void> {
    const deleted = await this.db.tx(() => this.db.query(deleteResetDrafts, payload.userId));
    if (deleted.length > 0) {
      this.metrics.emit('shipments.drafts_deleted_total', deleted.length, 'Count', {
        cause: 'PD42',
      });
      this.logger.log(`deleted ${String(deleted.length)} never-published drafts after a reset`);
    }
  }
}
