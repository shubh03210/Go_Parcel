// `reputation.list(userIds, now)` (marketplace spec §18.1; MATCH-002, RATE-002; OP-19): the star rating (visible
// ratings, average to one decimal) and, separately, the reliability score — the user's non-voided reliability marks
// within `CFG-RELIABILITY-WINDOW-DAYS` (fewer ranks higher). The two are never blended.
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { reputationOf } from '../infrastructure/reputation.sql.js';

const DAY_MS = 86_400_000;

export interface Reputation {
  readonly userId: string;
  /** Null without a visible rating. */
  readonly ratingAvg: number | null;
  readonly ratingCount: number;
  /** Exact sum, for ranking by the unrounded average. */
  readonly ratingSum: number;
  readonly marksInWindow: number;
}

@Injectable()
export class Reputations {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
  ) {}

  /** Every requested user has an entry (zeros when unrated and unmarked). */
  async list(userIds: readonly string[], now: Date): Promise<ReadonlyMap<string, Reputation>> {
    const ids = [...new Set(userIds.map((id) => id.toLowerCase()))];
    if (ids.length === 0) return new Map();
    const windowDays = await this.config.get('CFG-RELIABILITY-WINDOW-DAYS');
    const rows = await this.db.query(
      reputationOf,
      ids,
      new Date(now.getTime() - windowDays * DAY_MS),
    );
    return new Map(
      rows.map((r) => [
        r.user_id,
        {
          userId: r.user_id,
          ratingAvg:
            r.rating_count === 0 ? null : Math.round((r.rating_sum / r.rating_count) * 10) / 10,
          ratingCount: r.rating_count,
          ratingSum: r.rating_sum,
          marksInWindow: r.marks_in_window,
        },
      ]),
    );
  }
}
