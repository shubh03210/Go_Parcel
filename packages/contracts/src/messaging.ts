// Kernel `messaging` names (platform spec §14.13; PD-59, AD-38): WhatsApp transport for OTP and notifications.
// Each list is exactly a CHECK constraint of `plt_message_dispatch` (platform spec §14.4); the database test
// compares them, so the code and the database cannot drift apart.
import type { Language } from './access.js';

/** `plt_message_dispatch.kind`: an authentication code or any other template (comms). */
export const MESSAGE_KINDS = ['AUTH', 'NOTIFICATION'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** The business record a message is sent for; comes back on `platform.message.delivery_reported`. */
export const MESSAGE_SUBJECT_TYPES = [
  'idn_otp_challenge',
  'cur_recipient_otp',
  'ntf_notification',
] as const;
export type MessageSubjectType = (typeof MESSAGE_SUBJECT_TYPES)[number];

/** `plt_message_dispatch.status`. Order of progress: REQUESTED < SENT < DELIVERED < READ. */
export const MESSAGE_STATUSES = [
  'REQUESTED',
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
  'SUPPRESSED',
] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** Why a send did not reach the provider or the person (`SendResult.failure`, platform spec §14.2). */
export const MESSAGE_FAILURES = [
  'SUPPRESSED_ALPHA',
  'BUDGET_EXHAUSTED',
  'CIRCUIT_OPEN',
  'RECIPIENT',
  'PROVIDER',
  'CONFIGURATION',
] as const;
export type MessageFailure = (typeof MESSAGE_FAILURES)[number];

/**
 * `plt_message_dispatch.failure_class` (set only with status FAILED): the failures that leave a FAILED row.
 * SUPPRESSED_ALPHA leaves a SUPPRESSED row and BUDGET_EXHAUSTED leaves none (§14.4).
 */
export const MESSAGE_FAILURE_CLASSES = [
  'RECIPIENT',
  'PROVIDER',
  'CONFIGURATION',
  'CIRCUIT_OPEN',
] as const;
export type MessageFailureClass = (typeof MESSAGE_FAILURE_CLASSES)[number];

/** `plt_message_dispatch.channel`: WhatsApp only (PD-59); the column stays so a channel can be added. */
export const MESSAGE_CHANNELS = ['WHATSAPP'] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];

/** `MESSAGING_ADAPTER` and `plt_message_dispatch.adapter` (platform spec §14.3, §14.12). */
export const MESSAGING_ADAPTERS = ['console', 'whatsapp-cloud'] as const;
export type MessagingAdapterName = (typeof MESSAGING_ADAPTERS)[number];

/** Statuses a delivery report can end in (`platform.message.delivery_reported`). */
export const DELIVERY_REPORT_STATUSES = ['DELIVERED', 'FAILED'] as const;
export type DeliveryReportStatus = (typeof DELIVERY_REPORT_STATUSES)[number];

/**
 * Meta WhatsApp authentication template (category AUTHENTICATION, copy-code button), one name per language
 * (platform spec OP-16). PLACEHOLDERS: each value must equal the template name Meta approves for that
 * language, set when the templates are submitted (Plan: approved by P11; test number from P2).
 */
export const AUTH_TEMPLATE_NAMES = {
  en: 'goparcel_auth_code',
  hi: 'goparcel_auth_code',
} as const satisfies Record<Language, string>;

/**
 * Circuit breaker on provider failures (platform spec §14.7, OP-12) [PROPOSED; review after Stage A]: after
 * `failuresToOpen` consecutive PROVIDER or CONFIGURATION results no provider call is made for `openSeconds`,
 * then one probe is let through.
 */
export const MESSAGING_BREAKER = { failuresToOpen: 5, openSeconds: 30 } as const;

/**
 * When the WhatsApp channel counts as failing (platform spec §14.9, OP-12) [PROPOSED; review after Stage A].
 * Send failures: in the last `sendWindowMinutes`, at least `minRequested` messages and at least
 * `failingShare` of them FAILED with class PROVIDER, CONFIGURATION or CIRCUIT_OPEN. Delivery reports: of the
 * messages sent between `deliveryWindowFromMinutes` and `deliveryWindowToMinutes` ago, at least `minSent`, and
 * fewer than `deliveredShare` reached DELIVERED or READ. RECIPIENT failures never count.
 */
export const MESSAGING_CHANNEL_HEALTH = {
  sendWindowMinutes: 10,
  minRequested: 10,
  failingShare: 0.5,
  deliveryWindowFromMinutes: 5,
  deliveryWindowToMinutes: 15,
  minSent: 10,
  deliveredShare: 0.2,
} as const;

/** Meta Graph API base URL; the only value allowed outside local and ci (platform spec §14.12). */
export const WHATSAPP_GRAPH_URL_DEFAULT = 'https://graph.facebook.com';

const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Parses `MESSAGING_ALPHA_ALLOWLIST` = comma-separated E.164 numbers (platform spec §14.5, OP-14). Returns the
 * problems instead when an entry is malformed, naming the entry's position, never the number.
 */
export function parseAlphaAllowList(value: string): { numbers: string[] } | { problems: string[] } {
  const numbers: string[] = [];
  const problems: string[] = [];
  if (value.trim() === '') return { numbers };
  for (const [i, part] of value.split(',').entries()) {
    const entry = part.trim();
    if (E164.test(entry)) numbers.push(entry);
    else problems.push(`entry ${String(i + 1)} must be an E.164 number (+<country code><number>)`);
  }
  return problems.length > 0 ? { problems } : { numbers };
}

// Fixed fake WhatsApp settings for APP_ENV local and ci only (also in .env.example). They point the
// `whatsapp-cloud` adapter at the fake-provider server; the env check refuses them in every other environment.
export const LOCAL_TEST_WHATSAPP_API_KEY = 'local-fake-whatsapp-api-key';
export const LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID = '100000000000001';
export const LOCAL_TEST_WHATSAPP_WABA_ID = '100000000000002';
export const LOCAL_TEST_WHATSAPP_APP_SECRET = 'local-fake-whatsapp-app-secret';
export const LOCAL_TEST_WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'local-fake-whatsapp-webhook-verify-token';
export const LOCAL_TEST_WHATSAPP_GRAPH_URL = 'http://127.0.0.1:4010/whatsapp';
