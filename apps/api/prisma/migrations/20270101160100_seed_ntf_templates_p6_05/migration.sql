-- P6-05: ntf_template rows of the delivery messages (custody spec §8.1, §8.2, §8.4, §17, OP-24; App Flow §10 "Seat /
-- meeting point revealed", "30 min away, arrived", "Cash received confirmed", "Picked up, delivered", "Delivery overdue";
-- comms spec §3.4 step 2). `CASH_CONFIRMED`, `PICKED_UP` and `DELIVERED` are the P6-03 events' messages, built with
-- P6-05. English only, as the earlier seeds: Hindi rows come from the DD-6 copy file (never machine-translated). The
-- WHATSAPP bodies are the text to submit to Meta (category UTILITY), each with one URL button whose dynamic suffix is
-- the deep link without its leading "/" (deliveries/<id>, deliveries/<id>/pickup, deliveries/<id>/return, or r/<token>
-- for the parcel's recipient, comms spec §6). The same WhatsApp text serves the sender, the traveler and the recipient,
-- so it names nobody. No message contains a code, a seat, an amount or a name (BR-42): the page shows them. Re-running
-- inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('SEAT_REVEALED', 'WHATSAPP', 'goparcel_seat_revealed_v1',
   'GoParcel: where to meet for your parcel handover is now shown. Tap below to see it.'),
  ('SEAT_REVEALED', 'IN_APP', NULL,
   'Where to meet for the handover is now shown. Open the handover to see it.'),
  ('TRAVELER_APPROACHING', 'WHATSAPP', 'goparcel_traveler_approaching_v1',
   'GoParcel: the Travel Partner is about 30 minutes away from the handover stop. Tap below to open the handover.'),
  ('TRAVELER_APPROACHING', 'IN_APP', NULL,
   'The Travel Partner is about 30 minutes away from the handover stop.'),
  ('TRAVELER_ARRIVED', 'WHATSAPP', 'goparcel_traveler_arrived_v1',
   'GoParcel: the Travel Partner has arrived at the handover stop. Tap below to open the handover.'),
  ('TRAVELER_ARRIVED', 'IN_APP', NULL,
   'The Travel Partner has arrived at the handover stop.'),
  ('CASH_CONFIRMED', 'WHATSAPP', 'goparcel_cash_confirmed_v1',
   'GoParcel: the Travel Partner confirmed receiving the cash for your parcel. If that''s not right, tap below and tell us soon.'),
  ('CASH_CONFIRMED', 'IN_APP', NULL,
   'The Travel Partner confirmed receiving the cash. If that''s not right, tell us from the handover screen.'),
  ('PICKED_UP', 'WHATSAPP', 'goparcel_picked_up_v1',
   'GoParcel: the parcel was picked up and is on its way. Tap below to follow the delivery.'),
  ('PICKED_UP', 'IN_APP', NULL,
   'The parcel was picked up and is on its way.'),
  ('DELIVERED', 'WHATSAPP', 'goparcel_delivered_v1',
   'GoParcel: the parcel was delivered. Tap below to see the delivery.'),
  ('DELIVERED', 'IN_APP', NULL,
   'The parcel was delivered.'),
  ('DELIVERY_OVERDUE', 'WHATSAPP', 'goparcel_delivery_overdue_v1',
   'GoParcel: a delivery is taking longer than expected. Our team is checking. Tap below to see the delivery.'),
  ('DELIVERY_OVERDUE', 'IN_APP', NULL,
   'This delivery is taking longer than expected. Our team is checking.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
