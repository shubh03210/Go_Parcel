// Messaging adapters (platform spec §14.3): transport only. The service (messaging.ts) does everything else
// (allow-list, breaker, global budget, dispatch record, metrics), so a future adapter gets the same guards.
// Every provider outcome is a result, never an exception.
import type { Language, MessagingAdapterName } from '@goparcel/contracts';

/** What an adapter can say about a refused or failed call (the service adds CIRCUIT_OPEN and the rest). */
export type ProviderFailure = 'RECIPIENT' | 'PROVIDER' | 'CONFIGURATION';

export type DeliverResult =
  | {
      readonly accepted: true;
      readonly providerMessageId: string;
      /** The adapter delivers at once (console): the service also records DELIVERED and its event. */
      readonly deliveredAtOnce?: boolean;
    }
  | {
      readonly accepted: false;
      readonly failure: ProviderFailure;
      /** Graph API error code, when the provider gave one. */
      readonly providerErrorCode?: number;
    };

/** A non-authentication template: name from the caller (comms' ntf_template), parameters in order. */
export interface TemplateMessage {
  readonly template: string;
  readonly bodyParams: readonly string[];
  readonly urlButtonParam?: string | undefined;
}

/** Injection token and contract of the one adapter a process runs (`MESSAGING_ADAPTER`). */
export abstract class MessagingAdapter {
  abstract readonly name: MessagingAdapterName;
  /**
   * Whether messages reach real people. The alpha allow-list applies only then: the console adapter delivers
   * to nobody, so local and ci tests can use any number (platform spec §14.5).
   */
  abstract readonly reachesPeople: boolean;

  /** One-time code by the WhatsApp authentication template (copy-code button). */
  abstract deliverAuthCode(to: string, code: string, language: Language): Promise<DeliverResult>;

  /** Any other approved template. */
  abstract deliverTemplate(
    to: string,
    message: TemplateMessage,
    language: Language,
  ): Promise<DeliverResult>;
}

/** `+919876543210` → `****3210`: the only form of a number any line may show (console stdout only). */
export const last4 = (e164: string): string => `****${e164.slice(-4)}`;
