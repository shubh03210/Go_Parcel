// Raw SQL on `idn_session` (access spec §3.4, §5; schema §3.2, §5.6). Every time is a parameter from the injected
// clock (platform spec §3.2). Rotation is one conditional UPDATE, no explicit lock (access spec §2.4). Covered by
// test/access/sessions.test.ts.
import { defineSql } from '../../../platform/db/index.js';

/**
 * A new session row (§5.2). $1 id, $2 now, $3 subject_type, $4 user_id, $5 staff_user_id, $6 family_id,
 * $7 parent_session_id, $8 refresh_token_hmac, $9 idle_expires_at, $10 absolute_expires_at,
 * $11 user_agent_hash, $12 ip_hmac.
 */
export const insertSession = defineSql<
  [
    string,
    Date,
    string,
    string | null,
    string | null,
    string,
    string | null,
    Buffer,
    Date,
    Date,
    Buffer | null,
    Buffer | null,
  ]
>(`
  INSERT INTO app.idn_session
    (id, created_at, updated_at, subject_type, user_id, staff_user_id, family_id, parent_session_id,
     refresh_token_hmac, idle_expires_at, absolute_expires_at, last_used_at, user_agent_hash, ip_hmac)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4::uuid, $5::uuid, $6::uuid, $7::uuid,
          $8, $9::timestamptz, $10::timestamptz, $2::timestamptz, $11, $12)`);

export interface SessionRow {
  readonly id: string;
  readonly subject_type: string;
  readonly user_id: string | null;
  readonly staff_user_id: string | null;
  readonly family_id: string;
  readonly idle_expires_at: Date;
  readonly absolute_expires_at: Date;
  readonly last_used_at: Date | null;
  readonly rotated_at: Date | null;
  readonly revoked_at: Date | null;
}

const SESSION_COLUMNS = `s.id::text AS id, s.subject_type, s.user_id::text AS user_id,
  s.staff_user_id::text AS staff_user_id, s.family_id::text AS family_id, s.idle_expires_at,
  s.absolute_expires_at, s.last_used_at, s.rotated_at, s.revoked_at`;

/** The session a refresh token belongs to (§5.2). $1 refresh_token_hmac. */
export const sessionByRefreshHmac = defineSql<[Buffer], SessionRow>(`
  SELECT ${SESSION_COLUMNS} FROM app.idn_session s WHERE s.refresh_token_hmac = $1`);

/**
 * Rotation (§5.2; schema §3.2): marks the presented session rotated, only if it is still the family's open
 * row. 0 rows = it was rotated or revoked meanwhile (a concurrent refresh) → reuse. $1 id, $2 now.
 */
export const rotateSession = defineSql<[string, Date]>(`
  UPDATE app.idn_session
     SET rotated_at = $2::timestamptz, last_used_at = $2::timestamptz,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND rotated_at IS NULL AND revoked_at IS NULL`);

/**
 * Revokes every not-yet-revoked row of a family (§5.2 reuse, §5.3 logout), rotated ones included, so an access
 * token that still names a rotated row stops working too. $1 family_id, $2 now, $3 reason.
 */
export const revokeFamily = defineSql<[string, Date, string], { id: string }>(`
  UPDATE app.idn_session
     SET revoked_at = $2::timestamptz, revoke_reason = $3, updated_at = $2::timestamptz,
         version = version + 1
   WHERE family_id = $1::uuid AND revoked_at IS NULL
  RETURNING id::text AS id`);

/** Revokes every session of a user (§5.3: logout-all, suspension, phone change, recovery). $1 user_id. */
export const revokeUserSessions = defineSql<[string, Date, string], { id: string }>(`
  UPDATE app.idn_session
     SET revoked_at = $2::timestamptz, revoke_reason = $3, updated_at = $2::timestamptz,
         version = version + 1
   WHERE user_id = $1::uuid AND revoked_at IS NULL
  RETURNING id::text AS id`);

/** Revokes every session of a staff user (§6.2: role removal, `ADMIN`). $1 staff_user_id. */
export const revokeStaffSessions = defineSql<[string, Date, string], { id: string }>(`
  UPDATE app.idn_session
     SET revoked_at = $2::timestamptz, revoke_reason = $3, updated_at = $2::timestamptz,
         version = version + 1
   WHERE staff_user_id = $1::uuid AND revoked_at IS NULL
  RETURNING id::text AS id`);

export interface UserSessionStateRow {
  readonly family_id: string;
  readonly user_id: string;
  readonly created_at: Date;
  readonly absolute_expires_at: Date;
  readonly revoked_at: Date | null;
  readonly status: string;
}

/** The revocation check of a user request (§5.4 step 3), with the account status for the guard (§11.3). */
export const userSessionState = defineSql<[string], UserSessionStateRow>(`
  SELECT s.family_id::text AS family_id, s.user_id::text AS user_id, s.created_at, s.absolute_expires_at,
         s.revoked_at, u.status
    FROM app.idn_session s JOIN app.idn_user u ON u.id = s.user_id
   WHERE s.id = $1::uuid AND s.subject_type = 'USER'`);

export interface StaffSessionStateRow {
  readonly family_id: string;
  readonly staff_user_id: string;
  readonly idle_expires_at: Date;
  readonly absolute_expires_at: Date;
  readonly last_used_at: Date | null;
  readonly revoked_at: Date | null;
  readonly status: string;
}

/** The revocation check of a staff request (§5.4 step 3): a direct read, never cached (arch §8.1). */
export const staffSessionState = defineSql<[string], StaffSessionStateRow>(`
  SELECT s.family_id::text AS family_id, s.staff_user_id::text AS staff_user_id, s.idle_expires_at,
         s.absolute_expires_at, s.last_used_at, s.revoked_at, st.status
    FROM app.idn_session s JOIN app.idn_staff_user st ON st.id = s.staff_user_id
   WHERE s.id = $1::uuid AND s.subject_type = 'STAFF'`);

/**
 * Staff idle slide (§5.4 step 3): at most once a minute, only while the session is open and not idle-expired.
 * $1 id, $2 now, $3 new idle_expires_at, $4 now − 1 minute.
 */
export const slideStaffIdle = defineSql<[string, Date, Date, Date]>(`
  UPDATE app.idn_session
     SET idle_expires_at = LEAST($3::timestamptz, absolute_expires_at), last_used_at = $2::timestamptz,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND revoked_at IS NULL AND idle_expires_at > $2::timestamptz
     AND (last_used_at IS NULL OR last_used_at <= $4::timestamptz)`);

/** `last_seen_at` at most once a day (access spec §9.2), at login and at refresh. $1 user_id, $2 now. */
export const touchLastSeen = defineSql<[string, Date]>(`
  UPDATE app.idn_user
     SET last_seen_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid
     AND (last_seen_at IS NULL OR last_seen_at < $2::timestamptz - interval '1 day')`);

/** Status of a staff user (refresh refuses DISABLED, §5.2). */
export const staffUserStatus = defineSql<[string], { status: string }>(`
  SELECT status FROM app.idn_staff_user WHERE id = $1::uuid`);

/** Active role grants of a staff user (re-read on refresh, §6.2). */
export const activeStaffRoles = defineSql<[string], { role: string }>(`
  SELECT role FROM app.idn_staff_role_grant
   WHERE staff_user_id = $1::uuid AND revoked_at IS NULL
   ORDER BY role`);
