-- P5-10: ntf_template rows of the payment-due message (money spec §18, OP-13; App Flow §10 "Payment due"; comms spec
-- §3.4 step 2). English only, as the earlier seeds: Hindi rows come from the DD-6 copy file (never machine-translated).
-- The WHATSAPP body is the text to submit to Meta (category UTILITY), with one URL button whose dynamic suffix is the
-- deep link without its leading "/" (comms spec §6.1): bookings/<id>/pay. Re-running inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('PAYMENT_DUE', 'WHATSAPP', 'goparcel_payment_due_v1',
   'GoParcel: your booking was accepted. Pay within the time shown to confirm it, or the booking is released. Tap below to pay.'),
  ('PAYMENT_DUE', 'IN_APP', NULL,
   'Your booking was accepted. Pay within the time shown to confirm it, or the booking is released.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
