-- P4-01: marketplace tables and views (marketplace spec §2; schema §8.2, §1.3, §11; architecture §11.6). Bookings
-- with `declared_value_paise` (marketplace spec OP-5), pending reports and ratings (created empty; written from P6-04
-- and P7-05), the append-only booking state history and match-alert log, reliability marks with one mark per booking
-- and type (OP-20), the read views `bkg_v_traveler_exposure` and `rep_v_reputation` (OP-19), and the FK
-- `ops_review_item.booking_id`. `bkg_booking.delivery_id` gets its FK → `cur_delivery` in P6-01 (Plan §0).
-- Lock ranks: bkg_booking 4, bkg_pending_report 5 (architecture §7.2; platform/db/lock-order.ts).


-- AlterTable
ALTER TABLE "app"."ops_review_item" ADD COLUMN     "booking_id" UUID;

-- CreateTable
CREATE TABLE "app"."bkg_booking" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "short_code" TEXT NOT NULL,
    "shipment_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "traveler_id" UUID NOT NULL,
    "initiator" TEXT NOT NULL,
    "pickup_stop_id" UUID NOT NULL,
    "delivery_stop_id" UUID NOT NULL,
    "quote_id" UUID NOT NULL,
    "price_paise" INTEGER NOT NULL,
    "commission_paise" INTEGER NOT NULL,
    "gst_paise" INTEGER NOT NULL,
    "earning_paise" INTEGER NOT NULL,
    "declared_value_paise" INTEGER NOT NULL,
    "config_snapshot" JSONB NOT NULL,
    "payment_method" TEXT NOT NULL,
    "short_halt_ack" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL,
    "cancel_reason" TEXT,
    "request_expires_at" TIMESTAMPTZ,
    "payment_due_at" TIMESTAMPTZ,
    "payment_due_extended" BOOLEAN NOT NULL DEFAULT false,
    "accepted_at" TIMESTAMPTZ,
    "confirmed_at" TIMESTAMPTZ,
    "picked_up_at" TIMESTAMPTZ,
    "delivered_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "closed_at" TIMESTAMPTZ,
    "dispute_window_ends_at" TIMESTAMPTZ,
    "open_dispute_count" SMALLINT NOT NULL DEFAULT 0,
    "ops_attention" TEXT,
    "delivery_id" UUID,
    "return_plan" TEXT,
    "return_plan_status" TEXT,
    "return_point_id" UUID,
    "return_window_starts_at" TIMESTAMPTZ,
    "return_window_ends_at" TIMESTAMPTZ,
    "return_plan_response_due_at" TIMESTAMPTZ,
    "return_trip_id" UUID,
    "return_pickup_stop_id" UUID,
    "return_delivery_stop_id" UUID,
    "return_quote_id" UUID,

    CONSTRAINT "bkg_booking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."bkg_pending_report" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "booking_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "reporter_actor_type" TEXT NOT NULL,
    "reporter_actor_id" UUID,
    "reported_at" TIMESTAMPTZ NOT NULL,
    "apply_at" TIMESTAMPTZ NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "bkg_pending_report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."bkg_state_event" (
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

    CONSTRAINT "bkg_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."mtc_alert_log" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "user_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "direction" TEXT NOT NULL,
    "sent_on" DATE NOT NULL,

    CONSTRAINT "mtc_alert_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rep_rating" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "booking_id" UUID NOT NULL,
    "rater_id" UUID NOT NULL,
    "ratee_id" UUID NOT NULL,
    "score" SMALLINT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "visible_at" TIMESTAMPTZ,

    CONSTRAINT "rep_rating_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rep_reliability_mark" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "traveler_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "voided_at" TIMESTAMPTZ,
    "void_reason" TEXT,

    CONSTRAINT "rep_reliability_mark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bkg_booking_short_code_key" ON "app"."bkg_booking"("short_code");

-- CreateIndex
CREATE UNIQUE INDEX "bkg_booking_delivery_id_key" ON "app"."bkg_booking"("delivery_id");

-- CreateIndex
CREATE INDEX "bkg_booking_traveler_id_status_idx" ON "app"."bkg_booking"("traveler_id", "status");

-- CreateIndex
CREATE INDEX "bkg_booking_sender_id_status_idx" ON "app"."bkg_booking"("sender_id", "status");

-- CreateIndex
CREATE INDEX "bkg_booking_trip_id_status_idx" ON "app"."bkg_booking"("trip_id", "status");

-- CreateIndex
CREATE INDEX "bkg_booking_shipment_id_status_idx" ON "app"."bkg_booking"("shipment_id", "status");

-- CreateIndex
CREATE INDEX "bkg_booking_pickup_stop_id_idx" ON "app"."bkg_booking"("pickup_stop_id");

-- CreateIndex
CREATE INDEX "bkg_booking_delivery_stop_id_idx" ON "app"."bkg_booking"("delivery_stop_id");

-- CreateIndex
CREATE INDEX "bkg_booking_quote_id_idx" ON "app"."bkg_booking"("quote_id");

-- CreateIndex
CREATE INDEX "bkg_booking_return_point_id_idx" ON "app"."bkg_booking"("return_point_id");

-- CreateIndex
CREATE INDEX "bkg_booking_return_trip_id_idx" ON "app"."bkg_booking"("return_trip_id");

-- CreateIndex
CREATE INDEX "bkg_booking_return_pickup_stop_id_idx" ON "app"."bkg_booking"("return_pickup_stop_id");

-- CreateIndex
CREATE INDEX "bkg_booking_return_delivery_stop_id_idx" ON "app"."bkg_booking"("return_delivery_stop_id");

-- CreateIndex
CREATE INDEX "bkg_booking_return_quote_id_idx" ON "app"."bkg_booking"("return_quote_id");

-- CreateIndex
CREATE INDEX "bkg_pending_report_booking_id_idx" ON "app"."bkg_pending_report"("booking_id");

-- CreateIndex
CREATE INDEX "bkg_state_event_aggregate_id_created_at_idx" ON "app"."bkg_state_event"("aggregate_id", "created_at");

-- CreateIndex
CREATE INDEX "mtc_alert_log_user_id_sent_on_idx" ON "app"."mtc_alert_log"("user_id", "sent_on");

-- CreateIndex
CREATE INDEX "mtc_alert_log_trip_id_idx" ON "app"."mtc_alert_log"("trip_id");

-- CreateIndex
CREATE UNIQUE INDEX "mtc_alert_log_shipment_id_trip_id_direction_key" ON "app"."mtc_alert_log"("shipment_id", "trip_id", "direction");

-- CreateIndex
CREATE INDEX "rep_rating_rater_id_idx" ON "app"."rep_rating"("rater_id");

-- CreateIndex
CREATE INDEX "rep_rating_ratee_id_idx" ON "app"."rep_rating"("ratee_id");

-- CreateIndex
CREATE UNIQUE INDEX "rep_rating_booking_id_rater_id_key" ON "app"."rep_rating"("booking_id", "rater_id");

-- CreateIndex
CREATE INDEX "rep_reliability_mark_traveler_id_idx" ON "app"."rep_reliability_mark"("traveler_id");

-- CreateIndex
CREATE UNIQUE INDEX "rep_reliability_mark_booking_id_type_key" ON "app"."rep_reliability_mark"("booking_id", "type");

-- CreateIndex
CREATE INDEX "ops_review_item_booking_id_idx" ON "app"."ops_review_item"("booking_id");

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "app"."shp_shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_traveler_id_fkey" FOREIGN KEY ("traveler_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_pickup_stop_id_fkey" FOREIGN KEY ("pickup_stop_id") REFERENCES "app"."rte_trip_stop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_delivery_stop_id_fkey" FOREIGN KEY ("delivery_stop_id") REFERENCES "app"."rte_trip_stop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "app"."prc_quote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_return_point_id_fkey" FOREIGN KEY ("return_point_id") REFERENCES "app"."rte_place"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_return_trip_id_fkey" FOREIGN KEY ("return_trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_return_pickup_stop_id_fkey" FOREIGN KEY ("return_pickup_stop_id") REFERENCES "app"."rte_trip_stop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_return_delivery_stop_id_fkey" FOREIGN KEY ("return_delivery_stop_id") REFERENCES "app"."rte_trip_stop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_booking" ADD CONSTRAINT "bkg_booking_return_quote_id_fkey" FOREIGN KEY ("return_quote_id") REFERENCES "app"."prc_quote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."bkg_pending_report" ADD CONSTRAINT "bkg_pending_report_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "app"."bkg_booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."mtc_alert_log" ADD CONSTRAINT "mtc_alert_log_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."mtc_alert_log" ADD CONSTRAINT "mtc_alert_log_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "app"."shp_shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."mtc_alert_log" ADD CONSTRAINT "mtc_alert_log_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rep_rating" ADD CONSTRAINT "rep_rating_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "app"."bkg_booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rep_rating" ADD CONSTRAINT "rep_rating_rater_id_fkey" FOREIGN KEY ("rater_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rep_rating" ADD CONSTRAINT "rep_rating_ratee_id_fkey" FOREIGN KEY ("ratee_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rep_reliability_mark" ADD CONSTRAINT "rep_reliability_mark_traveler_id_fkey" FOREIGN KEY ("traveler_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rep_reliability_mark" ADD CONSTRAINT "rep_reliability_mark_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "app"."bkg_booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ops_review_item" ADD CONSTRAINT "ops_review_item_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "app"."bkg_booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------------------------------------
-- Hand-written objects (raw-objects.yaml; marketplace spec §2.1). Value lists: packages/contracts/src/
-- marketplace.ts; shipments.ts PAYMENT_METHODS; actors.ts ACTOR_TYPES
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE "app"."bkg_booking"
  -- From schema §8.2
  ADD CONSTRAINT "bkg_booking_initiator_chk" CHECK ("initiator" IN ('SENDER', 'TRAVELER')),
  ADD CONSTRAINT "bkg_booking_payment_method_chk" CHECK ("payment_method" IN ('ONLINE', 'CASH_PICKUP', 'COD')),
  ADD CONSTRAINT "bkg_booking_status_chk" CHECK ("status" IN ('REQUESTED', 'OFFERED', 'REJECTED', 'EXPIRED',
    'ACCEPTED_AWAITING_PAYMENT', 'PAYMENT_EXPIRED', 'CONFIRMED', 'IN_FULFILMENT', 'COMPLETED', 'CANCELLED_BY_SENDER',
    'CANCELLED_BY_TRAVELER', 'CANCELLED_BY_SYSTEM', 'CANCELLED_AT_PICKUP', 'CLOSED_RETURNED', 'CLOSED_LOST',
    'CLOSED_ABANDONED')),
  ADD CONSTRAINT "bkg_booking_cancel_reason_chk" CHECK ("cancel_reason" IN ('SENDER_WITHDREW', 'LATE', 'EARLY',
    'SENDER_NO_SHOW', 'INSPECTION_REFUSED', 'TRAVELER_CANCELLED', 'TRAVELER_NO_SHOW', 'OFFER_WITHDRAWN',
    'TRIP_CANCELLED', 'TRIP_CHANGED', 'DELAY_OUTSIDE_WINDOW', 'ANOTHER_ACCEPTED', 'PARCEL_WITHDRAWN', 'PARCEL_EXPIRED',
    'PARCEL_CANCELLED', 'ACCOUNT_RESTRICTED', 'SUPPORT', 'MISMATCH')),
  ADD CONSTRAINT "bkg_booking_return_plan_chk" CHECK ("return_plan" IN ('COLLECT_AT_DESTINATION',
    'TRAVELER_RETURN_TRIP')),
  ADD CONSTRAINT "bkg_booking_return_plan_status_chk" CHECK ("return_plan_status" IN ('PROPOSED', 'ACTIVE',
    'DECLINED', 'EXPIRED', 'DONE')),
  -- Added by the marketplace spec §2.1
  ADD CONSTRAINT "bkg_booking_short_code_chk" CHECK ("short_code" ~ '^GP-[0-9A-HJKMNP-TV-Z]{5}$'),
  ADD CONSTRAINT "bkg_booking_parties_chk" CHECK ("sender_id" <> "traveler_id"),
  ADD CONSTRAINT "bkg_booking_stops_chk" CHECK ("pickup_stop_id" <> "delivery_stop_id"),
  ADD CONSTRAINT "bkg_booking_split_chk" CHECK ("price_paise" = "commission_paise" + "gst_paise" + "earning_paise"),
  ADD CONSTRAINT "bkg_booking_request_expiry_chk" CHECK ("status" NOT IN ('REQUESTED', 'OFFERED')
    OR "request_expires_at" IS NOT NULL),
  ADD CONSTRAINT "bkg_booking_payment_due_chk" CHECK ("status" <> 'ACCEPTED_AWAITING_PAYMENT'
    OR "payment_due_at" IS NOT NULL),
  -- A cancel reason only on a cancelled booking, and every cancelled booking has one
  ADD CONSTRAINT "bkg_booking_cancel_reason_status_chk" CHECK ("cancel_reason" IS NULL OR "status" IN
    ('CANCELLED_BY_SENDER', 'CANCELLED_BY_TRAVELER', 'CANCELLED_BY_SYSTEM', 'CANCELLED_AT_PICKUP')),
  ADD CONSTRAINT "bkg_booking_cancelled_reason_chk" CHECK ("status" NOT LIKE 'CANCELLED%'
    OR "cancel_reason" IS NOT NULL),
  ADD CONSTRAINT "bkg_booking_ops_attention_chk" CHECK ("ops_attention" IN ('CUSTODY_RESOLUTION')),
  ADD CONSTRAINT "bkg_booking_open_dispute_count_chk" CHECK ("open_dispute_count" >= 0),
  -- The parcel's declared value at request/offer (OP-5); the bounds of shp_shipment_declared_value_chk
  ADD CONSTRAINT "bkg_booking_declared_value_chk" CHECK ("declared_value_paise" BETWEEN 100 AND 500000);

-- Request/offer expiry sweep `marketplace.sweep-requests` (P4-05; schema §1.3a). The payment-due and dispute-window
-- due indexes come with their sweepers (P5-04, P7-04).
CREATE INDEX "bkg_booking_request_expiry_due_idx" ON "app"."bkg_booking" ("request_expires_at")
  WHERE "status" IN ('REQUESTED', 'OFFERED');
-- One live booking per shipment (BOOK-007; architecture §11.4): the backstop of the accept order
CREATE UNIQUE INDEX "bkg_booking_live_shipment_key" ON "app"."bkg_booking" ("shipment_id")
  WHERE "status" IN ('ACCEPTED_AWAITING_PAYMENT', 'CONFIRMED', 'IN_FULFILMENT');
-- One pending request or offer per leg (marketplace spec OP-13 backstop)
CREATE UNIQUE INDEX "bkg_booking_pending_leg_key" ON "app"."bkg_booking" ("shipment_id", "trip_id", "pickup_stop_id",
  "delivery_stop_id") WHERE "status" IN ('REQUESTED', 'OFFERED');

ALTER TABLE "app"."bkg_pending_report"
  ADD CONSTRAINT "bkg_pending_report_type_chk" CHECK ("type" IN ('SENDER_CANCEL', 'TRAVELER_CANCEL',
    'TRAVELER_NO_SHOW', 'SENDER_NO_SHOW', 'RECIPIENT_MISSED', 'TRIP_CANCEL')),
  ADD CONSTRAINT "bkg_pending_report_status_chk" CHECK ("status" IN ('PENDING', 'APPLIED', 'SUPERSEDED')),
  -- The custody stage names (schema §8.1; P6-04 confirms)
  ADD CONSTRAINT "bkg_pending_report_stage_chk" CHECK ("stage" IN ('PICKUP', 'DELIVERY', 'RETURN')),
  ADD CONSTRAINT "bkg_pending_report_reporter_chk" CHECK ("reporter_actor_type" IN ('USER', 'STAFF', 'RECIPIENT',
    'SYSTEM', 'PROVIDER'));

-- Pending-report apply sweep (P6-04; schema §8.2)
CREATE INDEX "bkg_pending_report_apply_due_idx" ON "app"."bkg_pending_report" ("apply_at") WHERE "status" = 'PENDING';

ALTER TABLE "app"."bkg_state_event"
  ADD CONSTRAINT "bkg_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER'));

ALTER TABLE "app"."mtc_alert_log"
  ADD CONSTRAINT "mtc_alert_log_direction_chk" CHECK ("direction" IN ('TO_SENDER', 'TO_TRAVELER'));

ALTER TABLE "app"."rep_rating"
  ADD CONSTRAINT "rep_rating_score_chk" CHECK ("score" BETWEEN 1 AND 5),
  ADD CONSTRAINT "rep_rating_parties_chk" CHECK ("rater_id" <> "ratee_id");

-- Visible ratings per ratee (rep_v_reputation)
CREATE INDEX "rep_rating_visible_ratee_idx" ON "app"."rep_rating" ("ratee_id") WHERE "visible_at" IS NOT NULL;

ALTER TABLE "app"."rep_reliability_mark"
  ADD CONSTRAINT "rep_reliability_mark_type_chk" CHECK ("type" IN ('TRAVELER_CANCELLED', 'TRAVELER_NO_SHOW',
    'TRAVELER_MISSED', 'WITHDREW_AWAITING_PAYMENT')),
  -- A void always has its reason, and only a void does
  ADD CONSTRAINT "rep_reliability_mark_void_chk" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL));

-- Marks in the reliability window that still count (marketplace spec §8.2, §4.6)
CREATE INDEX "rep_reliability_mark_window_idx" ON "app"."rep_reliability_mark" ("traveler_id", "created_at")
  WHERE "voided_at" IS NULL;

-- Append-only triggers (platform spec §2.3)
CREATE TRIGGER "bkg_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."bkg_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "mtc_alert_log_append_only" BEFORE UPDATE OR DELETE ON "app"."mtc_alert_log"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();

-- Read views (schema §11; marketplace spec §2.2): ids and non-personal facts only
-- One row per traveler with any booking (absent = no exposure, no completed delivery): declared value held in
-- AAP, CONFIRMED and IN_FULFILMENT bookings, their count, and completed bookings. The cap tier is not here: the
-- reading contract applies CFG-TRAVELER-CUSTODY-VALUE-CAP (PD-10, PD-25).
CREATE VIEW "app"."bkg_v_traveler_exposure" AS
SELECT b."traveler_id",
       COALESCE(sum(b."declared_value_paise")
         FILTER (WHERE b."status" IN ('ACCEPTED_AWAITING_PAYMENT', 'CONFIRMED', 'IN_FULFILMENT')), 0)::bigint
         AS "exposure_paise",
       (count(*) FILTER (WHERE b."status" IN ('ACCEPTED_AWAITING_PAYMENT', 'CONFIRMED', 'IN_FULFILMENT')))::integer
         AS "live_count",
       (count(*) FILTER (WHERE b."status" = 'COMPLETED'))::integer AS "completed_count"
  FROM "app"."bkg_booking" b
 GROUP BY b."traveler_id";

-- Visible ratings per user; the reader computes the average. The windowed reliability mark count needs the
-- injected `now`, so `reputation.list(userIds, now)` adds it (OP-19).
CREATE VIEW "app"."rep_v_reputation" AS
SELECT r."ratee_id" AS "user_id",
       count(*)::integer AS "rating_count",
       sum(r."score")::integer AS "rating_sum"
  FROM "app"."rep_rating" r
 WHERE r."visible_at" IS NOT NULL
 GROUP BY r."ratee_id";

-- ---------------------------------------------------------------------------------------------------------
-- Grants (platform spec §2.2; checked for every table by test T-DB-03): no DELETE on any marketplace table
-- ---------------------------------------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON
  "app"."bkg_booking", "app"."bkg_pending_report", "app"."rep_rating", "app"."rep_reliability_mark"
  TO api_rw, worker_rw;

GRANT SELECT, INSERT ON "app"."bkg_state_event", "app"."mtc_alert_log" TO api_rw, worker_rw;

GRANT SELECT ON "app"."bkg_v_traveler_exposure", "app"."rep_v_reputation" TO api_rw, worker_rw;
