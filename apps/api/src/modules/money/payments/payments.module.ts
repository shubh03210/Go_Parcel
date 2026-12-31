import { LOCAL_TEST_PAYMENT_RETURN_BASE_URL } from '@goparcel/contracts';
import { type DynamicModule, Module, type OnModuleInit } from '@nestjs/common';
import { ScheduledJobRegistry, SweeperRegistry } from '../../../platform/sweep/index.js';
import { CancelLinkHandler, DuesLinks } from '../dues/application/dues-links.js';
import { DuesReads } from '../dues/application/dues-reads.js';
import { DuesLinkPayments } from '../dues/application/link-payments.js';
import { DuesController, DuesLinkRateLimit } from '../dues/http/dues.controller.js';
import { Ledger } from '../ledger/application/ledger.js';
import { Holds } from '../payables/application/holds.js';
import { PayableItemStates, Payables } from '../payables/application/payables.js';
import { ReconciliationItems } from '../reconciliation/application/items.js';
import { ReconcileJob } from '../reconciliation/application/reconcile.js';
import { ApplyProviderEvent } from './application/apply-provider-event.js';
import { AttemptRecords } from './application/attempts.js';
import { AutomaticRefunds } from './application/automatic-refunds.js';
import { Checkout, PAYMENT_RETURN_BASE_URL } from './application/checkout.js';
import { PollPendingSweeper } from './application/poll-pending.js';
import { ProviderCalls } from './application/provider-calls.js';
import { ProviderTruth } from './application/provider-truth.js';
import { Refunds, SubmitRefundHandler } from './application/refunds.js';
import { ReleaseInstructions, SubmitReleaseHandler } from './application/release-instructions.js';
import { ResolveUnknownSweeper } from './application/resolve-unknown.js';
import { SweepReleaseInstructionsSweeper } from './application/sweep-release-instructions.js';
import { UnknownMoneyAlert } from './application/unknown-money-alert.js';
import { PaymentWebhookController } from './http/payment-webhook.controller.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from './infrastructure/provider/port.js';

export interface PaymentsModuleOptions {
  /** The payment port (money spec §5; `paymentProviderFromSettings`). */
  readonly provider: PaymentProvider;
  /**
   * HTTP process: serve `POST /api/v1/webhooks/{provider}` (money spec §5.5) and, from P5-07, `GET /me/dues` and
   * `POST /me/dues/payment-link` (§10.2, §10.3).
   */
  readonly serveWebhook?: boolean;
  /** PAYMENT_RETURN_BASE_URL: the web origin of the checkout return page (§6.1); default the local web. */
  readonly returnBaseUrl?: string;
}

/**
 * The payments part of `money` that needs the process's payment port (money spec §5; P5-03): the port itself
 * (`PAYMENT_PROVIDER`, global so later money use cases inject it), provider truth (§5.4), the handler
 * `money.apply-provider-event` and, in the HTTP process, the webhook. A dynamic module beside the static
 * `MoneyModule`, which other modules import as a class. Import it after `MessagingModule`, so the static WhatsApp
 * webhook path is matched before `/webhooks/:provider`. Needs the global kernel providers Db, Clock, Crypto, Outbox
 * and Metrics. P5-04 adds checkout (§6.1), the attempt transitions (§6.2), the automatic refund request (§7.1) and
 * the sweeper `money.poll-pending` (§6.5; registered in both processes, scheduled by the worker only); the
 * `MoneyCheckout` and `MoneyRefunds` contracts of the static `MoneyModule` delegate to `Checkout` and
 * `AutomaticRefunds` exported from here. `Ledger` is stateless, so this module has its own instance. P5-05 adds
 * refunds (§7: `Refunds`, handler `money.submit-refund`, sweeper `money.resolve-unknown`; `MoneyRefunds.request`).
 * P5-06a adds the release-instruction state machine (§9: `ReleaseInstructions`, handler `money.submit-release`,
 * sweeper `money.sweep-release-instructions`; the money UNKNOWN alert shared as `UnknownMoneyAlert`). P5-07 adds dues
 * links (§10.3–§10.5: `DuesLinks`, handler `money.cancel-link`, `DuesLinkPayments` behind `ProviderTruth`) and the
 * `/me/dues` routes; `Payables` and `DuesReads` are stateless, so this module has its own instances too. P5-08 exports
 * `ProviderCalls` for `BeneficiariesModule` (validation and payee registration calls). P5-09 adds the job
 * `money.reconcile` (§13.1; registered in both processes, scheduled by the worker only) with its own stateless
 * `ReconciliationItems` and `Holds` (refunds and release instructions hold the booking on `RETRIES_EXHAUSTED`).
 */
@Module({})
export class PaymentsModule implements OnModuleInit {
  constructor(
    private readonly sweepers: SweeperRegistry,
    private readonly pollPending: PollPendingSweeper,
    private readonly resolveUnknown: ResolveUnknownSweeper,
    private readonly sweepReleases: SweepReleaseInstructionsSweeper,
    private readonly scheduledJobs: ScheduledJobRegistry,
    private readonly reconcile: ReconcileJob,
  ) {}

  onModuleInit(): void {
    this.scheduledJobs.register(this.reconcile);
    this.sweepers.register(this.pollPending);
    this.sweepers.register(this.resolveUnknown);
    this.sweepers.register(this.sweepReleases);
  }

  static forRoot(options: PaymentsModuleOptions): DynamicModule {
    return {
      module: PaymentsModule,
      global: true,
      providers: [
        { provide: PAYMENT_PROVIDER, useValue: options.provider },
        {
          provide: PAYMENT_RETURN_BASE_URL,
          useValue: options.returnBaseUrl ?? LOCAL_TEST_PAYMENT_RETURN_BASE_URL,
        },
        Ledger,
        ProviderCalls,
        AttemptRecords,
        ProviderTruth,
        Checkout,
        AutomaticRefunds,
        Refunds,
        SubmitRefundHandler,
        PollPendingSweeper,
        ResolveUnknownSweeper,
        UnknownMoneyAlert,
        ReleaseInstructions,
        SubmitReleaseHandler,
        SweepReleaseInstructionsSweeper,
        ApplyProviderEvent,
        PayableItemStates,
        Payables,
        DuesReads,
        DuesLinkPayments,
        DuesLinks,
        CancelLinkHandler,
        Holds,
        ReconciliationItems,
        ReconcileJob,
        // The HTTP process only (the guard needs the kernel RateLimiter).
        ...(options.serveWebhook === true ? [DuesLinkRateLimit] : []),
      ],
      controllers: options.serveWebhook === true ? [PaymentWebhookController, DuesController] : [],
      exports: [
        PAYMENT_PROVIDER,
        ProviderCalls,
        ProviderTruth,
        Checkout,
        AutomaticRefunds,
        Refunds,
      ],
    };
  }
}
