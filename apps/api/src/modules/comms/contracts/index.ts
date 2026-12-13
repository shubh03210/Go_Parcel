// Contracts `comms` offers to other modules (comms spec §2.3, OP-15; architecture §6.2). The only file of this module
// another module may import. Comms emits no event for other modules (§7.3).
import { NOTIF_RETENTION_MONTHS } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Db } from '../../../platform/db/index.js';
import { purgeNotifications } from '../infrastructure/notification.sql.js';

/** Rows deleted per transaction by `purgeExpired`, as `platform.cleanup` (platform spec §5.7). */
export const NOTIF_PURGE_BATCH = 5_000;

/** The retention cutoff of `ntf_notification` for `now` (schema §10: 12 months [PROPOSED]). */
export function notificationRetentionCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - NOTIF_RETENTION_MONTHS);
  return cutoff;
}

@Injectable()
export class CommsRetention {
  constructor(private readonly db: Db) {}

  /**
   * `comms.purgeExpired(now)` (OP-15): deletes notification rows created more than 12 months before `now`, in batches
   * of 5 000 rows per transaction; returns the count. Worker only (`worker_rw` alone may DELETE); called by
   * `backoffice.retention` (P9). Nothing to anonymise on account deletion: the rows hold no personal data.
   */
  async purgeExpired(now: Date, batch = NOTIF_PURGE_BATCH): Promise<number> {
    const cutoff = notificationRetentionCutoff(now);
    let total = 0;
    for (;;) {
      const [row] = await this.db.tx(() => this.db.query(purgeNotifications, cutoff, batch));
      const n = row?.n ?? 0;
      total += n;
      if (n < batch) return total;
    }
  }
}
