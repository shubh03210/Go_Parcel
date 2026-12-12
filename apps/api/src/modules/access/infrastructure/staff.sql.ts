// Raw SQL on `idn_staff_user` and `idn_staff_role_grant` (access spec §2.1, §6; schema §3.3, §5.7). Every time is
// a parameter from the injected clock (platform spec §3.2). Rows are locked with `db.lockSet` (rank 0.5 / 0.6,
// after the rank-0 approval, access spec §2.4) before these statements change them. Covered by
// test/access/staff.test.ts.
import { defineSql } from '../../../platform/db/index.js';

export interface StaffUserRow {
  readonly id: string;
  readonly status: string;
  readonly totp_secret_enc: Uint8Array | null;
  readonly totp_enrolled_at: Date | null;
  readonly totp_last_step: string | null;
  /** When the first role grant was made (OP-14 (a): the TOTP enrolment window starts here); NULL = none yet. */
  readonly first_granted_at: Date | null;
}

const STAFF_COLUMNS = `s.id::text AS id, s.status, s.totp_secret_enc, s.totp_enrolled_at,
  s.totp_last_step::text AS totp_last_step,
  (SELECT min(g.granted_at) FROM app.idn_staff_role_grant g WHERE g.staff_user_id = s.id) AS first_granted_at`;

/** A staff user by number (§6.1 step 1). $1 phone_hmac. */
export const staffByPhone = defineSql<[Buffer], StaffUserRow>(`
  SELECT ${STAFF_COLUMNS} FROM app.idn_staff_user s WHERE s.phone_hmac = $1`);

/** A staff user by id (lock it first with `lockSet` when it will change). $1 id. */
export const staffById = defineSql<[string], StaffUserRow>(`
  SELECT ${STAFF_COLUMNS} FROM app.idn_staff_user s WHERE s.id = $1::uuid`);

/** `GET /admin/me` (§11.2): name and active roles. $1 id. */
export const staffProfile = defineSql<[string], { name: string; roles: string[] }>(`
  SELECT s.name,
         ARRAY(SELECT g.role FROM app.idn_staff_role_grant g
                WHERE g.staff_user_id = s.id AND g.revoked_at IS NULL ORDER BY g.role) AS roles
    FROM app.idn_staff_user s WHERE s.id = $1::uuid`);

/**
 * A successful sign-in (§6.1 step 2): the TOTP step used (replay guard, schema §3.3) and the login time; also
 * confirms an enrolment when `$4` is true. $1 id, $2 now, $3 step, $4 enrol.
 */
export const recordStaffLogin = defineSql<[string, Date, string, boolean]>(`
  UPDATE app.idn_staff_user
     SET totp_last_step = $3::bigint, last_login_at = $2::timestamptz,
         totp_enrolled_at = CASE WHEN $4::boolean THEN $2::timestamptz ELSE totp_enrolled_at END,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid`);

/**
 * A new, not yet enrolled TOTP secret (§6.1 step 3): replaces any earlier unconfirmed one. $1 id, $2 now,
 * $3 totp_secret_enc. Only while not enrolled.
 */
export const storeTotpSecret = defineSql<[string, Date, Buffer]>(`
  UPDATE app.idn_staff_user
     SET totp_secret_enc = $3, totp_last_step = NULL, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND totp_enrolled_at IS NULL`);

/**
 * `STAFF_CREATE` and the seed (§6.3, §6.4): an ACTIVE staff user without roles. $1 id, $2 now, $3 name,
 * $4 phone_enc, $5 phone_hmac, $6 totp_secret_enc (seed only). Returns nothing when the number exists.
 */
export const insertStaffUser = defineSql<
  [string, Date, string, Buffer, Buffer, Buffer | null],
  { id: string }
>(`
  INSERT INTO app.idn_staff_user (id, created_at, updated_at, name, phone_enc, phone_hmac, totp_secret_enc, status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4, $5, $6, 'ACTIVE')
  ON CONFLICT (phone_hmac) DO NOTHING
  RETURNING id::text AS id`);

/** Active role grants of a staff user, for audit before/after. $1 staff_user_id. */
export const activeGrants = defineSql<[string], { id: string; role: string }>(`
  SELECT id::text AS id, role FROM app.idn_staff_role_grant
   WHERE staff_user_id = $1::uuid AND revoked_at IS NULL ORDER BY role`);

/**
 * A role grant (§6.4 `STAFF_ROLE_GRANT`; seed with NULL grantor, approver and approval, OP-14). $1 id, $2 now,
 * $3 staff_user_id, $4 role, $5 granted_by, $6 approved_by, $7 approval_id.
 */
export const insertGrant = defineSql<
  [string, Date, string, string, string | null, string | null, string | null]
>(`
  INSERT INTO app.idn_staff_role_grant
    (id, created_at, updated_at, staff_user_id, role, granted_by, approved_by, approval_id, granted_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5::uuid, $6::uuid, $7::uuid, $2::timestamptz)`);

/** `STAFF_ROLE_REVOKE` (§6.4): ends the active grant. $1 staff_user_id, $2 role, $3 now, $4 revoked_by. */
export const revokeGrant = defineSql<[string, string, Date, string], { id: string }>(`
  UPDATE app.idn_staff_role_grant
     SET revoked_at = $3::timestamptz, revoked_by = $4::uuid, updated_at = $3::timestamptz,
         version = version + 1
   WHERE staff_user_id = $1::uuid AND role = $2 AND revoked_at IS NULL
  RETURNING id::text AS id`);

/** Number of ACTIVE staff users holding an active grant of `role` (seed check, last-administrator guard). */
export const activeHolders = defineSql<[string], { n: number }>(`
  SELECT count(DISTINCT s.id)::int AS n
    FROM app.idn_staff_role_grant g JOIN app.idn_staff_user s ON s.id = g.staff_user_id
   WHERE g.role = $1 AND g.revoked_at IS NULL AND s.status = 'ACTIVE'`);

/** The STAFF_LOGIN challenge a verify names, read before the transaction for the `totp:staff` bucket. */
export const staffChallengeOwner = defineSql<[string], { context_ref: string | null }>(`
  SELECT context_ref FROM app.idn_otp_challenge WHERE id = $1::uuid AND purpose = 'STAFF_LOGIN'`);

/** The consumed STAFF_LOGIN challenge behind a TOTP enrolment step token. $1 challenge id, $2 context_ref. */
export const consumedStaffChallenge = defineSql<[string, string], { id: string }>(`
  SELECT id::text AS id FROM app.idn_otp_challenge
   WHERE id = $1::uuid AND purpose = 'STAFF_LOGIN' AND context_ref = $2 AND consumed_at IS NOT NULL`);

/** Serialises the seed (§6.3) so two operators cannot both pass the "no senior administrator yet" check. */
export const seedLock = defineSql<[]>(
  `SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('access.staff-seed'))`,
);

/** Serialises senior-administrator removals (access spec §6.4: at least two must remain). */
export const seniorAdminLock = defineSql<[]>(
  `SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('access.senior-admin-count'))`,
);
