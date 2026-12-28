-- P3-10a: ntf_template rows of the ticket-review notifications (network spec §13.3, OP-15; comms spec §3.4 step 2;
-- TRIP-002 "traveler notified"). English only, as the P2 seed: Hindi rows come from the DD-6 copy file (never
-- machine-translated); until then sends fall back to English with a warning and T-NTF-08 warns.
-- WHATSAPP bodies are the text to submit to Meta (category UTILITY), each with one URL button whose base is the
-- environment's app host and whose dynamic suffix is the deep link without its leading "/" (comms spec §6.1):
-- TRIP_VERIFIED opens /trips/:id, TICKET_REJECTED opens /trips/:id/ticket. Re-running inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('TRIP_VERIFIED', 'WHATSAPP', 'goparcel_trip_verified_v1',
   'GoParcel: your ticket is verified and your trip is now live. Tap below to view it.'),
  ('TRIP_VERIFIED', 'IN_APP', NULL,
   'Your ticket is verified. Your trip is live.'),
  ('TICKET_REJECTED', 'WHATSAPP', 'goparcel_ticket_rejected_v1',
   'GoParcel: we could not accept your ticket, so your trip is back in draft. Tap below to upload a new ticket.'),
  ('TICKET_REJECTED', 'IN_APP', NULL,
   'We could not accept your ticket. Upload a new ticket to publish your trip.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
