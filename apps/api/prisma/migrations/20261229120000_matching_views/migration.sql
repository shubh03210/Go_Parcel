-- P4-02 matching read views (marketplace spec §4.1, OP-6, OP-7; network spec §2.5; shipments spec §6.3; Database
-- Schema §11). Views expose ids and non-personal facts only. Hand-written objects: prisma/raw-objects.yaml.

-- rte_v_matchable_stop (network): two columns appended — the trip's `published_at` (MATCH-002 tie-break "earliest
-- published", OP-7) and the stop's place name (match results show the concrete stop). Same rows as before.
CREATE OR REPLACE VIEW "app"."rte_v_matchable_stop" AS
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
       t."first_departure_at",
       t."published_at",
       p."name" AS "place_name"
  FROM "app"."rte_trip" t
  JOIN "app"."rte_trip_stop" s ON s."trip_id" = t."id"
  JOIN "app"."rte_place" p ON p."id" = s."place_id"
 WHERE t."status" = 'PUBLISHED'
   AND s."cum_distance_m" IS NOT NULL
   AND (t."mode" <> 'CAR' OR (p."type" = 'MEETING_POINT' AND p."is_public" AND p."active"));

-- shp_v_open_shipment (shipments, OP-6): OPEN parcels with the facts the traveler's open-parcel list (MATCH-006) and
-- the match alerts read. Never the recipient (name, phone, blind index, consent) and never the declaration.
CREATE VIEW "app"."shp_v_open_shipment" AS
SELECT s."id" AS "shipment_id",
       s."sender_id",
       s."origin_city_id",
       s."destination_city_id",
       s."size_class",
       s."weight_g",
       s."category_id",
       c."name" AS "category_name",
       s."description",
       s."fragile",
       s."declared_value_paise",
       s."window_start",
       s."window_end",
       s."payment_method",
       s."published_at",
       s."expires_at"
  FROM "app"."shp_shipment" s
  JOIN "app"."shp_category" c ON c."id" = s."category_id"
 WHERE s."status" = 'OPEN';

GRANT SELECT ON "app"."shp_v_open_shipment" TO api_rw, worker_rw;
