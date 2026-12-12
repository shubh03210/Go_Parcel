// Raw SQL on `adm_pending_approval` (schema §8.4; access spec §2.1, §3.7, §6.5). Every time is a parameter from
// the injected clock (platform spec §3.2). The row is locked with `db.lockSet` (rank 0, architecture §7.2) before
// it is read for a decision. Covered by test/access/staff.test.ts and test/db/pending-approval.test.ts.
import { defineSql } from '../../../platform/db/index.js';

/**
 * A new PENDING approval. $1 id, $2 now, $3 command, $4 payload `{ targetType, targetId, data }` (jsonb), $5 reason,
 * $6 proposed_by_staff_id, $7 expires_at.
 */
export const insertApproval = defineSql<[string, Date, string, string, string, string, Date]>(`
  INSERT INTO app.adm_pending_approval
    (id, created_at, updated_at, command, payload, reason, proposed_by_staff_id, status, expires_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4::jsonb, $5, $6::uuid, 'PENDING', $7::timestamptz)`);

export interface ApprovalRow {
  readonly id: string;
  readonly created_at: Date;
  readonly command: string;
  readonly payload: unknown;
  readonly reason: string;
  readonly proposed_by_staff_id: string;
  readonly status: string;
  readonly expires_at: Date;
  readonly decided_by_staff_id: string | null;
}

const COLUMNS = `id::text AS id, created_at, command, payload, reason,
  proposed_by_staff_id::text AS proposed_by_staff_id, status, expires_at,
  decided_by_staff_id::text AS decided_by_staff_id`;

/** One approval (already locked by the caller when it will be decided). $1 id. */
export const approvalById = defineSql<[string], ApprovalRow>(`
  SELECT ${COLUMNS} FROM app.adm_pending_approval WHERE id = $1::uuid`);

/** PENDING → EXPIRED once `expires_at` has passed (§6.5: "set to EXPIRED when read"). $1 id or NULL (all), $2 now. */
export const expireDue = defineSql<[string | null, Date], { id: string }>(`
  UPDATE app.adm_pending_approval
     SET status = 'EXPIRED', updated_at = $2::timestamptz, version = version + 1
   WHERE ($1::uuid IS NULL OR id = $1::uuid)
     AND status = 'PENDING' AND expires_at <= $2::timestamptz
  RETURNING id::text AS id`);

/**
 * PENDING → APPROVED (kernel EXECUTED) or REJECTED, only while PENDING and not expired. $1 id, $2 status,
 * $3 decided_by_staff_id, $4 now.
 */
export const decideApproval = defineSql<[string, string, string, Date], { id: string }>(`
  UPDATE app.adm_pending_approval
     SET status = $2, decided_by_staff_id = $3::uuid, decided_at = $4::timestamptz,
         executed_at = CASE WHEN $2 = 'APPROVED' THEN $4::timestamptz END,
         updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING' AND expires_at > $4::timestamptz
  RETURNING id::text AS id`);

/** The PENDING approvals of the given commands, oldest first (the `(status, created_at)` index). */
export const pendingApprovals = defineSql<[string[], number], ApprovalRow>(`
  SELECT ${COLUMNS} FROM app.adm_pending_approval
   WHERE status = 'PENDING' AND command = ANY($1::text[])
   ORDER BY created_at, id
   LIMIT $2`);
