-- Notification core (P2-09; docs/approved/modules/comms.md §2; schema §8.5).
-- ntf_template: versioned templates per code, channel and language (template_version, OP-2); at most one active row.
-- ntf_notification: one row per notification and channel; ids and codes only, never a phone number, name, token or
-- message body. No foreign keys (schema §9.2): user_id is checked by the orphan check comms.ntf-notification-user.
-- Value lists are packages/contracts/src/notifications.ts; CHECKs and partial indexes are listed in
-- raw-objects.yaml. Rows are locked one at a time by id (FOR UPDATE), so the tables take no rank in the canonical
-- lock order. comms purgeExpired (called by backoffice.retention, P9) deletes rows after 12 months (OP-15).

-- CreateTable
CREATE TABLE "app"."ntf_template" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "code" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "provider_template_id" TEXT,
    "body" TEXT NOT NULL,
    "template_version" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ntf_template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ntf_notification" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "recipient_type" TEXT NOT NULL,
    "recipient_key" TEXT NOT NULL,
    "user_id" UUID,
    "delivery_id" UUID,
    "event_id" UUID NOT NULL,
    "template_code" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "provider_message_id" TEXT,
    "deep_link_path" TEXT,
    "read_at" TIMESTAMPTZ,
    "sent_at" TIMESTAMPTZ,

    CONSTRAINT "ntf_notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ntf_template_code_channel_language_template_version_key" ON "app"."ntf_template"("code", "channel", "language", "template_version");

-- CreateIndex
CREATE INDEX "ntf_notification_created_at_idx" ON "app"."ntf_notification"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ntf_notification_event_id_template_code_channel_recipient_k_key" ON "app"."ntf_notification"("event_id", "template_code", "channel", "recipient_key");

-- Partial indexes (comms spec §2.1, §2.2)
-- At most one active row per code, channel and language
CREATE UNIQUE INDEX "ntf_template_one_active_key" ON "app"."ntf_template" ("code", "channel", "language") WHERE "active";
-- GET /notifications (P7-07) and the unread count
CREATE INDEX "ntf_notification_in_app_idx" ON "app"."ntf_notification" ("user_id", "created_at") WHERE "channel" = 'IN_APP';
CREATE INDEX "ntf_notification_unread_idx" ON "app"."ntf_notification" ("user_id") WHERE "channel" = 'IN_APP' AND "read_at" IS NULL;
-- Delivery reports find their row by the latest attempt's message id
CREATE UNIQUE INDEX "ntf_notification_provider_message_id_key" ON "app"."ntf_notification" ("provider_message_id") WHERE "provider_message_id" IS NOT NULL;
-- Due index of the sweeper comms.sweep-retry (schema §1.3a)
CREATE INDEX "ntf_notification_retry_due_idx" ON "app"."ntf_notification" ("updated_at") WHERE "status" IN ('QUEUED', 'FAILED');

-- CHECK constraints (values are the contracts names)
ALTER TABLE "app"."ntf_template"
  ADD CONSTRAINT "ntf_template_channel_chk" CHECK ("channel" IN ('WHATSAPP', 'EMAIL', 'IN_APP')),
  ADD CONSTRAINT "ntf_template_language_chk" CHECK ("language" IN ('en', 'hi')),
  -- A WhatsApp row names its approved Meta template
  ADD CONSTRAINT "ntf_template_provider_chk" CHECK ("channel" <> 'WHATSAPP' OR "provider_template_id" IS NOT NULL);

ALTER TABLE "app"."ntf_notification"
  ADD CONSTRAINT "ntf_notification_recipient_type_chk" CHECK ("recipient_type" IN ('USER', 'RECIPIENT', 'STAFF')),
  ADD CONSTRAINT "ntf_notification_user_chk" CHECK (("recipient_type" = 'USER') = ("user_id" IS NOT NULL)),
  ADD CONSTRAINT "ntf_notification_delivery_chk" CHECK ("recipient_type" <> 'RECIPIENT' OR "delivery_id" IS NOT NULL),
  ADD CONSTRAINT "ntf_notification_channel_chk" CHECK ("channel" IN ('WHATSAPP', 'EMAIL', 'IN_APP')),
  -- In-app rows exist only for accounts
  ADD CONSTRAINT "ntf_notification_in_app_user_chk" CHECK ("channel" <> 'IN_APP' OR "recipient_type" = 'USER'),
  ADD CONSTRAINT "ntf_notification_status_chk" CHECK ("status" IN ('QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'DEAD')),
  ADD CONSTRAINT "ntf_notification_attempts_chk" CHECK ("attempts" >= 0),
  -- An app path or recipient:<deliveryId>; never a recipient token, so never the /r/ recipient page either (§6)
  ADD CONSTRAINT "ntf_notification_deep_link_chk" CHECK (
    "deep_link_path" IS NULL
    OR ("deep_link_path" LIKE '/%' AND "deep_link_path" NOT LIKE '/r/%')
    OR "deep_link_path" ~ '^recipient:[0-9a-f-]{36}$'),
  ADD CONSTRAINT "ntf_notification_read_at_chk" CHECK ("read_at" IS NULL OR "channel" = 'IN_APP');

-- Grants (platform spec §2.2; checked for every table by test T-DB-03)
GRANT SELECT, INSERT, UPDATE ON "app"."ntf_template" TO api_rw, worker_rw;
GRANT SELECT, INSERT, UPDATE ON "app"."ntf_notification" TO api_rw, worker_rw;
-- Retention purge (comms spec OP-15): only the worker, through comms purgeExpired
GRANT DELETE ON "app"."ntf_notification" TO worker_rw;
