// Shipment, declaration, category, sensitive-access and state-event statements (shipments spec §2, §4–§7, §11).
// Time is always a parameter from the injected clock (platform spec §3.2). A shipment row changes only while it is
// locked FOR UPDATE (rank 3, §2.3) or by a conditional statement that re-checks its state.
import type {
  PaymentMethod,
  ShipmentSensitiveAccessKind,
  ShipmentSensitiveField,
  ShipmentStatus,
  SizeClass,
} from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface ShipmentRow {
  id: string;
  sender_id: string;
  status: ShipmentStatus;
  origin_city_id: string | null;
  destination_city_id: string | null;
  size_class: SizeClass | null;
  weight_g: number | null;
  category_id: string | null;
  description: string | null;
  declared_value_paise: number | null;
  fragile: boolean;
  window_start: Date | null;
  window_end: Date | null;
  recipient_name_enc: Uint8Array | null;
  recipient_phone_enc: Uint8Array | null;
  recipient_phone_hmac: Uint8Array | null;
  recipient_is_sender: boolean;
  recipient_consent: boolean;
  payment_method: PaymentMethod | null;
  published_at: Date | null;
  expires_at: Date | null;
  cancelled_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const SHIPMENT_COLUMNS = `id::text, sender_id::text, status, origin_city_id::text, destination_city_id::text,
  size_class, weight_g, category_id::text, description, declared_value_paise, fragile, window_start, window_end,
  recipient_name_enc, recipient_phone_enc, recipient_phone_hmac, recipient_is_sender, recipient_consent,
  payment_method, published_at, expires_at, cancelled_at, created_at, updated_at`;

export const shipmentById = defineSql<[string], ShipmentRow>(`
  SELECT ${SHIPMENT_COLUMNS} FROM app.shp_shipment WHERE id = $1::uuid`);

/** The input columns of a draft (§4.1), in statement order after id and time. */
export type DraftColumns = [
  originCityId: string | null,
  destinationCityId: string | null,
  sizeClass: SizeClass | null,
  weightG: number | null,
  categoryId: string | null,
  description: string | null,
  declaredValuePaise: number | null,
  fragile: boolean,
  windowStart: Date | null,
  windowEnd: Date | null,
  recipientNameEnc: Buffer | null,
  recipientPhoneEnc: Buffer | null,
  recipientPhoneHmac: Buffer | null,
  recipientIsSender: boolean,
  recipientConsent: boolean,
  paymentMethod: PaymentMethod | null,
];

/** $1 id, $2 now, $3 sender, $4 … $19 the draft columns. */
export const insertShipment = defineSql<[string, Date, string, ...DraftColumns]>(`
  INSERT INTO app.shp_shipment
    (id, created_at, updated_at, sender_id, status, origin_city_id, destination_city_id, size_class, weight_g,
     category_id, description, declared_value_paise, fragile, window_start, window_end, recipient_name_enc,
     recipient_phone_enc, recipient_phone_hmac, recipient_is_sender, recipient_consent, payment_method)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, 'DRAFT', $4::uuid, $5::uuid, $6, $7, $8::uuid, $9,
          $10, $11, $12::timestamptz, $13::timestamptz, $14::bytea, $15::bytea, $16::bytea, $17, $18, $19)`);

/** Autosave (§4.1): every input column from the merged draft, only while DRAFT. $1 id, $2 now, $3 … $18. */
export const updateDraft = defineSql<[string, Date, ...DraftColumns], { id: string }>(`
  UPDATE app.shp_shipment
     SET origin_city_id = $3::uuid, destination_city_id = $4::uuid, size_class = $5, weight_g = $6,
         category_id = $7::uuid, description = $8, declared_value_paise = $9, fragile = $10,
         window_start = $11::timestamptz, window_end = $12::timestamptz, recipient_name_enc = $13::bytea,
         recipient_phone_enc = $14::bytea, recipient_phone_hmac = $15::bytea, recipient_is_sender = $16,
         recipient_consent = $17, payment_method = $18, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'DRAFT'
  RETURNING id::text`);

/**
 * A status change (§3): conditional on the status read under the lock. Publish sets `published_at` and
 * `expires_at = window_end` (SHIP-005); withdraw keeps both (§6.1, §7); cancel sets `cancelled_at`.
 * $1 id, $2 from, $3 to, $4 now.
 */
export const transitionShipment = defineSql<
  [string, ShipmentStatus, ShipmentStatus, Date],
  { id: string; expires_at: Date | null }
>(`
  UPDATE app.shp_shipment
     SET status = $3, updated_at = $4::timestamptz, version = version + 1,
         published_at = CASE WHEN $3 = 'OPEN' AND $2 = 'DRAFT' THEN $4::timestamptz ELSE published_at END,
         expires_at = CASE WHEN $3 = 'OPEN' AND $2 = 'DRAFT' THEN window_end ELSE expires_at END,
         cancelled_at = CASE WHEN $3 = 'CANCELLED' THEN $4::timestamptz ELSE cancelled_at END
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text, expires_at`);

/** OPEN → EXPIRED only when due (§6.3; SHIP-005). $1 id, $2 now. */
export const expireShipment = defineSql<[string, Date], { id: string }>(`
  UPDATE app.shp_shipment
     SET status = 'EXPIRED', updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'OPEN' AND expires_at <= $2::timestamptz
  RETURNING id::text`);

/** OPEN parcels whose window ended, oldest first (`shp_shipment_expiry_due_idx`; P4-05 sweeper). */
export const listDueExpire = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.shp_shipment
   WHERE status = 'OPEN' AND expires_at <= $1::timestamptz
   ORDER BY expires_at, id
   LIMIT $2`);

/** §6.3 `listIdsBySender` (marketplace OP-6, P4-07): a sender's parcels in the given statuses (index sender_id, status). */
export const shipmentIdsBySender = defineSql<[string, string[]], { id: string }>(`
  SELECT id::text FROM app.shp_shipment
   WHERE sender_id = $1::uuid AND status = ANY($2::text[])
   ORDER BY id`);

/** One `shp_state_event` row per transition (§3; aggregate type `shipment`, §2.1). */
export const insertShipmentStateEvent = defineSql<
  [
    string,
    Date,
    string,
    ShipmentStatus | null,
    ShipmentStatus,
    string,
    string,
    string | null,
    string,
  ]
>(`
  INSERT INTO app.shp_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, 'shipment', $3::uuid, $4, $5, $6, $7, $8::uuid, $9)`);

/** One row per successful publish (§5.1; schema "one per publish"). */
export const insertDeclaration = defineSql<[string, Date, string, string, Buffer, Buffer | null]>(`
  INSERT INTO app.shp_declaration (id, created_at, shipment_id, text_version, typed_name_enc, ip_hmac, signed_at)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5::bytea, $6::bytea, $2::timestamptz)`);

export const latestDeclaration = defineSql<[string], { signed_at: Date }>(`
  SELECT signed_at FROM app.shp_declaration WHERE shipment_id = $1::uuid
   ORDER BY signed_at DESC, id DESC LIMIT 1`);

export interface ShipmentListRow {
  id: string;
  status: ShipmentStatus;
  origin_city_id: string | null;
  destination_city_id: string | null;
  size_class: SizeClass | null;
  window_end: Date | null;
  expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * Own parcels, newest first, after the cursor ($3 created_at, $4 id; NULL for the first page). $2 the status, or
 * NULL for every status except CANCELLED (OP-19: a deleted draft is hidden from the default list). $5 limit.
 */
export const listShipments = defineSql<
  [string, ShipmentStatus | null, Date | null, string | null, number],
  ShipmentListRow
>(`
  SELECT id::text, status, origin_city_id::text, destination_city_id::text, size_class, window_end, expires_at,
         created_at, updated_at
    FROM app.shp_shipment
   WHERE sender_id = $1::uuid
     AND (CASE WHEN $2::text IS NULL THEN status <> 'CANCELLED' ELSE status = $2::text END)
     AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid))
   ORDER BY created_at DESC, id DESC
   LIMIT $5`);

export interface CategoryRow {
  id: string;
  code: string;
  name: string;
  name_hi: string | null;
  prohibited: boolean;
  active: boolean;
}

export const allCategories = defineSql<[], CategoryRow>(`
  SELECT id::text, code, name, name_hi, prohibited, active FROM app.shp_category ORDER BY name, id`);

export const categoryById = defineSql<[string], CategoryRow>(`
  SELECT id::text, code, name, name_hi, prohibited, active FROM app.shp_category WHERE id = $1::uuid`);

/**
 * Never-published drafts untouched since the cutoff (§7.1; `shp_shipment_draft_retention_idx`), oldest first.
 * $1 cutoff, $2 limit.
 */
export const listDraftRetentionDue = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.shp_shipment
   WHERE status = 'DRAFT' AND published_at IS NULL AND updated_at < $1::timestamptz
   ORDER BY updated_at, id
   LIMIT $2`);

/** Deletes one never-published draft if it is still due (§7.1: re-checked at delete). $1 id, $2 cutoff. */
export const deleteRetentionDraft = defineSql<[string, Date], { id: string }>(`
  DELETE FROM app.shp_shipment
   WHERE id = $1::uuid AND status = 'DRAFT' AND published_at IS NULL AND updated_at < $2::timestamptz
  RETURNING id::text`);

/** PD-42 reset (§7.2): every never-published draft of the user. */
export const deleteResetDrafts = defineSql<[string], { id: string }>(`
  DELETE FROM app.shp_shipment
   WHERE sender_id = $1::uuid AND status = 'DRAFT' AND published_at IS NULL
  RETURNING id::text`);

/** One row per decrypted field (§11.2; arch §8.13). */
export const insertShipmentSensitiveAccess = defineSql<
  [
    string,
    Date,
    string,
    ShipmentSensitiveAccessKind,
    ShipmentSensitiveField,
    string,
    string | null,
    string,
  ]
>(`
  INSERT INTO app.shp_sensitive_access
    (id, created_at, shipment_id, kind, field, viewer_actor_type, viewer_actor_id, purpose)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, $6, $7::uuid, $8)`);

/**
 * Recipient data of finished parcels (§11.3; schema §10): CLOSED, EXPIRED and CANCELLED parcels, and drafts that
 * were published once, untouched since the cutoff. $1 cutoff, $2 now.
 */
export const anonymiseRecipients = defineSql<[Date, Date], { id: string }>(`
  UPDATE app.shp_shipment
     SET recipient_name_enc = NULL, recipient_phone_enc = NULL, recipient_phone_hmac = NULL,
         updated_at = $2::timestamptz, version = version + 1
   WHERE (status IN ('CLOSED', 'EXPIRED', 'CANCELLED') OR (status = 'DRAFT' AND published_at IS NOT NULL))
     AND updated_at < $1::timestamptz
     AND (recipient_name_enc IS NOT NULL OR recipient_phone_enc IS NOT NULL)
  RETURNING id::text`);
