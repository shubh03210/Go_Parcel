// Messaging module options, built from the validated environment by messaging-from-env.ts.
import type { MessagingAdapter } from './adapter.js';

export interface WebhookSecrets {
  /** WHATSAPP_APP_SECRET: HMAC key of `X-Hub-Signature-256`. */
  readonly appSecret: string;
  /** WHATSAPP_WEBHOOK_VERIFY_TOKEN: the subscription handshake. */
  readonly verifyToken: string;
}

export interface MessagingOptions {
  /** The one adapter this process runs (`MESSAGING_ADAPTER`). */
  readonly adapter: MessagingAdapter;
  /** MESSAGING_ALPHA_ALLOWLIST, parsed E.164 numbers (platform spec §14.5). */
  readonly allowList: readonly string[];
  /** API process only; absent → the webhook refuses every request. */
  readonly webhook?: WebhookSecrets | undefined;
}

export const MESSAGING_OPTIONS = Symbol('MESSAGING_OPTIONS');
