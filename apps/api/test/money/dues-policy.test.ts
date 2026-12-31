// Dues policy (Plan P5-07a; money spec §11, §22; PD-58, arch §8.6, AD-32): T-DPO-01 … T-DPO-07. Dues are posted
// through the real `MoneyLedger.postDuesCharge`, links are paid on the payment fake of apps/fake-providers and applied
// as the webhook handler does, and `money.dues-policy` runs in the worker's modules (worker_rw) through `drain()`
// (plt_processed_event and the handler transaction included). The restriction, the access events and the P4 cascade
// and resume are the real ones. Config: CFG-DUES-BLOCK ₹1,000 (100,000 paise), CFG-DUES-MAX-AGE-DAYS 30.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { type Actor, SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { AccessAccounts } from '../../src/modules/access/contracts/index.js';
import { MoneyDues, MoneyLedger } from '../../src/modules/money/contracts/index.js';
import { DuesAgeJob } from '../../src/modules/money/dues/application/dues-jobs.js';
import { DuesLinks } from '../../src/modules/money/dues/application/dues-links.js';
import {
  DUES_POLICY_METRIC,
  DuesPolicy,
  duesRuleMet,
} from '../../src/modules/money/dues/application/dues-policy.js';
import { ProviderTruth } from '../../src/modules/money/payments/application/provider-truth.js';
import { Approvals } from '../../src/platform/approvals/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Db } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed } from '../support/messaging-app';
import { seedSenderDues, seedTravelerDues } from '../support/money';
import { fakePaymentAdapter, type PaymentsFake, startPaymentsFake } from '../support/payments';
import { insertRow, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };

describe('dues policy: DUES restriction from outstanding dues (P5-07a)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: PaymentsFake;
  let worker: TestWorker;
  const clock = new TestClock('2026-12-31T06:00:00.000Z');
  const metrics: string[] = [];
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  const db = () => worker.app.get(Db);
  const ledger = () => worker.app.get(MoneyLedger);
  const accounts = () => worker.app.get(AccessAccounts);
  const run = () => worker.drain(['money', 'marketplace', 'comms']);

  // --- people and dues ---------------------------------------------------------------------------------------
  /** An ACTIVE user with a profile and a VERIFIED KYC record (the resume publish needs both). */
  const user = async (): Promise<string> => {
    const id = await rows.user(owner);
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name, last_name_initial)
       VALUES ($1, $2, 'Asha', 'V')`,
      [id, clock.now()],
    );
    await insertRow(owner, 'kyc_record', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: id,
      status: 'VERIFIED',
      verified_at: clock.now(),
    });
    return id;
  };
  const senderDues = (senderId: string, feePaise: number) => {
    clock.advance(1_000); // created_at orders the items (oldest first)
    return seedSenderDues(db(), ledger(), { senderId, feePaise, bookingId: randomUUID() });
  };
  const travelerDues = (
    travelerId: string,
    amountPaise: number,
    source: 'CASH_COMMISSION' | 'COMPENSATION_RECOVERY' = 'CASH_COMMISSION',
  ) => {
    clock.advance(1_000);
    return seedTravelerDues(db(), ledger(), { travelerId, amountPaise, source });
  };
  const ageItem = (itemId: string, days: number) =>
    owner.query(`UPDATE app.ldg_dues_item SET created_at = $2 WHERE id = $1`, [
      itemId,
      at(-days * DAY),
    ]);
  const payLink = async (personId: string) => {
    const { view } = await worker.app.get(DuesLinks).request(personId);
    const res = await fetch(view.url, { method: 'POST' });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    return worker.app.get(ProviderTruth).applyLinkStatus(view.linkId);
  };

  // --- reads -------------------------------------------------------------------------------------------------
  const status = async (userId: string) =>
    (
      await owner.query<{ status: string; open_reasons: string[] }>(
        `SELECT status, open_reasons FROM app.idn_v_user_status WHERE user_id = $1`,
        [userId],
      )
    ).rows[0];
  const duesRows = async (userId: string) =>
    (
      await owner.query<{ lifted_at: Date | null; lifted_by_actor_type: string | null }>(
        `SELECT lifted_at, lifted_by_actor_type FROM app.idn_restriction
          WHERE user_id = $1 AND reason = 'DUES' ORDER BY opened_at, id`,
        [userId],
      )
    ).rows;
  const events = async (name: string, userId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1
            AND (payload->>'userId' = $2 OR payload->>'personId' = $2) ORDER BY created_at, id`,
        [name, userId],
      )
    ).rows.map((r) => r.payload);
  const actions = () =>
    metricsNamed(metrics, DUES_POLICY_METRIC).map((m) => m['action'] as string | undefined);

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    fake = await startPaymentsFake();
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: metrics,
      payments: fakePaymentAdapter(fake.baseUrl, { timeoutMs: 2_000 }),
    });
    await worker.drain(['shipments']); // price-config projection (shipments OP-10)
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await fake.reset();
    await fake.configure({ now: clock.now().toISOString(), webhookUrl: null });
    await run(); // nothing of an earlier test is left for this one
    metrics.length = 0;
  });

  it('T-DPO-01: sender and traveler dues of one person together reach CFG-DUES-BLOCK → DUES restriction (RESTRICTED, access.user.restricted); below it nothing', async () => {
    const p = await user();
    await senderDues(p, 60_000);
    await run();
    expect(await status(p)).toEqual({ status: 'ACTIVE', open_reasons: [] });
    expect(actions()).toEqual(['NOOP']);

    await travelerDues(p, 40_000); // 60,000 + 40,000 = 100,000 = the block
    await run();
    expect(await status(p)).toEqual({ status: 'RESTRICTED', open_reasons: ['DUES'] });
    expect(await duesRows(p)).toEqual([{ lifted_at: null, lifted_by_actor_type: null }]);
    expect(await events('access.user.restricted', p)).toEqual([
      expect.objectContaining({ userId: p, reason: 'DUES' }),
    ]);
    expect(actions()).toEqual(['NOOP', 'RESTRICT']);

    // The pure rule: the block is inclusive; the age limit is inclusive; nothing owed → not met.
    const config = { blockPaise: 100_000, maxAgeDays: 30 };
    const now = clock.now();
    expect(duesRuleMet({ totalPaise: 99_999, oldestUnpaidAt: now }, config, now)).toBe(false);
    expect(duesRuleMet({ totalPaise: 100_000, oldestUnpaidAt: now }, config, now)).toBe(true);
    expect(duesRuleMet({ totalPaise: 1, oldestUnpaidAt: at(-30 * DAY) }, config, now)).toBe(true);
    expect(duesRuleMet(null, config, now)).toBe(false);
  });

  it('T-DPO-02: one unpaid item older than CFG-DUES-MAX-AGE-DAYS (either role) → DUES restriction via money.dues-age', async () => {
    const sender = await user();
    const traveler = await user();
    const young = await user();
    const items = [
      (await senderDues(sender, 1_000)).duesItemId,
      (await travelerDues(traveler, 1_000)).duesItemId,
      (await senderDues(young, 1_000)).duesItemId,
    ];
    await run(); // the charges' own events: small and new, nothing
    for (const p of [sender, traveler, young]) expect((await status(p))?.status).toBe('ACTIVE');
    await ageItem(items[0] as string, 31);
    await ageItem(items[1] as string, 31);
    await ageItem(items[2] as string, 29);

    const emitted = await worker.app.get(DuesAgeJob).emitDrift();
    expect(emitted).toEqual(expect.arrayContaining([sender, traveler]));
    expect(emitted).not.toContain(young);
    await run();
    for (const p of [sender, traveler]) {
      expect(await status(p)).toEqual({ status: 'RESTRICTED', open_reasons: ['DUES'] });
    }
    expect((await status(young))?.status).toBe('ACTIVE');
    // Rule and restriction agree now: the next run emits nothing for them.
    const again = await worker.app.get(DuesAgeJob).emitDrift();
    expect(again).not.toContain(sender);
    expect(again).not.toContain(traveler);
  });

  it('T-DPO-03: written-off traveler recovery dues that are still unpaid keep the DUES restriction open (a write-off is not a payment)', async () => {
    const t = await user();
    const recovery = await travelerDues(t, 100_000, 'COMPENSATION_RECOVERY');
    await run();
    expect(await status(t)).toEqual({ status: 'RESTRICTED', open_reasons: ['DUES'] });

    // A write-off candidate: the DUES restriction began CFG-WRITEOFF-AFTER-DAYS (90) ago.
    await owner.query(
      `UPDATE app.idn_restriction SET opened_at = $2 WHERE user_id = $1 AND reason = 'DUES'`,
      [t, at(-91 * DAY)],
    );
    const staff = async (): Promise<Actor> => ({
      type: 'STAFF',
      id: await rows.staff(owner),
      roles: ['FINANCE'],
    });
    const [proposer, approver] = [await staff(), await staff()];
    const { approvalId } = await worker.app.get(MoneyDues).proposeWriteOff({
      duesItemIds: [recovery.duesItemId],
      reason: 'UNRECOVERABLE',
      staff: proposer,
    });
    await worker.app.get(Approvals).approve(approvalId, approver);
    const written = await owner.query<{ written_off_at: Date | null }>(
      `SELECT written_off_at FROM app.ldg_dues_item WHERE id = $1`,
      [recovery.duesItemId],
    );
    expect(written.rows[0]?.written_off_at).not.toBeNull();
    expect(await events('money.dues.changed', t)).toHaveLength(1); // the charge's only

    // Any later evaluation (here a dues change of the person) still counts the written-off dues.
    await db().tx(() =>
      worker.app.get(Outbox).emit({
        name: 'money.dues.changed',
        aggregateType: 'idn_user',
        aggregateId: t,
        payload: { personId: t },
      }),
    );
    await run();
    expect(await status(t)).toEqual({ status: 'RESTRICTED', open_reasons: ['DUES'] });
    expect(await duesRows(t)).toEqual([{ lifted_at: null, lifted_by_actor_type: null }]);
    expect(actions()).toEqual(['RESTRICT', 'NOOP']);
  });

  it('T-DPO-04: a payment that leaves dues below CFG-DUES-BLOCK lifts the restriction (SYSTEM, access.user.reinstated); a decided reversal lifts too', async () => {
    const p = await user();
    await senderDues(p, 120_000);
    await run();
    expect((await status(p))?.status).toBe('RESTRICTED');

    // The link is for 120,000; dues of 30,000 more arrive before it is paid, so 30,000 stay owed (< block).
    const { view } = await worker.app.get(DuesLinks).request(p);
    await senderDues(p, 30_000);
    await run();
    const res = await fetch(view.url, { method: 'POST' });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    expect(await worker.app.get(ProviderTruth).applyLinkStatus(view.linkId)).toMatchObject({
      result: 'PAID',
    });
    await run();
    expect(await status(p)).toEqual({ status: 'ACTIVE', open_reasons: [] });
    expect(await duesRows(p)).toEqual([
      { lifted_at: expect.any(Date) as Date, lifted_by_actor_type: 'SYSTEM' },
    ]);
    expect(await events('access.user.reinstated', p)).toEqual([
      expect.objectContaining({ userId: p, status: 'ACTIVE' }),
    ]);
    expect(actions()).toEqual(['RESTRICT', 'NOOP', 'LIFT']);

    // Reversal: P7-09 posts E23R/E25R; until then the decision is seeded on the item and the posting's event emitted.
    const q = await user();
    const big = await senderDues(q, 150_000);
    await run();
    expect((await status(q))?.status).toBe('RESTRICTED');
    await db().tx(async () => {
      await owner.query(`UPDATE app.ldg_dues_item SET reversal_decided_at = $2 WHERE id = $1`, [
        big.duesItemId,
        clock.now(),
      ]);
      await worker.app.get(Outbox).emit({
        name: 'money.dues.changed',
        aggregateType: 'idn_user',
        aggregateId: q,
        payload: { personId: q },
      });
    });
    await run();
    expect(await status(q)).toEqual({ status: 'ACTIVE', open_reasons: [] });
  });

  it('T-DPO-05: access.liftRestriction(…, DUES, STAFF) → RESTRICTION_NOT_LIFTABLE; the restriction stays open', async () => {
    const p = await user();
    await senderDues(p, 100_000);
    await run();
    const staff: Actor = { type: 'STAFF', id: await rows.staff(owner), roles: ['SENIOR_ADMIN'] };
    const err = await db()
      .tx(() => accounts().liftRestriction(p, 'DUES', staff))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe('RESTRICTION_NOT_LIFTABLE');
    expect(await status(p)).toEqual({ status: 'RESTRICTED', open_reasons: ['DUES'] });
  });

  it('T-DPO-06: duplicate and redelivered money.dues.changed → one restriction row, one access event; two runs at once for one person agree; a rolled-back posting emits nothing', async () => {
    const p = await user();
    await senderDues(p, 50_000);
    await senderDues(p, 50_000); // two events, both see 100,000 when they run
    await run();
    expect(await duesRows(p)).toHaveLength(1);
    expect(await events('access.user.restricted', p)).toHaveLength(1);
    expect(actions()).toEqual(['RESTRICT', 'NOOP']);

    // Redelivery of the same event (the relay sends it again): plt_processed_event skips it.
    await owner.query(
      `UPDATE app.plt_outbox SET relayed_at = NULL
        WHERE event_name = 'money.dues.changed' AND aggregate_id = $1`,
      [p],
    );
    await run();
    expect(await duesRows(p)).toHaveLength(1);
    expect(actions()).toEqual(['RESTRICT', 'NOOP']);

    // Two runs at once for one person (the advisory lock serialises them): one opens, the other is a no-op …
    const c = await user();
    await senderDues(c, 100_000);
    const policy = worker.app.get(DuesPolicy);
    const results = await Promise.all([policy.apply(c), policy.apply(c)]);
    expect(results.map((r) => r.action).sort()).toEqual(['NOOP', 'RESTRICT']);
    expect(await duesRows(c)).toHaveLength(1);
    expect(await events('access.user.restricted', c)).toHaveLength(1);
    // … and a payment racing with a run: whatever the order, the final state follows the committed dues.
    const { view } = await worker.app.get(DuesLinks).request(c);
    const res = await fetch(view.url, { method: 'POST' });
    await res.arrayBuffer();
    await Promise.all([
      policy.apply(c),
      worker.app.get(ProviderTruth).applyLinkStatus(view.linkId),
    ]);
    await run(); // the payment's own money.dues.changed
    expect(await status(c)).toEqual({ status: 'ACTIVE', open_reasons: [] });

    // A posting rolled back: no money.dues.changed, no restriction.
    const r = await user();
    await db()
      .tx(async () => {
        await seedSenderDues(db(), ledger(), { senderId: r, feePaise: 200_000 });
        throw new Error('rolled back');
      })
      .catch(() => undefined);
    expect(await events('money.dues.changed', r)).toEqual([]);
    await run();
    expect(await duesRows(r)).toEqual([]);
    expect((await status(r))?.status).toBe('ACTIVE');
  });

  it('T-DPO-07: DUES restriction withdraws the trip (P4 cascade); the lift on payment → access.user.reinstated → the P4 resume publishes it again', async () => {
    const t = await user();
    const [a, b] = [await rows.city(owner), await rows.city(owner)];
    const first = at(2 * DAY);
    const tripId = await rows.trip(owner, t, {
      mode: 'BUS',
      status: 'PUBLISHED',
      travel_date: first.toISOString().slice(0, 10),
      first_departure_at: first,
      last_arrival_at: at(2 * DAY + 4 * HOUR),
      cash_enabled: false,
      published_at: at(-HOUR),
    });
    for (const [seq, city] of [a, b].entries()) {
      const place = await rows.place(owner, city, {
        type: 'BUS_STAND',
        name: `Stand ${String(seq)} ${randomUUID().slice(0, 4)}`,
        is_public: true,
      });
      await rows.stop(owner, tripId, place, {
        seq,
        sched_arrival: seq === 0 ? null : at(2 * DAY + 4 * HOUR),
        sched_departure: seq === 0 ? first : null,
        halt_minutes: 10,
        cum_distance_m: seq === 0 ? 0 : 190_000,
        distance_source: seq === 0 ? 'SCHEDULE' : 'ROUTING',
      });
    }
    await insertRow(owner, 'rte_trip_weight', {
      trip_id: tripId,
      weight_cap_g: 15_000,
      weight_used_g: 0,
    });
    for (const size of ['S', 'M', 'L'] as const) {
      await insertRow(owner, 'rte_trip_capacity', {
        trip_id: tripId,
        size_class: size,
        slots_total: size === 'L' ? 0 : 2,
        slots_used: 0,
      });
    }
    const tripStatus = async () =>
      (
        await owner.query<{ status: string }>(`SELECT status FROM app.rte_trip WHERE id = $1`, [
          tripId,
        ])
      ).rows[0]?.status;
    const causes = async () =>
      (
        await owner.query<{ cause: string }>(
          `SELECT cause FROM app.rte_state_event WHERE aggregate_id = $1 ORDER BY created_at, id`,
          [tripId],
        )
      ).rows.map((r) => r.cause);

    await travelerDues(t, 100_000);
    await run(); // policy → restricted → cascade
    expect(await tripStatus()).toBe('WITHDRAWN');

    expect(await payLink(t)).toMatchObject({ result: 'PAID' });
    await run(); // policy → lifted → reinstated → resume
    expect(await status(t)).toEqual({ status: 'ACTIVE', open_reasons: [] });
    expect(await tripStatus()).toBe('PUBLISHED');
    expect(await causes()).toEqual(['WITHDRAWN:DUES', 'RESTORED']);
    // A redundant evaluation (no open row) changes nothing.
    expect(await worker.app.get(DuesPolicy).apply(t)).toEqual({ ruleMet: false, action: 'NOOP' });
    expect(await db().tx(() => accounts().liftRestriction(t, 'DUES', SYSTEM))).toBe(false);
  });
});
