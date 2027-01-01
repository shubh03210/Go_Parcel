// Evidence statements (custody spec §9; arch §8.10; schema §8.1; P6-06). Times are parameters from the injected clock
// (platform spec §3.2). Evidence rows change only under their delivery's lock (rank 8, arch §7.2): `cur_evidence` has
// no rank of its own, as the trip's stop rows under the trip. Checksums are bytes here (`sha256` bytea, 32 bytes).
import type { EvidenceStage, EvidenceStatus } from '@goparcel/contracts';
import { defineSql } from '../../../platform/db/index.js';

export interface EvidenceRow {
  id: string;
  delivery_id: string;
  stage: EvidenceStage;
  status: EvidenceStatus;
  uploaded_by_actor_type: string;
  uploaded_by_actor_id: string | null;
  object_key: string | null;
  sha256: Uint8Array | null;
  size_bytes: number | null;
  captured_at: Date | null;
  uploaded_at: Date | null;
  due_at: Date | null;
  flagged_at: Date | null;
  legal_hold: boolean;
  created_at: Date;
}

const EVIDENCE_COLUMNS = `
  id::text, delivery_id::text, stage, status, uploaded_by_actor_type, uploaded_by_actor_id::text, object_key, sha256,
  size_bytes, captured_at, uploaded_at, due_at, flagged_at, legal_hold, created_at`;

export const evidenceById = defineSql<[string], EvidenceRow>(`
  SELECT ${EVIDENCE_COLUMNS} FROM app.cur_evidence WHERE id = $1::uuid`);

/** Every row of a delivery in evidence order: stored photos by server receipt time, then the pending rows. */
export const evidenceOfDelivery = defineSql<[string], EvidenceRow>(`
  SELECT ${EVIDENCE_COLUMNS} FROM app.cur_evidence WHERE delivery_id = $1::uuid
   ORDER BY uploaded_at NULLS LAST, created_at, id`);

/** §9.1: rows of a delivery and stage (index `(delivery_id, stage)`), for the per-stage maximum. */
export const evidenceCountOfStage = defineSql<[string, EvidenceStage], { n: number }>(`
  SELECT count(*)::int AS n FROM app.cur_evidence WHERE delivery_id = $1::uuid AND stage = $2`);

/** §9.1, §9.2 step 1: the open (PENDING) slot of a handover stage, the oldest first. */
export const openSlotOfStage = defineSql<[string, EvidenceStage], EvidenceRow>(`
  SELECT ${EVIDENCE_COLUMNS} FROM app.cur_evidence
   WHERE delivery_id = $1::uuid AND stage = $2 AND status = 'PENDING'
   ORDER BY id LIMIT 1`);

/**
 * §9.1 (OP-12): one PENDING slot of a handover stage, opened at verification. $1 id, $2 now, $3 delivery, $4 stage,
 * $5 uploader type, $6 uploader id, $7 due_at.
 */
export const insertEvidenceSlot = defineSql<
  [string, Date, string, EvidenceStage, string, string | null, Date | null]
>(`
  INSERT INTO app.cur_evidence
    (id, created_at, updated_at, delivery_id, stage, uploaded_by_actor_type, uploaded_by_actor_id, due_at, status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6::uuid, $7::timestamptz, 'PENDING')`);

/**
 * §9.2 step 1: the upload request's facts on a PENDING row (a retry overwrites them; the object of a failed attempt is
 * gone). $1 id, $2 now, $3 object key, $4 sha256, $5 size, $6 captured_at.
 */
export const setUploadRequest = defineSql<
  [string, Date, string, Buffer, number, Date],
  { id: string }
>(`
  UPDATE app.cur_evidence
     SET object_key = $3, sha256 = $4, size_bytes = $5, captured_at = $6::timestamptz,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING'
  RETURNING id::text`);

/**
 * §9.2 step 3: PENDING → STORED with the server receipt time, only for the object and checksum that were verified.
 * No row back = completed meanwhile (or the client asked for a new URL). $1 id, $2 now, $3 object key, $4 sha256.
 */
export const markStored = defineSql<[string, Date, string, Uint8Array], { uploaded_at: Date }>(`
  UPDATE app.cur_evidence
     SET status = 'STORED', uploaded_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING' AND object_key = $3 AND sha256 = $4
  RETURNING uploaded_at`);

/** §9.3: due handover slots (index `cur_evidence_photo_due_idx`). $1 now, $2 limit. */
export const duePhotoIds = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.cur_evidence
   WHERE status = 'PENDING' AND flagged_at IS NULL AND due_at <= $1::timestamptz
     AND stage IN ('PICKUP', 'DELIVERY', 'RETURN')
   ORDER BY due_at LIMIT $2`);

/** §9.3: the flag, once per slot (no row back = stored, flagged or not yet due). $1 id, $2 now. */
export const markFlagged = defineSql<[string, Date], { id: string; stage: EvidenceStage }>(`
  UPDATE app.cur_evidence
     SET flagged_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING' AND flagged_at IS NULL AND due_at <= $2::timestamptz
     AND stage IN ('PICKUP', 'DELIVERY', 'RETURN')
  RETURNING id::text, stage`);

/** §9.5: STORED → INTEGRITY_FAILED (no row back = already failed, or not stored). $1 id, $2 now. */
export const markIntegrityFailed = defineSql<[string, Date], { delivery_id: string }>(`
  UPDATE app.cur_evidence
     SET status = 'INTEGRITY_FAILED', updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'STORED'
  RETURNING delivery_id::text`);

/** §9.5: the evidence row behind an object key (the integrity sweep reports by key). */
export const evidenceByObjectKey = defineSql<[string], { id: string; status: EvidenceStatus }>(`
  SELECT id::text, status FROM app.cur_evidence WHERE object_key = $1`);

/**
 * §9.5 integrity sample: STORED evidence whose id falls in today's rolling bucket ($1 bucket of $2), every STORED object
 * under legal hold or of a delivery with an open exception (the custody support case, OP-18), and — when that is fewer
 * than $3 — a random top-up from the rest. INTEGRITY_FAILED rows are not sampled again.
 */
export const integritySample = defineSql<
  [number, number, number],
  { object_key: string; sha256: Uint8Array }
>(`
  WITH stored AS (
    SELECT e.id, e.object_key, e.sha256, e.legal_hold, d.status AS delivery_status
      FROM app.cur_evidence e JOIN app.cur_delivery d ON d.id = e.delivery_id
     WHERE e.status = 'STORED' AND e.object_key IS NOT NULL AND e.sha256 IS NOT NULL
  ), picked AS (
    SELECT id FROM stored
     WHERE legal_hold OR delivery_status = 'EXCEPTION'
        OR mod(hashtextextended(id::text, 0) & 9223372036854775807, $2::bigint) = $1::bigint
  ), topped AS (
    SELECT id FROM picked
    UNION
    (SELECT id FROM stored WHERE id NOT IN (SELECT id FROM picked) ORDER BY random()
      LIMIT greatest(0, $3::int - (SELECT count(*) FROM picked)::int))
  )
  SELECT s.object_key, s.sha256 FROM stored s JOIN topped t ON t.id = s.id ORDER BY s.id`);

/** §9.4, §9.6: one `cur_evidence_access` per photo reached by staff. $1 id, $2 now, $3 evidence, $4 staff, $5 reason, $6 note. */
export const insertEvidenceAccess = defineSql<
  [string, Date, string, string, string, string | null]
>(`
  INSERT INTO app.cur_evidence_access (id, created_at, evidence_id, staff_user_id, reason_code, note)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4::uuid, $5, $6)`);

/** §9.6 step 2: the delivery's custody events for the manifest (ids, types, times, flags). */
export const custodyEventsOfDelivery = defineSql<
  [string],
  {
    type: string;
    verified_at: Date | null;
    claimed_at: Date | null;
    flags: string[];
    created_at: Date;
  }
>(`
  SELECT type, verified_at, claimed_at, flags, created_at FROM app.cur_custody_event
   WHERE delivery_id = $1::uuid ORDER BY created_at, id`);
