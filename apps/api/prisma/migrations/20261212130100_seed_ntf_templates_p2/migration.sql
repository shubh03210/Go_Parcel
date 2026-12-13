-- P2-09: ntf_template rows of the P2 notifications (comms spec §3.4 step 2, §7.1; schema §12 seeds).
-- English only. Hindi rows are added from the DD-6 copy file (Hindi complete before Stage A, Plan §3); until then
-- sends fall back to English with a warning (comms spec §3.3) and T-NTF-08 warns. Hindi is never machine-translated.
-- WHATSAPP bodies are the text to submit to Meta (category UTILITY), each with one URL button whose base is the
-- environment's app host and whose dynamic suffix is the deep link without its leading "/" (comms spec §6.1).
-- provider_template_id is the Meta template name: the same name is created on each environment's WhatsApp
-- Business Account (OP-6). Re-running inserts nothing.
INSERT INTO "app"."ntf_template"
  ("id", "updated_at", "code", "channel", "language", "provider_template_id", "body", "template_version", "active")
SELECT gen_random_uuid(), now(), t.code, t.channel, 'en', t.provider, t.body, 1, true
FROM (VALUES
  ('KYC_VERIFIED', 'WHATSAPP', 'goparcel_kyc_verified_v1',
   'GoParcel: your identity is verified. Tap below to continue.'),
  ('KYC_VERIFIED', 'IN_APP', NULL,
   'Your identity is verified.'),
  ('KYC_REJECTED', 'WHATSAPP', 'goparcel_kyc_rejected_v1',
   'GoParcel: we could not verify your identity. Tap below to see why and what you can do next.'),
  ('KYC_REJECTED', 'IN_APP', NULL,
   'We could not verify your identity.'),
  ('ACCOUNT_RESTRICTED', 'WHATSAPP', 'goparcel_account_restricted_v1',
   'GoParcel: your account is restricted. Tap below to see why.'),
  ('ACCOUNT_RESTRICTED', 'IN_APP', NULL,
   'Your account is restricted ({reason}).'),
  ('ACCOUNT_SUSPENDED', 'WHATSAPP', 'goparcel_account_suspended_v1',
   'GoParcel: your account is suspended. Tap below to view its status.'),
  ('ACCOUNT_SUSPENDED', 'IN_APP', NULL,
   'Your account is suspended.'),
  ('KYC_REVERIFY_REQUIRED', 'WHATSAPP', 'goparcel_kyc_reverify_v1',
   'GoParcel: please verify your identity again. Tap below to start.'),
  ('KYC_REVERIFY_REQUIRED', 'IN_APP', NULL,
   'Verify your identity again.'),
  ('ACCOUNT_REINSTATED', 'WHATSAPP', 'goparcel_account_reinstated_v1',
   'GoParcel: your account status has changed. Tap below to view it.'),
  ('ACCOUNT_REINSTATED', 'IN_APP', NULL,
   'Your account status has changed.')
) AS t (code, channel, provider, body)
ON CONFLICT ("code", "channel", "language", "template_version") DO NOTHING;
