// Recipient access (Plan P6-07; custody spec §10, §11, §21): the link, the recipient OTP with the supersede pattern,
// cooldown and attempts lock, the path-bound session cookie, codes only after an explicit tap, the recipient deliver,
// regenerate and handover-claim routes, the recipient report with `LOST_CLAIM_TOO_EARLY`, the support-case
// subscribers and staff reads, the outbound-message scan over a full journey (T-HND-12) and the privacy scan
// (T-PRV-CUS-01). Bookings are inserted as rows (owner); deliveries are created through the custody contract on the
// worker's modules; the routes run over HTTP in the app (api_rw).
import 'reflect-metadata';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LEGAL_DOCUMENTS,
  RECIPIENT_PRIVACY_NOTICE_VERSION,
  SHORT_CODE_ALPHABET,
  type StaffRole,
} from '@goparcel/contracts';
import { applyConfig } from '../../scripts/config-apply.mts';
import { Sessions } from '../../src/modules/access/application/sessions.js';
import { Tokens } from '../../src/modules/access/application/tokens.js';
import { supportMessageAad } from '../../src/modules/backoffice/application/support-cases.js';
import { codeAad } from '../../src/modules/custody/application/handover-codes.js';
import { CustodyDeliveries, CustodyRecipient } from '../../src/modules/custody/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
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

type Method = 'ONLINE' | 'COD';
type Body = Record<string, unknown>;

const shortCode = (): string =>
  `GP-${Array.from({ length: 5 }, () => SHORT_CODE_ALPHABET[randomInt(32)] ?? '0').join('')}`;

interface Setup {
  bookingId: string;
  shipmentId: string;
  tripId: string;
  senderId: string;
  travelerId: string;
  deliveryId: string;
  token: string;
  phone: string;
  method: Method;
}

describe('recipient access, support cases (P6-07)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let category: string;
  const clock = new TestClock('2027-01-01T00:00:00Z');
  const messaging = new FakeMessagingAdapter();
  const workerMessaging = new FakeMessagingAdapter();
  const logs = captureLogs();
  const workerLogs = captureLogs();
  const tokens = new Map<string, string>();
  const at = (offsetMs: number): Date => new Date(clock.now().getTime() + offsetMs);
  /** Every secret the privacy scan looks for (T-PRV-CUS-01): tokens, phones, codes, report text, cookie secrets. */
  const secrets = new Set<string>();
  /** Every error body the recipient routes answered. */
  const errorBodies: string[] = [];

  // --- parties ---------------------------------------------------------------------------------------------
  let phoneSeq = 0;
  const signIn = async (): Promise<string> => {
    clock.advance(31_000);
    const phone = `+9195${String(++phoneSeq).padStart(8, '0')}`;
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
      status: 'VERIFIED',
      verified_at: clock.now(),
    });
    return sub;
  };

  let staffSeq = 0;
  const staffWith = async (roles: readonly StaffRole[]): Promise<{ token: string; id: string }> => {
    const staffId = randomUUID();
    const crypto = app.get(Crypto);
    await owner.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
       VALUES ($1, $2, 'Support Tester', $3, $4)`,
      [
        staffId,
        clock.now(),
        Buffer.from('x'),
        crypto.blindIndex('PHONE', `+9192${String(++staffSeq).padStart(8, '0')}`),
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

  // --- rows ------------------------------------------------------------------------------------------------
  /** A CONFIRMED booking on a BUS trip A (+1 day) → B (+1 day 4 h) with its delivery and the recipient token. */
  const setup = async (method: Method = 'ONLINE'): Promise<Setup> => {
    const travelerId = await signIn();
    const senderId = await signIn();
    const departs = at(DAY);
    const tripId = await rows.trip(owner, travelerId, {
      mode: 'BUS',
      status: 'PUBLISHED',
      travel_date: departs.toISOString().slice(0, 10),
      first_departure_at: departs,
      last_arrival_at: at(DAY + 4 * HOUR),
      published_at: at(-HOUR),
      cash_enabled: method !== 'ONLINE',
    });
    const stops: string[] = [];
    for (const [seq, offset] of [DAY, DAY + 4 * HOUR].entries()) {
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
    const phone = `+9197${String(randomInt(10_000_000, 99_999_999))}`;
    secrets.add(phone);
    const crypto = worker.app.get(Crypto);
    const enc = (column: string, value: string) =>
      crypto.encrypt(Buffer.from(value, 'utf8'), `shp_shipment.${column}:${shipmentId}`);
    await rows.shipment(owner, senderId, {
      ...publishedShipment(await rows.city(owner), await rows.city(owner), category),
      id: shipmentId,
      status: 'LOCKED',
      recipient_name_enc: await enc('recipient_name_enc', 'Ravi Recipient'),
      recipient_phone_enc: await enc('recipient_phone_enc', phone),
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
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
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
      commission_paise: 2235,
      gst_paise: 402,
      earning_paise: 12_263,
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
    const link = await worker.app
      .get(CustodyRecipient, { strict: false })
      .getRecipientLink(deliveryId, 'test');
    if (link === null) throw new Error('no recipient link');
    secrets.add(link.token);
    return {
      bookingId,
      shipmentId,
      tripId,
      senderId,
      travelerId,
      deliveryId,
      token: link.token,
      phone,
      method,
    };
  };

  // --- reads -----------------------------------------------------------------------------------------------
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<T> => {
    const { rows: found } = await owner.query<T>(sql, params);
    if (found[0] === undefined) throw new Error(`no row: ${sql}`);
    return found[0];
  };
  const stageId = async (deliveryId: string, name: string): Promise<string> =>
    (
      await one<{ id: string }>(
        `SELECT id::text FROM app.cur_handover_stage WHERE delivery_id = $1 AND stage = $2
          ORDER BY round DESC LIMIT 1`,
        [deliveryId, name],
      )
    ).id;
  const codes = async (deliveryId: string, name: string): Promise<Record<string, string>> => {
    const id = await stageId(deliveryId, name);
    const crypto = worker.app.get(Crypto);
    const found = await owner.query<{ id: string; side: string; code_enc: Buffer }>(
      `SELECT id::text, side, code_enc FROM app.cur_handover_code WHERE handover_stage_id = $1`,
      [id],
    );
    const out: Record<string, string> = {};
    for (const r of found.rows) {
      out[r.side] = (await crypto.decrypt(r.code_enc, codeAad(r.id))).toString('utf8');
      secrets.add(out[r.side] ?? '');
    }
    return out;
  };
  const otpRows = (deliveryId: string) =>
    owner
      .query<{
        id: string;
        purpose: string;
        attempts: number;
        superseded_at: Date | null;
        consumed_at: Date | null;
        locked_at: Date | null;
      }>(
        `SELECT id::text, purpose, attempts, superseded_at, consumed_at, locked_at FROM app.cur_recipient_otp
          WHERE delivery_id = $1 ORDER BY created_at, id`,
        [deliveryId],
      )
      .then((r) => r.rows);
  const supportCases = (deliveryId: string) =>
    owner
      .query<{
        id: string;
        raised_by_type: string;
        user_id: string | null;
        booking_id: string | null;
        category: string;
        status: string;
      }>(
        `SELECT id::text, raised_by_type, user_id::text, booking_id::text, category, status
           FROM app.ops_support_case WHERE delivery_id = $1 ORDER BY created_at`,
        [deliveryId],
      )
      .then((r) => r.rows);
  const firstMessage = async (caseId: string) => {
    const m = await one<{
      id: string;
      author_type: string;
      author_id: string | null;
      body_enc: Buffer;
    }>(
      `SELECT id::text, author_type, author_id::text, body_enc FROM app.ops_support_message
        WHERE case_id = $1 ORDER BY created_at, id LIMIT 1`,
      [caseId],
    );
    const body = (
      await worker.app.get(Crypto).decrypt(m.body_enc, supportMessageAad(m.id))
    ).toString('utf8');
    return { authorType: m.author_type, authorId: m.author_id, body };
  };
  /** Redeliver every outbox row of `event` for `aggregateId` to `handler` (a replay after a lost ack). */
  const redeliver = async (event: string, aggregateId: string, handler: string) => {
    await owner.query(
      `DELETE FROM app.plt_processed_event WHERE handler = $1 AND event_id IN
         (SELECT id FROM app.plt_outbox WHERE event_name = $2 AND aggregate_id = $3)`,
      [handler, event, aggregateId],
    );
    await owner.query(
      `UPDATE app.plt_outbox SET relayed_at = NULL WHERE event_name = $1 AND aggregate_id = $2`,
      [event, aggregateId],
    );
    await worker.drain(['backoffice']);
  };

  // --- HTTP ------------------------------------------------------------------------------------------------
  const track = (res: request.Response): request.Response => {
    if (res.status >= 400) errorBodies.push(JSON.stringify(res.body));
    return res;
  };
  const rget = async (token: string, path = '', cookie?: string) => {
    clock.advance(2_000);
    const req = request(server).get(`/api/v1/recipient/${token}${path}`);
    if (cookie !== undefined) void req.set('Cookie', cookie);
    return track(await req);
  };
  const rpost = async (
    token: string,
    path: string,
    body: Body,
    cookie?: string,
    key: string = randomUUID(),
  ) => {
    clock.advance(2_000);
    const req = request(server)
      .post(`/api/v1/recipient/${token}${path}`)
      .set('Idempotency-Key', key);
    if (cookie !== undefined) void req.set('Cookie', cookie);
    return track(await req.send(body));
  };
  const post = (userId: string, path: string, body: Body, key: string = randomUUID()) =>
    request(server)
      .post(`/api/v1/deliveries/${path}`)
      .set('Authorization', `Bearer ${tokens.get(userId) ?? 'none'}`)
      .set('Idempotency-Key', key)
      .send(body);
  const adminGet = (staff: { token: string }, path: string) =>
    request(server)
      .get(`/api/v1/admin/support-cases${path}`)
      .set('Authorization', `Bearer ${staff.token}`);
  /** The last OTP sent to the recipient phone. */
  const lastOtp = (s: Setup): string => {
    const sent = messaging.sends.filter((m) => m.to === s.phone).at(-1);
    if (sent === undefined) throw new Error('no OTP sent to the recipient');
    return sent.code;
  };
  /** `POST /otp` {} then { code }: the `gp_rs` cookie (name=value) of a new session on this device. */
  const openSession = async (s: Setup): Promise<string> => {
    clock.advance(31_000);
    const sent = await rpost(s.token, '/otp', {});
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    const verified = await rpost(s.token, '/otp', { code: lastOtp(s) });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    const header = ([] as string[]).concat(verified.headers['set-cookie'] ?? [])[0] ?? '';
    const cookie = header.split(';')[0] ?? '';
    secrets.add(cookie.slice('gp_rs='.length));
    return cookie;
  };
  const reveal = (s: Setup) =>
    owner.query(`UPDATE app.cur_handover_stage SET seat_reveal_at = $2 WHERE delivery_id = $1`, [
      s.deliveryId,
      at(-MINUTE),
    ]);
  const onTime = (s: Setup) =>
    owner.query(`UPDATE app.cur_delivery SET expected_arrival_at = $2 WHERE id = $1`, [
      s.deliveryId,
      at(-HOUR),
    ]);
  const pickUp = async (s: Setup): Promise<void> => {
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
      messaging: { adapter: workerMessaging, allowList: [] },
      clock,
      logs: workerLogs,
      metricLines: [],
    });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs,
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

  it('T-RCP-01: a new device gets no code before the OTP; OTP supersede, cooldown, attempts lock, a wrong guess counts after the rollback; the session cookie is path-bound; an expired link → generic', async () => {
    const s = await setup();
    await reveal(s);
    await pickUp(s);
    const gate = await rget(s.token);
    expect(gate.status).toBe(200);
    expect(gate.headers['cache-control']).toBe('no-store');
    expect(gate.headers['referrer-policy']).toBe('no-referrer');
    expect(gate.body).toEqual({
      state: 'OTP_REQUIRED',
      privacyNoticeVersion: RECIPIENT_PRIVACY_NOTICE_VERSION,
    });
    expect((await rget(s.token, '/codes')).status).toBe(401);

    const first = await rpost(s.token, '/otp', {});
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    expect(first.body).toEqual({
      sent: true,
      resendAfterSeconds: 30,
      maskedPhone: `••••${s.phone.slice(-4)}`,
    });
    const firstCode = lastOtp(s);
    expect(messaging.sends.filter((m) => m.to === s.phone).at(-1)?.language).toBe('en');
    // Inside the cooldown: nothing new.
    const tooSoon = await rpost(s.token, '/otp', {});
    expect(tooSoon.status).toBe(429);
    expect(await otpRows(s.deliveryId)).toHaveLength(1);
    // After it: the new OTP supersedes the old one.
    clock.advance(31_000);
    expect((await rpost(s.token, '/otp', {})).status).toBe(202);
    const secondCode = lastOtp(s);
    const [old, current] = await otpRows(s.deliveryId);
    expect(old?.superseded_at).not.toBeNull();
    expect(current?.superseded_at).toBeNull();

    // Wrong guesses (the superseded code counts as wrong against the open OTP), each with a fresh key.
    const wrongCode =
      firstCode === secondCode
        ? String((Number(secondCode) + 1) % 1e6).padStart(6, '0')
        : firstCode;
    const wrong = await rpost(s.token, '/otp', { code: wrongCode });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ code: 'OTP_INVALID', attemptsLeft: 4 });
    expect((await otpRows(s.deliveryId))[1]?.attempts).toBe(1);
    for (const left of [3, 2, 1]) {
      const res = await rpost(s.token, '/otp', { code: wrongCode });
      expect(res.body).toMatchObject({ code: 'OTP_INVALID', attemptsLeft: left });
    }
    expect((await rpost(s.token, '/otp', { code: wrongCode })).body).toMatchObject({
      code: 'OTP_LOCKED',
    });
    expect((await otpRows(s.deliveryId))[1]?.attempts).toBe(5);
    // Locked: even the right code is refused, and no session is opened.
    const locked = await rpost(s.token, '/otp', { code: secondCode });
    expect(locked.body).toMatchObject({ code: 'OTP_LOCKED' });
    expect(locked.headers['set-cookie']).toBeUndefined();

    // A new OTP after the cooldown opens the session; the cookie is bound to this link's path.
    clock.advance(31_000);
    expect((await rpost(s.token, '/otp', {})).status).toBe(202);
    const ok = await rpost(s.token, '/otp', { code: lastOtp(s) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({ state: 'READY' });
    const setCookie = ([] as string[]).concat(ok.headers['set-cookie'] ?? [])[0] ?? '';
    expect(setCookie).toMatch(/^gp_rs=[A-Za-z0-9_-]{43}; /);
    expect(setCookie).toContain(`Path=/api/v1/recipient/${s.token}`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain(`Max-Age=${String(7 * 86_400)}`);
    const cookie = setCookie.split(';')[0] ?? '';
    secrets.add(cookie.slice('gp_rs='.length));
    expect(JSON.stringify(ok.body)).not.toContain(cookie.slice('gp_rs='.length));
    const sessions = await owner.query(
      `SELECT session_hmac FROM app.cur_recipient_session WHERE delivery_id = $1`,
      [s.deliveryId],
    );
    expect(sessions.rowCount).toBe(1);

    // With the session: the delivery, but never a code in the view.
    const view = await rget(s.token, '', cookie);
    expect(view.body).toMatchObject({
      state: 'READY',
      delivery: { status: 'IN_TRANSIT', stage: { revealed: true } },
      sender: { firstName: null },
    });
    const all = {
      ...(await codes(s.deliveryId, 'PICKUP')),
      ...(await codes(s.deliveryId, 'DELIVERY')),
    };
    for (const c of Object.values(all)) expect(JSON.stringify(view.body)).not.toContain(c);
    // A wrong cookie on the same link is no session.
    expect((await rget(s.token, '', 'gp_rs=' + 'A'.repeat(43))).body).toMatchObject({
      state: 'OTP_REQUIRED',
    });

    // An expired link → the generic answers.
    await owner.query(
      `UPDATE app.cur_delivery SET terminal_at = $2, recipient_link_expires_at = $2 WHERE id = $1`,
      [s.deliveryId, at(-MINUTE)],
    );
    expect((await rget(s.token, '', cookie)).body).toEqual({ state: 'UNAVAILABLE' });
    expect((await rpost(s.token, '/otp', {}, cookie)).status).toBe(404);
    expect((await rget(s.token, '/codes', cookie)).status).toBe(404);
  });

  it('T-RCP-02 / T-HND-04 (recipient): a session of delivery A used with token B → generic; an expired link → generic; unknown and expired are indistinguishable', async () => {
    const a = await setup();
    const b = await setup();
    const cookieA = await openSession(a);
    // A's cookie on B's link: no session there.
    expect((await rget(b.token, '', cookieA)).body).toMatchObject({ state: 'OTP_REQUIRED' });
    const codesB = await rget(b.token, '/codes', cookieA);
    expect(codesB.status).toBe(401);
    expect(codesB.body).toMatchObject({ code: 'UNAUTHENTICATED' });
    const deliverB = await rpost(b.token, '/deliver', { code: '123456' }, cookieA);
    expect(deliverB.status).toBe(401);
    // Unknown vs expired vs malformed: the same 404 body apart from the request id.
    await owner.query(
      `UPDATE app.cur_delivery SET terminal_at = $2, recipient_link_expires_at = $2 WHERE id = $1`,
      [b.deliveryId, at(-MINUTE)],
    );
    const unknown = await rpost(randomBytes(32).toString('base64url'), '/otp', {});
    const expired = await rpost(b.token, '/otp', {});
    const malformed = await rpost('not-a-token', '/otp', {});
    const strip = (body: Body): Body =>
      Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'requestId'));
    expect(unknown.status).toBe(404);
    expect(expired.status).toBe(404);
    expect(malformed.status).toBe(404);
    expect(strip(expired.body as Body)).toEqual(strip(unknown.body as Body));
    expect(strip(malformed.body as Body)).toEqual(strip(unknown.body as Body));
    expect((await rget(randomBytes(32).toString('base64url'))).body).toEqual({
      state: 'UNAVAILABLE',
    });
  });

  it("T-RCP-03 / T-HND-01 (recipient): codes only with a session and only by an explicit GET (the DELIVERY counterparty code, logged, no-store); the recipient enters the traveler's code → DELIVERED", async () => {
    const s = await setup();
    const cookie = await openSession(s);
    const notYet = await rget(s.token, '/codes', cookie);
    expect(notYet.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'NOT_YET' });
    await reveal(s);
    await pickUp(s);
    const delivery = await codes(s.deliveryId, 'DELIVERY');
    const shown = await rget(s.token, '/codes', cookie);
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    expect(shown.headers['cache-control']).toBe('no-store');
    expect(shown.body).toEqual({
      code: delivery['COUNTERPARTY'],
      stage: 'DELIVERY',
      attemptsLeft: 5,
      locked: false,
    });
    const logged = await owner.query<{ viewer_actor_type: string; viewer_actor_id: string }>(
      `SELECT viewer_actor_type, viewer_actor_id::text FROM app.cur_sensitive_access
        WHERE delivery_id = $1 AND kind = 'CODE_DISPLAY'`,
      [s.deliveryId],
    );
    expect(logged.rows).toEqual([
      { viewer_actor_type: 'RECIPIENT', viewer_actor_id: s.deliveryId },
    ]);

    await onTime(s);
    const delivered = await rpost(s.token, '/deliver', { code: delivery['TRAVELER'] }, cookie);
    expect(delivered.status, JSON.stringify(delivered.body)).toBe(200);
    expect(
      await one<{ status: string }>(`SELECT status FROM app.cur_delivery WHERE id = $1`, [
        s.deliveryId,
      ]),
    ).toEqual({ status: 'DELIVERED' });
    const view = await rget(s.token, '', cookie);
    expect(view.body).toMatchObject({
      state: 'READY',
      delivery: { status: 'DELIVERED', deliveredAt: expect.any(String) as unknown },
    });
    // The verification names the recipient as the actor.
    const actor = await one<{ actor_type: string; actor_id: string }>(
      `SELECT actor_type, actor_id::text FROM app.cur_state_event
        WHERE aggregate_id = $1 AND to_status = 'DELIVERED'`,
      [s.deliveryId],
    );
    expect(actor).toEqual({ actor_type: 'RECIPIENT', actor_id: s.deliveryId });
  });

  it('T-RCP-04: recipient regenerate before lockout → REGENERATE_NOT_ALLOWED; after lockout + recipient OTP (CODE_REGEN) → new codes; over the cap → REGEN_LIMIT_REACHED', async () => {
    const s = await setup();
    const cookie = await openSession(s);
    await reveal(s);
    await pickUp(s);
    const sendsBefore = messaging.sends.filter((m) => m.to === s.phone).length;
    const early = await rpost(s.token, '/codes/regenerate', {}, cookie);
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ code: 'REGENERATE_NOT_ALLOWED' });
    expect(messaging.sends.filter((m) => m.to === s.phone)).toHaveLength(sendsBefore);

    const before = await codes(s.deliveryId, 'DELIVERY');
    const stage = await stageId(s.deliveryId, 'DELIVERY');
    await owner.query(
      `UPDATE app.cur_handover_stage SET attempts = 5, locked_at = $2 WHERE id = $1`,
      [stage, clock.now()],
    );
    clock.advance(31_000);
    const sent = await rpost(s.token, '/codes/regenerate', {}, cookie);
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    const { otpId } = sent.body as { otpId: string };
    const otpCode = lastOtp(s);
    expect((await otpRows(s.deliveryId)).at(-1)).toMatchObject({
      id: otpId,
      purpose: 'CODE_REGEN',
    });
    const wrongCode = String((Number(otpCode) + 1) % 1e6).padStart(6, '0');
    expect(
      (await rpost(s.token, '/codes/regenerate', { otpId, otpCode: wrongCode }, cookie)).body,
    ).toMatchObject({ code: 'OTP_INVALID' });
    const done = await rpost(s.token, '/codes/regenerate', { otpId, otpCode }, cookie);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toEqual({ regeneratedCount: 1, regenerationsLeft: 2 });
    const after = await codes(s.deliveryId, 'DELIVERY');
    expect(after['TRAVELER']).not.toBe(before['TRAVELER']);
    expect(after['COUNTERPARTY']).not.toBe(before['COUNTERPARTY']);
    expect(
      await one<{ attempts: number; locked_at: Date | null }>(
        `SELECT attempts, locked_at FROM app.cur_handover_stage WHERE id = $1`,
        [stage],
      ),
    ).toEqual({ attempts: 0, locked_at: null });
    const audit = await one<{ actor_type: string; actor_id: string }>(
      `SELECT actor_type, actor_id::text FROM app.plt_audit_log
        WHERE action = 'HANDOVER_CODES_REGENERATE' AND entity_id = $1`,
      [stage],
    );
    expect(audit).toEqual({ actor_type: 'RECIPIENT', actor_id: s.deliveryId });

    // At the cap: refused before any OTP.
    await owner.query(
      `UPDATE app.cur_handover_stage SET attempts = 5, locked_at = $2, regenerated_count = 3 WHERE id = $1`,
      [stage, clock.now()],
    );
    clock.advance(31_000);
    const capped = await rpost(s.token, '/codes/regenerate', {}, cookie);
    expect(capped.status).toBe(409);
    expect(capped.body).toMatchObject({ code: 'REGEN_LIMIT_REACHED' });
  });

  it('T-PND-06 (recipient): the recipient claims the DELIVERY handover → cur_handover_claim (RECIPIENT), claimed_at earliest, no transition; on a VERIFIED stage → STATE_CONFLICT', async () => {
    const s = await setup();
    const cookie = await openSession(s);
    await reveal(s);
    await pickUp(s);
    const claimedAt = at(-10 * MINUTE).toISOString();
    const res = await rpost(s.token, '/handover-claim', { claimedAt }, cookie);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      deliveryId: s.deliveryId,
      stage: 'DELIVERY',
      party: 'RECIPIENT',
      claimedAt,
    });
    const claim = await one<{ party: string; n: number }>(
      `SELECT claimed_by_party AS party, count(*) OVER ()::int AS n FROM app.cur_handover_claim
        WHERE handover_stage_id = $1`,
      [await stageId(s.deliveryId, 'DELIVERY')],
    );
    expect(claim).toEqual({ party: 'RECIPIENT', n: 1 });
    expect(
      await one<{ status: string }>(`SELECT status FROM app.cur_delivery WHERE id = $1`, [
        s.deliveryId,
      ]),
    ).toEqual({ status: 'IN_TRANSIT' });
    await onTime(s);
    const c = await codes(s.deliveryId, 'DELIVERY');
    expect((await rpost(s.token, '/deliver', { code: c['TRAVELER'] }, cookie)).status).toBe(200);
    const late = await rpost(s.token, '/handover-claim', {}, cookie);
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: 'STATE_CONFLICT' });
  });

  it('T-RCP-05 / T-SUP-01: NOT_DELIVERED before the deadline + CFG-LOST-CLAIM-GRACE → LOST_CLAIM_TOO_EARLY with reportableFrom, nothing stored; after → stored and emitted; the report opens one support case (RECIPIENT, first message decrypts to the text); a redelivery opens none', async () => {
    const s = await setup();
    const cookie = await openSession(s);
    const description = 'Nobody came to the bus stand with my parcel';
    secrets.add(description);
    const expected = await one<{ expected_arrival_at: Date }>(
      `SELECT expected_arrival_at FROM app.cur_delivery WHERE id = $1`,
      [s.deliveryId],
    );
    const tooEarly = await rpost(
      s.token,
      '/report',
      { type: 'NOT_DELIVERED', description },
      cookie,
    );
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body).toMatchObject({
      code: 'LOST_CLAIM_TOO_EARLY',
      reportableFrom: new Date(expected.expected_arrival_at.getTime() + DAY).toISOString(),
    });
    const stored = () =>
      owner
        .query(`SELECT 1 FROM app.cur_recipient_report WHERE delivery_id = $1`, [s.deliveryId])
        .then((r) => r.rowCount);
    expect(await stored()).toBe(0);

    await owner.query(`UPDATE app.cur_delivery SET expected_arrival_at = $2 WHERE id = $1`, [
      s.deliveryId,
      at(-DAY - HOUR),
    ]);
    const ok = await rpost(s.token, '/report', { type: 'NOT_DELIVERED', description }, cookie);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const { reportId } = ok.body as { reportId: string };
    expect(await stored()).toBe(1);
    const enc = await one<{ description_enc: Buffer }>(
      `SELECT description_enc FROM app.cur_recipient_report WHERE id = $1`,
      [reportId],
    );
    expect(enc.description_enc.toString('utf8')).not.toContain(description);
    const events = await owner.query<{ payload: Body }>(
      `SELECT payload FROM app.plt_outbox WHERE event_name = 'custody.recipient.report_submitted'
          AND aggregate_id = $1`,
      [s.deliveryId],
    );
    expect(events.rows.map((r) => r.payload)).toEqual([
      {
        reportId,
        deliveryId: s.deliveryId,
        bookingId: s.bookingId,
        type: 'NOT_DELIVERED',
        isClaimType: true,
        withinClaimWindow: true,
      },
    ]);

    await worker.drain(['backoffice']);
    const cases = await supportCases(s.deliveryId);
    expect(cases).toEqual([
      {
        id: expect.any(String) as unknown,
        raised_by_type: 'RECIPIENT',
        user_id: null,
        booking_id: s.bookingId,
        category: 'RECIPIENT_REPORT',
        status: 'OPEN',
      },
    ]);
    expect(await firstMessage(cases[0]?.id ?? '')).toEqual({
      authorType: 'RECIPIENT',
      authorId: s.deliveryId,
      body: description,
    });
    await redeliver(
      'custody.recipient.report_submitted',
      s.deliveryId,
      'backoffice.open-support-case-recipient-report',
    );
    expect(await supportCases(s.deliveryId)).toHaveLength(1);
  });

  it('T-SUP-02: access.recovery.rematch_failed → one case (USER, ACCOUNT_RECOVERY, system message without personal data); a redelivery opens none', async () => {
    const userId = await signIn();
    await worker.app.get(Db).tx(() =>
      worker.app.get(Outbox).emit({
        name: 'access.recovery.rematch_failed',
        aggregateType: 'user',
        aggregateId: userId,
        payload: { userId, purpose: 'RECOVERY_REMATCH', cause: 'NO_KYC_ON_FILE' },
      }),
    );
    await worker.drain(['backoffice']);
    const cases = () =>
      owner
        .query<{
          id: string;
          raised_by_type: string;
          category: string;
          delivery_id: string | null;
        }>(
          `SELECT id::text, raised_by_type, category, delivery_id::text FROM app.ops_support_case
            WHERE user_id = $1`,
          [userId],
        )
        .then((r) => r.rows);
    const found = await cases();
    expect(found).toEqual([
      {
        id: expect.any(String) as unknown,
        raised_by_type: 'USER',
        category: 'ACCOUNT_RECOVERY',
        delivery_id: null,
      },
    ]);
    expect(await firstMessage(found[0]?.id ?? '')).toEqual({
      authorType: 'SYSTEM',
      authorId: null,
      body: 'Selfie re-match failed (RECOVERY_REMATCH, NO_KYC_ON_FILE)',
    });
    await redeliver(
      'access.recovery.rematch_failed',
      userId,
      'backoffice.open-support-case-rematch-failed',
    );
    expect(await cases()).toHaveLength(1);
  });

  it('T-SUP-01 (exception report, custody §11.2 OP-18): custody.delivery.exception_opened → one CUSTODY case for the traveler with the description; a redelivery opens none', async () => {
    const s = await setup();
    await reveal(s);
    await pickUp(s);
    const description = 'The bag was taken from the rack at night';
    secrets.add(description);
    const res = await post(s.travelerId, `${s.deliveryId}/exception-report`, {
      type: 'LOSS_REPORTED',
      description,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await worker.drain(['backoffice']);
    const cases = await supportCases(s.deliveryId);
    expect(cases).toEqual([
      {
        id: expect.any(String) as unknown,
        raised_by_type: 'USER',
        user_id: s.travelerId,
        booking_id: s.bookingId,
        category: 'CUSTODY',
        status: 'OPEN',
      },
    ]);
    expect(await firstMessage(cases[0]?.id ?? '')).toEqual({
      authorType: 'USER',
      authorId: s.travelerId,
      body: description,
    });
    await redeliver(
      'custody.delivery.exception_opened',
      s.deliveryId,
      'backoffice.open-support-case-exception',
    );
    expect(await supportCases(s.deliveryId)).toHaveLength(1);
  });

  it('T-SUP-03: support-case CHECKs, the OPEN state event, staff reads (S/O/SA allowed, F refused; list without text, detail decrypted and audited)', async () => {
    const s = await setup();
    const cookie = await openSession(s);
    const description = 'The traveler would not answer at the stop';
    secrets.add(description);
    const report = await rpost(
      s.token,
      '/report',
      { type: 'CANNOT_FIND_TRAVELER', description },
      cookie,
    );
    expect(report.status, JSON.stringify(report.body)).toBe(201);
    await worker.drain(['backoffice']);
    const [opened] = await supportCases(s.deliveryId);
    const caseId = opened?.id ?? '';
    const history = await owner.query<{ from_status: string | null; to_status: string }>(
      `SELECT from_status, to_status FROM app.ops_state_event
        WHERE aggregate_type = 'support_case' AND aggregate_id = $1`,
      [caseId],
    );
    expect(history.rows).toEqual([{ from_status: null, to_status: 'OPEN' }]);

    // CHECKs: a subject is required; a RECIPIENT case names a delivery; RESOLVED needs resolved_at; a non-system
    // message names its author.
    const bad = async (sql: string, params: unknown[]) => {
      await owner.query('SAVEPOINT chk');
      await expect(owner.query(sql, params)).rejects.toThrow(/violates check constraint/);
    };
    await owner.query('BEGIN');
    try {
      await bad(
        `INSERT INTO app.ops_support_case (id, updated_at, raised_by_type, category) VALUES ($1, $2, 'STAFF', 'OTHER')`,
        [randomUUID(), clock.now()],
      );
      await owner.query('ROLLBACK TO SAVEPOINT chk');
      await bad(
        `INSERT INTO app.ops_support_case (id, updated_at, raised_by_type, user_id, category) VALUES ($1, $2, 'RECIPIENT', $3, 'OTHER')`,
        [randomUUID(), clock.now(), s.senderId],
      );
      await owner.query('ROLLBACK TO SAVEPOINT chk');
      await bad(
        `INSERT INTO app.ops_support_case (id, updated_at, raised_by_type, user_id, category, status) VALUES ($1, $2, 'USER', $3, 'OTHER', 'RESOLVED')`,
        [randomUUID(), clock.now(), s.senderId],
      );
      await owner.query('ROLLBACK TO SAVEPOINT chk');
      await bad(
        `INSERT INTO app.ops_support_message (id, created_at, case_id, author_type, body_enc) VALUES ($1, $2, $3, 'USER', $4)`,
        [randomUUID(), clock.now(), caseId, Buffer.from('x')],
      );
    } finally {
      await owner.query('ROLLBACK');
    }

    const support = await staffWith(['SUPPORT']);
    const ops = await staffWith(['OPS']);
    const senior = await staffWith(['SENIOR_ADMIN']);
    const finance = await staffWith(['FINANCE']);
    for (const staff of [support, ops, senior]) {
      const list = await adminGet(staff, `?deliveryId=${s.deliveryId}`);
      expect(list.status, JSON.stringify(list.body)).toBe(200);
      expect((list.body as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([caseId]);
      expect(JSON.stringify(list.body)).not.toContain(description);
    }
    expect((await adminGet(finance, `?deliveryId=${s.deliveryId}`)).status).toBe(403);
    expect((await adminGet(finance, `/${caseId}`)).status).toBe(403);
    expect((await adminGet(support, '?status=NOPE')).status).toBe(400);
    expect((await adminGet(support, `/${randomUUID()}`)).status).toBe(404);

    const detail = await adminGet(support, `/${caseId}`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.headers['cache-control']).toBe('no-store');
    expect(detail.body).toMatchObject({
      id: caseId,
      raisedByType: 'RECIPIENT',
      deliveryId: s.deliveryId,
      category: 'RECIPIENT_REPORT',
      status: 'OPEN',
      messages: [{ authorType: 'RECIPIENT', authorId: s.deliveryId, body: description }],
      history: [{ fromStatus: null, toStatus: 'OPEN' }],
    });
    const audited = await owner.query<{ actor_id: string }>(
      `SELECT actor_id::text FROM app.plt_audit_log WHERE action = 'SUPPORT_CASE_VIEW' AND entity_id = $1`,
      [caseId],
    );
    expect(audited.rows).toEqual([{ actor_id: support.id }]);
    const auditText = await owner.query<{ t: string }>(
      `SELECT row_to_json(a)::text AS t FROM app.plt_audit_log a WHERE action = 'SUPPORT_CASE_VIEW'`,
    );
    for (const r of auditText.rows) expect(r.t).not.toContain(description);
  });

  it('T-HND-12: every outbound message body and template variable of a full journey (console adapter capture) contains neither code of any stage', async () => {
    const s = await setup('COD');
    const templatesBefore = workerMessaging.templates.length;
    await worker.app.get(Db).tx(() =>
      worker.app.get(Outbox).emit({
        name: 'marketplace.booking.confirmed',
        aggregateType: 'booking',
        aggregateId: s.bookingId,
        payload: {
          bookingId: s.bookingId,
          shipmentId: s.shipmentId,
          tripId: s.tripId,
          senderId: s.senderId,
          travelerId: s.travelerId,
          initiator: 'SENDER',
          status: 'CONFIRMED',
          paymentMethod: 'COD',
        },
      }),
    );
    await worker.drain(['comms', 'backoffice']);
    const allCodes = new Set<string>();
    const collect = async () => {
      for (const name of ['PICKUP', 'DELIVERY']) {
        for (const c of Object.values(await codes(s.deliveryId, name))) allCodes.add(c);
      }
    };
    await collect();
    const cookie = await openSession(s);
    await reveal(s);
    await pickUp(s);
    await worker.drain(['comms', 'backoffice']);
    // A lockout and a recipient regenerate, so the new DELIVERY codes are covered too.
    await owner.query(
      `UPDATE app.cur_handover_stage SET attempts = 5, locked_at = $2 WHERE id = $1`,
      [await stageId(s.deliveryId, 'DELIVERY'), clock.now()],
    );
    clock.advance(31_000);
    const sent = await rpost(s.token, '/codes/regenerate', {}, cookie);
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    const regen = await rpost(
      s.token,
      '/codes/regenerate',
      { otpId: (sent.body as { otpId: string }).otpId, otpCode: lastOtp(s) },
      cookie,
    );
    expect(regen.status, JSON.stringify(regen.body)).toBe(200);
    await collect();
    await onTime(s);
    const cash = await post(s.travelerId, `${s.deliveryId}/cash-received`, { stage: 'DELIVERY' });
    expect(cash.status, JSON.stringify(cash.body)).toBe(200);
    const view = await rget(s.token, '', cookie);
    expect(view.body).toMatchObject({
      delivery: { codAmountPaise: PRICE, cashConfirmedAt: expect.any(String) as unknown },
    });
    const c = await codes(s.deliveryId, 'DELIVERY');
    const done = await rpost(s.token, '/deliver', { code: c['TRAVELER'] }, cookie);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await worker.drain(['comms', 'backoffice']);

    const journey = workerMessaging.templates.slice(templatesBefore);
    expect(journey.length).toBeGreaterThan(0);
    expect(journey.some((t) => t.to === s.phone)).toBe(true);
    const text = JSON.stringify(journey.map((t) => t.message));
    for (const code of allCodes) expect(text).not.toMatch(new RegExp(`(?<!\\d)${code}(?!\\d)`));
    // The recipient's authentication messages carry only their OTP, never a handover code.
    for (const m of messaging.sends.filter((x) => x.to === s.phone)) {
      expect(allCodes.has(m.code)).toBe(false);
    }
  });

  it('T-PRV-CUS-01: over the full journeys, recipient OTPs, reports and exception reports: no code, token, cookie, phone or report text in logs, events or error bodies', async () => {
    const logText = logs.text() + workerLogs.text();
    const outbox = (
      await owner.query<{ payload: Body }>(`SELECT payload FROM app.plt_outbox`)
    ).rows.map((r) => JSON.stringify(r.payload));
    const errors = errorBodies.join('\n');
    expect(secrets.size).toBeGreaterThan(10);
    for (const secret of secrets) {
      if (secret === '') continue;
      const pattern = /^\d{6}$/.test(secret)
        ? new RegExp(`(?<!\\d)${secret}(?!\\d)`)
        : new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      expect(logText).not.toMatch(pattern);
      for (const p of outbox) expect(p).not.toMatch(pattern);
      expect(errors).not.toMatch(pattern);
    }
    // The recipient path is redacted in request logs.
    expect(logText).toContain('/api/v1/recipient/');
  });
});
