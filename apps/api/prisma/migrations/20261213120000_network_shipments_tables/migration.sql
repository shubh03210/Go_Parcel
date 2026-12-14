-- Network and shipments tables (P3-01; schema §7.1, §7.2; docs/approved/modules/network.md §2, shipments.md §2).
-- Prisma-generated DDL first, then the objects Prisma cannot express (each listed in raw-objects.yaml), then the
-- read views (schema §11) and the grants (platform spec §2.2). Value lists are packages/contracts/src/network.ts,
-- shipments.ts and config.ts. Seeds are P3-02.

-- CreateTable
CREATE TABLE "app"."rte_city" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "name" TEXT NOT NULL,
    "name_hi" TEXT,
    "state" TEXT NOT NULL,
    "centroid" geography(Point,4326) NOT NULL,
    "is_pilot" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "rte_city_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rte_place" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "city_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_hi" TEXT,
    "code" TEXT,
    "location" geography(Point,4326) NOT NULL,
    "address" TEXT,
    "is_public" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "rte_place_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rte_city_pair_distance" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "city_a_id" UUID NOT NULL,
    "city_b_id" UUID NOT NULL,
    "distance_m" INTEGER NOT NULL,
    "updated_by" TEXT NOT NULL,

    CONSTRAINT "rte_city_pair_distance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rte_segment_distance" (
    "from_place_id" UUID NOT NULL,
    "to_place_id" UUID NOT NULL,
    "mode" TEXT NOT NULL,
    "distance_m" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "fetched_at" TIMESTAMPTZ NOT NULL,
    "override_reason" TEXT,

    CONSTRAINT "rte_segment_distance_pkey" PRIMARY KEY ("from_place_id","to_place_id","mode")
);

-- CreateTable
CREATE TABLE "app"."rte_trip" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "traveler_id" UUID NOT NULL,
    "mode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "train_number" TEXT,
    "travel_date" DATE,
    "vehicle_id" UUID,
    "coach_enc" BYTEA,
    "seat_enc" BYTEA,
    "seat_position_enc" BYTEA,
    "pnr_enc" BYTEA,
    "cash_enabled" BOOLEAN NOT NULL DEFAULT false,
    "first_departure_at" TIMESTAMPTZ,
    "last_arrival_at" TIMESTAMPTZ,
    "distance_review" BOOLEAN NOT NULL DEFAULT false,
    "published_at" TIMESTAMPTZ,
    "withdrawn_at" TIMESTAMPTZ,
    "cancelled_at" TIMESTAMPTZ,
    "cancel_reason" TEXT,

    CONSTRAINT "rte_trip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rte_trip_stop" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "trip_id" UUID NOT NULL,
    "seq" SMALLINT NOT NULL,
    "place_id" UUID NOT NULL,
    "sched_arrival" TIMESTAMPTZ,
    "sched_departure" TIMESTAMPTZ,
    "est_arrival" TIMESTAMPTZ,
    "est_departure" TIMESTAMPTZ,
    "halt_minutes" SMALLINT,
    "cum_distance_m" INTEGER,
    "distance_source" TEXT,

    CONSTRAINT "rte_trip_stop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rte_trip_capacity" (
    "trip_id" UUID NOT NULL,
    "size_class" TEXT NOT NULL,
    "slots_total" SMALLINT NOT NULL,
    "slots_used" SMALLINT NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "rte_trip_capacity_pkey" PRIMARY KEY ("trip_id","size_class")
);

-- CreateTable
CREATE TABLE "app"."rte_trip_weight" (
    "trip_id" UUID NOT NULL,
    "weight_cap_g" INTEGER NOT NULL,
    "weight_used_g" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "rte_trip_weight_pkey" PRIMARY KEY ("trip_id")
);

-- CreateTable
CREATE TABLE "app"."rte_ticket_proof" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "trip_id" UUID NOT NULL,
    "object_key" TEXT NOT NULL,
    "sha256" BYTEA,
    "ocr_status" TEXT NOT NULL DEFAULT 'NOT_STARTED',
    "ocr_result_enc" BYTEA,
    "verification_status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_staff_id" UUID,
    "reviewed_at" TIMESTAMPTZ,
    "reject_reason" TEXT,

    CONSTRAINT "rte_ticket_proof_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rte_sensitive_access" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "trip_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "viewer_actor_type" TEXT NOT NULL,
    "viewer_actor_id" UUID,
    "booking_id" UUID,
    "purpose" TEXT NOT NULL,

    CONSTRAINT "rte_sensitive_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rte_trip_delay" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "trip_id" UUID NOT NULL,
    "from_seq" SMALLINT NOT NULL,
    "delay_minutes" SMALLINT NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,

    CONSTRAINT "rte_trip_delay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."rte_state_event" (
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

    CONSTRAINT "rte_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."trv_traveler_profile" (
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "cash_opt_in" BOOLEAN NOT NULL DEFAULT false,
    "cash_opt_in_at" TIMESTAMPTZ,
    "rules_accepted_at" TIMESTAMPTZ,

    CONSTRAINT "trv_traveler_profile_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "app"."trv_vehicle" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "owner_id" UUID NOT NULL,
    "registration_enc" BYTEA NOT NULL,
    "registration_hmac" BYTEA NOT NULL,
    "make_model" TEXT NOT NULL,
    "colour" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "verified_at" TIMESTAMPTZ,

    CONSTRAINT "trv_vehicle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."trv_vehicle_document" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "vehicle_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "number_enc" BYTEA,
    "name_on_doc_enc" BYTEA,
    "expires_on" DATE,
    "status" TEXT NOT NULL DEFAULT 'UPLOADING',
    "reviewed_by_staff_id" UUID,
    "reviewed_at" TIMESTAMPTZ,

    CONSTRAINT "trv_vehicle_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."trv_state_event" (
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

    CONSTRAINT "trv_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."shp_category" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_hi" TEXT,
    "prohibited" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "shp_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."shp_shipment" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "sender_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "origin_city_id" UUID,
    "destination_city_id" UUID,
    "size_class" TEXT,
    "weight_g" INTEGER,
    "category_id" UUID,
    "description" TEXT,
    "declared_value_paise" INTEGER,
    "fragile" BOOLEAN NOT NULL DEFAULT false,
    "window_start" TIMESTAMPTZ,
    "window_end" TIMESTAMPTZ,
    "recipient_name_enc" BYTEA,
    "recipient_phone_enc" BYTEA,
    "recipient_phone_hmac" BYTEA,
    "recipient_is_sender" BOOLEAN NOT NULL DEFAULT false,
    "recipient_consent" BOOLEAN NOT NULL DEFAULT false,
    "payment_method" TEXT,
    "published_at" TIMESTAMPTZ,
    "expires_at" TIMESTAMPTZ,
    "cancelled_at" TIMESTAMPTZ,

    CONSTRAINT "shp_shipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."shp_declaration" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "shipment_id" UUID NOT NULL,
    "text_version" TEXT NOT NULL,
    "typed_name_enc" BYTEA NOT NULL,
    "ip_hmac" BYTEA,
    "signed_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "shp_declaration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."shp_sensitive_access" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "shipment_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "viewer_actor_type" TEXT NOT NULL,
    "viewer_actor_id" UUID,
    "purpose" TEXT NOT NULL,

    CONSTRAINT "shp_sensitive_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."shp_state_event" (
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

    CONSTRAINT "shp_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."prc_distance_band" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "code" TEXT NOT NULL,
    "min_m" INTEGER NOT NULL,
    "max_m" INTEGER,
    "effective_from" TIMESTAMPTZ NOT NULL,
    "effective_to" TIMESTAMPTZ,

    CONSTRAINT "prc_distance_band_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."prc_price_table" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "size_class" TEXT NOT NULL,
    "band_id" UUID NOT NULL,
    "price_paise" INTEGER NOT NULL,
    "effective_from" TIMESTAMPTZ NOT NULL,
    "effective_to" TIMESTAMPTZ,
    "config_version" TEXT NOT NULL,

    CONSTRAINT "prc_price_table_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."prc_quote" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "shipment_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "pickup_stop_id" UUID NOT NULL,
    "delivery_stop_id" UUID NOT NULL,
    "distance_m" INTEGER NOT NULL,
    "distance_source" TEXT NOT NULL,
    "band_code" TEXT NOT NULL,
    "price_paise" INTEGER NOT NULL,
    "commission_paise" INTEGER NOT NULL,
    "gst_paise" INTEGER NOT NULL,
    "earning_paise" INTEGER NOT NULL,
    "payment_method" TEXT NOT NULL,
    "config_version" TEXT NOT NULL,
    "valid_until" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "prc_quote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "rte_city_centroid_idx" ON "app"."rte_city" USING GIST ("centroid");

-- CreateIndex
CREATE UNIQUE INDEX "rte_city_name_state_key" ON "app"."rte_city"("name", "state");

-- CreateIndex
CREATE INDEX "rte_place_city_id_type_idx" ON "app"."rte_place"("city_id", "type");

-- CreateIndex
CREATE INDEX "rte_place_location_idx" ON "app"."rte_place" USING GIST ("location");

-- CreateIndex
CREATE INDEX "rte_city_pair_distance_city_b_id_idx" ON "app"."rte_city_pair_distance"("city_b_id");

-- CreateIndex
CREATE UNIQUE INDEX "rte_city_pair_distance_city_a_id_city_b_id_key" ON "app"."rte_city_pair_distance"("city_a_id", "city_b_id");

-- CreateIndex
CREATE INDEX "rte_segment_distance_to_place_id_idx" ON "app"."rte_segment_distance"("to_place_id");

-- CreateIndex
CREATE INDEX "rte_trip_traveler_id_status_idx" ON "app"."rte_trip"("traveler_id", "status");

-- CreateIndex
CREATE INDEX "rte_trip_vehicle_id_idx" ON "app"."rte_trip"("vehicle_id");

-- CreateIndex
CREATE INDEX "rte_trip_stop_place_id_sched_departure_idx" ON "app"."rte_trip_stop"("place_id", "sched_departure");

-- CreateIndex
CREATE UNIQUE INDEX "rte_trip_stop_trip_id_seq_key" ON "app"."rte_trip_stop"("trip_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "rte_trip_stop_trip_id_place_id_key" ON "app"."rte_trip_stop"("trip_id", "place_id");

-- CreateIndex
CREATE INDEX "rte_ticket_proof_verification_status_idx" ON "app"."rte_ticket_proof"("verification_status");

-- CreateIndex
CREATE INDEX "rte_ticket_proof_trip_id_created_at_idx" ON "app"."rte_ticket_proof"("trip_id", "created_at");

-- CreateIndex
CREATE INDEX "rte_ticket_proof_reviewed_by_staff_id_idx" ON "app"."rte_ticket_proof"("reviewed_by_staff_id");

-- CreateIndex
CREATE INDEX "rte_sensitive_access_trip_id_created_at_idx" ON "app"."rte_sensitive_access"("trip_id", "created_at");

-- CreateIndex
CREATE INDEX "rte_trip_delay_trip_id_created_at_idx" ON "app"."rte_trip_delay"("trip_id", "created_at");

-- CreateIndex
CREATE INDEX "rte_state_event_aggregate_id_created_at_idx" ON "app"."rte_state_event"("aggregate_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "trv_vehicle_registration_hmac_key" ON "app"."trv_vehicle"("registration_hmac");

-- CreateIndex
CREATE INDEX "trv_vehicle_owner_id_idx" ON "app"."trv_vehicle"("owner_id");

-- CreateIndex
CREATE INDEX "trv_vehicle_document_vehicle_id_kind_idx" ON "app"."trv_vehicle_document"("vehicle_id", "kind");

-- CreateIndex
CREATE INDEX "trv_vehicle_document_reviewed_by_staff_id_idx" ON "app"."trv_vehicle_document"("reviewed_by_staff_id");

-- CreateIndex
CREATE INDEX "trv_state_event_aggregate_id_created_at_idx" ON "app"."trv_state_event"("aggregate_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "shp_category_code_key" ON "app"."shp_category"("code");

-- CreateIndex
CREATE INDEX "shp_shipment_sender_id_status_idx" ON "app"."shp_shipment"("sender_id", "status");

-- CreateIndex
CREATE INDEX "shp_shipment_origin_city_id_idx" ON "app"."shp_shipment"("origin_city_id");

-- CreateIndex
CREATE INDEX "shp_shipment_destination_city_id_idx" ON "app"."shp_shipment"("destination_city_id");

-- CreateIndex
CREATE INDEX "shp_shipment_category_id_idx" ON "app"."shp_shipment"("category_id");

-- CreateIndex
CREATE INDEX "shp_declaration_shipment_id_signed_at_idx" ON "app"."shp_declaration"("shipment_id", "signed_at");

-- CreateIndex
CREATE INDEX "shp_sensitive_access_shipment_id_created_at_idx" ON "app"."shp_sensitive_access"("shipment_id", "created_at");

-- CreateIndex
CREATE INDEX "shp_state_event_aggregate_id_created_at_idx" ON "app"."shp_state_event"("aggregate_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "prc_distance_band_code_effective_from_key" ON "app"."prc_distance_band"("code", "effective_from");

-- CreateIndex
CREATE INDEX "prc_price_table_band_id_idx" ON "app"."prc_price_table"("band_id");

-- CreateIndex
CREATE UNIQUE INDEX "prc_price_table_size_class_band_id_effective_from_key" ON "app"."prc_price_table"("size_class", "band_id", "effective_from");

-- CreateIndex
CREATE INDEX "prc_quote_shipment_id_trip_id_created_at_idx" ON "app"."prc_quote"("shipment_id", "trip_id", "created_at");

-- CreateIndex
CREATE INDEX "prc_quote_trip_id_idx" ON "app"."prc_quote"("trip_id");

-- CreateIndex
CREATE INDEX "prc_quote_pickup_stop_id_idx" ON "app"."prc_quote"("pickup_stop_id");

-- CreateIndex
CREATE INDEX "prc_quote_delivery_stop_id_idx" ON "app"."prc_quote"("delivery_stop_id");

-- AddForeignKey
ALTER TABLE "app"."rte_place" ADD CONSTRAINT "rte_place_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "app"."rte_city"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_city_pair_distance" ADD CONSTRAINT "rte_city_pair_distance_city_a_id_fkey" FOREIGN KEY ("city_a_id") REFERENCES "app"."rte_city"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_city_pair_distance" ADD CONSTRAINT "rte_city_pair_distance_city_b_id_fkey" FOREIGN KEY ("city_b_id") REFERENCES "app"."rte_city"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_segment_distance" ADD CONSTRAINT "rte_segment_distance_from_place_id_fkey" FOREIGN KEY ("from_place_id") REFERENCES "app"."rte_place"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_segment_distance" ADD CONSTRAINT "rte_segment_distance_to_place_id_fkey" FOREIGN KEY ("to_place_id") REFERENCES "app"."rte_place"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_trip" ADD CONSTRAINT "rte_trip_traveler_id_fkey" FOREIGN KEY ("traveler_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_trip" ADD CONSTRAINT "rte_trip_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "app"."trv_vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_trip_stop" ADD CONSTRAINT "rte_trip_stop_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_trip_stop" ADD CONSTRAINT "rte_trip_stop_place_id_fkey" FOREIGN KEY ("place_id") REFERENCES "app"."rte_place"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_trip_capacity" ADD CONSTRAINT "rte_trip_capacity_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_trip_weight" ADD CONSTRAINT "rte_trip_weight_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_ticket_proof" ADD CONSTRAINT "rte_ticket_proof_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_ticket_proof" ADD CONSTRAINT "rte_ticket_proof_reviewed_by_staff_id_fkey" FOREIGN KEY ("reviewed_by_staff_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_sensitive_access" ADD CONSTRAINT "rte_sensitive_access_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."rte_trip_delay" ADD CONSTRAINT "rte_trip_delay_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."trv_traveler_profile" ADD CONSTRAINT "trv_traveler_profile_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."trv_vehicle" ADD CONSTRAINT "trv_vehicle_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."trv_vehicle_document" ADD CONSTRAINT "trv_vehicle_document_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "app"."trv_vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."trv_vehicle_document" ADD CONSTRAINT "trv_vehicle_document_reviewed_by_staff_id_fkey" FOREIGN KEY ("reviewed_by_staff_id") REFERENCES "app"."idn_staff_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."shp_shipment" ADD CONSTRAINT "shp_shipment_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."shp_shipment" ADD CONSTRAINT "shp_shipment_origin_city_id_fkey" FOREIGN KEY ("origin_city_id") REFERENCES "app"."rte_city"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."shp_shipment" ADD CONSTRAINT "shp_shipment_destination_city_id_fkey" FOREIGN KEY ("destination_city_id") REFERENCES "app"."rte_city"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."shp_shipment" ADD CONSTRAINT "shp_shipment_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "app"."shp_category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."shp_declaration" ADD CONSTRAINT "shp_declaration_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "app"."shp_shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."shp_sensitive_access" ADD CONSTRAINT "shp_sensitive_access_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "app"."shp_shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."prc_price_table" ADD CONSTRAINT "prc_price_table_band_id_fkey" FOREIGN KEY ("band_id") REFERENCES "app"."prc_distance_band"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."prc_quote" ADD CONSTRAINT "prc_quote_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "app"."shp_shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."prc_quote" ADD CONSTRAINT "prc_quote_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."rte_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."prc_quote" ADD CONSTRAINT "prc_quote_pickup_stop_id_fkey" FOREIGN KEY ("pickup_stop_id") REFERENCES "app"."rte_trip_stop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."prc_quote" ADD CONSTRAINT "prc_quote_delivery_stop_id_fkey" FOREIGN KEY ("delivery_stop_id") REFERENCES "app"."rte_trip_stop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------
-- Raw objects (raw-objects.yaml)
-- ---------------------------------------------------------------------------------------------------------

-- Partial indexes (schema §7.1, §7.2, §1.3a; network spec §2.1, OP-19; shipments spec §2.1, OP-11)
CREATE UNIQUE INDEX "rte_place_type_code_key" ON "app"."rte_place" ("type", "code") WHERE "code" IS NOT NULL;
-- Trip start/expiry sweeps (P4-05)
CREATE INDEX "rte_trip_departure_due_idx" ON "app"."rte_trip" ("first_departure_at")
  WHERE "status" IN ('PUBLISHED', 'WITHDRAWN');
-- network.train-status poll window (network spec §12.1, OP-19)
CREATE INDEX "rte_trip_train_arrival_idx" ON "app"."rte_trip" ("last_arrival_at")
  WHERE "mode" = 'TRAIN' AND "status" IN ('PUBLISHED', 'WITHDRAWN', 'IN_PROGRESS');
-- Matching by city pair (MATCH-001)
CREATE INDEX "shp_shipment_open_city_pair_idx" ON "app"."shp_shipment" ("origin_city_id", "destination_city_id")
  WHERE "status" = 'OPEN';
-- OPEN → EXPIRED sweep (P4-05; schema §1.3a)
CREATE INDEX "shp_shipment_expiry_due_idx" ON "app"."shp_shipment" ("expires_at") WHERE "status" = 'OPEN';
-- Never-published draft retention sweep (shipments spec §7.1, OP-11)
CREATE INDEX "shp_shipment_draft_retention_idx" ON "app"."shp_shipment" ("updated_at")
  WHERE "status" = 'DRAFT' AND "published_at" IS NULL;

-- Exclusion constraints
-- A traveler's submitted trips never overlap in scheduled time (schema §7.1; TRIP-001 `TRIP_OVERLAP`, SQLSTATE 23P01)
ALTER TABLE "app"."rte_trip" ADD CONSTRAINT "rte_trip_no_overlap_excl" EXCLUDE USING gist (
  "traveler_id" WITH =,
  tstzrange("first_departure_at", "last_arrival_at") WITH &&
) WHERE ("status" IN ('PENDING_VERIFICATION', 'PUBLISHED', 'WITHDRAWN', 'IN_PROGRESS'));
-- No two bands overlap in distance within overlapping effective periods (schema §7.2)
ALTER TABLE "app"."prc_distance_band" ADD CONSTRAINT "prc_distance_band_no_overlap_excl" EXCLUDE USING gist (
  int4range("min_m", "max_m", '[)') WITH &&,
  tstzrange("effective_from", "effective_to") WITH &&
);

-- CHECK constraints (value lists: packages/contracts/src/network.ts, shipments.ts; config.ts TRAVEL_MODES,
-- SIZE_CLASSES; actors.ts ACTOR_TYPES)
ALTER TABLE "app"."rte_place"
  ADD CONSTRAINT "rte_place_type_chk" CHECK ("type" IN ('STATION', 'BUS_STAND', 'MEETING_POINT')),
  -- A station needs its station code for schedule matching (network spec §7.1)
  ADD CONSTRAINT "rte_place_station_code_chk" CHECK ("type" <> 'STATION' OR "code" IS NOT NULL);

ALTER TABLE "app"."rte_city_pair_distance"
  -- One row per unordered pair (schema §7.1)
  ADD CONSTRAINT "rte_city_pair_distance_order_chk" CHECK ("city_a_id" < "city_b_id"),
  ADD CONSTRAINT "rte_city_pair_distance_distance_chk" CHECK ("distance_m" > 0);

ALTER TABLE "app"."rte_segment_distance"
  ADD CONSTRAINT "rte_segment_distance_mode_chk" CHECK ("mode" IN ('TRAIN', 'BUS', 'CAR')),
  ADD CONSTRAINT "rte_segment_distance_source_chk" CHECK ("source" IN ('SCHEDULE', 'ROUTING', 'OPS_OVERRIDE')),
  ADD CONSTRAINT "rte_segment_distance_distance_chk" CHECK ("distance_m" >= 0),
  ADD CONSTRAINT "rte_segment_distance_override_chk" CHECK (("source" = 'OPS_OVERRIDE') = ("override_reason" IS NOT NULL)),
  ADD CONSTRAINT "rte_segment_distance_places_chk" CHECK ("from_place_id" <> "to_place_id");

ALTER TABLE "app"."rte_trip"
  ADD CONSTRAINT "rte_trip_mode_chk" CHECK ("mode" IN ('TRAIN', 'BUS', 'CAR')),
  ADD CONSTRAINT "rte_trip_status_chk" CHECK ("status" IN ('DRAFT', 'PENDING_VERIFICATION', 'PUBLISHED', 'WITHDRAWN',
    'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'EXPIRED')),
  ADD CONSTRAINT "rte_trip_train_fields_chk" CHECK ("mode" = 'TRAIN' OR ("train_number" IS NULL AND "pnr_enc" IS NULL)),
  ADD CONSTRAINT "rte_trip_vehicle_chk" CHECK ("mode" = 'CAR' OR "vehicle_id" IS NULL),
  -- Date and scheduled times are NULL only in DRAFT (network spec OP-5), or in a draft that was cancelled (§4.6)
  ADD CONSTRAINT "rte_trip_schedule_chk" CHECK ("status" IN ('DRAFT', 'CANCELLED') OR ("travel_date" IS NOT NULL
    AND "first_departure_at" IS NOT NULL AND "last_arrival_at" IS NOT NULL AND "last_arrival_at" > "first_departure_at")),
  -- TRAIN_NUMBER_PATTERN (network spec OP-26); required once the trip leaves DRAFT (§4.2)
  ADD CONSTRAINT "rte_trip_train_number_chk" CHECK ("mode" <> 'TRAIN' OR "status" IN ('DRAFT', 'CANCELLED')
    OR COALESCE("train_number" ~ '^[0-9]{5}$', false)),
  ADD CONSTRAINT "rte_trip_cancelled_chk" CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL)),
  -- TRIP_CANCEL_REASONS (network spec §4.6, OP-7 b)
  ADD CONSTRAINT "rte_trip_cancel_reason_chk" CHECK ("cancel_reason" IN ('PLANS_CHANGED',
    'TRAVEL_CANCELLED_BY_OPERATOR', 'PERSONAL_EMERGENCY', 'OTHER')),
  ADD CONSTRAINT "rte_trip_cancel_reason_set_chk" CHECK (("cancelled_at" IS NULL) = ("cancel_reason" IS NULL));

ALTER TABLE "app"."rte_trip_stop"
  ADD CONSTRAINT "rte_trip_stop_distance_source_chk" CHECK ("distance_source" IN ('SCHEDULE', 'ROUTING',
    'CITY_PAIR_FALLBACK')),
  ADD CONSTRAINT "rte_trip_stop_seq_chk" CHECK ("seq" >= 0),
  ADD CONSTRAINT "rte_trip_stop_halt_chk" CHECK ("halt_minutes" IS NULL OR "halt_minutes" >= 0),
  ADD CONSTRAINT "rte_trip_stop_times_chk" CHECK ("sched_departure" IS NULL OR "sched_arrival" IS NULL
    OR "sched_departure" >= "sched_arrival"),
  ADD CONSTRAINT "rte_trip_stop_distance_chk" CHECK (("cum_distance_m" IS NULL) = ("distance_source" IS NULL));

ALTER TABLE "app"."rte_trip_capacity"
  ADD CONSTRAINT "rte_trip_capacity_size_class_chk" CHECK ("size_class" IN ('S', 'M', 'L')),
  ADD CONSTRAINT "rte_trip_capacity_slots_chk" CHECK (0 <= "slots_used" AND "slots_used" <= "slots_total");

ALTER TABLE "app"."rte_trip_weight"
  ADD CONSTRAINT "rte_trip_weight_used_chk" CHECK (0 <= "weight_used_g" AND "weight_used_g" <= "weight_cap_g");

ALTER TABLE "app"."rte_ticket_proof"
  ADD CONSTRAINT "rte_ticket_proof_verification_status_chk" CHECK ("verification_status" IN ('PENDING', 'VERIFIED',
    'REJECTED', 'NEEDS_REUPLOAD')),
  -- network spec OP-15
  ADD CONSTRAINT "rte_ticket_proof_ocr_status_chk" CHECK ("ocr_status" IN ('NOT_STARTED', 'DONE', 'FAILED',
    'UNAVAILABLE')),
  ADD CONSTRAINT "rte_ticket_proof_reject_reason_chk" CHECK ("verification_status" NOT IN ('REJECTED', 'NEEDS_REUPLOAD')
    OR "reject_reason" IS NOT NULL);

ALTER TABLE "app"."rte_sensitive_access"
  ADD CONSTRAINT "rte_sensitive_access_kind_chk" CHECK ("kind" IN ('SEAT_REVEAL', 'PNR_VIEW')),
  ADD CONSTRAINT "rte_sensitive_access_viewer_chk" CHECK ("viewer_actor_type" IN ('USER', 'STAFF', 'RECIPIENT',
    'SYSTEM', 'PROVIDER'));

-- Delay reports (network spec §4.7, §12.1, OP-6)
ALTER TABLE "app"."rte_trip_delay"
  ADD CONSTRAINT "rte_trip_delay_reason_chk" CHECK ("reason" IN ('OUTSIDE_CONTROL', 'OWN')),
  ADD CONSTRAINT "rte_trip_delay_source_chk" CHECK ("source" IN ('TRAVELER', 'RUNNING_STATUS')),
  ADD CONSTRAINT "rte_trip_delay_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER')),
  -- DELAY_MAX_MINUTES
  ADD CONSTRAINT "rte_trip_delay_minutes_chk" CHECK ("delay_minutes" BETWEEN 1 AND 1440),
  ADD CONSTRAINT "rte_trip_delay_from_seq_chk" CHECK ("from_seq" >= 0),
  -- Running status is the system and always outside the traveler's control (§12.1)
  ADD CONSTRAINT "rte_trip_delay_running_status_chk" CHECK ("source" <> 'RUNNING_STATUS'
    OR ("reason" = 'OUTSIDE_CONTROL' AND "actor_type" = 'SYSTEM'));

ALTER TABLE "app"."rte_state_event"
  ADD CONSTRAINT "rte_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER'));

ALTER TABLE "app"."trv_traveler_profile"
  ADD CONSTRAINT "trv_traveler_profile_cash_opt_in_chk" CHECK (NOT "cash_opt_in" OR "cash_opt_in_at" IS NOT NULL);

ALTER TABLE "app"."trv_vehicle"
  ADD CONSTRAINT "trv_vehicle_status_chk" CHECK ("status" IN ('PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED')),
  ADD CONSTRAINT "trv_vehicle_verified_chk" CHECK ("status" <> 'VERIFIED' OR "verified_at" IS NOT NULL);

ALTER TABLE "app"."trv_vehicle_document"
  ADD CONSTRAINT "trv_vehicle_document_kind_chk" CHECK ("kind" IN ('DRIVING_LICENCE', 'REGISTRATION', 'INSURANCE')),
  -- network spec OP-14
  ADD CONSTRAINT "trv_vehicle_document_status_chk" CHECK ("status" IN ('UPLOADING', 'PENDING', 'VERIFIED', 'REJECTED')),
  ADD CONSTRAINT "trv_vehicle_document_insurance_expiry_chk" CHECK ("kind" <> 'INSURANCE' OR "status" = 'UPLOADING'
    OR "expires_on" IS NOT NULL);

ALTER TABLE "app"."trv_state_event"
  ADD CONSTRAINT "trv_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER'));

ALTER TABLE "app"."shp_category"
  ADD CONSTRAINT "shp_category_code_chk" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,39}$');

ALTER TABLE "app"."shp_shipment"
  ADD CONSTRAINT "shp_shipment_status_chk" CHECK ("status" IN ('DRAFT', 'OPEN', 'LOCKED', 'IN_DELIVERY', 'CLOSED',
    'EXPIRED', 'CANCELLED')),
  ADD CONSTRAINT "shp_shipment_cities_chk" CHECK ("origin_city_id" <> "destination_city_id"),
  ADD CONSTRAINT "shp_shipment_declared_value_chk" CHECK ("declared_value_paise" BETWEEN 100 AND 500000),
  ADD CONSTRAINT "shp_shipment_payment_method_chk" CHECK ("payment_method" IN ('ONLINE', 'CASH_PICKUP', 'COD')),
  ADD CONSTRAINT "shp_shipment_size_class_chk" CHECK ("size_class" IN ('S', 'M', 'L')),
  ADD CONSTRAINT "shp_shipment_weight_chk" CHECK ("weight_g" > 0),
  ADD CONSTRAINT "shp_shipment_description_chk" CHECK (char_length("description") BETWEEN 5 AND 200),
  ADD CONSTRAINT "shp_shipment_window_chk" CHECK ("window_end" > "window_start"),
  ADD CONSTRAINT "shp_shipment_recipient_phone_chk" CHECK (("recipient_phone_enc" IS NULL) = ("recipient_phone_hmac" IS NULL)),
  -- Every input field is set once the parcel leaves DRAFT (shipments spec OP-1)
  ADD CONSTRAINT "shp_shipment_publish_fields_chk" CHECK ("status" IN ('DRAFT', 'CANCELLED') OR (
    "origin_city_id" IS NOT NULL AND "destination_city_id" IS NOT NULL AND "size_class" IS NOT NULL
    AND "weight_g" IS NOT NULL AND "category_id" IS NOT NULL AND "description" IS NOT NULL
    AND "declared_value_paise" IS NOT NULL AND "window_start" IS NOT NULL AND "window_end" IS NOT NULL
    AND "payment_method" IS NOT NULL AND "recipient_consent")),
  -- The recipient's contact is on file in the live states; CLOSED and EXPIRED parcels may be anonymised (schema §10)
  ADD CONSTRAINT "shp_shipment_recipient_contact_chk" CHECK ("status" NOT IN ('OPEN', 'LOCKED', 'IN_DELIVERY')
    OR "recipient_is_sender" OR ("recipient_name_enc" IS NOT NULL AND "recipient_phone_enc" IS NOT NULL)),
  -- "Send to myself" stores no recipient name or phone (shipments spec OP-4)
  ADD CONSTRAINT "shp_shipment_recipient_is_sender_chk" CHECK (NOT "recipient_is_sender"
    OR ("recipient_name_enc" IS NULL AND "recipient_phone_enc" IS NULL)),
  ADD CONSTRAINT "shp_shipment_cancelled_chk" CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL));

ALTER TABLE "app"."shp_sensitive_access"
  ADD CONSTRAINT "shp_sensitive_access_kind_chk" CHECK ("kind" IN ('RECIPIENT_CONTACT_DECRYPT', 'STAFF_REVEAL')),
  ADD CONSTRAINT "shp_sensitive_access_field_chk" CHECK ("field" IN ('recipient_phone', 'recipient_name')),
  ADD CONSTRAINT "shp_sensitive_access_viewer_chk" CHECK ("viewer_actor_type" IN ('USER', 'STAFF', 'RECIPIENT',
    'SYSTEM', 'PROVIDER'));

ALTER TABLE "app"."shp_state_event"
  ADD CONSTRAINT "shp_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER'));

ALTER TABLE "app"."prc_distance_band"
  ADD CONSTRAINT "prc_distance_band_range_chk" CHECK ("max_m" IS NULL OR "max_m" > "min_m"),
  ADD CONSTRAINT "prc_distance_band_min_chk" CHECK ("min_m" >= 0);

ALTER TABLE "app"."prc_price_table"
  ADD CONSTRAINT "prc_price_table_size_class_chk" CHECK ("size_class" IN ('S', 'M', 'L')),
  ADD CONSTRAINT "prc_price_table_price_chk" CHECK ("price_paise" > 0);

ALTER TABLE "app"."prc_quote"
  ADD CONSTRAINT "prc_quote_split_chk" CHECK ("price_paise" = "commission_paise" + "gst_paise" + "earning_paise"),
  ADD CONSTRAINT "prc_quote_distance_source_chk" CHECK ("distance_source" IN ('SCHEDULE', 'ROUTING',
    'CITY_PAIR_FALLBACK')),
  ADD CONSTRAINT "prc_quote_payment_method_chk" CHECK ("payment_method" IN ('ONLINE', 'CASH_PICKUP', 'COD')),
  ADD CONSTRAINT "prc_quote_distance_chk" CHECK ("distance_m" > 0),
  ADD CONSTRAINT "prc_quote_stops_chk" CHECK ("pickup_stop_id" <> "delivery_stop_id");

-- Append-only triggers (platform spec §2.3)
CREATE TRIGGER "rte_sensitive_access_append_only" BEFORE UPDATE OR DELETE ON "app"."rte_sensitive_access"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "rte_trip_delay_append_only" BEFORE UPDATE OR DELETE ON "app"."rte_trip_delay"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "rte_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."rte_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "trv_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."trv_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "shp_declaration_append_only" BEFORE UPDATE OR DELETE ON "app"."shp_declaration"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "shp_sensitive_access_append_only" BEFORE UPDATE OR DELETE ON "app"."shp_sensitive_access"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "shp_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."shp_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "prc_quote_append_only" BEFORE UPDATE OR DELETE ON "app"."prc_quote"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();

-- Read views (schema §11; network spec §2.5): ids and non-personal facts only
-- Stops of PUBLISHED trips that have a distance; car trips only at public, active meeting points (TRIP-001 AC 3).
-- Free capacity is read under lock through network.capacity.get; short_halt is computed by the reading contract.
CREATE VIEW "app"."rte_v_matchable_stop" AS
SELECT t."id" AS "trip_id",
       t."traveler_id",
       t."mode",
       s."id" AS "stop_id",
       s."seq",
       s."place_id",
       p."type" AS "place_type",
       p."city_id",
       s."sched_arrival",
       s."sched_departure",
       s."est_arrival",
       s."est_departure",
       s."halt_minutes",
       s."cum_distance_m",
       s."distance_source",
       t."cash_enabled",
       t."first_departure_at"
  FROM "app"."rte_trip" t
  JOIN "app"."rte_trip_stop" s ON s."trip_id" = t."id"
  JOIN "app"."rte_place" p ON p."id" = s."place_id"
 WHERE t."status" = 'PUBLISHED'
   AND s."cum_distance_m" IS NOT NULL
   AND (t."mode" <> 'CAR' OR (p."type" = 'MEETING_POINT' AND p."is_public" AND p."active"));

-- One row per trip: cash allowed only when the traveler opted in and the trip offers cash (PD-19; PAY-003/004)
CREATE VIEW "app"."trv_v_cash_eligibility" AS
SELECT t."id" AS "trip_id",
       t."traveler_id",
       COALESCE(tp."cash_opt_in", false) AS "cash_opt_in",
       t."cash_enabled",
       (COALESCE(tp."cash_opt_in", false) AND t."cash_enabled") AS "cash_allowed"
  FROM "app"."rte_trip" t
  LEFT JOIN "app"."trv_traveler_profile" tp ON tp."user_id" = t."traveler_id";

-- ---------------------------------------------------------------------------------------------------------
-- Grants (platform spec §2.2; checked for every table by test T-DB-03)
-- ---------------------------------------------------------------------------------------------------------

-- Mutable tables
GRANT SELECT, INSERT, UPDATE ON
  "app"."rte_city", "app"."rte_place", "app"."rte_city_pair_distance", "app"."rte_segment_distance",
  "app"."rte_trip", "app"."rte_trip_stop", "app"."rte_trip_capacity", "app"."rte_trip_weight",
  "app"."rte_ticket_proof", "app"."trv_traveler_profile", "app"."trv_vehicle", "app"."trv_vehicle_document",
  "app"."shp_category", "app"."shp_shipment", "app"."prc_distance_band", "app"."prc_price_table"
  TO api_rw, worker_rw;

-- Append-only tables
GRANT SELECT, INSERT ON
  "app"."rte_sensitive_access", "app"."rte_trip_delay", "app"."rte_state_event", "app"."trv_state_event",
  "app"."shp_declaration", "app"."shp_sensitive_access", "app"."shp_state_event", "app"."prc_quote"
  TO api_rw, worker_rw;

-- Replacing a DRAFT trip's stop list (network spec OP-7 a; the command checks the trip is DRAFT)
GRANT DELETE ON "app"."rte_trip_stop" TO api_rw;
-- Deleting never-published drafts: retention sweeper and PD-42 reset (shipments spec OP-11)
GRANT DELETE ON "app"."shp_shipment" TO api_rw, worker_rw;

-- Read views
GRANT SELECT ON "app"."rte_v_matchable_stop", "app"."trv_v_cash_eligibility" TO api_rw, worker_rw;
