// Match-alert statements (marketplace spec §11; MATCH-005, PD-23; arch §8.3, §11.4). `mtc_alert_log` is append-only;
// `sent_on` is the India (IST) date of the injected clock's instant, so the daily cap resets at IST midnight.
import type { AlertDirection } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

/** §11 step 1: serialises one user's cap count across the alert handlers, until the transaction ends. $1 user. */
export const lockAlertUser = defineSql<[string]>(
  `SELECT pg_advisory_xact_lock(hashtext('match-alert:' || $1::text))`,
);

/** §11 step 2: alerts the user received on the IST date of $2. $1 user, $2 now. */
export const alertsSentToday = defineSql<[string, Date], { sent: number }>(`
  SELECT count(*)::int AS sent
    FROM app.mtc_alert_log
   WHERE user_id = $1::uuid AND sent_on = ($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`);

/**
 * §11 step 3: at most once per (shipment, trip, direction) ever. Returns the row only when it was inserted.
 * $1 id, $2 now, $3 user, $4 shipment, $5 trip, $6 direction.
 */
export const insertAlert = defineSql<
  [string, Date, string, string, string, AlertDirection],
  { id: string }
>(`
  INSERT INTO app.mtc_alert_log (id, created_at, user_id, shipment_id, trip_id, direction, sent_on)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4::uuid, $5::uuid, $6,
          ($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date)
  ON CONFLICT (shipment_id, trip_id, direction) DO NOTHING
  RETURNING id::text`);
