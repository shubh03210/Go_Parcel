// Travel Partner profile, vehicle and vehicle-document statements (network spec §2.1, §3.3, §8). Time is always a
// parameter from the injected clock (platform spec §3.2). Locks follow rank 2: profile, then vehicle, then its
// documents (arch §7.2, OP-2).
import type {
  VehicleDocumentKind,
  VehicleDocumentStatus,
  VehicleStatus,
} from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface ProfileRow {
  cash_opt_in: boolean;
  cash_opt_in_at: Date | null;
  rules_accepted_at: Date | null;
}

export const profileOf = defineSql<[string], ProfileRow>(`
  SELECT cash_opt_in, cash_opt_in_at, rules_accepted_at FROM app.trv_traveler_profile WHERE user_id = $1::uuid`);

/** $1 user, $2 now. A concurrent creation wins quietly. */
export const insertProfile = defineSql<[string, Date]>(`
  INSERT INTO app.trv_traveler_profile (user_id, created_at, updated_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz)
  ON CONFLICT (user_id) DO NOTHING`);

/** $1 user, $2 now, $3 cash opt-in (null = unchanged), $4 rules accepted. `cash_opt_in_at` marks the first opt-in. */
export const updateProfile = defineSql<[string, Date, boolean | null, boolean]>(`
  UPDATE app.trv_traveler_profile
     SET cash_opt_in = COALESCE($3, cash_opt_in),
         cash_opt_in_at = CASE WHEN $3 IS TRUE THEN COALESCE(cash_opt_in_at, $2::timestamptz) ELSE cash_opt_in_at END,
         rules_accepted_at = CASE WHEN $4 THEN COALESCE(rules_accepted_at, $2::timestamptz) ELSE rules_accepted_at END,
         updated_at = $2::timestamptz, version = version + 1
   WHERE user_id = $1::uuid`);

export interface VehicleRow {
  id: string;
  owner_id: string;
  registration_enc: Uint8Array;
  make_model: string;
  colour: string;
  status: VehicleStatus;
  verified_at: Date | null;
  created_at: Date;
}

const VEHICLE_COLUMNS = `id::text, owner_id::text, registration_enc, make_model, colour, status, verified_at, created_at`;

export const vehicleById = defineSql<[string], VehicleRow>(`
  SELECT ${VEHICLE_COLUMNS} FROM app.trv_vehicle WHERE id = $1::uuid`);

export const vehiclesOfOwner = defineSql<[string], VehicleRow>(`
  SELECT ${VEHICLE_COLUMNS} FROM app.trv_vehicle WHERE owner_id = $1::uuid ORDER BY created_at, id`);

/** $1 id, $2 now, $3 owner, $4 registration_enc, $5 registration_hmac, $6 make_model, $7 colour. */
export const insertVehicle = defineSql<[string, Date, string, Buffer, Buffer, string, string]>(`
  INSERT INTO app.trv_vehicle
    (id, created_at, updated_at, owner_id, registration_enc, registration_hmac, make_model, colour, status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6, $7, 'PENDING')`);

/** Conditional status change (§3.3): $1 id, $2 expected, $3 new, $4 now. `verified_at` set on VERIFIED. */
export const transitionVehicle = defineSql<
  [string, VehicleStatus, VehicleStatus, Date],
  { id: string }
>(`
  UPDATE app.trv_vehicle
     SET status = $3, verified_at = CASE WHEN $3 = 'VERIFIED' THEN $4::timestamptz ELSE verified_at END,
         updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

export const insertVehicleStateEvent = defineSql<
  [string, Date, string, VehicleStatus | null, VehicleStatus, string, string, string | null, string]
>(`
  INSERT INTO app.trv_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, 'trv_vehicle', $3::uuid, $4, $5, $6, $7, $8::uuid, $9)`);

export interface DocumentRow {
  id: string;
  vehicle_id: string;
  kind: VehicleDocumentKind;
  object_key: string;
  number_enc: Uint8Array | null;
  name_on_doc_enc: Uint8Array | null;
  expires_on: string | null;
  status: VehicleDocumentStatus;
  reviewed_by_staff_id: string | null;
  reviewed_at: Date | null;
  created_at: Date;
}

const DOCUMENT_COLUMNS = `id::text, vehicle_id::text, kind, object_key, number_enc, name_on_doc_enc,
  expires_on::text AS expires_on, status, reviewed_by_staff_id::text, reviewed_at, created_at`;

export const documentById = defineSql<[string], DocumentRow>(`
  SELECT ${DOCUMENT_COLUMNS} FROM app.trv_vehicle_document WHERE id = $1::uuid`);

/** The newest submitted (not UPLOADING) document of each kind of the given vehicles (§3.3 "newest"). */
export const newestDocuments = defineSql<[string[]], DocumentRow>(`
  SELECT DISTINCT ON (vehicle_id, kind) ${DOCUMENT_COLUMNS}
    FROM app.trv_vehicle_document
   WHERE vehicle_id = ANY($1::uuid[]) AND status <> 'UPLOADING'
   ORDER BY vehicle_id, kind, created_at DESC, id DESC`);

/** The newest VERIFIED insurance expiry of each vehicle (what trip publish checks, OP-13). */
export const verifiedInsurance = defineSql<
  [string[]],
  { vehicle_id: string; expires_on: string | null }
>(`
  SELECT DISTINCT ON (vehicle_id) vehicle_id::text, expires_on::text AS expires_on
    FROM app.trv_vehicle_document
   WHERE vehicle_id = ANY($1::uuid[]) AND kind = 'INSURANCE' AND status = 'VERIFIED'
   ORDER BY vehicle_id, created_at DESC, id DESC`);

/** $1 id, $2 now, $3 vehicle, $4 kind, $5 object_key, $6 number_enc, $7 name_on_doc_enc, $8 expires_on. */
export const insertDocument = defineSql<
  [string, Date, string, VehicleDocumentKind, string, Buffer | null, Buffer | null, string | null]
>(`
  INSERT INTO app.trv_vehicle_document
    (id, created_at, updated_at, vehicle_id, kind, object_key, number_enc, name_on_doc_enc, expires_on, status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6, $7, $8::date, 'UPLOADING')`);

/** UPLOADING → PENDING after the upload was verified (§8.3 step 2). */
export const submitDocument = defineSql<[string, Date], { id: string }>(`
  UPDATE app.trv_vehicle_document SET status = 'PENDING', updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'UPLOADING'
  RETURNING id::text`);

/** PENDING → VERIFIED | REJECTED by staff (§8.3 step 3): $1 id, $2 status, $3 staff, $4 now. */
export const decideDocument = defineSql<
  [string, 'VERIFIED' | 'REJECTED', string, Date],
  { id: string }
>(`
  UPDATE app.trv_vehicle_document
     SET status = $2, reviewed_by_staff_id = $3::uuid, reviewed_at = $4::timestamptz,
         updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING'
  RETURNING id::text`);

export interface PendingDocumentRow {
  id: string;
  vehicle_id: string;
  owner_id: string;
  kind: VehicleDocumentKind;
  created_at: Date;
}

/** The review queue (OP-14): PENDING documents, oldest first, keyset after ($1 created_at, $2 id). */
export const pendingDocuments = defineSql<
  [Date | null, string | null, number],
  PendingDocumentRow
>(`
  SELECT d.id::text, d.vehicle_id::text, v.owner_id::text, d.kind, d.created_at
    FROM app.trv_vehicle_document d JOIN app.trv_vehicle v ON v.id = d.vehicle_id
   WHERE d.status = 'PENDING'
     AND ($1::timestamptz IS NULL OR (d.created_at, d.id) > ($1::timestamptz, $2::uuid))
   ORDER BY d.created_at, d.id
   LIMIT $3`);
