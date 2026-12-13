// Fake messaging adapter for module tests (access spec §16): records every authentication code it is given and
// can refuse the next sends with a provider failure. It accepts without delivering at once, so delivery reports
// are applied by the test through the kernel's DeliveryReports, as the webhook would.
import { randomUUID } from 'node:crypto';
import type { Language } from '@goparcel/contracts';
import {
  type DeliverResult,
  MessagingAdapter,
  type ProviderFailure,
} from '../../src/platform/messaging/index.js';

export interface FakeSend {
  readonly to: string;
  readonly code: string;
  readonly language: Language;
  readonly providerMessageId: string;
}

export class FakeMessagingAdapter extends MessagingAdapter {
  // A name the dispatch record accepts; the fake reaches nobody, so the alpha allow-list does not apply.
  readonly name = 'console';
  readonly reachesPeople = false;
  readonly sends: FakeSend[] = [];
  private readonly failures: ProviderFailure[] = [];

  /** The next send(s) are refused with this failure. */
  failNext(failure: ProviderFailure, times = 1): void {
    for (let i = 0; i < times; i++) this.failures.push(failure);
  }

  /** The last send, if any. */
  last(): FakeSend | undefined {
    return this.sends.at(-1);
  }

  clear(): void {
    this.sends.length = 0;
    this.failures.length = 0;
  }

  deliverAuthCode(to: string, code: string, language: Language): Promise<DeliverResult> {
    const failure = this.failures.shift();
    if (failure !== undefined) return Promise.resolve({ accepted: false, failure });
    const providerMessageId = `fake:${randomUUID()}`;
    this.sends.push({ to, code, language, providerMessageId });
    return Promise.resolve({ accepted: true, providerMessageId });
  }

  deliverTemplate(): Promise<DeliverResult> {
    return Promise.reject(new Error('FakeMessagingAdapter sends authentication codes only'));
  }
}
