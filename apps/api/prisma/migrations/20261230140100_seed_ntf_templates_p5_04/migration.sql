-- P5-04: ntf_template rows of the payment-expired and automatic-refund messages (money spec §18, OP-13; PD-31; comms
-- spec §3.4 step 2). English only, as the earlier seeds: Hindi rows come from the DD-6 copy file (never
-- machine-translated). WHATSAPP bodies are the text to submit to Meta (category UTILITY), each with one URL button
-- whose dynamic suffix is the deep link without its leading "/" (comms spec §6.1): both open /bookings/:id.
-- Re-running inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('BOOKING_PAYMENT_EXPIRED', 'WHATSAPP', 'goparcel_booking_payment_expired_v1',
   'GoParcel: the booking was released because payment was not received in time. Tap below to view it.'),
  ('BOOKING_PAYMENT_EXPIRED', 'IN_APP', NULL,
   'The booking was released: payment was not received in time.'),
  ('REFUND_AUTOMATIC', 'WHATSAPP', 'goparcel_refund_automatic_v1',
   'GoParcel: your payment arrived after the booking could no longer be paid, so we are refunding it in full. Tap below to see the refund status.'),
  ('REFUND_AUTOMATIC', 'IN_APP', NULL,
   'Your payment could not be used for this booking. A full refund is on its way.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
