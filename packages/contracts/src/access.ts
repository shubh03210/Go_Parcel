// Access module value lists (identity, profile, KYC): Database Schema §5; docs/approved/modules/access.md §2,
// §3. Each list is exactly a CHECK constraint in the P2-01 migration; the database test compares them, so
// the code and the database cannot drift apart. Staff roles live in permissions.ts (STAFF_ROLES).

/** `idn_user.status` (schema §5.1; architecture §7.1). Separate from the KYC status (BR-01). */
export const USER_STATUSES = [
  'ACTIVE',
  'RESTRICTED',
  'SUSPENDED',
  'PENDING_DELETION',
  'DELETED',
] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/** `idn_restriction.reason` (schema §5.1a, PD-58). `DUES` is opened and lifted only by the system. */
export const RESTRICTION_REASONS = ['DUES', 'RELIABILITY', 'RISK', 'STAFF'] as const;
export type RestrictionReason = (typeof RESTRICTION_REASONS)[number];

/** Who opens or lifts a restriction (schema §5.1a). */
export const RESTRICTION_ACTOR_TYPES = ['SYSTEM', 'STAFF'] as const;
export type RestrictionActorType = (typeof RESTRICTION_ACTOR_TYPES)[number];

/** `idn_user.status_reason` while SUSPENDED (access spec OP-23). */
export const SUSPENSION_REASONS = ['RISK', 'RELIABILITY', 'DISPUTE', 'STAFF'] as const;
export type SuspensionReason = (typeof SUSPENSION_REASONS)[number];

/** `idn_otp_challenge.purpose` (schema §5.5; access spec §4.4). */
export const OTP_PURPOSES = [
  'LOGIN',
  'STAFF_LOGIN',
  'RECOVERY',
  'PHONE_CHANGE',
  'BENEFICIARY_CHANGE',
  'DELETION',
  'CODE_REGEN',
] as const;
export type OtpPurpose = (typeof OTP_PURPOSES)[number];

/**
 * Minimum duration of every OTP request response (access spec §4.1, §15): known and unknown numbers, sent or
 * refused, all answer after at least this long, so timing reveals nothing (AUTH-001) [PROPOSED].
 */
export const OTP_REQUEST_MIN_MS = 600;

/** `idn_otp_challenge.channel`: WhatsApp only (PD-59, AD-38); the column stays so a channel can be added. */
export const OTP_CHANNELS = ['WHATSAPP'] as const;
export type OtpChannel = (typeof OTP_CHANNELS)[number];

/** `idn_session.subject_type` (schema §5.6). */
export const SESSION_SUBJECT_TYPES = ['USER', 'STAFF'] as const;
export type SessionSubjectType = (typeof SESSION_SUBJECT_TYPES)[number];

/** `idn_session.revoke_reason` (schema §5.6). */
export const SESSION_REVOKE_REASONS = [
  'LOGOUT',
  'LOGOUT_ALL',
  'REUSE',
  'SUSPENDED',
  'PHONE_CHANGE',
  'RECOVERY',
  'ADMIN',
] as const;
export type SessionRevokeReason = (typeof SESSION_REVOKE_REASONS)[number];

/** `idn_staff_user.status` (schema §5.7). */
export const STAFF_USER_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type StaffUserStatus = (typeof STAFF_USER_STATUSES)[number];

/** `idn_sensitive_access.kind` (schema §5.2a; architecture §8.13). */
export const SENSITIVE_ACCESS_KINDS = ['CONTACT_DECRYPT', 'STAFF_REVEAL'] as const;
export type SensitiveAccessKind = (typeof SENSITIVE_ACCESS_KINDS)[number];

/** `usr_consent.kind` (schema §5.3; PRIV-001). */
export const CONSENT_KINDS = ['TERMS', 'PRIVACY', 'WHATSAPP', 'KYC_PURPOSE', 'MARKETING'] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

/** `usr_profile.language` (NOTIF-001: English and Hindi). */
export const LANGUAGES = ['en', 'hi'] as const;
export type Language = (typeof LANGUAGES)[number];

/** `kyc_record.status` (schema §5.8; architecture §7.1). */
export const KYC_STATUSES = [
  'NOT_STARTED',
  'PENDING',
  'IN_REVIEW',
  'VERIFIED',
  'REJECTED',
  'REVERIFY_REQUIRED',
] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];

/** `kyc_record.method` (schema §5.8; KYC-001). */
export const KYC_METHODS = [
  'DIGILOCKER',
  'OFFLINE_EKYC',
  'DRIVING_LICENCE',
  'VOTER_ID',
  'PASSPORT',
] as const;
export type KycMethod = (typeof KYC_METHODS)[number];

/** `kyc_record.outcome_reason` on REJECTED (access spec §15). */
export const KYC_OUTCOME_REASONS = [
  'DOCUMENT_UNREADABLE',
  'FACE_MISMATCH',
  'LIVENESS_FAILED',
  'UNDER_AGE',
  'PROVIDER_REJECTED',
] as const;
export type KycOutcomeReason = (typeof KYC_OUTCOME_REASONS)[number];

/** Causes of `access.requireReverify` (access spec §15). */
export const KYC_REVERIFY_CAUSES = ['RISK_FLAG', 'DOCUMENT_EXPIRED', 'OPS_REQUEST'] as const;
export type KycReverifyCause = (typeof KYC_REVERIFY_CAUSES)[number];

/** `kyc_attempt.purpose` (schema §5.9). */
export const KYC_ATTEMPT_PURPOSES = [
  'KYC',
  'RECYCLED_REMATCH',
  'RECOVERY_REMATCH',
  'PHONE_CHANGE_REMATCH',
  'BENEFICIARY_REMATCH',
] as const;
export type KycAttemptPurpose = (typeof KYC_ATTEMPT_PURPOSES)[number];

/** `kyc_attempt.status` (schema §5.9). */
export const KYC_ATTEMPT_STATUSES = [
  'STARTED',
  'SUBMITTED',
  'PASSED',
  'INCONCLUSIVE',
  'FAILED',
  'ERROR',
] as const;
export type KycAttemptStatus = (typeof KYC_ATTEMPT_STATUSES)[number];

/** `kyc_face_reference.kind` (schema §5.9). */
export const FACE_REFERENCE_KINDS = ['PROVIDER_TEMPLATE', 'ENCRYPTED_IMAGE'] as const;
export type FaceReferenceKind = (typeof FACE_REFERENCE_KINDS)[number];

/** `kyc_dedup_signal.signal_type` (schema §5.9). */
export const DEDUP_SIGNAL_TYPES = ['PROVIDER_TOKEN', 'DOC_HMAC', 'NAME_DOB_FACE'] as const;
export type DedupSignalType = (typeof DEDUP_SIGNAL_TYPES)[number];
