// Reputation reads (marketplace spec §2.2, §18.1; OP-19): visible-rating sums from `rep_v_reputation` and the
// non-voided reliability marks inside the window, which needs the injected `now` and so is not in the view.
import type { ReliabilityMarkType } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

/** $1 users, $2 window start (`now − CFG-RELIABILITY-WINDOW-DAYS`). Users with neither ratings nor marks are absent. */
export const reputationOf = defineSql<
  [string[], Date],
  { user_id: string; rating_count: number; rating_sum: number; marks_in_window: number }
>(`
  SELECT u.user_id::text, COALESCE(r.rating_count, 0) AS rating_count, COALESCE(r.rating_sum, 0) AS rating_sum,
         (SELECT count(*)::integer FROM app.rep_reliability_mark m
           WHERE m.traveler_id = u.user_id AND m.voided_at IS NULL AND m.created_at > $2::timestamptz)
           AS marks_in_window
    FROM unnest($1::uuid[]) AS u(user_id)
    LEFT JOIN app.rep_v_reputation r ON r.user_id = u.user_id`);

/**
 * A reliability mark (§7, §8.1; schema §8.2): $1 id, $2 now, $3 traveler, $4 booking, $5 type. One per booking and
 * type (UNIQUE, OP-20): the caller's conditional booking transition makes a second insert unreachable.
 */
export const insertReliabilityMark = defineSql<
  [string, Date, string, string, ReliabilityMarkType]
>(`
  INSERT INTO app.rep_reliability_mark (id, created_at, updated_at, traveler_id, booking_id, type)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4::uuid, $5)`);

/**
 * The traveler's non-voided marks created after the window start (§8.2 step 1, the partial index of §2.1; P4-08a).
 * $1 traveler, $2 window start (`now − CFG-RELIABILITY-WINDOW-DAYS`).
 */
export const reliabilityMarksInWindow = defineSql<[string, Date], { marks: number }>(`
  SELECT count(*)::integer AS marks FROM app.rep_reliability_mark
   WHERE traveler_id = $1::uuid AND voided_at IS NULL AND created_at > $2::timestamptz`);
