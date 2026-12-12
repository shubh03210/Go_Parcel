// Raw SQL for the restriction model (access spec §2.1, §3.1, §3.2, §10; schema §5.1a). Every time is a parameter
// from the injected clock (platform spec §3.2). Callers lock the user and its restriction rows first (§2.4), so
// the one-open-row-per-reason index is the backstop, not the guard. Covered by test/access/restrictions.test.ts.
import { defineSql } from '../../../platform/db/index.js';

/** The open row of one reason, if any (§10 "no-op, returns it"). $1 user_id, $2 reason. */
export const openRestrictionOf = defineSql<[string, string], { id: string }>(`
  SELECT id::text AS id FROM app.idn_restriction
   WHERE user_id = $1::uuid AND reason = $2 AND lifted_at IS NULL`);

/**
 * Opens a row (§3.2). $1 id, $2 now, $3 user_id, $4 reason, $5 opened_by_actor_type, $6 opened_by_actor_id,
 * $7 note.
 */
export const insertRestriction = defineSql<
  [string, Date, string, string, string, string | null, string | null]
>(`
  INSERT INTO app.idn_restriction
    (id, created_at, updated_at, user_id, reason, opened_at, opened_by_actor_type, opened_by_actor_id, note)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $2::timestamptz, $5, $6::uuid, $7)`);

/**
 * Lifts the open row of one reason (§3.2: open → lifted, never reopened). $1 user_id, $2 reason, $3 now,
 * $4 lifted_by_actor_type, $5 lifted_by_actor_id.
 */
export const liftOpenRestriction = defineSql<
  [string, string, Date, string, string | null],
  { id: string }
>(`
  UPDATE app.idn_restriction
     SET lifted_at = $3::timestamptz, lifted_by_actor_type = $4, lifted_by_actor_id = $5::uuid,
         updated_at = $3::timestamptz, version = version + 1
   WHERE user_id = $1::uuid AND reason = $2 AND lifted_at IS NULL
  RETURNING id::text AS id`);

/** `status_reason` only, while the status stays (§3.1). $1 user_id, $2 now, $3 status, $4 status_reason. */
export const setStatusReason = defineSql<[string, Date, string, string | null]>(`
  UPDATE app.idn_user
     SET status_reason = $4, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $3 AND status_reason IS DISTINCT FROM $4`);
