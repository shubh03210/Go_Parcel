// The P6 exit (Plan P6-10; custody spec §21 "P6 exit" rows): one clearly named journey test and the dues exit.
//
// T-E2E-CUS-01 (API level): a full simulated journey from packing to delivered with two phones (sender, traveler)
// and the recipient's link, every step over HTTP in the app (api_rw) and every background step through the worker's
// real sweepers and handlers: the recipient link reaches the recipient by WhatsApp (console capture) → the sender
// packs (two in-page photos, no packing gap) → the seat reveal → the traveler, offline, taps "cash received" and types
// the sender's code (queued with device times) while the sender taps "Handed over — waiting for network" → the queued
// entries arrive in order on reconnect → custody at server time (OFFLINE, not LATE_SYNC), E8 once → the pickup photo →
// the DELIVERY reveal → the recipient's OTP → the recipient taps to show the codes and enters the traveler's code →
// DELIVERED → the delivery photo. Then: no review item, no sync/overdue/photo alert, the notifications of §17 once,
// no code in any outbound message. The Playwright two-context journey of the same row (apps/web/e2e/p6-exit.spec.ts)
// shows the screens of the two phones against a stateful mock of these answers.
//
// T-CSH-03 (and the API side of T-E2E-CUS-02): a cash booking whose E8 takes the traveler's outstanding dues to
// CFG-DUES-BLOCK → `DUES` restriction opened by `money.dues-policy` (GET /me RESTRICTED [DUES]); the delivery still
// completes (BR-41); the traveler asks for the dues link over HTTP, pays it on the payment fake of apps/fake-providers,
// whose signed `payment_link.paid` webhook reaches the app's webhook route → the worker applies it → lifted (GET /me
// ACTIVE, access.user.reinstated).
//
// Bookings start as CONFIRMED rows (owner) with their delivery created through the custody contract, as every custody
// test does; the confirmation paths that create deliveries are T-DLV-01 (accept.test.ts, payments.test.ts).
import 'reflect-metadata';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LEGAL_DOCUMENTS,
  RECIPIENT_PRIVACY_NOTICE_VERSION,
  SHORT_CODE_ALPHABET,
} from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { PhotoSweeper } from '../../src/modules/custody/application/evidence.js';
import { codeAad } from '../../src/modules/custody/application/handover-codes.js';
import {
  OverdueSweeper,
  RevealSweeper,
  SyncSweeper,
} from '../../src/modules/custody/application/reveal-alerts.js';
import { CustodyDeliveries } from '../../src/modules/custody/contracts/index.js';
import { MoneyLedger } from '../../src/modules/money/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { Sweep, type SweeperSpec } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { InMemoryObjectStorage, jpegBytes } from '../support/in-memory-storage';
import { startMessagingApp } from '../support/messaging-app';
import { seedTravelerDues } from '../support/money';
import {
  fakePaymentAdapter,
  PAYMENT_WEBHOOK_PATH,
  type PaymentsFake,
  startPaymentsFake,
} from '../support/payments';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PRICE = 14_900;
const COMMISSION = 2235;
const GST = 402;
const EARNING = 12_263;
/** The trip leaves the pickup stop this long after the booking (inside the 2 h seat-reveal lead). */
const DEPARTS = 90 * MINUTE;
/** ... and reaches the delivery stop this long after leaving. */
const RIDE = 4 * HOUR;

type Method = 'ONLINE' | 'CASH_PICKUP' | 'COD';
type Body = Record<string, unknown>;

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
let photoSeq = 0;
/** A distinct JPEG per call (its own checksum). */
const photo = (): Uint8Array => {
  const bytes = jpegBytes(4096);
  bytes[100] = ++photoSeq % 256;
  bytes[101] = Math.floor(photoSeq / 256) % 256;
  return bytes;
};

interface Journey {
  bookingId: string;
  shipmentId: string;
  tripId: string;
  senderId: string;
  travelerId: string;
  deliveryId: string;
  recipientPhone: string;
  method: Method;
  /** The clock at booking time (stage times are relative to it). */
  bookedAt: Date;
}

describe('P6 exit: the custody journey on two phones and the cash-commission dues (P6-10)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let fake: PaymentsFake;
  let category: string;
  const clock = new TestClock('2027-01-04T04:30:00Z');
  const storage = new InMemoryObjectStorage(clock);
  const messaging = new FakeMessagingAdapter();
  const workerMessaging = new FakeMessagingAdapter();
  const tokens = new Map<string, string>();
  const phones = new Map<string, string>();
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- parties ---------------------------------------------------------------------------------------------
  let phoneSeq = 0;
  /** A new user (WhatsApp OTP sign-in, KYC VERIFIED), or — with `again` — a fresh access token (they live 10 min). */
  const signIn = async (again?: string): Promise<string> => {
    clock.advance(31_000);
    const phone =
      again === undefined
        ? `+9194${String(++phoneSeq).padStart(8, '0')}`
        : (phones.get(again) ?? '');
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
        consent: { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current },
      })
      .expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const sub = (
      JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        sub: string;
      }
    ).sub;
    tokens.set(sub, token);
    phones.set(sub, phone);
    if (again !== undefined) return sub;
    await owner.query(`DELETE FROM app.kyc_record WHERE user_id = $1`, [sub]);
    await insertRow(owner, 'kyc_record', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: sub,
      status: 'VERIFIED',
      verified_at: clock.now(),
    });
    return sub;
  };
  /** Time passes for both phones (the clock moves; both parties open the app again). */
  const travel = async (j: Journey, ms: number): Promise<void> => {
    clock.advance(ms);
    await signIn(j.senderId);
    await signIn(j.travelerId);
  };

  // --- rows ------------------------------------------------------------------------------------------------
  /** A CONFIRMED booking on a BUS trip (pickup stop in 90 min, delivery stop 4 h later) with its delivery. */
  const book = async (method: Method, parties: { travelerId?: string } = {}): Promise<Journey> => {
    const travelerId = parties.travelerId ?? (await signIn());
    const senderId = await signIn();
    const bookedAt = clock.now();
    const departs = at(DEPARTS);
    const tripId = await rows.trip(owner, travelerId, {
      mode: 'BUS',
      status: 'PUBLISHED',
      travel_date: departs.toISOString().slice(0, 10),
      first_departure_at: departs,
      last_arrival_at: at(DEPARTS + RIDE),
      published_at: at(-HOUR),
      cash_enabled: method !== 'ONLINE',
    });
    const stops: string[] = [];
    for (const [seq, offset] of [DEPARTS, DEPARTS + RIDE].entries()) {
      const city = await rows.city(owner);
      const place = await rows.place(owner, city, {
        type: 'BUS_STAND',
        name: `Stop ${String(seq)} ${randomUUID().slice(0, 4)}`,
      });
      stops.push(
        await rows.stop(owner, tripId, place, {
          seq,
          sched_arrival: seq === 0 ? null : at(offset),
          sched_departure: seq === 0 ? at(offset) : null,
          halt_minutes: 10,
          cum_distance_m: seq * 100_000,
          distance_source: seq === 0 ? 'SCHEDULE' : 'ROUTING',
        }),
      );
    }
    const shipmentId = randomUUID();
    const recipientPhone = `+9199${String(randomInt(10_000_000, 99_999_999))}`;
    const crypto = worker.app.get(Crypto);
    const enc = (column: string, value: string) =>
      crypto.encrypt(Buffer.from(value, 'utf8'), `shp_shipment.${column}:${shipmentId}`);
    await rows.shipment(owner, senderId, {
      ...publishedShipment(await rows.city(owner), await rows.city(owner), category),
      id: shipmentId,
      status: 'LOCKED',
      recipient_name_enc: await enc('recipient_name_enc', 'Ravi Recipient'),
      recipient_phone_enc: await enc('recipient_phone_enc', recipientPhone),
    });
    const quoteId = await insertRow(owner, 'prc_quote', {
      id: randomUUID(),
      created_at: clock.now(),
      shipment_id: shipmentId,
      trip_id: tripId,
      pickup_stop_id: stops[0],
      delivery_stop_id: stops[1],
      distance_m: 190_000,
      distance_source: 'ROUTING',
      band_code: 'B2',
      price_paise: PRICE,
      commission_paise: COMMISSION,
      gst_paise: GST,
      earning_paise: EARNING,
      payment_method: method,
      config_version: 'test',
      valid_until: at(HOUR),
    });
    const bookingId = await insertRow(owner, 'bkg_booking', {
      id: randomUUID(),
      updated_at: clock.now(),
      short_code: shortCode(),
      shipment_id: shipmentId,
      trip_id: tripId,
      sender_id: senderId,
      traveler_id: travelerId,
      initiator: 'SENDER',
      pickup_stop_id: stops[0],
      delivery_stop_id: stops[1],
      quote_id: quoteId,
      price_paise: PRICE,
      commission_paise: COMMISSION,
      gst_paise: GST,
      earning_paise: EARNING,
      declared_value_paise: 100_000,
      config_snapshot: JSON.stringify({}),
      payment_method: method,
      status: 'CONFIRMED',
      accepted_at: clock.now(),
      confirmed_at: clock.now(),
    });
    const db = worker.app.get(Db);
    const { deliveryId } = await db.tx(() =>
      worker.app.get(CustodyDeliveries, { strict: false }).createDelivery({
        bookingId,
        shipmentId,
        tripId,
        senderId,
        travelerId,
        pickupStopId: stops[0] ?? '',
        deliveryStopId: stops[1] ?? '',
        paymentMethod: method,
      }),
    );
    await owner.query(`UPDATE app.bkg_booking SET delivery_id = $2 WHERE id = $1`, [
      bookingId,
      deliveryId,
    ]);
    // The confirmation event as marketplace emits it (T-DLV-05): comms sends the recipient their link.
    await db.tx(() =>
      worker.app.get(Outbox).emit({
        name: 'marketplace.booking.confirmed',
        aggregateType: 'bkg_booking',
        aggregateId: bookingId,
        payload: {
          bookingId,
          shipmentId,
          tripId,
          senderId,
          travelerId,
          initiator: 'SENDER',
          status: 'CONFIRMED',
          paymentMethod: method,
        },
      }),
    );
    return {
      bookingId,
      shipmentId,
      tripId,
      senderId,
      travelerId,
      deliveryId,
      recipientPhone,
      method,
      bookedAt,
    };
  };

  // --- reads -----------------------------------------------------------------------------------------------
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<T> => {
    const { rows: found } = await owner.query<T>(sql, params);
    if (found[0] === undefined) throw new Error(`no row: ${sql}`);
    return found[0];
  };
  const count = async (sql: string, params: unknown[]): Promise<number> =>
    Number((await one<{ n: string }>(`SELECT count(*)::text AS n FROM (${sql}) q`, params)).n);
  /** Every code of the delivery (both stages, every round), for the outbound scan. */
  const allCodes = async (deliveryId: string): Promise<string[]> => {
    const crypto = worker.app.get(Crypto);
    const found = await owner.query<{ id: string; code_enc: Buffer }>(
      `SELECT c.id::text, c.code_enc FROM app.cur_handover_code c
         JOIN app.cur_handover_stage s ON s.id = c.handover_stage_id WHERE s.delivery_id = $1`,
      [deliveryId],
    );
    const out: string[] = [];
    for (const r of found.rows) {
      out.push((await crypto.decrypt(r.code_enc, codeAad(r.id))).toString('utf8'));
    }
    return out;
  };
  const statuses = (j: Journey) =>
    one<{ delivery: string; booking: string; shipment: string }>(
      `SELECT d.status AS delivery, b.status AS booking, s.status AS shipment
         FROM app.cur_delivery d JOIN app.bkg_booking b ON b.id = d.booking_id
         JOIN app.shp_shipment s ON s.id = d.shipment_id WHERE d.id = $1`,
      [j.deliveryId],
    );
  const round = (deliveryId: string, stage: string) =>
    one<{
      verified_at: Date | null;
      verified_by_side: string | null;
      claimed_at: Date | null;
      attempts: number;
      seat_revealed_at: Date | null;
      sync_alerted_at: Date | null;
    }>(
      `SELECT verified_at, verified_by_side, claimed_at, attempts, seat_revealed_at, sync_alerted_at
         FROM app.cur_handover_stage WHERE delivery_id = $1 AND stage = $2 ORDER BY round DESC LIMIT 1`,
      [deliveryId, stage],
    );
  const events = async (name: string, aggregateId: string): Promise<Body[]> =>
    (
      await owner.query<{ payload: Body }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY id`,
        [name, aggregateId],
      )
    ).rows.map((r) => r.payload);
  const userEvents = async (name: string, userId: string): Promise<Body[]> =>
    (
      await owner.query<{ payload: Body }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND payload->>'userId' = $2 ORDER BY id`,
        [name, userId],
      )
    ).rows.map((r) => r.payload);
  /** Notifications of a delivery: `template:channel:who:deep link`, sorted. */
  const notes = async (deliveryId: string): Promise<string[]> =>
    (
      await owner.query<{ t: string }>(
        `SELECT template_code || ':' || channel || ':' || COALESCE(user_id::text, 'recipient') || ':' ||
                deep_link_path AS t
           FROM app.ntf_notification
          WHERE params->>'deliveryId' = $1 OR delivery_id = $1::uuid ORDER BY 1`,
        [deliveryId],
      )
    ).rows.map((r) => r.t);

  // --- HTTP ------------------------------------------------------------------------------------------------
  const post = (userId: string, path: string, body: Body = {}, key: string = randomUUID()) =>
    request(server)
      .post(`/api/v1/${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`)
      .set('Idempotency-Key', key)
      .send(body);
  const get = (userId: string, path: string) =>
    request(server)
      .get(`/api/v1/${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`);
  const ok = (res: request.Response, status = 200): Body => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body as Body;
  };
  /** The viewer's own code of a stage (the "tap to show" call). */
  const myCode = async (userId: string, deliveryId: string, stage: string): Promise<string> =>
    ok(await get(userId, `deliveries/${deliveryId}/codes/${stage}`))['code'] as string;
  /** In-page camera photo → upload grant → PUT to the store → complete. */
  const upload = async (
    userId: string,
    deliveryId: string,
    stage: string,
    capturedAt: Date,
  ): Promise<string> => {
    const bytes = photo();
    const grant = ok(
      await post(userId, `deliveries/${deliveryId}/evidence`, {
        stage,
        sha256: sha(bytes),
        sizeBytes: bytes.length,
        contentType: 'image/jpeg',
        capturedAt: capturedAt.toISOString(),
      }),
      201,
    ) as { evidenceId: string; uploadUrl: string };
    expect(storage.put(grant.uploadUrl, bytes, 'image/jpeg')).toBe(200);
    ok(await post(userId, `deliveries/${deliveryId}/evidence/${grant.evidenceId}/complete`));
    return grant.evidenceId;
  };
  const rpost = (token: string, path: string, body: Body, cookie?: string) => {
    const req = request(server)
      .post(`/api/v1/recipient/${token}${path}`)
      .set('Idempotency-Key', randomUUID());
    if (cookie !== undefined) void req.set('Cookie', cookie);
    return req.send(body);
  };
  const rget = (token: string, path: string, cookie: string) =>
    request(server).get(`/api/v1/recipient/${token}${path}`).set('Cookie', cookie);

  // --- background ------------------------------------------------------------------------------------------
  const sweep = async (cls: new (...args: never[]) => SweeperSpec): Promise<void> => {
    await worker.app.get(Sweep).run(worker.app.get(cls, { strict: false }));
  };
  /** Every custody sweeper once, then every handler (comms, backoffice, money) until the outbox is quiet. */
  const background = async (): Promise<void> => {
    for (const cls of [RevealSweeper, SyncSweeper, OverdueSweeper, PhotoSweeper]) await sweep(cls);
    await worker.drain(['comms', 'backoffice', 'money', 'marketplace', 'access']);
    await worker.drain(['comms', 'backoffice', 'money', 'marketplace', 'access']);
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    category = await rows.category(owner);
    fake = await startPaymentsFake();
    const payments = fakePaymentAdapter(fake.baseUrl, { timeoutMs: 2_000 });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
      storage,
      payments,
    });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Parameters<typeof request>[0];
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: workerMessaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
      storage,
      payments,
    });
    await worker.drain(['shipments']); // price-config projection (shipments OP-10)
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  it('T-E2E-CUS-01 (API level, P6 exit): a full simulated journey from packing to delivered on two phones, including offline code entry — pack → reveal → cash received and the code typed offline, synced in order → IN_TRANSIT → recipient OTP → the recipient enters the traveler’s code → DELIVERED; photos stored; no review item or alert; no code in any outbound message', async () => {
    const templatesBefore = workerMessaging.templates.length;
    const j = await book('CASH_PICKUP');
    await background();

    // 0. The recipient's WhatsApp carries only the link (r/<token>); both parties see the delivery.
    const linkSends = workerMessaging.templates
      .slice(templatesBefore)
      .filter((t) => t.to === j.recipientPhone && t.message.urlButtonParam?.startsWith('r/'));
    expect(linkSends).toHaveLength(1);
    const token = linkSends[0]?.message.urlButtonParam?.slice(2) ?? '';
    for (const party of [j.senderId, j.travelerId]) {
      expect(ok(await get(party, `deliveries/${j.deliveryId}`))).toMatchObject({
        status: 'PENDING_PICKUP',
        paymentMethod: 'CASH_PICKUP',
      });
    }

    // 1. The sender packs: contents photo, then the sealed photo 6 min later (below CFG-PACKING-MAX-GAP-MINUTES).
    await upload(j.senderId, j.deliveryId, 'PACK_CONTENTS', at(-MINUTE));
    clock.advance(6 * MINUTE);
    await upload(j.senderId, j.deliveryId, 'PACK_SEALED', at(-MINUTE));

    // 2. The seat reveal (CFG-SEAT-REVEAL-LEAD before the pickup stop; the trip leaves in < 2 h).
    await background();
    expect((await round(j.deliveryId, 'PICKUP')).seat_revealed_at).not.toBeNull();
    expect((await round(j.deliveryId, 'DELIVERY')).seat_revealed_at).toBeNull();

    // 3. At the pickup stop. Each phone taps to show its own code.
    await travel(j, DEPARTS - 10 * MINUTE - (clock.now().getTime() - j.bookedAt.getTime()));
    const senderShows = await myCode(j.senderId, j.deliveryId, 'PICKUP');
    expect(senderShows).toMatch(/^\d{6}$/);
    await myCode(j.travelerId, j.deliveryId, 'PICKUP');

    //    The traveler's phone has no network: the cash tap and the typed code are queued with their device times;
    //    the sender taps "Handed over — waiting for network" (a claim, not custody).
    const cashTappedAt = clock.now();
    clock.advance(20_000);
    const codeTypedAt = clock.now();
    clock.advance(MINUTE);
    ok(
      await post(j.senderId, `deliveries/${j.deliveryId}/handover-claim`, { stage: 'PICKUP' }),
      201,
    );
    expect((await statuses(j)).delivery).toBe('PENDING_PICKUP');
    expect((await round(j.deliveryId, 'PICKUP')).claimed_at).not.toBeNull();

    //    Back online 8 minutes later: the queue flushes in order (cash tap before the code), each with its key.
    clock.advance(8 * MINUTE);
    const cashKey = randomUUID();
    const codeKey = randomUUID();
    ok(
      await post(
        j.travelerId,
        `deliveries/${j.deliveryId}/cash-received`,
        { stage: 'PICKUP' },
        cashKey,
      ),
    );
    const picked = ok(
      await post(
        j.travelerId,
        `deliveries/${j.deliveryId}/pickup`,
        { code: senderShows, claimedAt: codeTypedAt.toISOString() },
        codeKey,
      ),
    );
    expect(picked).toMatchObject({ status: 'IN_TRANSIT', stage: 'PICKUP' });
    //    A flaky network re-sends the queue (same keys): the stored answers, nothing twice.
    expect(
      ok(
        await post(
          j.travelerId,
          `deliveries/${j.deliveryId}/pickup`,
          { code: senderShows, claimedAt: codeTypedAt.toISOString() },
          codeKey,
        ),
      ),
    ).toEqual(picked);
    const pickup = await round(j.deliveryId, 'PICKUP');
    expect(pickup.verified_at).toEqual(clock.now()); // custody at server time …
    expect(pickup.claimed_at?.getTime()).toBeLessThanOrEqual(codeTypedAt.getTime()); // … the device time kept
    expect(pickup.claimed_at?.getTime()).toBeGreaterThan(cashTappedAt.getTime() - 1);
    expect(pickup.verified_by_side).toBe('COUNTERPARTY'); // the sender's code, entered by the traveler
    const custody = await one<{ flags: string[] }>(
      `SELECT flags FROM app.cur_custody_event WHERE delivery_id = $1 AND type = 'PICKED_UP'`,
      [j.deliveryId],
    );
    expect(custody.flags).toContain('OFFLINE');
    expect(custody.flags).not.toContain('LATE_SYNC');
    expect(await statuses(j)).toEqual({
      delivery: 'IN_TRANSIT',
      booking: 'IN_FULFILMENT',
      shipment: 'IN_DELIVERY',
    });
    expect(
      await count(`SELECT 1 FROM app.ldg_journal_entry WHERE rule = 'E8' AND cause_id = $1`, [
        j.deliveryId,
      ]),
    ).toBe(1);
    //    The sender's phone reads the same truth.
    expect(ok(await get(j.senderId, `deliveries/${j.deliveryId}`))).toMatchObject({
      status: 'IN_TRANSIT',
    });

    // 4. The traveler's pickup photo (its slot opened at the verification).
    await upload(j.travelerId, j.deliveryId, 'PICKUP', at(-MINUTE));
    await background();

    // 5. On the way: the DELIVERY reveal 2 h before the delivery stop; the recipient opens the link on a new phone.
    await travel(j, RIDE - 30 * MINUTE);
    await background();
    expect((await round(j.deliveryId, 'DELIVERY')).seat_revealed_at).not.toBeNull();
    const gate = await request(server).get(`/api/v1/recipient/${token}`);
    expect(gate.body).toMatchObject({
      state: 'OTP_REQUIRED',
      privacyNoticeVersion: RECIPIENT_PRIVACY_NOTICE_VERSION,
    });
    expect(JSON.stringify(gate.body)).not.toMatch(/\d{6}/);
    ok(await rpost(token, '/otp', {}), 202);
    const otp = messaging.sends.filter((m) => m.to === j.recipientPhone).at(-1)?.code ?? '';
    const verify = await rpost(token, '/otp', { code: otp });
    expect(ok(verify)).toMatchObject({ state: 'READY' });
    const cookie =
      ([] as string[]).concat(verify.headers['set-cookie'] ?? [])[0]?.split(';')[0] ?? '';
    expect(cookie).toMatch(/^gp_rs=/);
    expect(ok(await rget(token, '', cookie))).toMatchObject({
      state: 'READY',
      delivery: { status: 'IN_TRANSIT' },
    });

    // 6. At the delivery stop, on time: the recipient taps to show their code, the traveler shows theirs and the
    //    recipient enters it on the link → DELIVERED (either phone may complete the handover, PD-11).
    await travel(j, 30 * MINUTE);
    const recipientShows = ok(await rget(token, '/codes', cookie));
    expect(recipientShows).toMatchObject({
      stage: 'DELIVERY',
      code: expect.stringMatching(/^\d{6}$/) as unknown,
    });
    const travelerShows = await myCode(j.travelerId, j.deliveryId, 'DELIVERY');
    const delivered = ok(await rpost(token, '/deliver', { code: travelerShows }, cookie));
    expect(delivered).toMatchObject({ status: 'DELIVERED', stage: 'DELIVERY' });
    expect((await round(j.deliveryId, 'DELIVERY')).verified_by_side).toBe('TRAVELER'); // entered by the recipient
    const done = await statuses(j);
    expect(done.delivery).toBe('DELIVERED');
    expect(done.shipment).toBe('CLOSED');
    for (const party of [j.senderId, j.travelerId]) {
      expect(ok(await get(party, `deliveries/${j.deliveryId}`))).toMatchObject({
        status: 'DELIVERED',
      });
    }

    // 7. The traveler's delivery photo; then the retry window passes with every photo stored.
    await upload(j.travelerId, j.deliveryId, 'DELIVERY', at(-MINUTE));
    await travel(j, 15 * MINUTE);
    await background();
    const photos = ok(await get(j.senderId, `deliveries/${j.deliveryId}/evidence`)) as {
      items: { stage: string; status: string }[];
    };
    expect(photos.items.map((p) => `${p.stage}:${p.status}`).sort()).toEqual([
      'DELIVERY:STORED',
      'PACK_CONTENTS:STORED',
      'PACK_SEALED:STORED',
      'PICKUP:STORED',
    ]);

    // 8. A clean journey: no review item, no sync / overdue / photo / packing / early alert; E8 once, no E2/E9;
    //    the traveler's FY gross counted once; every §17 notification once; no code in any outbound message.
    expect(
      await count(`SELECT 1 FROM app.ops_review_item WHERE delivery_id = $1`, [j.deliveryId]),
    ).toBe(0);
    for (const name of [
      'custody.delivery.sync_overdue',
      'custody.delivery.overdue',
      'custody.delivery.photo_missing',
      'custody.delivery.packing_gap',
      'custody.delivery.early_delivered',
      'custody.handover.locked_out',
    ]) {
      expect(await events(name, j.deliveryId), name).toEqual([]);
    }
    const rules = await owner.query<{ rule: string }>(
      `SELECT rule FROM app.ldg_journal_entry WHERE cause_id = $1 ORDER BY rule`,
      [j.deliveryId],
    );
    expect(rules.rows.map((r) => r.rule)).toEqual(['E8']);
    expect(
      (
        await owner.query<{ gross_paise: string }>(
          `SELECT gross_paise::text FROM app.pay_person_fy_gross WHERE person_id = $1`,
          [j.travelerId],
        )
      ).rows,
    ).toEqual([{ gross_paise: String(EARNING) }]);
    const sender = `deliveries/${j.deliveryId}`;
    expect(await notes(j.deliveryId)).toEqual(
      [
        `CASH_CONFIRMED:IN_APP:${j.senderId}:/${sender}/pickup`,
        `DELIVERED:IN_APP:${j.senderId}:/${sender}`,
        `DELIVERED:IN_APP:${j.travelerId}:/${sender}`,
        `DELIVERED:WHATSAPP:recipient:recipient:${j.deliveryId}`,
        `PICKED_UP:IN_APP:${j.senderId}:/${sender}`,
        `PICKED_UP:IN_APP:${j.travelerId}:/${sender}`,
        `PICKED_UP:WHATSAPP:recipient:recipient:${j.deliveryId}`,
        `RECIPIENT_LINK:WHATSAPP:recipient:recipient:${j.deliveryId}`,
        `SEAT_REVEALED:IN_APP:${j.senderId}:/${sender}/pickup`,
        `SEAT_REVEALED:WHATSAPP:recipient:recipient:${j.deliveryId}`,
      ].sort(),
    );
    const outbound = JSON.stringify(workerMessaging.templates.slice(templatesBefore));
    const codes = await allCodes(j.deliveryId);
    expect(codes).toHaveLength(4);
    for (const code of codes) expect(outbound).not.toMatch(new RegExp(`(?<!\\d)${code}(?!\\d)`));
    for (const m of messaging.sends.filter((x) => x.to === j.recipientPhone)) {
      expect(codes).not.toContain(m.code);
    }
  }, 180_000);

  it('T-CSH-03 / T-E2E-CUS-02 (API side, P6 exit): a cash booking whose E8 takes the traveler’s dues to CFG-DUES-BLOCK → DUES restriction by money.dues-policy; the delivery still completes (BR-41); paying the dues link (fake provider, signed webhook) lifts it', async () => {
    const address = (server as Server).address() as AddressInfo;
    await fake.reset();
    await fake.configure({
      now: clock.now().toISOString(),
      webhookUrl: `http://127.0.0.1:${String(address.port)}${PAYMENT_WEBHOOK_PATH}`,
    });
    const block = 100_000; // CFG-DUES-BLOCK (config.yaml)
    const e8 = COMMISSION + GST;
    const travelerId = await signIn();
    // Earlier cash commissions, still unpaid, just below the block: the account is ACTIVE.
    const earlier = block - e8 + 500;
    await seedTravelerDues(worker.app.get(Db), worker.app.get(MoneyLedger), {
      travelerId,
      amountPaise: earlier,
    });
    const j = await book('CASH_PICKUP', { travelerId });
    await background();
    const me = async () =>
      ok(await get(travelerId, 'me')) as { status: string; restrictionReasons: string[] };
    expect(await me()).toMatchObject({ status: 'ACTIVE', restrictionReasons: [] });

    // The cash pickup posts E8 (C + G) once → outstanding ≥ CFG-DUES-BLOCK → DUES restriction.
    await travel(j, DEPARTS - 10 * MINUTE - (clock.now().getTime() - j.bookedAt.getTime()));
    ok(await post(travelerId, `deliveries/${j.deliveryId}/cash-received`, { stage: 'PICKUP' }));
    const code = await myCode(j.senderId, j.deliveryId, 'PICKUP');
    ok(await post(travelerId, `deliveries/${j.deliveryId}/pickup`, { code }));
    await background();
    const owed = await one<{ outstanding: string }>(
      `SELECT COALESCE(sum(amount_paise), 0)::text AS outstanding FROM app.ldg_dues_item WHERE person_id = $1`,
      [travelerId],
    );
    expect(Number(owed.outstanding)).toBe(earlier + e8);
    expect(Number(owed.outstanding)).toBeGreaterThanOrEqual(block);
    await signIn(travelerId);
    expect(await me()).toMatchObject({ status: 'RESTRICTED', restrictionReasons: ['DUES'] });
    expect(await userEvents('access.user.restricted', travelerId)).toEqual([
      expect.objectContaining({ userId: travelerId, reason: 'DUES' }),
    ]);

    // OP-4 / BR-41: the booking confirmed before the restriction still completes; delivery never checks the account.
    await travel(j, RIDE + 20 * MINUTE);
    // The recipient's code (read from the row: the recipient's link is covered by the journey above).
    const counterparty = await (async () => {
      const crypto = worker.app.get(Crypto);
      const row = await one<{ id: string; code_enc: Buffer }>(
        `SELECT c.id::text, c.code_enc FROM app.cur_handover_code c
           JOIN app.cur_handover_stage s ON s.id = c.handover_stage_id
          WHERE s.delivery_id = $1 AND s.stage = 'DELIVERY' AND c.side = 'COUNTERPARTY'`,
        [j.deliveryId],
      );
      return (await crypto.decrypt(row.code_enc, codeAad(row.id))).toString('utf8');
    })();
    expect(
      ok(await post(travelerId, `deliveries/${j.deliveryId}/deliver`, { code: counterparty })),
    ).toMatchObject({ status: 'DELIVERED' });

    // The traveler asks for the dues link (everything owed), pays it on the provider's page; the signed
    // payment_link.paid webhook reaches the app; the worker applies it → dues cleared → the restriction lifts.
    const link = ok(await post(travelerId, 'me/dues/payment-link'), 201) as {
      linkId: string;
      amountPaise: number;
      url: string;
    };
    expect(link.amountPaise).toBe(earlier + e8);
    const paid = await fetch(link.url, { method: 'POST' });
    expect(paid.status).toBe(200);
    await paid.arrayBuffer();
    const sent = (await fake.webhooks()).filter((w) => w.type === 'payment_link.paid');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.deliveredStatus).toBe(200);
    await background();
    await signIn(travelerId);
    expect(await me()).toMatchObject({ status: 'ACTIVE', restrictionReasons: [] });
    const dues = ok(await get(travelerId, 'me/dues')) as { totalPaise: number };
    expect(dues.totalPaise).toBe(0);
    expect(await userEvents('access.user.reinstated', travelerId)).toHaveLength(1);
    await fake.configure({ webhookUrl: null });
  }, 180_000);
});
