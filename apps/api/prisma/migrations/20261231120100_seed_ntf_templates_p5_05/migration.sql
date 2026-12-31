-- P5-05: ntf_template rows of the refund result messages (money spec §7.3, §7.4, §18; comms spec §3.4 step 2).
-- English only, as the earlier seeds: Hindi rows come from the DD-6 copy file (never machine-translated). WHATSAPP
-- bodies are the text to submit to Meta (category UTILITY), each with one URL button whose dynamic suffix is the deep
-- link without its leading "/" (comms spec §6.1): both open /bookings/:id. Re-running inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('REFUND_SUCCEEDED', 'WHATSAPP', 'goparcel_refund_succeeded_v1',
   'GoParcel: your refund has been sent to your original payment method. Banks can take a few days to show it. Tap below to see the details.'),
  ('REFUND_SUCCEEDED', 'IN_APP', NULL,
   'Your refund has been sent to your original payment method.'),
  ('REFUND_DELAYED', 'WHATSAPP', 'goparcel_refund_delayed_v1',
   'GoParcel: your refund is taking longer than usual. Our team is on it and will complete it; you do not need to do anything. Tap below to see the status.'),
  ('REFUND_DELAYED', 'IN_APP', NULL,
   'Your refund is taking longer than usual. Our team is on it.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
