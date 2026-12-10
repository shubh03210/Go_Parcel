-- P1-12: every SWITCH-* key except SWITCH-CITY-PAIR as one row, state ON (platform spec §2.5; schema seeds).
-- City-pair rows are created ON when the city pair is seeded (ADMIN-010). Re-running inserts nothing.
INSERT INTO "app"."plt_switch" ("id", "key", "scope_id", "state", "changed_at")
SELECT gen_random_uuid(), k, NULL, 'ON', now()
FROM unnest(ARRAY[
  'SWITCH-NEW-BOOKINGS',
  'SWITCH-MODE-TRAIN',
  'SWITCH-MODE-BUS',
  'SWITCH-MODE-CAR',
  'SWITCH-PAY-ONLINE',
  'SWITCH-PAY-CASH-PICKUP',
  'SWITCH-PAY-COD',
  'SWITCH-PAYOUTS',
  'SWITCH-TRAVELER-ONBOARDING',
  'SWITCH-OTP-FORCE-SMS'
]) AS k
ON CONFLICT ("key", "scope_id") DO NOTHING;
