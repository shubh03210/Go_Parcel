// Delivery monitor backend and the party delivery view (Plan P6-09a; custody spec §13, §14, §21 T-DMN-01, T-DLV-06,
// OP-33; App Flow §11.1; PRD §3.5 "View delivery details"). Bookings are inserted as rows (owner); deliveries are
// created through the custody contract on the worker's modules; each test then moves stage times and statuses around
// the test clock with owner UPDATEs so every view has members and near misses. Reads run over HTTP in the app (api_rw)
// as staff of each role and as the parties.
import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENTS, SHORT_CODE_ALPHABET, type StaffRole } from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { Sessions } from '../../src/modules/access/application/sessions.js';
import { Tokens } from '../../src/modules/access/application/tokens.js';
import { CustodyDeliveries } from '../../src/modules/custody/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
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
const RECIPIENT_NAME = 'Ravindra Sentinelkumar';
const RECIPIENT_PHONE = '+919812398123';
const SENDER_FIRST = 'Ashalata';
const SENDER_LAST = 'Vermaxyz';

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

describe('delivery monitor and party delivery view (P6-09a)', () => {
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
  const phones = new Map<string, string>();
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
    phones.set(sub, phone);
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
      recipient_name_enc: await enc('recipient_name_enc', RECIPIENT_NAME),
      recipient_phone_enc: await enc('recipient_phone_enc', RECIPIENT_PHONE),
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

  // --- staff -----------------------------------------------------------------------------------------------
  let staffSeq = 0;
  const staffWith = async (roles: readonly StaffRole[]): Promise<{ token: string; id: string }> => {
    const staffId = randomUUID();
    const crypto = app.get(Crypto);
    await owner.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
       VALUES ($1, $2, 'Monitor Tester', $3, $4)`,
      [
        staffId,
        clock.now(),
        Buffer.from('x'),
        crypto.blindIndex('PHONE', `+9193${String(++staffSeq).padStart(8, '0')}`),
      ],
    );
    for (const role of roles) {
      await owner.query(
        `INSERT INTO app.idn_staff_role_grant (id, updated_at, staff_user_id, role, granted_at)
         VALUES ($1, $2, $3, $4, $2)`,
        [randomUUID(), clock.now(), staffId, role],
      );
    }
    const open = await app
      .get(Sessions)
      .create({ type: 'STAFF', id: staffId }, { ip: '203.0.113.9' });
    const token = (
      await app.get(Tokens).signAccess({
        typ: 'staff',
        sub: staffId,
        sid: open.sessionId,
        roles: open.roles ?? [],
      })
    ).token;
    return { token, id: staffId };
  };
  const monitorGet = (token: string, path: string) =>
    request(server).get(`/api/v1/admin/deliveries${path}`).set('Authorization', `Bearer ${token}`);
  interface Row {
    deliveryId: string;
    bookingId: string;
    shortCode: string | null;
    paymentMethod: string | null;
    bookingStatus: string | null;
    tripMode: string | null;
    status: string;
    flags: string[];
    stages: { stage: string; claimedAt: string | null; lockedAt: string | null }[];
    pendingReports: { id: string; type: string; status: string; deferred: boolean }[];
    openReviewItems: { id: string; type: string; status: string }[];
    supportCases: { open: number; total: number };
  }
  /** Every row of a view, walking the keyset pages of `limit`. */
  const viewRows = async (token: string, view: string, limit = 50): Promise<Row[]> => {
    const out: Row[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 200; guard++) {
      const query = `?view=${view}&limit=${String(limit)}${cursor === null ? '' : `&cursor=${cursor}`}`;
      const res = await monitorGet(token, query);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const body = res.body as { items: Row[]; nextCursor: string | null; view: string };
      expect(body.view).toBe(view);
      out.push(...body.items);
      cursor = body.nextCursor;
      if (cursor === null) return out;
    }
    throw new Error('pagination did not end');
  };
  const viewIds = async (token: string, view: string): Promise<string[]> =>
    (await viewRows(token, view)).map((r) => r.deliveryId);

  // --- fixtures --------------------------------------------------------------------------------------------
  let parties: { senderId: string; travelerId: string } | undefined;
  const pair = async (): Promise<{ senderId: string; travelerId: string }> => {
    if (parties !== undefined) return parties;
    const senderId = await signIn();
    const travelerId = await signIn();
    await owner.query(
      `INSERT INTO app.usr_profile (user_id, updated_at, display_first_name, last_name_initial)
       VALUES ($1, $2, $3, 'V')
       ON CONFLICT (user_id) DO UPDATE SET display_first_name = $3, last_name_initial = 'V'`,
      [senderId, clock.now(), SENDER_FIRST],
    );
    parties = { senderId, travelerId };
    return parties;
  };
  /**
   * A delivery of the shared pair (its trip a day after the previous one) whose stage rounds are moved out of every view: windows two days ago (not today in
   * IST), sync deadlines tomorrow.
   */
  let shift = 0;
  const quiet = async (method: Method = 'ONLINE'): Promise<Setup> => {
    // The pair's trips may not overlap (rte_trip_no_overlap_excl): one day apart.
    const s = await setup(method, { ...(await pair()), shiftDays: shift++ });
    await owner.query(
      `UPDATE app.cur_handover_stage SET window_starts_at = $2, sync_due_at = $3 WHERE delivery_id = $1`,
      [s.deliveryId, at(-2 * DAY), at(DAY)],
    );
    return s;
  };
  const setStage = (deliveryId: string, stage: string, set: Record<string, unknown>) => {
    const keys = Object.keys(set);
    return owner.query(
      `UPDATE app.cur_handover_stage SET ${keys.map((k, i) => `${k} = $${String(i + 3)}`).join(', ')}
        WHERE delivery_id = $1 AND stage = $2`,
      [deliveryId, stage, ...keys.map((k) => set[k])],
    );
  };
  const setDelivery = (deliveryId: string, set: Record<string, unknown>) => {
    const keys = Object.keys(set);
    return owner.query(
      `UPDATE app.cur_delivery SET ${keys.map((k, i) => `${k} = $${String(i + 2)}`).join(', ')} WHERE id = $1`,
      [deliveryId, ...keys.map((k) => set[k])],
    );
  };
  const pendingReport = (s: Setup, applyAt: Date) =>
    insertRow(owner, 'bkg_pending_report', {
      id: randomUUID(),
      updated_at: clock.now(),
      booking_id: s.bookingId,
      stage: 'PICKUP',
      type: 'SENDER_NO_SHOW',
      reporter_actor_type: 'USER',
      reporter_actor_id: s.travelerId,
      reported_at: at(-25 * MINUTE),
      apply_at: applyAt,
      status: 'PENDING',
    });
  const reviewItem = (s: Setup, type: string, status: string) =>
    insertRow(owner, 'ops_review_item', {
      id: randomUUID(),
      created_at: clock.now(),
      updated_at: clock.now(),
      type,
      source_event_id: randomUUID(),
      status,
      sla_due_at: at(DAY),
      delivery_id: s.deliveryId,
      booking_id: s.bookingId,
    });

  /** Every fixture of the membership test, by name. */
  const fx: Record<string, Setup> = {};

  it('T-DMN-01: each view returns the right deliveries (today, overdue, pending sync incl. deferred reports, claims, exceptions and lockouts, early) with booking facts, flags, review items and support-case counts', async () => {
    // today: a PICKUP window later in the IST day (the clock is 05:30 IST).
    fx.today = await quiet();
    await setStage(fx.today.deliveryId, 'PICKUP', { window_starts_at: at(2 * HOUR) });
    fx.tomorrow = await quiet();
    await setStage(fx.tomorrow.deliveryId, 'PICKUP', { window_starts_at: at(19 * HOUR) });
    // overdue: IN_TRANSIT past expected arrival + CFG-DELIVERY-OVERDUE-GRACE (2 h); a near miss inside the grace.
    fx.overdue = await quiet();
    await setDelivery(fx.overdue.deliveryId, {
      status: 'IN_TRANSIT',
      expected_arrival_at: at(-3 * HOUR),
    });
    fx.inGrace = await quiet();
    await setDelivery(fx.inGrace.deliveryId, {
      status: 'IN_TRANSIT',
      expected_arrival_at: at(-1 * HOUR),
    });
    // pending sync: past the deadline unverified; a deferred report (PENDING after apply_at); a report inside the
    // window; near misses: a cancelled delivery past the deadline, a verified stage.
    fx.syncDue = await quiet();
    await setStage(fx.syncDue.deliveryId, 'PICKUP', { sync_due_at: at(-10 * MINUTE) });
    fx.deferred = await quiet();
    await setStage(fx.deferred.deliveryId, 'PICKUP', {
      sync_due_at: at(-20 * MINUTE),
      report_pending_at: at(-25 * MINUTE),
    });
    await pendingReport(fx.deferred, at(-20 * MINUTE));
    fx.reportOnly = await quiet();
    await setStage(fx.reportOnly.deliveryId, 'PICKUP', {
      sync_due_at: at(20 * MINUTE),
      report_pending_at: at(-5 * MINUTE),
    });
    await pendingReport(fx.reportOnly, at(20 * MINUTE));
    fx.cancelled = await quiet();
    await setDelivery(fx.cancelled.deliveryId, { status: 'CANCELLED', terminal_at: clock.now() });
    await setStage(fx.cancelled.deliveryId, 'PICKUP', { sync_due_at: at(-10 * MINUTE) });
    fx.verified = await quiet();
    await setStage(fx.verified.deliveryId, 'PICKUP', {
      sync_due_at: at(-10 * MINUTE),
      verified_at: at(-15 * MINUTE),
      verified_by_side: 'TRAVELER',
      claimed_at: at(-16 * MINUTE),
    });
    // claims: a claim without a verification.
    fx.claim = await quiet();
    await setStage(fx.claim.deliveryId, 'PICKUP', { claimed_at: at(-5 * MINUTE) });
    // exceptions: status EXCEPTION, and a lockout.
    fx.exception = await quiet();
    await setDelivery(fx.exception.deliveryId, {
      status: 'EXCEPTION',
      exception_cause: 'LOSS_REPORTED',
    });
    await insertRow(owner, 'ops_support_case', {
      id: randomUUID(),
      updated_at: clock.now(),
      raised_by_type: 'STAFF',
      delivery_id: fx.exception.deliveryId,
      booking_id: fx.exception.bookingId,
      category: 'OTHER',
      status: 'OPEN',
    });
    fx.locked = await quiet();
    await setStage(fx.locked.deliveryId, 'PICKUP', { attempts: 5, locked_at: at(-2 * MINUTE) });
    // early: the flag with an open EARLY_DELIVERY item; near miss: the flag with a closed item.
    fx.early = await quiet();
    await setDelivery(fx.early.deliveryId, {
      status: 'DELIVERED',
      terminal_at: clock.now(),
      early_delivery_flag: true,
    });
    await reviewItem(fx.early, 'EARLY_DELIVERY', 'OPEN');
    fx.earlyClosed = await quiet();
    await setDelivery(fx.earlyClosed.deliveryId, {
      status: 'DELIVERED',
      terminal_at: clock.now(),
      early_delivery_flag: true,
    });
    await reviewItem(fx.earlyClosed, 'EARLY_DELIVERY', 'CLOSED');

    const ops = await staffWith(['OPS']);
    const members = async (view: string) => new Set(await viewIds(ops.token, view));
    const expectView = async (view: string, inside: string[], outside: string[]) => {
      const got = await members(view);
      for (const name of inside)
        expect(got.has(fx[name]?.deliveryId ?? ''), `${view} ∋ ${name}`).toBe(true);
      for (const name of outside)
        expect(got.has(fx[name]?.deliveryId ?? ''), `${view} ∌ ${name}`).toBe(false);
    };
    await expectView('today', ['today'], ['tomorrow', 'overdue', 'syncDue', 'claim', 'early']);
    await expectView('overdue', ['overdue'], ['inGrace', 'today', 'exception']);
    await expectView(
      'pending-sync',
      ['syncDue', 'deferred', 'reportOnly'],
      ['cancelled', 'verified', 'claim', 'today', 'overdue'],
    );
    await expectView('claims', ['claim'], ['verified', 'syncDue', 'locked']);
    await expectView('exceptions', ['exception', 'locked'], ['claim', 'syncDue', 'overdue']);
    await expectView('early', ['early'], ['earlyClosed', 'today']);

    // Row content: booking facts from marketplace, trip mode from network, flags, reports, items, cases.
    const pending = await viewRows(ops.token, 'pending-sync');
    const deferred = pending.find((r) => r.deliveryId === fx.deferred?.deliveryId);
    const booking = await owner.query<{ short_code: string }>(
      `SELECT short_code FROM app.bkg_booking WHERE id = $1`,
      [fx.deferred.bookingId],
    );
    expect(deferred).toMatchObject({
      bookingId: fx.deferred.bookingId,
      shortCode: booking.rows[0]?.short_code,
      paymentMethod: 'ONLINE',
      bookingStatus: 'CONFIRMED',
      tripMode: 'BUS',
      status: 'PENDING_PICKUP',
      flags: ['SYNC_OVERDUE', 'PENDING_REPORT'],
    });
    expect(deferred?.pendingReports.map((r) => [r.type, r.status, r.deferred])).toEqual([
      ['SENDER_NO_SHOW', 'PENDING', true],
    ]);
    const reportOnly = pending.find((r) => r.deliveryId === fx.reportOnly?.deliveryId);
    expect(reportOnly?.flags).toEqual(['PENDING_REPORT']);
    expect(reportOnly?.pendingReports.map((r) => r.deferred)).toEqual([false]);
    const exceptions = await viewRows(ops.token, 'exceptions');
    expect(exceptions.find((r) => r.deliveryId === fx.exception?.deliveryId)).toMatchObject({
      status: 'EXCEPTION',
      flags: ['EXCEPTION'],
      supportCases: { open: 1, total: 1 },
    });
    expect(exceptions.find((r) => r.deliveryId === fx.locked?.deliveryId)?.flags).toEqual([
      'LOCKED',
    ]);
    const claims = await viewRows(ops.token, 'claims');
    expect(claims.find((r) => r.deliveryId === fx.claim?.deliveryId)?.flags).toEqual(['CLAIMED']);
    const early = await viewRows(ops.token, 'early');
    const earlyRow = early.find((r) => r.deliveryId === fx.early?.deliveryId);
    expect(earlyRow?.flags).toEqual(['EARLY']);
    expect(earlyRow?.openReviewItems.map((i) => [i.type, i.status])).toEqual([
      ['EARLY_DELIVERY', 'OPEN'],
    ]);
    const overdue = await viewRows(ops.token, 'overdue');
    expect(overdue.find((r) => r.deliveryId === fx.overdue?.deliveryId)?.flags).toEqual([
      'OVERDUE',
    ]);
  });

  it('T-DMN-01: keyset pages are stable and complete (oldest first, no duplicates); bad view, cursor and limit → 400', async () => {
    for (const offset of [3, 4, 5, 6]) {
      const s = await quiet();
      await setStage(s.deliveryId, 'PICKUP', { window_starts_at: at(offset * HOUR) });
    }
    // Two deliveries whose window starts at the same instant: the id breaks the tie.
    const tieA = await quiet();
    const tieB = await quiet();
    for (const s of [tieA, tieB])
      await setStage(s.deliveryId, 'DELIVERY', { window_starts_at: at(7 * HOUR) });
    const support = await staffWith(['SUPPORT']);
    const whole = await viewIds(support.token, 'today');
    expect(whole.length).toBeGreaterThanOrEqual(7);
    const onePerPage = (await viewRows(support.token, 'today', 1)).map((r) => r.deliveryId);
    expect(onePerPage).toEqual(whole);
    expect(new Set(onePerPage).size).toBe(onePerPage.length);
    const twoPerPage = (await viewRows(support.token, 'today', 2)).map((r) => r.deliveryId);
    expect(twoPerPage).toEqual(whole);
    const tie = whole.filter((id) => id === tieA.deliveryId || id === tieB.deliveryId);
    expect(tie).toEqual([tieA.deliveryId, tieB.deliveryId].sort());

    expect((await monitorGet(support.token, '?view=nope')).status).toBe(400);
    expect((await monitorGet(support.token, '')).status).toBe(400);
    expect((await monitorGet(support.token, '?view=today&cursor=bm9wZQ')).status).toBe(400);
    expect((await monitorGet(support.token, '?view=early&cursor=bm9wZQ')).status).toBe(400);
    expect((await monitorGet(support.token, '?view=today&limit=51')).status).toBe(400);
  });

  it('T-DMN-01: role matrix (support, ops, finance, senior admin read; no role → 403 FORBIDDEN, a user is refused); no names or phones in rows or detail; the detail is audited, the list is not', async () => {
    const s = fx.claim ?? (await quiet());
    const d = s.deliveryId;
    const staff = {
      SUPPORT: await staffWith(['SUPPORT']),
      OPS: await staffWith(['OPS']),
      FINANCE: await staffWith(['FINANCE']),
      SENIOR_ADMIN: await staffWith(['SENIOR_ADMIN']),
    };
    const audits = async () =>
      (
        await owner.query<{ actor_id: string; entity_id: string; entity_type: string }>(
          `SELECT actor_id::text, entity_id::text, entity_type FROM app.plt_audit_log WHERE action = 'DELIVERY_VIEW'`,
        )
      ).rows;
    const before = (await audits()).length;
    const bodies: unknown[] = [];
    for (const member of Object.values(staff)) {
      for (const view of ['today', 'overdue', 'pending-sync', 'claims', 'exceptions', 'early']) {
        const res = await monitorGet(member.token, `?view=${view}`);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        bodies.push(res.body);
      }
    }
    // Lists write no audit row.
    expect((await audits()).length).toBe(before);
    for (const member of Object.values(staff)) {
      const res = await monitorGet(member.token, `/${d}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      bodies.push(res.body);
    }
    const written = (await audits()).slice(before);
    expect(written.map((a) => a.actor_id).sort()).toEqual(
      Object.values(staff)
        .map((m) => m.id)
        .sort(),
    );
    expect(new Set(written.map((a) => `${a.entity_type}:${a.entity_id}`))).toEqual(
      new Set([`cur_delivery:${d}`]),
    );

    const none = await staffWith([]);
    const refused = await monitorGet(none.token, '?view=today');
    expect(refused.status).toBe(403);
    expect((refused.body as { code: string }).code).toBe('FORBIDDEN');
    expect((await monitorGet(none.token, `/${d}`)).status).toBe(403);
    const denied = await owner.query(
      `SELECT 1 FROM app.plt_audit_log WHERE action = 'AUTHZ_DENIED' AND actor_id = $1`,
      [none.id],
    );
    expect(denied.rowCount).toBe(2);
    const asUser = await monitorGet(tokens.get(s.senderId) ?? 'none', '?view=today');
    expect([401, 403]).toContain(asUser.status);

    expect((await monitorGet(staff.OPS.token, `/${randomUUID()}`)).status).toBe(404);
    expect((await monitorGet(staff.OPS.token, '/not-a-uuid')).status).toBe(404);

    // The detail's timeline: the claim, the state history, review items and support cases (ids only).
    const detail = (await monitorGet(staff.OPS.token, `/${d}`)).body as {
      delivery: Row;
      rounds: { stage: string }[];
      stateEvents: { toStatus: string }[];
      pendingReports: unknown[];
      reviewItems: unknown[];
      supportCases: unknown[];
      evidence: unknown[];
    };
    expect(detail.delivery.deliveryId).toBe(d);
    expect(detail.rounds.map((r) => r.stage).sort()).toEqual(['DELIVERY', 'PICKUP']);
    expect(detail.stateEvents.map((e) => e.toStatus)).toContain('PENDING_PICKUP');

    // No names or phones anywhere (first names are allowed only in the party view).
    const text = JSON.stringify(bodies);
    const sentinels = [
      RECIPIENT_NAME,
      'Ravindra',
      RECIPIENT_PHONE,
      SENDER_FIRST,
      SENDER_LAST,
      phones.get(s.senderId) ?? 'x',
      phones.get(s.travelerId) ?? 'x',
      'Monitor Tester',
    ];
    for (const sentinel of sentinels) expect(text, sentinel).not.toContain(sentinel);
    expect(text).not.toMatch(/"[a-zA-Z]*(?:[Nn]ame|[Pp]hone|[Cc]ode_enc|objectKey)"\s*:/);
  });

  it('T-DLV-06: GET /deliveries/{id} — the party view (sender, traveler; a stranger → 404): stages, code state, claims, pending reports, cash confirmation, evidence summary, first names only, the seat for the sender only after the reveal (logged), live client config', async () => {
    const s = await quiet('CASH_PICKUP');
    await setStage(s.deliveryId, 'PICKUP', {
      claimed_at: at(-3 * MINUTE),
      attempts: 2,
      report_pending_at: at(-4 * MINUTE),
    });
    await pendingReport(s, at(20 * MINUTE));
    const view = (userId: string, id = s.deliveryId) =>
      request(server)
        .get(`/api/v1/deliveries/${id}`)
        .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`);

    const sent = await view(s.senderId);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.headers['cache-control']).toContain('no-store');
    const config = app.get(Config);
    const body = sent.body as Record<string, unknown> & {
      stages: Record<string, unknown>[];
    };
    expect(body).toMatchObject({
      deliveryId: s.deliveryId,
      bookingId: s.bookingId,
      role: 'SENDER',
      status: 'PENDING_PICKUP',
      paymentMethod: 'CASH_PICKUP',
      tripMode: 'BUS',
      sender: { firstName: SENDER_FIRST },
      traveler: { firstName: null },
      cashConfirmation: { stage: 'PICKUP', amountPaise: PRICE, confirmedAt: null },
      evidence: [],
      clientConfig: {
        photoMaxKb: await config.get('CFG-PHOTO-MAX-KB'),
        uploadRetryMinutes: await config.get('CFG-UPLOAD-RETRY-MINUTES'),
      },
    });
    const maxAttempts = await config.get('CFG-HANDOVER-CODE-MAX-ATTEMPTS');
    const pickup = body.stages.find((x) => x['stage'] === 'PICKUP');
    expect(pickup).toMatchObject({
      round: 1,
      revealed: false,
      locked: false,
      attemptsLeft: maxAttempts - 2,
      reportPending: true,
      claimedAt: at(-3 * MINUTE).toISOString(),
    });
    expect(typeof pickup?.['stopName']).toBe('string');
    expect(body).not.toHaveProperty('seat');
    expect((body['pendingReports'] as { type: string }[]).map((r) => r.type)).toEqual([
      'SENDER_NO_SHOW',
    ]);
    const text = JSON.stringify(body);
    for (const sentinel of [
      SENDER_LAST,
      RECIPIENT_NAME,
      RECIPIENT_PHONE,
      phones.get(s.senderId) ?? 'x',
      phones.get(s.travelerId) ?? 'x',
    ]) {
      expect(text, sentinel).not.toContain(sentinel);
    }

    const travelled = await view(s.travelerId);
    expect(travelled.status).toBe(200);
    expect((travelled.body as { role: string }).role).toBe('TRAVELER');

    const stranger = await signIn();
    expect((await view(stranger)).status).toBe(404);
    expect((await view(s.senderId, randomUUID())).status).toBe(404);
    expect((await view(s.senderId, 'nope')).status).toBe(404);

    // After the reveal the sender sees the seat (through trips.revealSeat, logged SEAT_REVEAL); the traveler does not.
    await setStage(s.deliveryId, 'PICKUP', { seat_revealed_at: at(-1 * MINUTE) });
    const revealed = (await view(s.senderId)).body as { seat?: { stage: string } };
    expect(revealed.seat?.stage).toBe('PICKUP');
    const logged = await owner.query(
      `SELECT 1 FROM app.rte_sensitive_access WHERE trip_id = $1 AND kind = 'SEAT_REVEAL' AND booking_id = $2`,
      [s.tripId, s.bookingId],
    );
    expect(logged.rowCount).toBe(1);
    expect((await view(s.travelerId)).body).not.toHaveProperty('seat');
  });
  it("T-TRH-01: GET /trips/{id}/handovers — the traveler's day of travel: one row per delivery and stage by stop and time, sender first name, cash to collect, pending-sync and claim badges; anyone else → 404; no code, surname, phone or seat", async () => {
    const s = await quiet('CASH_PICKUP');
    await setStage(s.deliveryId, 'PICKUP', {
      claimed_at: at(-3 * MINUTE),
      report_pending_at: at(-4 * MINUTE),
      sync_due_at: at(-MINUTE),
    });
    const list = (userId: string, id = s.tripId) =>
      request(server)
        .get(`/api/v1/trips/${id}/handovers`)
        .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`);

    const res = await list(s.travelerId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    const body = res.body as {
      tripId: string;
      tripMode: string;
      items: (Record<string, unknown> & { stage: string; badges: string[] })[];
    };
    expect(body.tripId).toBe(s.tripId);
    expect(body.tripMode).toBe('BUS');
    expect(body.items.map((i) => i.stage)).toEqual(['PICKUP', 'DELIVERY']);
    const [pickup, delivery] = body.items;
    expect(pickup).toMatchObject({
      deliveryId: s.deliveryId,
      bookingId: s.bookingId,
      deliveryStatus: 'PENDING_PICKUP',
      paymentMethod: 'CASH_PICKUP',
      cashAmountPaise: PRICE,
      sender: { firstName: SENDER_FIRST },
      live: true,
      verifiedAt: null,
      claimedAt: at(-3 * MINUTE).toISOString(),
    });
    expect(pickup?.badges.sort()).toEqual(['CLAIMED', 'REPORT_PENDING', 'SYNC_OVERDUE']);
    expect(delivery).toMatchObject({ live: false, cashAmountPaise: null, badges: [] });
    expect(Date.parse(String(pickup?.['stopTime']))).toBeLessThan(
      Date.parse(String(delivery?.['stopTime'])),
    );
    const text = JSON.stringify(body);
    for (const sentinel of [
      SENDER_LAST,
      RECIPIENT_NAME,
      RECIPIENT_PHONE,
      phones.get(s.senderId) ?? 'x',
      phones.get(s.travelerId) ?? 'x',
    ]) {
      expect(text, sentinel).not.toContain(sentinel);
    }
    expect(text).not.toMatch(/"(?:code|seat|coach|pnr|phone)"\s*:/i);

    // A verified stage drops its badges; a cancelled delivery leaves the list.
    await setStage(s.deliveryId, 'PICKUP', {
      verified_at: at(-MINUTE),
      verified_by_side: 'TRAVELER',
    });
    const after = (await list(s.travelerId)).body as typeof body;
    expect(after.items[0]?.badges).toEqual([]);
    await setDelivery(s.deliveryId, { status: 'CANCELLED', terminal_at: at(0) });
    expect(((await list(s.travelerId)).body as typeof body).items).toEqual([]);

    // The sender, a stranger, an unknown trip and a malformed id → 404.
    expect((await list(s.senderId)).status).toBe(404);
    expect((await list(await signIn())).status).toBe(404);
    expect((await list(s.travelerId, randomUUID())).status).toBe(404);
    expect((await list(s.travelerId, 'nope')).status).toBe(404);
  });
});
