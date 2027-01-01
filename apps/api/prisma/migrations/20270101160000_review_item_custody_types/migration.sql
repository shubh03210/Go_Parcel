-- P6-05: the five custody-raised review-item types (custody spec §2.1, §8.6, OP-17; backoffice spec §2.1, §4.1; Plan
-- P6-05; architecture §6.3 row 15), opened by backoffice subscribers from custody events: `EARLY_DELIVERY`,
-- `DELIVERY_OVERDUE`, `PHOTO_MISSING`, `HANDOVER_SYNC_OVERDUE`, `PACKING_GAP`. The type CHECK is widened (contracts
-- REVIEW_ITEM_TYPES); each of these items names its delivery and booking (the subject rule). One open item per
-- `(type, delivery_id)` is the P6-01 partial unique `ops_review_item_open_delivery_key`. No table change.

-- ---------------------------------------------------------------------------------------------------------
-- Hand-written (raw-objects.yaml)

-- Type CHECK widened (contracts REVIEW_ITEM_TYPES)
ALTER TABLE "app"."ops_review_item" DROP CONSTRAINT "ops_review_item_type_chk";
ALTER TABLE "app"."ops_review_item"
  ADD CONSTRAINT "ops_review_item_type_chk" CHECK ("type" IN ('ROUTE_DISTANCE_FALLBACK', 'RELIABILITY_REVIEW',
    'BENEFICIARY_NAME_REVIEW', 'EARLY_DELIVERY', 'DELIVERY_OVERDUE', 'PHOTO_MISSING', 'HANDOVER_SYNC_OVERDUE',
    'PACKING_GAP')),
  -- A custody-raised item names its delivery and booking (custody spec §8.6 "Keys"; contracts DELIVERY_REVIEW_ITEM_TYPES)
  ADD CONSTRAINT "ops_review_item_delivery_chk" CHECK ("type" NOT IN ('EARLY_DELIVERY', 'DELIVERY_OVERDUE',
    'PHOTO_MISSING', 'HANDOVER_SYNC_OVERDUE', 'PACKING_GAP')
    OR ("delivery_id" IS NOT NULL AND "booking_id" IS NOT NULL));
