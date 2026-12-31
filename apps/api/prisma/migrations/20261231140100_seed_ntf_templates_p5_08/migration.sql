-- P5-08: ntf_template rows of the payout-account security notice (money spec §12.1 step 3, §18, OP-13; comms spec
-- §3.4 step 2). English only, as the earlier seeds: Hindi rows come from the DD-6 copy file (never machine-translated).
-- The WHATSAPP body is the text to submit to Meta (category UTILITY), with one URL button whose dynamic suffix is the
-- deep link without its leading "/" (comms spec §6.1): money/payout-account. Re-running inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('PAYOUT_ACCOUNT_CHANGED', 'WHATSAPP', 'goparcel_payout_account_changed_v1',
   'GoParcel: your payout account was changed. For your safety, payouts to the new account start after a short waiting period. If you did not make this change, contact GoParcel support at once. Tap below to see your payout account.'),
  ('PAYOUT_ACCOUNT_CHANGED', 'IN_APP', NULL,
   'Your payout account was changed. Payouts to the new account start after a short safety waiting period. If this was not you, contact support at once.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
