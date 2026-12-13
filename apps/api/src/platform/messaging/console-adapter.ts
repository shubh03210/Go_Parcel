// `console` adapter (platform spec §14.3): APP_ENV local and ci only (the env check refuses it anywhere else).
// Sends nothing. Keeps the last 100 messages in memory for tests. In `local` it writes one line per message
// straight to stdout, OUTSIDE pino: the log redaction would hide the code a developer needs to sign in. In
// `ci` it prints nothing. The service marks the row SENT and then DELIVERED at once, so local flows behave
// like production.
import { randomUUID } from 'node:crypto';
import type { Language, MessageKind } from '@goparcel/contracts';
import { type DeliverResult, last4, MessagingAdapter, type TemplateMessage } from './adapter.js';

export const CONSOLE_KEEP = 100;

export interface ConsoleMessage {
  readonly to: string;
  readonly kind: MessageKind;
  readonly language: Language;
  /** AUTH only. */
  readonly code?: string;
  /** NOTIFICATION only. */
  readonly template?: string;
  readonly bodyParams?: readonly string[];
  readonly urlButtonParam?: string | undefined;
  readonly providerMessageId: string;
}

export type LineWriter = (line: string) => void;

const stdout: LineWriter = (line) => {
  process.stdout.write(`${line}\n`);
};

export class ConsoleMessagingAdapter extends MessagingAdapter {
  readonly name = 'console';
  readonly reachesPeople = false;
  private readonly messages: ConsoleMessage[] = [];

  /** `print`: true only in APP_ENV local. */
  constructor(
    private readonly print: boolean,
    private readonly write: LineWriter = stdout,
  ) {
    super();
  }

  /** The last 100 messages, oldest first (tests read codes from here). */
  sent(): readonly ConsoleMessage[] {
    return [...this.messages];
  }

  clear(): void {
    this.messages.length = 0;
  }

  deliverAuthCode(to: string, code: string, language: Language): Promise<DeliverResult> {
    const providerMessageId = `console:${randomUUID()}`;
    this.keep({ to, kind: 'AUTH', language, code, providerMessageId });
    if (this.print) this.write(`[console-messaging] ${last4(to)} AUTH code ${code}`);
    return Promise.resolve({ accepted: true, providerMessageId, deliveredAtOnce: true });
  }

  deliverTemplate(
    to: string,
    message: TemplateMessage,
    language: Language,
  ): Promise<DeliverResult> {
    const providerMessageId = `console:${randomUUID()}`;
    this.keep({
      to,
      kind: 'NOTIFICATION',
      language,
      template: message.template,
      bodyParams: [...message.bodyParams],
      urlButtonParam: message.urlButtonParam,
      providerMessageId,
    });
    if (this.print) {
      const params = [
        ...message.bodyParams,
        ...(message.urlButtonParam === undefined ? [] : [message.urlButtonParam]),
      ];
      this.write(
        `[console-messaging] ${last4(to)} ${message.template}/${language} ${params.join(' | ')}`,
      );
    }
    return Promise.resolve({ accepted: true, providerMessageId, deliveredAtOnce: true });
  }

  private keep(message: ConsoleMessage): void {
    this.messages.push(message);
    if (this.messages.length > CONSOLE_KEEP) this.messages.shift();
  }
}
