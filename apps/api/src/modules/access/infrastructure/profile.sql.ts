// Raw SQL for the profile, preferences and consents (access spec §7, §9.5, §14; schema §5.2, §5.3). Every time is
// a parameter from the injected clock (platform spec §3.2). Covered by test/access/profile.test.ts.
import { defineSql } from '../../../platform/db/index.js';

export interface MeRow {
  readonly id: string;
  readonly status: string;
  readonly status_reason: string | null;
  readonly phone_last4: string | null;
  readonly deletion_due_at: Date | null;
  readonly display_first_name: string | null;
  readonly last_name_initial: string | null;
  readonly language: string;
  readonly email_enc: Uint8Array | null;
  readonly email_hmac: Uint8Array | null;
  readonly email_verified_at: Date | null;
  readonly emergency_contact_name_enc: Uint8Array | null;
  readonly emergency_contact_phone_enc: Uint8Array | null;
  readonly whatsapp_opt_in: boolean;
  readonly whatsapp_opt_in_at: Date | null;
  readonly whatsapp_opt_in_version: string | null;
  readonly marketing_opt_in: boolean;
  readonly kyc_status: string;
  readonly kyc_retries_used: number;
  readonly kyc_verified_at: Date | null;
}

/** The account with its profile and KYC record (§7.4). No row for an unknown or DELETED account. $1 user_id. */
export const meById = defineSql<[string], MeRow>(`
  SELECT u.id::text AS id, u.status, u.status_reason, u.phone_last4, u.deletion_due_at,
         p.display_first_name, p.last_name_initial, p.language, p.email_enc, p.email_hmac, p.email_verified_at,
         p.emergency_contact_name_enc, p.emergency_contact_phone_enc,
         p.whatsapp_opt_in, p.whatsapp_opt_in_at, p.whatsapp_opt_in_version, p.marketing_opt_in,
         k.status AS kyc_status, k.retries_used::int AS kyc_retries_used, k.verified_at AS kyc_verified_at
    FROM app.idn_user u
    JOIN app.usr_profile p ON p.user_id = u.id
    JOIN app.kyc_record k ON k.user_id = u.id
   WHERE u.id = $1::uuid AND u.status <> 'DELETED'`);

/**
 * Open restriction reasons in banner order (§7.4, App Flow §2.2): DUES, RELIABILITY, then the others by opening
 * time. $1 user_id.
 */
export const openRestrictionReasons = defineSql<[string], { reason: string }>(`
  SELECT reason
    FROM app.idn_restriction
   WHERE user_id = $1::uuid AND lifted_at IS NULL
   ORDER BY CASE reason WHEN 'DUES' THEN 0 WHEN 'RELIABILITY' THEN 1 ELSE 2 END, opened_at, id`);

/** First name (USER-001). $1 user_id, $2 now, $3 display_first_name. */
export const setDisplayFirstName = defineSql<[string, Date, string]>(`
  UPDATE app.usr_profile
     SET display_first_name = $3, updated_at = $2::timestamptz, version = version + 1
   WHERE user_id = $1::uuid`);

/** Email, stored unverified (OP-19); a new address is never verified. $1 user_id, $2 now, $3 email_enc, $4 email_hmac. */
export const setEmail = defineSql<[string, Date, Buffer | null, Buffer | null]>(`
  UPDATE app.usr_profile
     SET email_enc = $3, email_hmac = $4, email_verified_at = NULL,
         updated_at = $2::timestamptz, version = version + 1
   WHERE user_id = $1::uuid`);

/** Emergency contact (USER-001). $1 user_id, $2 now, $3 name_enc, $4 phone_enc. */
export const setEmergencyContact = defineSql<[string, Date, Buffer | null, Buffer | null]>(`
  UPDATE app.usr_profile
     SET emergency_contact_name_enc = $3, emergency_contact_phone_enc = $4,
         updated_at = $2::timestamptz, version = version + 1
   WHERE user_id = $1::uuid`);

/** Language (USER-001, USER-002). $1 user_id, $2 now, $3 language. */
export const setLanguage = defineSql<[string, Date, string]>(`
  UPDATE app.usr_profile
     SET language = $3, updated_at = $2::timestamptz, version = version + 1
   WHERE user_id = $1::uuid`);

/** WhatsApp opt-in with its time and text version (USER-002, §7.2). $1 user_id, $2 now, $3 opt-in, $4 version. */
export const setWhatsappOptIn = defineSql<[string, Date, boolean, string]>(`
  UPDATE app.usr_profile
     SET whatsapp_opt_in = $3, whatsapp_opt_in_at = $2::timestamptz, whatsapp_opt_in_version = $4,
         updated_at = $2::timestamptz, version = version + 1
   WHERE user_id = $1::uuid`);

/** Marketing opt-in (USER-002). $1 user_id, $2 now, $3 opt-in. */
export const setMarketingOptIn = defineSql<[string, Date, boolean]>(`
  UPDATE app.usr_profile
     SET marketing_opt_in = $3, updated_at = $2::timestamptz, version = version + 1
   WHERE user_id = $1::uuid`);

export interface NotificationPreferencesRow {
  readonly user_id: string;
  readonly status: string;
  readonly language: string;
  readonly whatsapp_opt_in: boolean;
  readonly marketing_opt_in: boolean;
}

/** `access.getNotificationPreferences` (§9.5): no decryption. $1 user ids. */
export const notificationPreferences = defineSql<[string[]], NotificationPreferencesRow>(`
  SELECT u.id::text AS user_id, u.status, p.language, p.whatsapp_opt_in, p.marketing_opt_in
    FROM app.idn_user u JOIN app.usr_profile p ON p.user_id = u.id
   WHERE u.id = ANY($1::uuid[])`);

/** `access.getContactForNotification` (§9.5). $1 user_id. */
export const notificationContact = defineSql<
  [string],
  { status: string; phone_enc: Uint8Array | null; language: string }
>(`
  SELECT u.status, u.phone_enc, p.language
    FROM app.idn_user u JOIN app.usr_profile p ON p.user_id = u.id
   WHERE u.id = $1::uuid`);

/**
 * One decryption of a user's contact field (schema §5.2a; arch §8.13). $1 id, $2 now, $3 user_id, $4 kind,
 * $5 field, $6 viewer_actor_type, $7 viewer_actor_id, $8 purpose.
 */
export const insertSensitiveAccess = defineSql<
  [string, Date, string, string, string, string, string | null, string]
>(`
  INSERT INTO app.idn_sensitive_access
    (id, created_at, user_id, kind, field, viewer_actor_type, viewer_actor_id, purpose)
  VALUES ($1::uuid, $2::timestamptz, $3::uuid, $4, $5, $6, $7::uuid, $8)`);

/** `access.getPublicIdentity` (§7.1, §14): what other users see. $1 user_id. */
/** `getPublicIdentities` (access spec §14, OP-9 of the marketplace spec): many users at once. */
export const publicIdentities = defineSql<
  [string[]],
  {
    user_id: string;
    display_first_name: string | null;
    last_name_initial: string | null;
    kyc_status: string | null;
  }
>(`
  SELECT u.id::text AS user_id, p.display_first_name, p.last_name_initial, k.status AS kyc_status
    FROM app.idn_user u
    LEFT JOIN app.usr_profile p ON p.user_id = u.id
    LEFT JOIN app.kyc_record k ON k.user_id = u.id
   WHERE u.id = ANY($1::uuid[]) AND u.status <> 'DELETED'`);

export const publicIdentity = defineSql<
  [string],
  { display_first_name: string | null; last_name_initial: string | null; kyc_status: string }
>(`
  SELECT p.display_first_name, p.last_name_initial, k.status AS kyc_status
    FROM app.idn_user u
    JOIN app.usr_profile p ON p.user_id = u.id
    JOIN app.kyc_record k ON k.user_id = u.id
   WHERE u.id = $1::uuid AND u.status <> 'DELETED'`);
