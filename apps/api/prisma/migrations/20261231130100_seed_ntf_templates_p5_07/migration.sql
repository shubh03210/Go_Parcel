-- P5-07: ntf_template rows of the dues messages (money spec §10, §18, OP-13; comms spec §3.4 step 2). English only, as
-- the earlier seeds: Hindi rows come from the DD-6 copy file (never machine-translated). WHATSAPP bodies are the text
-- to submit to Meta (category UTILITY), each with one URL button whose dynamic suffix is the deep link without its
-- leading "/" (comms spec §6.1): DUES_ADDED and DUES_PAID open /money/dues, CREDIT_LAPSED opens /money. Re-running
-- inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('DUES_ADDED', 'WHATSAPP', 'goparcel_dues_added_v1',
   'GoParcel: an amount has been added to your dues. Please pay it soon to keep using GoParcel without limits. Tap below to see your dues and pay.'),
  ('DUES_ADDED', 'IN_APP', NULL,
   'An amount has been added to your dues. Tap to see your dues and pay.'),
  ('DUES_PAID', 'WHATSAPP', 'goparcel_dues_paid_v1',
   'GoParcel: thank you, we have received your dues payment. Tap below to see what is left, if anything.'),
  ('DUES_PAID', 'IN_APP', NULL,
   'We have received your dues payment. Thank you.'),
  ('CREDIT_LAPSED', 'WHATSAPP', 'goparcel_credit_lapsed_v1',
   'GoParcel: a pending credit for a past booking could not be paid because the sender did not pay what they owed. If they pay later, the credit comes back to you. Tap below for details.'),
  ('CREDIT_LAPSED', 'IN_APP', NULL,
   'A pending credit for a past booking lapsed because the sender did not pay. If they pay later, it comes back to you.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
