// Pending-sync reports and handover claims (Plan P6-04; custody spec §7, §21 T-PND-01 … 06, OP-10, OP-11; arch §8.9;
// PD-27; HAND-004 AC 6). Bookings are inserted as rows (owner); deliveries are created through the custody contract on
// the worker's modules; reports, handovers and claims run over HTTP in the app (api_rw) for parties signed in with a
// WhatsApp OTP; `marketplace.sweep-pending-reports` runs through the kernel sweep on the worker. Each test opens the
// stage's sync window by moving `window_starts_at` / `sync_due_at` around the test clock.
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENTS, SHORT_CODE_ALPHABET } from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { codeAad } from '../../src/modules/custody/application/handover-codes.js';
import { CustodyDeliveries, CustodyHandover } from '../../src/modules/custody/contracts/index.js';
import { PendingReportSweeper } from '../../src/modules/marketplace/booking/application/pending-reports.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Sweep } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';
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

describe('pending-sync reports and handover claims (P6-04)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let category: string;
  const clock = new TestClock('2027-01-01T00:00:00Z');
  const messaging = new FakeMessagingAdapter();
  const workerMetrics: string[] = [];
  const tokens = new Map<string, string>();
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
      metricLines: workerMetrics,
    });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await worker.close();
    await owner.end();
    await database.stop();
  });

  // --- P6-04 helpers -------------------------------------------------------------------------------------
  const SWEEPER = 'marketplace.sweep-pending-reports';
  /** Opens a stage's sync window around the test clock: window from `startMs`, deadline at `dueMs`. */
  const openWindow = (
    deliveryId: string,
    name: string,
    startMs = -5 * MINUTE,
    dueMs = 20 * MINUTE,
  ) =>
    owner.query(
      `UPDATE app.cur_handover_stage SET window_starts_at = $3, sync_due_at = $4 WHERE delivery_id = $1 AND stage = $2`,
      [deliveryId, name, at(startMs), at(dueMs)],
    );
  const cancel = (userId: string, bookingId: string, key: string = randomUUID()) =>
    request(server)
      .post(`/api/v1/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`)
      .set('Idempotency-Key', key)
      .send({});
  const reports = async (bookingId: string) =>
    (
      await owner.query<{
        id: string;
        type: string;
        stage: string;
        status: string;
        apply_at: Date;
      }>(
        `SELECT id::text, type, stage, status, apply_at FROM app.bkg_pending_report WHERE booking_id = $1 ORDER BY id`,
        [bookingId],
      )
    ).rows;
  const stageRow = (deliveryId: string, name: string) =>
    one<{
      report_pending_at: Date | null;
      sync_due_at: Date;
      claimed_at: Date | null;
      verified_at: Date | null;
    }>(
      `SELECT report_pending_at, sync_due_at, claimed_at, verified_at FROM app.cur_handover_stage
        WHERE delivery_id = $1 AND stage = $2 ORDER BY round DESC LIMIT 1`,
      [deliveryId, name],
    );
  const causes = async (bookingId: string): Promise<string[]> =>
    (
      await owner.query<{ cause: string }>(
        `SELECT cause FROM app.bkg_state_event WHERE aggregate_id = $1 ORDER BY id`,
        [bookingId],
      )
    ).rows.map((r) => r.cause);
  const inApp = async (template: string, bookingId: string): Promise<string[]> =>
    (
      await owner.query<{ user_id: string }>(
        `SELECT user_id::text FROM app.ntf_notification
          WHERE template_code = $1 AND channel = 'IN_APP' AND params->>'bookingId' = $2 ORDER BY user_id`,
        [template, bookingId],
      )
    ).rows.map((r) => r.user_id);
  const sweep = () => worker.app.get(Sweep).run(worker.app.get(PendingReportSweeper));
  const lease = async (id: string): Promise<Date | null> =>
    (
      await owner.query<{ claimed_until: Date }>(
        `SELECT claimed_until FROM app.plt_sweep_lease WHERE sweeper = $1 AND entity_id = $2`,
        [SWEEPER, id],
      )
    ).rows[0]?.claimed_until ?? null;
  const metric = (name: string) =>
    workerMetrics.map((l) => JSON.parse(l) as Record<string, unknown>).filter((m) => name in m);
  /** The traveler's pickup code entered offline at `claimedAt`, submitted now. */
  const offlinePickup = async (s: Setup, claimedAt: Date, key: string = randomUUID()) => {
    const c = await codes(s.deliveryId, 'PICKUP');
    return post(
      s.travelerId,
      `${s.deliveryId}/pickup`,
      { code: c['COUNTERPARTY'], claimedAt: claimedAt.toISOString() },
      key,
    );
  };

  it('T-PND-01: sender cancel / traveler cancel / traveler-no-show / sender-no-show inside the window → 202 PENDING_SYNC, one report per type (a repeat returns it), report_pending_at set, REPORT_HELD to both; before the window → STATE_CONFLICT NOT_YET (cancel: CANCEL_NOT_ALLOWED); after the deadline → CANCEL_NOT_ALLOWED', async () => {
    const s = await setup();
    await openWindow(s.deliveryId, 'PICKUP');
    const { sync_due_at: due } = await stageRow(s.deliveryId, 'PICKUP');

    const held = await cancel(s.senderId, s.bookingId);
    expect(held.status, JSON.stringify(held.body)).toBe(202);
    expect(held.body).toEqual({
      status: 'PENDING_SYNC',
      pendingReportId: expect.any(String) as string,
      bookingId: s.bookingId,
      type: 'SENDER_CANCEL',
      applyAt: due.toISOString(),
    });
    const id = (held.body as { pendingReportId: string }).pendingReportId;
    // a repeat with a new key (the other phone, a retry) → the same report; the same key → the stored 202
    const again = await cancel(s.senderId, s.bookingId);
    expect(again.status).toBe(202);
    expect((again.body as { pendingReportId: string }).pendingReportId).toBe(id);

    const travelerNoShow = await post(s.senderId, `${s.deliveryId}/traveler-no-show`, {});
    expect(travelerNoShow.status, JSON.stringify(travelerNoShow.body)).toBe(202);
    expect(travelerNoShow.body).toMatchObject({ status: 'PENDING_SYNC', type: 'TRAVELER_NO_SHOW' });
    const senderNoShow = await post(s.travelerId, `${s.deliveryId}/sender-no-show`, {});
    expect(senderNoShow.status).toBe(202);
    const travelerCancel = await cancel(s.travelerId, s.bookingId);
    expect(travelerCancel.status).toBe(202);
    expect(travelerCancel.body).toMatchObject({ type: 'TRAVELER_CANCEL' });

    // the wrong party → NOT_FOUND; the booking's stage is not DELIVERY yet → STATE_CONFLICT
    expect((await post(s.travelerId, `${s.deliveryId}/traveler-no-show`, {})).status).toBe(404);
    expect((await post(s.senderId, `${s.deliveryId}/sender-no-show`, {})).status).toBe(404);
    const stranger = await signIn();
    expect((await post(stranger, `${s.deliveryId}/traveler-no-show`, {})).status).toBe(404);
    const missedEarly = await post(s.travelerId, `${s.deliveryId}/recipient-missed`, {});
    expect(missedEarly.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'CONFIRMED' });

    const held4 = await reports(s.bookingId);
    expect(held4.map((r) => r.type).sort()).toEqual(
      ['SENDER_CANCEL', 'SENDER_NO_SHOW', 'TRAVELER_CANCEL', 'TRAVELER_NO_SHOW'].sort(),
    );
    expect(new Set(held4.map((r) => `${r.stage}/${r.status}/${r.apply_at.toISOString()}`))).toEqual(
      new Set([`PICKUP/PENDING/${due.toISOString()}`]),
    );
    expect((await stageRow(s.deliveryId, 'PICKUP')).report_pending_at).not.toBeNull();
    expect((await statuses(s)).booking).toBe('CONFIRMED');
    expect((await causes(s.bookingId)).filter((c) => c.startsWith('REPORT_HELD:')).length).toBe(4);
    const heldEvents = await events('marketplace.pending_report.held', s.bookingId);
    expect(heldEvents).toHaveLength(4);
    expect(heldEvents[0]).toEqual({
      pendingReportId: id,
      bookingId: s.bookingId,
      type: 'SENDER_CANCEL',
      applyAt: due.toISOString(),
      senderId: s.senderId,
      travelerId: s.travelerId,
    });
    await worker.drain(['comms']);
    const both = [s.senderId, s.travelerId].sort();
    expect(await inApp('REPORT_HELD', s.bookingId)).toEqual(
      [...both, ...both, ...both, ...both].sort(),
    );

    // before the window: no-show → STATE_CONFLICT NOT_YET, cancel → CANCEL_NOT_ALLOWED (P7-02 applies it at once)
    const early = await setup();
    const notYet = await post(early.senderId, `${early.deliveryId}/traveler-no-show`, {});
    expect(notYet.status).toBe(409);
    expect(notYet.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'NOT_YET' });
    const earlyCancel = await cancel(early.senderId, early.bookingId);
    expect(earlyCancel.status).toBe(409);
    expect(earlyCancel.body).toMatchObject({
      code: 'CANCEL_NOT_ALLOWED',
      currentStatus: 'CONFIRMED',
    });

    // at or after the deadline: every report → CANCEL_NOT_ALLOWED (applied at once from P7-02/P7-03)
    const late = await setup();
    await openWindow(late.deliveryId, 'PICKUP', -40 * MINUTE, 0);
    expect((await cancel(late.senderId, late.bookingId)).body).toMatchObject({
      code: 'CANCEL_NOT_ALLOWED',
    });
    expect(
      (await post(late.travelerId, `${late.deliveryId}/sender-no-show`, {})).body,
    ).toMatchObject({
      code: 'CANCEL_NOT_ALLOWED',
    });
    expect(await reports(early.bookingId)).toEqual([]);
    expect(await reports(late.bookingId)).toEqual([]);
    expect((await stageRow(late.deliveryId, 'PICKUP')).report_pending_at).toBeNull();

    // recipient missed: DELIVERY window of an in-transit parcel
    const transit = await setup();
    await pickUp(transit);
    await openWindow(transit.deliveryId, 'DELIVERY');
    const missed = await post(transit.travelerId, `${transit.deliveryId}/recipient-missed`, {});
    expect(missed.status, JSON.stringify(missed.body)).toBe(202);
    expect(missed.body).toMatchObject({ type: 'RECIPIENT_MISSED' });
    expect((await reports(transit.bookingId)).map((r) => `${r.type}/${r.stage}`)).toEqual([
      'RECIPIENT_MISSED/DELIVERY',
    ]);
    expect((await stageRow(transit.deliveryId, 'DELIVERY')).report_pending_at).not.toBeNull();
  });

  it('T-PND-02: sender cancel held; the offline pickup verification arrives before apply_at → custody recorded; the sweep at the deadline → SUPERSEDED, report_pending_at cleared, both told; a second sweep does nothing', async () => {
    const s = await setup();
    await openWindow(s.deliveryId, 'PICKUP', -10 * MINUTE, 2 * MINUTE);
    const handedOverAt = at(-3 * MINUTE);
    const held = await cancel(s.senderId, s.bookingId);
    expect(held.status).toBe(202);
    const id = (held.body as { pendingReportId: string }).pendingReportId;

    const pickup = await offlinePickup(s, handedOverAt);
    expect(pickup.status, JSON.stringify(pickup.body)).toBe(200);
    expect(await statuses(s)).toMatchObject({ delivery: 'IN_TRANSIT', booking: 'IN_FULFILMENT' });
    expect((await stage(s.deliveryId, 'PICKUP')).claimed_at?.toISOString()).toBe(
      handedOverAt.toISOString(),
    );
    // before apply_at the sweep leaves it alone
    await sweep();
    expect((await reports(s.bookingId)).map((r) => r.status)).toEqual(['PENDING']);

    clock.advance(3 * MINUTE);
    const first = await sweep();
    expect(first.failed).toBe(0);
    expect(await reports(s.bookingId)).toMatchObject([{ id, status: 'SUPERSEDED' }]);
    expect((await stageRow(s.deliveryId, 'PICKUP')).report_pending_at).toBeNull();
    expect(await causes(s.bookingId)).toContain('REPORT_SUPERSEDED:SENDER_CANCEL');
    expect(await events('marketplace.pending_report.superseded', s.bookingId)).toEqual([
      {
        pendingReportId: id,
        bookingId: s.bookingId,
        type: 'SENDER_CANCEL',
        applyAt: expect.any(String) as string,
        senderId: s.senderId,
        travelerId: s.travelerId,
      },
    ]);
    expect((await statuses(s)).booking).toBe('IN_FULFILMENT');
    // the sweeper running again (or on a second worker) finds nothing to do
    await owner.query(`DELETE FROM app.plt_sweep_lease WHERE sweeper = $1 AND entity_id = $2`, [
      SWEEPER,
      id,
    ]);
    await sweep();
    expect(await events('marketplace.pending_report.superseded', s.bookingId)).toHaveLength(1);
    await worker.drain(['comms']);
    expect(await inApp('REPORT_SUPERSEDED', s.bookingId)).toEqual(
      [s.senderId, s.travelerId].sort(),
    );
  });

  it('T-PND-03: pickup and sender cancel concurrently inside the window → either order ends IN_FULFILMENT; a cancel that won the race is held and SUPERSEDED at the deadline, one that lost gets CANCEL_NOT_ALLOWED (IN_FULFILMENT); no deadlock', async () => {
    const runs: Setup[] = [];
    for (let i = 0; i < 6; i += 1) {
      runs.push(await setup());
    }
    // every sign-in moves the clock: open the windows once all bookings exist
    for (const s of runs) await openWindow(s.deliveryId, 'PICKUP', -10 * MINUTE, 2 * MINUTE);
    const outcomes = await Promise.all(
      runs.map(async (s) => {
        const c = await codes(s.deliveryId, 'PICKUP');
        const [pickup, cancelled] = await Promise.all([
          post(s.travelerId, `${s.deliveryId}/pickup`, { code: c['COUNTERPARTY'] }),
          cancel(s.senderId, s.bookingId),
        ]);
        return { s, pickup, cancelled };
      }),
    );
    for (const { s, pickup, cancelled } of outcomes) {
      expect(pickup.status, JSON.stringify(pickup.body)).toBe(200);
      if (cancelled.status === 202) {
        expect(cancelled.body).toMatchObject({ status: 'PENDING_SYNC', type: 'SENDER_CANCEL' });
      } else {
        expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(409);
        expect(cancelled.body, JSON.stringify(cancelled.body)).toMatchObject({
          code: 'CANCEL_NOT_ALLOWED',
          currentStatus: 'IN_FULFILMENT',
        });
        expect(await reports(s.bookingId)).toEqual([]);
      }
      expect((await statuses(s)).booking).toBe('IN_FULFILMENT');
    }
    // both orders for certain (the race above may pick one): report first is T-PND-02; pickup first →
    const pickupFirst = await setup();
    await openWindow(pickupFirst.deliveryId, 'PICKUP', -10 * MINUTE, 2 * MINUTE);
    await pickUp(pickupFirst);
    const lost = await cancel(pickupFirst.senderId, pickupFirst.bookingId);
    expect(lost.body).toMatchObject({ code: 'CANCEL_NOT_ALLOWED', currentStatus: 'IN_FULFILMENT' });
    expect(await reports(pickupFirst.bookingId)).toEqual([]);

    clock.advance(3 * MINUTE);
    await sweep();
    for (const { s } of outcomes) {
      expect((await reports(s.bookingId)).every((r) => r.status === 'SUPERSEDED')).toBe(true);
      expect((await statuses(s)).booking).toBe('IN_FULFILMENT');
      expect((await stageRow(s.deliveryId, 'PICKUP')).report_pending_at).toBeNull();
    }
  });

  it("T-PND-04: traveler-no-show held, then the traveler's queued code (claimedAt before the report) arrives before apply_at → verified, report superseded; the queued entry re-sent (new key, out of order) → the original success, one transition", async () => {
    const s = await setup();
    await openWindow(s.deliveryId, 'PICKUP', -10 * MINUTE, 2 * MINUTE);
    const enteredAt = at(-4 * MINUTE);
    const held = await post(s.senderId, `${s.deliveryId}/traveler-no-show`, {});
    expect(held.status).toBe(202);
    const repeat = await post(s.senderId, `${s.deliveryId}/traveler-no-show`, {});
    expect((repeat.body as { pendingReportId: string }).pendingReportId).toBe(
      (held.body as { pendingReportId: string }).pendingReportId,
    );

    const first = await offlinePickup(s, enteredAt);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const resent = await offlinePickup(s, enteredAt);
    expect(resent.status).toBe(200);
    expect(resent.body).toEqual(first.body);
    expect(await events('marketplace.booking.picked_up', s.bookingId)).toHaveLength(1);

    clock.advance(3 * MINUTE);
    await sweep();
    expect(await reports(s.bookingId)).toMatchObject([
      { type: 'TRAVELER_NO_SHOW', status: 'SUPERSEDED' },
    ]);
    expect(await events('marketplace.pending_report.superseded', s.bookingId)).toHaveLength(1);
  });

  it('T-PND-05: an unverified report at the deadline stays PENDING (P6 stub), the claim is kept PENDING_REPORT_RECHECK (1 h), deferred_total counted, re-checked after the hour and listed as overdue pending sync; a deadline moved later by a delay → apply_at follows it', async () => {
    // reports left PENDING by the earlier tests would be deferred too: set them aside so the metric is this test's
    await owner.query(
      `UPDATE app.bkg_pending_report SET status = 'SUPERSEDED' WHERE status = 'PENDING'`,
    );
    const s = await setup();
    await openWindow(s.deliveryId, 'PICKUP', -10 * MINUTE, 2 * MINUTE);
    const held = await post(s.travelerId, `${s.deliveryId}/sender-no-show`, {});
    expect(held.status).toBe(202);
    const id = (held.body as { pendingReportId: string }).pendingReportId;

    clock.advance(3 * MINUTE);
    workerMetrics.length = 0;
    await sweep();
    expect(await reports(s.bookingId)).toMatchObject([{ id, status: 'PENDING' }]);
    expect((await lease(id))?.getTime()).toBe(clock.now().getTime() + HOUR);
    expect(metric('marketplace.pending_report.deferred_total')).toEqual([
      expect.objectContaining({ type: 'SENDER_NO_SHOW' }),
    ]);
    // the next minute's run does not touch it while the claim holds
    clock.advance(MINUTE);
    workerMetrics.length = 0;
    await sweep();
    expect(metric('marketplace.pending_report.deferred_total')).toEqual([]);
    // after the hour it is re-checked (still the stub)
    clock.advance(HOUR);
    await sweep();
    expect(metric('marketplace.pending_report.deferred_total')).toHaveLength(1);
    expect((await statuses(s)).booking).toBe('CONFIRMED');
    expect((await stageRow(s.deliveryId, 'PICKUP')).report_pending_at).not.toBeNull();
    // what the monitor's "pending sync, overdue" view lists (P6-09a): PENDING with apply_at passed
    const overdue = await owner.query(
      `SELECT id FROM app.bkg_pending_report WHERE status = 'PENDING' AND apply_at < $1 AND id = $2`,
      [clock.now(), id],
    );
    expect(overdue.rowCount).toBe(1);

    // a trip delay moved the stage's deadline later (custody §4.2): the report follows it, no deferral
    const delayed = await setup();
    await openWindow(delayed.deliveryId, 'PICKUP', -10 * MINUTE, 2 * MINUTE);
    const d = await post(delayed.travelerId, `${delayed.deliveryId}/sender-no-show`, {});
    const did = (d.body as { pendingReportId: string }).pendingReportId;
    const newDue = at(40 * MINUTE);
    await owner.query(
      `UPDATE app.cur_handover_stage SET sync_due_at = $2 WHERE delivery_id = $1 AND stage = 'PICKUP'`,
      [delayed.deliveryId, newDue],
    );
    clock.advance(3 * MINUTE);
    workerMetrics.length = 0;
    await sweep();
    expect(await reports(delayed.bookingId)).toMatchObject([
      { id: did, status: 'PENDING', apply_at: newDue },
    ]);
    expect((await lease(did))?.getTime()).toBeLessThan(clock.now().getTime());
    expect(
      metric('marketplace.pending_report.deferred_total').filter(
        (m) => m['type'] === 'SENDER_NO_SHOW',
      ),
    ).toHaveLength(0);
  });

  it('T-PND-06: a claim by either party and by the recipient → cur_handover_claim rows, claimed_at the earliest, no transition, handover_claimed; a future claimedAt is clamped; the sender cannot claim DELIVERY; on a VERIFIED stage → STATE_CONFLICT', async () => {
    const s = await setup();
    const tenMinAgo = at(-10 * MINUTE);
    const traveler = await post(s.travelerId, `${s.deliveryId}/handover-claim`, {
      stage: 'PICKUP',
      claimedAt: at(-5 * MINUTE).toISOString(),
    });
    expect(traveler.status, JSON.stringify(traveler.body)).toBe(201);
    expect(traveler.body).toMatchObject({
      deliveryId: s.deliveryId,
      stage: 'PICKUP',
      party: 'TRAVELER',
      claimedAt: at(-5 * MINUTE).toISOString(),
    });
    const sender = await post(s.senderId, `${s.deliveryId}/handover-claim`, {
      stage: 'PICKUP',
      claimedAt: tenMinAgo.toISOString(),
    });
    expect(sender.status).toBe(201);
    const future = await post(s.senderId, `${s.deliveryId}/handover-claim`, {
      stage: 'PICKUP',
      claimedAt: at(HOUR).toISOString(),
    });
    expect((future.body as { claimedAt: string }).claimedAt).toBe(clock.now().toISOString());

    const claims = await owner.query<{ claimed_by_party: string }>(
      `SELECT c.claimed_by_party FROM app.cur_handover_claim c JOIN app.cur_handover_stage st ON st.id = c.handover_stage_id
        WHERE st.delivery_id = $1 ORDER BY c.id`,
      [s.deliveryId],
    );
    // the test clock stands still, so the UUIDv7 ids share one millisecond: compare as a set
    expect(claims.rows.map((r) => r.claimed_by_party).sort()).toEqual([
      'SENDER',
      'SENDER',
      'TRAVELER',
    ]);
    expect((await stageRow(s.deliveryId, 'PICKUP')).claimed_at?.toISOString()).toBe(
      tenMinAgo.toISOString(),
    );
    expect(await statuses(s)).toMatchObject({ delivery: 'PENDING_PICKUP', booking: 'CONFIRMED' });
    expect((await stageRow(s.deliveryId, 'PICKUP')).verified_at).toBeNull();
    const claimed = await events('custody.delivery.handover_claimed', s.deliveryId);
    expect(claimed[0]).toEqual({
      deliveryId: s.deliveryId,
      bookingId: s.bookingId,
      stage: 'PICKUP',
      party: 'TRAVELER',
    });
    expect(claimed).toHaveLength(3);

    // the sender holds no DELIVERY handover; strangers see nothing
    expect(
      (await post(s.senderId, `${s.deliveryId}/handover-claim`, { stage: 'DELIVERY' })).status,
    ).toBe(404);
    const stranger = await signIn();
    expect(
      (await post(stranger, `${s.deliveryId}/handover-claim`, { stage: 'PICKUP' })).status,
    ).toBe(404);
    // DELIVERY before the parcel is in transit → STATE_CONFLICT
    const notLive = await post(s.travelerId, `${s.deliveryId}/handover-claim`, {
      stage: 'DELIVERY',
    });
    expect(notLive.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'PENDING_PICKUP' });

    // verified PICKUP → STATE_CONFLICT VERIFIED; the claim's earlier time stays the stage's claimed_at
    await pickUp(s);
    const afterVerify = await post(s.travelerId, `${s.deliveryId}/handover-claim`, {
      stage: 'PICKUP',
    });
    expect(afterVerify.status).toBe(409);
    expect(afterVerify.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'VERIFIED' });
    expect((await stageRow(s.deliveryId, 'PICKUP')).claimed_at?.toISOString()).toBe(
      tenMinAgo.toISOString(),
    );

    // the recipient (the P6-07 route calls the same contract with the recipient session)
    const db = worker.app.get(Db);
    const custody = worker.app.get(CustodyHandover, { strict: false });
    const result = await db.tx(() =>
      custody.claim({
        deliveryId: s.deliveryId,
        stage: 'DELIVERY',
        party: 'RECIPIENT',
        actor: { type: 'RECIPIENT', id: s.deliveryId },
      }),
    );
    expect(result).toMatchObject({ party: 'RECIPIENT', stage: 'DELIVERY' });
    expect((await stageRow(s.deliveryId, 'DELIVERY')).claimed_at).not.toBeNull();
    expect((await statuses(s)).delivery).toBe('IN_TRANSIT');
    expect(
      (await events('custody.delivery.handover_claimed', s.deliveryId)).map((e) => e['party']),
    ).toContain('RECIPIENT');
  });
});
