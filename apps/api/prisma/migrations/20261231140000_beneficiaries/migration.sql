-- P5-08: beneficiaries (money spec §12, §19, OP-14; backoffice spec §2.1; schema §6.1, §8.4, §10).
-- `pay_beneficiary.details_enc` becomes NULL-able: `anonymiseSubject` nulls it on account deletion (money spec §19),
-- keeping only the masked copy. The BENEFICIARY_NAME_REVIEW review-item type (opened by
-- `backoffice.open-review-item-beneficiary-name-review` on `money.beneficiary.name_review_needed`; the decision is
-- P9-07): the type CHECK widened, the subject rule (the item names the account holder) and one open name review per
-- person (as reliability reviews per traveler, backoffice spec §4.2).

-- AlterTable
ALTER TABLE "app"."pay_beneficiary" ALTER COLUMN "details_enc" DROP NOT NULL;

-- ---------------------------------------------------------------------------------------------------------
-- Hand-written (raw-objects.yaml)

-- Type CHECK widened (contracts REVIEW_ITEM_TYPES); the subject rule re-created for both user-keyed types
ALTER TABLE "app"."ops_review_item" DROP CONSTRAINT "ops_review_item_type_chk";
ALTER TABLE "app"."ops_review_item" DROP CONSTRAINT "ops_review_item_user_chk";
ALTER TABLE "app"."ops_review_item"
  ADD CONSTRAINT "ops_review_item_type_chk" CHECK ("type" IN ('ROUTE_DISTANCE_FALLBACK', 'RELIABILITY_REVIEW',
    'BENEFICIARY_NAME_REVIEW')),
  ADD CONSTRAINT "ops_review_item_user_chk" CHECK ("type" NOT IN ('RELIABILITY_REVIEW', 'BENEFICIARY_NAME_REVIEW')
    OR "user_id" IS NOT NULL);

-- One open beneficiary name review per person (money spec §12.1, OP-14): a second mismatch while open opens nothing
CREATE UNIQUE INDEX "ops_review_item_open_beneficiary_user_key" ON "app"."ops_review_item" ("type", "user_id")
  WHERE "status" IN ('OPEN', 'IN_PROGRESS') AND "type" = 'BENEFICIARY_NAME_REVIEW';
