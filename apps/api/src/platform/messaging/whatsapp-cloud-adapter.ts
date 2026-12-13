// `whatsapp-cloud` adapter (platform spec §14.3; decision record §5; TRD §3.6: thin HTTP client, no vendor
// SDK): Meta WhatsApp Cloud API, Graph `POST /{version}/{phone-number-id}/messages`, native fetch. dev,
// staging and production; in ci and local it can point at the fake-provider server.
//
// Never logs a request or response body: requests hold the number and the code, responses hold
// `contacts[].input` and `wa_id`. Errors are logged with HTTP status, Graph error code and class only.
import { Logger } from '@nestjs/common';
import { AUTH_TEMPLATE_NAMES, type Language } from '@goparcel/contracts';
import {
  type DeliverResult,
  MessagingAdapter,
  type ProviderFailure,
  type TemplateMessage,
} from './adapter.js';

/** Graph API version; changed only by a reviewed PR (platform spec §14.3). */
export const GRAPH_API_VERSION = 'v23.0';

/** One provider attempt per call: 5 s for codes, 10 s for other templates (platform spec §14.2). */
export const AUTH_TIMEOUT_MS = 5_000;
export const TEMPLATE_TIMEOUT_MS = 10_000;

export interface WhatsAppCloudConfig {
  /** WHATSAPP_GRAPH_URL, e.g. https://graph.facebook.com (no trailing slash needed). */
  readonly graphUrl: string;
  /** WHATSAPP_API_KEY: the system-user access token. */
  readonly apiKey: string;
  readonly phoneNumberId: string;
  /** Tests only. */
  readonly fetch?: typeof fetch;
  readonly authTimeoutMs?: number;
  readonly templateTimeoutMs?: number;
}

// Graph API error codes by class (Meta "WhatsApp Cloud API error codes"). Covered by recorded-response
// contract tests (T-MSG-01). Unknown codes fall back to the HTTP status.
/** Throttling, temporary outages and generic server errors: retry later. */
const PROVIDER_CODES = new Set([
  1, 2, 4, 17, 341, 80007, 130429, 131000, 131016, 131048, 131056, 133004,
]);
/** Our setup is wrong: token, permission, account, phone number or template. Nothing will be delivered. */
const CONFIGURATION_CODES = new Set([
  0, 3, 10, 100, 190, 368, 131005, 131008, 131009, 131031, 131037, 131042, 131045, 131051, 132000,
  132001, 132005, 132007, 132012, 132015, 132016, 132068, 132069, 133010,
]);
/** This number cannot get the message; one such person must not stop everyone (§14.7). */
const RECIPIENT_CODES = new Set([131021, 131026, 131030, 131047, 131049, 131050]);

/**
 * Failure class from the HTTP status and the Graph error code (platform spec §14.3). Without a status
 * (delivery webhook), an unknown code counts as PROVIDER.
 */
export function classifyGraphError(
  httpStatus: number | undefined,
  code: number | undefined,
): ProviderFailure {
  if (code !== undefined) {
    if (RECIPIENT_CODES.has(code)) return 'RECIPIENT';
    if (PROVIDER_CODES.has(code)) return 'PROVIDER';
    if (CONFIGURATION_CODES.has(code) || (code >= 200 && code < 300)) return 'CONFIGURATION';
  }
  if (httpStatus === undefined || httpStatus === 429 || httpStatus >= 500) return 'PROVIDER';
  if (httpStatus >= 400) return 'CONFIGURATION';
  return 'PROVIDER';
}

type Component = Record<string, unknown>;

const textParams = (values: readonly string[]): { type: 'text'; text: string }[] =>
  values.map((text) => ({ type: 'text', text }));

const urlButton = (value: string): Component => ({
  type: 'button',
  sub_type: 'url',
  index: '0',
  parameters: textParams([value]),
});

export class WhatsAppCloudMessagingAdapter extends MessagingAdapter {
  readonly name = 'whatsapp-cloud';
  readonly reachesPeople = true;
  private readonly logger = new Logger('WhatsAppCloud');
  private readonly url: string;
  private readonly fetch: typeof fetch;

  constructor(private readonly config: WhatsAppCloudConfig) {
    super();
    this.url = `${config.graphUrl.replace(/\/+$/, '')}/${GRAPH_API_VERSION}/${config.phoneNumberId}/messages`;
    this.fetch = config.fetch ?? globalThis.fetch;
  }

  /** Authentication template: the code as the one body parameter and as the copy-code button's. */
  deliverAuthCode(to: string, code: string, language: Language): Promise<DeliverResult> {
    return this.post(
      to,
      this.template(AUTH_TEMPLATE_NAMES[language], language, [
        { type: 'body', parameters: textParams([code]) },
        urlButton(code),
      ]),
      this.config.authTimeoutMs ?? AUTH_TIMEOUT_MS,
    );
  }

  deliverTemplate(
    to: string,
    message: TemplateMessage,
    language: Language,
  ): Promise<DeliverResult> {
    const components: Component[] = [];
    if (message.bodyParams.length > 0) {
      components.push({ type: 'body', parameters: textParams(message.bodyParams) });
    }
    if (message.urlButtonParam !== undefined) components.push(urlButton(message.urlButtonParam));
    return this.post(
      to,
      this.template(message.template, language, components),
      this.config.templateTimeoutMs ?? TEMPLATE_TIMEOUT_MS,
    );
  }

  private template(name: string, language: Language, components: Component[]): Component {
    return { name, language: { code: language }, components };
  }

  private async post(to: string, template: Component, timeoutMs: number): Promise<DeliverResult> {
    const body = JSON.stringify({
      messaging_product: 'whatsapp',
      // Graph takes the number without "+".
      to: to.replace(/^\+/, ''),
      type: 'template',
      template,
    });
    let res: Response;
    try {
      res = await this.fetch(this.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason =
        error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network';
      this.logger.warn({ msg: 'send failed', reason, failure: 'PROVIDER' });
      return { accepted: false, failure: 'PROVIDER' };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(await res.text());
    } catch {
      parsed = undefined;
    }
    if (res.ok) {
      const id = (parsed as { messages?: { id?: unknown }[] } | undefined)?.messages?.[0]?.id;
      if (typeof id === 'string' && id !== '') return { accepted: true, providerMessageId: id };
      this.logger.warn({ msg: 'send answered without a message id', status: res.status });
      return { accepted: false, failure: 'PROVIDER' };
    }
    const rawCode = (parsed as { error?: { code?: unknown } } | undefined)?.error?.code;
    const code = typeof rawCode === 'number' && Number.isInteger(rawCode) ? rawCode : undefined;
    const failure = classifyGraphError(res.status, code);
    this.logger.warn({ msg: 'send refused', status: res.status, graphCode: code ?? null, failure });
    return code === undefined
      ? { accepted: false, failure }
      : { accepted: false, failure, providerErrorCode: code };
  }
}
