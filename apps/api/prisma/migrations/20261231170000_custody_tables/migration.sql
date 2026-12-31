-- P6-01: custody tables, the support-case core and the forward FKs (custody spec §2, §11; OP-1, OP-7, OP-11, OP-12,
-- OP-17, OP-36; Database Schema §8.1, §8.4, §9; backoffice spec §2.1). Columns beyond the schema: `cur_delivery`
-- parties, shipment and trip (OP-1), `cur_handover_stage.report_pending_at` (OP-11), `cur_recipient_otp
-- .delivery_failed_at`, the new append table `cur_recipient_report` (OP-7), `ops_support_case.source_event_id`
-- UNIQUE (OP-17), and `ops_review_item.delivery_id` with its FK, index and one open item per type and delivery.
-- `cur_delivery.booking_id` stays FK-less (lower → higher, schema §9.2; orphan check `custody.delivery-booking`).

-- AlterTable
ALTER TABLE "app"."ops_review_item" ADD COLUMN     "delivery_id" UUID;

-- CreateTable
CREATE TABLE "app"."cur_delivery" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "booking_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "traveler_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "exception_cause" TEXT,
    "pickup_stop_id" UUID NOT NULL,
    "delivery_stop_id" UUID NOT NULL,
    "expected_arrival_at" TIMESTAMPTZ NOT NULL,
    "overdue_alerted_at" TIMESTAMPTZ,
    "collection_deadline_at" TIMESTAMPTZ,
    "missed_choice" TEXT,
    "missed_choice_by" TEXT,
    "missed_choice_at" TIMESTAMPTZ,
    "missed_choice_due_at" TIMESTAMPTZ,
    "collection_place_id" UUID,
    "terminal_at" TIMESTAMPTZ,
    "recipient_token_hash" BYTEA NOT NULL,
    "recipient_token_enc" BYTEA NOT NULL,
    "recipient_token_rotated_at" TIMESTAMPTZ,
    "recipient_link_expires_at" TIMESTAMPTZ,
    "early_delivery_flag" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "cur_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_handover_stage" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "delivery_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "round" SMALLINT NOT NULL DEFAULT 1,
    "seat_reveal_at" TIMESTAMPTZ NOT NULL,
    "seat_revealed_at" TIMESTAMPTZ,
    "window_starts_at" TIMESTAMPTZ NOT NULL,
    "approach_30_at" TIMESTAMPTZ,
    "arrived_at" TIMESTAMPTZ,
    "sync_due_at" TIMESTAMPTZ NOT NULL,
    "verified_at" TIMESTAMPTZ,
    "verified_by_side" TEXT,
    "claimed_at" TIMESTAMPTZ,
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "locked_at" TIMESTAMPTZ,
    "regenerated_count" SMALLINT NOT NULL DEFAULT 0,
    "sync_alerted_at" TIMESTAMPTZ,
    "report_pending_at" TIMESTAMPTZ,

    CONSTRAINT "cur_handover_stage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_handover_code" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "handover_stage_id" UUID NOT NULL,
    "side" TEXT NOT NULL,
    "code_enc" BYTEA NOT NULL,
    "code_hmac" BYTEA NOT NULL,
    "ops_issued" BOOLEAN NOT NULL DEFAULT false,
    "ops_expires_at" TIMESTAMPTZ,
    "ops_issued_by_staff_id" UUID,

    CONSTRAINT "cur_handover_code_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_handover_claim" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "handover_stage_id" UUID NOT NULL,
    "claimed_by_party" TEXT NOT NULL,
    "claimed_at" TIMESTAMPTZ,

    CONSTRAINT "cur_handover_claim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_custody_event" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "delivery_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "verified_at" TIMESTAMPTZ,
    "claimed_at" TIMESTAMPTZ,
    "flags" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "cur_custody_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_evidence" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "delivery_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "uploaded_by_actor_type" TEXT NOT NULL,
    "uploaded_by_actor_id" UUID,
    "object_key" TEXT,
    "replica_key" TEXT,
    "sha256" BYTEA,
    "size_bytes" INTEGER,
    "captured_at" TIMESTAMPTZ,
    "uploaded_at" TIMESTAMPTZ,
    "due_at" TIMESTAMPTZ,
    "flagged_at" TIMESTAMPTZ,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "legal_hold" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "cur_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_evidence_access" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "evidence_id" UUID NOT NULL,
    "staff_user_id" UUID NOT NULL,
    "reason_code" TEXT NOT NULL,
    "note" TEXT,

    CONSTRAINT "cur_evidence_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_recipient_otp" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "delivery_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "code_hmac" BYTEA NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "max_attempts" SMALLINT NOT NULL,
    "consumed_at" TIMESTAMPTZ,
    "locked_at" TIMESTAMPTZ,
    "superseded_at" TIMESTAMPTZ,
    "delivery_failed_at" TIMESTAMPTZ,

    CONSTRAINT "cur_recipient_otp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_recipient_session" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "delivery_id" UUID NOT NULL,
    "session_hmac" BYTEA NOT NULL,
    "device_hash" BYTEA,
    "revoked_at" TIMESTAMPTZ,

    CONSTRAINT "cur_recipient_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_sensitive_access" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "delivery_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "viewer_actor_type" TEXT NOT NULL,
    "viewer_actor_id" UUID,
    "purpose" TEXT NOT NULL,

    CONSTRAINT "cur_sensitive_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_recipient_report" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "delivery_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "description_enc" BYTEA NOT NULL,
    "claimed_amount_paise" INTEGER,

    CONSTRAINT "cur_recipient_report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."cur_state_event" (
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

    CONSTRAINT "cur_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ops_support_case" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "raised_by_type" TEXT NOT NULL,
    "user_id" UUID,
    "delivery_id" UUID,
    "booking_id" UUID,
    "trip_id" UUID,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "assigned_staff_id" UUID,
    "resolved_at" TIMESTAMPTZ,
    "source_event_id" UUID,

    CONSTRAINT "ops_support_case_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ops_support_message" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "case_id" UUID NOT NULL,
    "author_type" TEXT NOT NULL,
    "author_id" UUID,
    "body_enc" BYTEA NOT NULL,

    CONSTRAINT "ops_support_message_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cur_delivery_booking_id_key" ON "app"."cur_delivery"("booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "cur_delivery_recipient_token_hash_key" ON "app"."cur_delivery"("recipient_token_hash");

-- CreateIndex
CREATE INDEX "cur_delivery_shipment_id_idx" ON "app"."cur_delivery"("shipment_id");

-- CreateIndex
CREATE INDEX "cur_delivery_trip_id_idx" ON "app"."cur_delivery"("trip_id");

-- CreateIndex
CREATE INDEX "cur_delivery_sender_id_idx" ON "app"."cur_delivery"("sender_id");

-- CreateIndex
CREATE INDEX "cur_delivery_traveler_id_idx" ON "app"."cur_delivery"("traveler_id");

-- CreateIndex
CREATE INDEX "cur_delivery_pickup_stop_id_idx" ON "app"."cur_delivery"("pickup_stop_id");

-- CreateIndex
CREATE INDEX "cur_delivery_delivery_stop_id_idx" ON "app"."cur_delivery"("delivery_stop_id");

-- CreateIndex
CREATE INDEX "cur_delivery_collection_place_id_idx" ON "app"."cur_delivery"("collection_place_id");

-- CreateIndex
CREATE INDEX "cur_delivery_status_updated_at_idx" ON "app"."cur_delivery"("status", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "cur_handover_stage_delivery_id_stage_round_key" ON "app"."cur_handover_stage"("delivery_id", "stage", "round");

-- CreateIndex
CREATE INDEX "cur_handover_code_ops_issued_by_staff_id_idx" ON "app"."cur_handover_code"("ops_issued_by_staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "cur_handover_code_handover_stage_id_side_key" ON "app"."cur_handover_code"("handover_stage_id", "side");

-- CreateIndex
CREATE INDEX "cur_handover_claim_handover_stage_id_idx" ON "app"."cur_handover_claim"("handover_stage_id");

-- CreateIndex
CREATE INDEX "cur_custody_event_delivery_id_created_at_idx" ON "app"."cur_custody_event"("delivery_id", "created_at");

-- CreateIndex
CREATE INDEX "cur_evidence_delivery_id_stage_idx" ON "app"."cur_evidence"("delivery_id", "stage");

-- CreateIndex
CREATE INDEX "cur_evidence_access_evidence_id_idx" ON "app"."cur_evidence_access"("evidence_id");

-- CreateIndex
CREATE INDEX "cur_evidence_access_staff_user_id_idx" ON "app"."cur_evidence_access"("staff_user_id");

-- CreateIndex
CREATE INDEX "cur_recipient_otp_delivery_id_idx" ON "app"."cur_recipient_otp"("delivery_id");

-- CreateIndex
CREATE UNIQUE INDEX "cur_recipient_session_session_hmac_key" ON "app"."cur_recipient_session"("session_hmac");

-- CreateIndex
CREATE INDEX "cur_recipient_session_delivery_id_idx" ON "app"."cur_recipient_session"("delivery_id");

-- CreateIndex
CREATE INDEX "cur_sensitive_access_delivery_id_created_at_idx" ON "app"."cur_sensitive_access"("delivery_id", "created_at");

-- CreateIndex
CREATE INDEX "cur_recipient_report_delivery_id_created_at_idx" ON "app"."cur_recipient_report"("delivery_id", "created_at");

-- CreateIndex
CREATE INDEX "cur_recipient_report_session_id_idx" ON "app"."cur_recipient_report"("session_id");

-- CreateIndex
CREATE INDEX "cur_state_event_aggregate_id_created_at_idx" ON "app"."cur_state_event"("aggregate_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ops_support_case_source_event_id_key" ON "app"."ops_support_case"("source_event_id");

-- CreateIndex
CREATE INDEX "ops_support_case_status_created_at_idx" ON "app"."ops_support_case"("status", "created_at");

-- CreateIndex
CREATE INDEX "ops_support_case_user_id_idx" ON "app"."ops_support_case"("user_id");

-- CreateIndex
CREATE INDEX "ops_support_case_delivery_id_idx" ON "app"."ops_support_case"("delivery_id");

-- CreateIndex
CREATE INDEX "ops_support_case_booking_id_idx" ON "app"."ops_support_case"("booking_id");

-- CreateIndex
CREATE INDEX "ops_support_case_trip_id_idx" ON "app"."ops_support_case"("trip_id");

-- CreateIndex
CREATE INDEX "ops_support_case_assigned_staff_id_idx" ON "app"."ops_support_case"("assigned_staff_id");

-- CreateIndex
CREATE INDEX "ops_support_message_case_id_created_at_idx" ON "app"."ops_support_message"("case_id", "created_at");

-- CreateIndex
CREATE INDEX "ops_review_item_delivery_id_idx" ON "app"."ops_review_item"("delivery_id");

-- AddForeignKey
ALTER TABLE "app"."cur_delivery" ADD CONSTRAINT "cur_delivery_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "app"."shp_shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_delivery" ADD CONSTRAINT "cur_delivery_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_delivery" ADD CONSTRAINT "cur_delivery_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_delivery" ADD CONSTRAINT "cur_delivery_traveler_id_fkey" FOREIGN KEY ("traveler_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_delivery" ADD CONSTRAINT "cur_delivery_pickup_stop_id_fkey" FOREIGN KEY ("pickup_stop_id") REFERENCES "app"."rte_trip_stop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_delivery" ADD CONSTRAINT "cur_delivery_delivery_stop_id_fkey" FOREIGN KEY ("delivery_stop_id") REFERENCES "app"."rte_trip_stop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_delivery" ADD CONSTRAINT "cur_delivery_collection_place_id_fkey" FOREIGN KEY ("collection_place_id") REFERENCES "app"."rte_place"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_handover_stage" ADD CONSTRAINT "cur_handover_stage_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_handover_code" ADD CONSTRAINT "cur_handover_code_handover_stage_id_fkey" FOREIGN KEY ("handover_stage_id") REFERENCES "app"."cur_handover_stage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_handover_code" ADD CONSTRAINT "cur_handover_code_ops_issued_by_staff_id_fkey" FOREIGN KEY ("ops_issued_by_staff_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_handover_claim" ADD CONSTRAINT "cur_handover_claim_handover_stage_id_fkey" FOREIGN KEY ("handover_stage_id") REFERENCES "app"."cur_handover_stage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_custody_event" ADD CONSTRAINT "cur_custody_event_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_evidence" ADD CONSTRAINT "cur_evidence_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_evidence_access" ADD CONSTRAINT "cur_evidence_access_evidence_id_fkey" FOREIGN KEY ("evidence_id") REFERENCES "app"."cur_evidence"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_evidence_access" ADD CONSTRAINT "cur_evidence_access_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_recipient_otp" ADD CONSTRAINT "cur_recipient_otp_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_recipient_session" ADD CONSTRAINT "cur_recipient_session_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_sensitive_access" ADD CONSTRAINT "cur_sensitive_access_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_recipient_report" ADD CONSTRAINT "cur_recipient_report_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."cur_recipient_report" ADD CONSTRAINT "cur_recipient_report_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "app"."cur_recipient_session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ops_review_item" ADD CONSTRAINT "ops_review_item_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ops_support_case" ADD CONSTRAINT "ops_support_case_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ops_support_case" ADD CONSTRAINT "ops_support_case_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "app"."cur_delivery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ops_support_case" ADD CONSTRAINT "ops_support_case_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "app"."bkg_booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ops_support_case" ADD CONSTRAINT "ops_support_case_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ops_support_case" ADD CONSTRAINT "ops_support_case_assigned_staff_id_fkey" FOREIGN KEY ("assigned_staff_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ops_support_message" ADD CONSTRAINT "ops_support_message_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "app"."ops_support_case"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------------------
-- Hand-written (raw-objects.yaml): CHECKs (lists equal packages/contracts custody.ts and backoffice.ts), partial
-- unique and due indexes, append-only triggers
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE "app"."cur_delivery"
  ADD CONSTRAINT "cur_delivery_status_chk" CHECK ("status" IN ('PENDING_PICKUP', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION',
    'RETURN_IN_TRANSIT', 'RETURNED', 'LOST', 'ABANDONED', 'CANCELLED')),
  ADD CONSTRAINT "cur_delivery_exception_cause_chk" CHECK ("exception_cause" IN ('RECIPIENT_MISSED', 'RECIPIENT_REFUSED',
    'COD_REFUSED', 'DAMAGE_REPORTED', 'LOSS_REPORTED', 'TRAVELER_MISSED', 'CUSTODY_RESOLUTION', 'CUSTODY_DISPUTED')),
  -- An EXCEPTION delivery always names its cause
  ADD CONSTRAINT "cur_delivery_exception_chk" CHECK ("status" <> 'EXCEPTION' OR "exception_cause" IS NOT NULL),
  ADD CONSTRAINT "cur_delivery_missed_choice_chk" CHECK ("missed_choice" IN ('LATER_STOP', 'FINAL_DESTINATION')),
  ADD CONSTRAINT "cur_delivery_missed_choice_by_chk" CHECK ("missed_choice_by" IN ('SENDER', 'RECIPIENT')),
  -- The first valid missed choice is recorded whole (PD-51): choice, who and when together
  ADD CONSTRAINT "cur_delivery_missed_choice_set_chk" CHECK (num_nulls("missed_choice", "missed_choice_by",
    "missed_choice_at") IN (0, 3)),
  ADD CONSTRAINT "cur_delivery_token_hash_chk" CHECK (octet_length("recipient_token_hash") = 32),
  -- The link expiry is set only once the delivery is terminal (NULL while live; schema §8.1)
  ADD CONSTRAINT "cur_delivery_link_expiry_chk" CHECK ("recipient_link_expires_at" IS NULL OR "terminal_at" IS NOT NULL),
  ADD CONSTRAINT "cur_delivery_stops_chk" CHECK ("pickup_stop_id" <> "delivery_stop_id"),
  ADD CONSTRAINT "cur_delivery_parties_chk" CHECK ("sender_id" <> "traveler_id");

-- Due index of `custody.sweep-overdue` (schema §1.3a): in-transit deliveries not yet alerted
CREATE INDEX "cur_delivery_overdue_due_idx" ON "app"."cur_delivery" ("expected_arrival_at")
  WHERE "status" = 'IN_TRANSIT' AND "overdue_alerted_at" IS NULL;

ALTER TABLE "app"."cur_handover_stage"
  ADD CONSTRAINT "cur_handover_stage_stage_chk" CHECK ("stage" IN ('PICKUP', 'DELIVERY', 'RETURN')),
  ADD CONSTRAINT "cur_handover_stage_round_chk" CHECK ("round" >= 1),
  ADD CONSTRAINT "cur_handover_stage_verified_by_side_chk" CHECK ("verified_by_side" IN ('COUNTERPARTY', 'TRAVELER',
    'OPS_CODE')),
  ADD CONSTRAINT "cur_handover_stage_verified_chk" CHECK (("verified_at" IS NULL) = ("verified_by_side" IS NULL)),
  ADD CONSTRAINT "cur_handover_stage_attempts_chk" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "cur_handover_stage_regenerated_count_chk" CHECK ("regenerated_count" >= 0);

-- Due indexes of `custody.sweep-reveal` and `custody.sweep-sync` (schema §1.3a; custody spec §2.1: each stage alerts once)
CREATE INDEX "cur_handover_stage_reveal_due_idx" ON "app"."cur_handover_stage" ("seat_reveal_at")
  WHERE "seat_revealed_at" IS NULL;
CREATE INDEX "cur_handover_stage_sync_due_idx" ON "app"."cur_handover_stage" ("sync_due_at")
  WHERE "verified_at" IS NULL AND "sync_alerted_at" IS NULL;

ALTER TABLE "app"."cur_handover_code"
  ADD CONSTRAINT "cur_handover_code_side_chk" CHECK ("side" IN ('COUNTERPARTY', 'TRAVELER')),
  -- An ops-issued code (PD-29) replaces the counterparty code and names its expiry and staff member; others name neither
  ADD CONSTRAINT "cur_handover_code_ops_chk" CHECK (CASE WHEN "ops_issued"
    THEN "side" = 'COUNTERPARTY' AND "ops_expires_at" IS NOT NULL AND "ops_issued_by_staff_id" IS NOT NULL
    ELSE "ops_expires_at" IS NULL AND "ops_issued_by_staff_id" IS NULL END);

ALTER TABLE "app"."cur_handover_claim"
  ADD CONSTRAINT "cur_handover_claim_party_chk" CHECK ("claimed_by_party" IN ('SENDER', 'TRAVELER', 'RECIPIENT'));

ALTER TABLE "app"."cur_custody_event"
  ADD CONSTRAINT "cur_custody_event_type_chk" CHECK ("type" IN ('PICKED_UP', 'DELIVERED', 'RETURNED', 'EXCEPTION_OPENED',
    'RESUMED', 'REOPENED', 'RETURN_STARTED', 'LOST_DECLARED', 'ABANDONED')),
  ADD CONSTRAINT "cur_custody_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER')),
  ADD CONSTRAINT "cur_custody_event_flags_chk" CHECK ("flags" <@ ARRAY['LATE_SYNC', 'EARLY_DELIVERY', 'OPS_CODE',
    'OFFLINE']::text[]);

ALTER TABLE "app"."cur_evidence"
  ADD CONSTRAINT "cur_evidence_stage_chk" CHECK ("stage" IN ('PACK_CONTENTS', 'PACK_SEALED', 'PICKUP', 'DELIVERY',
    'RETURN', 'MISMATCH', 'EXCEPTION', 'DISPUTE')),
  ADD CONSTRAINT "cur_evidence_status_chk" CHECK ("status" IN ('PENDING', 'STORED', 'INTEGRITY_FAILED')),
  ADD CONSTRAINT "cur_evidence_uploaded_by_chk" CHECK ("uploaded_by_actor_type" IN ('USER', 'STAFF', 'RECIPIENT',
    'SYSTEM', 'PROVIDER')),
  ADD CONSTRAINT "cur_evidence_sha256_chk" CHECK (octet_length("sha256") = 32),
  ADD CONSTRAINT "cur_evidence_size_chk" CHECK ("size_bytes" > 0),
  -- A stored photo has its object, checksum, size and upload time (arch §8.10 step 3)
  ADD CONSTRAINT "cur_evidence_stored_chk" CHECK ("status" = 'PENDING' OR ("object_key" IS NOT NULL
    AND "sha256" IS NOT NULL AND "size_bytes" IS NOT NULL AND "uploaded_at" IS NOT NULL));

-- Due index of `custody.sweep-photos` (custody spec §2.1, OP-12): each pending slot is flagged once
CREATE INDEX "cur_evidence_photo_due_idx" ON "app"."cur_evidence" ("due_at")
  WHERE "status" = 'PENDING' AND "flagged_at" IS NULL;

ALTER TABLE "app"."cur_evidence_access"
  ADD CONSTRAINT "cur_evidence_access_reason_chk" CHECK ("reason_code" IN ('DISPUTE', 'SUPPORT_CASE', 'REVIEW_ITEM',
    'CUSTODY_RESOLUTION', 'LEGAL', 'INTEGRITY', 'EXPORT'));

ALTER TABLE "app"."cur_recipient_otp"
  ADD CONSTRAINT "cur_recipient_otp_purpose_chk" CHECK ("purpose" IN ('VIEW', 'CODE_REGEN')),
  ADD CONSTRAINT "cur_recipient_otp_attempts_chk" CHECK ("attempts" BETWEEN 0 AND "max_attempts"),
  ADD CONSTRAINT "cur_recipient_otp_one_end_chk" CHECK (num_nonnulls("consumed_at", "locked_at", "superseded_at") <= 1);

-- One open OTP per delivery and purpose (schema §8.1; same pattern as idn_otp_challenge)
CREATE UNIQUE INDEX "cur_recipient_otp_one_open_key" ON "app"."cur_recipient_otp" ("delivery_id", "purpose")
  WHERE "consumed_at" IS NULL AND "locked_at" IS NULL AND "superseded_at" IS NULL;

ALTER TABLE "app"."cur_sensitive_access"
  ADD CONSTRAINT "cur_sensitive_access_kind_chk" CHECK ("kind" IN ('CODE_DISPLAY', 'RECIPIENT_LINK_READ',
    'RECIPIENT_LINK_ROTATE', 'OPS_CODE_ISSUE')),
  ADD CONSTRAINT "cur_sensitive_access_viewer_chk" CHECK ("viewer_actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER'));

ALTER TABLE "app"."cur_recipient_report"
  ADD CONSTRAINT "cur_recipient_report_type_chk" CHECK ("type" IN ('DAMAGED', 'MISSING_CONTENTS', 'NOT_DELIVERED',
    'WRONG_PARCEL', 'CASH', 'MISDECLARED', 'BEHAVIOUR_SAFETY', 'CANNOT_FIND_TRAVELER', 'OTHER')),
  ADD CONSTRAINT "cur_recipient_report_amount_chk" CHECK ("claimed_amount_paise" > 0);

ALTER TABLE "app"."cur_state_event"
  ADD CONSTRAINT "cur_state_event_aggregate_type_chk" CHECK ("aggregate_type" IN ('delivery', 'handover_stage',
    'evidence')),
  ADD CONSTRAINT "cur_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER'));

ALTER TABLE "app"."ops_support_case"
  ADD CONSTRAINT "ops_support_case_raised_by_chk" CHECK ("raised_by_type" IN ('USER', 'RECIPIENT', 'STAFF')),
  ADD CONSTRAINT "ops_support_case_category_chk" CHECK ("category" IN ('RECIPIENT_REPORT', 'ACCOUNT_RECOVERY', 'CUSTODY',
    'BOOKING', 'PAYMENT', 'PRIVACY_CORRECTION', 'OTHER')),
  ADD CONSTRAINT "ops_support_case_status_chk" CHECK ("status" IN ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER', 'RESOLVED',
    'CLOSED')),
  -- A case names a user or a delivery (schema §8.4); a recipient case always names its delivery
  ADD CONSTRAINT "ops_support_case_subject_chk" CHECK ("user_id" IS NOT NULL OR "delivery_id" IS NOT NULL),
  ADD CONSTRAINT "ops_support_case_recipient_chk" CHECK ("raised_by_type" <> 'RECIPIENT' OR "delivery_id" IS NOT NULL),
  ADD CONSTRAINT "ops_support_case_resolved_chk" CHECK ("status" NOT IN ('RESOLVED', 'CLOSED') OR "resolved_at" IS NOT NULL);

ALTER TABLE "app"."ops_support_message"
  ADD CONSTRAINT "ops_support_message_author_type_chk" CHECK ("author_type" IN ('USER', 'RECIPIENT', 'STAFF', 'SYSTEM')),
  -- Only a SYSTEM message has no author id (a recipient's author id is the delivery id)
  ADD CONSTRAINT "ops_support_message_author_chk" CHECK ("author_type" = 'SYSTEM' OR "author_id" IS NOT NULL);

-- One open review item per type and delivery (custody spec §2.1, §8.6; backoffice spec §4.2)
CREATE UNIQUE INDEX "ops_review_item_open_delivery_key" ON "app"."ops_review_item" ("type", "delivery_id")
  WHERE "status" IN ('OPEN', 'IN_PROGRESS') AND "delivery_id" IS NOT NULL;

-- Append-only tables (custody spec §2.2): UPDATE and DELETE rejected for every role
CREATE TRIGGER "cur_handover_claim_append_only" BEFORE UPDATE OR DELETE ON "app"."cur_handover_claim"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "cur_custody_event_append_only" BEFORE UPDATE OR DELETE ON "app"."cur_custody_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "cur_evidence_access_append_only" BEFORE UPDATE OR DELETE ON "app"."cur_evidence_access"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "cur_sensitive_access_append_only" BEFORE UPDATE OR DELETE ON "app"."cur_sensitive_access"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "cur_recipient_report_append_only" BEFORE UPDATE OR DELETE ON "app"."cur_recipient_report"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "cur_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."cur_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "ops_support_message_append_only" BEFORE UPDATE OR DELETE ON "app"."ops_support_message"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();

-- ---------------------------------------------------------------------------------------------------------
-- Grants (platform spec §2.2; custody spec §2.2; checked for every table by T-DB-03): no DELETE; append-only tables
-- SELECT, INSERT only
-- ---------------------------------------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON
  "app"."cur_delivery", "app"."cur_handover_stage", "app"."cur_handover_code", "app"."cur_evidence",
  "app"."cur_recipient_otp", "app"."cur_recipient_session", "app"."ops_support_case"
  TO api_rw, worker_rw;

GRANT SELECT, INSERT ON
  "app"."cur_handover_claim", "app"."cur_custody_event", "app"."cur_evidence_access", "app"."cur_sensitive_access",
  "app"."cur_recipient_report", "app"."cur_state_event", "app"."ops_support_message"
  TO api_rw, worker_rw;
