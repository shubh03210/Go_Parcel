// The messaging port's public types (platform spec §14.2).
import type { Language, MessageFailure, MessageSubjectType } from '@goparcel/contracts';

/** Which business record a message is for; comes back on `platform.message.delivery_reported`. */
export interface MessageSubject {
  readonly type: MessageSubjectType;
  readonly id: string;
}

export interface SendAuthCodeInput {
  /** E.164, already normalised by the caller. Never stored or logged. */
  readonly to: string;
  readonly code: string;
  readonly language: Language;
  readonly subject: MessageSubject;
}

export interface SendTemplateInput {
  readonly to: string;
  /** Provider template name (comms' ntf_template). */
  readonly template: string;
  readonly language: Language;
  readonly bodyParams: readonly string[];
  /** e.g. the recipient-link path suffix. */
  readonly urlButtonParam?: string | undefined;
  readonly subject: MessageSubject;
}

export type SendResult =
  /** Accepted by the provider (SENT). */
  | { readonly ok: true; readonly messageId: string; readonly providerMessageId: string }
  /** Nothing was delivered. `messageId` is null only when no row was written (global budget refused). */
  | { readonly ok: false; readonly messageId: string | null; readonly failure: MessageFailure };

/** Budgets of platform spec §14.6, in the order they are taken. */
export type OtpBudgetScope = 'phone' | 'ip' | 'device' | 'prefix' | 'global';

export type OtpBudgetResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly scope: OtpBudgetScope; readonly retryAfterSeconds: number };

export interface OtpBudgetInput {
  /** E.164. */
  readonly phone: string;
  /** `crypto.blindIndex('RATE_LIMIT', ip)`, computed by the caller. */
  readonly ipHmac?: Buffer | undefined;
  /** The caller's device hash (access spec §4.6). */
  readonly deviceHash?: Buffer | undefined;
}
