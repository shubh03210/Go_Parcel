-- Access module tables (P2-01; schema §5; docs/approved/modules/access.md §2).
-- Prisma-generated DDL first, then the objects Prisma cannot express (each listed in raw-objects.yaml), then the
-- read views (schema §11) and the grants (platform spec §2.2). Value lists are packages/contracts/src/access.ts.

-- CreateTable
CREATE TABLE "app"."idn_user" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "phone_enc" BYTEA,
    "phone_hmac" BYTEA,
    "phone_last4" TEXT,
    "status" TEXT NOT NULL,
    "status_reason" TEXT,
    "last_seen_at" TIMESTAMPTZ,
    "phone_changed_at" TIMESTAMPTZ,
    "beneficiary_changed_at" TIMESTAMPTZ,
    "deletion_requested_at" TIMESTAMPTZ,
    "deletion_due_at" TIMESTAMPTZ,
    "deleted_at" TIMESTAMPTZ,
    "phone_released_at" TIMESTAMPTZ,

    CONSTRAINT "idn_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."idn_restriction" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "user_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "opened_at" TIMESTAMPTZ NOT NULL,
    "opened_by_actor_type" TEXT NOT NULL,
    "opened_by_actor_id" UUID,
    "note" TEXT,
    "lifted_at" TIMESTAMPTZ,
    "lifted_by_actor_type" TEXT,
    "lifted_by_actor_id" UUID,

    CONSTRAINT "idn_restriction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."usr_profile" (
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "display_first_name" TEXT,
    "last_name_initial" TEXT,
    "language" TEXT NOT NULL DEFAULT 'en',
    "email_enc" BYTEA,
    "email_hmac" BYTEA,
    "email_verified_at" TIMESTAMPTZ,
    "emergency_contact_name_enc" BYTEA,
    "emergency_contact_phone_enc" BYTEA,
    "whatsapp_opt_in" BOOLEAN NOT NULL DEFAULT false,
    "whatsapp_opt_in_at" TIMESTAMPTZ,
    "whatsapp_opt_in_version" TEXT,
    "marketing_opt_in" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "usr_profile_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "app"."idn_sensitive_access" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "viewer_actor_type" TEXT NOT NULL,
    "viewer_actor_id" UUID,
    "purpose" TEXT NOT NULL,

    CONSTRAINT "idn_sensitive_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."usr_consent" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "accepted" BOOLEAN NOT NULL,
    "ip_hmac" BYTEA,

    CONSTRAINT "usr_consent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."usr_saved_recipient" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "user_id" UUID NOT NULL,
    "name_enc" BYTEA NOT NULL,
    "phone_enc" BYTEA NOT NULL,
    "phone_hmac" BYTEA NOT NULL,
    "last_used_at" TIMESTAMPTZ,

    CONSTRAINT "usr_saved_recipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."idn_otp_challenge" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "phone_hmac" BYTEA NOT NULL,
    "purpose" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'WHATSAPP',
    "code_hmac" BYTEA NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "max_attempts" SMALLINT NOT NULL,
    "consumed_at" TIMESTAMPTZ,
    "locked_at" TIMESTAMPTZ,
    "superseded_at" TIMESTAMPTZ,
    "delivery_failed_at" TIMESTAMPTZ,
    "ip_hmac" BYTEA,
    "device_hash" BYTEA,
    "user_id" UUID,
    "context_ref" TEXT,

    CONSTRAINT "idn_otp_challenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."idn_session" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "subject_type" TEXT NOT NULL,
    "user_id" UUID,
    "staff_user_id" UUID,
    "family_id" UUID NOT NULL,
    "parent_session_id" UUID,
    "refresh_token_hmac" BYTEA NOT NULL,
    "idle_expires_at" TIMESTAMPTZ NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ NOT NULL,
    "last_used_at" TIMESTAMPTZ,
    "rotated_at" TIMESTAMPTZ,
    "revoked_at" TIMESTAMPTZ,
    "revoke_reason" TEXT,
    "device_label" TEXT,
    "user_agent_hash" BYTEA,
    "ip_hmac" BYTEA,

    CONSTRAINT "idn_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."idn_staff_user" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "name" TEXT NOT NULL,
    "phone_enc" BYTEA NOT NULL,
    "phone_hmac" BYTEA NOT NULL,
    "email_enc" BYTEA,
    "totp_secret_enc" BYTEA,
    "totp_enrolled_at" TIMESTAMPTZ,
    "totp_last_step" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "last_login_at" TIMESTAMPTZ,

    CONSTRAINT "idn_staff_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."idn_staff_role_grant" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "staff_user_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "granted_by" UUID,
    "approved_by" UUID,
    "approval_id" UUID,
    "granted_at" TIMESTAMPTZ NOT NULL,
    "revoked_at" TIMESTAMPTZ,
    "revoked_by" UUID,

    CONSTRAINT "idn_staff_role_grant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."kyc_record" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "user_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NOT_STARTED',
    "method" TEXT,
    "legal_name_enc" BYTEA,
    "dob_enc" BYTEA,
    "doc_type" TEXT,
    "doc_last4" TEXT,
    "provider" TEXT,
    "provider_ref" TEXT,
    "face_score_bp" INTEGER,
    "dedup_key_hmac" BYTEA,
    "pan_enc" BYTEA,
    "pan_last4" TEXT,
    "retries_used" SMALLINT NOT NULL DEFAULT 0,
    "outcome_reason" TEXT,
    "decided_by_staff_id" UUID,
    "verified_at" TIMESTAMPTZ,
    "reverify_requested_at" TIMESTAMPTZ,

    CONSTRAINT "kyc_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."kyc_attempt" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "kyc_record_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "context_ref" TEXT,
    "provider_session_ref" TEXT,
    "status" TEXT NOT NULL DEFAULT 'STARTED',
    "face_score_bp" INTEGER,
    "failure_reason" TEXT,
    "completed_at" TIMESTAMPTZ,

    CONSTRAINT "kyc_attempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."kyc_face_reference" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "kyc_record_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "provider_template_ref" TEXT,
    "image_object_key" TEXT,
    "retained_until" TIMESTAMPTZ,

    CONSTRAINT "kyc_face_reference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."kyc_dedup_signal" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "kyc_record_id" UUID NOT NULL,
    "signal_type" TEXT NOT NULL,
    "signal_hmac" BYTEA NOT NULL,
    "matched_kyc_record_id" UUID,

    CONSTRAINT "kyc_dedup_signal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."idn_state_event" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "cause" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "request_id" TEXT NOT NULL,

    CONSTRAINT "idn_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."kyc_state_event" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "cause" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "request_id" TEXT NOT NULL,

    CONSTRAINT "kyc_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idn_restriction_user_id_idx" ON "app"."idn_restriction"("user_id");

-- CreateIndex
CREATE INDEX "usr_profile_email_hmac_idx" ON "app"."usr_profile"("email_hmac");

-- CreateIndex
CREATE INDEX "idn_sensitive_access_user_id_created_at_idx" ON "app"."idn_sensitive_access"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "usr_consent_user_id_kind_created_at_idx" ON "app"."usr_consent"("user_id", "kind", "created_at");

-- CreateIndex
CREATE INDEX "usr_saved_recipient_user_id_idx" ON "app"."usr_saved_recipient"("user_id");

-- CreateIndex
CREATE INDEX "usr_saved_recipient_phone_hmac_idx" ON "app"."usr_saved_recipient"("phone_hmac");

-- CreateIndex
CREATE INDEX "idn_otp_challenge_user_id_idx" ON "app"."idn_otp_challenge"("user_id");

-- CreateIndex
CREATE INDEX "idn_otp_challenge_expires_at_idx" ON "app"."idn_otp_challenge"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idn_session_refresh_token_hmac_key" ON "app"."idn_session"("refresh_token_hmac");

-- CreateIndex
CREATE INDEX "idn_session_family_id_idx" ON "app"."idn_session"("family_id");

-- CreateIndex
CREATE INDEX "idn_session_parent_session_id_idx" ON "app"."idn_session"("parent_session_id");

-- CreateIndex
CREATE UNIQUE INDEX "idn_staff_user_phone_hmac_key" ON "app"."idn_staff_user"("phone_hmac");

-- CreateIndex
CREATE INDEX "idn_staff_role_grant_staff_user_id_idx" ON "app"."idn_staff_role_grant"("staff_user_id");

-- CreateIndex
CREATE INDEX "idn_staff_role_grant_granted_by_idx" ON "app"."idn_staff_role_grant"("granted_by");

-- CreateIndex
CREATE INDEX "idn_staff_role_grant_approved_by_idx" ON "app"."idn_staff_role_grant"("approved_by");

-- CreateIndex
CREATE INDEX "idn_staff_role_grant_revoked_by_idx" ON "app"."idn_staff_role_grant"("revoked_by");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_record_user_id_key" ON "app"."kyc_record"("user_id");

-- CreateIndex
CREATE INDEX "kyc_record_decided_by_staff_id_idx" ON "app"."kyc_record"("decided_by_staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_attempt_provider_session_ref_key" ON "app"."kyc_attempt"("provider_session_ref");

-- CreateIndex
CREATE INDEX "kyc_attempt_kyc_record_id_created_at_idx" ON "app"."kyc_attempt"("kyc_record_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_face_reference_kyc_record_id_key" ON "app"."kyc_face_reference"("kyc_record_id");

-- CreateIndex
CREATE INDEX "kyc_dedup_signal_kyc_record_id_idx" ON "app"."kyc_dedup_signal"("kyc_record_id");

-- CreateIndex
CREATE INDEX "kyc_dedup_signal_matched_kyc_record_id_idx" ON "app"."kyc_dedup_signal"("matched_kyc_record_id");

-- CreateIndex
CREATE INDEX "kyc_dedup_signal_signal_type_signal_hmac_idx" ON "app"."kyc_dedup_signal"("signal_type", "signal_hmac");

-- CreateIndex
CREATE INDEX "idn_state_event_aggregate_id_created_at_idx" ON "app"."idn_state_event"("aggregate_id", "created_at");

-- CreateIndex
CREATE INDEX "kyc_state_event_aggregate_id_created_at_idx" ON "app"."kyc_state_event"("aggregate_id", "created_at");

-- AddForeignKey
ALTER TABLE "app"."idn_restriction" ADD CONSTRAINT "idn_restriction_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."usr_profile" ADD CONSTRAINT "usr_profile_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."idn_sensitive_access" ADD CONSTRAINT "idn_sensitive_access_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."usr_consent" ADD CONSTRAINT "usr_consent_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."usr_saved_recipient" ADD CONSTRAINT "usr_saved_recipient_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."idn_otp_challenge" ADD CONSTRAINT "idn_otp_challenge_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."idn_session" ADD CONSTRAINT "idn_session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."idn_session" ADD CONSTRAINT "idn_session_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."idn_session" ADD CONSTRAINT "idn_session_parent_session_id_fkey" FOREIGN KEY ("parent_session_id") REFERENCES "app"."idn_session"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."idn_staff_role_grant" ADD CONSTRAINT "idn_staff_role_grant_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."idn_staff_role_grant" ADD CONSTRAINT "idn_staff_role_grant_granted_by_fkey" FOREIGN KEY ("granted_by") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."idn_staff_role_grant" ADD CONSTRAINT "idn_staff_role_grant_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."idn_staff_role_grant" ADD CONSTRAINT "idn_staff_role_grant_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."kyc_record" ADD CONSTRAINT "kyc_record_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."kyc_record" ADD CONSTRAINT "kyc_record_decided_by_staff_id_fkey" FOREIGN KEY ("decided_by_staff_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."kyc_attempt" ADD CONSTRAINT "kyc_attempt_kyc_record_id_fkey" FOREIGN KEY ("kyc_record_id") REFERENCES "app"."kyc_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."kyc_face_reference" ADD CONSTRAINT "kyc_face_reference_kyc_record_id_fkey" FOREIGN KEY ("kyc_record_id") REFERENCES "app"."kyc_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."kyc_dedup_signal" ADD CONSTRAINT "kyc_dedup_signal_kyc_record_id_fkey" FOREIGN KEY ("kyc_record_id") REFERENCES "app"."kyc_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."kyc_dedup_signal" ADD CONSTRAINT "kyc_dedup_signal_matched_kyc_record_id_fkey" FOREIGN KEY ("matched_kyc_record_id") REFERENCES "app"."kyc_record"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------
-- Raw objects (raw-objects.yaml)
-- ---------------------------------------------------------------------------------------------------------

-- Partial indexes (schema §5; access spec §2.1)
CREATE UNIQUE INDEX "idn_user_phone_hmac_active_key" ON "app"."idn_user" ("phone_hmac") WHERE "status" <> 'DELETED';
CREATE UNIQUE INDEX "idn_restriction_one_open_key" ON "app"."idn_restriction" ("user_id", "reason") WHERE "lifted_at" IS NULL;
CREATE UNIQUE INDEX "idn_otp_challenge_one_open_key" ON "app"."idn_otp_challenge" ("phone_hmac", "purpose")
  WHERE "consumed_at" IS NULL AND "locked_at" IS NULL AND "superseded_at" IS NULL;
CREATE INDEX "idn_session_user_active_idx" ON "app"."idn_session" ("user_id") WHERE "revoked_at" IS NULL;
CREATE INDEX "idn_session_staff_active_idx" ON "app"."idn_session" ("staff_user_id") WHERE "revoked_at" IS NULL;
CREATE UNIQUE INDEX "idn_staff_role_grant_one_active_key" ON "app"."idn_staff_role_grant" ("staff_user_id", "role")
  WHERE "revoked_at" IS NULL;
CREATE UNIQUE INDEX "kyc_record_dedup_verified_key" ON "app"."kyc_record" ("dedup_key_hmac") WHERE "status" = 'VERIFIED';

-- CHECK constraints (value lists: packages/contracts/src/access.ts, permissions.ts STAFF_ROLES, actors.ts)
ALTER TABLE "app"."idn_user"
  ADD CONSTRAINT "idn_user_status_chk" CHECK ("status" IN ('ACTIVE', 'RESTRICTED', 'SUSPENDED', 'PENDING_DELETION', 'DELETED')),
  ADD CONSTRAINT "idn_user_deletion_dates_chk" CHECK (("deletion_requested_at" IS NULL) = ("deletion_due_at" IS NULL)),
  ADD CONSTRAINT "idn_user_phone_chk" CHECK ("phone_hmac" IS NOT NULL OR "phone_released_at" IS NOT NULL OR "status" = 'DELETED');

ALTER TABLE "app"."idn_restriction"
  ADD CONSTRAINT "idn_restriction_reason_chk" CHECK ("reason" IN ('DUES', 'RELIABILITY', 'RISK', 'STAFF')),
  ADD CONSTRAINT "idn_restriction_opened_by_chk" CHECK ("opened_by_actor_type" IN ('SYSTEM', 'STAFF')),
  ADD CONSTRAINT "idn_restriction_lifted_by_chk" CHECK ("lifted_by_actor_type" IS NULL OR "lifted_by_actor_type" IN ('SYSTEM', 'STAFF')),
  ADD CONSTRAINT "idn_restriction_lifted_chk" CHECK (("lifted_at" IS NULL) = ("lifted_by_actor_type" IS NULL)),
  ADD CONSTRAINT "idn_restriction_opened_staff_chk" CHECK ("opened_by_actor_type" <> 'STAFF' OR "opened_by_actor_id" IS NOT NULL),
  ADD CONSTRAINT "idn_restriction_lifted_staff_chk" CHECK ("lifted_by_actor_type" IS DISTINCT FROM 'STAFF' OR "lifted_by_actor_id" IS NOT NULL),
  -- DUES is system-only in the database too (PD-58)
  ADD CONSTRAINT "idn_restriction_dues_system_chk"
    CHECK ("reason" <> 'DUES' OR ("opened_by_actor_type" = 'SYSTEM' AND COALESCE("lifted_by_actor_type", 'SYSTEM') = 'SYSTEM'));

ALTER TABLE "app"."usr_profile"
  ADD CONSTRAINT "usr_profile_language_chk" CHECK ("language" IN ('en', 'hi')),
  ADD CONSTRAINT "usr_profile_first_name_chk"
    CHECK ("display_first_name" IS NULL OR char_length("display_first_name") BETWEEN 2 AND 40);

ALTER TABLE "app"."idn_sensitive_access"
  ADD CONSTRAINT "idn_sensitive_access_kind_chk" CHECK ("kind" IN ('CONTACT_DECRYPT', 'STAFF_REVEAL')),
  ADD CONSTRAINT "idn_sensitive_access_viewer_chk" CHECK ("viewer_actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM', 'PROVIDER'));

ALTER TABLE "app"."usr_consent"
  ADD CONSTRAINT "usr_consent_kind_chk" CHECK ("kind" IN ('TERMS', 'PRIVACY', 'WHATSAPP', 'KYC_PURPOSE', 'MARKETING'));

ALTER TABLE "app"."idn_otp_challenge"
  ADD CONSTRAINT "idn_otp_challenge_purpose_chk"
    CHECK ("purpose" IN ('LOGIN', 'STAFF_LOGIN', 'RECOVERY', 'PHONE_CHANGE', 'BENEFICIARY_CHANGE', 'DELETION', 'CODE_REGEN')),
  ADD CONSTRAINT "idn_otp_challenge_channel_chk" CHECK ("channel" IN ('WHATSAPP')),
  ADD CONSTRAINT "idn_otp_challenge_attempts_chk" CHECK ("attempts" BETWEEN 0 AND "max_attempts"),
  ADD CONSTRAINT "idn_otp_challenge_one_end_chk" CHECK (num_nonnulls("consumed_at", "locked_at", "superseded_at") <= 1);

ALTER TABLE "app"."idn_session"
  ADD CONSTRAINT "idn_session_subject_type_chk" CHECK ("subject_type" IN ('USER', 'STAFF')),
  ADD CONSTRAINT "idn_session_subject_chk"
    CHECK ((("subject_type" = 'USER') = ("user_id" IS NOT NULL)) AND (("subject_type" = 'STAFF') = ("staff_user_id" IS NOT NULL))),
  ADD CONSTRAINT "idn_session_revoked_chk" CHECK (("revoked_at" IS NULL) = ("revoke_reason" IS NULL)),
  ADD CONSTRAINT "idn_session_revoke_reason_chk"
    CHECK ("revoke_reason" IS NULL OR "revoke_reason" IN ('LOGOUT', 'LOGOUT_ALL', 'REUSE', 'SUSPENDED', 'PHONE_CHANGE', 'RECOVERY', 'ADMIN'));

ALTER TABLE "app"."idn_staff_user"
  ADD CONSTRAINT "idn_staff_user_status_chk" CHECK ("status" IN ('ACTIVE', 'DISABLED')),
  ADD CONSTRAINT "idn_staff_user_totp_chk" CHECK ("totp_enrolled_at" IS NULL OR "totp_secret_enc" IS NOT NULL);

ALTER TABLE "app"."idn_staff_role_grant"
  ADD CONSTRAINT "idn_staff_role_grant_role_chk" CHECK ("role" IN ('SUPPORT', 'OPS', 'FINANCE', 'SENIOR_ADMIN')),
  -- Two people for every grant except the seed, where both are NULL (access spec OP-14)
  ADD CONSTRAINT "idn_staff_role_grant_two_people_chk" CHECK ("granted_by" IS NULL OR "granted_by" <> "approved_by");

ALTER TABLE "app"."kyc_record"
  ADD CONSTRAINT "kyc_record_status_chk"
    CHECK ("status" IN ('NOT_STARTED', 'PENDING', 'IN_REVIEW', 'VERIFIED', 'REJECTED', 'REVERIFY_REQUIRED')),
  ADD CONSTRAINT "kyc_record_method_chk"
    CHECK ("method" IS NULL OR "method" IN ('DIGILOCKER', 'OFFLINE_EKYC', 'DRIVING_LICENCE', 'VOTER_ID', 'PASSPORT')),
  ADD CONSTRAINT "kyc_record_face_score_chk" CHECK ("face_score_bp" BETWEEN 0 AND 10000),
  ADD CONSTRAINT "kyc_record_retries_chk" CHECK ("retries_used" >= 0),
  ADD CONSTRAINT "kyc_record_doc_last4_chk" CHECK ("doc_last4" IS NULL OR "doc_last4" ~ '^[0-9A-Z]{4}$');

ALTER TABLE "app"."kyc_attempt"
  ADD CONSTRAINT "kyc_attempt_purpose_chk"
    CHECK ("purpose" IN ('KYC', 'RECYCLED_REMATCH', 'RECOVERY_REMATCH', 'PHONE_CHANGE_REMATCH', 'BENEFICIARY_REMATCH')),
  ADD CONSTRAINT "kyc_attempt_status_chk"
    CHECK ("status" IN ('STARTED', 'SUBMITTED', 'PASSED', 'INCONCLUSIVE', 'FAILED', 'ERROR')),
  ADD CONSTRAINT "kyc_attempt_face_score_chk" CHECK ("face_score_bp" BETWEEN 0 AND 10000);

ALTER TABLE "app"."kyc_face_reference"
  ADD CONSTRAINT "kyc_face_reference_kind_chk" CHECK ("kind" IN ('PROVIDER_TEMPLATE', 'ENCRYPTED_IMAGE')),
  ADD CONSTRAINT "kyc_face_reference_template_chk" CHECK (("kind" = 'PROVIDER_TEMPLATE') = ("provider_template_ref" IS NOT NULL)),
  ADD CONSTRAINT "kyc_face_reference_image_chk" CHECK (("kind" = 'ENCRYPTED_IMAGE') = ("image_object_key" IS NOT NULL));

ALTER TABLE "app"."kyc_dedup_signal"
  ADD CONSTRAINT "kyc_dedup_signal_type_chk" CHECK ("signal_type" IN ('PROVIDER_TOKEN', 'DOC_HMAC', 'NAME_DOB_FACE'));

ALTER TABLE "app"."idn_state_event"
  ADD CONSTRAINT "idn_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM', 'PROVIDER'));
ALTER TABLE "app"."kyc_state_event"
  ADD CONSTRAINT "kyc_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM', 'PROVIDER'));

-- Append-only triggers (platform spec §2.3; access spec §2.2)
CREATE TRIGGER "idn_sensitive_access_append_only" BEFORE UPDATE OR DELETE ON "app"."idn_sensitive_access"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "usr_consent_append_only" BEFORE UPDATE OR DELETE ON "app"."usr_consent"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "kyc_dedup_signal_append_only" BEFORE UPDATE OR DELETE ON "app"."kyc_dedup_signal"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "idn_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."idn_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "kyc_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."kyc_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();

-- Read views (schema §11; access spec §2.3): ids and non-personal facts only
CREATE VIEW "app"."idn_v_user_status" AS
SELECT u."id" AS "user_id",
       u."status",
       u."status_reason",
       ARRAY(SELECT r."reason" FROM "app"."idn_restriction" r
              WHERE r."user_id" = u."id" AND r."lifted_at" IS NULL
              ORDER BY r."opened_at", r."reason") AS "open_reasons",
       u."phone_changed_at",
       u."beneficiary_changed_at"
  FROM "app"."idn_user" u;

CREATE VIEW "app"."kyc_v_kyc_status" AS
SELECT k."user_id",
       k."status" AS "kyc_status",
       k."verified_at",
       k."reverify_requested_at"
  FROM "app"."kyc_record" k;

-- ---------------------------------------------------------------------------------------------------------
-- Grants (platform spec §2.2; checked for every table by test T-DB-03)
-- ---------------------------------------------------------------------------------------------------------

-- Mutable tables
GRANT SELECT, INSERT, UPDATE ON
  "app"."idn_user", "app"."idn_restriction", "app"."usr_profile", "app"."usr_saved_recipient",
  "app"."idn_otp_challenge", "app"."idn_session", "app"."idn_staff_user", "app"."idn_staff_role_grant",
  "app"."kyc_record", "app"."kyc_attempt", "app"."kyc_face_reference"
  TO api_rw, worker_rw;

-- Append-only tables
GRANT SELECT, INSERT ON
  "app"."idn_sensitive_access", "app"."usr_consent", "app"."kyc_dedup_signal", "app"."idn_state_event",
  "app"."kyc_state_event"
  TO api_rw, worker_rw;

-- Saved recipients are deleted by the PD-42 reset and on deletion (access spec OP-7; platform spec §2.2)
GRANT DELETE ON "app"."usr_saved_recipient" TO api_rw;

-- Read views
GRANT SELECT ON "app"."idn_v_user_status", "app"."kyc_v_kyc_status" TO api_rw, worker_rw;
