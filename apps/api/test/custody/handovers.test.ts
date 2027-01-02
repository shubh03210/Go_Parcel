// Handover verification (Plan P6-03; custody spec §5.2, §5.4, §6, §21): code display, pickup / delivery / return
// verification from either side, attempts and lockout, idempotent success, the PD-26 account check (with the OP-4
// DUES exception), offline entry, early delivery, cash confirmation, E8 / E9 / E2 and `pay_person_fy_gross`, and the
// exception report (OP-18). Bookings are inserted as rows (owner); deliveries are created through the custody contract
// on the worker's modules; every handover runs over HTTP in the app (api_rw) for parties signed in with a WhatsApp OTP.
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENTS, SHORT_CODE_ALPHABET } from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { codeAad, HandoverCodes } from '../../src/modules/custody/application/handover-codes.js';
import { exceptionReportAad } from '../../src/modules/custody/application/handover.js';
import { CustodyDeliveries, CustodyReports } from '../../src/modules/custody/contracts/index.js';
import { financialYearIst } from '../../src/modules/money/tax/domain/fy.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed, startMessagingApp } from '../support/messaging-app';
import { insertRow, publishedShipment, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PRICE = 14_900;
const COMMISSION = 2235;
const GST = 402;
const EARNING = 12_263;

type Method = 'ONLINE' | 'CASH_PICKUP' | 'COD';

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface Setup {
  bookingId: string;
  shipmentId: string;
  tripId: string;
  senderId: string;
  travelerId: string;
  deliveryId: string;
  method: Method;
}

describe('custody handovers (P6-03)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let category: string;
  const clock = new TestClock('2027-01-01T00:00:00Z');
  const messaging = new FakeMessagingAdapter();
  const tokens = new Map<string, string>();
  /** EMF lines of the HTTP app (the handover metrics). */
  const appMetrics: string[] = [];
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);

  // --- parties ---------------------------------------------------------------------------------------------
  let phoneSeq = 0;
  const signIn = async (kyc = 'VERIFIED'): Promise<string> => {
    clock.advance(31_000);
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
    await owner.query(`DELETE FROM app.kyc_record WHERE user_id = $1`, [sub]);
    await insertRow(owner, 'kyc_record', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: sub,
      status: kyc,
      verified_at: kyc === 'VERIFIED' ? clock.now() : null,
    });
    return sub;
  };

  // --- rows ------------------------------------------------------------------------------------------------
  /** A CONFIRMED booking on a BUS trip A (+1 day) → B (+1 day 4 h) with its delivery (PICKUP, DELIVERY round 1). */
  const setup = async (
    method: Method = 'ONLINE',
    parties: { senderId?: string; travelerId?: string; shiftDays?: number } = {},
  ): Promise<Setup> => {
    const travelerId = parties.travelerId ?? (await signIn());
    const senderId = parties.senderId ?? (await signIn());
    const shift = (parties.shiftDays ?? 0) * DAY;
    const departs = at(DAY + shift);
    const tripId = await rows.trip(owner, travelerId, {
      mode: 'BUS',
      status: 'PUBLISHED',
      travel_date: departs.toISOString().slice(0, 10),
      first_departure_at: departs,
      last_arrival_at: at(DAY + 4 * HOUR + shift),
      published_at: at(-HOUR),
      cash_enabled: method !== 'ONLINE',
    });
    const stops: string[] = [];
    for (const [seq, offset] of [DAY + shift, DAY + 4 * HOUR + shift].entries()) {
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
    const crypto = worker.app.get(Crypto);
    const enc = (column: string, value: string) =>
      crypto.encrypt(Buffer.from(value, 'utf8'), `shp_shipment.${column}:${shipmentId}`);
    await rows.shipment(owner, senderId, {
      ...publishedShipment(await rows.city(owner), await rows.city(owner), category),
      id: shipmentId,
      status: 'LOCKED',
      recipient_name_enc: await enc('recipient_name_enc', 'Ravi'),
      recipient_phone_enc: await enc(
        'recipient_phone_enc',
        `+9198${String(randomInt(10_000_000, 99_999_999))}`,
      ),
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
    const custody = worker.app.get(CustodyDeliveries, { strict: false });
    const { deliveryId } = await db.tx(() =>
      custody.createDelivery({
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
    return { bookingId, shipmentId, tripId, senderId, travelerId, deliveryId, method };
  };

  // --- reads -----------------------------------------------------------------------------------------------
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<T> => {
    const { rows: found } = await owner.query<T>(sql, params);
    if (found[0] === undefined) throw new Error(`no row: ${sql}`);
    return found[0];
  };
  const stage = (deliveryId: string, name: string) =>
    one<{
      id: string;
      attempts: number;
      locked_at: Date | null;
      verified_at: Date | null;
      verified_by_side: string | null;
      claimed_at: Date | null;
    }>(
      `SELECT id::text, attempts, locked_at, verified_at, verified_by_side, claimed_at FROM app.cur_handover_stage
        WHERE delivery_id = $1 AND stage = $2 ORDER BY round DESC LIMIT 1`,
      [deliveryId, name],
    );
  const codes = async (deliveryId: string, name: string): Promise<Record<string, string>> => {
    const { id } = await stage(deliveryId, name);
    const crypto = worker.app.get(Crypto);
    const found = await owner.query<{ id: string; side: string; code_enc: Buffer }>(
      `SELECT id::text, side, code_enc FROM app.cur_handover_code WHERE handover_stage_id = $1`,
      [id],
    );
    const out: Record<string, string> = {};
    for (const r of found.rows) {
      out[r.side] = (await crypto.decrypt(r.code_enc, codeAad(r.id))).toString('utf8');
    }
    return out;
  };
  const wrong = (code: string | undefined): string =>
    String((Number(code ?? '0') + 1) % 1_000_000).padStart(6, '0');
  const statuses = (s: Setup) =>
    one<{ delivery: string; booking: string; shipment: string }>(
      `SELECT d.status AS delivery, b.status AS booking, s.status AS shipment
         FROM app.cur_delivery d JOIN app.bkg_booking b ON b.id = d.booking_id
         JOIN app.shp_shipment s ON s.id = d.shipment_id WHERE d.id = $1`,
      [s.deliveryId],
    );
  const events = async (name: string, aggregateId: string): Promise<Record<string, unknown>[]> =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY id`,
        [name, aggregateId],
      )
    ).rows.map((r) => r.payload);
  const journals = async (rule: string, causeId: string): Promise<number> =>
    Number(
      (
        await one<{ n: string }>(
          `SELECT count(*)::text AS n FROM app.ldg_journal_entry WHERE rule = $1 AND cause_id = $2`,
          [rule, causeId],
        )
      ).n,
    );
  const postings = async (rule: string, causeId: string) =>
    (
      await owner.query<{ code: string; party: string | null; amount: string }>(
        `SELECT a.code, a.party_id::text AS party, p.amount_paise::text AS amount
           FROM app.ldg_journal_entry j JOIN app.ldg_posting p ON p.journal_entry_id = j.id
           JOIN app.ldg_account a ON a.id = p.account_id
          WHERE j.rule = $1 AND j.cause_id = $2 ORDER BY a.code`,
        [rule, causeId],
      )
    ).rows;
  const duesItems = async (bookingId: string) =>
    (
      await owner.query<{ source: string; amount_paise: number; person_id: string }>(
        `SELECT source, amount_paise, person_id::text FROM app.ldg_dues_item WHERE booking_id = $1`,
        [bookingId],
      )
    ).rows;
  const gross = async (personId: string) =>
    (
      await owner.query<{ fy: string; gross_paise: string }>(
        `SELECT fy, gross_paise::text FROM app.pay_person_fy_gross WHERE person_id = $1 ORDER BY fy`,
        [personId],
      )
    ).rows;

  // --- HTTP ------------------------------------------------------------------------------------------------
  const post = (
    userId: string,
    path: string,
    body: Record<string, unknown>,
    key: string = randomUUID(),
  ) =>
    request(server)
      .post(`/api/v1/deliveries/${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`)
      .set('Idempotency-Key', key)
      .send(body);
  const get = (userId: string, path: string) =>
    request(server)
      .get(`/api/v1/deliveries/${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`);
  /** The traveler enters the sender's pickup code (after the cash tap for a cash booking). */
  const pickUp = async (s: Setup): Promise<void> => {
    if (s.method === 'CASH_PICKUP') {
      const cash = await post(s.travelerId, `${s.deliveryId}/cash-received`, { stage: 'PICKUP' });
      expect(cash.status, JSON.stringify(cash.body)).toBe(200);
    }
    const c = await codes(s.deliveryId, 'PICKUP');
    const res = await post(s.travelerId, `${s.deliveryId}/pickup`, { code: c['COUNTERPARTY'] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  /** The delivery at its expected time (not early). */
  const onTime = (s: Setup) =>
    owner.query(`UPDATE app.cur_delivery SET expected_arrival_at = $2 WHERE id = $1`, [
      s.deliveryId,
      at(-HOUR),
    ]);
  const deliver = async (s: Setup) => {
    if (s.method === 'COD') {
      const cash = await post(s.travelerId, `${s.deliveryId}/cash-received`, {
        stage: 'DELIVERY',
      });
      expect(cash.status, JSON.stringify(cash.body)).toBe(200);
    }
    const c = await codes(s.deliveryId, 'DELIVERY');
    return post(s.travelerId, `${s.deliveryId}/deliver`, { code: c['COUNTERPARTY'] });
  };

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
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: appMetrics,
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await worker.close();
    await owner.end();
    await database.stop();
  });

  it('T-HND-01: the sender sees only the PICKUP counterparty code, the traveler only traveler codes; before the reveal → STATE_CONFLICT NOT_YET; each display logged; no-store', async () => {
    const s = await setup();
    const early = await get(s.senderId, `${s.deliveryId}/codes/PICKUP`);
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'NOT_YET' });

    await owner.query(
      `UPDATE app.cur_handover_stage SET seat_reveal_at = $2 WHERE delivery_id = $1`,
      [s.deliveryId, at(-MINUTE)],
    );
    const pickup = await codes(s.deliveryId, 'PICKUP');
    const delivery = await codes(s.deliveryId, 'DELIVERY');
    const sender = await get(s.senderId, `${s.deliveryId}/codes/PICKUP`);
    expect(sender.status, JSON.stringify(sender.body)).toBe(200);
    expect(sender.headers['cache-control']).toBe('no-store');
    expect(sender.body).toEqual({
      code: pickup['COUNTERPARTY'],
      stage: 'PICKUP',
      attemptsLeft: 5,
      locked: false,
    });
    const traveler = await get(s.travelerId, `${s.deliveryId}/codes/PICKUP`);
    expect((traveler.body as { code: string }).code).toBe(pickup['TRAVELER']);
    // DELIVERY: the traveler code only once the parcel is in transit; the sender holds no DELIVERY code.
    const notYet = await get(s.travelerId, `${s.deliveryId}/codes/DELIVERY`);
    expect(notYet.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'NOT_YET' });
    expect((await get(s.senderId, `${s.deliveryId}/codes/DELIVERY`)).status).toBe(404);
    const stranger = await signIn();
    expect((await get(stranger, `${s.deliveryId}/codes/PICKUP`)).status).toBe(404);

    await pickUp(s);
    const verified = await get(s.senderId, `${s.deliveryId}/codes/PICKUP`);
    expect(verified.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'VERIFIED' });
    const inTransit = await get(s.travelerId, `${s.deliveryId}/codes/DELIVERY`);
    expect((inTransit.body as { code: string }).code).toBe(delivery['TRAVELER']);

    const logged = await owner.query<{ viewer_actor_id: string; kind: string; purpose: string }>(
      `SELECT viewer_actor_id::text, kind, purpose FROM app.cur_sensitive_access
        WHERE delivery_id = $1 AND kind = 'CODE_DISPLAY' ORDER BY id`,
      [s.deliveryId],
    );
    expect(logged.rows.map((r) => r.viewer_actor_id).sort()).toEqual(
      [s.senderId, s.travelerId, s.travelerId].sort(),
    );
    expect(new Set(logged.rows.map((r) => `${r.kind}/${r.purpose}`))).toEqual(
      new Set(['CODE_DISPLAY/ui']),
    );
  });

  it("T-HND-02: the traveler enters the sender's code → IN_TRANSIT / IN_FULFILMENT / IN_DELIVERY; on a fresh booking the sender enters the traveler's code → the same (verified_by_side differs only)", async () => {
    const a = await setup();
    const ca = await codes(a.deliveryId, 'PICKUP');
    const byTraveler = await post(a.travelerId, `${a.deliveryId}/pickup`, {
      code: ca['COUNTERPARTY'],
    });
    expect(byTraveler.status, JSON.stringify(byTraveler.body)).toBe(200);
    expect(byTraveler.body).toEqual({
      bookingId: a.bookingId,
      deliveryId: a.deliveryId,
      stage: 'PICKUP',
      verifiedAt: clock.now().toISOString(),
      status: 'IN_TRANSIT',
    });
    expect(await statuses(a)).toEqual({
      delivery: 'IN_TRANSIT',
      booking: 'IN_FULFILMENT',
      shipment: 'IN_DELIVERY',
    });
    expect((await stage(a.deliveryId, 'PICKUP')).verified_by_side).toBe('COUNTERPARTY');
    expect(await events('marketplace.booking.picked_up', a.bookingId)).toEqual([
      expect.objectContaining({ bookingId: a.bookingId, status: 'IN_FULFILMENT' }),
    ]);
    const custodyEvents = await owner.query<{ type: string; actor_id: string; flags: string[] }>(
      `SELECT type, actor_id::text, flags FROM app.cur_custody_event WHERE delivery_id = $1`,
      [a.deliveryId],
    );
    expect(custodyEvents.rows).toEqual([{ type: 'PICKED_UP', actor_id: a.travelerId, flags: [] }]);

    const b = await setup();
    const cb = await codes(b.deliveryId, 'PICKUP');
    const bySender = await post(b.senderId, `${b.deliveryId}/pickup`, { code: cb['TRAVELER'] });
    expect(bySender.status, JSON.stringify(bySender.body)).toBe(200);
    expect(await statuses(b)).toEqual(await statuses(a));
    expect((await stage(b.deliveryId, 'PICKUP')).verified_by_side).toBe('TRAVELER');
    // Each side enters the other side's code: the sender's own code is refused.
    const c = await setup();
    const cc = await codes(c.deliveryId, 'PICKUP');
    const own = await post(c.senderId, `${c.deliveryId}/pickup`, { code: cc['COUNTERPARTY'] });
    expect(own.status).toBe(422);
    expect(own.body).toMatchObject({ code: 'CODE_INVALID', attemptsLeft: 4 });
  });

  it('T-HND-03: wrong codes from both sides count on one stage; at CFG-HANDOVER-CODE-MAX-ATTEMPTS → CODE_LOCKED and locked_out emitted once; each wrong guess counts with a fresh key, a replayed key counts nothing', async () => {
    const s = await setup();
    const c = await codes(s.deliveryId, 'PICKUP');
    const bad = wrong(
      c['COUNTERPARTY'] === wrong(c['TRAVELER']) ? c['TRAVELER'] : c['COUNTERPARTY'],
    );
    const badT = bad === c['TRAVELER'] || bad === c['COUNTERPARTY'] ? wrong(bad) : bad;
    const key = randomUUID();
    const first = await post(s.travelerId, `${s.deliveryId}/pickup`, { code: badT }, key);
    expect(first.status).toBe(422);
    expect(first.body).toMatchObject({ code: 'CODE_INVALID', attemptsLeft: 4 });
    // Same key: the stored 4xx, no second attempt.
    const replay = await post(s.travelerId, `${s.deliveryId}/pickup`, { code: badT }, key);
    expect(replay.body).toMatchObject({ code: 'CODE_INVALID', attemptsLeft: 4 });
    expect((await stage(s.deliveryId, 'PICKUP')).attempts).toBe(1);

    const left: number[] = [];
    for (const who of [s.senderId, s.travelerId, s.senderId]) {
      const res = await post(who, `${s.deliveryId}/pickup`, { code: badT });
      left.push((res.body as { attemptsLeft: number }).attemptsLeft);
    }
    expect(left).toEqual([3, 2, 1]);
    const last = await post(s.travelerId, `${s.deliveryId}/pickup`, { code: badT });
    expect(last.status).toBe(423);
    expect(last.body).toMatchObject({ code: 'CODE_LOCKED', regenerationsLeft: 3 });
    const locked = await stage(s.deliveryId, 'PICKUP');
    expect(locked.attempts).toBe(5);
    expect(locked.locked_at).not.toBeNull();
    // Even the right code is refused now, and counts nothing.
    const right = await post(s.travelerId, `${s.deliveryId}/pickup`, { code: c['COUNTERPARTY'] });
    expect(right.status).toBe(423);
    expect((await stage(s.deliveryId, 'PICKUP')).attempts).toBe(5);
    expect(await events('custody.handover.locked_out', s.deliveryId)).toEqual([
      { deliveryId: s.deliveryId, bookingId: s.bookingId, stage: 'PICKUP', round: 1 },
    ]);
    expect((await statuses(s)).delivery).toBe('PENDING_PICKUP');
    // No code in any error body or event.
    const bodies = JSON.stringify([first.body, last.body, right.body]);
    expect(bodies).not.toContain(c['COUNTERPARTY']);
    expect(bodies).not.toContain(c['TRAVELER']);
  });

  it('T-HND-03: wrong codes sent at once (both sides, fresh keys, repeated) → never more than CFG-HANDOVER-CODE-MAX-ATTEMPTS guesses are checked; attempts stop at the maximum, the round locks, locked_out once; the right code is refused afterwards', async () => {
    const MAX = 5;
    const PARALLEL = 12;
    for (let run = 0; run < 3; run++) {
      const s = await setup();
      const c = await codes(s.deliveryId, 'PICKUP');
      let bad = wrong(c['COUNTERPARTY']);
      while (bad === c['TRAVELER'] || bad === c['COUNTERPARTY']) bad = wrong(bad);
      const checkedBefore = metricsNamed(appMetrics, 'custody.handover.code_invalid_total').length;
      const answers = await Promise.all(
        Array.from({ length: PARALLEL }, (_, i) =>
          post(i % 2 === 0 ? s.travelerId : s.senderId, `${s.deliveryId}/pickup`, { code: bad }),
        ),
      );
      const checked =
        metricsNamed(appMetrics, 'custody.handover.code_invalid_total').length - checkedBefore;
      const statusesSeen = answers.map((a) => a.status).sort();
      expect(checked, JSON.stringify(statusesSeen)).toBeLessThanOrEqual(MAX);
      expect(statusesSeen.filter((x) => x === 422).length).toBeLessThanOrEqual(MAX - 1);
      expect(statusesSeen.every((x) => x === 422 || x === 423)).toBe(true);
      const locked = await stage(s.deliveryId, 'PICKUP');
      expect(locked.attempts).toBe(MAX);
      expect(locked.locked_at).not.toBeNull();
      expect(await events('custody.handover.locked_out', s.deliveryId)).toHaveLength(1);
      const right = await post(s.travelerId, `${s.deliveryId}/pickup`, { code: c['COUNTERPARTY'] });
      expect(right.status).toBe(423);
      expect((await statuses(s)).delivery).toBe('PENDING_PICKUP');
    }
  });

  it('T-HND-04: another user submitting a code → NOT_FOUND; the sender cannot submit the DELIVERY stage; an unknown delivery → NOT_FOUND', async () => {
    const s = await setup();
    const c = await codes(s.deliveryId, 'PICKUP');
    const stranger = await signIn();
    const res = await post(stranger, `${s.deliveryId}/pickup`, { code: c['COUNTERPARTY'] });
    expect(res.status).toBe(404);
    expect((await stage(s.deliveryId, 'PICKUP')).attempts).toBe(0);
    expect((await post(s.senderId, `${s.deliveryId}/deliver`, { code: '123456' })).status).toBe(
      404,
    );
    expect((await post(s.travelerId, `${randomUUID()}/pickup`, { code: '123456' })).status).toBe(
      404,
    );
    expect(
      (await post(stranger, `${s.deliveryId}/cash-received`, { stage: 'PICKUP' })).status,
    ).toBe(404);
  });

  it('T-HND-05: a correct re-submission with a new key → the original success, one transition, one posting', async () => {
    const s = await setup('CASH_PICKUP');
    await post(s.travelerId, `${s.deliveryId}/cash-received`, { stage: 'PICKUP' }).expect(200);
    const c = await codes(s.deliveryId, 'PICKUP');
    const first = await post(s.travelerId, `${s.deliveryId}/pickup`, { code: c['COUNTERPARTY'] });
    expect(first.status).toBe(200);
    clock.advance(MINUTE);
    const again = await post(s.travelerId, `${s.deliveryId}/pickup`, { code: c['COUNTERPARTY'] });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    // The other side's code on the verified stage: also the original success; a wrong one → STATE_CONFLICT.
    const sender = await post(s.senderId, `${s.deliveryId}/pickup`, { code: c['TRAVELER'] });
    expect(sender.body).toEqual(first.body);
    const stale = await post(s.senderId, `${s.deliveryId}/pickup`, { code: wrong(c['TRAVELER']) });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'VERIFIED' });
    expect(await journals('E8', s.deliveryId)).toBe(1);
    expect(await events('marketplace.booking.picked_up', s.bookingId)).toHaveLength(1);
    const transitions = await owner.query(
      `SELECT 1 FROM app.bkg_state_event WHERE aggregate_id = $1 AND to_status = 'IN_FULFILMENT'`,
      [s.bookingId],
    );
    expect(transitions.rowCount).toBe(1);
    expect((await stage(s.deliveryId, 'PICKUP')).attempts).toBe(0);
  });

  it('T-HND-06: traveler and sender submit correct codes concurrently → both 200, one PICKED_UP event, one E8', async () => {
    for (let i = 0; i < 3; i++) {
      const s = await setup('CASH_PICKUP');
      await post(s.travelerId, `${s.deliveryId}/cash-received`, { stage: 'PICKUP' }).expect(200);
      const c = await codes(s.deliveryId, 'PICKUP');
      const [a, b] = await Promise.all([
        post(s.travelerId, `${s.deliveryId}/pickup`, { code: c['COUNTERPARTY'] }),
        post(s.senderId, `${s.deliveryId}/pickup`, { code: c['TRAVELER'] }),
      ]);
      expect([a.status, b.status], JSON.stringify([a.body, b.body])).toEqual([200, 200]);
      expect(a.body).toEqual(b.body);
      const picked = await owner.query(
        `SELECT 1 FROM app.cur_custody_event WHERE delivery_id = $1 AND type = 'PICKED_UP'`,
        [s.deliveryId],
      );
      expect(picked.rowCount).toBe(1);
      expect(await journals('E8', s.deliveryId)).toBe(1);
      expect(await duesItems(s.bookingId)).toHaveLength(1);
      expect(await gross(s.travelerId)).toEqual([
        { fy: financialYearIst(clock.now()), gross_paise: String(EARNING) },
      ]);
    }
  });

  it('T-HND-06: verify racing a counterparty regenerate → no deadlock, the old code never verifies; the new code then verifies once', async () => {
    const s = await setup();
    const round = await stage(s.deliveryId, 'PICKUP');
    await owner.query(
      `UPDATE app.cur_handover_stage SET attempts = 5, locked_at = $2 WHERE id = $1`,
      [round.id, clock.now()],
    );
    const old = await codes(s.deliveryId, 'PICKUP');
    clock.advance(31_000);
    const asked = await post(s.senderId, `${s.deliveryId}/codes/PICKUP/regenerate`, {});
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const otpId = (asked.body as { otpId: string }).otpId;
    const otpCode = messaging.last()?.code ?? '';
    const [regen, verify] = await Promise.all([
      post(s.senderId, `${s.deliveryId}/codes/PICKUP/regenerate`, { otpId, otpCode }),
      post(s.travelerId, `${s.deliveryId}/pickup`, { code: old['COUNTERPARTY'] }),
    ]);
    expect(regen.status, JSON.stringify(regen.body)).toBe(200);
    // Before the regenerate: still locked; after it: the old code is simply wrong (one attempt counted).
    expect([423, 422], JSON.stringify(verify.body)).toContain(verify.status);
    const fresh = await codes(s.deliveryId, 'PICKUP');
    expect(fresh['COUNTERPARTY']).not.toBe(old['COUNTERPARTY']);
    expect((await statuses(s)).delivery).toBe('PENDING_PICKUP');
    const ok = await post(s.travelerId, `${s.deliveryId}/pickup`, { code: fresh['COUNTERPARTY'] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await statuses(s)).delivery).toBe('IN_TRANSIT');
  });

  it('T-HND-07: traveler RESTRICTED or KYC not VERIFIED → PICKUP_BLOCKED_ACCOUNT; sender RESTRICTED → pickup succeeds; sender SUSPENDED → blocked; OP-4: a DUES-only restriction opened after the booking was confirmed does not block; delivery never checks', async () => {
    const restrict = async (userId: string, reason: string, openedAt: Date) => {
      await owner.query(
        `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
         VALUES ($1, $2, $3, $4, $2, 'SYSTEM')`,
        [randomUUID(), openedAt, userId, reason],
      );
      await owner.query(`UPDATE app.idn_user SET status = 'RESTRICTED' WHERE id = $1`, [userId]);
    };
    const attempt = async (s: Setup) => {
      const c = await codes(s.deliveryId, 'PICKUP');
      return post(s.travelerId, `${s.deliveryId}/pickup`, { code: c['COUNTERPARTY'] });
    };

    // Traveler restricted for RELIABILITY → blocked, no attempt used.
    const a = await setup();
    await restrict(a.travelerId, 'RELIABILITY', clock.now());
    const blocked = await attempt(a);
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ code: 'PICKUP_BLOCKED_ACCOUNT' });
    expect(JSON.stringify(blocked.body)).not.toContain('RELIABILITY');
    expect((await stage(a.deliveryId, 'PICKUP')).attempts).toBe(0);

    // Traveler KYC REVERIFY_REQUIRED → blocked.
    const b = await setup();
    await owner.query(`UPDATE app.kyc_record SET status = 'REVERIFY_REQUIRED' WHERE user_id = $1`, [
      b.travelerId,
    ]);
    expect((await attempt(b)).body).toMatchObject({ code: 'PICKUP_BLOCKED_ACCOUNT' });

    // Sender RESTRICTED → allowed; sender SUSPENDED → blocked.
    const c = await setup();
    await restrict(c.senderId, 'DUES', clock.now());
    expect((await attempt(c)).status).toBe(200);
    const d = await setup();
    await owner.query(`UPDATE app.idn_user SET status = 'SUSPENDED' WHERE id = $1`, [d.senderId]);
    expect((await attempt(d)).body).toMatchObject({ code: 'PICKUP_BLOCKED_ACCOUNT' });

    // OP-4: DUES only, opened after confirmation → allowed; opened before → blocked; DUES + another reason → blocked.
    const e = await setup('CASH_PICKUP');
    clock.advance(MINUTE);
    await restrict(e.travelerId, 'DUES', clock.now());
    await post(e.travelerId, `${e.deliveryId}/cash-received`, { stage: 'PICKUP' }).expect(200);
    expect((await attempt(e)).status).toBe(200);
    const traveler = await signIn();
    await restrict(traveler, 'DUES', clock.now());
    clock.advance(MINUTE);
    const f = await setup('ONLINE', { travelerId: traveler });
    expect((await attempt(f)).body).toMatchObject({ code: 'PICKUP_BLOCKED_ACCOUNT' });
    const g = await setup();
    clock.advance(MINUTE);
    await restrict(g.travelerId, 'DUES', clock.now());
    await restrict(g.travelerId, 'RISK', clock.now());
    expect((await attempt(g)).body).toMatchObject({ code: 'PICKUP_BLOCKED_ACCOUNT' });

    // Delivery (and return) never check the account (BR-41): the restricted traveler of `e` delivers.
    await restrict(e.travelerId, 'RISK', clock.now());
    await onTime(e);
    const delivered = await deliver(e);
    expect(delivered.status, JSON.stringify(delivered.body)).toBe(200);
  });

  it('T-HND-09: a submission with claimedAt 40 min old → custody at server time, claimed_at kept, flags OFFLINE + LATE_SYNC, sync_overdue(LATE_VERIFICATION); a future claimedAt is clamped', async () => {
    const s = await setup();
    const c = await codes(s.deliveryId, 'PICKUP');
    const claimed = at(-40 * MINUTE);
    const res = await post(s.travelerId, `${s.deliveryId}/pickup`, {
      code: c['COUNTERPARTY'],
      claimedAt: claimed.toISOString(),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as { verifiedAt: string }).verifiedAt).toBe(clock.now().toISOString());
    const round = await stage(s.deliveryId, 'PICKUP');
    expect(round.claimed_at).toEqual(claimed);
    const event = await one<{ flags: string[]; claimed_at: Date; verified_at: Date }>(
      `SELECT flags, claimed_at, verified_at FROM app.cur_custody_event WHERE delivery_id = $1`,
      [s.deliveryId],
    );
    expect(event).toEqual({
      flags: ['OFFLINE', 'LATE_SYNC'],
      claimed_at: claimed,
      verified_at: clock.now(),
    });
    expect(await events('custody.delivery.sync_overdue', s.deliveryId)).toEqual([
      {
        deliveryId: s.deliveryId,
        bookingId: s.bookingId,
        stage: 'PICKUP',
        cause: 'LATE_VERIFICATION',
      },
    ]);

    const t = await setup();
    const ct = await codes(t.deliveryId, 'PICKUP');
    await post(t.travelerId, `${t.deliveryId}/pickup`, {
      code: ct['COUNTERPARTY'],
      claimedAt: at(10 * MINUTE).toISOString(),
    }).expect(200);
    expect((await stage(t.deliveryId, 'PICKUP')).claimed_at).toEqual(clock.now());
    expect(await events('custody.delivery.sync_overdue', t.deliveryId)).toEqual([]);
  });

  it('T-HND-10: online delivery before expected − tolerance → flag, early_delivered, EARLY_DELIVERY hold and the new ESCROW item ON_HOLD; cash/COD → RISK person hold; one EARLY_DELIVERY review item per delivery (backoffice, P6-05)', async () => {
    const s = await setup();
    await pickUp(s);
    const res = await deliver(s); // expected arrival is ~1 day away
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const d = await one<{ early_delivery_flag: boolean; expected_arrival_at: Date }>(
      `SELECT early_delivery_flag, expected_arrival_at FROM app.cur_delivery WHERE id = $1`,
      [s.deliveryId],
    );
    expect(d.early_delivery_flag).toBe(true);
    expect(await events('custody.delivery.early_delivered', s.deliveryId)).toEqual([
      {
        deliveryId: s.deliveryId,
        bookingId: s.bookingId,
        expectedArrivalAt: d.expected_arrival_at.toISOString(),
        verifiedAt: clock.now().toISOString(),
      },
    ]);
    const hold = await one<{ type: string; target_type: string; source_ref: string }>(
      `SELECT type, target_type, source_ref FROM app.pay_hold WHERE target_id = $1`,
      [s.bookingId],
    );
    expect(hold).toEqual({
      type: 'EARLY_DELIVERY',
      target_type: 'BOOKING',
      source_ref: `early:${s.deliveryId}`,
    });
    const item = await one<{ status: string; funding: string }>(
      `SELECT status, funding FROM app.pay_payable_item WHERE booking_id = $1`,
      [s.bookingId],
    );
    expect(item).toEqual({ status: 'ON_HOLD', funding: 'ESCROW' });
    const flags = await one<{ flags: string[] }>(
      `SELECT flags FROM app.cur_custody_event WHERE delivery_id = $1 AND type = 'DELIVERED'`,
      [s.deliveryId],
    );
    expect(flags.flags).toEqual(['EARLY_DELIVERY']);

    const cod = await setup('COD');
    await pickUp(cod);
    expect((await deliver(cod)).status).toBe(200);
    const risk = await one<{ type: string; target_type: string }>(
      `SELECT type, target_type FROM app.pay_hold WHERE target_id = $1`,
      [cod.travelerId],
    );
    expect(risk).toEqual({ type: 'RISK', target_type: 'PERSON' });

    // P6-05 (custody spec §8.6): backoffice opens one EARLY_DELIVERY item per delivery, with delivery and booking.
    await worker.drain(['backoffice']);
    for (const x of [s, cod]) {
      const { rows: items } = await owner.query<{ booking_id: string; status: string }>(
        `SELECT booking_id::text, status FROM app.ops_review_item WHERE type = 'EARLY_DELIVERY' AND delivery_id = $1`,
        [x.deliveryId],
      );
      expect(items).toEqual([{ booking_id: x.bookingId, status: 'OPEN' }]);
    }
  });

  it('T-HND-11: seeded RETURN stage: the sender’s code entered by the traveler → RETURNED, shipment CLOSED, return plan DONE; account status not checked', async () => {
    const s = await setup();
    await pickUp(s);
    const db = worker.app.get(Db);
    const handoverCodes = worker.app.get(HandoverCodes, { strict: false });
    const stageId = randomUUID();
    await owner.query(
      `INSERT INTO app.cur_handover_stage
         (id, created_at, updated_at, delivery_id, stage, round, seat_reveal_at, window_starts_at, sync_due_at)
       VALUES ($1, $2, $2, $3, 'RETURN', 1, $2, $2, $4)`,
      [stageId, clock.now(), s.deliveryId, at(HOUR)],
    );
    await db.tx(() => handoverCodes.create(stageId, clock.now()));
    await owner.query(`UPDATE app.cur_delivery SET status = 'RETURN_IN_TRANSIT' WHERE id = $1`, [
      s.deliveryId,
    ]);
    await owner.query(`UPDATE app.bkg_booking SET return_plan_status = 'ACTIVE' WHERE id = $1`, [
      s.bookingId,
    ]);
    await owner.query(`UPDATE app.idn_user SET status = 'SUSPENDED' WHERE id = $1`, [s.senderId]);
    const c = await codes(s.deliveryId, 'RETURN');
    const res = await post(s.travelerId, `${s.deliveryId}/return-handover`, {
      code: c['COUNTERPARTY'],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ stage: 'RETURN', status: 'RETURNED' });
    expect(await statuses(s)).toEqual({
      delivery: 'RETURNED',
      booking: 'IN_FULFILMENT',
      shipment: 'CLOSED',
    });
    const plan = await one<{ return_plan_status: string }>(
      `SELECT return_plan_status FROM app.bkg_booking WHERE id = $1`,
      [s.bookingId],
    );
    expect(plan.return_plan_status).toBe('DONE');
    // Without a RETURN stage the route is a state conflict.
    const t = await setup();
    const none = await post(t.travelerId, `${t.deliveryId}/return-handover`, { code: '123456' });
    expect(none.status).toBe(409);
  });

  it('T-CSH-01: cash pickup without confirmation → CASH_NOT_CONFIRMED, no attempt used; cash-received posts nothing and notifies once; with it → E8 once (C + G, CASH_COMMISSION), money.dues.changed + item_created', async () => {
    const s = await setup('CASH_PICKUP');
    const c = await codes(s.deliveryId, 'PICKUP');
    const early = await post(s.senderId, `${s.deliveryId}/pickup`, { code: c['TRAVELER'] });
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ code: 'CASH_NOT_CONFIRMED' });
    expect((await stage(s.deliveryId, 'PICKUP')).attempts).toBe(0);
    // A wrong code before the cash is also refused as CASH_NOT_CONFIRMED: no attempt counted.
    await post(s.travelerId, `${s.deliveryId}/pickup`, { code: wrong(c['COUNTERPARTY']) });
    expect((await stage(s.deliveryId, 'PICKUP')).attempts).toBe(0);

    // Only the traveler, only the right stage for the method.
    expect(
      (await post(s.senderId, `${s.deliveryId}/cash-received`, { stage: 'PICKUP' })).status,
    ).toBe(404);
    const wrongStage = await post(s.travelerId, `${s.deliveryId}/cash-received`, {
      stage: 'DELIVERY',
    });
    expect(wrongStage.status).toBe(409);
    const cash = await post(s.travelerId, `${s.deliveryId}/cash-received`, { stage: 'PICKUP' });
    expect(cash.status, JSON.stringify(cash.body)).toBe(200);
    expect(cash.body).toEqual({
      deliveryId: s.deliveryId,
      stage: 'PICKUP',
      amountPaise: PRICE,
      confirmedAt: clock.now().toISOString(),
    });
    await post(s.travelerId, `${s.deliveryId}/cash-received`, { stage: 'PICKUP' }).expect(200);
    expect(await events('marketplace.cash.confirmed', s.bookingId)).toEqual([
      {
        bookingId: s.bookingId,
        deliveryId: s.deliveryId,
        stage: 'PICKUP',
        amountPaise: PRICE,
        senderId: s.senderId,
        travelerId: s.travelerId,
      },
    ]);
    expect(await duesItems(s.bookingId)).toEqual([]);
    expect(await journals('E8', s.deliveryId)).toBe(0);

    const res = await post(s.senderId, `${s.deliveryId}/pickup`, { code: c['TRAVELER'] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await duesItems(s.bookingId)).toEqual([
      { source: 'CASH_COMMISSION', amount_paise: COMMISSION + GST, person_id: s.travelerId },
    ]);
    expect(await postings('E8', s.deliveryId)).toEqual([
      { code: 'commission_revenue', party: null, amount: String(-COMMISSION) },
      { code: 'gst_payable', party: null, amount: String(-GST) },
      { code: 'traveler_dues_receivable', party: s.travelerId, amount: String(COMMISSION + GST) },
    ]);
    const changed = await owner.query(
      `SELECT 1 FROM app.plt_outbox WHERE event_name IN ('money.dues.changed', 'money.dues.item_created')
          AND payload->>'personId' = $1`,
      [s.travelerId],
    );
    expect(changed.rowCount).toBe(2);
  });

  it('T-CSH-02: COD delivery → E9 once; online delivery → E2 lines and one ESCROW payable item PENDING_WINDOW; cash-at-pickup delivery → no posting; dispute window from the verification time', async () => {
    const cod = await setup('COD');
    await pickUp(cod);
    expect(await journals('E8', cod.deliveryId)).toBe(0);
    await onTime(cod);
    const c = await codes(cod.deliveryId, 'DELIVERY');
    const noCash = await post(cod.travelerId, `${cod.deliveryId}/deliver`, {
      code: c['COUNTERPARTY'],
    });
    expect(noCash.body).toMatchObject({ code: 'CASH_NOT_CONFIRMED' });
    const res = await deliver(cod);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ stage: 'DELIVERY', status: 'DELIVERED' });
    expect(await journals('E9', cod.deliveryId)).toBe(1);
    expect(await duesItems(cod.bookingId)).toEqual([
      { source: 'CASH_COMMISSION', amount_paise: COMMISSION + GST, person_id: cod.travelerId },
    ]);
    expect(await statuses(cod)).toEqual({
      delivery: 'DELIVERED',
      booking: 'IN_FULFILMENT',
      shipment: 'CLOSED',
    });
    const booking = await one<{ dispute_window_ends_at: Date }>(
      `SELECT dispute_window_ends_at FROM app.bkg_booking WHERE id = $1`,
      [cod.bookingId],
    );
    expect(booking.dispute_window_ends_at).toEqual(at(48 * HOUR));
    const d = await one<{
      terminal_at: Date;
      recipient_link_expires_at: Date;
      early_delivery_flag: boolean;
    }>(
      `SELECT terminal_at, recipient_link_expires_at, early_delivery_flag FROM app.cur_delivery WHERE id = $1`,
      [cod.deliveryId],
    );
    expect(d).toEqual({
      terminal_at: clock.now(),
      recipient_link_expires_at: at(7 * DAY),
      early_delivery_flag: false,
    });
    expect(await events('marketplace.booking.delivered', cod.bookingId)).toHaveLength(1);

    const online = await setup('ONLINE');
    await pickUp(online);
    await onTime(online);
    expect((await deliver(online)).status).toBe(200);
    expect(await postings('E2', online.deliveryId)).toEqual([
      { code: 'commission_revenue', party: null, amount: String(-COMMISSION) },
      { code: 'customer_funds_held', party: null, amount: String(PRICE) },
      { code: 'gst_payable', party: null, amount: String(-GST) },
      { code: 'traveler_earnings_pending', party: online.travelerId, amount: String(-EARNING) },
    ]);
    const items = await owner.query<{
      person_id: string;
      source: string;
      funding: string;
      status: string;
      amount_paise: number;
    }>(
      `SELECT person_id::text, source, funding, status, amount_paise FROM app.pay_payable_item WHERE booking_id = $1`,
      [online.bookingId],
    );
    expect(items.rows).toEqual([
      {
        person_id: online.travelerId,
        source: 'EARNING',
        funding: 'ESCROW',
        status: 'PENDING_WINDOW',
        amount_paise: EARNING,
      },
    ]);
    expect(await journals('E9', online.deliveryId)).toBe(0);

    const cash = await setup('CASH_PICKUP');
    await pickUp(cash);
    await onTime(cash);
    expect((await deliver(cash)).status).toBe(200);
    expect(await journals('E8', cash.deliveryId)).toBe(1);
    expect(await journals('E9', cash.deliveryId)).toBe(0);
    expect(await journals('E2', cash.deliveryId)).toBe(0);
    expect(await duesItems(cash.bookingId)).toHaveLength(1);
  });

  it('T-FYG-01: cash pickup, online delivery and COD delivery each add earning_paise once to (traveler, FY in IST); a retry (same key, new key) adds nothing; FY boundary 31 Mar 23:59 IST', async () => {
    expect(financialYearIst(new Date('2027-03-31T18:29:59Z'))).toBe('2026-27'); // 23:59:59 IST
    expect(financialYearIst(new Date('2027-03-31T18:30:00Z'))).toBe('2027-28'); // 00:00 IST 1 Apr
    expect(financialYearIst(new Date('2026-04-01T00:00:00+05:30'))).toBe('2026-27');
    expect(financialYearIst(new Date('2026-03-31T23:59:00+05:30'))).toBe('2025-26');

    const traveler = await signIn();
    const fy = financialYearIst(clock.now());
    const cash = await setup('CASH_PICKUP', { travelerId: traveler });
    await pickUp(cash);
    expect(await gross(traveler)).toEqual([{ fy, gross_paise: String(EARNING) }]);
    // Retries of the pickup: same key (stored response) and a new key (ALREADY_VERIFIED).
    const c = await codes(cash.deliveryId, 'PICKUP');
    const key = randomUUID();
    await post(traveler, `${cash.deliveryId}/pickup`, { code: c['COUNTERPARTY'] }, key).expect(200);
    await post(traveler, `${cash.deliveryId}/pickup`, { code: c['COUNTERPARTY'] }, key).expect(200);
    expect(await gross(traveler)).toEqual([{ fy, gross_paise: String(EARNING) }]);
    // Cash-at-pickup delivery is not an earning event.
    await onTime(cash);
    await deliver(cash);
    expect(await gross(traveler)).toEqual([{ fy, gross_paise: String(EARNING) }]);

    const online = await setup('ONLINE', { travelerId: traveler, shiftDays: 2 });
    await pickUp(online); // online pickup: no earning event
    expect(await gross(traveler)).toEqual([{ fy, gross_paise: String(EARNING) }]);
    await onTime(online);
    await deliver(online);
    const cod = await setup('COD', { travelerId: traveler, shiftDays: 4 });
    await pickUp(cod);
    await onTime(cod);
    await deliver(cod);
    const dc = await codes(cod.deliveryId, 'DELIVERY');
    await post(traveler, `${cod.deliveryId}/deliver`, { code: dc['COUNTERPARTY'] }).expect(200);
    expect(await gross(traveler)).toEqual([{ fy, gross_paise: String(3 * EARNING) }]);
  });

  it('exception report (custody OP-18, HAND-012): the traveler reports loss in transit → EXCEPTION with the cause, encrypted report, custody event, exception_opened with reportId; not in transit → STATE_CONFLICT; sender → NOT_FOUND; bad evidence → VALIDATION_FAILED', async () => {
    const s = await setup();
    const before = await post(s.travelerId, `${s.deliveryId}/exception-report`, {
      type: 'LOSS_REPORTED',
      description: 'Bag stolen at the depot',
    });
    expect(before.status).toBe(409);
    await pickUp(s);
    const description = 'The bag was taken from the rack while I slept';
    expect(
      (
        await post(s.senderId, `${s.deliveryId}/exception-report`, {
          type: 'LOSS_REPORTED',
          description,
        })
      ).status,
    ).toBe(404);
    const badEvidence = await post(s.travelerId, `${s.deliveryId}/exception-report`, {
      type: 'DAMAGE_REPORTED',
      description,
      evidenceIds: [randomUUID()],
    });
    expect(badEvidence.status).toBe(400);
    expect(badEvidence.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    const res = await post(s.travelerId, `${s.deliveryId}/exception-report`, {
      type: 'LOSS_REPORTED',
      description,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { reportId } = res.body as { reportId: string };
    expect(res.body).toEqual({
      deliveryId: s.deliveryId,
      reportId,
      status: 'EXCEPTION',
      cause: 'LOSS_REPORTED',
    });
    const d = await one<{ status: string; exception_cause: string }>(
      `SELECT status, exception_cause FROM app.cur_delivery WHERE id = $1`,
      [s.deliveryId],
    );
    expect(d).toEqual({ status: 'EXCEPTION', exception_cause: 'LOSS_REPORTED' });
    const stored = await one<{ description_enc: Buffer; reported_by_user_id: string }>(
      `SELECT description_enc, reported_by_user_id::text FROM app.cur_exception_report WHERE id = $1`,
      [reportId],
    );
    expect(stored.reported_by_user_id).toBe(s.travelerId);
    expect(stored.description_enc.toString('utf8')).not.toContain('rack');
    const plain = await worker.app
      .get(Crypto)
      .decrypt(stored.description_enc, exceptionReportAad(reportId));
    expect(plain.toString('utf8')).toBe(description);
    const view = await worker.app.get(CustodyReports, { strict: false }).getException(reportId);
    expect(view).toMatchObject({ deliveryId: s.deliveryId, cause: 'LOSS_REPORTED', description });
    expect(await events('custody.delivery.exception_opened', s.deliveryId)).toEqual([
      { deliveryId: s.deliveryId, bookingId: s.bookingId, cause: 'LOSS_REPORTED', reportId },
    ]);
    const custodyEvent = await owner.query(
      `SELECT 1 FROM app.cur_custody_event WHERE delivery_id = $1 AND type = 'EXCEPTION_OPENED'`,
      [s.deliveryId],
    );
    expect(custodyEvent.rowCount).toBe(1);
    // The delivery code can no longer be entered.
    const c = await codes(s.deliveryId, 'DELIVERY');
    const late = await post(s.travelerId, `${s.deliveryId}/deliver`, { code: c['COUNTERPARTY'] });
    expect(late.status).toBe(409);
  });
});
