// Kernel `messaging` (platform spec §14; PD-59, AD-38): the one port every caller uses to send a WhatsApp
// message. Adapters only transport; this service applies the alpha allow-list, the global OTP budget and the
// circuit breaker, writes the dispatch record, and emits metrics and alerts. Provider problems are results,
// never exceptions; nothing is retried or re-routed. Never called inside a business transaction.
import {
  AUTH_TEMPLATE_NAMES,
  LANGUAGES,
  MESSAGE_SUBJECT_TYPES,
  MESSAGING_BREAKER,
  type MessageFailure,
  type MessageKind,
} from '@goparcel/contracts';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { Metrics } from '../metrics/metrics.js';
import { Stage } from '../stage/stage.js';
import { type DeliverResult, MessagingAdapter } from './adapter.js';
import { MESSAGING_ALERTS, MessagingAlerts } from './alerts.js';
import { AlphaAllowList } from './allow-list.js';
import { type BreakerOutcome, CircuitBreaker } from './circuit-breaker.js';
import { DeliveryReports } from './delivery-reports.js';
import { DispatchStore } from './dispatch-store.js';
import { OtpBudget } from './otp-budget.js';
import type { MessageSubject, SendAuthCodeInput, SendResult, SendTemplateInput } from './types.js';

/** How often each process reports `messaging.circuit_open` (platform spec §14.11). */
export const CIRCUIT_GAUGE_MS = 60_000;

const E164 = /^\+[1-9]\d{6,14}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/;

interface Send {
  readonly kind: MessageKind;
  readonly to: string;
  readonly template: string;
  readonly language: SendAuthCodeInput['language'];
  readonly subject: MessageSubject;
  readonly deliver: () => Promise<DeliverResult>;
}

@Injectable()
export class Messaging implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Messaging');
  private readonly breaker: CircuitBreaker;
  private gauge: NodeJS.Timeout | undefined;

  constructor(
    private readonly adapter: MessagingAdapter,
    private readonly store: DispatchStore,
    private readonly reports: DeliveryReports,
    private readonly allowList: AlphaAllowList,
    /** Per number, IP, device and prefix budgets; callers take them before creating a challenge (§14.6). */
    readonly otpBudget: OtpBudget,
    private readonly stage: Stage,
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly metrics: Metrics,
    private readonly alerts: MessagingAlerts,
  ) {
    this.breaker = new CircuitBreaker(clock, {
      failuresToOpen: MESSAGING_BREAKER.failuresToOpen,
      openMs: MESSAGING_BREAKER.openSeconds * 1000,
    });
  }

  onModuleInit(): void {
    // Platform spec §14.5 (OP-15): Meta tokens carry no test/live marker, so the adapter counts as live
    // when nothing limits who it can reach. Stage asserts this in alpha only.
    this.stage.registerLiveCredentialCheck({
      adapter: `messaging.${this.adapter.name}`,
      isLiveCredential: () => this.adapter.reachesPeople && this.allowList.isEmpty(),
    });
    this.gauge = setInterval(() => {
      this.emitCircuitGauge();
    }, CIRCUIT_GAUGE_MS);
    this.gauge.unref();
  }

  onModuleDestroy(): void {
    if (this.gauge !== undefined) clearInterval(this.gauge);
  }

  /** The adapter this process runs. */
  adapterName(): MessagingAdapter['name'] {
    return this.adapter.name;
  }

  /** `messaging.circuit_open` (1 while this process's breaker is OPEN). */
  emitCircuitGauge(): void {
    this.metrics.emit('messaging.circuit_open', this.breaker.state() === 'OPEN' ? 1 : 0, 'Count', {
      adapter: this.adapter.name,
    });
  }

  /** One-time code by the WhatsApp authentication template (copy-code button). */
  async sendAuthCode(input: SendAuthCodeInput): Promise<SendResult> {
    this.check(input.to, input.language, input.subject);
    if (!/^\d{4,10}$/.test(input.code))
      throw new Error('sendAuthCode: code must be 4 to 10 digits');
    return await this.send({
      kind: 'AUTH',
      to: input.to,
      template: AUTH_TEMPLATE_NAMES[input.language],
      language: input.language,
      subject: input.subject,
      deliver: () => this.adapter.deliverAuthCode(input.to, input.code, input.language),
    });
  }

  /** Any other approved template (comms). */
  async sendTemplate(input: SendTemplateInput): Promise<SendResult> {
    this.check(input.to, input.language, input.subject);
    if (!TEMPLATE_NAME.test(input.template)) throw new Error('sendTemplate: invalid template name');
    return await this.send({
      kind: 'NOTIFICATION',
      to: input.to,
      template: input.template,
      language: input.language,
      subject: input.subject,
      deliver: () =>
        this.adapter.deliverTemplate(
          input.to,
          {
            template: input.template,
            bodyParams: input.bodyParams,
            urlButtonParam: input.urlButtonParam,
          },
          input.language,
        ),
    });
  }

  /** Programming errors only: invalid input, or a call inside a business transaction. */
  private check(to: string, language: string, subject: MessageSubject): void {
    if (this.db.inTransaction()) {
      throw new Error('messaging is never called inside a transaction (platform spec §14.2)');
    }
    if (!E164.test(to)) throw new Error('messaging: `to` must be an E.164 number');
    if (!(LANGUAGES as readonly string[]).includes(language)) {
      throw new Error('messaging: unknown language');
    }
    if (
      !(MESSAGE_SUBJECT_TYPES as readonly string[]).includes(subject.type) ||
      !UUID.test(subject.id)
    ) {
      throw new Error('messaging: invalid subject');
    }
  }

  private async send(send: Send): Promise<SendResult> {
    const row = {
      kind: send.kind,
      subjectType: send.subject.type,
      subjectId: send.subject.id,
      adapter: this.adapter.name,
      template: send.template,
      language: send.language,
    } as const;
    const facts = {
      kind: send.kind,
      subjectType: send.subject.type,
      subjectId: send.subject.id,
      adapter: this.adapter.name,
      template: send.template,
    };

    // 1. Alpha allow-list (§14.5): only an adapter that reaches people is filtered.
    if (
      this.stage.current() === 'alpha' &&
      this.adapter.reachesPeople &&
      !this.allowList.has(send.to)
    ) {
      const messageId = await this.store.insert({ ...row, status: 'SUPPRESSED' });
      this.logger.log({ msg: 'message suppressed (alpha allow-list)', messageId, ...facts });
      return this.failed(send.kind, messageId, 'SUPPRESSED_ALPHA');
    }

    // 2. Global OTP budget (§14.6): its refusal is the budget circuit breaker of arch §8.1.
    if (send.kind === 'AUTH') {
      const budget = await this.reportBudget();
      if (!budget) {
        this.logger.warn({ msg: 'message refused (global OTP budget)', ...facts });
        return this.failed(send.kind, null, 'BUDGET_EXHAUSTED');
      }
    }

    // 3. Circuit breaker (§14.7).
    if (!this.breaker.tryAcquire()) {
      const messageId = await this.store.insert({
        ...row,
        status: 'FAILED',
        failureClass: 'CIRCUIT_OPEN',
      });
      this.logger.warn({ msg: 'message not sent (circuit open)', messageId, ...facts });
      return this.failed(send.kind, messageId, 'CIRCUIT_OPEN');
    }

    // 4. REQUESTED, committed before the provider call.
    let messageId: string;
    try {
      messageId = await this.store.insert({ ...row, status: 'REQUESTED' });
    } catch (error) {
      this.breaker.record('neutral');
      throw error;
    }

    // 5. Provider call, no transaction open. Adapters return results; an exception is treated as PROVIDER.
    let result: DeliverResult;
    try {
      result = await send.deliver();
    } catch (error) {
      this.logger.error({
        msg: 'adapter threw',
        messageId,
        error: error instanceof Error ? error.name : 'unknown',
      });
      result = { accepted: false, failure: 'PROVIDER' };
    }

    // 6. SENT or FAILED, guarded by status = 'REQUESTED'.
    if (result.accepted) {
      this.breaker.record('success');
      await this.store.markSent(messageId, result.providerMessageId);
      if (result.deliveredAtOnce === true) {
        await this.reports.apply({
          providerMessageId: result.providerMessageId,
          status: 'delivered',
          at: this.clock.now(),
        });
      }
      this.metrics.emit('messaging.sends', 1, 'Count', {
        adapter: this.adapter.name,
        kind: send.kind,
        outcome: 'SENT',
      });
      this.logger.log({ msg: 'message sent', messageId, ...facts });
      return { ok: true, messageId, providerMessageId: result.providerMessageId };
    }

    const outcome: BreakerOutcome = result.failure === 'RECIPIENT' ? 'neutral' : 'failure';
    this.breaker.record(outcome);
    await this.store.markFailed(messageId, result.failure, result.providerErrorCode);
    this.metrics.emit('messaging.provider_errors', 1, 'Count', {
      adapter: this.adapter.name,
      failureClass: result.failure,
    });
    this.logger.warn({
      msg: 'message failed',
      messageId,
      failureClass: result.failure,
      providerErrorCode: result.providerErrorCode,
      ...facts,
    });
    if (result.failure === 'CONFIGURATION') {
      // §14.9: nothing will be delivered until someone fixes the token or the template.
      this.alerts.raise(
        MESSAGING_ALERTS.configuration,
        'WhatsApp configuration failure (token, template or permission)',
        {
          adapter: this.adapter.name,
          template: send.template,
          providerErrorCode: result.providerErrorCode,
        },
      );
    }
    return this.failed(send.kind, messageId, result.failure);
  }

  private async reportBudget(): Promise<boolean> {
    const budget = await this.otpBudget.takeGlobal();
    if (budget.ok) return true;
    this.alerts.raise(MESSAGING_ALERTS.budgetTripped, 'OTP budget tripped: no codes are sent', {
      retryAfterSeconds: budget.retryAfterSeconds,
      stage: this.stage.current(),
    });
    return false;
  }

  private failed(kind: MessageKind, messageId: string | null, failure: MessageFailure): SendResult {
    this.metrics.emit('messaging.sends', 1, 'Count', {
      adapter: this.adapter.name,
      kind,
      outcome: failure === 'SUPPRESSED_ALPHA' ? 'SUPPRESSED' : failure,
    });
    return { ok: false, messageId, failure };
  }
}
