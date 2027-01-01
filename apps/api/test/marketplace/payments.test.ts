// Online payment of a booking (Plan P5-04; money spec §6, §7.1, §22; PAY-001, PAY-002, BOOK-003 AC 1, BOOK-004, PD-08,
// PD-31, BR-44): T-PAY-04 … T-PAY-07, T-PAY-10 … T-PAY-22 (T-PAY-22: P5-11), T-PRV-MON-01 (the P5-04 flows). Checkout runs over HTTP
// (api_rw, signed-in senders); provider truth, the capture handler and the sweepers run in the worker's modules
// (worker_rw) on a test clock; the `fake` adapter talks to the payment fake of apps/fake-providers. Trips, parcels and
// AAP bookings are inserted as rows (owner), each test with its own parties; deadlines are moved on the rows rather
// than the clock jumping past session lifetimes.
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { LEGAL_DOCUMENTS, SHORT_CODE_ALPHABET } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import {
  CustodyDeliveries,
  type DeliveryRequest,
} from '../../src/modules/custody/contracts/index.js';
import { PaymentDueSweeper } from '../../src/modules/marketplace/booking/application/payments.js';
import { BalanceProof } from '../../src/modules/money/ledger/application/balance-proof.js';
import { PollPendingSweeper } from '../../src/modules/money/payments/application/poll-pending.js';
import { ProviderTruth } from '../../src/modules/money/payments/application/provider-truth.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Sweep } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';
import {
  fakePaymentAdapter,
  PAYMENT_WEBHOOK_PATH,
  type PaymentsFake,
  signedPaymentWebhook,
  startPaymentsFake,
} from '../support/payments';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const MINUTE = 60_000;
const PRICE = 14_900;
const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface Party {
  token: string;
  userId: string;
  phone: string;
}

interface Fixture {
  bookingId: string;
  shipmentId: string;
  tripId: string;
  sender: Party;
  travelerId: string;
}

interface Checkout {
  attemptId: string;
  status: string;
  amountPaise: number;
  expiresAt: string;
  checkout: { kind: string; url: string };
}

describe('online payment of a booking (P5-04)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: PaymentsFake;
  let app: INestApplication;
  let server: Server;
  let worker: TestWorker;
  let cityA: string;
  let cityB: string;
  let category: string;
  const clock = new TestClock('2026-12-30T06:00:00.000Z');
  const messaging = new FakeMessagingAdapter();
  const logs = captureLogs();
  const workerLogs = captureLogs();
  /** Spy on the worker's real custody contract (custody spec §4.1; P6-02). */
  let createDelivery: MockInstance<(booking: DeliveryRequest) => Promise<{ deliveryId: string }>>;
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- HTTP ------------------------------------------------------------------------------------------------
  const pay = (p: Pick<Party, 'token'>, bookingId: string, key: string = randomUUID()) =>
    request(server)
      .post(`/api/v1/bookings/${bookingId}/payments`)
      .set('Authorization', `Bearer ${p.token}`)
      .set('Idempotency-Key', key)
      .send();

  let phoneSeq = 0;
  /** A signed-in user (OTP over the fake messaging adapter); `kyc` adds a VERIFIED KYC record. */
  const party = async (kyc = false): Promise<Party> => {
    clock.advance(31_000); // OTP resend cool-down
    const phone = `+9196${String(++phoneSeq).padStart(8, '0')}`;
    const otp = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const code = messaging.last()?.code;
    if (code === undefined) throw new Error('no code sent');
    const res = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({
        challengeId: (otp.body as { challengeId: string }).challengeId,
        code,
        phone,
        consent: CONSENT,
      })
      .expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const userId = (
      JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        sub: string;
      }
    ).sub;
    if (kyc) {
      await owner.query(`DELETE FROM app.kyc_record WHERE user_id = $1`, [userId]);
      await insertRow(owner, 'kyc_record', {
        id: randomUUID(),
        updated_at: clock.now(),
        user_id: userId,
        status: 'VERIFIED',
        verified_at: clock.now(),
      });
    }
    return { token, userId, phone };
  };

  /**
   * An online booking ACCEPTED_AWAITING_PAYMENT due in 15 minutes: its parcel LOCKED and one S slot and 500 g of its
   * trip reserved (as accept leaves them). `over` changes the booking row.
   */
  const fixture = async (
    over: Record<string, unknown> = {},
    traveler?: Party,
    sender?: Party,
  ): Promise<Fixture> => {
    const s = sender ?? (await party());
    const travelerId = traveler?.userId ?? (await rows.user(owner));
    const departs = at(12 * 60 * MINUTE);
    const tripId = await rows.trip(owner, travelerId, {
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
    const shipmentId = await rows.shipment(owner, s.userId, {
      ...publishedShipment(cityA, cityB, category),
      // Sent to oneself: the P6-02 recipient link goes to the sender's own number (custody OP-14), no recipient data.
      recipient_is_sender: true,
      recipient_name_enc: null,
      recipient_phone_enc: null,
      recipient_phone_hmac: null,
      status: 'LOCKED',
      window_start: at(0),
      window_end: at(3 * 24 * 60 * MINUTE),
      expires_at: at(3 * 24 * 60 * MINUTE),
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
    const bookingId = await insertRow(owner, 'bkg_booking', {
      id: randomUUID(),
      updated_at: clock.now(),
      short_code: shortCode(),
      shipment_id: shipmentId,
      trip_id: tripId,
      sender_id: s.userId,
      traveler_id: travelerId,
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
      ...over,
    });
    return { bookingId, shipmentId, tripId, sender: s, travelerId };
  };

  /** Checkout over HTTP; the 201 body. */
  const checkout = async (f: Fixture): Promise<Checkout> =>
    (await pay(f.sender, f.bookingId).expect(201)).body as Checkout;

  // --- worker ----------------------------------------------------------------------------------------------
  const truth = () => worker.app.get(ProviderTruth);
  const apply = (attemptId: string) => truth().applyAttemptStatus(attemptId);
  const drain = () => worker.drain(['money', 'marketplace', 'comms']);
  const sweepDue = () => worker.app.get(Sweep).run(worker.app.get(PaymentDueSweeper));
  const pollPending = () => worker.app.get(Sweep).run(worker.app.get(PollPendingSweeper));
  const capture = (attemptId: string, input: { capturedAt?: Date; amountPaise?: number } = {}) =>
    fake.simulate({
      orderRef: `order:${attemptId}`,
      outcome: 'CAPTURE',
      ...(input.capturedAt === undefined ? {} : { capturedAt: input.capturedAt.toISOString() }),
      ...(input.amountPaise === undefined ? {} : { amountPaise: input.amountPaise }),
    });

  // --- reads -----------------------------------------------------------------------------------------------
  const bookingRow = async (id: string) =>
    (
      await owner.query<{
        status: string;
        confirmed_attempt_id: string | null;
        confirmed_at: Date | null;
      }>(
        `SELECT status, confirmed_attempt_id::text, confirmed_at FROM app.bkg_booking WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const attemptRow = async (id: string) =>
    (
      await owner.query<{
        status: string;
        failure_code: string | null;
        provider_order_id: string | null;
        provider_payment_id: string | null;
        captured_at: Date | null;
      }>(
        `SELECT status, failure_code, provider_order_id, provider_payment_id, captured_at
           FROM app.pay_payment_attempt WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const attemptsOf = async (bookingId: string) =>
    (
      await owner.query<{ id: string; status: string }>(
        `SELECT id::text, status FROM app.pay_payment_attempt WHERE booking_id = $1 ORDER BY id`,
        [bookingId],
      )
    ).rows;
  const refundsOf = async (bookingId: string) =>
    (
      await owner.query<{
        id: string;
        payment_attempt_id: string;
        kind: string;
        reason: string;
        status: string;
        amount_paise: number;
        ref: string;
      }>(
        `SELECT id::text, payment_attempt_id::text, kind, reason, status, amount_paise, ref
           FROM app.pay_refund WHERE booking_id = $1 ORDER BY id`,
        [bookingId],
      )
    ).rows;
  const journals = async (causeId: string) =>
    (
      await owner.query<{ rule: string }>(
        `SELECT rule FROM app.ldg_journal_entry WHERE cause_id = $1 ORDER BY id`,
        [causeId],
      )
    ).rows.map((r) => r.rule);
  const events = async (name: string, aggregateId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY id`,
        [name, aggregateId],
      )
    ).rows.map((r) => r.payload);
  const notifications = async (bookingId: string) =>
    (
      await owner.query<{ user_id: string; template_code: string }>(
        `SELECT DISTINCT user_id::text, template_code FROM app.ntf_notification
          WHERE params->>'bookingId' = $1 ORDER BY template_code, user_id`,
        [bookingId],
      )
    ).rows;
  const statusOf = async (table: 'shp_shipment', id: string) =>
    (await owner.query<{ status: string }>(`SELECT status FROM app.${table} WHERE id = $1`, [id]))
      .rows[0]?.status;
  const providerCalls = async (attemptId: string) =>
    (
      await owner.query<{ kind: string; ref: string; outcome: string; target_type: string }>(
        `SELECT kind, ref, outcome, target_type FROM app.pay_provider_call WHERE target_id = $1 ORDER BY id`,
        [attemptId],
      )
    ).rows;
  const orderPosts = async () =>
    (await fake.calls()).filter((c) => c.method === 'POST' && c.path === '/orders').length;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    fake = await startPaymentsFake();
    const port = fakePaymentAdapter(fake.baseUrl);
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs,
      metricLines: [],
      payments: port,
    });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: workerLogs,
      metricLines: [],
      payments: port,
    });
    createDelivery = vi.spyOn(
      worker.app.get(CustodyDeliveries, { strict: false }),
      'createDelivery',
    );
    [cityA, cityB] = [await rows.city(owner), await rows.city(owner)];
    category = await rows.category(owner);
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await fake.reset();
    await fake.configure({ now: clock.now().toISOString(), webhookUrl: null });
    await drain(); // nothing of an earlier test is left for this one
    createDelivery.mockClear();
  });

  describe('checkout POST /bookings/{id}/payments (money spec §6.1)', () => {
    it('T-PAY-10: first call → attempt PENDING with the checkout URL (201); second → the same attempt (200), one provider order; a replay of the first key → 201 again', async () => {
      const f = await fixture();
      const key = randomUUID();
      const first = await pay(f.sender, f.bookingId, key).expect(201);
      const body = first.body as Checkout;
      expect(body).toMatchObject({
        status: 'PENDING',
        amountPaise: PRICE,
        expiresAt: at(15 * MINUTE).toISOString(),
        checkout: { kind: 'REDIRECT' },
      });
      expect(body.checkout.url).toContain('/checkout/');
      expect(body.checkout.url).toContain(
        encodeURIComponent(`/bookings/${f.bookingId}/pay/status`),
      );
      const again = await pay(f.sender, f.bookingId).expect(200);
      expect((again.body as Checkout).attemptId).toBe(body.attemptId);
      await pay(f.sender, f.bookingId, key).expect(201);
      expect(await orderPosts()).toBe(1);
      expect(await attemptsOf(f.bookingId)).toEqual([{ id: body.attemptId, status: 'PENDING' }]);
      // The booking body carries the payment block (OP-15).
      const view = await request(server)
        .get(`/api/v1/bookings/${f.bookingId}`)
        .set('Authorization', `Bearer ${f.sender.token}`)
        .expect(200);
      expect((view.body as { payment: unknown }).payment).toEqual({
        latestAttempt: { status: 'PENDING', expiresAt: at(15 * MINUTE).toISOString() },
        refunds: [],
      });
    });

    it('T-PAY-07: one pay_provider_call per order call (ids, ref, outcome only)', async () => {
      const f = await fixture();
      const { attemptId } = await checkout(f);
      await pay(f.sender, f.bookingId).expect(200);
      expect(await providerCalls(attemptId)).toEqual([
        { kind: 'ORDER', ref: `order:${attemptId}`, outcome: 'OK', target_type: 'PAYMENT_ATTEMPT' },
      ]);
    });

    it('T-PAY-11: a FAILED attempt (payment declined) → the next call creates a new attempt while the window is open', async () => {
      const f = await fixture();
      const first = await checkout(f);
      await fake.simulate({ orderRef: `order:${first.attemptId}`, outcome: 'FAIL' });
      await apply(first.attemptId);
      expect((await attemptRow(first.attemptId))?.status).toBe('FAILED');
      const second = await checkout(f);
      expect(second.attemptId).not.toBe(first.attemptId);
      expect(second.status).toBe('PENDING');
    });

    it('T-PAY-12: window passed or PAYMENT_EXPIRED → PAYMENT_WINDOW_CLOSED; CONFIRMED → STATE_CONFLICT; traveler or stranger → NOT_FOUND', async () => {
      const traveler = await party();
      const stranger = await party();
      const late = await fixture({ payment_due_at: at(-MINUTE) });
      expect((await pay(late.sender, late.bookingId).expect(409)).body).toMatchObject({
        code: 'PAYMENT_WINDOW_CLOSED',
      });
      const expired = await fixture({ status: 'PAYMENT_EXPIRED' });
      expect((await pay(expired.sender, expired.bookingId).expect(409)).body).toMatchObject({
        code: 'PAYMENT_WINDOW_CLOSED',
      });
      const confirmed = await fixture({ status: 'CONFIRMED', confirmed_at: clock.now() });
      expect((await pay(confirmed.sender, confirmed.bookingId).expect(409)).body).toMatchObject({
        code: 'STATE_CONFLICT',
        currentStatus: 'CONFIRMED',
      });
      const own = await fixture({}, traveler);
      await pay(traveler, own.bookingId).expect(404);
      await pay(stranger, own.bookingId).expect(404);
      await pay(stranger, randomUUID()).expect(404);
      expect(await attemptsOf(own.bookingId)).toEqual([]);
    });

    it('T-PAY-12: provider down → 503 PAYMENT_UNAVAILABLE with retryAfterSeconds, the attempt stays CREATED; the retry reuses it', async () => {
      const f = await fixture();
      await fake.queue([
        { op: 'createOrder', outcome: '5XX', applyEffect: false },
        { op: 'fetchOrder', outcome: '5XX' },
      ]);
      const res = await pay(f.sender, f.bookingId).expect(503);
      expect(res.body).toMatchObject({ code: 'PAYMENT_UNAVAILABLE', retryAfterSeconds: 30 });
      const [created] = await attemptsOf(f.bookingId);
      expect(created?.status).toBe('CREATED');
      const retry = await pay(f.sender, f.bookingId).expect(200);
      expect(retry.body).toMatchObject({ attemptId: created?.id, status: 'PENDING' });
      expect(await attemptsOf(f.bookingId)).toHaveLength(1);
    });

    it('T-PAY-06: createOrder times out after the provider created the order → fetchOrderByRef before any retry; the provider has one order', async () => {
      const f = await fixture();
      await fake.queue([{ op: 'createOrder', outcome: 'TIMEOUT', applyEffect: true }]);
      const body = await checkout(f);
      expect(body.status).toBe('PENDING');
      const calls = await fake.calls();
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /orders', 'GET /orders']);
      expect(calls[1]?.query).toEqual({ ref: `order:${body.attemptId}` });
      expect((await attemptRow(body.attemptId))?.provider_order_id).not.toBeNull();
      expect(await providerCalls(body.attemptId)).toEqual([
        expect.objectContaining({ kind: 'ORDER', outcome: 'TIMEOUT' }),
      ]);
    });
  });

  describe('provider truth and the capture handler (money spec §6.2, §6.3)', () => {
    it('T-PAY-13, T-DLV-01 (capture): capture ≤ due → SUCCEEDED, E1, booking CONFIRMED with confirmed_attempt_id, custody.createDelivery once (one delivery PENDING_PICKUP, delivery_id set; a replay keeps one), marketplace.booking.confirmed (ONLINE), BOOKING_CONFIRMED to both', async () => {
      const f = await fixture({}, await party());
      const { attemptId } = await checkout(f);
      await capture(attemptId, { capturedAt: at(MINUTE) });
      expect(await apply(attemptId)).toMatchObject({ kind: 'APPLIED', result: 'CAPTURED' });
      const attempt = await attemptRow(attemptId);
      expect(attempt).toMatchObject({ status: 'SUCCEEDED' });
      expect(attempt?.captured_at?.toISOString()).toBe(at(MINUTE).toISOString());
      expect(await journals(attemptId)).toEqual(['E1']);
      expect(await events('money.attempt.captured', attemptId)).toEqual([
        {
          attemptId,
          bookingId: f.bookingId,
          amountPaise: PRICE,
          capturedAt: at(MINUTE).toISOString(),
        },
      ]);
      await drain();
      expect(await bookingRow(f.bookingId)).toMatchObject({
        status: 'CONFIRMED',
        confirmed_attempt_id: attemptId,
      });
      expect(createDelivery).toHaveBeenCalledTimes(1);
      expect(await statusOf('shp_shipment', f.shipmentId)).toBe('LOCKED');
      expect(await events('marketplace.booking.confirmed', f.bookingId)).toEqual([
        expect.objectContaining({ status: 'CONFIRMED', paymentMethod: 'ONLINE' }),
      ]);
      expect(await notifications(f.bookingId)).toEqual(
        [f.sender.userId, f.travelerId]
          .sort()
          .map((user_id) => ({ user_id, template_code: 'BOOKING_CONFIRMED' })),
      );
      // Applying again changes nothing: one E1, one capture event.
      expect(await apply(attemptId)).toMatchObject({ result: 'UNCHANGED' });
      expect(await journals(attemptId)).toEqual(['E1']);
      // T-DLV-01: one delivery with its stages and codes; the booking points at it; a replayed capture event adds none.
      const request = createDelivery.mock.calls[0]?.[0];
      if (request === undefined) throw new Error('createDelivery was not called');
      const custody = worker.app.get(CustodyDeliveries, { strict: false });
      const again = await worker.app.get(Db).tx(() => custody.createDelivery(request));
      const deliveries = (
        await owner.query<{ id: string; status: string; stages: number; codes: number }>(
          `SELECT d.id::text, d.status,
                  (SELECT count(*)::int FROM app.cur_handover_stage s WHERE s.delivery_id = d.id) AS stages,
                  (SELECT count(*)::int FROM app.cur_handover_code c JOIN app.cur_handover_stage s
                      ON s.id = c.handover_stage_id WHERE s.delivery_id = d.id) AS codes
             FROM app.cur_delivery d WHERE d.booking_id = $1`,
          [f.bookingId],
        )
      ).rows;
      expect(deliveries).toEqual([
        { id: expect.any(String) as unknown, status: 'PENDING_PICKUP', stages: 2, codes: 4 },
      ]);
      expect(
        (
          await owner.query<{ delivery_id: string }>(
            `SELECT delivery_id::text FROM app.bkg_booking WHERE id = $1`,
            [f.bookingId],
          )
        ).rows[0]?.delivery_id,
      ).toBe(deliveries[0]?.id);
      expect(again.deliveryId).toBe(deliveries[0]?.id);
    });

    it('T-PAY-04: the webhook claims a capture but the fetch says pending → nothing changes; failed after captured (out of order) → stays SUCCEEDED', async () => {
      const f = await fixture();
      const { attemptId } = await checkout(f);
      const address = server.address() as AddressInfo;
      const { raw, headers } = signedPaymentWebhook({
        id: `evt_${randomUUID()}`,
        type: 'payment.captured',
        ref: `order:${attemptId}`,
      });
      const req = request(server).post(PAYMENT_WEBHOOK_PATH);
      for (const [k, v] of Object.entries(headers)) req.set(k, v);
      await req.send(raw).expect(200);
      await drain();
      expect((await attemptRow(attemptId))?.status).toBe('PENDING');
      expect(await journals(attemptId)).toEqual([]);
      // The fake's own signed webhooks, end to end: a capture, then a late "failed" for the same order.
      await fake.configure({
        webhookUrl: `http://127.0.0.1:${String(address.port)}${PAYMENT_WEBHOOK_PATH}`,
      });
      await capture(attemptId, { capturedAt: at(MINUTE) });
      await drain();
      expect((await attemptRow(attemptId))?.status).toBe('SUCCEEDED');
      await fake.simulate({ orderRef: `order:${attemptId}`, outcome: 'FAIL' });
      await drain();
      expect((await attemptRow(attemptId))?.status).toBe('SUCCEEDED');
      expect((await bookingRow(f.bookingId))?.status).toBe('CONFIRMED');
      expect(await journals(attemptId)).toEqual(['E1']);
    });

    it('T-PAY-05: captured amount ≠ attempt → attempt FAILED (AMOUNT_MISMATCH), one reconciliation item, E24, booking not confirmed; the sender may pay again', async () => {
      const f = await fixture();
      const { attemptId } = await checkout(f);
      await capture(attemptId, { amountPaise: PRICE - 100, capturedAt: at(MINUTE) });
      expect(await apply(attemptId)).toMatchObject({ result: 'MISMATCH' });
      expect(await attemptRow(attemptId)).toMatchObject({
        status: 'FAILED',
        failure_code: 'AMOUNT_MISMATCH',
      });
      const { rows: items } = await owner.query<{
        id: string;
        type: string;
        expected_paise: string;
        actual_paise: string;
        target_id: string;
      }>(
        `SELECT id::text, type, expected_paise::text, actual_paise::text, target_id::text
           FROM app.pay_reconciliation_item WHERE booking_id = $1`,
        [f.bookingId],
      );
      expect(items).toEqual([
        expect.objectContaining({
          type: 'AMOUNT_MISMATCH',
          expected_paise: String(PRICE),
          actual_paise: String(PRICE - 100),
          target_id: attemptId,
        }),
      ]);
      expect(await journals(items[0]?.id ?? '')).toEqual(['E24']);
      expect(await apply(attemptId)).toMatchObject({ result: 'UNCHANGED' });
      expect(await journals(items[0]?.id ?? '')).toEqual(['E24']);
      expect(await events('money.attempt.captured', attemptId)).toEqual([]);
      await drain();
      expect((await bookingRow(f.bookingId))?.status).toBe('ACCEPTED_AWAITING_PAYMENT');
      await checkout(f);
    });

    it('T-PAY-14: capture > due → one AUTOMATIC refund (LATE_CAPTURE, E10, submitted by money.submit-refund), redelivered event → still one; REFUND_AUTOMATIC to the sender; the booking untouched; its success → E11 and REFUND_SUCCEEDED to the sender (P5-05)', async () => {
      const f = await fixture();
      const { attemptId } = await checkout(f);
      await capture(attemptId, { capturedAt: at(16 * MINUTE) });
      await apply(attemptId);
      await drain();
      const refunds = await refundsOf(f.bookingId);
      expect(refunds).toEqual([
        expect.objectContaining({
          payment_attempt_id: attemptId,
          kind: 'AUTOMATIC',
          reason: 'LATE_CAPTURE',
          status: 'SUBMITTED',
          amount_paise: PRICE,
          ref: `refund:${refunds[0]?.id ?? ''}:1`,
        }),
      ]);
      expect(await journals(refunds[0]?.id ?? '')).toEqual(['E10']);
      expect(await events('money.refund.requested', refunds[0]?.id ?? '')).toEqual([
        {
          refundId: refunds[0]?.id,
          bookingId: f.bookingId,
          personId: f.sender.userId,
          kind: 'AUTOMATIC',
          reason: 'LATE_CAPTURE',
          amountPaise: PRICE,
        },
      ]);
      expect((await bookingRow(f.bookingId))?.status).toBe('ACCEPTED_AWAITING_PAYMENT');
      await owner.query(
        `UPDATE app.plt_outbox SET relayed_at = NULL WHERE event_name = 'money.attempt.captured' AND aggregate_id = $1`,
        [attemptId],
      );
      await owner.query(`DELETE FROM app.plt_processed_event`);
      await drain();
      expect(await refundsOf(f.bookingId)).toHaveLength(1);
      expect(await journals(refunds[0]?.id ?? '')).toEqual(['E10']);
      expect(await notifications(f.bookingId)).toEqual([
        { user_id: f.sender.userId, template_code: 'REFUND_AUTOMATIC' },
      ]);
      const view = await request(server)
        .get(`/api/v1/bookings/${f.bookingId}`)
        .set('Authorization', `Bearer ${f.sender.token}`)
        .expect(200);
      expect((view.body as { payment: { refunds: unknown[] } }).payment.refunds).toEqual([
        { kind: 'AUTOMATIC', amountPaise: PRICE, status: 'SUBMITTED' },
      ]);
      // P5-05: the provider settles the refund (the webhook names its ref) → E11, REFUND_SUCCEEDED to the payer.
      await truth().applyRef(refunds[0]?.ref ?? '');
      await drain();
      expect(await journals(refunds[0]?.id ?? '')).toEqual(['E10', 'E11']);
      expect(await notifications(f.bookingId)).toEqual([
        { user_id: f.sender.userId, template_code: 'REFUND_AUTOMATIC' },
        { user_id: f.sender.userId, template_code: 'REFUND_SUCCEEDED' },
      ]);
    });

    it('T-PAY-15, T-PAY-16: FAILED → SUCCEEDED late success after another attempt confirmed → DUPLICATE_CAPTURE refund of that attempt only; the confirming capture redelivered → no-op; capture after the sender cancelled → BOOKING_NOT_AWAITING_PAYMENT', async () => {
      const f = await fixture();
      const first = await checkout(f);
      await fake.simulate({ orderRef: `order:${first.attemptId}`, outcome: 'FAIL' });
      await apply(first.attemptId);
      const second = await checkout(f);
      await capture(second.attemptId, { capturedAt: at(MINUTE) });
      await apply(second.attemptId);
      await drain();
      expect(await bookingRow(f.bookingId)).toMatchObject({
        status: 'CONFIRMED',
        confirmed_attempt_id: second.attemptId,
      });
      // The declined attempt is paid after all (late success, PAY-002).
      await capture(first.attemptId, { capturedAt: at(2 * MINUTE) });
      expect(await apply(first.attemptId)).toMatchObject({ result: 'CAPTURED' });
      expect((await attemptRow(first.attemptId))?.status).toBe('SUCCEEDED');
      await owner.query(
        `UPDATE app.plt_outbox SET relayed_at = NULL WHERE event_name = 'money.attempt.captured' AND aggregate_id = $1`,
        [second.attemptId],
      );
      await owner.query(`DELETE FROM app.plt_processed_event`);
      await drain();
      expect(await refundsOf(f.bookingId)).toEqual([
        expect.objectContaining({
          payment_attempt_id: first.attemptId,
          reason: 'DUPLICATE_CAPTURE',
        }),
      ]);
      expect(createDelivery).toHaveBeenCalledTimes(1);

      const cancelled = await fixture();
      const attempt = await checkout(cancelled);
      await request(server)
        .post(`/api/v1/bookings/${cancelled.bookingId}/cancel`)
        .set('Authorization', `Bearer ${cancelled.sender.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({})
        .expect(200);
      await capture(attempt.attemptId, { capturedAt: at(MINUTE) });
      await apply(attempt.attemptId);
      await drain();
      expect((await bookingRow(cancelled.bookingId))?.status).toBe('CANCELLED_BY_SENDER');
      expect(await refundsOf(cancelled.bookingId)).toEqual([
        expect.objectContaining({ reason: 'BOOKING_NOT_AWAITING_PAYMENT' }),
      ]);
    });
  });

  describe('marketplace.sweep-payment-due and money.poll-pending (money spec §6.4, §6.5)', () => {
    it('T-PAY-17: a capture ≤ due known only at the provider → the sweep confirms, never expires; the later capture event is a no-op', async () => {
      const f = await fixture();
      const { attemptId } = await checkout(f);
      // The deadline has passed; the provider captured before it, and no webhook or poll told us.
      await owner.query(`UPDATE app.bkg_booking SET payment_due_at = $2 WHERE id = $1`, [
        f.bookingId,
        at(-MINUTE),
      ]);
      await capture(attemptId, { capturedAt: at(-2 * MINUTE) });
      expect(await sweepDue()).toMatchObject({ failed: 0 });
      expect(await bookingRow(f.bookingId)).toMatchObject({
        status: 'CONFIRMED',
        confirmed_attempt_id: attemptId,
      });
      await drain();
      expect(await refundsOf(f.bookingId)).toEqual([]);
      expect(createDelivery).toHaveBeenCalledTimes(1);
      expect(await events('marketplace.booking.expired', f.bookingId)).toEqual([]);
    });

    it('T-PAY-18: provider unreachable at due → AAP kept and the lease released (the next run claims at once); past due + CFG-PAY-EXPIRY-MAX-DEFER → expired', async () => {
      const f = await fixture({ payment_due_at: at(-MINUTE) });
      await owner.query(
        `INSERT INTO app.pay_payment_attempt (id, updated_at, booking_id, amount_paise, provider, provider_order_ref, status, expires_at)
         VALUES ($1::uuid, $2, $3, $4, 'fake', 'order:' || $1::text, 'PENDING', $5)`,
        [randomUUID(), clock.now(), f.bookingId, PRICE, at(-MINUTE)],
      );
      await fake.queue([
        { op: 'fetchOrder', outcome: '5XX' },
        { op: 'fetchOrder', outcome: '5XX' },
      ]);
      expect(await sweepDue()).toMatchObject({ claimed: 1, worked: 1 });
      expect((await bookingRow(f.bookingId))?.status).toBe('ACCEPTED_AWAITING_PAYMENT');
      expect(await sweepDue()).toMatchObject({ claimed: 1 });
      expect((await bookingRow(f.bookingId))?.status).toBe('ACCEPTED_AWAITING_PAYMENT');
      await owner.query(`UPDATE app.bkg_booking SET payment_due_at = $2 WHERE id = $1`, [
        f.bookingId,
        at(-16 * MINUTE),
      ]);
      await fake.queue([{ op: 'fetchOrder', outcome: '5XX' }]);
      await sweepDue();
      expect((await bookingRow(f.bookingId))?.status).toBe('PAYMENT_EXPIRED');
    });

    it('T-PAY-19, T-PAY-15, T-PAY-16: expiry → PAYMENT_EXPIRED, capacity released, shipment OPEN, attempts EXPIRED, marketplace.booking.expired (PAYMENT_EXPIRED, fromStatus), BOOKING_PAYMENT_EXPIRED to both; a capture afterwards (EXPIRED → SUCCEEDED) → automatic refund', async () => {
      const f = await fixture({}, await party());
      const { attemptId } = await checkout(f);
      await owner.query(`UPDATE app.bkg_booking SET payment_due_at = $2 WHERE id = $1`, [
        f.bookingId,
        at(-MINUTE),
      ]);
      expect(await sweepDue()).toMatchObject({ failed: 0 });
      expect((await bookingRow(f.bookingId))?.status).toBe('PAYMENT_EXPIRED');
      expect((await attemptRow(attemptId))?.status).toBe('EXPIRED');
      expect(await statusOf('shp_shipment', f.shipmentId)).toBe('OPEN');
      const { rows: cap } = await owner.query<{ weight_used_g: number; slots_used: number }>(
        `SELECT w.weight_used_g, c.slots_used FROM app.rte_trip_weight w
           JOIN app.rte_trip_capacity c ON c.trip_id = w.trip_id WHERE w.trip_id = $1`,
        [f.tripId],
      );
      expect(cap).toEqual([{ weight_used_g: 0, slots_used: 0 }]);
      expect(await events('marketplace.booking.expired', f.bookingId)).toEqual([
        expect.objectContaining({
          status: 'PAYMENT_EXPIRED',
          fromStatus: 'ACCEPTED_AWAITING_PAYMENT',
        }),
      ]);
      await drain();
      expect(await notifications(f.bookingId)).toEqual(
        [f.sender.userId, f.travelerId]
          .sort()
          .map((user_id) => ({ user_id, template_code: 'BOOKING_PAYMENT_EXPIRED' })),
      );
      await capture(attemptId, { capturedAt: at(0) });
      expect(await apply(attemptId)).toMatchObject({ result: 'CAPTURED' });
      await drain();
      expect(await refundsOf(f.bookingId)).toEqual([
        expect.objectContaining({ reason: 'BOOKING_NOT_AWAITING_PAYMENT' }),
      ]);
      expect((await bookingRow(f.bookingId))?.status).toBe('PAYMENT_EXPIRED');
    });

    it('T-PAY-20: no webhook ever sent → money.poll-pending applies the capture after one interval and the booking is confirmed', async () => {
      const f = await fixture();
      const { attemptId } = await checkout(f);
      await capture(attemptId, { capturedAt: at(MINUTE) });
      await pollPending(); // younger than CFG-PAY-POLL-INTERVAL: not picked
      expect((await attemptRow(attemptId))?.status).toBe('PENDING');
      clock.advance(3 * MINUTE);
      expect(await pollPending()).toMatchObject({ failed: 0 });
      expect((await attemptRow(attemptId))?.status).toBe('SUCCEEDED');
      await drain();
      expect(await bookingRow(f.bookingId)).toMatchObject({
        status: 'CONFIRMED',
        confirmed_attempt_id: attemptId,
      });
    });

    it('T-PAY-17 (race): capture applied in parallel with the payment-due sweep, repeated → always exactly one outcome, never both', async () => {
      for (let i = 0; i < 6; i++) {
        const f = await fixture();
        const { attemptId } = await checkout(f);
        await owner.query(`UPDATE app.bkg_booking SET payment_due_at = $2 WHERE id = $1`, [
          f.bookingId,
          at(-MINUTE),
        ]);
        await capture(attemptId, { capturedAt: at(-2 * MINUTE) });
        clock.advance(3 * MINUTE); // past the previous run's leases
        const [, sweep] = await Promise.all([apply(attemptId), sweepDue()]);
        expect(sweep.failed).toBe(0);
        await drain();
        const booking = await bookingRow(f.bookingId);
        const refunds = await refundsOf(f.bookingId);
        const confirmed = booking?.status === 'CONFIRMED' && refunds.length === 0;
        const expired = booking?.status === 'PAYMENT_EXPIRED' && refunds.length === 1;
        expect(confirmed !== expired).toBe(true);
        expect(await journals(attemptId)).toEqual(['E1']);
      }
    }, 60_000);

    it('T-PAY-22: a capture (in time or late) applied in parallel with the expiry transaction of the payment-due sweep, repeated → always exactly one of {CONFIRMED, PAYMENT_EXPIRED + one automatic refund}; the ledger proof stays clean', async () => {
      const outcomes = new Set<string>();
      for (let i = 0; i < 8; i++) {
        const f = await fixture();
        const { attemptId } = await checkout(f);
        await owner.query(`UPDATE app.bkg_booking SET payment_due_at = $2 WHERE id = $1`, [
          f.bookingId,
          at(-MINUTE),
        ]);
        clock.advance(3 * MINUTE); // past the previous run's leases
        // The provider captures while the sweep decides: the sweep may see the capture or expire the booking first.
        const late = i % 4 === 3;
        const captureAndApply = async () => {
          await capture(attemptId, { capturedAt: late ? at(0) : at(-5 * MINUTE) });
          await apply(attemptId);
          await drain();
        };
        const [, sweep] = await Promise.all([captureAndApply(), sweepDue()]);
        expect(sweep.failed).toBe(0);
        await drain();
        const booking = await bookingRow(f.bookingId);
        const refunds = await refundsOf(f.bookingId);
        const confirmed =
          booking?.status === 'CONFIRMED' &&
          booking.confirmed_attempt_id === attemptId &&
          refunds.length === 0;
        const expired =
          booking?.status === 'PAYMENT_EXPIRED' &&
          refunds.length === 1 &&
          refunds[0]?.kind === 'AUTOMATIC' &&
          refunds[0].payment_attempt_id === attemptId;
        expect(confirmed !== expired, JSON.stringify({ i, booking, refunds })).toBe(true);
        if (late) expect(expired).toBe(true); // a late capture never confirms (PD-31)
        expect((await attemptRow(attemptId))?.status).toBe('SUCCEEDED');
        expect(await journals(attemptId)).toEqual(['E1']);
        outcomes.add(booking?.status ?? '');
      }
      expect(outcomes.has('PAYMENT_EXPIRED')).toBe(true);
      expect(await worker.app.get(BalanceProof).prove()).toEqual([]);
    }, 90_000);
  });

  describe('switches and privacy', () => {
    it('T-PAY-21: SWITCH-PAY-ONLINE paused after accept → checkout and confirmation still work; accept while paused → SERVICE_PAUSED (switchKey)', async () => {
      await owner.query(
        `UPDATE app.plt_switch SET state = 'PAUSED' WHERE key = 'SWITCH-PAY-ONLINE' AND scope_id IS NULL`,
      );
      try {
        const f = await fixture();
        const { attemptId } = await checkout(f);
        await capture(attemptId, { capturedAt: at(MINUTE) });
        await apply(attemptId);
        await drain();
        expect((await bookingRow(f.bookingId))?.status).toBe('CONFIRMED');
        const traveler = await party(true);
        const requested = await fixture(
          {
            status: 'REQUESTED',
            request_expires_at: at(60 * MINUTE),
            accepted_at: null,
            payment_due_at: null,
          },
          traveler,
        );
        await owner.query(`UPDATE app.shp_shipment SET status = 'OPEN' WHERE id = $1`, [
          requested.shipmentId,
        ]);
        const res = await request(server)
          .post(`/api/v1/bookings/${requested.bookingId}/accept`)
          .set('Authorization', `Bearer ${traveler.token}`)
          .set('Idempotency-Key', randomUUID())
          .send({})
          .expect(409);
        expect(res.body).toMatchObject({ code: 'SERVICE_PAUSED', switchKey: 'SWITCH-PAY-ONLINE' });
      } finally {
        await owner.query(
          `UPDATE app.plt_switch SET state = 'ON' WHERE key = 'SWITCH-PAY-ONLINE' AND scope_id IS NULL`,
        );
      }
    });

    it('T-PRV-MON-01 (P5-04 flows): checkout, capture, automatic refund and webhook logs and the provider call log carry no phone or name', async () => {
      const f = await fixture();
      const { attemptId } = await checkout(f);
      await capture(attemptId, { capturedAt: at(20 * MINUTE) });
      await apply(attemptId);
      await drain();
      const national = f.sender.phone.slice(3);
      for (const line of [...logs.lines(), ...workerLogs.lines()]) {
        const text = JSON.stringify(line);
        expect(text).not.toContain(national);
      }
      const { rows: calls } = await owner.query<Record<string, unknown>>(
        `SELECT * FROM app.pay_provider_call WHERE target_id = $1`,
        [attemptId],
      );
      expect(Object.keys(calls[0] ?? {}).sort()).toEqual(
        [
          'attempt_no',
          'created_at',
          'duration_ms',
          'http_status',
          'id',
          'kind',
          'outcome',
          'provider_ref',
          'ref',
          'target_id',
          'target_type',
        ].sort(),
      );
    });
  });
});
