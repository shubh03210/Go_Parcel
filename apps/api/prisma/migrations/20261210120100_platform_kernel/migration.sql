-- Platform kernel tables (P1-05; schema §8.6; docs/approved/modules/platform.md §2.5).
-- Prisma-generated DDL first, then the objects Prisma cannot express (each listed in raw-objects.yaml), then
-- grants (platform spec §2.2).

-- CreateTable
CREATE TABLE "app"."plt_outbox" (
    "id" UUID NOT NULL,
    "event_name" TEXT NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "relayed_at" TIMESTAMPTZ,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "request_id" TEXT,

    CONSTRAINT "plt_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."plt_processed_event" (
    "event_id" UUID NOT NULL,
    "handler" TEXT NOT NULL,
    "processed_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "plt_processed_event_pkey" PRIMARY KEY ("event_id","handler")
);

-- CreateTable
CREATE TABLE "app"."plt_idempotency_record" (
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID NOT NULL,
    "key" UUID NOT NULL,
    "request_hash" BYTEA NOT NULL,
    "status" TEXT NOT NULL,
    "response_status" SMALLINT,
    "response_body_enc" BYTEA,
    "created_at" TIMESTAMPTZ NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "plt_idempotency_record_pkey" PRIMARY KEY ("actor_type","actor_id","key")
);

-- CreateTable
CREATE TABLE "app"."plt_rate_limit_bucket" (
    "bucket_key" TEXT NOT NULL,
    "tokens" REAL NOT NULL,
    "refilled_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "plt_rate_limit_bucket_pkey" PRIMARY KEY ("bucket_key")
);

-- CreateTable
CREATE TABLE "app"."plt_config_value" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "updated_by" TEXT NOT NULL,

    CONSTRAINT "plt_config_value_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "app"."plt_config_change" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "key" TEXT NOT NULL,
    "old_value" JSONB,
    "new_value" JSONB NOT NULL,
    "changed_by" TEXT NOT NULL,
    "approved_by" TEXT NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "plt_config_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."plt_switch" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "scope_id" UUID,
    "state" TEXT NOT NULL,
    "reason" TEXT,
    "changed_by_staff_id" UUID,
    "approval_id" UUID,
    "changed_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "plt_switch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."plt_switch_change" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "key" TEXT NOT NULL,
    "scope_id" UUID,
    "from_state" TEXT NOT NULL,
    "to_state" TEXT NOT NULL,
    "changed_by_staff_id" UUID NOT NULL,
    "approval_id" UUID,
    "reason" TEXT NOT NULL,

    CONSTRAINT "plt_switch_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."plt_messaging_incident" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "cause" TEXT NOT NULL,
    "opened_at" TIMESTAMPTZ NOT NULL,
    "opened_by" TEXT NOT NULL,
    "closed_at" TIMESTAMPTZ,
    "closed_by" UUID,

    CONSTRAINT "plt_messaging_incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."plt_sweep_lease" (
    "sweeper" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "claimed_by" TEXT NOT NULL,
    "claimed_until" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "plt_sweep_lease_pkey" PRIMARY KEY ("sweeper","entity_id")
);

-- CreateTable (raw: partitioned monthly by created_at, schema §8.6; PK includes the partition key)
CREATE TABLE "app"."plt_audit_log" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID,
    "reason_code" TEXT,
    "note" TEXT,
    "before" JSONB,
    "after" JSONB,
    "request_id" TEXT,

    CONSTRAINT "plt_audit_log_pkey" PRIMARY KEY ("id","created_at")
) PARTITION BY RANGE ("created_at");

-- CreateIndex
CREATE INDEX "plt_processed_event_processed_at_idx" ON "app"."plt_processed_event"("processed_at");

-- CreateIndex
CREATE INDEX "plt_idempotency_record_expires_at_idx" ON "app"."plt_idempotency_record"("expires_at");

-- CreateIndex
CREATE INDEX "plt_rate_limit_bucket_refilled_at_idx" ON "app"."plt_rate_limit_bucket"("refilled_at");

-- CreateIndex
CREATE INDEX "plt_config_change_key_created_at_idx" ON "app"."plt_config_change"("key", "created_at");

-- CreateIndex (raw: NULLS NOT DISTINCT, so one global row per key, schema §8.6)
CREATE UNIQUE INDEX "plt_switch_key_scope_id_key" ON "app"."plt_switch"("key", "scope_id") NULLS NOT DISTINCT;

-- CreateIndex
CREATE INDEX "plt_switch_change_key_scope_id_created_at_idx" ON "app"."plt_switch_change"("key", "scope_id", "created_at");

-- CreateIndex
CREATE INDEX "plt_sweep_lease_claimed_until_idx" ON "app"."plt_sweep_lease"("claimed_until");

-- CreateIndex
CREATE INDEX "plt_audit_log_entity_type_entity_id_created_at_idx" ON "app"."plt_audit_log"("entity_type", "entity_id", "created_at");

-- CreateIndex
CREATE INDEX "plt_audit_log_actor_type_actor_id_created_at_idx" ON "app"."plt_audit_log"("actor_type", "actor_id", "created_at");

-- CreateIndex
CREATE INDEX "plt_audit_log_action_created_at_idx" ON "app"."plt_audit_log"("action", "created_at");

-- ---------------------------------------------------------------------------------------------------------
-- Raw objects (raw-objects.yaml)
-- ---------------------------------------------------------------------------------------------------------

-- Partial indexes
CREATE INDEX "plt_outbox_unrelayed_idx" ON "app"."plt_outbox" ("created_at") WHERE "relayed_at" IS NULL;
CREATE INDEX "plt_outbox_relayed_idx" ON "app"."plt_outbox" ("relayed_at") WHERE "relayed_at" IS NOT NULL;
CREATE UNIQUE INDEX "plt_messaging_incident_one_open_key" ON "app"."plt_messaging_incident" ("cause") WHERE "closed_at" IS NULL;

-- CHECK constraints (values are the contracts names; schema §1.2 "Status")
ALTER TABLE "app"."plt_idempotency_record"
  ADD CONSTRAINT "plt_idempotency_record_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM', 'PROVIDER')),
  ADD CONSTRAINT "plt_idempotency_record_status_chk" CHECK ("status" IN ('IN_PROGRESS', 'COMPLETED')),
  ADD CONSTRAINT "plt_idempotency_record_response_chk" CHECK ("status" = 'IN_PROGRESS' OR "response_status" IS NOT NULL);

ALTER TABLE "app"."plt_config_change"
  ADD CONSTRAINT "plt_config_change_two_people_chk" CHECK ("changed_by" <> "approved_by");

ALTER TABLE "app"."plt_switch"
  ADD CONSTRAINT "plt_switch_state_chk" CHECK ("state" IN ('ON', 'PAUSED')),
  ADD CONSTRAINT "plt_switch_scope_chk" CHECK (("key" = 'SWITCH-CITY-PAIR') = ("scope_id" IS NOT NULL));

ALTER TABLE "app"."plt_switch_change"
  ADD CONSTRAINT "plt_switch_change_states_chk" CHECK ("from_state" IN ('ON', 'PAUSED') AND "to_state" IN ('ON', 'PAUSED')),
  ADD CONSTRAINT "plt_switch_change_resume_approved_chk" CHECK ("to_state" <> 'ON' OR "approval_id" IS NOT NULL);

ALTER TABLE "app"."plt_messaging_incident"
  ADD CONSTRAINT "plt_messaging_incident_cause_chk" CHECK ("cause" IN ('BOTH_CHANNELS_FAILING'));

ALTER TABLE "app"."plt_audit_log"
  ADD CONSTRAINT "plt_audit_log_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM', 'PROVIDER'));

-- Append-only triggers (platform spec §2.3)
CREATE TRIGGER "plt_config_change_append_only" BEFORE UPDATE OR DELETE ON "app"."plt_config_change"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "plt_switch_change_append_only" BEFORE UPDATE OR DELETE ON "app"."plt_switch_change"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "plt_audit_log_append_only" BEFORE UPDATE OR DELETE ON "app"."plt_audit_log"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();

-- Audit-log partitions (schema §1.3a "Partitions"; platform spec OP-4). The worker's `platform.partitions` job
-- calls this function; `worker_rw` may execute it but cannot run DDL itself. Bounds are UTC month starts.
CREATE TABLE "app"."plt_audit_log_default" PARTITION OF "app"."plt_audit_log" DEFAULT;

CREATE FUNCTION app.plt_ensure_partitions(p_table text, p_months integer, p_from date DEFAULT CURRENT_DATE)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  v_start date := date_trunc('month', p_from)::date;
  v_from date;
  v_name text;
  v_created integer := 0;
BEGIN
  IF p_table NOT IN ('plt_audit_log', 'trk_analytics_event') THEN
    RAISE EXCEPTION 'partitions are not managed for table %', p_table USING ERRCODE = '22023';
  END IF;
  IF p_months IS NULL OR p_months < 0 OR p_months > 24 THEN
    RAISE EXCEPTION 'months must be between 0 and 24' USING ERRCODE = '22023';
  END IF;
  IF to_regclass('app.' || quote_ident(p_table)) IS NULL THEN
    RAISE EXCEPTION 'table % does not exist yet', p_table USING ERRCODE = '42P01';
  END IF;
  FOR i IN 0..p_months LOOP
    v_from := (v_start + make_interval(months => i))::date;
    v_name := format('%s_y%sm%s', p_table, to_char(v_from, 'YYYY'), to_char(v_from, 'MM'));
    IF to_regclass('app.' || quote_ident(v_name)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE app.%I PARTITION OF app.%I FOR VALUES FROM (%L) TO (%L)',
        v_name, p_table,
        v_from::text || ' 00:00:00+00',
        (v_from + interval '1 month')::date::text || ' 00:00:00+00'
      );
      v_created := v_created + 1;
    END IF;
  END LOOP;
  RETURN v_created;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.plt_ensure_partitions(text, integer, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.plt_ensure_partitions(text, integer, date) TO worker_rw;

-- The current month and the next 12; afterwards `platform.partitions` keeps 12 months ahead.
SELECT app.plt_ensure_partitions('plt_audit_log', 12);

-- ---------------------------------------------------------------------------------------------------------
-- Grants (platform spec §2.2; checked for every table by test T-DB-03)
-- ---------------------------------------------------------------------------------------------------------

-- Mutable tables
GRANT SELECT, INSERT, UPDATE ON
  "app"."plt_outbox", "app"."plt_processed_event", "app"."plt_idempotency_record", "app"."plt_rate_limit_bucket",
  "app"."plt_config_value", "app"."plt_switch", "app"."plt_messaging_incident", "app"."plt_sweep_lease"
  TO api_rw, worker_rw;

-- Append-only tables
GRANT SELECT, INSERT ON "app"."plt_config_change", "app"."plt_switch_change", "app"."plt_audit_log" TO api_rw, worker_rw;

-- Purged kernel tables: only `platform.cleanup` in the worker deletes (OP-2)
GRANT DELETE ON
  "app"."plt_idempotency_record", "app"."plt_sweep_lease", "app"."plt_outbox", "app"."plt_processed_event",
  "app"."plt_rate_limit_bucket"
  TO worker_rw;
