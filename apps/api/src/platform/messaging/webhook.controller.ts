// WhatsApp delivery-report webhook (platform spec §14.8; arch §9.2; OP-8): `api.<domain>/api/v1/webhooks/whatsapp`.
// Not part of the client API, so it is left out of the OpenAPI document. Never logs the body: it holds
// `recipient_id`, the number.
import { createHmac } from 'node:crypto';
import {
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Logger,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import { Public } from '../authz/access.decorators.js';
import { Clock } from '../clock/clock.js';
import { Crypto } from '../crypto/crypto.js';
import { DomainError } from '../errors/domain-error.js';
import { IdempotencyExempt } from '../idempotency/idempotency.decorator.js';
import { Metrics } from '../metrics/metrics.js';
import { MESSAGING_ALERTS, MessagingAlerts } from './alerts.js';
import { DeliveryReports, PROVIDER_STATUSES, type ProviderStatus } from './delivery-reports.js';
import { MESSAGING_OPTIONS, type MessagingOptions } from './options.js';
import type { RequestWithRawBody } from './raw-body.js';
import { classifyGraphError } from './whatsapp-cloud-adapter.js';

/** A report for a wamid no row has yet, younger than this, gets 503 so Meta delivers it again. */
export const UNKNOWN_REPORT_RETRY_MS = 2 * 60_000;
/** More signature failures than this within the window raise an alert (platform spec §14.11). */
export const SIGNATURE_ALERT_THRESHOLD = 10;
export const SIGNATURE_ALERT_WINDOW_MS = 15 * 60_000;
const MAX_CHALLENGE = 100;

const statusSchema = z.object({
  id: z.string().min(1).max(256),
  status: z.string().max(64),
  timestamp: z.string().regex(/^\d{1,12}$/),
  errors: z.array(z.object({ code: z.number().int() })).optional(),
});

/** Only `entry[].changes[].value.statuses[]` is read; every other field is dropped by the parse. */
const bodySchema = z.object({
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({ value: z.object({ statuses: z.array(statusSchema).optional() }) }),
      ),
    }),
  ),
});

@ApiExcludeController()
@Controller('api/v1/webhooks/whatsapp')
export class WhatsAppWebhookController {
  private readonly logger = new Logger('WhatsAppWebhook');
  private signatureFailures: number[] = [];

  constructor(
    @Inject(MESSAGING_OPTIONS) private readonly options: MessagingOptions,
    private readonly reports: DeliveryReports,
    private readonly crypto: Crypto,
    private readonly clock: Clock,
    private readonly metrics: Metrics,
    private readonly alerts: MessagingAlerts,
  ) {}

  /** Subscription handshake: echoes `hub.challenge` when the verify token matches. */
  @Get()
  @Public()
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  verify(@Query() query: Record<string, unknown>): string {
    const token = this.options.webhook?.verifyToken;
    const mode = query['hub.mode'];
    const given = query['hub.verify_token'];
    const challenge = query['hub.challenge'];
    if (
      token === undefined ||
      mode !== 'subscribe' ||
      typeof given !== 'string' ||
      typeof challenge !== 'string' ||
      challenge.length > MAX_CHALLENGE ||
      !this.crypto.safeEqual(Buffer.from(given, 'utf8'), Buffer.from(token, 'utf8'))
    ) {
      throw new DomainError('FORBIDDEN');
    }
    return challenge;
  }

  /** Delivery statuses, signed with the app secret over the raw body. */
  @Post()
  @Public()
  @IdempotencyExempt('provider webhook (deduplicated by the forward-only status update)')
  @HttpCode(200)
  async receive(@Req() req: RequestWithRawBody): Promise<void> {
    const raw = req.rawBody;
    if (raw === undefined) {
      // Programming error: captureWebhookRawBody(app) was not installed.
      throw new Error('webhook raw body is missing (captureWebhookRawBody not installed)');
    }
    if (!this.signatureValid(raw, req.headers['x-hub-signature-256'])) {
      this.metrics.emit('webhook.failures', 1, 'Count', {
        provider: 'whatsapp',
        reason: 'signature',
      });
      this.logger.warn({ msg: 'webhook signature missing or wrong' });
      this.countSignatureFailure();
      throw new DomainError('UNAUTHENTICATED');
    }

    let parsed: z.infer<typeof bodySchema>;
    try {
      parsed = bodySchema.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      // Signed but not understood: 200, so Meta does not retry it.
      this.metrics.emit('webhook.failures', 1, 'Count', { provider: 'whatsapp', reason: 'parse' });
      this.logger.warn({ msg: 'webhook body not understood' });
      return;
    }

    const now = this.clock.now().getTime();
    let retryLater = false;
    for (const entry of parsed.entry) {
      for (const change of entry.changes) {
        for (const status of change.value.statuses ?? []) {
          if (!(PROVIDER_STATUSES as readonly string[]).includes(status.status)) continue;
          const at = new Date(Number(status.timestamp) * 1000);
          const code = status.errors?.[0]?.code;
          let outcome;
          try {
            outcome = await this.reports.apply({
              providerMessageId: status.id,
              status: status.status as ProviderStatus,
              at,
              ...(status.status === 'failed'
                ? { failureClass: classifyGraphError(undefined, code), providerErrorCode: code }
                : {}),
            });
          } catch (error) {
            // Database down or timing out: Meta delivers the report again (arch §15).
            this.logger.error({
              msg: 'delivery report not stored',
              error: error instanceof Error ? error.name : 'unknown',
            });
            throw new DomainError('SERVICE_UNAVAILABLE');
          }
          this.metrics.emit('messaging.delivery_reports', 1, 'Count', { status: status.status });
          if (outcome === 'unknown') {
            if (now - at.getTime() < UNKNOWN_REPORT_RETRY_MS) {
              retryLater = true;
            } else {
              this.logger.debug({ msg: 'report for an unknown message dropped', wamid: status.id });
            }
          }
        }
      }
    }
    // A report can arrive before the send's own update commits (§14.4 step 6): ask Meta to deliver it again.
    if (retryLater) throw new DomainError('SERVICE_UNAVAILABLE');
  }

  private signatureValid(raw: Buffer, header: string | string[] | undefined): boolean {
    const secret = this.options.webhook?.appSecret;
    if (secret === undefined || typeof header !== 'string') return false;
    const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
    if (match?.[1] === undefined) return false;
    const expected = createHmac('sha256', secret).update(raw).digest();
    return this.crypto.safeEqual(Buffer.from(match[1], 'hex'), expected);
  }

  private countSignatureFailure(): void {
    const now = this.clock.now().getTime();
    this.signatureFailures = this.signatureFailures.filter(
      (t) => now - t < SIGNATURE_ALERT_WINDOW_MS,
    );
    this.signatureFailures.push(now);
    if (this.signatureFailures.length > SIGNATURE_ALERT_THRESHOLD) {
      this.alerts.raise(
        MESSAGING_ALERTS.webhookSignatures,
        `more than ${String(SIGNATURE_ALERT_THRESHOLD)} webhook signature failures in 15 min`,
        { provider: 'whatsapp', count: this.signatureFailures.length },
      );
    }
  }
}
