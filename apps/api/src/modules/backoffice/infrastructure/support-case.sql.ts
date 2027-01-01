// Support-case statements (custody spec §11, OP-17, OP-29; backoffice spec §2.4; schema §8.4; P6-07). Time is always a
// parameter from the injected clock. A case opened from an event is unique on `source_event_id` (replay-safe with
// `ON CONFLICT DO NOTHING`); message text only in `body_enc`.
import type {
  SupportAuthorType,
  SupportCaseCategory,
  SupportCaseRaisedByType,
  SupportCaseStatus,
} from '@goparcel/contracts';
import { defineSql } from '../../../platform/db/index.js';

export interface SupportCaseRow {
  id: string;
  created_at: Date;
  raised_by_type: SupportCaseRaisedByType;
  user_id: string | null;
  delivery_id: string | null;
  booking_id: string | null;
  trip_id: string | null;
  category: SupportCaseCategory;
  status: SupportCaseStatus;
  assigned_staff_id: string | null;
  resolved_at: Date | null;
}

const COLUMNS = `id::text, created_at, raised_by_type, user_id::text, delivery_id::text, booking_id::text,
  trip_id::text, category, status, assigned_staff_id::text, resolved_at`;

/** $1 id, $2 now, $3 raised by, $4 user, $5 delivery, $6 booking, $7 trip, $8 category, $9 source event. */
export const insertSupportCase = defineSql<
  [
    string,
    Date,
    SupportCaseRaisedByType,
    string | null,
    string | null,
    string | null,
    string | null,
    SupportCaseCategory,
    string | null,
  ],
  { id: string }
>(`
  INSERT INTO app.ops_support_case
    (id, created_at, updated_at, raised_by_type, user_id, delivery_id, booking_id, trip_id, category, status,
     source_event_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8, 'OPEN',
          $9::uuid)
  ON CONFLICT (source_event_id) DO NOTHING
  RETURNING id::text`);

/** $1 id, $2 now, $3 case, $4 author type, $5 author id, $6 body ciphertext. */
export const insertSupportMessage = defineSql<
  [string, Date, string, SupportAuthorType, string | null, Buffer]
>(`
  INSERT INTO app.ops_support_message (id, created_at, case_id, author_type, author_id, body_enc)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5::uuid, $6)`);

export const insertSupportCaseStateEvent = defineSql<
  [
    string,
    Date,
    string,
    SupportCaseStatus | null,
    SupportCaseStatus,
    string,
    string,
    string | null,
    string,
  ]
>(`
  INSERT INTO app.ops_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, 'support_case', $3::uuid, $4, $5, $6, $7, $8::uuid, $9)`);

/**
 * The staff list: $1 delivery (or null), $2 user (or null), $3 statuses (or null = all), $4 cursor time, $5 cursor id
 * (both null for the first page), $6 limit. Newest first.
 */
export const listSupportCases = defineSql<
  [string | null, string | null, string[] | null, Date | null, string | null, number],
  SupportCaseRow
>(`
  SELECT ${COLUMNS} FROM app.ops_support_case
   WHERE ($1::uuid IS NULL OR delivery_id = $1::uuid)
     AND ($2::uuid IS NULL OR user_id = $2::uuid)
     AND ($3::text[] IS NULL OR status = ANY($3::text[]))
     AND ($4::timestamptz IS NULL OR (created_at, id) < ($4::timestamptz, $5::uuid))
   ORDER BY created_at DESC, id DESC
   LIMIT $6`);

export const supportCaseById = defineSql<[string], SupportCaseRow>(`
  SELECT ${COLUMNS} FROM app.ops_support_case WHERE id = $1::uuid`);

export const supportMessagesOf = defineSql<
  [string],
  {
    id: string;
    created_at: Date;
    author_type: SupportAuthorType;
    author_id: string | null;
    body_enc: Buffer;
  }
>(`
  SELECT id::text, created_at, author_type, author_id::text, body_enc
    FROM app.ops_support_message WHERE case_id = $1::uuid ORDER BY created_at, id`);

export const supportCaseHistory = defineSql<
  [string],
  {
    from_status: SupportCaseStatus | null;
    to_status: SupportCaseStatus;
    cause: string;
    actor_type: string;
    created_at: Date;
  }
>(`
  SELECT from_status, to_status, cause, actor_type, created_at
    FROM app.ops_state_event
   WHERE aggregate_type = 'support_case' AND aggregate_id = $1::uuid
   ORDER BY created_at, id`);
