// SQL of `ntf_notification` and `ntf_template` (comms spec §2, §5). Every time is a parameter (platform spec §3.2).
import { defineSql } from '../../../platform/db/index.js';

/** The columns comms works with (never a phone, a name or a body: there are none). */
export interface NotificationRow {
  readonly id: string;
  readonly recipient_type: string;
  readonly user_id: string | null;
  readonly delivery_id: string | null;
  readonly event_id: string;
  readonly template_code: string;
  readonly params: unknown;
  readonly channel: string;
  readonly status: string;
  readonly attempts: number;
  readonly provider_message_id: string | null;
  readonly deep_link_path: string | null;
  readonly updated_at: Date;
}

const COLUMNS = `id::text AS id, recipient_type, user_id::text AS user_id, delivery_id::text AS delivery_id, event_id::text AS event_id, template_code,
  params, channel, status, attempts, provider_message_id, deep_link_path, updated_at`;

/**
 * One notification row (§5.1, §5.3): inserted only if the (event, template, channel, recipient) is new; returns the
 * id when it was. $1 id, $2 now, $3 recipient_key, $4 user_id, $5 event_id, $6 template_code, $7 params, $8 channel,
 * $9 status, $10 deep_link_path, $11 sent_at.
 */
export const insertNotification = defineSql<
  [
    string,
    Date,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string | null,
    Date | null,
  ],
  { id: string }
>(`
  INSERT INTO app.ntf_notification
    (id, created_at, updated_at, recipient_type, recipient_key, user_id, event_id, template_code, params, channel,
     status, attempts, deep_link_path, sent_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, 'USER', $3, $4::uuid, $5::uuid, $6, $7::jsonb, $8, $9, 0, $10,
          $11::timestamptz)
  ON CONFLICT (event_id, template_code, channel, recipient_key) DO NOTHING
  RETURNING id::text AS id`);

/**
 * A recipient's WhatsApp row (§6.2; custody spec §4.5; P6-02): `recipient:<deliveryId>` as key and deep link, no user.
 * $1 id, $2 now, $3 delivery_id, $4 event_id, $5 template_code, $6 params.
 */
export const insertRecipientNotification = defineSql<
  [string, Date, string, string, string, string],
  { id: string }
>(`
  INSERT INTO app.ntf_notification
    (id, created_at, updated_at, recipient_type, recipient_key, delivery_id, event_id, template_code, params, channel,
     status, attempts, deep_link_path)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, 'RECIPIENT', 'recipient:' || $3::text, $3::uuid, $4::uuid, $5,
          $6::jsonb, 'WHATSAPP', 'QUEUED', 0, 'recipient:' || $3::text)
  ON CONFLICT (event_id, template_code, channel, recipient_key) DO NOTHING
  RETURNING id::text AS id`);

/** Locks one row (§5.4 step 1, §5.5, §5.7). */
export const lockNotification = defineSql<[string], NotificationRow>(`
  SELECT ${COLUMNS} FROM app.ntf_notification WHERE id = $1::uuid FOR UPDATE`);

/** §5.4 step 2: the attempt is counted before the provider call. $1 id, $2 attempts, $3 now. */
export const startAttempt = defineSql<[string, number, Date]>(`
  UPDATE app.ntf_notification SET attempts = $2, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);

/** Accepted by the provider. $1 id, $2 provider_message_id, $3 now. */
export const markSent = defineSql<[string, string, Date]>(`
  UPDATE app.ntf_notification
     SET status = 'SENT', provider_message_id = $2, sent_at = $3::timestamptz, updated_at = $3::timestamptz,
         version = version + 1
   WHERE id = $1::uuid`);

/**
 * The attempt failed before or at the provider (FAILED or DEAD): the latest attempt has no message id, so the
 * column is cleared. $1 id, $2 status, $3 now.
 */
export const markAttemptFailed = defineSql<[string, string, Date]>(`
  UPDATE app.ntf_notification
     SET status = $2, provider_message_id = NULL, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);

/** A status change that keeps the message id (delivery report, §5.7; dead on re-check, §5.5). $1 id, $2 status, $3 now. */
export const setStatus = defineSql<[string, string, Date]>(`
  UPDATE app.ntf_notification SET status = $2, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid`);

/** Re-queued by the sweeper (§5.5): the time restarts the stale-QUEUED clock. $1 id, $2 now. */
export const touch = defineSql<[string, Date]>(`
  UPDATE app.ntf_notification SET updated_at = $2::timestamptz, version = version + 1 WHERE id = $1::uuid`);

/**
 * Due rows of `comms.sweep-retry` (§5.5), oldest first: FAILED rows whose backoff ended, and QUEUED rows whose send
 * job never ran. $1 now, $2 stale-QUEUED cutoff, $3 backoff base in minutes, $4 limit.
 */
export const listRetryDue = defineSql<[Date, Date, number, number], { id: string }>(`
  SELECT id::text AS id FROM app.ntf_notification
   WHERE status IN ('QUEUED', 'FAILED')
     AND updated_at <= $1::timestamptz
     AND ((status = 'FAILED'
           AND updated_at <= $1::timestamptz
                             - make_interval(mins => ($3 * power(2, greatest(attempts - 1, 0)))::int))
          OR (status = 'QUEUED' AND updated_at <= $2::timestamptz))
   ORDER BY updated_at, id
   LIMIT $4`);

/** The active template rows of one code and channel, every language (§3.3). */
export const activeTemplates = defineSql<
  [string, string],
  { language: string; provider_template_id: string | null }
>(`
  SELECT language, provider_template_id FROM app.ntf_template
   WHERE code = $1 AND channel = $2 AND active`);

/** `purgeExpired` (OP-15): at most $2 rows created before $1; returns the count deleted. */
export const purgeNotifications = defineSql<[Date, number], { n: number }>(`
  WITH gone AS (
    DELETE FROM app.ntf_notification
     WHERE id IN (SELECT id FROM app.ntf_notification WHERE created_at < $1::timestamptz LIMIT $2)
    RETURNING 1)
  SELECT count(*)::int AS n FROM gone`);

/** Orphan check `comms.ntf-notification-user` (§2.3; platform spec §5.7): user ids access does not know. */
export const USER_ORPHAN_CHECK = {
  name: 'comms.ntf-notification-user',
  sql: `SELECT n.id FROM app.ntf_notification n
         WHERE n.user_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM app.idn_v_user_status u WHERE u.user_id = n.user_id)`,
} as const;
