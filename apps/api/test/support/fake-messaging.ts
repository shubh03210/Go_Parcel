// Fake messaging adapter for module tests (access spec §16; comms spec §13): records every authentication code and
// template it is given and can refuse the next sends with a provider failure. It accepts without delivering at once,
// so delivery reports are applied by the test through the kernel's DeliveryReports, as the webhook would.
import { randomUUID } from 'node:crypto';
import type { Language } from '@goparcel/contracts';
import {
  type DeliverResult,
  MessagingAdapter,
  type ProviderFailure,
  type TemplateMessage,
} from '../../src/platform/messaging/index.js';

export interface FakeSend {
  readonly to: string;
  readonly code: string;
  readonly language: Language;
  readonly providerMessageId: string;
}

export interface FakeTemplateSend {
  readonly to: string;
  readonly message: TemplateMessage;
  readonly language: Language;
  readonly providerMessageId: string;
}

export class FakeMessagingAdapter extends MessagingAdapter {
  // A name the dispatch record accepts.
  readonly name = 'console';
  readonly sends: FakeSend[] = [];
  readonly templates: FakeTemplateSend[] = [];
  /** Template provider calls, accepted or not (one per attempt that reached the adapter). */
  templateCalls = 0;
  /**
   * The fake reaches nobody by default, so the alpha allow-list does not apply; a test may make it "reach people" to
   * exercise the allow-list (comms spec T-NTF-22).
   */
  reaches = false;
  private readonly failures: ProviderFailure[] = [];
  private readonly templateFailures: ProviderFailure[] = [];

  get reachesPeople(): boolean {
    return this.reaches;
  }

  /** The next authentication send(s) are refused with this failure. */
  failNext(failure: ProviderFailure, times = 1): void {
    for (let i = 0; i < times; i++) this.failures.push(failure);
  }

  /** The next template send(s) are refused with this failure. */
  failNextTemplate(failure: ProviderFailure, times = 1): void {
    for (let i = 0; i < times; i++) this.templateFailures.push(failure);
  }

  /** The last send, if any. */
  last(): FakeSend | undefined {
    return this.sends.at(-1);
  }

  clear(): void {
    this.sends.length = 0;
    this.templates.length = 0;
    this.templateCalls = 0;
    this.failures.length = 0;
    this.templateFailures.length = 0;
    this.reaches = false;
  }

  deliverAuthCode(to: string, code: string, language: Language): Promise<DeliverResult> {
    const failure = this.failures.shift();
    if (failure !== undefined) return Promise.resolve({ accepted: false, failure });
    const providerMessageId = `fake:${randomUUID()}`;
    this.sends.push({ to, code, language, providerMessageId });
    return Promise.resolve({ accepted: true, providerMessageId });
  }

  deliverTemplate(
    to: string,
    message: TemplateMessage,
    language: Language,
  ): Promise<DeliverResult> {
    this.templateCalls += 1;
    const failure = this.templateFailures.shift();
    if (failure !== undefined) return Promise.resolve({ accepted: false, failure });
    const providerMessageId = `fake:${randomUUID()}`;
    this.templates.push({ to, message, language, providerMessageId });
    return Promise.resolve({ accepted: true, providerMessageId });
  }
}
