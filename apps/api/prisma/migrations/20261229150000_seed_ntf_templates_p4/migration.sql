-- P4-06: ntf_template rows of the match alerts and booking messages (marketplace spec §11, §16, OP-31, OP-32; comms
-- spec §3.4 step 2; MATCH-005, NOTIF-001). English only, as the P2 and P3 seeds: Hindi rows come from the DD-6 copy
-- file (never machine-translated); until then sends fall back to English with a warning and T-NTF-08 warns.
-- WHATSAPP bodies are the text to submit to Meta (category UTILITY), each with one URL button whose base is the
-- environment's app host and whose dynamic suffix is the deep link without its leading "/" (comms spec §6.1):
-- MATCH_TRIP_FOR_PARCEL opens /parcels/:id/matches, MATCH_PARCEL_FOR_TRIP /trips/:id/open-parcels, PARCEL_EXPIRED
-- /parcels/:id, every BOOKING_* template /bookings/:id. BOOKING_OPS_ATTENTION is sent from P4-07 (restriction
-- cascade). Re-running inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('MATCH_TRIP_FOR_PARCEL', 'WHATSAPP', 'goparcel_match_trip_for_parcel_v1',
   'GoParcel: a new trip matches your parcel. Tap below to see the matching trips.'),
  ('MATCH_TRIP_FOR_PARCEL', 'IN_APP', NULL,
   'A new trip matches your parcel.'),
  ('MATCH_PARCEL_FOR_TRIP', 'WHATSAPP', 'goparcel_match_parcel_for_trip_v1',
   'GoParcel: a new parcel is waiting on your route. Tap below to see the open parcels for your trip.'),
  ('MATCH_PARCEL_FOR_TRIP', 'IN_APP', NULL,
   'A new parcel matches your trip.'),
  ('BOOKING_REQUESTED', 'WHATSAPP', 'goparcel_booking_requested_v1',
   'GoParcel: a sender has asked you to carry their parcel. Tap below to view the request and reply before it expires.'),
  ('BOOKING_REQUESTED', 'IN_APP', NULL,
   'New request to carry a parcel. Reply before it expires.'),
  ('BOOKING_OFFERED', 'WHATSAPP', 'goparcel_booking_offered_v1',
   'GoParcel: a Travel Partner has offered to carry your parcel. Tap below to view the offer and reply before it expires.'),
  ('BOOKING_OFFERED', 'IN_APP', NULL,
   'New offer to carry your parcel. Reply before it expires.'),
  ('BOOKING_ACCEPTED', 'WHATSAPP', 'goparcel_booking_accepted_v1',
   'GoParcel: your booking was accepted. Tap below to see the next steps.'),
  ('BOOKING_ACCEPTED', 'IN_APP', NULL,
   'Your booking was accepted. See the next steps.'),
  ('BOOKING_REJECTED', 'WHATSAPP', 'goparcel_booking_rejected_v1',
   'GoParcel: your booking was not accepted. Tap below to view it and look for other matches.'),
  ('BOOKING_REJECTED', 'IN_APP', NULL,
   'Your booking was not accepted. Look for other matches.'),
  ('BOOKING_EXPIRED', 'WHATSAPP', 'goparcel_booking_expired_v1',
   'GoParcel: your booking expired because there was no reply in time. Tap below to view it.'),
  ('BOOKING_EXPIRED', 'IN_APP', NULL,
   'Your booking expired without a reply.'),
  ('BOOKING_CONFIRMED', 'WHATSAPP', 'goparcel_booking_confirmed_v1',
   'GoParcel: your booking is confirmed. Tap below to view the details.'),
  ('BOOKING_CONFIRMED', 'IN_APP', NULL,
   'Your booking is confirmed.'),
  ('BOOKING_CANCELLED', 'WHATSAPP', 'goparcel_booking_cancelled_v1',
   'GoParcel: a booking of yours was cancelled. Tap below to view it.'),
  ('BOOKING_CANCELLED', 'IN_APP', NULL,
   'A booking of yours was cancelled.'),
  ('PARCEL_EXPIRED', 'WHATSAPP', 'goparcel_parcel_expired_v1',
   'GoParcel: your parcel expired because its delivery window has passed. Tap below to view it.'),
  ('PARCEL_EXPIRED', 'IN_APP', NULL,
   'Your parcel expired. Its delivery window has passed.'),
  ('BOOKING_OPS_ATTENTION', 'WHATSAPP', 'goparcel_booking_ops_attention_v1',
   'GoParcel: our team is reviewing one of your bookings and will contact you about the next steps. Tap below to view it.'),
  ('BOOKING_OPS_ATTENTION', 'IN_APP', NULL,
   'Our team is reviewing your booking and will contact you.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
