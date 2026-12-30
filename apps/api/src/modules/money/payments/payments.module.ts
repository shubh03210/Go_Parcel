import { type DynamicModule, Module } from '@nestjs/common';
import { ApplyProviderEvent } from './application/apply-provider-event.js';
import { ProviderTruth } from './application/provider-truth.js';
import { PaymentWebhookController } from './http/payment-webhook.controller.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from './infrastructure/provider/port.js';

export interface PaymentsModuleOptions {
  /** The payment port (money spec §5; `paymentProviderFromSettings`). */
  readonly provider: PaymentProvider;
  /** HTTP process: serve `POST /api/v1/webhooks/{provider}` (money spec §5.5). */
  readonly serveWebhook?: boolean;
}

/**
 * The payments part of `money` that needs the process's payment port (money spec §5; P5-03): the port itself
 * (`PAYMENT_PROVIDER`, global so later money use cases inject it), provider truth (§5.4), the handler
 * `money.apply-provider-event` and, in the HTTP process, the webhook. A dynamic module beside the static
 * `MoneyModule`, which other modules import as a class. Import it after `MessagingModule`, so the static WhatsApp
 * webhook path is matched before `/webhooks/:provider`. Needs the global kernel providers Db, Clock, Crypto, Outbox
 * and Metrics.
 */
@Module({})
export class PaymentsModule {
  static forRoot(options: PaymentsModuleOptions): DynamicModule {
    return {
      module: PaymentsModule,
      global: true,
      providers: [
        { provide: PAYMENT_PROVIDER, useValue: options.provider },
        ProviderTruth,
        ApplyProviderEvent,
      ],
      controllers: options.serveWebhook === true ? [PaymentWebhookController] : [],
      exports: [PAYMENT_PROVIDER, ProviderTruth],
    };
  }
}
