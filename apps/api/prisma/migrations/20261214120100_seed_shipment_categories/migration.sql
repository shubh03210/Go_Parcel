-- P3-02: shp_category rows (shipments spec §2.5; PRD SHIP-001 "category list", SHIP-002; ADMIN-010).
-- [PROPOSED] pending the product owner and counsel: both the allowed pilot categories and the prohibited
-- baseline (PRD SHIP-002: narcotics; weapons; hazardous; cash and instruments; jewellery; alcohol and tobacco;
-- prescription medicines; live animals and plants; perishable food in the pilot). Prohibited categories are
-- stored so a parcel can never carry them (not selectable, publish refused; shipments spec §4.1, T-SHP-04).
-- Changes go through a new seed migration (ADMIN-010). English only: name_hi stays NULL until the Hindi copy
-- comes from a native speaker (never machine-translated). Re-running inserts nothing.
INSERT INTO "app"."shp_category" ("id", "updated_at", "code", "name", "prohibited", "active")
SELECT gen_random_uuid(), now(), c.code, c.name, c.prohibited, true
FROM (VALUES
  -- Allowed in the pilot [PROPOSED]
  ('DOCUMENTS', 'Documents and papers', false),
  ('BOOKS_STATIONERY', 'Books and stationery', false),
  ('CLOTHING', 'Clothes and textiles', false),
  ('ELECTRONICS', 'Small electronics and accessories', false),
  ('GIFTS', 'Gifts and personal items', false),
  ('PACKAGED_FOOD', 'Sealed packaged food (not perishable)', false),
  ('HOUSEHOLD', 'Household items', false),
  ('OTHER', 'Other (describe the contents)', false),
  -- Prohibited baseline, PRD SHIP-002 [PROPOSED]
  ('NARCOTICS', 'Narcotics and illegal substances', true),
  ('WEAPONS', 'Weapons, ammunition and explosives', true),
  ('HAZARDOUS', 'Flammable, corrosive or hazardous materials', true),
  ('CASH_INSTRUMENTS', 'Cash, currency, cheques and negotiable instruments', true),
  ('JEWELLERY', 'Jewellery, precious metals and stones', true),
  ('ALCOHOL_TOBACCO', 'Alcohol and tobacco', true),
  ('PRESCRIPTION_MEDICINES', 'Prescription medicines', true),
  ('LIVE_ANIMALS_PLANTS', 'Live animals and plants', true),
  ('PERISHABLE_FOOD', 'Perishable food', true)
) AS c (code, name, prohibited)
ON CONFLICT ("code") DO NOTHING;
