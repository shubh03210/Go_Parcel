// Event handler runner (worker; architecture §7.5; platform spec §5.3). Each `@OnEvent` handler has its own
// queue; a job runs the handler in `db.tx` after inserting plt_processed_event(event_id, handler). If that
// row already exists the event was handled before and the job completes without calling the handler.
import { Logger } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { EVENTS, isEventName } from '@goparcel/contracts';
import type { Clock } from '../clock/clock.js';
import type { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';
import { type EventMeta, type EventSubscription, eventSubscriptions } from '../outbox/on-event.js';
import { RequestContext } from '../request/request-context.js';
import type { Jobs } from './jobs.js';
import type { EventJobData } from './relay.js';

const claimEvent = defineSql<[string, string, Date], { claimed: number }>(`
  INSERT INTO app.plt_processed_event (event_id, handler, processed_at)
  VALUES ($1::uuid, $2, $3::timestamptz)
  ON CONFLICT (event_id, handler) DO NOTHING
  RETURNING 1 AS claimed`);

type HandlerFn = (payload: unknown, meta: EventMeta) => Promise<void>;

export class EventHandlers {
  private readonly logger = new Logger('EventHandlers');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly jobs: Jobs,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** Creates every handler queue (and its dead-letter queue). Run before the relay starts. */
  async ensureQueues(): Promise<void> {
    for (const sub of eventSubscriptions()) await this.jobs.ensureQueue({ name: sub.handler });
  }

  /** Starts consuming every handler queue. */
  async start(): Promise<void> {
    for (const sub of eventSubscriptions()) {
      const fn = this.resolve(sub);
      await this.jobs.work<EventJobData>(sub.handler, async (job) => {
        // The request that raised the event: its id follows into logs, audit rows and further events.
        const requestId = job.data.requestId ?? job.id;
        await RequestContext.run({ requestId }, () => this.handle(sub, fn, job.data));
      });
    }
  }

  /** Runs one delivery; exported for tests. Returns false when the event was already processed. */
  async handle(sub: EventSubscription, fn: HandlerFn, data: EventJobData): Promise<boolean> {
    if (!isEventName(data.event) || data.event !== sub.event) {
      throw new Error(`job for ${sub.handler} carries event ${data.event}`);
    }
    const payload: unknown = EVENTS[data.event].parse(data.payload);
    return this.db.tx(async () => {
      const claimed = await this.db.query(claimEvent, data.eventId, sub.handler, this.clock.now());
      if (claimed.length === 0) {
        this.logger.debug(`event ${data.eventId} already processed by ${sub.handler}`);
        return false;
      }
      await fn(payload, {
        eventId: data.eventId,
        aggregateType: data.aggregateType,
        aggregateId: data.aggregateId,
        requestId: data.requestId,
      });
      return true;
    });
  }

  /** The bound handler method of the provider instance that declared the subscription. */
  resolve(sub: EventSubscription): HandlerFn {
    const instance = this.moduleRef.get<Record<string, unknown>>(sub.target, { strict: false });
    const method = instance[sub.method];
    if (typeof method !== 'function')
      throw new Error(`${sub.handler}: ${sub.method} is not a method`);
    return (method as HandlerFn).bind(instance);
  }
}
