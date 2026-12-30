// Handler `money.apply-provider-event` (money spec §5.5 step 4): for each reference a stored webhook names, apply
// the provider's current status (provider truth, §5.4, fetched outside the handler transaction), then set
// `processed_at` (the one change `pay_provider_event` allows). An unknown reference is logged (the reference only,
// no personal data) and left to reconciliation (`ORPHAN_CAPTURE`, §13). A provider TIMEOUT changes nothing; the next
// poll or sweep retries (§5.4), so the event still counts as processed.
import type { EventPayload } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { OnEvent } from '../../../../platform/outbox/index.js';
import { markProviderEventProcessed, providerEvent } from '../infrastructure/provider-event.sql.js';
import { type ApplyOutcome, ProviderTruth } from './provider-truth.js';

@Injectable()
export class ApplyProviderEvent {
  private readonly logger = new Logger('MoneyProviderEvents');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly truth: ProviderTruth,
  ) {}

  @OnEvent('money.provider_event.received', { handler: 'money.apply-provider-event' })
  async onReceived(payload: EventPayload<'money.provider_event.received'>): Promise<void> {
    const [event] = await this.db.query(providerEvent, payload.providerEventId);
    if (event === undefined || event.processed_at !== null) return;
    const outcomes: { ref: string; outcome: ApplyOutcome }[] = [];
    for (const ref of event.refs) {
      // Provider truth fetches outside the handler transaction (money spec §5.4) and commits its own transitions.
      outcomes.push({ ref, outcome: await this.db.detached(() => this.truth.applyRef(ref)) });
    }
    for (const { ref, outcome } of outcomes) {
      if (outcome.kind === 'UNKNOWN_REF') {
        this.logger.warn({
          msg: 'provider event names an unknown reference (left to reconciliation)',
          providerEventId: event.id,
          eventType: event.event_type,
          ref,
        });
      }
    }
    await this.db.execute(markProviderEventProcessed, event.id, this.clock.now());
  }
}
