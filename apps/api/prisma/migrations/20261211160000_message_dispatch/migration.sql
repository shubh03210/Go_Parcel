-- Kernel messaging (P2-02; docs/approved/modules/platform.md §14.4, OP-9, OP-13).
-- plt_message_dispatch: one row per message sent through platform messaging; never the number, the code, the
-- parameters or a body. Value lists are packages/contracts/src/messaging.ts; CHECKs are listed in
-- raw-objects.yaml. Rows are written only in their own short transactions, so the table takes no rank in the
-- canonical lock order. platform.cleanup purges rows older than 30 days (worker_rw DELETE, platform spec §2.2).

-- CreateTable
CREATE TABLE "app"."plt_message_dispatch" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "kind" TEXT NOT NULL,
    "subject_type" TEXT NOT NULL,
    "subject_id" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "failure_class" TEXT,
    "provider_error_code" INTEGER,
    "provider_message_id" TEXT,
    "requested_at" TIMESTAMPTZ NOT NULL,
    "sent_at" TIMESTAMPTZ,
    "delivered_at" TIMESTAMPTZ,
    "read_at" TIMESTAMPTZ,
    "failed_at" TIMESTAMPTZ,

    CONSTRAINT "plt_message_dispatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plt_message_dispatch_provider_message_id_key" ON "app"."plt_message_dispatch"("provider_message_id");

-- CreateIndex
CREATE INDEX "plt_message_dispatch_requested_at_idx" ON "app"."plt_message_dispatch"("requested_at");

-- CreateIndex
CREATE INDEX "plt_message_dispatch_subject_type_subject_id_idx" ON "app"."plt_message_dispatch"("subject_type", "subject_id");

-- CHECK constraints (values are the contracts names)
ALTER TABLE "app"."plt_message_dispatch"
  ADD CONSTRAINT "plt_message_dispatch_kind_chk" CHECK ("kind" IN ('AUTH', 'NOTIFICATION')),
  ADD CONSTRAINT "plt_message_dispatch_subject_type_chk" CHECK ("subject_type" IN ('idn_otp_challenge', 'cur_recipient_otp', 'ntf_notification')),
  ADD CONSTRAINT "plt_message_dispatch_channel_chk" CHECK ("channel" IN ('WHATSAPP')),
  ADD CONSTRAINT "plt_message_dispatch_adapter_chk" CHECK ("adapter" IN ('console', 'whatsapp-cloud')),
  ADD CONSTRAINT "plt_message_dispatch_language_chk" CHECK ("language" IN ('en', 'hi')),
  ADD CONSTRAINT "plt_message_dispatch_status_chk" CHECK ("status" IN ('REQUESTED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SUPPRESSED')),
  ADD CONSTRAINT "plt_message_dispatch_failure_class_chk" CHECK ("failure_class" IN ('RECIPIENT', 'PROVIDER', 'CONFIGURATION', 'CIRCUIT_OPEN')),
  -- The class is set exactly when the message FAILED
  ADD CONSTRAINT "plt_message_dispatch_failure_chk" CHECK (("status" = 'FAILED') = ("failure_class" IS NOT NULL));

-- Grants (platform spec §2.2; checked for every table by test T-DB-03): purged kernel table
GRANT SELECT, INSERT, UPDATE ON "app"."plt_message_dispatch" TO api_rw, worker_rw;
GRANT DELETE ON "app"."plt_message_dispatch" TO worker_rw;

-- OP-13: the messaging-incident cause names the one channel left after PD-59.
ALTER TABLE "app"."plt_messaging_incident" DROP CONSTRAINT "plt_messaging_incident_cause_chk";
UPDATE "app"."plt_messaging_incident" SET "cause" = 'WHATSAPP_FAILING' WHERE "cause" = 'BOTH_CHANNELS_FAILING';
ALTER TABLE "app"."plt_messaging_incident"
  ADD CONSTRAINT "plt_messaging_incident_cause_chk" CHECK ("cause" IN ('WHATSAPP_FAILING'));
