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

/**
 * Who may open and lift each restriction reason (access spec §3.2; arch §8.1; PRD §3.5, PD-58): `DUES` only the
 * system (money's dues policy), `RELIABILITY` opened by the system (marketplace threshold) and lifted by staff,
 * `RISK` opened by the system (trust rules) or staff and lifted by staff, `STAFF` only staff.
 */
export const RESTRICTION_ACTORS = {
  DUES: { open: ['SYSTEM'], lift: ['SYSTEM'] },
  RELIABILITY: { open: ['SYSTEM'], lift: ['STAFF'] },
  RISK: { open: ['SYSTEM', 'STAFF'], lift: ['STAFF'] },
  STAFF: { open: ['STAFF'], lift: ['STAFF'] },
} as const satisfies Record<
  RestrictionReason,
  { open: readonly RestrictionActorType[]; lift: readonly RestrictionActorType[] }
>;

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

/** Lifetime of an access JWT (access spec §5.1, §15; arch §8.1 "about 10 min"). */
export const ACCESS_TOKEN_TTL_SECONDS = 600;

/** Lifetime of a step token: selfie step, staff TOTP enrolment (access spec §5.1, OP-9). */
export const STEP_TOKEN_TTL_SECONDS = 600;

/** Absolute lifetime of a staff session (access spec OP-14 (b)) [PROPOSED]. */
export const STAFF_SESSION_MAX_HOURS = 12;

/**
 * Staff TOTP enrolment window (access spec §6.1 step 3, OP-14 (a)): a staff member may enrol only within this
 * many hours after their first role grant was approved (or after the seed); later a senior administrator must
 * reset the enrolment (a later command).
 */
export const TOTP_ENROLMENT_WINDOW_HOURS = 72;

/**
 * Staff TOTP parameters (schema §3.3; RFC 6238 defaults that every authenticator app supports): SHA-1, six digits,
 * 30-second steps, accepted within ±1 step; the issuer shown in the app.
 */
export const STAFF_TOTP = {
  issuer: 'GoParcel',
  algorithm: 'SHA1',
  digits: 6,
  periodSeconds: 30,
  window: 1,
  secretBytes: 20,
} as const;

/**
 * JWT `typ` claim (access spec §5.1, OP-9): `user` and `staff` access tokens; `step` tokens are refused by every
 * route except the step routes of access spec §11.
 */
export const TOKEN_TYPES = ['user', 'staff', 'step'] as const;
export type TokenType = (typeof TOKEN_TYPES)[number];

/** Legal texts a user accepts (access spec §7.3; PRIV-001); `usr_consent.kind` minus MARKETING. */
export const LEGAL_DOCUMENT_KINDS = ['TERMS', 'PRIVACY', 'WHATSAPP', 'KYC_PURPOSE'] as const;
export type LegalDocumentKind = (typeof LEGAL_DOCUMENT_KINDS)[number];

/** A legal text's version: its publication date, so versions order as strings. */
export const LEGAL_VERSION = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Current version of each legal text, and the oldest version that still counts as accepted (access spec §7.3,
 * OP-18). A material change raises `minimumAccepted` in a reviewed pull request; users whose latest accepted
 * version is older are listed in `reconsent[]`.
 */
export const LEGAL_DOCUMENTS: Readonly<
  Record<LegalDocumentKind, { readonly current: string; readonly minimumAccepted: string }>
> = {
  TERMS: { current: '2026-12-01', minimumAccepted: '2026-12-01' },
  PRIVACY: { current: '2026-12-01', minimumAccepted: '2026-12-01' },
  WHATSAPP: { current: '2026-12-01', minimumAccepted: '2026-12-01' },
  KYC_PURPOSE: { current: '2026-12-01', minimumAccepted: '2026-12-01' },
};

/**
 * Version recorded on a `MARKETING` consent row (access spec §7.2): the text of the marketing opt-in switch on
 * `/settings/notifications`. Marketing is not a legal text with a minimum, so it is never in `reconsent[]`.
 */
export const MARKETING_CONSENT_VERSION = '2026-12-01';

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

/**
 * `kyc_record.outcome_reason` on REJECTED (access spec §15). The provider reasons, plus the manual-review ones of
 * KYC-002 (access spec §8.7, backoffice OP-10): `DUPLICATE_IDENTITY`, `SUSPECTED_FRAUD`, `OTHER` (staff reject) and
 * `RESUBMISSION_REQUESTED` (staff asked for a new submission; no retry counted).
 */
export const KYC_OUTCOME_REASONS = [
  'DOCUMENT_UNREADABLE',
  'FACE_MISMATCH',
  'LIVENESS_FAILED',
  'UNDER_AGE',
  'PROVIDER_REJECTED',
  'DUPLICATE_IDENTITY',
  'SUSPECTED_FRAUD',
  'OTHER',
  'RESUBMISSION_REQUESTED',
] as const;
export type KycOutcomeReason = (typeof KYC_OUTCOME_REASONS)[number];

/** Staff decisions on an IN_REVIEW KYC record (KYC-002; access spec §8.7; backoffice spec §8.1). */
export const KYC_REVIEW_DECISIONS = ['APPROVE', 'REJECT', 'REQUEST_RESUBMISSION'] as const;
export type KycReviewDecision = (typeof KYC_REVIEW_DECISIONS)[number];

/**
 * Reasons of a staff reject (backoffice spec §8.1): stored as `outcome_reason`; one retry counted, and
 * `DUPLICATE_IDENTITY` / `SUSPECTED_FRAUD` use every retry (no self-service retry; support path, OP-10).
 */
export const KYC_REVIEW_REJECT_REASONS = [
  'DOCUMENT_UNREADABLE',
  'FACE_MISMATCH',
  'DUPLICATE_IDENTITY',
  'UNDER_AGE',
  'SUSPECTED_FRAUD',
  'OTHER',
] as const satisfies readonly KycOutcomeReason[];
export type KycReviewRejectReason = (typeof KYC_REVIEW_REJECT_REASONS)[number];

/** Staff reject reasons that leave no self-service retry (backoffice OP-10). */
export const KYC_FINAL_REJECT_REASONS = [
  'DUPLICATE_IDENTITY',
  'SUSPECTED_FRAUD',
] as const satisfies readonly KycReviewRejectReason[];

/**
 * Reasons of a staff request for resubmission (backoffice spec §8.1): the record becomes REJECTED with
 * `outcome_reason = RESUBMISSION_REQUESTED` and no retry counted; the reason is kept in the state event and audit.
 */
export const KYC_RESUBMISSION_REASONS = [
  'DOCUMENT_UNREADABLE',
  'FACE_UNCLEAR',
  'WRONG_DOCUMENT',
  'OTHER',
] as const;
export type KycResubmissionReason = (typeof KYC_RESUBMISSION_REASONS)[number];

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

/** Why a KYC record went to IN_REVIEW (access spec §3.5, §8.3, §13.1 `access.kyc.in_review`). */
export const KYC_IN_REVIEW_CAUSES = [
  'INCONCLUSIVE',
  'NAME_UNREADABLE',
  'DUPLICATE_IDENTITY',
] as const;
export type KycInReviewCause = (typeof KYC_IN_REVIEW_CAUSES)[number];

/** Re-match purposes of `access.rematch.*` (access spec §8.6): every attempt purpose except `KYC`. */
export const KYC_REMATCH_PURPOSES = [
  'RECYCLED_REMATCH',
  'RECOVERY_REMATCH',
  'PHONE_CHANGE_REMATCH',
  'BENEFICIARY_REMATCH',
] as const satisfies readonly KycAttemptPurpose[];
export type KycRematchPurpose = (typeof KYC_REMATCH_PURPOSES)[number];

/**
 * Re-match purposes of the selfie step `POST /auth/recovery/selfie` (access spec §9.1, §9.3): a recycled number with
 * KYC (after a `LOGIN` verify), logged-out recovery (`RECOVERY`) and logged-in phone change (`PHONE_CHANGE`).
 */
export const SELFIE_STEP_PURPOSES = [
  'RECYCLED_REMATCH',
  'RECOVERY_REMATCH',
  'PHONE_CHANGE_REMATCH',
] as const satisfies readonly KycRematchPurpose[];
export type SelfieStepPurpose = (typeof SELFIE_STEP_PURPOSES)[number];

/** Why a recovery or recycled-number re-match ended without access (access spec §9, §13.1). */
export const REMATCH_FAILURE_CAUSES = ['NO_MATCH', 'NO_KYC_ON_FILE'] as const;
export type RematchFailureCause = (typeof REMATCH_FAILURE_CAUSES)[number];

/** Statuses a reinstatement or the last lift leads to (access spec §3.1, §9.4, §13.1 `access.user.reinstated`). */
export const REINSTATED_STATUSES = [
  'ACTIVE',
  'RESTRICTED',
] as const satisfies readonly UserStatus[];
export type ReinstatedStatus = (typeof REINSTATED_STATUSES)[number];

/** Outcomes a tester picks on the Stage A selfie stub panel (`/kyc/selfie`; access spec §8.1, §9). */
export const SELFIE_STUB_OUTCOMES = ['MATCH', 'NO_MATCH'] as const;
export type SelfieStubOutcome = (typeof SELFIE_STUB_OUTCOMES)[number];

/**
 * The action that sent the user to KYC and resumes on VERIFIED (access spec §8.4, OP-12; App Flow §3.3 "KYC
 * needed": Publish a parcel or a trip, Request, Send offer, Accept, Accept offer).
 */
export const KYC_RESUME_ACTIONS = [
  'PUBLISH_PARCEL',
  'PUBLISH_TRIP',
  'REQUEST',
  'SEND_OFFER',
  'ACCEPT',
  'ACCEPT_OFFER',
] as const;
export type KycResumeAction = (typeof KYC_RESUME_ACTIONS)[number];

/**
 * Outcomes a tester picks on the Stage A stub panel (`/kyc/verify`; access spec §8.1, OP-16). `DUPLICATE` uses one
 * fixed stub identity: the first account to verify with it passes, every later account is a duplicate.
 * `PROVIDER_DOWN` answers `503 KYC_UNAVAILABLE` and changes nothing.
 */
export const KYC_STUB_OUTCOMES = [
  'PASS',
  'INCONCLUSIVE',
  'FAIL',
  'DUPLICATE',
  'UNDER_AGE',
  'PROVIDER_DOWN',
] as const;
export type KycStubOutcome = (typeof KYC_STUB_OUTCOMES)[number];

/**
 * `access.compareLegalName(userId, candidate)` (access spec §14, v1.7; network spec OP-11): how a name read from a
 * document (a ticket, a driving licence) compares with the KYC legal name, which never leaves access. NOT_PRESENT:
 * the candidate is empty (the document shows no name); NO_KYC_NAME: the user has no verified legal name on file.
 */
export const LEGAL_NAME_COMPARISONS = ['MATCH', 'MISMATCH', 'NOT_PRESENT', 'NO_KYC_NAME'] as const;
export type LegalNameComparison = (typeof LEGAL_NAME_COMPARISONS)[number];
