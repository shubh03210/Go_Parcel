// Shipments through HTTP and the shipments contracts against a migrated database with the alpha seeds (Plan P3-06;
// shipments spec §3 … §7, §9 … §13; tests T-SHP-01 … T-SHP-28 and the behavioural part of T-DB-SHP-01; P3-07 adds the
// draft estimate, T-PRC-01, with the price tables projected from the alpha config at start). The parcel
// routes run in the HTTP app (api_rw) with a fake `money` dues contract (§16); the retention sweeper, the PD-42
// handler and the §6.3 contracts run in the worker's modules (worker_rw). Both share a test clock.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { CURRENT_DECLARATION_TEXT_VERSION, LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { MoneyDues, MoneyLedger } from '../../src/modules/money/contracts/index.js';
import { DuesReads } from '../../src/modules/money/dues/application/dues-reads.js';
import { seedSenderDues } from '../support/money';
import { ShipmentCommands } from '../../src/modules/shipments/contracts/index.js';
import {
  DraftRetentionSweeper,
  ResetDraftsHandler,
} from '../../src/modules/shipments/shipments/application/draft-deletion.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { Sweep } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed, startMessagingApp } from '../support/messaging-app';
import { CHECK, insertRow, rows, sqlState } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const DAY = 86_400_000;
// Alpha seed corridor (P3-02): Indore – Bhopal – Satna have city-pair rows; Dewas has none with Indore.
const INDORE = '9d558757-6ccc-5e45-9ff0-4a4c0db1cf50';
const BHOPAL = '3b882e15-e6d5-5361-8aa3-89176b457716';
const SATNA = '03ccc047-fa70-5878-8dac-28beb1bbc279';
const DEWAS = '7ebb1fc9-e85c-5f2c-a3ec-fc1295ec83ee';
const INDORE_BHOPAL_PAIR = 'dffe7b4b-d717-507c-9394-2c847c22161f';
const RECIPIENT_PHONE = '+919812345678';
const DECLARATION = {
  declaration: {
    textVersion: CURRENT_DECLARATION_TEXT_VERSION,
    typedName: 'Asha Verma',
    accepted: true,
  },
};

interface Sender {
  token: string;
  userId: string;
  phone: string;
}

type Body = Record<string, unknown>;

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

/**
 * The `money` dues test double (shipments spec §16): users in `owing` have unpaid sender dues. With `real` set it
 * answers through the real read (P5-07, T-DUE-02).
 */
class FakeMoneyDues {
  readonly owing = new Set<string>();
  real: DuesReads | null = null;
  readonly hasUnpaidSenderDues = (userId: string): Promise<boolean> =>
    this.real?.hasUnpaidSenderDues(userId) ?? Promise.resolve(this.owing.has(userId));
}

describe('shipments (P3-06)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let worker: TestWorker;
  let commands: ShipmentCommands;
  let workerDb: Db;
  const clock = new TestClock('2026-12-28T00:00:00Z');
  const messaging = new FakeMessagingAdapter();
  const dues = new FakeMoneyDues();
  const apiMetrics: string[] = [];
  const workerMetrics: string[] = [];
  const categories = new Map<string, string>();
  const category = (code: string): string => {
    const id = categories.get(code);
    if (id === undefined) throw new Error(`no seed category ${code}`);
    return id;
  };
  const iso = (offsetMs: number): string =>
    new Date(clock.now().getTime() + offsetMs).toISOString();

  // --- HTTP helpers ---------------------------------------------------------------------------------------
  const send = (method: 'post' | 'patch', s: Sender, path: string, body: Body = {}) =>
    request(server)
      [method](`/api/v1${path}`)
      .set('Authorization', `Bearer ${s.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const post = (s: Sender, path: string, body?: Body) => send('post', s, path, body);
  const patch = (s: Sender, path: string, body: Body) => send('patch', s, path, body);
  const get = (s: Sender, path: string) =>
    request(server).get(`/api/v1${path}`).set('Authorization', `Bearer ${s.token}`);

  let phoneSeq = 0;
  /** A signed-in user, by default with a VERIFIED KYC record. */
  const sender = async (options: { kyc?: boolean } = {}): Promise<Sender> => {
    clock.advance(31_000); // OTP resend cool-down
    const phone = `+9197${String(++phoneSeq).padStart(8, '0')}`;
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
    const userId = claimsOf(token)['sub'] as string;
    if (options.kyc !== false) await setKyc(userId, 'VERIFIED');
    return { token, userId, phone };
  };
  const setKyc = async (userId: string, status: 'VERIFIED' | 'PENDING'): Promise<void> => {
    const [existing] = (
      await owner.query<{ id: string }>('SELECT id::text FROM app.kyc_record WHERE user_id = $1', [
        userId,
      ])
    ).rows;
    const id = existing?.id ?? randomUUID();
    if (existing === undefined) {
      await insertRow(owner, 'kyc_record', { id, updated_at: clock.now(), user_id: userId });
    }
    await owner.query(`UPDATE app.kyc_record SET status = $2, verified_at = $3 WHERE id = $1`, [
      id,
      status,
      status === 'VERIFIED' ? clock.now() : null,
    ]);
  };

  /** Every field a publish needs (§5.2), Indore → Bhopal. */
  const full = (over: Body = {}): Body => ({
    originCityId: INDORE,
    destinationCityId: BHOPAL,
    sizeClass: 'S',
    weightG: 1500,
    categoryId: category('BOOKS_STATIONERY'),
    description: 'Two books, wrapped',
    declaredValuePaise: 150_000,
    fragile: false,
    windowStart: iso(DAY),
    windowEnd: iso(3 * DAY),
    recipient: { name: 'Ravi Kumar', phone: RECIPIENT_PHONE, consent: true },
    paymentMethod: 'ONLINE',
    ...over,
  });
  /** POST /shipments with the fields; returns the id. */
  const draft = async (s: Sender, fields: Body = full()): Promise<string> => {
    const res = await post(s, '/shipments', fields);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    clock.advance(5); // distinct UUIDv7 times for ordered reads
    return (res.body as { id: string }).id;
  };
  const publish = (s: Sender, id: string, body: Body = DECLARATION) =>
    post(s, `/shipments/${id}/publish`, body);
  const published = async (s: Sender, fields: Body = full()): Promise<string> => {
    const id = await draft(s, fields);
    const res = await publish(s, id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return id;
  };

  // --- database helpers -----------------------------------------------------------------------------------
  const shipmentRow = async (id: string) =>
    (
      await owner.query<{
        status: string;
        published_at: Date | null;
        expires_at: Date | null;
        window_end: Date | null;
        cancelled_at: Date | null;
        description: string | null;
        recipient_name_enc: Buffer | null;
        recipient_phone_enc: Buffer | null;
        recipient_phone_hmac: Buffer | null;
        recipient_is_sender: boolean;
        recipient_consent: boolean;
        payment_method: string | null;
      }>('SELECT * FROM app.shp_shipment WHERE id = $1', [id])
    ).rows[0];
  const stateEvents = async (id: string) =>
    (
      await owner.query<{ from_status: string | null; to_status: string; cause: string }>(
        `SELECT from_status, to_status, cause FROM app.shp_state_event
          WHERE aggregate_id = $1 AND aggregate_type = 'shipment' ORDER BY created_at, id`,
        [id],
      )
    ).rows;
  const declarations = async (id: string) =>
    (
      await owner.query<{
        id: string;
        text_version: string;
        typed_name_enc: Buffer;
        ip_hmac: Buffer | null;
        signed_at: Date;
      }>(
        `SELECT id::text AS id, text_version, typed_name_enc, ip_hmac, signed_at FROM app.shp_declaration
          WHERE shipment_id = $1 ORDER BY signed_at, created_at, 1`,
        [id],
      )
    ).rows;
  const eventsOf = async (name: string, id: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY created_at, id`,
        [name, id],
      )
    ).rows.map((r) => r.payload);
  const setSwitch = (key: string, state: 'ON' | 'PAUSED') =>
    owner.query(`UPDATE app.plt_switch SET state = $2 WHERE key = $1 AND scope_id IS NULL`, [
      key,
      state,
    ]);
  const setConfig = async (key: string, value: unknown): Promise<void> => {
    await owner.query(`UPDATE app.plt_config_value SET value = $2::jsonb WHERE key = $1`, [
      key,
      JSON.stringify(value),
    ]);
    await app.get(Config).reload();
  };
  const codeOf = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      if (error instanceof DomainError) return error.code;
      throw error;
    }
    return 'ok';
  };
  const issues = (body: unknown) => (body as { errors?: { path: string; code: string }[] }).errors;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    const seeded = await owner.query<{ id: string; code: string }>(
      'SELECT id::text, code FROM app.shp_category',
    );
    for (const c of seeded.rows) categories.set(c.code, c.id);
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: apiMetrics,
      overrides: [{ provide: MoneyDues, useValue: dues }],
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: workerMetrics,
    });
    commands = worker.app.get(ShipmentCommands);
    workerDb = worker.app.get(Db);
    // `shipments.sync-price-config` projects the applied pricing config into the price tables (P3-07, OP-10).
    await worker.drain(['shipments']);
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
    await owner.end();
    await database.stop();
  });

  // --- §4 drafts --------------------------------------------------------------------------------------------

  it('T-SHP-11: autosave — POST with two fields, PATCH the others over time; GET returns them with the recipient decrypted', async () => {
    const s = await sender({ kyc: false });
    const created = await post(s, '/shipments', { originCityId: INDORE, sizeClass: 'M' }).expect(
      201,
    );
    const id = (created.body as { id: string }).id;
    expect(created.body).toMatchObject({
      status: 'DRAFT',
      originCityId: INDORE,
      destinationCityId: null,
      sizeClass: 'M',
      published: false,
      recipient: { isSender: false, name: null, phone: null, consent: false },
    });
    expect(await stateEvents(id)).toEqual([
      { from_status: null, to_status: 'DRAFT', cause: 'CREATED' },
    ]);
    await patch(s, `/shipments/${id}`, { destinationCityId: BHOPAL, weightG: 3000 }).expect(200);
    clock.advance(60_000);
    await patch(s, `/shipments/${id}`, {
      description: '  A pressure cooker  ',
      recipient: { name: 'Ravi Kumar', phone: '98123 45678', consent: true },
      fragile: true,
    }).expect(200);
    const res = await get(s, `/shipments/${id}`).expect(200);
    expect(res.body).toMatchObject({
      id,
      status: 'DRAFT',
      originCityId: INDORE,
      destinationCityId: BHOPAL,
      sizeClass: 'M',
      weightG: 3000,
      description: 'A pressure cooker',
      fragile: true,
      recipient: { isSender: false, name: 'Ravi Kumar', phone: RECIPIENT_PHONE, consent: true },
      publishedAt: null,
      declarationSignedAt: null,
    });
    // Not editable by someone else; existence is not revealed.
    const other = await sender();
    await get(other, `/shipments/${id}`).expect(404);
    await patch(other, `/shipments/${id}`, { weightG: 10 }).expect(404);
    await get(s, '/shipments/not-a-uuid').expect(404);
    // `null` clears a field of the draft.
    expect((await patch(s, `/shipments/${id}`, { weightG: null }).expect(200)).body).toMatchObject({
      weightG: null,
    });
  });

  it('T-SHP-01: unknown or inactive city → VALIDATION_FAILED; same origin and destination → same_city', async () => {
    const s = await sender();
    const inactive = await rows.city(owner, { active: false });
    let res = await post(s, '/shipments', { originCityId: randomUUID() }).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'originCityId', code: 'unknown' }]);
    res = await post(s, '/shipments', { destinationCityId: inactive }).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'destinationCityId', code: 'inactive' }]);
    res = await post(s, '/shipments', { originCityId: INDORE, destinationCityId: INDORE }).expect(
      400,
    );
    expect(issues(res.body)).toEqual([{ path: 'destinationCityId', code: 'same_city' }]);
    const id = await draft(s, { originCityId: INDORE });
    res = await patch(s, `/shipments/${id}`, { destinationCityId: INDORE }).expect(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(issues(res.body)).toEqual([{ path: 'destinationCityId', code: 'same_city' }]);
    await post(s, '/shipments', { originCityId: 'Indore' }).expect(400);
  });

  it('T-SHP-02: a size outside S/M/L is refused; CFG-SIZE-DIMENSIONS is served to the form', async () => {
    const s = await sender();
    const res = await post(s, '/shipments', { sizeClass: 'XL' }).expect(400);
    expect(issues(res.body)?.[0]?.path).toBe('sizeClass');
    const form = await get(s, '/shipment-categories').expect(200);
    const dimensions = await app.get(Config).get('CFG-SIZE-DIMENSIONS');
    expect((form.body as { sizeClasses: unknown }).sizeClasses).toEqual(
      (['S', 'M', 'L'] as const).map((sizeClass) => ({ sizeClass, ...dimensions[sizeClass] })),
    );
  });

  it('T-SHP-03: 0 g and above the size class limit (maxWeightG, OP-2) → VALIDATION_FAILED', async () => {
    const s = await sender();
    const limit = (await app.get(Config).get('CFG-SIZE-DIMENSIONS')).S.maxWeightG;
    let res = await post(s, '/shipments', { weightG: 0 }).expect(400);
    expect(issues(res.body)?.[0]?.path).toBe('weightG');
    res = await post(s, '/shipments', { sizeClass: 'S', weightG: limit + 1 }).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'weightG', code: 'above_class_limit' }]);
    const id = await draft(s, { sizeClass: 'M', weightG: limit + 1 });
    // Changing the class re-checks the stored weight.
    res = await patch(s, `/shipments/${id}`, { sizeClass: 'S' }).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'weightG', code: 'above_class_limit' }]);
    await patch(s, `/shipments/${id}`, { sizeClass: 'S', weightG: limit }).expect(200);
  });

  it('T-SHP-04: prohibited categories are not listed and not selectable; a category made prohibited after the draft fails publish', async () => {
    const s = await sender();
    const list = (await get(s, '/shipment-categories').expect(200)).body as {
      items: { code: string }[];
      prohibitedExamples: string[];
    };
    const codes = list.items.map((c) => c.code);
    expect(codes).toContain('DOCUMENTS');
    expect(codes).not.toContain('WEAPONS');
    expect(codes).not.toContain('NARCOTICS');
    expect(list.prohibitedExamples).toContain('Weapons, ammunition and explosives');
    const id = await draft(s, full({ categoryId: undefined }));
    let res = await patch(s, `/shipments/${id}`, { categoryId: category('WEAPONS') }).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'categoryId', code: 'prohibited' }]);

    const later = await rows.category(owner, { name: 'Test sealed boxes' });
    await patch(s, `/shipments/${id}`, { categoryId: later }).expect(200);
    await owner.query('UPDATE app.shp_category SET prohibited = true WHERE id = $1', [later]);
    res = await publish(s, id).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'categoryId', code: 'prohibited' }]);
    expect((await shipmentRow(id))?.status).toBe('DRAFT');
  });

  it('T-SHP-05: descriptions of 4 and 201 characters are refused; the CHECK refuses them in direct SQL', async () => {
    const s = await sender();
    for (const description of ['abcd', 'x'.repeat(201), '   abcd   ']) {
      const res = await post(s, '/shipments', { description }).expect(400);
      expect(issues(res.body)?.[0]?.path).toBe('description');
    }
    await post(s, '/shipments', { description: 'x'.repeat(200) }).expect(201);
    const id = await draft(s, {});
    expect(
      await sqlState(
        owner.query(`UPDATE app.shp_shipment SET description = 'abcd' WHERE id = $1`, [id]),
      ),
    ).toBe(CHECK);
  });

  it('T-SHP-06: 99 paise → VALIDATION_FAILED; ₹5,000 is accepted', async () => {
    const s = await sender();
    const res = await post(s, '/shipments', { declaredValuePaise: 99 }).expect(400);
    expect(issues(res.body)?.[0]?.path).toBe('declaredValuePaise');
    const ok = await post(s, '/shipments', { declaredValuePaise: 500_000 }).expect(201);
    expect(ok.body).toMatchObject({ declaredValuePaise: 500_000 });
    await post(s, '/shipments', { declaredValuePaise: 100 }).expect(201);
  });

  it('T-SHP-07: a window ending before it starts or in the past → field errors; fragile is stored', async () => {
    const s = await sender();
    let res = await post(s, '/shipments', {
      windowStart: iso(2 * DAY),
      windowEnd: iso(DAY),
    }).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'windowEnd', code: 'window_order' }]);
    res = await post(s, '/shipments', { windowEnd: iso(-60_000) }).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'windowEnd', code: 'window_past' }]);
    const id = await draft(s, { windowStart: iso(DAY), fragile: true });
    res = await patch(s, `/shipments/${id}`, { windowEnd: iso(DAY - 60_000) }).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'windowEnd', code: 'window_order' }]);
    const ok = await patch(s, `/shipments/${id}`, { windowEnd: iso(2 * DAY) }).expect(200);
    expect(ok.body).toMatchObject({ fragile: true, windowEnd: iso(2 * DAY) });
    await post(s, '/shipments', { windowEnd: 'tomorrow' }).expect(400);
  });

  it("T-SHP-08: bad name length or a non-Indian number → errors; the sender's own number is accepted (send to yourself)", async () => {
    const s = await sender();
    const recipient = (over: Body) => ({
      recipient: { name: 'Ravi Kumar', phone: RECIPIENT_PHONE, consent: true, ...over },
    });
    for (const [over, path] of [
      [{ name: 'R' }, 'recipient.name'],
      [{ name: 'R'.repeat(61) }, 'recipient.name'],
      [{ phone: '+14155550100' }, 'recipient.phone'],
      [{ phone: '12345' }, 'recipient.phone'],
      [{ phone: undefined }, 'recipient.phone'],
    ] as const) {
      const res = await post(s, '/shipments', recipient(over)).expect(400);
      expect(issues(res.body)?.map((i) => i.path)).toContain(path);
    }
    const own = await post(s, '/shipments', recipient({ phone: s.phone })).expect(201);
    expect(own.body).toMatchObject({ recipient: { isSender: false, phone: s.phone } });
  });

  it('T-SHP-09: publish with consent false → VALIDATION_FAILED; isSender → consent true and no recipient ciphertext (OP-4)', async () => {
    const s = await sender();
    const id = await draft(
      s,
      full({ recipient: { name: 'Ravi Kumar', phone: RECIPIENT_PHONE, consent: false } }),
    );
    const res = await publish(s, id).expect(400);
    expect(issues(res.body)).toEqual([{ path: 'recipient.consent', code: 'consent_required' }]);

    const self = await patch(s, `/shipments/${id}`, { recipient: { isSender: true } }).expect(200);
    expect(self.body).toMatchObject({
      recipient: { isSender: true, name: null, phone: null, consent: true },
    });
    expect(await shipmentRow(id)).toMatchObject({
      recipient_is_sender: true,
      recipient_consent: true,
      recipient_name_enc: null,
      recipient_phone_enc: null,
      recipient_phone_hmac: null,
    });
    await post(s, '/shipments', { recipient: { isSender: true, name: 'Ravi Kumar' } }).expect(400);
    await publish(s, id).expect(200);
  });

  it('T-SHP-10: ONLINE, CASH_PICKUP and COD are stored; a paused payment switch does not block a draft', async () => {
    const s = await sender();
    await setSwitch('SWITCH-PAY-COD', 'PAUSED');
    try {
      for (const paymentMethod of ['ONLINE', 'CASH_PICKUP', 'COD']) {
        const id = await draft(s, { paymentMethod });
        expect((await shipmentRow(id))?.payment_method).toBe(paymentMethod);
      }
      // OP-20: payment switches are checked at matching and request (P4), not at publish.
      await published(s, full({ paymentMethod: 'COD' }));
    } finally {
      await setSwitch('SWITCH-PAY-COD', 'ON');
    }
    await post(s, '/shipments', { paymentMethod: 'UPI' }).expect(400);
  });

  it('T-SHP-14: PATCH 500100 paise → DECLARED_VALUE_ABOVE_CAP; cap lowered to ₹4,000 with a ₹4,500 draft → publish DECLARED_VALUE_ABOVE_CAP', async () => {
    const s = await sender();
    const id = await draft(s, full({ declaredValuePaise: 450_000 }));
    const res = await patch(s, `/shipments/${id}`, { declaredValuePaise: 500_100 }).expect(400);
    expect(res.body).toMatchObject({
      code: 'DECLARED_VALUE_ABOVE_CAP',
      capPaise: 500_000,
      errors: [{ path: 'declaredValuePaise', code: 'above_cap' }],
    });
    await setConfig('CFG-DECLARED-VALUE-CAP', 400_000);
    try {
      const refused = await publish(s, id).expect(400);
      expect(refused.body).toMatchObject({ code: 'DECLARED_VALUE_ABOVE_CAP', capPaise: 400_000 });
      expect((await shipmentRow(id))?.status).toBe('DRAFT');
      expect(await declarations(id)).toEqual([]);
    } finally {
      await setConfig('CFG-DECLARED-VALUE-CAP', 500_000);
    }
    await publish(s, id).expect(200);
  });

  // --- §5 declaration and publish ---------------------------------------------------------------------------

  it('T-SHP-21: publish → OPEN, published_at, expires_at = window_end, state event, shipments.shipment.published', async () => {
    const s = await sender();
    const fields = full();
    const id = await draft(s, fields);
    const res = await publish(s, id).expect(200);
    expect(res.body).toEqual({ status: 'OPEN', expiresAt: fields['windowEnd'] });
    const row = await shipmentRow(id);
    expect(row).toMatchObject({ status: 'OPEN', published_at: clock.now() });
    expect(row?.expires_at?.toISOString()).toBe(fields['windowEnd']);
    expect(await stateEvents(id)).toEqual([
      { from_status: null, to_status: 'DRAFT', cause: 'CREATED' },
      { from_status: 'DRAFT', to_status: 'OPEN', cause: 'PUBLISHED' },
    ]);
    expect(await eventsOf('shipments.shipment.published', id)).toEqual([
      { shipmentId: id, originCityId: INDORE, destinationCityId: BHOPAL, sizeClass: 'S' },
    ]);
    expect((await get(s, `/shipments/${id}`).expect(200)).body).toMatchObject({
      status: 'OPEN',
      published: true,
      declarationSignedAt: clock.now().toISOString(),
    });
    expect(
      metricsNamed(apiMetrics, 'shipments.publish_total').some((m) => m['outcome'] === 'OK'),
    ).toBe(true);
  });

  it('T-SHP-09 / §5.2: publish of an incomplete draft → VALIDATION_FAILED with every failing path', async () => {
    const s = await sender();
    const id = await draft(s, { originCityId: INDORE, sizeClass: 'S' });
    const res = await publish(s, id).expect(400);
    expect(issues(res.body)?.map((i) => i.path)).toEqual([
      'destinationCityId',
      'weightG',
      'categoryId',
      'description',
      'declaredValuePaise',
      'windowStart',
      'windowEnd',
      'paymentMethod',
      'recipient',
      'recipient.consent',
    ]);
  });

  it('T-SHP-15: publish without a declaration, not accepted, with an old text version or a 1-character name → VALIDATION_FAILED path declaration; the parcel stays DRAFT', async () => {
    const s = await sender();
    const id = await draft(s);
    const declaration = DECLARATION.declaration;
    for (const [body, code] of [
      [{}, 'missing'],
      [{ declaration: { ...declaration, accepted: false } }, 'not_accepted'],
      [{ declaration: { ...declaration, textVersion: '2026-01-01' } }, 'old_version'],
      [{ declaration: { ...declaration, typedName: ' A ' } }, 'name_length'],
      [{ declaration: { ...declaration, typedName: 'A'.repeat(81) } }, 'name_length'],
    ] as const) {
      const res = await publish(s, id, body).expect(400);
      expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(issues(res.body)).toEqual([{ path: 'declaration', code }]);
    }
    expect((await shipmentRow(id))?.status).toBe('DRAFT');
    expect(await declarations(id)).toEqual([]);
  });

  it('T-SHP-16: publish stores one declaration with version, encrypted typed name, ip_hmac and signed_at; republish after withdraw adds a second', async () => {
    const s = await sender();
    const id = await published(s);
    const [first] = await declarations(id);
    expect(first).toMatchObject({
      text_version: CURRENT_DECLARATION_TEXT_VERSION,
      signed_at: clock.now(),
    });
    expect(first?.ip_hmac).toBeInstanceOf(Buffer);
    expect(first?.typed_name_enc.toString('utf8')).not.toContain('Asha');
    const crypto = worker.app.get(Crypto);
    const name = await crypto.decrypt(
      first?.typed_name_enc ?? Buffer.alloc(0),
      `shp_declaration.typed_name_enc:${first?.id ?? ''}`,
    );
    expect(name.toString('utf8')).toBe('Asha Verma');
    clock.advance(60_000);
    await post(s, `/shipments/${id}/withdraw`).expect(200);
    await publish(s, id).expect(200);
    expect(await declarations(id)).toHaveLength(2);
  });

  it('T-DUE-02 (publish): unpaid sender dues of any amount, written off too, → DUES_BLOCKED through the real read; reversal decided → published', async () => {
    const s = await sender();
    const id = await draft(s);
    const { duesItemId } = await seedSenderDues(app.get(Db), app.get(MoneyLedger), {
      senderId: s.userId,
      feePaise: 1,
    });
    dues.real = app.get(DuesReads);
    try {
      expect((await publish(s, id).expect(403)).body).toMatchObject({ code: 'DUES_BLOCKED' });
      await owner.query(`UPDATE app.ldg_dues_item SET written_off_at = $2 WHERE id = $1`, [
        duesItemId,
        clock.now(),
      ]);
      expect((await publish(s, id).expect(403)).body).toMatchObject({ code: 'DUES_BLOCKED' });
      await owner.query(`UPDATE app.ldg_dues_item SET reversal_decided_at = $2 WHERE id = $1`, [
        duesItemId,
        clock.now(),
      ]);
      await publish(s, id).expect(200);
    } finally {
      dues.real = null;
    }
  });

  it('T-SHP-17: dues (fake true) + RESTRICTED + KYC not verified → DUES_BLOCKED; same with SUSPENDED → DUES_BLOCKED (OP-5)', async () => {
    const s = await sender({ kyc: false });
    const id = await draft(s);
    dues.owing.add(s.userId);
    try {
      await owner.query(
        `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
         VALUES ($1, $2, $3, 'RELIABILITY', $2, 'SYSTEM')`,
        [randomUUID(), clock.now(), s.userId],
      );
      await owner.query(
        `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'RELIABILITY' WHERE id = $1`,
        [s.userId],
      );
      expect((await publish(s, id).expect(403)).body).toMatchObject({ code: 'DUES_BLOCKED' });
      await owner.query(
        `UPDATE app.idn_user SET status = 'SUSPENDED', status_reason = 'RISK' WHERE id = $1`,
        [s.userId],
      );
      expect((await publish(s, id).expect(403)).body).toMatchObject({ code: 'DUES_BLOCKED' });
      clock.advance(31_000); // the route guard's session cache (≤ 30 s) sees SUSPENDED now
      // Without dues the suspended sender gets ACCOUNT_SUSPENDED from the use case.
      dues.owing.delete(s.userId);
      expect((await publish(s, id).expect(403)).body).toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
      // §4.3: drafts are refused to SUSPENDED by the route guard; the owner reads are served.
      expect((await post(s, '/shipments', {}).expect(403)).body).toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
      });
      await patch(s, `/shipments/${id}`, { fragile: true }).expect(403);
      await get(s, `/shipments/${id}`).expect(200);
      await get(s, '/shipments').expect(200);
    } finally {
      dues.owing.delete(s.userId);
    }
    expect((await shipmentRow(id))?.status).toBe('DRAFT');
    expect(
      metricsNamed(apiMetrics, 'shipments.publish_total').some(
        (m) => m['outcome'] === 'DUES_BLOCKED',
      ),
    ).toBe(true);
  });

  it('T-SHP-18: no dues, open RELIABILITY + STAFF → ACCOUNT_RESTRICTED with the reasons ordered; suspended → ACCOUNT_SUSPENDED', async () => {
    const s = await sender();
    const id = await draft(s);
    for (const [reason, minutes] of [
      ['STAFF', 20],
      ['RELIABILITY', 10],
    ] as const) {
      await owner.query(
        `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
         VALUES ($1, $2, $3, $4, $2, 'SYSTEM')`,
        [randomUUID(), new Date(clock.now().getTime() - minutes * 60_000), s.userId, reason],
      );
    }
    await owner.query(
      `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'STAFF' WHERE id = $1`,
      [s.userId],
    );
    expect((await publish(s, id).expect(403)).body).toMatchObject({
      code: 'ACCOUNT_RESTRICTED',
      restrictionReasons: ['RELIABILITY', 'STAFF'],
    });
    // A restricted sender may still edit drafts, withdraw and cancel (no account guard there).
    await patch(s, `/shipments/${id}`, { fragile: true }).expect(200);
    await post(s, `/shipments/${id}/cancel`).expect(200);
    const other = await draft(s);
    await owner.query(
      `UPDATE app.idn_user SET status = 'SUSPENDED', status_reason = 'RISK' WHERE id = $1`,
      [s.userId],
    );
    expect((await publish(s, other).expect(403)).body).toMatchObject({
      code: 'ACCOUNT_SUSPENDED',
    });
  });

  it('T-SHP-19: KYC PENDING → KYC_REQUIRED with kycStatus; the draft is unchanged', async () => {
    const s = await sender({ kyc: false });
    const id = await draft(s);
    expect((await publish(s, id).expect(403)).body).toMatchObject({
      code: 'KYC_REQUIRED',
      kycStatus: 'NOT_STARTED',
    });
    await setKyc(s.userId, 'PENDING');
    const before = (await get(s, `/shipments/${id}`).expect(200)).body as Body;
    expect((await publish(s, id).expect(403)).body).toMatchObject({
      code: 'KYC_REQUIRED',
      kycStatus: 'PENDING',
    });
    expect((await get(s, `/shipments/${id}`).expect(200)).body).toEqual(before);
  });

  it('T-SHP-20: SWITCH-NEW-BOOKINGS and SWITCH-CITY-PAIR → SERVICE_PAUSED; A→B and B→A paused, A→C publishes; no pair row publishes (OP-17); the direct read sees a fresh flip', async () => {
    const s = await sender();
    const ab = await draft(s);
    await setSwitch('SWITCH-NEW-BOOKINGS', 'PAUSED');
    try {
      // The API's switch cache still says ON: only the direct read inside the transaction sees the pause.
      expect((await publish(s, ab).expect(409)).body).toMatchObject({
        code: 'SERVICE_PAUSED',
        switchKey: 'SWITCH-NEW-BOOKINGS',
      });
    } finally {
      await setSwitch('SWITCH-NEW-BOOKINGS', 'ON');
    }
    expect((await shipmentRow(ab))?.status).toBe('DRAFT');

    await owner.query(
      `INSERT INTO app.plt_switch (id, key, scope_id, state, reason, changed_at)
       VALUES ($1, 'SWITCH-CITY-PAIR', $2, 'PAUSED', 'test', $3)
       ON CONFLICT (key, scope_id) DO UPDATE SET state = 'PAUSED'`,
      [randomUUID(), INDORE_BHOPAL_PAIR, clock.now()],
    );
    try {
      const ba = await draft(s, full({ originCityId: BHOPAL, destinationCityId: INDORE }));
      for (const id of [ab, ba]) {
        expect((await publish(s, id).expect(409)).body).toMatchObject({
          code: 'SERVICE_PAUSED',
          switchKey: 'SWITCH-CITY-PAIR',
        });
        expect((await shipmentRow(id))?.status).toBe('DRAFT');
      }
      await published(s, full({ destinationCityId: SATNA }));
      await published(s, full({ destinationCityId: DEWAS }));
    } finally {
      await owner.query(
        `UPDATE app.plt_switch SET state = 'ON' WHERE key = 'SWITCH-CITY-PAIR' AND scope_id = $1`,
        [INDORE_BHOPAL_PAIR],
      );
    }
    await publish(s, ab).expect(200);
  });

  it('T-SHP-20 (matrix): the trip-side switches (SWITCH-MODE-TRAIN/BUS/CAR, SWITCH-TRAVELER-ONBOARDING) never gate a parcel publish; SWITCH-NEW-BOOKINGS does', async () => {
    for (const key of [
      'SWITCH-MODE-TRAIN',
      'SWITCH-MODE-BUS',
      'SWITCH-MODE-CAR',
      'SWITCH-TRAVELER-ONBOARDING',
      'SWITCH-NEW-BOOKINGS',
    ]) {
      const s = await sender();
      const id = await draft(s);
      await setSwitch(key, 'PAUSED');
      try {
        const res = await publish(s, id);
        if (key === 'SWITCH-NEW-BOOKINGS') {
          expect(res.status).toBe(409);
          expect(res.body).toMatchObject({ code: 'SERVICE_PAUSED', switchKey: key });
          expect((await shipmentRow(id))?.status).toBe('DRAFT');
        } else {
          expect(res.status, `${key}: ${JSON.stringify(res.body)}`).toBe(200);
        }
      } finally {
        await setSwitch(key, 'ON');
      }
    }
  }, 180_000);

  it('T-SHP-17 / T-SHP-18 / T-SHP-20 (order): one draft peeled gate by gate — dues → DUES_BLOCKED before the account, KYC, eligibility and a paused switch; then ACCOUNT_RESTRICTED → KYC_REQUIRED → VALIDATION_FAILED → SERVICE_PAUSED → OPEN (§5.3)', async () => {
    const s = await sender({ kyc: false });
    const id = await draft(s, full({ description: undefined })); // incomplete: no description
    const restriction = randomUUID();
    await owner.query(
      `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type)
       VALUES ($1, $2, $3, 'RELIABILITY', $2, 'SYSTEM')`,
      [restriction, clock.now(), s.userId],
    );
    await owner.query(
      `UPDATE app.idn_user SET status = 'RESTRICTED', status_reason = 'RELIABILITY' WHERE id = $1`,
      [s.userId],
    );
    dues.owing.add(s.userId);
    await setSwitch('SWITCH-NEW-BOOKINGS', 'PAUSED');
    const codeNow = async () => ((await publish(s, id)).body as { code?: string }).code;
    try {
      expect(await codeNow()).toBe('DUES_BLOCKED');
      dues.owing.delete(s.userId);
      expect((await publish(s, id).expect(403)).body).toMatchObject({
        code: 'ACCOUNT_RESTRICTED',
        restrictionReasons: ['RELIABILITY'],
      });
      await owner.query(
        `UPDATE app.idn_restriction SET lifted_at = $2, lifted_by_actor_type = 'SYSTEM' WHERE id = $1`,
        [restriction, clock.now()],
      );
      await owner.query(
        `UPDATE app.idn_user SET status = 'ACTIVE', status_reason = NULL WHERE id = $1`,
        [s.userId],
      );
      expect(await codeNow()).toBe('KYC_REQUIRED');
      await setKyc(s.userId, 'VERIFIED');
      expect((await publish(s, id).expect(400)).body).toMatchObject({
        code: 'VALIDATION_FAILED',
        errors: [expect.objectContaining({ path: 'description' })],
      });
      await patch(s, `/shipments/${id}`, { description: 'Two books, wrapped' }).expect(200);
      expect(await codeNow()).toBe('SERVICE_PAUSED');
      expect((await shipmentRow(id))?.status).toBe('DRAFT');
    } finally {
      dues.owing.delete(s.userId);
      await setSwitch('SWITCH-NEW-BOOKINGS', 'ON');
    }
    await publish(s, id).expect(200);
  }, 180_000);

  it('T-SHP-13: concurrent publish and PATCH — the PATCH waits for the publish and sees OPEN → STATE_CONFLICT, never a half-applied edit', async () => {
    const s = await sender();
    const id = await draft(s);
    const blocker = await database.connect('owner');
    const waiting = async (n: number): Promise<void> => {
      for (let i = 0; i < 100; i++) {
        const { rows: r } = await owner.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM pg_locks WHERE NOT granted`,
        );
        if (Number(r[0]?.n ?? 0) >= n) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('no waiting request');
    };
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM app.shp_shipment WHERE id = $1 FOR UPDATE', [id]);
      const publishing = publish(s, id).then((r) => r);
      await waiting(1);
      const patching = patch(s, `/shipments/${id}`, {
        description: 'Changed while publishing',
      }).then((r) => r);
      await waiting(2);
      await blocker.query('COMMIT');
      const [published_, patched] = await Promise.all([publishing, patching]);
      expect(published_.status, JSON.stringify(published_.body)).toBe(200);
      expect(patched.status).toBe(409);
      expect(patched.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'OPEN' });
    } finally {
      await blocker.end();
    }
    expect(await shipmentRow(id)).toMatchObject({
      status: 'OPEN',
      description: 'Two books, wrapped',
    });
  });

  // --- §6 withdraw, cancel and the commands -----------------------------------------------------------------

  it('T-SHP-22: PATCH on an OPEN parcel → STATE_CONFLICT', async () => {
    const s = await sender();
    const id = await published(s);
    expect((await patch(s, `/shipments/${id}`, { fragile: true }).expect(409)).body).toMatchObject({
      code: 'STATE_CONFLICT',
      currentStatus: 'OPEN',
    });
    expect((await publish(s, id).expect(409)).body).toMatchObject({ code: 'STATE_CONFLICT' });
  });

  it('T-SHP-23: withdraw → DRAFT (published_at and expires_at kept); republish without a new declaration → VALIDATION_FAILED; with one → OPEN', async () => {
    const s = await sender();
    const id = await published(s);
    const before = await shipmentRow(id);
    clock.advance(60_000);
    expect((await post(s, `/shipments/${id}/withdraw`).expect(200)).body).toEqual({
      status: 'DRAFT',
    });
    const row = await shipmentRow(id);
    expect(row).toMatchObject({ status: 'DRAFT', published_at: before?.published_at });
    expect(row?.expires_at).toEqual(before?.expires_at);
    expect((await stateEvents(id)).at(-1)).toEqual({
      from_status: 'OPEN',
      to_status: 'DRAFT',
      cause: 'WITHDRAWN',
    });
    // Withdrawn → editable again.
    await patch(s, `/shipments/${id}`, { fragile: true }).expect(200);
    expect(issues((await publish(s, id, {}).expect(400)).body)).toEqual([
      { path: 'declaration', code: 'missing' },
    ]);
    await publish(s, id).expect(200);
    await post(s, `/shipments/${id}/withdraw`).expect(200);
    expect((await post(s, `/shipments/${id}/withdraw`).expect(409)).body).toMatchObject({
      code: 'STATE_CONFLICT',
      currentStatus: 'DRAFT',
    });
  });

  it('T-SHP-24: a LOCKED parcel (shipments.lock) cannot be withdrawn → STATE_CONFLICT', async () => {
    const s = await sender();
    const id = await published(s);
    await commands.lock(id);
    expect((await post(s, `/shipments/${id}/withdraw`).expect(409)).body).toMatchObject({
      code: 'STATE_CONFLICT',
      currentStatus: 'LOCKED',
    });
    expect(await codeOf(commands.withdraw(id, { type: 'USER', id: s.userId }))).toBe(
      'STATE_CONFLICT',
    );
  });

  it('T-SHP-25: shipments.expire on a due OPEN parcel → EXPIRED; not due → STATE_CONFLICT; listDueExpire', async () => {
    const s = await sender();
    const id = await published(s);
    expect(await codeOf(commands.expire(id))).toBe('STATE_CONFLICT');
    expect(await commands.listDueExpire(clock.now())).not.toContain(id);
    await owner.query('UPDATE app.shp_shipment SET expires_at = $2 WHERE id = $1', [
      id,
      new Date(clock.now().getTime() - 60_000),
    ]);
    expect(await commands.listDueExpire(clock.now())).toContain(id);
    await commands.expire(id);
    expect((await shipmentRow(id))?.status).toBe('EXPIRED');
    expect((await stateEvents(id)).at(-1)).toEqual({
      from_status: 'OPEN',
      to_status: 'EXPIRED',
      cause: 'EXPIRED',
    });
    expect(await codeOf(commands.expire(id))).toBe('STATE_CONFLICT');
  });

  it('T-SHP-26 (Int): the §3 transitions through the commands write a state event each; others → STATE_CONFLICT; cancel from LOCKED → CANCEL_NOT_ALLOWED', async () => {
    const s = await sender();
    const id = await published(s);
    expect(await codeOf(commands.markPickedUp(id))).toBe('STATE_CONFLICT');
    expect(await codeOf(commands.close(id, 'DELIVERED'))).toBe('STATE_CONFLICT');
    expect(await codeOf(commands.reopen(id))).toBe('STATE_CONFLICT');
    expect(await codeOf(commands.unlock(id, 'BOOKING_CANCELLED'))).toBe('STATE_CONFLICT');
    await commands.lock(id);
    expect(await codeOf(commands.cancel(id, { type: 'USER', id: s.userId }))).toBe(
      'CANCEL_NOT_ALLOWED',
    );
    expect((await post(s, `/shipments/${id}/cancel`).expect(409)).body).toMatchObject({
      code: 'CANCEL_NOT_ALLOWED',
      currentStatus: 'LOCKED',
    });
    expect(await codeOf(commands.lock(id))).toBe('STATE_CONFLICT');
    await commands.unlock(id, 'BOOKING_CANCELLED');
    await commands.lock(id);
    await commands.markPickedUp(id);
    await commands.close(id, 'DELIVERED');
    await commands.reopen(id);
    await commands.close(id, 'RESOLVED');
    expect(await codeOf(commands.unpublish(id, 'RELIABILITY'))).toBe('STATE_CONFLICT');
    expect(
      (await stateEvents(id)).map((e) => `${e.from_status ?? '-'}>${e.to_status}:${e.cause}`),
    ).toEqual([
      '->DRAFT:CREATED',
      'DRAFT>OPEN:PUBLISHED',
      'OPEN>LOCKED:LOCKED',
      'LOCKED>OPEN:UNLOCKED:BOOKING_CANCELLED',
      'OPEN>LOCKED:LOCKED',
      'LOCKED>IN_DELIVERY:PICKED_UP',
      'IN_DELIVERY>CLOSED:CLOSED:DELIVERED',
      'CLOSED>IN_DELIVERY:REOPENED',
      'IN_DELIVERY>CLOSED:CLOSED:RESOLVED',
    ]);
    // OPEN → DRAFT on a restriction (P4-07).
    const other = await published(s);
    await commands.unpublish(other, 'RELIABILITY');
    expect((await stateEvents(other)).at(-1)).toEqual({
      from_status: 'OPEN',
      to_status: 'DRAFT',
      cause: 'UNPUBLISHED:RELIABILITY',
    });
  });

  it('T-SHP-27: cancel ("Delete draft") on DRAFT and OPEN → CANCELLED and hidden from the default list; on EXPIRED → CANCEL_NOT_ALLOWED', async () => {
    const s = await sender();
    const d = await draft(s);
    const o = await published(s);
    for (const id of [d, o]) {
      expect((await post(s, `/shipments/${id}/cancel`).expect(200)).body).toEqual({
        status: 'CANCELLED',
      });
      expect(await shipmentRow(id)).toMatchObject({
        status: 'CANCELLED',
        cancelled_at: clock.now(),
      });
    }
    const list = (await get(s, '/shipments').expect(200)).body as { items: { id: string }[] };
    expect(list.items.map((i) => i.id)).not.toContain(d);
    const cancelled = (await get(s, '/shipments?status=CANCELLED').expect(200)).body as {
      items: { id: string }[];
    };
    expect(cancelled.items.map((i) => i.id).sort()).toEqual([d, o].sort());

    const e = await published(s);
    await owner.query('UPDATE app.shp_shipment SET expires_at = $2 WHERE id = $1', [
      e,
      new Date(clock.now().getTime() - 1),
    ]);
    await commands.expire(e);
    expect((await post(s, `/shipments/${e}/cancel`).expect(409)).body).toMatchObject({
      code: 'CANCEL_NOT_ALLOWED',
      currentStatus: 'EXPIRED',
    });
    await post(s, `/shipments/${randomUUID()}/cancel`).expect(404);
  });

  it('GET /shipments: own parcels newest first with a cursor', async () => {
    const s = await sender();
    const ids = [await draft(s, {}), await draft(s, {}), await draft(s, {})];
    const first = (await get(s, '/shipments?limit=2').expect(200)).body as {
      items: { id: string }[];
      nextCursor: string | null;
    };
    expect(first.items.map((i) => i.id)).toEqual([ids[2], ids[1]]);
    const second = (await get(s, `/shipments?limit=2&cursor=${first.nextCursor ?? ''}`).expect(200))
      .body as { items: { id: string }[]; nextCursor: string | null };
    expect(second).toEqual({ items: [expect.objectContaining({ id: ids[0] })], nextCursor: null });
    await get(s, '/shipments?cursor=bad').expect(400);
  });

  // --- §7 draft deletion ------------------------------------------------------------------------------------

  it('T-SHP-12: never-published drafts older than retention are deleted; once-published (withdrawn) and younger drafts are kept; a second worker claims nothing (lease)', async () => {
    const s = await sender();
    const days = await app.get(Config).get('CFG-DRAFT-RETENTION-DAYS');
    const old = await draft(s, { description: 'An old draft' });
    const leased = await draft(s, {});
    const young = await draft(s, {});
    const withdrawn = await published(s);
    await post(s, `/shipments/${withdrawn}/withdraw`).expect(200);
    const past = new Date(clock.now().getTime() - (days + 1) * DAY);
    await owner.query('UPDATE app.shp_shipment SET updated_at = $2 WHERE id = ANY($1::uuid[])', [
      [old, leased, withdrawn],
      past,
    ]);

    const sweeper = worker.app.get(DraftRetentionSweeper);
    const sweep = worker.app.get(Sweep);
    const other = new Sweep(workerDb, clock, 'other-worker');
    expect(await other.claim(sweeper.name, leased, 60_000)).toBe(true);
    await sweep.run(sweeper);
    const left = async () =>
      (
        await owner.query<{ id: string }>(
          'SELECT id::text FROM app.shp_shipment WHERE id = ANY($1::uuid[])',
          [[old, leased, young, withdrawn]],
        )
      ).rows
        .map((r) => r.id)
        .sort();
    expect(await left()).toEqual([leased, young, withdrawn].sort());
    // The deleted draft's state events stay (no personal data).
    expect(await stateEvents(old)).toHaveLength(1);
    // The other worker still holds its lease: a second run there claims nothing.
    expect((await other.run(sweeper)).claimed).toBe(0);
    clock.advance(2 * 60_000);
    expect((await sweep.run(sweeper)).worked).toBeGreaterThanOrEqual(1);
    expect(await left()).toEqual([young, withdrawn].sort());
    expect(
      metricsNamed(workerMetrics, 'shipments.drafts_deleted_total').some(
        (m) => m['cause'] === 'RETENTION',
      ),
    ).toBe(true);
  });

  it('T-SHP-28: access.user.personal_data_reset → the never-published drafts of the user are deleted, published ones untouched; the handler is idempotent on replay', async () => {
    const s = await sender();
    const bystander = await sender();
    const drafts = [await draft(s, {}), await draft(s, full())];
    const open = await published(s);
    const withdrawn = await published(s);
    await post(s, `/shipments/${withdrawn}/withdraw`).expect(200);
    const theirs = await draft(bystander, {});

    const outbox = worker.app.get(Outbox);
    const eventId = await workerDb.tx(() =>
      outbox.emit({
        name: 'access.user.personal_data_reset',
        aggregateType: 'idn_user',
        aggregateId: s.userId,
        payload: { userId: s.userId },
      }),
    );
    expect(await worker.drain(['shipments'])).toBe(1);
    const left = (
      await owner.query<{ id: string }>(
        'SELECT id::text FROM app.shp_shipment WHERE id = ANY($1::uuid[])',
        [[...drafts, open, withdrawn, theirs]],
      )
    ).rows
      .map((r) => r.id)
      .sort();
    expect(left).toEqual([open, withdrawn, theirs].sort());
    // Replay: the same event again is skipped (plt_processed_event), and a direct re-run deletes nothing.
    await owner.query('UPDATE app.plt_outbox SET relayed_at = NULL WHERE id = $1', [eventId]);
    expect(await worker.drain(['shipments'])).toBe(0);
    await worker.app.get(ResetDraftsHandler).onPersonalDataReset({ userId: s.userId });
    expect(await shipmentRow(open)).toMatchObject({ status: 'OPEN' });
    expect(
      metricsNamed(workerMetrics, 'shipments.drafts_deleted_total').some(
        (m) => m['cause'] === 'PD42',
      ),
    ).toBe(true);
  });

  // --- §8.4 draft estimate (P3-07) ----------------------------------------------------------------------------

  it('T-PRC-01: estimate — incomplete → INCOMPLETE; complete → the price of the city-pair distance; no pair → NO_CITY_PAIR; pricing config unset → NOT_PRICED; nothing persisted', async () => {
    const s = await sender({ kyc: false });
    const estimate = (id: string) => get(s, `/shipments/${id}/estimate`);
    const id = await draft(s, { originCityId: INDORE, destinationCityId: BHOPAL });
    expect((await estimate(id).expect(200)).body).toEqual({
      available: false,
      reason: 'INCOMPLETE',
    });

    await patch(s, `/shipments/${id}`, { sizeClass: 'S' }).expect(200);
    const pair = (
      await owner.query<{ distance_m: number }>(
        'SELECT distance_m FROM app.rte_city_pair_distance WHERE id = $1',
        [INDORE_BHOPAL_PAIR],
      )
    ).rows[0]?.distance_m;
    const [expected] = (
      await owner.query<{ code: string; price_paise: number }>(
        `SELECT b.code, p.price_paise FROM app.prc_price_table p JOIN app.prc_distance_band b ON b.id = p.band_id
          WHERE p.effective_to IS NULL AND p.size_class = 'S'
            AND $1 >= b.min_m AND (b.max_m IS NULL OR $1 < b.max_m)`,
        [pair],
      )
    ).rows;
    const quotes = async () =>
      (await owner.query('SELECT 1 FROM app.prc_quote WHERE shipment_id = $1', [id])).rowCount;
    expect((await estimate(id).expect(200)).body).toEqual({
      available: true,
      estimatePaise: expected?.price_paise,
      distanceM: pair,
      band: expected?.code,
    });
    expect(expected).toEqual({ code: 'D100_250', price_paise: 14_900 });
    // The draft's payment method: cash rounds up to ₹10.
    await patch(s, `/shipments/${id}`, { paymentMethod: 'COD' }).expect(200);
    expect((await estimate(id).expect(200)).body).toMatchObject({ estimatePaise: 15_000 });
    // Nothing persisted: no quote, the parcel unchanged by the estimate.
    expect(await quotes()).toBe(0);
    const afterCod = await shipmentRow(id);
    await estimate(id).expect(200);
    expect(await shipmentRow(id)).toEqual(afterCod);

    // OP-17: a pair without a city-pair distance.
    const dewas = await draft(s, {
      originCityId: INDORE,
      destinationCityId: DEWAS,
      sizeClass: 'M',
    });
    expect((await estimate(dewas).expect(200)).body).toEqual({
      available: false,
      reason: 'NO_CITY_PAIR',
    });

    // OP-9: a pricing key without a value → NOT_PRICED.
    const [saved] = (
      await owner.query<{ value: unknown; version: number; updated_at: Date; updated_by: string }>(
        `SELECT value, version, updated_at, updated_by FROM app.plt_config_value WHERE key = 'CFG-MIN-COMMISSION'`,
      )
    ).rows;
    await owner.query(`DELETE FROM app.plt_config_value WHERE key = 'CFG-MIN-COMMISSION'`);
    await app.get(Config).reload();
    try {
      expect((await estimate(id).expect(200)).body).toEqual({
        available: false,
        reason: 'NOT_PRICED',
      });
    } finally {
      await owner.query(
        `INSERT INTO app.plt_config_value (key, value, version, updated_at, updated_by)
         VALUES ('CFG-MIN-COMMISSION', $1::jsonb, $2, $3, $4)`,
        [JSON.stringify(saved?.value), saved?.version, saved?.updated_at, saved?.updated_by],
      );
      await app.get(Config).reload();
    }
    expect((await estimate(id).expect(200)).body).toMatchObject({ available: true });
    expect(metricsNamed(apiMetrics, 'shipments.estimate_total').map((m) => m['available'])).toEqual(
      expect.arrayContaining(['true', 'false']),
    );

    // Own parcels only; any status.
    const other = await sender();
    await get(other, `/shipments/${id}/estimate`).expect(404);
    await get(s, '/shipments/not-a-uuid/estimate').expect(404);
    await post(s, `/shipments/${id}/cancel`).expect(200);
    expect((await estimate(id).expect(200)).body).toMatchObject({ available: true });
  });

  it('T-PRC-01: estimate rate limit — ESTIMATE_RATE_LIMIT (60 per minute per user) → RATE_LIMITED', async () => {
    const s = await sender({ kyc: false });
    const id = await draft(s, {});
    let status = 200;
    let calls = 0;
    while (status === 200 && calls < 70) {
      status = (await get(s, `/shipments/${id}/estimate`)).status;
      calls += 1;
    }
    expect([status, calls]).toEqual([429, 61]);
    const res = await get(s, `/shipments/${id}/estimate`).expect(429);
    expect(res.body).toMatchObject({ code: 'RATE_LIMITED' });
    // Another user's bucket is separate.
    const t = await sender({ kyc: false });
    await get(t, `/shipments/${await draft(t, {})}/estimate`).expect(200);
  });

  // --- §11 privacy ------------------------------------------------------------------------------------------

  it('T-DB-SHP-01: recipient name and phone and the typed name are stored only as ciphertext; getFacts has no recipient fields; getRecipientContact writes one access row per field', async () => {
    const s = await sender();
    const id = await published(s);
    const row = await shipmentRow(id);
    for (const value of [row?.recipient_name_enc, row?.recipient_phone_enc]) {
      expect(value).toBeInstanceOf(Buffer);
      expect(value?.toString('utf8')).not.toMatch(/Ravi|9812345678/);
    }
    const crypto = worker.app.get(Crypto);
    expect(row?.recipient_phone_hmac).toEqual(crypto.blindIndex('PHONE', RECIPIENT_PHONE));
    const [declaration] = await declarations(id);
    expect(declaration?.typed_name_enc.toString('utf8')).not.toContain('Asha');

    const facts = await commands.getFacts(id);
    expect(facts).toMatchObject({ id, status: 'OPEN', originCityId: INDORE, sizeClass: 'S' });
    // `categoryName` is the parcel category's label (marketplace OP-6), not a person's name.
    expect(Object.keys(facts).filter((k) => /recipient|(?<!category)name|phone/i.test(k))).toEqual(
      [],
    );
    expect(facts).toMatchObject({ description: expect.any(String) as unknown });

    const notificationId = randomUUID();
    const contact = await commands.getRecipientContact(
      id,
      { type: 'SYSTEM', id: '00000000-0000-0000-0000-000000000000' },
      `notification:${notificationId}`,
    );
    expect(contact).toEqual({
      recipientIsSender: false,
      name: 'Ravi Kumar',
      phoneE164: RECIPIENT_PHONE,
    });
    const access = await owner.query<{ kind: string; field: string; purpose: string }>(
      'SELECT kind, field, purpose FROM app.shp_sensitive_access WHERE shipment_id = $1 ORDER BY field',
      [id],
    );
    expect(access.rows).toEqual([
      {
        kind: 'RECIPIENT_CONTACT_DECRYPT',
        field: 'recipient_name',
        purpose: `notification:${notificationId}`,
      },
      {
        kind: 'RECIPIENT_CONTACT_DECRYPT',
        field: 'recipient_phone',
        purpose: `notification:${notificationId}`,
      },
    ]);
    // The owner's own reads are not logged (OP-13).
    await get(s, `/shipments/${id}`).expect(200);
    expect(
      (await owner.query('SELECT 1 FROM app.shp_sensitive_access WHERE shipment_id = $1', [id]))
        .rowCount,
    ).toBe(2);

    // "Send to myself": the sender's own number through access, which logs it (OP-4).
    const self = await published(s, full({ recipient: { isSender: true } }));
    expect(
      await commands.getRecipientContact(
        self,
        { type: 'SYSTEM', id: '00000000-0000-0000-0000-000000000000' },
        `notification:${notificationId}`,
      ),
    ).toEqual({ recipientIsSender: true, name: null, phoneE164: s.phone });
    expect(
      (await owner.query('SELECT 1 FROM app.shp_sensitive_access WHERE shipment_id = $1', [self]))
        .rowCount,
    ).toBe(0);

    // Retention (§11.3): finished parcels lose the recipient ciphertexts.
    await post(s, `/shipments/${id}/cancel`).expect(200);
    expect(
      await commands.anonymiseRecipients(new Date(clock.now().getTime() + 1)),
    ).toBeGreaterThanOrEqual(1);
    expect(await shipmentRow(id)).toMatchObject({
      recipient_name_enc: null,
      recipient_phone_enc: null,
      recipient_phone_hmac: null,
    });
  });
});
