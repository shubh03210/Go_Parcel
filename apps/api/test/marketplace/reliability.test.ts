// Reliability threshold and its review item (Plan P4-08a; marketplace spec §8, §20; arch §8.3; RATE-002; OP-21, OP-23):
// T-REL-02, T-REL-03 and backoffice T-REV-18. The marketplace `check-reliability` handler, the access cascade
// trigger and the backoffice subscriber run in the worker's modules (worker_rw) on a test clock and reach each other
// through the outbox (`drain`). Marks before the last are inserted as rows (owner) with their creation time; the last
// goes through `ReliabilityMarks.record`, which emits `marketplace.reliability.mark_recorded` as the P4-08 cancel does.
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import {
  type Actor,
  type EventPayload,
  SHORT_CODE_ALPHABET,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { ReviewItemSubscriber } from '../../src/modules/backoffice/review-items/application/review-item-subscriber.js';
import { AccessAccounts } from '../../src/modules/access/contracts/index.js';
import { ReliabilityMarks } from '../../src/modules/marketplace/reputation/application/reliability-marks.js';
import { ReliabilityThreshold } from '../../src/modules/marketplace/reputation/application/reliability-threshold.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const THRESHOLD_EVENT = 'marketplace.reliability.threshold_reached';

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface ItemRow {
  id: string;
  user_id: string | null;
  trip_id: string | null;
  status: string;
  source_event_id: string;
  created_at: Date;
  sla_due_at: Date;
}

describe('reliability threshold (P4-08a)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let db: Db;
  let outbox: Outbox;
  let accounts: AccessAccounts;
  let marks: ReliabilityMarks;
  let threshold: ReliabilityThreshold;
  let subscriber: ReviewItemSubscriber;
  let category: string;
  let thresholdCount: number;
  let windowDays: number;
  const clock = new TestClock('2026-12-29T00:00:00Z');
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- rows ------------------------------------------------------------------------------------------------
  /** An EXPIRED booking of `travelerId` (the FK target of a mark; its status does not matter to the count). */
  const booking = async (travelerId: string): Promise<string> => {
    const senderId = await rows.user(owner);
    const [a, b] = [await rows.city(owner), await rows.city(owner)];
    const shipmentId = await rows.shipment(owner, senderId, publishedShipment(a, b, category));
    const tripId = await rows.trip(owner, travelerId);
    const pickup = await rows.stop(owner, tripId, await rows.place(owner, a), { seq: 0 });
    const delivery = await rows.stop(owner, tripId, await rows.place(owner, b), { seq: 1 });
    const quoteId = await insertRow(owner, 'prc_quote', {
      id: randomUUID(),
      created_at: clock.now(),
      shipment_id: shipmentId,
      trip_id: tripId,
      pickup_stop_id: pickup,
      delivery_stop_id: delivery,
      distance_m: 190_000,
      distance_source: 'ROUTING',
      band_code: 'B2',
      price_paise: 14_900,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      payment_method: 'ONLINE',
      config_version: 'PRICE_TABLE@1;CFG-DISTANCE-BANDS@1',
      valid_until: at(HOUR),
    });
    return insertRow(owner, 'bkg_booking', {
      id: randomUUID(),
      updated_at: clock.now(),
      short_code: shortCode(),
      shipment_id: shipmentId,
      trip_id: tripId,
      sender_id: senderId,
      traveler_id: travelerId,
      initiator: 'SENDER',
      pickup_stop_id: pickup,
      delivery_stop_id: delivery,
      quote_id: quoteId,
      price_paise: 14_900,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({ commissionBp: 1500, gstBp: 1800 }),
      payment_method: 'ONLINE',
      status: 'EXPIRED',
    });
  };
  /** A mark inserted as a row, created `ageMs` ago, voided when asked. */
  const oldMark = async (travelerId: string, ageMs: number, voided = false): Promise<void> => {
    await insertRow(owner, 'rep_reliability_mark', {
      id: randomUUID(),
      created_at: at(-ageMs),
      updated_at: at(-ageMs),
      traveler_id: travelerId,
      booking_id: await booking(travelerId),
      type: 'TRAVELER_CANCELLED',
      ...(voided ? { voided_at: at(-HOUR), void_reason: 'OPS_CORRECTION' } : {}),
    });
  };
  /** The next mark through the P4-08 writer: the mark and `mark_recorded` in one transaction. */
  const recordMark = async (travelerId: string): Promise<void> => {
    const bookingId = await booking(travelerId);
    await db.tx(() => marks.record(travelerId, bookingId, 'WITHDREW_AWAITING_PAYMENT'));
  };

  // --- actions and reads -----------------------------------------------------------------------------------
  const run = () => worker.drain(['marketplace', 'backoffice']);
  /** Makes every event of the traveler due again: the kernel's `plt_processed_event` must keep them at once. */
  const redeliver = (travelerId: string) =>
    owner.query(
      `UPDATE app.plt_outbox SET relayed_at = NULL
        WHERE event_name IN ('marketplace.reliability.mark_recorded', $2) AND payload->>'travelerId' = $1`,
      [travelerId, THRESHOLD_EVENT],
    );
  const restrictions = async (userId: string) =>
    (
      await owner.query<{
        id: string;
        reason: string;
        opened_by_actor_type: string;
        note: string | null;
        lifted_at: Date | null;
      }>(
        `SELECT id::text, reason, opened_by_actor_type, note, lifted_at FROM app.idn_restriction
          WHERE user_id = $1 ORDER BY opened_at, id`,
        [userId],
      )
    ).rows;
  const userStatus = async (userId: string): Promise<string | undefined> =>
    (
      await owner.query<{ status: string }>(`SELECT status FROM app.idn_user WHERE id = $1`, [
        userId,
      ])
    ).rows[0]?.status;
  const thresholdEvents = async (travelerId: string) =>
    (
      await owner.query<{ id: string; payload: EventPayload<typeof THRESHOLD_EVENT> }>(
        `SELECT id::text, payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2
          ORDER BY created_at, id`,
        [THRESHOLD_EVENT, travelerId],
      )
    ).rows;
  const reviewItems = async (userId: string): Promise<ItemRow[]> =>
    (
      await owner.query<ItemRow>(
        `SELECT id::text, user_id::text, trip_id::text, status, source_event_id::text, created_at, sla_due_at
           FROM app.ops_review_item WHERE type = 'RELIABILITY_REVIEW' AND user_id = $1
          ORDER BY created_at, id`,
        [userId],
      )
    ).rows;
  const openReview = (travelerId: string, eventId: string = randomUUID()) =>
    db.tx(() =>
      subscriber.onReliabilityThreshold(
        { travelerId, restrictionId: randomUUID(), markCount: thresholdCount },
        { eventId, aggregateType: 'idn_user', aggregateId: travelerId, requestId: null },
      ),
    );

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    category = await rows.category(owner);
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
    });
    db = worker.app.get(Db);
    outbox = worker.app.get(Outbox);
    accounts = worker.app.get(AccessAccounts);
    marks = worker.app.get(ReliabilityMarks);
    threshold = worker.app.get(ReliabilityThreshold);
    subscriber = worker.app.get(ReviewItemSubscriber);
    const config = worker.app.get(Config);
    thresholdCount = await config.get('CFG-RELIABILITY-SUSPEND-THRESHOLD');
    windowDays = await config.get('CFG-RELIABILITY-WINDOW-DAYS');
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await owner.end();
    await database.stop();
  });

  it('T-REL-02: the threshold-th mark in the window → access.restrict(RELIABILITY, SYSTEM), one threshold_reached event, one RELIABILITY_REVIEW item (T-REV-18); redelivery and later marks → still one restriction, one event, one item', async () => {
    const traveler = await rows.user(owner);
    for (let i = 1; i < thresholdCount; i += 1) await oldMark(traveler, i * DAY);
    await recordMark(traveler);
    await run();

    const [row, ...more] = await restrictions(traveler);
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      reason: 'RELIABILITY',
      opened_by_actor_type: 'SYSTEM',
      note: `marks:${String(thresholdCount)}`,
      lifted_at: null,
    });
    expect(await userStatus(traveler)).toBe('RESTRICTED');
    const events = await thresholdEvents(traveler);
    expect(events.map((e) => e.payload)).toEqual([
      { travelerId: traveler, restrictionId: row?.id, markCount: thresholdCount },
    ]);
    const items = await reviewItems(traveler);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      user_id: traveler,
      trip_id: null,
      status: 'OPEN',
      source_event_id: events[0]?.id,
    });

    // Redelivery of every event (kernel dedupe), the check run again (restrict is a no-op on the open row) and a
    // further mark while the row is open: nothing new.
    await redeliver(traveler);
    await run();
    expect(await db.tx(() => threshold.check(traveler))).toEqual({
      markCount: thresholdCount,
      restricted: false,
    });
    await recordMark(traveler);
    await run();
    expect(await restrictions(traveler)).toHaveLength(1);
    expect(await thresholdEvents(traveler)).toHaveLength(1);
    expect(await reviewItems(traveler)).toHaveLength(1);
  });

  it('T-REL-03: voided marks and marks older than CFG-RELIABILITY-WINDOW-DAYS are not counted; an already-open RELIABILITY row → no second event', async () => {
    // Below the threshold once the voided and the out-of-window marks are left out.
    const traveler = await rows.user(owner);
    await oldMark(traveler, HOUR, true); // voided
    await oldMark(traveler, windowDays * DAY); // exactly at the window start: outside (created_at > start)
    await oldMark(traveler, (windowDays + 1) * DAY); // older than the window
    for (let i = 2; i < thresholdCount; i += 1) await oldMark(traveler, i * DAY);
    await recordMark(traveler);
    await run();
    expect(await db.tx(() => threshold.check(traveler))).toEqual({
      markCount: thresholdCount - 1,
      restricted: false,
    });
    expect(await restrictions(traveler)).toEqual([]);
    expect(await userStatus(traveler)).toBe('ACTIVE');
    expect(await thresholdEvents(traveler)).toEqual([]);
    expect(await reviewItems(traveler)).toEqual([]);

    // One more in-window mark reaches it.
    await recordMark(traveler);
    await run();
    expect(await thresholdEvents(traveler)).toHaveLength(1);

    // A RELIABILITY row opened before the marks reach the threshold: no event, no item, still one row.
    const other = await rows.user(owner);
    await db.tx(() => accounts.restrict(other, 'RELIABILITY', SYSTEM));
    for (let i = 1; i < thresholdCount; i += 1) await oldMark(other, i * DAY);
    await recordMark(other);
    await run();
    expect(await restrictions(other)).toHaveLength(1);
    expect(await thresholdEvents(other)).toEqual([]);
    expect(await reviewItems(other)).toEqual([]);
  });

  it('T-REV-18: threshold_reached → one OPEN RELIABILITY_REVIEW item with user_id, source_event_id and sla_due_at = created_at + 24 h; replay → nothing; a second event while open → no new item; after CLOSED → a new item', async () => {
    const traveler = await rows.user(owner);
    const eventId = randomUUID();
    await openReview(traveler, eventId);
    const [item, ...more] = await reviewItems(traveler);
    expect(more).toEqual([]);
    expect(item).toMatchObject({ user_id: traveler, status: 'OPEN', source_event_id: eventId });
    expect((item?.sla_due_at.getTime() ?? 0) - (item?.created_at.getTime() ?? 0)).toBe(24 * HOUR);
    const states = await owner.query<{ to_status: string; cause: string; actor_type: string }>(
      `SELECT to_status, cause, actor_type FROM app.ops_state_event WHERE aggregate_id = $1`,
      [item?.id],
    );
    expect(states.rows).toEqual([
      { to_status: 'OPEN', cause: THRESHOLD_EVENT, actor_type: 'SYSTEM' },
    ]);

    await openReview(traveler, eventId); // the same event again (unique source_event_id)
    await openReview(traveler); // another threshold event while the review is open (one per traveler)
    expect(await reviewItems(traveler)).toHaveLength(1);

    await owner.query(
      `UPDATE app.ops_review_item SET status = 'CLOSED', decision = 'SUBJECT_CLOSED', decided_at = $2
        WHERE id = $1`,
      [item?.id, clock.now()],
    );
    clock.advance(HOUR);
    // Through the outbox as well: the event reaches the subscriber once.
    await db.tx(() =>
      outbox.emit({
        name: THRESHOLD_EVENT,
        aggregateType: 'idn_user',
        aggregateId: traveler,
        payload: { travelerId: traveler, restrictionId: randomUUID(), markCount: thresholdCount },
      }),
    );
    await run();
    const after = await reviewItems(traveler);
    expect(after.map((i) => i.status)).toEqual(['CLOSED', 'OPEN']);
    expect(after[1]?.sla_due_at.getTime()).toBe(clock.now().getTime() + 24 * HOUR);
  });
});
