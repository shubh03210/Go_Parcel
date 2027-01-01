-- P6-02: ntf_template row of the recipient link (custody spec §4.5, §17, OP-24; comms spec §3.4 step 2, §6.2). WhatsApp
-- only: the recipient has no account, so no IN_APP row. English only, as the earlier seeds: Hindi rows come from the
-- DD-6 copy file (never machine-translated). The WHATSAPP body is the text to submit to Meta (category UTILITY), with
-- one URL button whose dynamic suffix is `r/<token>` (the token is read from custody at send time, never stored). The
-- message never contains a handover code (BR-42) and names no person. Re-running inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('RECIPIENT_LINK', 'WHATSAPP', 'goparcel_recipient_link_v1',
   'GoParcel: a parcel is on its way to you. Tap below to follow the delivery and see when and where to receive it.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
