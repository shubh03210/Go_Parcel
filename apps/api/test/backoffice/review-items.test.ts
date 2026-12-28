// Review-item core against a migrated database with the alpha seed corridor (Plan P3-08 and the backoffice part of
// P3-11; backoffice spec §3 … §5; tests T-REV-01 … T-REV-04). Runs in the worker's modules (worker_rw) on the fake
// network adapters and a test clock: the fallback comes from network's route distance — the two halves trip publish
// calls (`RouteDistance.resolve` before the transaction, `apply` inside it with the trip locked) — and reaches the
// backoffice subscriber through the outbox (`drain`). The SLA sweeper runs through the kernel `sweep`.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { type Actor, SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { ReviewItemSubscriber } from '../../src/modules/backoffice/review-items/application/review-item-subscriber.js';
import { ReviewItems } from '../../src/modules/backoffice/review-items/application/review-items.js';
import {
  BACKOFFICE_ALERTS,
  ReviewItemSlaSweeper,
} from '../../src/modules/backoffice/review-items/application/sla-sweeper.js';
import { RouteDistance } from '../../src/modules/network/routes/application/route-distance.js';
import type { NetworkAdapterFactories } from '../../src/modules/network/routes/infrastructure/adapters-from-env.js';
import { FakeRoutingAdapter } from '../../src/modules/network/routes/infrastructure/fake-routing.js';
import { FakeTrainDataAdapter } from '../../src/modules/network/routes/infrastructure/fake-train-data.js';
import { StubTicketOcrAdapter } from '../../src/modules/network/routes/infrastructure/stub-ticket-ocr.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Db, defineSql } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { Sweep } from '../../src/platform/sweep/index.js';
import { type CapturedLogs, captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed } from '../support/messaging-app';
import { rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const HOUR = 3_600_000;
const SWEEPER = 'backoffice.sweep-review-item-sla';
const slaColumns = defineSql<[string], { sla_due_at: Date; sla_alerted_at: Date | null }>(
  'SELECT sla_due_at, sla_alerted_at FROM app.ops_review_item WHERE id = $1::uuid',
);

interface ItemRow {
  id: string;
  type: string;
  trip_id: string;
  source_event_id: string;
  status: string;
  decision: string | null;
  decided_by_staff_id: string | null;
  sla_due_at: Date;
  sla_alerted_at: Date | null;
}

describe('review-item core (P3-08)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let db: Db;
  let secondDb: Db;
  let items: ReviewItems;
  let subscriber: ReviewItemSubscriber;
  let sweeper: ReviewItemSlaSweeper;
  let staff: Actor;
  const clock = new TestClock('2026-12-21T00:00:00Z');
  const adapters: NetworkAdapterFactories = {
    trainData: () => new FakeTrainDataAdapter(clock),
    routing: () => new FakeRoutingAdapter(),
    ticketOcr: () => new StubTicketOcrAdapter(),
  };
  const logs: CapturedLogs = captureLogs();
  const metrics: string[] = [];
  const places = new Map<string, string>();

  /** A BUS trip Sarwate → Nadra → Satna: the fake routing has no Nadra → Satna route, so it falls back. */
  const fallbackTrip = async (firstDepartureAt: Date | null = null): Promise<string> => {
    const traveler = await rows.user(owner);
    const id = await rows.trip(owner, traveler, {
      mode: 'BUS',
      first_departure_at: firstDepartureAt,
    });
    for (const [seq, name] of [
      'Sarwate Bus Stand',
      'Nadra Bus Stand',
      'Satna Bus Stand',
    ].entries()) {
      await rows.stop(owner, id, places.get(name) ?? '', { seq });
    }
    return id;
  };
  /** What trip publish does (network spec §4.3): resolve, then apply with the trip locked. */
  const publishDistance = async (tripId: string): Promise<void> => {
    const distance = worker.app.get(RouteDistance);
    const outcome = await distance.resolve(tripId);
    await db.tx(async () => {
      await db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      await distance.apply(tripId, outcome);
    });
  };
  /** An item opened by the subscriber for a fresh fallback event (as the handler runner calls it). */
  const openItem = async (tripId: string, eventId: string = randomUUID()): Promise<void> => {
    await db.tx(() =>
      subscriber.onDistanceFallback(
        { tripId, fallbackSegments: [{ fromSeq: 1, toSeq: 2 }] },
        { eventId, aggregateType: 'rte_trip', aggregateId: tripId, requestId: null },
      ),
    );
  };
  const itemsOf = async (tripId: string): Promise<ItemRow[]> =>
    (
      await owner.query<ItemRow>(
        `SELECT id::text, type, trip_id::text, source_event_id::text, status, decision,
                decided_by_staff_id::text, sla_due_at, sla_alerted_at
           FROM app.ops_review_item WHERE trip_id = $1 ORDER BY created_at, id`,
        [tripId],
      )
    ).rows;
  const onlyItem = async (tripId: string): Promise<ItemRow> => {
    const found = await itemsOf(tripId);
    expect(found).toHaveLength(1);
    return found[0] as ItemRow;
  };
  const stateEvents = async (id: string) =>
    (
      await owner.query<{
        from_status: string | null;
        to_status: string;
        cause: string;
        actor_type: string;
        actor_id: string | null;
      }>(
        `SELECT from_status, to_status, cause, actor_type, actor_id::text FROM app.ops_state_event
          WHERE aggregate_type = 'review_item' AND aggregate_id = $1 ORDER BY created_at, id`,
        [id],
      )
    ).rows;
  const breaches = async (id: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox
          WHERE event_name = 'backoffice.review_item.sla_breached' AND aggregate_id = $1 ORDER BY created_at, id`,
        [id],
      )
    ).rows.map((r) => r.payload);
  const sweep = (instance: Sweep = worker.app.get(Sweep)) => instance.run(sweeper);
  /** Past every lease of the previous run (2 min), so the next run claims again. */
  const pastLease = (): void => {
    clock.advance(3 * 60_000);
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    const seeded = await owner.query<{ id: string; name: string }>(
      `SELECT id::text, name FROM app.rte_place`,
    );
    for (const p of seeded.rows) places.set(p.name, p.id);
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs,
      metricLines: metrics,
      network: { adapters, providers: { timeoutMs: 200 } },
    });
    db = worker.app.get(Db);
    secondDb = new Db({ url: database.urls.worker, poolMax: 4 });
    items = worker.app.get(ReviewItems);
    subscriber = worker.app.get(ReviewItemSubscriber);
    sweeper = worker.app.get(ReviewItemSlaSweeper);
    staff = { type: 'STAFF', id: await rows.staff(owner), roles: ['OPS'] };
  }, 240_000);

  afterAll(async () => {
    await secondDb.onModuleDestroy();
    await worker.close();
    await owner.end();
    await database.stop();
  });

  it('T-REV-01: a trip publish with a fallback opens one OPEN ROUTE_DISTANCE_FALLBACK item with trip_id and sla_due_at; a replay keeps one; a second fallback while open opens none; after CLOSED a new one', async () => {
    // Departs in 10 h: the SLA is the earlier of 24 h and departure − 2 h (§5.1) → 8 h.
    const departure = new Date(clock.now().getTime() + 10 * HOUR);
    const tripId = await fallbackTrip(departure);
    await publishDistance(tripId);
    expect(await worker.drain(['backoffice'])).toBe(1);

    const [event] = (
      await owner.query<{ id: ReturnType<typeof randomUUID> }>(
        `SELECT id::text FROM app.plt_outbox
          WHERE event_name = 'network.trip.distance_fallback' AND aggregate_id = $1`,
        [tripId],
      )
    ).rows;
    const item = await onlyItem(tripId);
    expect(item).toMatchObject({
      type: 'ROUTE_DISTANCE_FALLBACK',
      trip_id: tripId,
      source_event_id: event?.id,
      status: 'OPEN',
      decision: null,
      sla_alerted_at: null,
    });
    expect(item.sla_due_at).toEqual(new Date(departure.getTime() - 2 * HOUR));
    expect(await stateEvents(item.id)).toEqual([
      {
        from_status: null,
        to_status: 'OPEN',
        cause: 'network.trip.distance_fallback',
        actor_type: 'SYSTEM',
        actor_id: SYSTEM_ACTOR_ID,
      },
    ]);

    // Replay: the runner's plt_processed_event skips it; the handler itself is replay-safe on source_event_id.
    await owner.query(`UPDATE app.plt_outbox SET relayed_at = NULL WHERE id = $1`, [event?.id]);
    expect(await worker.drain(['backoffice'])).toBe(0);
    await openItem(tripId, event?.id);
    expect((await onlyItem(tripId)).id).toBe(item.id);

    // A second fallback while the item is open (§4.2): no new item, sla_due_at unchanged.
    clock.advance(HOUR);
    await openItem(tripId);
    expect(await onlyItem(tripId)).toEqual(item);

    // After CLOSED a new fallback opens a new item, with its own SLA from now (still departure − 2 h).
    await items.closeMoot(item.id, staff);
    await openItem(tripId);
    const [closed, reopened] = await itemsOf(tripId);
    expect(closed).toMatchObject({
      id: item.id,
      status: 'CLOSED',
      decision: 'SUBJECT_CLOSED',
      decided_by_staff_id: staff.id,
    });
    expect(reopened).toMatchObject({ status: 'OPEN', trip_id: tripId });
    expect(reopened?.sla_due_at).toEqual(new Date(departure.getTime() - 2 * HOUR));
    expect((await stateEvents(item.id)).at(-1)).toMatchObject({
      from_status: 'OPEN',
      to_status: 'CLOSED',
      cause: 'SUBJECT_CLOSED',
      actor_type: 'STAFF',
    });

    // A trip without a departure yet: created_at + 24 h.
    const undated = await fallbackTrip();
    await openItem(undated);
    expect((await onlyItem(undated)).sla_due_at).toEqual(
      new Date(clock.now().getTime() + 24 * HOUR),
    );
  });

  it('T-REV-02: an item past sla_due_at alerts once — one sla_breached event, sla_alerted_at set, status unchanged; a second run does nothing; two workers in parallel alert once', async () => {
    const open = await fallbackTrip();
    const started = await fallbackTrip();
    await openItem(open);
    await openItem(started);
    const openItemRow = await onlyItem(open);
    const startedRow = await onlyItem(started);
    await items.start(startedRow.id, staff);
    await expect(items.start(startedRow.id, staff)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      extra: { currentStatus: 'IN_PROGRESS' },
    });

    // Not due yet: nothing.
    await sweep();
    expect(await breaches(openItemRow.id)).toEqual([]);

    clock.advance(25 * HOUR); // 1 h past the 24 h SLA
    logs.clear();
    metrics.length = 0;
    await sweep();
    for (const row of [openItemRow, startedRow]) {
      expect(await breaches(row.id)).toEqual([
        { reviewItemId: row.id, type: 'ROUTE_DISTANCE_FALLBACK', overdueSeconds: 3600 },
      ]);
    }
    expect(await onlyItem(open)).toMatchObject({ status: 'OPEN', sla_alerted_at: clock.now() });
    expect(await onlyItem(started)).toMatchObject({
      status: 'IN_PROGRESS',
      sla_alerted_at: clock.now(),
    });
    // The sweeper changes no state (arch §7.6): no state event beyond creation and start.
    expect((await stateEvents(startedRow.id)).map((e) => e.to_status)).toEqual([
      'OPEN',
      'IN_PROGRESS',
    ]);
    expect(
      metricsNamed(metrics, 'backoffice.review_item.sla_breached_total').filter(
        (m) => m['type'] === 'ROUTE_DISTANCE_FALLBACK',
      ).length,
    ).toBeGreaterThanOrEqual(2);
    const alerts = logs
      .lines()
      .filter((l) => l['alert'] === BACKOFFICE_ALERTS.reviewItemSlaBreached);
    expect(alerts.map((l) => l['reviewItemId'])).toEqual(
      expect.arrayContaining([openItemRow.id, startedRow.id]),
    );
    expect(metricsNamed(metrics, 'backoffice.review_item.open')).toContainEqual(
      expect.objectContaining({ type: 'ROUTE_DISTANCE_FALLBACK' }),
    );

    // Second run, inside and after the lease: nothing more.
    await sweep();
    pastLease();
    await sweep();
    expect(await breaches(openItemRow.id)).toHaveLength(1);
    expect(await breaches(startedRow.id)).toHaveLength(1);

    // Two workers in parallel on newly due items: each alerts exactly once.
    const parallel = [await fallbackTrip(), await fallbackTrip(), await fallbackTrip()];
    for (const tripId of parallel) await openItem(tripId);
    clock.advance(25 * HOUR);
    const due: ItemRow[] = [];
    for (const tripId of parallel) due.push(await onlyItem(tripId));
    const [a, b] = await Promise.all([
      sweep(new Sweep(db, clock, 'host-a:1')),
      sweep(new Sweep(secondDb, clock, 'host-b:2')),
    ]);
    expect(a.worked + b.worked).toBeGreaterThanOrEqual(due.length);
    for (const row of due) expect(await breaches(row.id)).toHaveLength(1);
    const leases = await owner.query<{ claimed_by: string }>(
      `SELECT claimed_by FROM app.plt_sweep_lease WHERE sweeper = $1 AND entity_id = ANY($2::uuid[])`,
      [SWEEPER, due.map((r) => r.id)],
    );
    expect(leases.rows).toHaveLength(due.length);
  });

  it('T-REV-03: a DECIDED or CLOSED item past its due time never alerts; the due query uses the partial due index', async () => {
    const decided = await fallbackTrip();
    const closedByDecision = await fallbackTrip();
    const moot = await fallbackTrip();
    for (const tripId of [decided, closedByDecision, moot]) await openItem(tripId);
    const decidedRow = await onlyItem(decided);
    const closedRow = await onlyItem(closedByDecision);
    const mootRow = await onlyItem(moot);
    expect(await items.decide(decidedRow.id, 'ACCEPT_FALLBACK', staff, { close: false })).toBe(
      'DECIDED',
    );
    expect(await items.decide(closedRow.id, 'OVERRIDE_SEGMENT', staff, { close: true })).toBe(
      'CLOSED',
    );
    await items.closeMoot(mootRow.id, { type: 'SYSTEM', id: SYSTEM_ACTOR_ID });
    expect(await onlyItem(decided)).toMatchObject({
      status: 'DECIDED',
      decision: 'ACCEPT_FALLBACK',
      decided_by_staff_id: staff.id,
    });
    expect((await stateEvents(closedRow.id)).map((e) => [e.from_status, e.to_status])).toEqual([
      [null, 'OPEN'],
      ['OPEN', 'DECIDED'],
      ['DECIDED', 'CLOSED'],
    ]);
    expect(await onlyItem(moot)).toMatchObject({
      status: 'CLOSED',
      decision: 'SUBJECT_CLOSED',
      decided_by_staff_id: null,
    });
    // A closed item takes no further decision.
    await expect(items.closeMoot(mootRow.id, staff)).rejects.toBeInstanceOf(DomainError);

    clock.advance(25 * HOUR);
    const dueIds = await sweeper.listDue(clock.now(), 1000);
    for (const row of [decidedRow, closedRow, mootRow]) expect(dueIds).not.toContain(row.id);
    pastLease();
    await sweep();
    for (const row of [decidedRow, closedRow, mootRow]) expect(await breaches(row.id)).toEqual([]);
    expect((await onlyItem(decided)).sla_alerted_at).toBeNull();

    // The planner reads due ids through the partial index (sequential scans off: the test table is tiny).
    await owner.query('BEGIN');
    try {
      await owner.query('SET LOCAL enable_seqscan = off');
      const plan = await owner.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT id FROM app.ops_review_item
          WHERE sla_due_at <= $1 AND sla_alerted_at IS NULL AND status IN ('OPEN', 'IN_PROGRESS')
          ORDER BY sla_due_at, id LIMIT 100`,
        [clock.now()],
      );
      expect(plan.rows.map((r) => r['QUERY PLAN']).join('\n')).toContain(
        'ops_review_item_sla_due_idx',
      );
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('T-REV-04: an alerted item given a new sla_due_at has sla_alerted_at reset in the same transaction and alerts once more after the new due time', async () => {
    const tripId = await fallbackTrip();
    await openItem(tripId);
    const { id } = await onlyItem(tripId);
    clock.advance(25 * HOUR);
    await sweep();
    expect(await breaches(id)).toHaveLength(1);
    expect((await onlyItem(tripId)).sla_alerted_at).not.toBeNull();

    // In one transaction: the new due time and the reset are visible together, before the commit.
    const newDue = new Date(clock.now().getTime() + 4 * HOUR);
    await db.tx(async () => {
      await items.rescheduleSla(id, newDue);
      const [inside] = await db.query(slaColumns, id);
      expect(inside).toEqual({ sla_due_at: newDue, sla_alerted_at: null });
    });
    expect(await onlyItem(tripId)).toMatchObject({ sla_due_at: newDue, sla_alerted_at: null });

    // Before the new due time: nothing; after it: exactly one more alert.
    pastLease();
    await sweep();
    expect(await breaches(id)).toHaveLength(1);
    clock.advance(4 * HOUR);
    await sweep();
    expect(await breaches(id)).toHaveLength(2);
    expect((await breaches(id))[1]).toMatchObject({ overdueSeconds: 180 });
    pastLease();
    await sweep();
    expect(await breaches(id)).toHaveLength(2);

    // A closed item has no SLA period to restart.
    await items.closeMoot(id, staff);
    await expect(items.rescheduleSla(id, newDue)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
      extra: { currentStatus: 'CLOSED' },
    });
  });
});
