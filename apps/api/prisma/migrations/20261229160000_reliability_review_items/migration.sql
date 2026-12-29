-- P4-08a: the RELIABILITY_REVIEW review-item type (marketplace spec §8.3, OP-21; backoffice spec §2.1; schema §8.4).
-- `ops_review_item.user_id` (the traveler) with its FK → `idn_user` and index, the type CHECK widened, the subject
-- rule (a RELIABILITY_REVIEW item names its traveler) and one open reliability review per traveler (like route items
-- per trip, backoffice spec §4.2). Opened by `backoffice.open-review-item-reliability-review` on
-- `marketplace.reliability.threshold_reached`; the decision is P9-02. Lock rank 0 (architecture §7.2 "case rows").

-- AlterTable
ALTER TABLE "app"."ops_review_item" ADD COLUMN     "user_id" UUID;

-- CreateIndex
CREATE INDEX "ops_review_item_user_id_idx" ON "app"."ops_review_item"("user_id");

-- AddForeignKey
ALTER TABLE "app"."ops_review_item" ADD CONSTRAINT "ops_review_item_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."idn_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------
-- Hand-written (raw-objects.yaml)

-- Type CHECK widened (contracts REVIEW_ITEM_TYPES)
ALTER TABLE "app"."ops_review_item" DROP CONSTRAINT "ops_review_item_type_chk";
ALTER TABLE "app"."ops_review_item"
  ADD CONSTRAINT "ops_review_item_type_chk" CHECK ("type" IN ('ROUTE_DISTANCE_FALLBACK', 'RELIABILITY_REVIEW')),
  ADD CONSTRAINT "ops_review_item_user_chk" CHECK ("type" <> 'RELIABILITY_REVIEW' OR "user_id" IS NOT NULL);

-- One open reliability review per traveler (marketplace spec §8.3): a second threshold event while open opens nothing
CREATE UNIQUE INDEX "ops_review_item_open_reliability_user_key" ON "app"."ops_review_item" ("type", "user_id")
  WHERE "status" IN ('OPEN', 'IN_PROGRESS') AND "type" = 'RELIABILITY_REVIEW';
