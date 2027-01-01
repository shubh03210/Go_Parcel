// Money properties and the P5 exit (Plan P5-11; money spec §22): T-LDG-10 (random sequences of checkouts, captures on
// time / late / duplicate, failures, expiries, refunds that succeed / time out / fail, dues charges, link payments
// under / exact / over, write-offs and revivals; after every step every journal balances, party balance = Σ postings,
// contingent funded ≤ proportional paid (balance proof), no payable item below zero; at the end of each sequence every
// booking whose attempts and refunds are final holds nothing in `customer_funds_held` and `provider_escrow` beyond
// what it keeps by design), T-PAY-40 (the P5 exit on the `fake` adapter: a payment confirms a booking, a late capture
// is refunded automatically, the balance proof passes after T-LDG-10, dues seeded above `CFG-DUES-BLOCK` through the
// posting API restrict and paying them lifts) and T-NTF-MON-01 (each money spec §18 template for its event, person and
// deep link). The vendor-sandbox exit (T-E2E-MON-05) waits for the vendor adapter (OP-1) and staging.
//
// Everything runs in the worker's modules (worker_rw) on a test clock; the `fake` adapter talks to the payment fake of
// apps/fake-providers (refunds stay pending until settled; webhooks are not delivered, provider truth is applied as
// the webhook handler, the sweepers and the poll do). The random sequences use a seeded generator (mulberry32), so a
// failing seed and step replay exactly; the failure message names both.
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import {
  type Actor,
  type EventName,
  type EventPayload,
  LEGAL_DOCUMENTS,
  SHORT_CODE_ALPHABET,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import {
  BookingPayments,
  PaymentDueSweeper,
} from '../../src/modules/marketplace/booking/application/payments.js';
import { MoneyDues, MoneyLedger } from '../../src/modules/money/contracts/index.js';
import { DuesLinks } from '../../src/modules/money/dues/application/dues-links.js';
import { BalanceProof } from '../../src/modules/money/ledger/application/balance-proof.js';
import { PollPendingSweeper } from '../../src/modules/money/payments/application/poll-pending.js';
import { ProviderTruth } from '../../src/modules/money/payments/application/provider-truth.js';
import { ResolveUnknownSweeper } from '../../src/modules/money/payments/application/resolve-unknown.js';
import { Approvals } from '../../src/platform/approvals/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { Db } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { Sweep } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { seedSenderDues, seedTravelerDues } from '../support/money';
import { fakePaymentAdapter, type PaymentsFake, startPaymentsFake } from '../support/payments';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const PRICE = 14_900;
const SEEDS = [0x5eed_0001, 0x5eed_0002, 0x5eed_0003, 0x5eed_0004];
const STEPS = 50;
const OP_WEIGHTS: readonly (readonly [string, number])[] = [
  ['book', 2],
  ['flow', 5],
  ['linkRace', 2],
  ['checkout', 5],
  ['captureOnTime', 3],
  ['captureLate', 2],
  ['duplicateCapture', 1],
  ['fail', 3],
  ['expire', 2],
  ['refundTrouble', 2],
  ['settleRefund', 3],
  ['sweepRefunds', 2],
  ['senderDues', 2],
  ['travelerDues', 2],
  ['openLink', 3],
  ['payLink', 3],
  ['writeOffSender', 1],
  ['writeOffTraveler', 1],
  ['revive', 1],
  ['writeOffFlow', 2],
];
const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

/** mulberry32: a small seeded generator, so a failing sequence replays exactly. */
function generator(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    int: (min: number, max: number): number => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(list: readonly T[]): T | undefined =>
      list.length === 0 ? undefined : list[Math.floor(next() * list.length)],
    chance: (p: number): boolean => next() < p,
  };
}

describe('money properties, the P5 exit and the money notifications (P5-11)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: PaymentsFake;
  let worker: TestWorker;
  let cityA: string;
  let cityB: string;
  let category: string;
  const clock = new TestClock('2026-12-31T06:00:00.000Z');
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  const db = () => worker.app.get(Db);
  const truth = () => worker.app.get(ProviderTruth);
  const drain = () => worker.drain(['money', 'marketplace', 'access', 'comms']);
  const sweep = async (): Promise<void> => {
    clock.advance(3 * MINUTE); // past the leases of the previous run
    await worker.app.get(Sweep).run(worker.app.get(PaymentDueSweeper));
    await drain();
  };
  const resolveRefunds = async (minutes = 3): Promise<void> => {
    clock.advance(minutes * MINUTE);
    await worker.app.get(Sweep).run(worker.app.get(ResolveUnknownSweeper));
    await worker.app.get(Sweep).run(worker.app.get(PollPendingSweeper));
    await drain();
  };
  const clearQueuedAnswers = async (): Promise<void> => {
    const res = await fetch(`${fake.origin}/__payments/next-responses`, { method: 'DELETE' });
    await res.arrayBuffer();
  };

  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> =>
    (await owner.query(sql, params)).rows[0] as T;
  const all = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) =>
    (await owner.query<T>(sql, params)).rows;

  // --- fixtures ----------------------------------------------------------------------------------------------
  /**
   * An online booking ACCEPTED_AWAITING_PAYMENT due in 15 minutes (rows as accept leaves them). A new traveler by
   * default: one traveler's trips may not overlap (rte_trip_no_overlap_excl).
   */
  const booking = async (senderId: string, travelerId?: string): Promise<string> => {
    const travelerOf = travelerId ?? (await rows.user(owner));
    const departs = at(12 * 60 * MINUTE);
    const tripId = await rows.trip(owner, travelerOf, {
      status: 'PUBLISHED',
      travel_date: departs.toISOString().slice(0, 10),
      first_departure_at: departs,
      last_arrival_at: at(16 * 60 * MINUTE),
      published_at: at(-60 * MINUTE),
    });
    const pickup = await rows.stop(owner, tripId, await rows.place(owner, cityA), {
      seq: 0,
      sched_departure: departs,
    });
    const delivery = await rows.stop(owner, tripId, await rows.place(owner, cityB), {
      seq: 1,
      sched_arrival: at(16 * 60 * MINUTE),
    });
    await insertRow(owner, 'rte_trip_weight', {
      trip_id: tripId,
      weight_cap_g: 10_000,
      weight_used_g: 500,
    });
    await insertRow(owner, 'rte_trip_capacity', {
      trip_id: tripId,
      size_class: 'S',
      slots_total: 3,
      slots_used: 1,
    });
    const shipmentId = await rows.shipment(owner, senderId, {
      ...publishedShipment(cityA, cityB, category),
      // Sent to oneself: the P6-02 recipient link goes to the sender's own number (custody OP-14), no recipient data.
      recipient_is_sender: true,
      recipient_name_enc: null,
      recipient_phone_enc: null,
      recipient_phone_hmac: null,
      status: 'LOCKED',
      window_start: at(0),
      window_end: at(3 * DAY),
      expires_at: at(3 * DAY),
    });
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
      price_paise: PRICE,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      payment_method: 'ONLINE',
      config_version: 'PRICE_TABLE@1;CFG-DISTANCE-BANDS@1',
      valid_until: at(60 * MINUTE),
    });
    return insertRow(owner, 'bkg_booking', {
      id: randomUUID(),
      updated_at: clock.now(),
      short_code: shortCode(),
      shipment_id: shipmentId,
      trip_id: tripId,
      sender_id: senderId,
      traveler_id: travelerOf,
      initiator: 'SENDER',
      pickup_stop_id: pickup,
      delivery_stop_id: delivery,
      quote_id: quoteId,
      price_paise: PRICE,
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({ commissionBp: 1500, gstBp: 1800 }),
      payment_method: 'ONLINE',
      status: 'ACCEPTED_AWAITING_PAYMENT',
      accepted_at: clock.now(),
      payment_due_at: at(15 * MINUTE),
    });
  };

  /** Checkout as `POST /bookings/{id}/payments` runs it; `DomainError`s (window closed, …) are outcomes. */
  const checkout = async (senderId: string, bookingId: string): Promise<string | null> => {
    try {
      const { view } = await worker.app.get(BookingPayments).start(senderId, bookingId);
      return view.attemptId;
    } catch (error) {
      if (error instanceof DomainError) return null;
      throw error;
    }
  };
  /** The provider captures the attempt's order at `capturedAt`; provider truth applied; handlers run. */
  const capture = async (attemptId: string, capturedAt: Date): Promise<void> => {
    await fake.simulate({
      orderRef: `order:${attemptId}`,
      outcome: 'CAPTURE',
      capturedAt: capturedAt.toISOString(),
    });
    await truth().applyAttemptStatus(attemptId);
    await drain();
  };

  const staff = async (roles: Actor['roles']): Promise<Actor> => ({
    type: 'STAFF',
    id: await rows.staff(owner),
    roles: roles ?? [],
  });
  /** A traveler's write-off candidate rule (money spec §10.7): a `DUES` restriction open ≥ 90 days. */
  const restrictForDues = async (userId: string, daysAgo: number): Promise<void> => {
    await owner.query(
      `UPDATE app.idn_restriction SET lifted_at = $2, lifted_by_actor_type = 'SYSTEM'
        WHERE user_id = $1 AND reason = 'DUES' AND lifted_at IS NULL`,
      [userId, clock.now()],
    );
    await insertRow(owner, 'idn_restriction', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: userId,
      reason: 'DUES',
      opened_at: at(-daysAgo * DAY),
      opened_by_actor_type: 'SYSTEM',
    });
  };
  const writeOff = async (itemIds: string[]): Promise<boolean> => {
    try {
      const { approvalId } = await worker.app.get(MoneyDues).proposeWriteOff({
        duesItemIds: itemIds,
        reason: 'UNRECOVERABLE',
        staff: await staff(['FINANCE']),
      });
      await worker.app.get(Approvals).approve(approvalId, await staff(['FINANCE']));
      await drain();
      return true;
    } catch (error) {
      if (error instanceof DomainError) return false;
      throw error;
    }
  };
  const payLinkPage = async (url: string): Promise<void> => {
    const res = await fetch(url, { method: 'POST' });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
  };

  // --- invariants ----------------------------------------------------------------------------------------------
  /** The step invariants of T-LDG-10; returns the broken ones (empty = all hold). */
  const brokenInvariants = async (): Promise<string[]> => {
    const broken: string[] = [];
    const unbalanced = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM (SELECT journal_entry_id FROM app.ldg_posting GROUP BY 1
          HAVING sum(amount_paise) <> 0 OR count(*) < 2) j`,
    );
    if (unbalanced.n > 0) broken.push(`unbalanced journals: ${String(unbalanced.n)}`);
    const balances = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.ldg_party_balance b
         LEFT JOIN (SELECT account_id, sum(amount_paise) AS s FROM app.ldg_posting GROUP BY 1) p
           ON p.account_id = b.account_id
        WHERE b.balance_paise <> coalesce(p.s, 0)`,
    );
    if (balances.n > 0) broken.push(`party balance ≠ Σ postings: ${String(balances.n)}`);
    const missing = await one<{ n: number }>(
      `SELECT count(DISTINCT a.id)::int AS n FROM app.ldg_account a
         JOIN app.ldg_posting p ON p.account_id = a.id
        WHERE a.party_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM app.ldg_party_balance b WHERE b.account_id = a.id)`,
    );
    if (missing.n > 0) broken.push(`party accounts without a balance row: ${String(missing.n)}`);
    const negative = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.pay_payable_item WHERE amount_paise < 0`,
    );
    if (negative.n > 0) broken.push(`payable items below zero: ${String(negative.n)}`);
    const overFunded = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.ldg_contingent_credit c
         JOIN app.ldg_dues_item d ON d.id = c.dues_item_id
        WHERE c.funded_amount_paise > c.amount_paise
           OR c.funded_amount_paise > CASE WHEN d.paid_amount_paise = d.amount_paise THEN c.amount_paise
                ELSE (c.amount_paise::bigint * d.paid_amount_paise) / d.amount_paise END`,
    );
    if (overFunded.n > 0)
      broken.push(`contingent funded > proportional paid: ${String(overFunded.n)}`);
    const proof = await worker.app.get(BalanceProof).prove();
    for (const failure of proof)
      broken.push(`balance proof ${failure.check}: ${String(failure.count)}`);
    return broken;
  };

  /** Sub-ledger sums of one booking (postings, debit +). */
  const bookingLedger = async (bookingId: string) => {
    const found = await all<{ code: string; s: string }>(
      `SELECT a.code, sum(p.amount_paise)::text AS s FROM app.ldg_account a
         JOIN app.ldg_posting p ON p.account_id = a.id
        WHERE a.booking_id = $1 AND a.code IN ('customer_funds_held', 'provider_escrow') GROUP BY a.code`,
      [bookingId],
    );
    const sum = (code: string) => Number(found.find((r) => r.code === code)?.s ?? 0);
    return { held: sum('customer_funds_held'), escrow: sum('provider_escrow') };
  };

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
      metricLines: [],
      payments: fakePaymentAdapter(fake.baseUrl, { timeoutMs: 2_000 }),
    });
    [cityA, cityB] = [await rows.city(owner), await rows.city(owner)];
    category = await rows.category(owner);
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  it('T-LDG-10: random sequences of checkouts, captures (on time, late, duplicate), failures, expiries, refunds (success, timeout, failure), dues charges, link payments (under, exact, over), write-offs and revivals → every journal balances, party balance = Σ postings, contingent funded ≤ proportional paid, no payable item < 0 after every step; final bookings hold nothing beyond their one kept capture', async () => {
    const seen = new Set<string>();
    for (const seed of SEEDS) {
      const rnd = generator(seed);
      await fake.reset();
      // Refunds stay pending at the provider until the sequence settles them (settleMovement).
      await fake.configure({
        now: clock.now().toISOString(),
        webhookUrl: null,
        settleDelayMs: 600_000, // never on its own within a run; only settleMovement settles (no timing-dependent paths)
      });
      const senders = [await rows.user(owner), await rows.user(owner)];
      // Dues persons are not booking parties: a DUES restriction would start the P4 cascade, which is not under test.
      const duesSenders = [await rows.user(owner)];
      const duesTravelers = [await rows.user(owner)];
      const bookings: { id: string; senderId: string }[] = [];
      const links: { linkId: string; url: string; paid: boolean }[] = [];

      const attemptsWhere = (statuses: readonly string[]) =>
        all<{ id: string; booking_id: string; payment_due_at: Date }>(
          `SELECT a.id::text, a.booking_id::text, b.payment_due_at FROM app.pay_payment_attempt a
             JOIN app.bkg_booking b ON b.id = a.booking_id
            WHERE a.booking_id = ANY($1::uuid[]) AND a.status = ANY($2::text[])
              AND a.provider_order_id IS NOT NULL
            ORDER BY array_position($1::uuid[], a.booking_id), a.created_at, a.status`,
          [bookings.map((b) => b.id), statuses],
        );
      const awaiting = async () =>
        (
          await all<{ id: string }>(
            `SELECT id::text FROM app.bkg_booking WHERE id = ANY($1::uuid[])
                AND status = 'ACCEPTED_AWAITING_PAYMENT' ORDER BY array_position($1::uuid[], id)`,
            [bookings.map((b) => b.id)],
          )
        ).map((r) => r.id);
      // Ordered by creation and the sequence's own booking order (uuid order is random, the seed must replay).
      const openRefunds = () =>
        all<{ id: string; ref: string; status: string }>(
          `SELECT id::text, ref, status FROM app.pay_refund
            WHERE status IN ('SUBMITTED', 'UNKNOWN')
            ORDER BY created_at, array_position($1::uuid[], booking_id) NULLS FIRST, kind, reason, amount_paise`,
          [bookings.map((b) => b.id)],
        );
      const duesItems = (filter: string) =>
        all<{ id: string; person_id: string }>(
          `SELECT id::text, person_id::text FROM app.ldg_dues_item
            WHERE person_id = ANY($1::uuid[]) AND ${filter} ORDER BY created_at, role, amount_paise`,
          [[...duesSenders, ...duesTravelers]],
        );

      const ops: Record<string, () => Promise<void>> = {
        book: async () => {
          const senderId = rnd.pick(senders) as string;
          bookings.push({ id: await booking(senderId), senderId });
        },
        flow: async () => {
          // One booking through a random path; the attempts it leaves behind meet the other operations later.
          const senderId = rnd.pick(senders) as string;
          const id = await booking(senderId);
          bookings.push({ id, senderId });
          if (rnd.chance(0.3)) await (ops['refundTrouble'] as () => Promise<void>)();
          const first = await checkout(senderId, id);
          if (first === null) return;
          const due = (
            await one<{ payment_due_at: Date }>(
              `SELECT payment_due_at FROM app.bkg_booking WHERE id = $1`,
              [id],
            )
          ).payment_due_at;
          const expireNow = async () => {
            await owner.query(
              `UPDATE app.bkg_booking SET payment_due_at = LEAST(payment_due_at, $2) WHERE id = $1`,
              [id, at(-MINUTE)],
            );
            await sweep();
          };
          switch (rnd.int(0, 5)) {
            case 0: // on time
              await capture(first, clock.now());
              break;
            case 1: // after the deadline (PD-31)
              await capture(first, new Date(due.getTime() + MINUTE));
              break;
            case 2: {
              // declined, paid with a second attempt, then the first succeeds late (FAILED → SUCCEEDED, duplicate)
              await fake.simulate({ orderRef: `order:${first}`, outcome: 'FAIL' });
              await truth().applyAttemptStatus(first);
              const second = await checkout(senderId, id);
              if (second !== null) await capture(second, clock.now());
              await capture(first, clock.now());
              break;
            }
            case 3: // expired, then captured (EXPIRED → SUCCEEDED)
              await expireNow();
              await capture(first, clock.now());
              break;
            case 4:
              await expireNow();
              break;
            default: // left pending
          }
        },
        linkRace: async () => {
          // A link, more dues, a second link (the first cancelled); both paid in random order: one pays under or
          // exactly, the other over (DUES_OVERPAYMENT refund).
          const person = rnd.pick([...duesSenders, ...duesTravelers]) as string;
          const charge = () =>
            duesSenders.includes(person)
              ? seedSenderDues(db(), worker.app.get(MoneyLedger), {
                  senderId: person,
                  feePaise: rnd.int(5, 30) * 100,
                  bookingId: randomUUID(),
                })
              : seedTravelerDues(db(), worker.app.get(MoneyLedger), {
                  travelerId: person,
                  amountPaise: rnd.int(5, 30) * 100,
                });
          clock.advance(1_000);
          await charge();
          const { view: l1 } = await worker.app.get(DuesLinks).request(person);
          clock.advance(1_000);
          await charge();
          await drain();
          const { view: l2 } = await worker.app.get(DuesLinks).request(person);
          await drain();
          for (const l of rnd.chance(0.5) ? [l1, l2] : [l2, l1]) {
            const known = links.find((x) => x.linkId === l.linkId);
            if (known?.paid === true) continue;
            if (known === undefined) links.push({ linkId: l.linkId, url: l.url, paid: true });
            else known.paid = true;
            await payLinkPage(l.url);
            await truth().applyLinkStatus(l.linkId);
            await drain();
          }
        },
        checkout: async () => {
          const id = rnd.pick(await awaiting());
          const b = bookings.find((x) => x.id === id);
          if (b !== undefined) await checkout(b.senderId, b.id);
        },
        captureOnTime: async () => {
          const a = rnd.pick(await attemptsWhere(['PENDING', 'FAILED', 'EXPIRED']));
          if (a !== undefined) await capture(a.id, clock.now());
        },
        captureLate: async () => {
          const a = rnd.pick(await attemptsWhere(['PENDING', 'FAILED', 'EXPIRED']));
          if (a !== undefined) await capture(a.id, new Date(a.payment_due_at.getTime() + MINUTE));
        },
        duplicateCapture: async () => {
          const a = rnd.pick(await attemptsWhere(['SUCCEEDED']));
          if (a === undefined) return;
          await truth().applyAttemptStatus(a.id);
          // The capture event redelivered (at-least-once): the handler must stay a no-op.
          const event = await one<{ payload: EventPayload<'money.attempt.captured'> } | undefined>(
            `SELECT payload FROM app.plt_outbox WHERE event_name = 'money.attempt.captured' AND aggregate_id = $1`,
            [a.id],
          );
          if (event !== undefined) {
            await db().tx(() =>
              worker.app.get(Outbox).emit({
                name: 'money.attempt.captured',
                aggregateType: 'pay_payment_attempt',
                aggregateId: a.id,
                payload: event.payload,
              }),
            );
          }
          await drain();
        },
        fail: async () => {
          const a = rnd.pick(await attemptsWhere(['PENDING']));
          if (a === undefined) return;
          await fake.simulate({ orderRef: `order:${a.id}`, outcome: 'FAIL' });
          await truth().applyAttemptStatus(a.id);
          await drain();
        },
        expire: async () => {
          const id = rnd.pick(await awaiting());
          if (id === undefined) return;
          await owner.query(
            `UPDATE app.bkg_booking SET payment_due_at = LEAST(payment_due_at, $2) WHERE id = $1`,
            [id, at(-MINUTE)],
          );
          await sweep();
        },
        refundTrouble: async () => {
          // The next refund call times out (the provider still takes it) or fails.
          await fake.queue(
            rnd.chance(0.5)
              ? [
                  { op: 'refund', outcome: 'TIMEOUT', delayMs: 10 },
                  { op: 'fetchRefund', outcome: '5XX' },
                ]
              : [{ op: 'refund', outcome: 'FAILED', code: 'BANK_DOWN' }],
          );
        },
        settleRefund: async () => {
          const r = rnd.pick(await openRefunds());
          if (r === undefined) return;
          try {
            await fake.settleMovement({
              kind: 'refund',
              ref: r.ref,
              outcome: rnd.chance(0.75) ? 'PROCESSED' : 'FAILED',
            });
          } catch {
            return; // nothing at the provider under this ref yet (resolve-unknown resubmits it)
          }
          await truth().applyRefundStatus(r.id, r.ref);
          await drain();
        },
        sweepRefunds: () => resolveRefunds(rnd.chance(0.5) ? 3 : 11),
        senderDues: async () => {
          clock.advance(1_000);
          const fee = rnd.int(5, 60) * 100;
          const share = rnd.chance(0.6) ? rnd.int(1, fee / 100 - 1) * 100 : 0;
          await seedSenderDues(db(), worker.app.get(MoneyLedger), {
            senderId: rnd.pick(duesSenders) as string,
            feePaise: fee,
            ...(share > 0
              ? { traveler: { id: rnd.pick(duesTravelers) as string, sharePaise: share } }
              : {}),
            bookingId: randomUUID(),
          });
          await drain();
        },
        travelerDues: async () => {
          clock.advance(1_000);
          await seedTravelerDues(db(), worker.app.get(MoneyLedger), {
            travelerId: rnd.pick(duesTravelers) as string,
            amountPaise: rnd.int(3, 40) * 100,
            source: rnd.chance(0.5) ? 'COMPENSATION_RECOVERY' : 'CASH_COMMISSION',
          });
          await drain();
        },
        openLink: async () => {
          const owing = await duesItems('paid_amount_paise < amount_paise');
          const person = rnd.pick([...new Set(owing.map((i) => i.person_id))]);
          if (person === undefined) return;
          const { view } = await worker.app.get(DuesLinks).request(person);
          if (!links.some((l) => l.linkId === view.linkId)) {
            links.push({ linkId: view.linkId, url: view.url, paid: false });
          }
          await drain();
        },
        payLink: async () => {
          // An open link pays exactly; a replaced one pays under (dues grew) or over (dues cleared meanwhile).
          const l = rnd.pick(links.filter((x) => !x.paid));
          if (l === undefined) return;
          l.paid = true;
          await payLinkPage(l.url);
          await truth().applyLinkStatus(l.linkId);
          await drain();
        },
        writeOffSender: async () => {
          const i = rnd.pick(
            await duesItems(
              `role = 'SENDER' AND written_off_at IS NULL AND paid_amount_paise < amount_paise`,
            ),
          );
          if (i === undefined) return;
          await owner.query(`UPDATE app.ldg_dues_item SET created_at = $2 WHERE id = $1`, [
            i.id,
            at(-181 * DAY),
          ]);
          await writeOff([i.id]);
        },
        revive: async () => {
          // Written-off dues paid by link (E27; lapsed credits revived for sender dues, s = 0 for traveler dues).
          const i = rnd.pick(
            await duesItems('written_off_at IS NOT NULL AND paid_amount_paise < amount_paise'),
          );
          if (i === undefined) return;
          const { view } = await worker.app.get(DuesLinks).request(i.person_id);
          const known = links.find((l) => l.linkId === view.linkId);
          if (known?.paid === true) return;
          if (known === undefined) links.push({ linkId: view.linkId, url: view.url, paid: true });
          else known.paid = true;
          await payLinkPage(view.url);
          await truth().applyLinkStatus(view.linkId);
          await drain();
        },
        writeOffFlow: async () => {
          // New dues written off (E26 lapsing the traveler share, or E21), then often paid by link anyway (E27).
          clock.advance(1_000);
          let itemId: string;
          let person: string;
          if (rnd.chance(0.5)) {
            person = duesSenders[0] as string;
            const fee = rnd.int(5, 30) * 100;
            ({ duesItemId: itemId } = await seedSenderDues(db(), worker.app.get(MoneyLedger), {
              senderId: person,
              feePaise: fee,
              traveler: { id: duesTravelers[0] as string, sharePaise: fee / 2 },
              bookingId: randomUUID(),
            }));
            await owner.query(`UPDATE app.ldg_dues_item SET created_at = $2 WHERE id = $1`, [
              itemId,
              at(-181 * DAY),
            ]);
          } else {
            person = duesTravelers[0] as string;
            ({ duesItemId: itemId } = await seedTravelerDues(db(), worker.app.get(MoneyLedger), {
              travelerId: person,
              amountPaise: rnd.int(5, 30) * 100,
              source: 'COMPENSATION_RECOVERY',
            }));
            await restrictForDues(person, 91);
          }
          await drain();
          if (!(await writeOff([itemId])) || rnd.chance(0.4)) return;
          const { view } = await worker.app.get(DuesLinks).request(person);
          const known = links.find((l) => l.linkId === view.linkId);
          if (known?.paid === true) return;
          if (known === undefined) links.push({ linkId: view.linkId, url: view.url, paid: true });
          else known.paid = true;
          await payLinkPage(view.url);
          await truth().applyLinkStatus(view.linkId);
          await drain();
        },
        writeOffTraveler: async () => {
          const i = rnd.pick(
            await duesItems(
              `role = 'TRAVELER' AND source = 'COMPENSATION_RECOVERY' AND written_off_at IS NULL
                 AND paid_amount_paise < amount_paise`,
            ),
          );
          if (i === undefined) return;
          await restrictForDues(i.person_id, 91);
          await writeOff([i.id]);
        },
      };
      const bag = OP_WEIGHTS.flatMap(([name, w]) => Array<string>(w).fill(name));

      for (let step = 0; step < STEPS; step++) {
        const name = rnd.pick(bag) as string;
        seen.add(name);
        clock.advance(rnd.int(0, 2) * MINUTE);
        await fake.configure({ now: clock.now().toISOString() });
        await (ops[name] as () => Promise<void>)();
        expect(
          await brokenInvariants(),
          `seed ${seed.toString(16)} step ${String(step)} (${name})`,
        ).toEqual([]);
      }

      // Finish the sequence: expire what still waits, then settle every refund (retries and UNKNOWN included).
      await clearQueuedAnswers();
      for (const id of await awaiting()) {
        await owner.query(
          `UPDATE app.bkg_booking SET payment_due_at = LEAST(payment_due_at, $2) WHERE id = $1`,
          [id, at(-20 * MINUTE)],
        );
      }
      await sweep();
      for (let round = 0; round < 12; round++) {
        await drain();
        for (const r of await openRefunds()) {
          try {
            await fake.settleMovement({ kind: 'refund', ref: r.ref, outcome: 'PROCESSED' });
          } catch {
            continue; // resubmitted by resolve-unknown first
          }
          await truth().applyRefundStatus(r.id, r.ref);
        }
        await resolveRefunds(11);
        const pending = await one<{ n: number }>(
          `SELECT count(*)::int AS n FROM app.pay_refund WHERE status IN ('REQUESTED', 'SUBMITTED', 'UNKNOWN')
              OR (status = 'FAILED' AND attempt_no < 3)`,
        );
        if (pending.n === 0) break;
      }
      expect(await brokenInvariants(), `seed ${seed.toString(16)} after settling`).toEqual([]);

      // Every booking is final now: no live attempt, every refund SUCCEEDED or FAILED on its last attempt.
      for (const b of bookings) {
        const state = await one<{ status: string; live: number; open: number; exhausted: string }>(
          `SELECT b.status,
                  (SELECT count(*)::int FROM app.pay_payment_attempt a
                    WHERE a.booking_id = b.id AND a.status IN ('CREATED', 'PENDING')) AS live,
                  (SELECT count(*)::int FROM app.pay_refund r
                    WHERE r.booking_id = b.id AND r.status NOT IN ('SUCCEEDED', 'FAILED')) AS open,
                  (SELECT coalesce(sum(r.amount_paise), 0)::text FROM app.pay_refund r
                    WHERE r.booking_id = b.id AND r.status = 'FAILED') AS exhausted
             FROM app.bkg_booking b WHERE b.id = $1`,
          [b.id],
        );
        const where = `seed ${seed.toString(16)} booking ${b.id} (${state.status})`;
        expect({ live: state.live, open: state.open }, where).toEqual({ live: 0, open: 0 });
        // Customer funds of a confirmed booking stay held until release (P7); every other capture went back
        // (E10/E11). A refund that failed on its last attempt leaves its amount in escrow for reconciliation.
        const kept = state.status === 'CONFIRMED' ? PRICE : 0;
        expect(await bookingLedger(b.id), where).toEqual({
          held: 0 - kept,
          escrow: kept + Number(state.exhausted),
        });
      }
    }
    // The sequences together exercised every operation and posted every rule they can reach.
    expect([...seen].sort()).toEqual(OP_WEIGHTS.map(([name]) => name).sort());
    // … and reached the paths the row names: late, after-expiry and duplicate captures refunded, late success after
    // FAILED and EXPIRED, refunds through UNKNOWN and FAILED (retried), a replaced link paid, a dues overpayment.
    const reached = (
      await all<{ fact: string }>(
        `SELECT DISTINCT 'refund:' || reason AS fact FROM app.pay_refund
         UNION SELECT DISTINCT aggregate_type || ':' || coalesce(from_status, '-') || '>' || to_status
           FROM app.pay_state_event
         UNION SELECT DISTINCT 'booking:' || status FROM app.bkg_booking`,
      )
    ).map((r) => r.fact);
    expect(reached).toEqual(
      expect.arrayContaining([
        'refund:LATE_CAPTURE',
        'refund:BOOKING_NOT_AWAITING_PAYMENT',
        'refund:DUPLICATE_CAPTURE',
        'refund:DUES_OVERPAYMENT',
        'pay_payment_attempt:FAILED>SUCCEEDED',
        'pay_payment_attempt:EXPIRED>SUCCEEDED',
        'pay_refund:SUBMITTED>UNKNOWN',
        'pay_refund:UNKNOWN>SUCCEEDED',
        'pay_refund:SUBMITTED>FAILED',
        'pay_refund:FAILED>SUBMITTED',
        'pay_dues_payment_link:CANCELLED>PAID',
        'booking:CONFIRMED',
        'booking:PAYMENT_EXPIRED',
      ]),
    );
    const posted = (
      await all<{ rule: string }>(`SELECT DISTINCT rule FROM app.ldg_journal_entry`)
    ).map((r) => r.rule);
    expect(posted).toEqual(
      expect.arrayContaining(['E1', 'E8', 'E10', 'E11', 'E14', 'E21', 'E23', 'E26', 'E27']),
    );
  }, 600_000);

  it('T-PAY-40: P5 exit on the fake adapter — a payment confirms a booking; a late capture is refunded automatically; the balance proof passes after T-LDG-10; dues seeded above CFG-DUES-BLOCK through the posting API restrict the account and paying them lifts it', async () => {
    await fake.reset();
    await fake.configure({
      now: clock.now().toISOString(),
      webhookUrl: null,
      settleDelayMs: 30_000,
    });
    const sender = await rows.user(owner);
    const bookingRow = (id: string) =>
      one<{ status: string; confirmed_attempt_id: string | null; payment_due_at: Date }>(
        `SELECT status, confirmed_attempt_id::text, payment_due_at FROM app.bkg_booking WHERE id = $1`,
        [id],
      );
    const rules = async (causeId: string) =>
      (
        await all<{ rule: string }>(
          `SELECT rule FROM app.ldg_journal_entry WHERE cause_id = $1 ORDER BY created_at, rule`,
          [causeId],
        )
      ).map((r) => r.rule);

    // 1. A payment on the fake checkout confirms the booking (E1).
    const paid = await booking(sender);
    const attemptId = (await checkout(sender, paid)) as string;
    expect(attemptId).toEqual(expect.any(String));
    await capture(attemptId, at(MINUTE));
    expect(await bookingRow(paid)).toMatchObject({
      status: 'CONFIRMED',
      confirmed_attempt_id: attemptId,
    });
    expect(await rules(attemptId)).toEqual(['E1']);
    expect(await bookingLedger(paid)).toEqual({ held: -PRICE, escrow: PRICE });

    // 2. A capture after the deadline is refunded automatically (E10, then E11 when the provider settles it).
    const late = await booking(sender);
    const lateAttempt = (await checkout(sender, late)) as string;
    const due = (await bookingRow(late)).payment_due_at;
    await capture(lateAttempt, new Date(due.getTime() + MINUTE));
    const [refund, ...more] = await all<{ id: string; ref: string; kind: string; reason: string }>(
      `SELECT id::text, ref, kind, reason FROM app.pay_refund WHERE booking_id = $1`,
      [late],
    );
    expect(more).toEqual([]);
    expect(refund).toMatchObject({ kind: 'AUTOMATIC', reason: 'LATE_CAPTURE' });
    await fake.settleMovement({ kind: 'refund', ref: refund?.ref ?? '', outcome: 'PROCESSED' });
    await truth().applyRefundStatus(refund?.id ?? '', refund?.ref);
    await drain();
    expect(
      await one<{ status: string }>(`SELECT status FROM app.pay_refund WHERE id = $1`, [
        refund?.id,
      ]),
    ).toEqual({ status: 'SUCCEEDED' });
    expect(await rules(refund?.id ?? '')).toEqual(['E10', 'E11']);
    await owner.query(`UPDATE app.bkg_booking SET payment_due_at = $2 WHERE id = $1`, [
      late,
      at(-MINUTE),
    ]);
    await sweep();
    expect((await bookingRow(late)).status).toBe('PAYMENT_EXPIRED');
    expect(await bookingLedger(late)).toEqual({ held: 0, escrow: 0 });

    // 3. The ledger proves after the random sequences of T-LDG-10 and these flows.
    expect(await brokenInvariants()).toEqual([]);

    // 4. Dues above CFG-DUES-BLOCK (seeded through MoneyLedger.postDuesCharge) restrict; paying them lifts.
    const block = await worker.app.get(Config).get('CFG-DUES-BLOCK');
    const debtor = await rows.user(owner);
    const status = (userId: string) =>
      one<{ status: string; open_reasons: string[] }>(
        `SELECT status, open_reasons FROM app.idn_v_user_status WHERE user_id = $1`,
        [userId],
      );
    await seedSenderDues(db(), worker.app.get(MoneyLedger), {
      senderId: debtor,
      feePaise: block + 100,
      bookingId: randomUUID(),
    });
    await drain();
    expect(await status(debtor)).toEqual({ status: 'RESTRICTED', open_reasons: ['DUES'] });
    const { view } = await worker.app.get(DuesLinks).request(debtor);
    expect(view.amountPaise).toBe(block + 100);
    await payLinkPage(view.url);
    expect(await truth().applyLinkStatus(view.linkId)).toMatchObject({ result: 'PAID' });
    await drain();
    expect(await status(debtor)).toEqual({ status: 'ACTIVE', open_reasons: [] });
    expect(await brokenInvariants()).toEqual([]);
  }, 120_000);

  it('T-NTF-MON-01: each money spec §18 template is created for its event, for the right person, with the App Flow §10 deep link (in-app always, WhatsApp when opted in); en templates seeded for both channels', async () => {
    const person = async (whatsappOptIn: boolean): Promise<string> => {
      const id = await rows.user(owner);
      await owner.query(
        `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name, last_name_initial, whatsapp_opt_in,
                                      whatsapp_opt_in_at, whatsapp_opt_in_version)
         VALUES ($1, $2, 'Asha', 'V', $3, $4, $5)`,
        [
          id,
          clock.now(),
          whatsappOptIn,
          whatsappOptIn ? clock.now() : null,
          whatsappOptIn ? LEGAL_DOCUMENTS.WHATSAPP.current : null,
        ],
      );
      return id;
    };
    const sender = await person(true);
    const traveler = await person(false);
    const emit = <N extends EventName>(name: N, payload: EventPayload<N>) =>
      db().tx(() =>
        worker.app
          .get(Outbox)
          .emit({ name, aggregateType: 'test', aggregateId: randomUUID(), payload }),
      );
    const facts = (status: 'ACCEPTED_AWAITING_PAYMENT' | 'CONFIRMED' | 'PAYMENT_EXPIRED') => ({
      bookingId: randomUUID(),
      shipmentId: randomUUID(),
      tripId: randomUUID(),
      senderId: sender,
      travelerId: traveler,
      initiator: 'TRAVELER' as const,
      status,
    });
    const accepted = facts('ACCEPTED_AWAITING_PAYMENT');
    await emit('marketplace.booking.accepted', { ...accepted, paymentMethod: 'ONLINE' });
    const confirmed = facts('CONFIRMED');
    await emit('marketplace.booking.confirmed', { ...confirmed, paymentMethod: 'ONLINE' });
    const expired = facts('PAYMENT_EXPIRED');
    await emit('marketplace.booking.expired', {
      ...expired,
      fromStatus: 'ACCEPTED_AWAITING_PAYMENT',
    });
    const refunded = randomUUID();
    await emit('money.refund.requested', {
      refundId: randomUUID(),
      bookingId: refunded,
      personId: sender,
      kind: 'AUTOMATIC',
      reason: 'LATE_CAPTURE',
      amountPaise: PRICE,
    });
    await emit('money.refund.succeeded', {
      refundId: randomUUID(),
      bookingId: refunded,
      personId: sender,
      kind: 'AUTOMATIC',
      amountPaise: PRICE,
    });
    await emit('money.refund.succeeded', {
      refundId: randomUUID(),
      personId: sender,
      kind: 'DUES_OVERPAYMENT',
      amountPaise: 500,
    });
    await emit('money.refund.failed', {
      refundId: randomUUID(),
      bookingId: refunded,
      personId: sender,
      kind: 'AUTOMATIC',
      amountPaise: PRICE,
    });
    await emit('money.dues.item_created', {
      personId: sender,
      duesItemId: randomUUID(),
      role: 'SENDER',
      source: 'MISSED_HANDOVER_FEE',
      amountPaise: 1_000,
    });
    await emit('money.dues.paid', {
      personId: sender,
      linkId: randomUUID(),
      amountPaise: 1_000,
      outstandingAfterPaise: 0,
    });
    await emit('money.credit.lapsed', {
      travelerId: traveler,
      contingentCreditId: randomUUID(),
      amountPaise: 300,
    });
    await emit('money.beneficiary.verified', {
      personId: sender,
      beneficiaryId: randomUUID(),
      replaced: false,
    });
    await emit('money.beneficiary.verified', {
      personId: traveler,
      beneficiaryId: randomUUID(),
      replaced: true,
    });
    await worker.drain(['comms']);

    const codes = [
      'PAYMENT_DUE',
      'BOOKING_CONFIRMED',
      'BOOKING_PAYMENT_EXPIRED',
      'REFUND_AUTOMATIC',
      'REFUND_SUCCEEDED',
      'REFUND_DELAYED',
      'DUES_ADDED',
      'DUES_PAID',
      'CREDIT_LAPSED',
      'PAYOUT_ACCOUNT_CHANGED',
    ];
    const found = await all<{
      template_code: string;
      user_id: string;
      channel: string;
      deep_link_path: string;
    }>(
      `SELECT template_code, user_id::text, channel, deep_link_path FROM app.ntf_notification
        WHERE user_id = ANY($1::uuid[]) AND template_code = ANY($2::text[])`,
      [[sender, traveler], codes],
    );
    const got = found.map(
      (r) => `${r.template_code}:${r.user_id}:${r.channel}:${r.deep_link_path}`,
    );
    const to = (code: string, userId: string, link: string) =>
      (userId === sender ? ['IN_APP', 'WHATSAPP'] : ['IN_APP']).map(
        (channel) => `${code}:${userId}:${channel}:${link}`,
      );
    expect(got.sort()).toEqual(
      [
        ...to('PAYMENT_DUE', sender, `/bookings/${accepted.bookingId}/pay`),
        ...to('BOOKING_CONFIRMED', sender, `/bookings/${confirmed.bookingId}`),
        ...to('BOOKING_CONFIRMED', traveler, `/bookings/${confirmed.bookingId}`),
        ...to('BOOKING_PAYMENT_EXPIRED', sender, `/bookings/${expired.bookingId}`),
        ...to('BOOKING_PAYMENT_EXPIRED', traveler, `/bookings/${expired.bookingId}`),
        ...to('REFUND_AUTOMATIC', sender, `/bookings/${refunded}`),
        ...to('REFUND_SUCCEEDED', sender, `/bookings/${refunded}`),
        ...to('REFUND_SUCCEEDED', sender, '/money/dues'),
        ...to('REFUND_DELAYED', sender, `/bookings/${refunded}`),
        ...to('DUES_ADDED', sender, '/money/dues'),
        ...to('DUES_PAID', sender, '/money/dues'),
        ...to('CREDIT_LAPSED', traveler, '/money'),
        ...to('PAYOUT_ACCOUNT_CHANGED', traveler, '/money/payout-account'),
      ].sort(),
    );
    // Every §18 template can be rendered: an English template of each channel is seeded.
    const seeded = await all<{ code: string; channel: string }>(
      `SELECT DISTINCT code, channel FROM app.ntf_template WHERE language = 'en' AND code = ANY($1::text[])`,
      [codes],
    );
    expect(seeded.map((r) => `${r.code}:${r.channel}`).sort()).toEqual(
      codes.flatMap((c) => [`${c}:IN_APP`, `${c}:WHATSAPP`]).sort(),
    );
  });
});
