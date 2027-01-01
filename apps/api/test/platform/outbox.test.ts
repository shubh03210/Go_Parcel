// Kernel outbox, relay, event handlers and jobs (Plan P1-09; architecture §7.5; platform spec §5,
// tests T-OUT-01 … T-OUT-04). Runs the worker wiring as worker_rw on a migrated database with pg-boss
// installed by `owner`, as CD does.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, type INestApplicationContext, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type EventPayload, SWITCH_KEYS } from '@goparcel/contracts';
import { checkSubscriptions } from '@goparcel/config-eslint/boundaries';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { RecordOtpDelivery } from '../../src/modules/access/application/record-otp-delivery.js';
import { ReviewItemSubscriber } from '../../src/modules/backoffice/review-items/application/review-item-subscriber.js';
import { RecordDeliveryReport } from '../../src/modules/comms/application/delivery-report.js';
import { NotificationConsumer } from '../../src/modules/comms/application/notification-consumer.js';
import { WhatsAppSender } from '../../src/modules/comms/application/whatsapp-sender.js';
import { RestrictionCascade } from '../../src/modules/marketplace/booking/application/cascade.js';
import { BookingPayments } from '../../src/modules/marketplace/booking/application/payments.js';
import { ReliabilityCheckHandler } from '../../src/modules/marketplace/reputation/application/reliability-threshold.js';
import { ApplyProviderEvent } from '../../src/modules/money/payments/application/apply-provider-event.js';
import { CancelLinkHandler } from '../../src/modules/money/dues/application/dues-links.js';
import { DuesPolicyHandler } from '../../src/modules/money/dues/application/dues-policy.js';
import { SubmitRefundHandler } from '../../src/modules/money/payments/application/refunds.js';
import { SubmitReleaseHandler } from '../../src/modules/money/payments/application/release-instructions.js';
import { MatchAlerts } from '../../src/modules/marketplace/matching/application/alerts.js';
import { TicketOcrHandler } from '../../src/modules/network/trips/application/tickets.js';
import { ResetDraftsHandler } from '../../src/modules/shipments/shipments/application/draft-deletion.js';
import { PriceConfigSync } from '../../src/modules/shipments/pricing/application/price-config-sync.js';
import { ClockModule, SystemClock } from '../../src/platform/clock/index.js';
import { AuditModule } from '../../src/platform/audit/index.js';
import { ConfigModule } from '../../src/platform/config/index.js';
import { SwitchesModule } from '../../src/platform/switches/index.js';
import { Db, DbModule, NoTransactionError, defineSql } from '../../src/platform/db/index.js';
import {
  EventHandlers,
  JobMetrics,
  Jobs,
  JobsModule,
  OutboxRelay,
  deadLetterOf,
  type EventJobData,
} from '../../src/platform/jobs/index.js';
import {
  type EventMeta,
  OnEvent,
  Outbox,
  OutboxModule,
  eventSubscriptions,
} from '../../src/platform/outbox/index.js';
import { Metrics } from '../../src/platform/metrics/index.js';
import { RequestContext } from '../../src/platform/request/index.js';
import { WorkerModule } from '../../src/worker.module.js';
import { RecipientLinks } from '../../src/modules/comms/application/recipient-links.js';
import { DeliveryNotifications } from '../../src/modules/comms/application/delivery-notifications.js';
import { TripDelayHandler } from '../../src/modules/custody/application/trip-delay.js';
import { RecipientOtpDelivery } from '../../src/modules/custody/application/recipient-access.js';
import { SupportCaseSubscriber } from '../../src/modules/backoffice/application/support-case-subscriber.js';
import { FilesModule } from '../../src/platform/files/index.js';
import { InMemoryObjectStorage, TEST_BUCKETS } from '../support/in-memory-storage';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

const countEffect = defineSql<[string]>(
  `INSERT INTO app.t_effect (event_id, n) VALUES ($1::uuid, 1)
   ON CONFLICT (event_id) DO UPDATE SET n = app.t_effect.n + 1`,
);

const seen: string[] = [];

/** A no-op stand-in for a module's handler class (its real dependencies are not wired in this kernel test). */
// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- any provider class
const stubHandlers = (cls: Function) => ({
  provide: cls,
  useValue: Object.fromEntries(
    Object.getOwnPropertyNames(cls.prototype as object).map((m) => [m, () => Promise.resolve()]),
  ),
});

@Injectable()
class TestHandlers {
  constructor(private readonly db: Db) {}

  @OnEvent('platform.config.changed', { handler: 'platform.test-config' })
  async onConfig(
    _payload: EventPayload<'platform.config.changed'>,
    meta: EventMeta,
  ): Promise<void> {
    seen.push(meta.eventId);
    await this.db.execute(countEffect, meta.eventId);
  }

  @OnEvent('platform.switch.changed', { handler: 'platform.test-fail' })
  onSwitch(): Promise<void> {
    return Promise.reject(new Error('handler always fails'));
  }
}

const configChanged = (version: number) => ({
  name: 'platform.config.changed' as const,
  aggregateType: 'config',
  aggregateId: randomUUID(),
  payload: { key: 'CFG-TEST', version },
});

async function until(check: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(200);
  }
}

describe('kernel outbox and jobs (P1-09)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplicationContext;
  let db: Db;
  let outbox: Outbox;
  let relay: OutboxRelay;
  let handlers: EventHandlers;
  let jobs: Jobs;

  const emit = (count: number): Promise<string[]> =>
    db.tx(async () => {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) ids.push(await outbox.emit(configChanged(i)));
      return ids;
    });
  const jobsFor = async (queue: string, eventIds: string[]) =>
    (
      await owner.query<{ event_id: string }>(
        `SELECT data->>'eventId' AS event_id FROM pgboss.job
          WHERE name = $1 AND data->>'eventId' = ANY($2::text[])`,
        [queue, eventIds],
      )
    ).rows.map((r) => r.event_id);
  const unrelayed = async (eventIds: string[]) =>
    (
      await owner.query<{ id: string }>(
        'SELECT id::text FROM app.plt_outbox WHERE relayed_at IS NULL AND id = ANY($1::uuid[])',
        [eventIds],
      )
    ).rows.map((r) => r.id);

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await owner.query(`
      CREATE TABLE app.t_effect (event_id uuid PRIMARY KEY, n int NOT NULL);
      GRANT SELECT, INSERT, UPDATE ON app.t_effect TO worker_rw;
    `);

    @Module({
      imports: [
        ClockModule,
        DbModule.forRoot({ url: database.urls.worker, poolMax: 6 }),
        ConfigModule.forRoot({ stage: 'alpha' }),
        AuditModule,
        SwitchesModule.forRoot(),
        OutboxModule,
        FilesModule.forRoot({
          storage: new InMemoryObjectStorage(new SystemClock()),
          buckets: TEST_BUCKETS,
        }),
        JobsModule.forRoot({
          url: database.urls.worker,
          poolMax: 4,
          pollingIntervalSeconds: 0.5,
          retryDefaults: { limit: 1, delaySeconds: 1, backoff: false },
          startRelay: false,
          relayIdleMs: 200,
        }),
      ],
      // Importing AppModule / WorkerModule registers every module's @OnEvent subscription, and the jobs runtime
      // starts a worker for each, so the module handlers' providers must exist here too (P2-03: access; P2-09: comms,
      // as no-op stand-ins; P3-04: network ticket OCR, as a no-op stand-in; P3-06: the shipments PD-42 reset, as a
      // no-op stand-in; P3-07: the shipments price-config sync, as a no-op stand-in; P3-08: the backoffice
      // review-item subscriber, as a no-op stand-in; P4-06: the marketplace match-alert handlers, as a no-op stand-in;
      // P5-03: money's `money.apply-provider-event`; P5-04: marketplace's `marketplace.confirm-on-capture`; P5-05:
      // money's `money.submit-refund`; P5-06a: money's `money.submit-release`; P5-07: money's `money.cancel-link`; P5-07a:
      // money's `money.dues-policy`; P6-07: custody's `custody.record-recipient-otp-delivery` and the backoffice
      // support-case subscribers, as no-op stand-ins).
      providers: [
        TestHandlers,
        RecordOtpDelivery,
        stubHandlers(NotificationConsumer),
        stubHandlers(WhatsAppSender),
        stubHandlers(RecordDeliveryReport),
        stubHandlers(TicketOcrHandler),
        stubHandlers(ResetDraftsHandler),
        stubHandlers(PriceConfigSync),
        stubHandlers(ReviewItemSubscriber),
        stubHandlers(MatchAlerts),
        stubHandlers(RestrictionCascade),
        stubHandlers(ReliabilityCheckHandler),
        stubHandlers(ApplyProviderEvent),
        stubHandlers(BookingPayments),
        stubHandlers(SubmitRefundHandler),
        stubHandlers(SubmitReleaseHandler),
        stubHandlers(CancelLinkHandler),
        stubHandlers(DuesPolicyHandler),
        stubHandlers(TripDelayHandler),
        stubHandlers(RecipientLinks),
        stubHandlers(DeliveryNotifications),
        stubHandlers(RecipientOtpDelivery),
        stubHandlers(SupportCaseSubscriber),
      ],
    })
    class TestWorkerModule {}

    app = await Test.createTestingModule({ imports: [TestWorkerModule] }).compile();
    app.useLogger(false);
    await app.init();
    db = app.get(Db);
    outbox = app.get(Outbox);
    relay = app.get(OutboxRelay);
    handlers = app.get(EventHandlers);
    jobs = app.get(Jobs);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  it('T-OUT-01: an event emitted in a rolled-back transaction leaves no row', async () => {
    let id = '';
    await expect(
      db.tx(async () => {
        id = await outbox.emit(configChanged(1));
        throw new Error('business failure');
      }),
    ).rejects.toThrow('business failure');
    const rows = await owner.query('SELECT 1 FROM app.plt_outbox WHERE id = $1', [id]);
    expect(rows.rowCount).toBe(0);
  });

  it('emit needs a transaction, validates the payload and records the request id', async () => {
    await expect(outbox.emit(configChanged(1))).rejects.toBeInstanceOf(NoTransactionError);
    await expect(
      db.tx(() =>
        outbox.emit({
          ...configChanged(1),
          payload: { key: 'K', version: -1 },
        }),
      ),
    ).rejects.toThrow();

    const requestId = randomUUID();
    const id = await RequestContext.run({ requestId }, () =>
      db.tx(() => outbox.emit(configChanged(1))),
    );
    const { rows } = await owner.query<{ request_id: string; payload: unknown }>(
      'SELECT request_id, payload FROM app.plt_outbox WHERE id = $1',
      [id],
    );
    expect(rows[0]).toEqual({ request_id: requestId, payload: { key: 'CFG-TEST', version: 1 } });
  });

  it('T-OUT-02: two relays in parallel relay each row once, one job per handler', async () => {
    const ids = await emit(30);
    for (;;) {
      const [a, b] = await Promise.all([relay.relayBatch(7), relay.relayBatch(7)]);
      if (a + b === 0) break;
    }
    const sent = await jobsFor('platform.test-config', ids);
    expect(sent.sort()).toEqual([...ids].sort());
    expect(await unrelayed(ids)).toEqual([]);
  });

  it('T-OUT-02: jobs are written on the relay transaction (rolled back together)', async () => {
    const ids = await emit(3);
    await expect(
      db.tx(async () => {
        await relay.relayBatch();
        throw new Error('relay transaction fails after sending');
      }),
    ).rejects.toThrow('relay transaction fails');
    expect(await jobsFor('platform.test-config', ids)).toEqual([]);
    expect((await unrelayed(ids)).sort()).toEqual([...ids].sort());

    while ((await relay.relayBatch()) > 0);
    expect(await jobsFor('platform.test-config', ids)).toHaveLength(3);
  });

  it('a row whose send fails stays unrelayed and counts the attempt', async () => {
    const [id = ''] = await emit(1);
    const send = jobs.send.bind(jobs);
    jobs.send = () => Promise.reject(new Error('queue unavailable'));
    try {
      await relay.relayBatch();
    } finally {
      jobs.send = send;
    }
    const { rows } = await owner.query<{ attempts: number; relayed: boolean }>(
      'SELECT attempts, relayed_at IS NOT NULL AS relayed FROM app.plt_outbox WHERE id = $1',
      [id],
    );
    expect(rows[0]).toEqual({ attempts: 1, relayed: false });
    while ((await relay.relayBatch()) > 0);
    expect(await unrelayed([id])).toEqual([]);
  });

  it('T-OUT-03: a handler delivered twice for one event has its effect once', async () => {
    const sub = eventSubscriptions().find((s) => s.handler === 'platform.test-config');
    if (sub === undefined) throw new Error('test subscription missing');
    const fn = handlers.resolve(sub);
    const data: EventJobData = {
      eventId: randomUUID(),
      event: 'platform.config.changed',
      aggregateType: 'config',
      aggregateId: randomUUID(),
      payload: { key: 'CFG-TEST', version: 9 },
      requestId: null,
    };
    expect(await handlers.handle(sub, fn, data)).toBe(true);
    expect(await handlers.handle(sub, fn, data)).toBe(false);
    const { rows } = await owner.query<{ n: number }>(
      'SELECT n FROM app.t_effect WHERE event_id = $1',
      [data.eventId],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('end to end: the running relay and worker deliver an emitted event to its handler', async () => {
    relay.start();
    try {
      const [id = ''] = await emit(1);
      await until(() => Promise.resolve(seen.includes(id)));
    } finally {
      await relay.stop();
    }
  });

  it('T-OUT-04: a handler failing past its retries ends in the dead-letter queue', async () => {
    const eventId = await db.tx(() =>
      outbox.emit({
        name: 'platform.switch.changed',
        aggregateType: 'switch',
        aggregateId: randomUUID(),
        payload: { key: 'SWITCH-TEST', scopeId: null, state: 'PAUSED' },
      }),
    );
    while ((await relay.relayBatch()) > 0);
    // Counted in the job table: pg-boss queue statistics are a cache refreshed every 60 s.
    await until(
      async () => (await jobsFor(deadLetterOf('platform.test-fail'), [eventId])).length === 1,
    );
    const { rows } = await owner.query<{ state: string; retry_count: number }>(
      `SELECT state, retry_count FROM pgboss.job
        WHERE name = 'platform.test-fail' AND data->>'eventId' = $1`,
      [eventId],
    );
    expect(rows).toEqual([{ state: 'failed', retry_count: 1 }]);
  }, 60_000);

  it('worker gauges (P1-16): outbox lag, queue depth and age, dead letters, switch state', async () => {
    const emitted: { name: string; value: number; dims: Readonly<Record<string, string>> }[] = [];
    const spy = vi
      .spyOn(app.get(Metrics), 'emit')
      .mockImplementation((name, value, _unit, dims) => {
        emitted.push({ name, value, dims: dims ?? {} });
      });
    try {
      const [eventId] = await emit(1);
      await owner.query(
        `UPDATE app.plt_outbox SET created_at = created_at - interval '3 minutes' WHERE id = $1::uuid`,
        [eventId],
      );
      const collector = app.get(JobMetrics);
      expect(await collector.collectOutbox()).toBeGreaterThanOrEqual(180);
      await collector.collectQueues();
      await collector.collectSwitches();
      expect(emitted.find((e) => e.name === 'outbox.lag_seconds')?.value).toBeGreaterThanOrEqual(
        180,
      );
      // T-OUT-04 left one dead-lettered job for platform.test-fail.
      const dead = emitted.find(
        (e) => e.name === 'jobs.dead_letters' && e.dims['queue'] === 'platform.test-fail',
      );
      expect(dead?.value).toBeGreaterThanOrEqual(1);
      expect(emitted.some((e) => e.name === 'jobs.queue_depth')).toBe(true);
      expect(emitted.some((e) => e.dims['queue']?.endsWith('.dead') === true)).toBe(false);
      expect(emitted.filter((e) => e.name === 'switch.state')).toHaveLength(SWITCH_KEYS.length - 1);
    } finally {
      spy.mockRestore();
      while ((await relay.relayBatch()) > 0);
    }
  });

  it('a stately queue deduplicates by singleton key', async () => {
    const queue = `platform.test-stately-${randomUUID().slice(0, 8)}`;
    await jobs.ensureQueue({ name: queue, policy: 'stately' });
    expect(await jobs.send(queue, {}, { singletonKey: 'payout:p1' })).not.toBeNull();
    expect(await jobs.send(queue, {}, { singletonKey: 'payout:p1' })).toBeNull();
    expect(await jobs.send(queue, {}, { singletonKey: 'payout:p2' })).not.toBeNull();
  });

  it('cron schedules are stored in Asia/Kolkata', async () => {
    const queue = 'platform.test-cron';
    await jobs.ensureQueue({ name: queue });
    await jobs.schedule(queue, '0 3 * * *');
    const { rows } = await owner.query<{ cron: string; tz: string }>(
      `SELECT cron, options->>'tz' AS tz FROM pgboss.schedule WHERE name = $1`,
      [queue],
    );
    expect(rows).toEqual([{ cron: '0 3 * * *', tz: 'Asia/Kolkata' }]);
  });

  it('every subscription in the app follows the §6.3 subscription rule', () => {
    // Importing both root modules registers every @OnEvent declared by code they load.
    expect([AppModule, WorkerModule]).toHaveLength(2);
    expect(checkSubscriptions(eventSubscriptions())).toEqual([]);
    expect(
      checkSubscriptions([{ module: 'access', event: 'money.attempt.captured', handler: 'x' }]),
    ).toHaveLength(1);
  });
});
