-- P6-04: ntf_template rows of the pending-sync report messages (custody spec §7.1, §7.3, §17, OP-24; App Flow §10
-- "Report held for the handover check", "Report applied or superseded"; comms spec §3.4 step 2). English only, as the
-- earlier seeds: Hindi rows come from the DD-6 copy file (never machine-translated). The WHATSAPP bodies are the text to
-- submit to Meta (category UTILITY), each with one URL button whose dynamic suffix is the deep link without its leading
-- "/" (comms spec §6.1): bookings/<id>. No message names a person, the report's type or a code (BR-42); the time of the
-- check is shown on the booking (the 202 body's `applyAt`), not in the message. Re-running inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('REPORT_HELD', 'WHATSAPP', 'goparcel_report_held_v1',
   'GoParcel: a report on your booking is on hold until the handover check. We''ll confirm after the handover check. Tap below to see the booking and the time of the check.'),
  ('REPORT_HELD', 'IN_APP', NULL,
   'A report on this booking is on hold. We''ll confirm after the handover check at the time shown on the booking.'),
  ('REPORT_SUPERSEDED', 'WHATSAPP', 'goparcel_report_superseded_v1',
   'GoParcel: the handover on your booking was confirmed, so the earlier report was set aside. Tap below to see the booking.'),
  ('REPORT_SUPERSEDED', 'IN_APP', NULL,
   'The handover was confirmed, so the earlier report on this booking was set aside.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
