// Contracts `marketplace` offers to other modules (marketplace spec §18.1; architecture §6.2). The only files of this
// module another module may import. P4-02 adds `reputation.list`; the booking reads and commands come with their
// tasks (P4-03 onward).
import { Injectable } from '@nestjs/common';
import { type Reputation, Reputations } from '../reputation/application/reputation.js';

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
