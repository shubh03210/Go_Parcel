-- P5-07 (money spec OP-18; access spec §2.2; schema §11): `idn_v_user_status` adds `dues_restricted_since`, the
-- `opened_at` of the user's open `DUES` restriction (NULL without one), so money's `money.writeoff-candidates` can count
-- `CFG-WRITEOFF-AFTER-DAYS` from the start of the hard block (PD-10) without reading access tables. The column is
-- appended, so CREATE OR REPLACE keeps every existing column and grant.
CREATE OR REPLACE VIEW "app"."idn_v_user_status" AS
SELECT u."id" AS "user_id",
       u."status",
       u."status_reason",
       ARRAY(SELECT r."reason" FROM "app"."idn_restriction" r
              WHERE r."user_id" = u."id" AND r."lifted_at" IS NULL
              ORDER BY r."opened_at", r."reason") AS "open_reasons",
       u."phone_changed_at",
       u."beneficiary_changed_at",
       (SELECT r."opened_at" FROM "app"."idn_restriction" r
         WHERE r."user_id" = u."id" AND r."reason" = 'DUES' AND r."lifted_at" IS NULL
         ORDER BY r."opened_at" LIMIT 1) AS "dues_restricted_since"
  FROM "app"."idn_user" u;
