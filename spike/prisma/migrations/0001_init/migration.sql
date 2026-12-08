-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "app";

-- CreateTable
CREATE TABLE "app"."spk_trip" (
    "id" UUID NOT NULL,
    "capacity" INTEGER NOT NULL,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spk_trip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."spk_booking" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spk_booking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."plt_idempotency_record" (
    "actor" TEXT NOT NULL,
    "key" UUID NOT NULL,
    "request_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "response" JSONB,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plt_idempotency_record_pkey" PRIMARY KEY ("actor","key")
);

-- CreateTable
CREATE TABLE "app"."spk_due_item" (
    "id" UUID NOT NULL,
    "due_at" TIMESTAMPTZ NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "spk_due_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."plt_sweep_lease" (
    "sweeper" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "claimed_by" TEXT NOT NULL,
    "claimed_until" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "plt_sweep_lease_pkey" PRIMARY KEY ("sweeper","entity_id")
);

-- CreateIndex
CREATE INDEX "spk_booking_trip_id_idx" ON "app"."spk_booking"("trip_id");

-- AddForeignKey
ALTER TABLE "app"."spk_booking" ADD CONSTRAINT "spk_booking_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "app"."spk_trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Raw-SQL object (not expressible in Prisma), registered in raw-objects.yaml:
CREATE INDEX "spk_due_item_open_due_idx" ON "app"."spk_due_item" ("due_at") WHERE "status" = 'OPEN';
