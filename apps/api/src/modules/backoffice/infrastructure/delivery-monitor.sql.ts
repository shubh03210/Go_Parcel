// Backoffice's part of the delivery monitor (custody spec §13; P6-09a): its own review items and support cases per
// delivery (one query per page), and the `early` view, which backoffice drives because its membership is an open
// `EARLY_DELIVERY` review item (index `ops_review_item_open_delivery_key (type, delivery_id)` WHERE open).
import type { ReviewItemStatus, ReviewItemType } from '@goparcel/contracts';
import { defineSql } from '../../../platform/db/index.js';

/**
 * `early`: deliveries with an open `EARLY_DELIVERY` item, oldest item first (keyset `(created_at, delivery_id)`).
 * $1 cursor time, $2 cursor id (both null = first page), $3 limit.
 */
export const earlyDeliveryKeys = defineSql<
  [Date | null, string | null, number],
  { id: string; sort_at: Date }
>(`
  SELECT delivery_id::text AS id, created_at AS sort_at FROM app.ops_review_item
   WHERE type = 'EARLY_DELIVERY' AND status IN ('OPEN', 'IN_PROGRESS') AND delivery_id IS NOT NULL
     AND ($1::timestamptz IS NULL OR (created_at, delivery_id) > ($1::timestamptz, $2::uuid))
   ORDER BY created_at, delivery_id
   LIMIT $3`);

/** Open review items of the listed deliveries. $1 delivery ids. */
export const openReviewItemsOf = defineSql<
  [string[]],
  { id: string; delivery_id: string; type: ReviewItemType; status: ReviewItemStatus }
>(`
  SELECT id::text, delivery_id::text, type, status FROM app.ops_review_item
   WHERE delivery_id = ANY($1::uuid[]) AND status IN ('OPEN', 'IN_PROGRESS')
   ORDER BY created_at, id`);

/** Support-case counts of the listed deliveries (open = not RESOLVED or CLOSED). $1 delivery ids. */
export const supportCaseCountsOf = defineSql<
  [string[]],
  { delivery_id: string; open: number; total: number }
>(`
  SELECT delivery_id::text,
         count(*) FILTER (WHERE status NOT IN ('RESOLVED', 'CLOSED'))::int AS open,
         count(*)::int AS total
    FROM app.ops_support_case WHERE delivery_id = ANY($1::uuid[])
   GROUP BY delivery_id`);

/** Every review item of one delivery (the detail). $1 delivery. */
export const reviewItemsOfDelivery = defineSql<
  [string],
  { id: string; type: ReviewItemType; status: ReviewItemStatus; sla_due_at: Date; created_at: Date }
>(`
  SELECT id::text, type, status, sla_due_at, created_at FROM app.ops_review_item
   WHERE delivery_id = $1::uuid ORDER BY created_at, id`);
