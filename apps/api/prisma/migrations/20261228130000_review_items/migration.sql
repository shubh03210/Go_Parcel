-- P3-08: review-item core (backoffice spec §2; schema §8.4, §1.3; architecture §7.6). `ops_review_item` with the first
-- type `ROUTE_DISTANCE_FALLBACK` and the `trip_id` FK, and the append-only `ops_state_event`. `user_id` (P4-08a),
-- `booking_id` (P4-01) and `delivery_id` (P6-01) are added by those tasks with their FKs; each later task widens the
-- type CHECK with its type. `source_event_id` is a dedupe key on `plt_outbox` ids without an FK (schema §9.2).
-- Lock rank 0 (architecture §7.2 "case rows").

-- CreateTable
CREATE TABLE "app"."ops_review_item" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "type" TEXT NOT NULL,
    "trip_id" UUID,
    "source_event_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "decision" TEXT,
    "decided_by_staff_id" UUID,
    "decided_at" TIMESTAMPTZ,
    "sla_due_at" TIMESTAMPTZ NOT NULL,
    "sla_alerted_at" TIMESTAMPTZ,

    CONSTRAINT "ops_review_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ops_state_event" (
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

    CONSTRAINT "ops_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ops_review_item_source_event_id_key" ON "app"."ops_review_item"("source_event_id");

-- CreateIndex
CREATE INDEX "ops_review_item_type_status_created_at_idx" ON "app"."ops_review_item"("type", "status", "created_at");

-- CreateIndex
CREATE INDEX "ops_review_item_trip_id_idx" ON "app"."ops_review_item"("trip_id");

-- CreateIndex
CREATE INDEX "ops_review_item_decided_by_staff_id_idx" ON "app"."ops_review_item"("decided_by_staff_id");

-- CreateIndex
CREATE INDEX "ops_state_event_aggregate_id_created_at_idx" ON "app"."ops_state_event"("aggregate_id", "created_at");

-- AddForeignKey
ALTER TABLE "app"."ops_review_item" ADD CONSTRAINT "ops_review_item_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ops_review_item" ADD CONSTRAINT "ops_review_item_decided_by_staff_id_fkey" FOREIGN KEY ("decided_by_staff_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------------------
-- Hand-written objects (raw-objects.yaml; backoffice spec §2.1)
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE "app"."ops_review_item"
  -- The types created so far (P3); each later task widens it (schema §8.4 lists the final set)
  ADD CONSTRAINT "ops_review_item_type_chk" CHECK ("type" IN ('ROUTE_DISTANCE_FALLBACK')),
  ADD CONSTRAINT "ops_review_item_status_chk" CHECK ("status" IN ('OPEN', 'IN_PROGRESS', 'DECIDED', 'CLOSED')),
  -- A decision is always dated, and only a decision is
  ADD CONSTRAINT "ops_review_item_decided_chk" CHECK (("decision" IS NULL) = ("decided_at" IS NULL)),
  ADD CONSTRAINT "ops_review_item_decision_chk" CHECK ("status" NOT IN ('DECIDED') OR "decision" IS NOT NULL),
  -- A route item names its trip
  ADD CONSTRAINT "ops_review_item_trip_chk" CHECK ("type" <> 'ROUTE_DISTANCE_FALLBACK' OR "trip_id" IS NOT NULL);

ALTER TABLE "app"."ops_state_event"
  ADD CONSTRAINT "ops_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER'));

-- Due index of `backoffice.sweep-review-item-sla` (architecture §7.6): open items not yet alerted in this SLA period
CREATE INDEX "ops_review_item_sla_due_idx" ON "app"."ops_review_item" ("sla_due_at")
  WHERE "sla_alerted_at" IS NULL AND "status" IN ('OPEN', 'IN_PROGRESS');

-- One open route-distance item per trip (backoffice spec §4.2): a second fallback while open opens nothing
CREATE UNIQUE INDEX "ops_review_item_open_route_trip_key" ON "app"."ops_review_item" ("type", "trip_id")
  WHERE "status" IN ('OPEN', 'IN_PROGRESS') AND "type" = 'ROUTE_DISTANCE_FALLBACK';

-- Append-only trigger (platform spec §2.3)
CREATE TRIGGER "ops_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."ops_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();

-- ---------------------------------------------------------------------------------------------------------
-- Grants (platform spec §2.2; checked for every table by test T-DB-03): no DELETE
-- ---------------------------------------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON "app"."ops_review_item" TO api_rw, worker_rw;
GRANT SELECT, INSERT ON "app"."ops_state_event" TO api_rw, worker_rw;
