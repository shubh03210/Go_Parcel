// Payment provider webhook (money spec §5.5; architecture §8.6 "Webhooks", §9.5; P5-03; OP-20):
// `POST api.<domain>/api/v1/webhooks/{provider}`, `{provider}` = the configured adapter's name.
// 1. Another provider → 404. Signature invalid or missing → 401, nothing stored.
// 2. One transaction: `pay_provider_event` (ON CONFLICT (provider, event_id) DO NOTHING) and, when inserted, outbox
//    `money.provider_event.received`. → 200; a duplicate → 200 with nothing new.
// 3. Database unavailable or busy → 503 so the provider delivers it again.
// Not part of the client API (left out of the OpenAPI document). The body is stored encrypted and never logged.
// Registered after the WhatsApp webhook (`/webhooks/whatsapp`, a static path that Nest matches first).
import { Controller, HttpCode, Inject, Logger, Param, Post, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { v7 as uuidv7 } from 'uuid';
import { Public } from '../../../../platform/authz/index.js';
import { Clock } from '../../../../platform/clock/index.js';
import { Crypto } from '../../../../platform/crypto/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { IdempotencyExempt } from '../../../../platform/idempotency/index.js';
import type { RequestWithRawBody } from '../../../../platform/messaging/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from '../infrastructure/provider/port.js';
import { insertProviderEvent } from '../infrastructure/provider-event.sql.js';

export const WEBHOOK_METRIC = 'money.webhook_total';

@ApiExcludeController()
@Controller('api/v1/webhooks')
export class PaymentWebhookController {
  private readonly logger = new Logger('PaymentWebhook');

  constructor(
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
  ) {}

  @Post(':provider')
  @Public()
  @IdempotencyExempt('provider webhook, deduplicated by (provider, event_id)')
  @HttpCode(200)
  async receive(
    @Param('provider') provider: string,
    @Req() req: RequestWithRawBody,
  ): Promise<void> {
    if (this.provider.name === 'none' || provider !== this.provider.name) {
      throw new DomainError('NOT_FOUND');
    }
    const raw = req.rawBody;
    if (raw === undefined) {
      // Programming error: captureWebhookRawBody(app) was not installed.
      throw new Error('webhook raw body is missing (captureWebhookRawBody not installed)');
    }
    const verified = this.provider.verifyWebhook(raw, req.headers);
    if (!verified.valid) {
      this.count('INVALID');
      this.logger.warn({ msg: 'payment webhook signature missing or wrong', provider });
      throw new DomainError('UNAUTHENTICATED');
    }

    const id = uuidv7();
    let stored: boolean;
    try {
      const payloadEnc = await this.crypto.encrypt(raw, `pay_provider_event.payload_enc:${id}`);
      stored = await this.db.tx(async () => {
        const [row] = await this.db.query(
          insertProviderEvent,
          id,
          this.clock.now(),
          this.provider.name,
          verified.eventId,
          verified.eventType,
          payloadEnc,
          [...verified.refs],
        );
        if (row === undefined) return false;
        await this.outbox.emit({
          name: 'money.provider_event.received',
          aggregateType: 'pay_provider_event',
          aggregateId: id,
          payload: { providerEventId: id },
        });
        return true;
      });
    } catch (error) {
      // Database down or busy: the provider delivers the event again (architecture §8.6, §15).
      this.count('UNAVAILABLE');
      this.logger.error({
        msg: 'payment webhook not stored',
        provider,
        error: error instanceof Error ? error.name : 'unknown',
      });
      throw new DomainError('SERVICE_UNAVAILABLE');
    }
    this.count(stored ? 'STORED' : 'DUPLICATE');
  }

  private count(outcome: 'INVALID' | 'STORED' | 'DUPLICATE' | 'UNAVAILABLE'): void {
    this.metrics.emit(WEBHOOK_METRIC, 1, 'Count', { outcome });
  }
}
