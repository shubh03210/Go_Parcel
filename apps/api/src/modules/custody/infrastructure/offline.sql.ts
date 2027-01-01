// Custody statements of P6-04 (custody spec §7; schema §8.1; arch §8.9 offline steps 4–5): handover claims and the
// pending-report marker of a stage round (OP-11). Times come from the injected clock.
import type { HandoverClaimParty } from '@goparcel/contracts';
import { defineSql } from '../../../platform/db/index.js';

/** §7.2: one claim (append-only). $1 id, $2 now, $3 stage round, $4 party, $5 claimed_at (device, clamped). */
export const insertClaim = defineSql<[string, Date, string, HandoverClaimParty, Date]>(`
  INSERT INTO app.cur_handover_claim (id, created_at, handover_stage_id, claimed_by_party, claimed_at)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5::timestamptz)`);

/** §7.2: `claimed_at` of the round = the earliest claim (LEAST ignores NULL). $1 round, $2 claimed_at, $3 now. */
export const setEarliestClaim = defineSql<[string, Date, Date], { claimed_at: Date }>(`
  UPDATE app.cur_handover_stage
     SET claimed_at = LEAST(claimed_at, $2::timestamptz), updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid
  RETURNING claimed_at`);

/** OP-11: marks the round as holding a pending report (kept at the first report's time). $1 round, $2 at, $3 now. */
export const setReportPending = defineSql<[string, Date, Date]>(`
  UPDATE app.cur_handover_stage
     SET report_pending_at = COALESCE(report_pending_at, $2::timestamptz), updated_at = $3::timestamptz,
         version = version + 1
   WHERE id = $1::uuid`);

/** OP-11: the round holds no pending report any more. $1 round, $2 now. */
export const clearReportPending = defineSql<[string, Date]>(`
  UPDATE app.cur_handover_stage
     SET report_pending_at = NULL, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND report_pending_at IS NOT NULL`);
