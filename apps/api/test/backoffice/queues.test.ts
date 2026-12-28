// Staff review queues through HTTP against a migrated database with the alpha seed corridor (Plan P3-10a; backoffice
// spec §6 … §11; network spec §7.4, §9; access spec §8.7; tests T-REV-05 … T-REV-17 and T-NET-10). The admin routes
// run in the HTTP app (api_rw) with staff access tokens; the worker's modules (worker_rw) run the outbox handlers:
// the OCR job, the backoffice subscriber that opens route-distance items, and comms. Both share the fake adapters,
// an in-memory object store and a test clock.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import {
  type Actor,
  LEGAL_DOCUMENTS,
  STAFF_COMMANDS,
  STAFF_ROLES,
  type StaffRole,
} from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { Kyc } from '../../src/modules/access/application/kyc.js';
import type { KycProviderResult } from '../../src/modules/access/application/kyc-provider.js';
import { Sessions } from '../../src/modules/access/application/sessions.js';
import { Tokens } from '../../src/modules/access/application/tokens.js';
import { KycQueue } from '../../src/modules/backoffice/application/kyc-queue.js';
import { RouteDistance } from '../../src/modules/network/routes/application/route-distance.js';
import type { NetworkAdapterFactories } from '../../src/modules/network/routes/infrastructure/adapters-from-env.js';
import { FakeRoutingAdapter } from '../../src/modules/network/routes/infrastructure/fake-routing.js';
import { FakeTrainDataAdapter } from '../../src/modules/network/routes/infrastructure/fake-train-data.js';
import { StubTicketOcrAdapter } from '../../src/modules/network/routes/infrastructure/stub-ticket-ocr.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { sha256Hex } from '../../src/platform/files/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { InMemoryObjectStorage, jpegBytes } from '../support/in-memory-storage';
import { metricsNamed, startMessagingApp } from '../support/messaging-app';
import { insertRow, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const KYC_PURPOSE = LEGAL_DOCUMENTS.KYC_PURPOSE.current;
const DATE = '2026-12-21';
const PNR = '4815162342';
const LEGAL_NAME = 'Asha Kumari Verma';
const at = (hhmm: string): string => `${DATE}T${hhmm}:00.000Z`;

type Body = Record<string, unknown>;

interface Member {
  token: string;
  userId: string;
}

interface StaffMember {
  token: string;
  staffId: string;
}

interface AuditRow {
  actor_type: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  reason_code: string | null;
  note: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

describe('staff review queues (P3-10a)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let worker: TestWorker;
  let crypto: Crypto;
  let ops: StaffMember;
  let senior: StaffMember;
  let support: StaffMember;
  let finance: StaffMember;
  const clock = new TestClock('2026-12-20T00:00:00Z');
  const train = new FakeTrainDataAdapter(clock);
  const routing = new FakeRoutingAdapter();
  const ocr = new StubTicketOcrAdapter();
  const adapters: NetworkAdapterFactories = {
    trainData: () => train,
    routing: () => routing,
    ticketOcr: () => ocr,
  };
  const storage = new InMemoryObjectStorage(clock);
  const messaging = new FakeMessagingAdapter();
  const apiMetrics: string[] = [];
  const workerMetrics: string[] = [];
  const places = new Map<string, { id: string; lat: number; lon: number }>();
  const place = (key: string): { id: string; lat: number; lon: number } => {
    const found = places.get(key);
    if (found === undefined) throw new Error(`no seed place ${key}`);
    return found;
  };

  // --- HTTP helpers ---------------------------------------------------------------------------------------
  const userPost = (m: Member, path: string, body: Body = {}) =>
    request(server)
      .post(`/api/v1${path}`)
      .set('Authorization', `Bearer ${m.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const userPatch = (m: Member, path: string, body: Body) =>
    request(server)
      .patch(`/api/v1${path}`)
      .set('Authorization', `Bearer ${m.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const adminGet = (s: StaffMember, path: string) =>
    request(server).get(`/api/v1/admin${path}`).set('Authorization', `Bearer ${s.token}`);
  const adminPost = (s: StaffMember, path: string, body: Body = {}) =>
    request(server)
      .post(`/api/v1/admin${path}`)
      .set('Authorization', `Bearer ${s.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);

  let phoneSeq = 0;
  /** A signed-in user (OTP), optionally with a Travel Partner profile and a VERIFIED KYC record. */
  const member = async (options: { partner?: boolean } = {}): Promise<Member> => {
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
    if (options.partner === true) {
      await owner.query(
        `INSERT INTO app.trv_traveler_profile (user_id, updated_at, rules_accepted_at, cash_opt_in)
         VALUES ($1, $2, $2, false)`,
        [userId, clock.now()],
      );
      let recordId = (
        await owner.query<{ id: string }>(
          'SELECT id::text FROM app.kyc_record WHERE user_id = $1',
          [userId],
        )
      ).rows[0]?.id;
      if (recordId === undefined) {
        recordId = randomUUID();
        await insertRow(owner, 'kyc_record', {
          id: recordId,
          updated_at: clock.now(),
          user_id: userId,
        });
      }
      const name = await crypto.encrypt(
        Buffer.from(LEGAL_NAME, 'utf8'),
        `kyc_record.legal_name_enc:${recordId}`,
      );
      await owner.query(
        `UPDATE app.kyc_record SET status = 'VERIFIED', verified_at = $2, legal_name_enc = $3 WHERE id = $1`,
        [recordId, clock.now(), name],
      );
    }
    return { token, userId };
  };

  let staffSeq = 0;
  /** A staff member with these roles and an open staff session (the sweep needs only the session and its token). */
  const staffWith = async (roles: readonly StaffRole[]): Promise<StaffMember> => {
    const staffId = randomUUID();
    await owner.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
       VALUES ($1, $2, 'Queue Tester', $3, $4)`,
      [
        staffId,
        clock.now(),
        Buffer.from('x'),
        crypto.blindIndex('PHONE', `+9195${String(++staffSeq).padStart(8, '0')}`),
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
    return { token, staffId };
  };

  // --- database helpers -----------------------------------------------------------------------------------
  const audits = async (action: string, entityId?: string): Promise<AuditRow[]> =>
    (
      await owner.query<AuditRow>(
        `SELECT actor_type, actor_id::text, action, entity_type, entity_id::text, reason_code, note, before, after
           FROM app.plt_audit_log
          WHERE action = $1 AND ($2::uuid IS NULL OR entity_id = $2::uuid)
          ORDER BY created_at, id`,
        [action, entityId ?? null],
      )
    ).rows;
  const eventsOf = async (name: string, aggregateId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1 AND aggregate_id = $2 ORDER BY created_at, id`,
        [name, aggregateId],
      )
    ).rows.map((r) => r.payload);
  const tripRow = async (tripId: string) =>
    (
      await owner.query<{ status: string; distance_review: boolean }>(
        'SELECT status, distance_review FROM app.rte_trip WHERE id = $1',
        [tripId],
      )
    ).rows[0];
  const proofRow = async (proofId: string) =>
    (
      await owner.query<{ verification_status: string; reject_reason: string | null }>(
        'SELECT verification_status, reject_reason FROM app.rte_ticket_proof WHERE id = $1',
        [proofId],
      )
    ).rows[0];
  const stopsOf = async (tripId: string) =>
    (
      await owner.query<{
        seq: number;
        cum_distance_m: number | null;
        distance_source: string | null;
      }>(
        'SELECT seq, cum_distance_m, distance_source FROM app.rte_trip_stop WHERE trip_id = $1 ORDER BY seq',
        [tripId],
      )
    ).rows;
  const kycRecordOf = async (userId: string) => {
    const row = (
      await owner.query<{
        id: string;
        status: string;
        retries_used: number;
        outcome_reason: string | null;
        decided_by_staff_id: string | null;
        verified_at: Date | null;
      }>(
        `SELECT id::text, status, retries_used, outcome_reason, decided_by_staff_id::text, verified_at
           FROM app.kyc_record WHERE user_id = $1`,
        [userId],
      )
    ).rows[0];
    if (row === undefined) throw new Error('no KYC record');
    return row;
  };
  const setSwitch = (key: string, state: 'ON' | 'PAUSED') =>
    owner.query(`UPDATE app.plt_switch SET state = $2 WHERE key = $1 AND scope_id IS NULL`, [
      key,
      state,
    ]);
  /** Relays the outbox to every module's handlers (a drain marks events relayed for all modules at once). */
  const drainAll = () => worker.drain(['network', 'backoffice', 'comms']);
  const decisions = () =>
    metricsNamed(apiMetrics, 'backoffice.decisions_total').map((m) => [m['queue'], m['decision']]);

  // --- tickets --------------------------------------------------------------------------------------------
  /** A train trip published as PENDING_VERIFICATION with an uploaded ticket whose OCR ran (stub: unavailable). */
  const pendingTicket = async (): Promise<{ partner: Member; tripId: string; proofId: string }> => {
    const partner = await member({ partner: true });
    const created = await userPost(partner, '/trips', { mode: 'TRAIN' }).expect(201);
    const tripId = (created.body as { id: string }).id;
    await userPatch(partner, `/trips/${tripId}`, {
      trainNumber: '12345',
      travelDate: DATE,
      stops: [
        { placeId: place('INDB').id, schedDeparture: at('00:30') },
        { placeId: place('BPL').id, schedArrival: at('03:55'), schedDeparture: at('04:05') },
      ],
      coach: 'S4',
      seat: '33',
      pnr: PNR,
      capacity: { S: 1, weightCapG: 5000 },
    }).expect(200);
    clock.advance(1_000);
    const bytes = jpegBytes();
    const upload = await userPost(partner, `/trips/${tripId}/ticket`, {
      contentType: 'image/jpeg',
      byteSize: bytes.length,
    }).expect(201);
    const body = upload.body as { proofId: string; upload: { url: string } };
    expect(storage.put(body.upload.url, bytes, 'image/jpeg')).toBe(200);
    await userPost(partner, `/trips/${tripId}/ticket/${body.proofId}/complete`, {
      sha256: sha256Hex(bytes),
    }).expect(200);
    expect((await userPost(partner, `/trips/${tripId}/publish`).expect(200)).body).toMatchObject({
      status: 'PENDING_VERIFICATION',
    });
    await drainAll();
    return { partner, tripId, proofId: body.proofId };
  };

  // --- KYC ------------------------------------------------------------------------------------------------
  const startKyc = async (m: Member): Promise<string> => {
    clock.advance(1_000);
    const res = await userPost(m, '/kyc/sessions', {
      method: 'DIGILOCKER',
      kycPurposeVersion: KYC_PURPOSE,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body as { attemptId: string }).attemptId;
  };
  const kycWith = async (outcome: string): Promise<Member> => {
    const m = await member();
    const attemptId = await startKyc(m);
    clock.advance(1_000);
    await userPost(m, `/kyc/sessions/${attemptId}/stub-result`, { outcome }).expect(200);
    return m;
  };
  /** A provider result with no readable name → IN_REVIEW (`NAME_UNREADABLE`). */
  const kycNameUnreadable = async (): Promise<Member> => {
    const m = await member();
    const attemptId = await startKyc(m);
    clock.advance(1_000);
    const result: KycProviderResult = {
      checks: 'PASSED',
      failureReason: null,
      method: 'DIGILOCKER',
      legalName: null,
      dateOfBirth: '1990-04-12',
      docType: 'AADHAAR',
      docLast4: '9876',
      provider: 'stub',
      providerRef: randomUUID(),
      faceScoreBp: 9100,
      identityToken: null,
      faceTemplateRef: null,
    };
    expect(await app.get(Kyc, { strict: false }).applyResult(attemptId, result)).toBe('IN_REVIEW');
    return m;
  };

  // --- route distance -------------------------------------------------------------------------------------
  /**
   * A BUS trip, by default Gangwal → ISBT Bhopal → Satna with no route on either segment: two fallback segments.
   */
  const fallbackTrip = async (
    stops: readonly string[] = [
      'Gangwal Bus Stand',
      'ISBT Bhopal (Inter State Bus Terminal)',
      'Satna Bus Stand',
    ],
  ): Promise<string> => {
    const traveler = await rows.user(owner);
    const id = await rows.trip(owner, traveler, { mode: 'BUS' });
    for (const [seq, name] of stops.entries()) {
      await rows.stop(owner, id, place(name).id, { seq });
    }
    return id;
  };
  /** What trip publish does (network spec §4.3), then the backoffice subscriber opens the item. */
  const publishDistance = async (tripId: string): Promise<void> => {
    const distance = worker.app.get(RouteDistance);
    const db = worker.app.get(Db);
    const outcome = await distance.resolve(tripId);
    await db.tx(async () => {
      await db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      await distance.apply(tripId, outcome);
    });
    await drainAll();
  };
  const itemOf = async (tripId: string) => {
    const found = (
      await owner.query<{
        id: string;
        status: string;
        decision: string | null;
        decided_by_staff_id: string | null;
      }>(
        `SELECT id::text, status, decision, decided_by_staff_id::text FROM app.ops_review_item
          WHERE trip_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [tripId],
      )
    ).rows[0];
    if (found === undefined) throw new Error('no review item');
    return found;
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    const seeded = await owner.query<{ id: string; key: string; lat: number; lon: number }>(
      `SELECT id::text, COALESCE(code, name) AS key,
              ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lon
         FROM app.rte_place`,
    );
    for (const p of seeded.rows) places.set(p.key, { id: p.id, lat: p.lat, lon: p.lon });
    routing.addNoRoute(place('Gangwal Bus Stand'), place('ISBT Bhopal (Inter State Bus Terminal)'));
    routing.addNoRoute(place('ISBT Bhopal (Inter State Bus Terminal)'), place('Satna Bus Stand'));
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: apiMetrics,
      network: adapters,
      storage,
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: workerMetrics,
      network: { adapters, providers: { timeoutMs: 200 } },
      storage,
    });
    crypto = app.get(Crypto);
    ops = await staffWith(['OPS']);
    senior = await staffWith(['SENIOR_ADMIN']);
    support = await staffWith(['SUPPORT']);
    finance = await staffWith(['FINANCE']);
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
    await owner.end();
    await database.stop();
  });

  describe('ticket queue (§7)', () => {
    it('T-REV-05: approve a PENDING_VERIFICATION trip → PUBLISHED, network.trip.published, audit with reason; without the role → 403 + AUTHZ_DENIED; switch paused → SERVICE_PAUSED, trip unchanged', async () => {
      const { tripId, proofId } = await pendingTicket();
      // Wrong role: refused and logged, nothing changes.
      const refused = await adminPost(support, `/tickets/${proofId}/approve`, {
        reason: 'TICKET_MATCHES',
      }).expect(403);
      expect((refused.body as { code: string }).code).toBe('FORBIDDEN');
      expect((await audits('AUTHZ_DENIED')).filter((r) => r.actor_id === support.staffId)).toEqual([
        expect.objectContaining({ note: 'TICKET_REVIEW_DECIDE' }),
      ]);
      // Mode switch paused at review time: the publish re-check fails, the trip stays (OP-15).
      await setSwitch('SWITCH-MODE-TRAIN', 'PAUSED');
      try {
        const paused = await adminPost(ops, `/tickets/${proofId}/approve`, {
          reason: 'TICKET_MATCHES',
        }).expect(409);
        expect((paused.body as { code: string }).code).toBe('SERVICE_PAUSED');
      } finally {
        await setSwitch('SWITCH-MODE-TRAIN', 'ON');
      }
      expect((await tripRow(tripId))?.status).toBe('PENDING_VERIFICATION');
      expect(await audits('TICKET_REVIEW_DECIDE', proofId)).toEqual([]);

      const res = await adminPost(ops, `/tickets/${proofId}/approve`, {
        reason: 'TICKET_MATCHES',
        note: 'Checked the scan',
      }).expect(200);
      expect(res.body).toEqual({ proofStatus: 'VERIFIED', tripStatus: 'PUBLISHED' });
      expect((await tripRow(tripId))?.status).toBe('PUBLISHED');
      expect(await eventsOf('network.trip.published', tripId)).toHaveLength(1);
      expect(await eventsOf('network.trip.verified', tripId)).toEqual([
        expect.objectContaining({ by: 'STAFF' }),
      ]);
      const [audit, ...more] = await audits('TICKET_REVIEW_DECIDE', proofId);
      expect(more).toEqual([]);
      expect(audit).toMatchObject({
        actor_type: 'STAFF',
        actor_id: ops.staffId,
        entity_type: 'rte_ticket_proof',
        reason_code: 'TICKET_MATCHES',
        note: 'Checked the scan',
        before: { proofStatus: 'PENDING', tripStatus: 'PENDING_VERIFICATION', tripId },
        after: { decision: 'APPROVE', proofStatus: 'VERIFIED', tripStatus: 'PUBLISHED', tripId },
      });
      expect(decisions()).toContainEqual(['TICKET', 'APPROVE']);
      // Decided once: a second approve is a conflict.
      await adminPost(ops, `/tickets/${proofId}/approve`, { reason: 'TICKET_MATCHES' }).expect(409);
      // The traveler hears about it (comms TRIP_VERIFIED).
      await drainAll();
      const notified = await owner.query<{ template_code: string; deep_link_path: string }>(
        `SELECT template_code, deep_link_path FROM app.ntf_notification
          WHERE template_code = 'TRIP_VERIFIED' AND params->>'tripId' = $1`,
        [tripId],
      );
      expect(notified.rows.map((r) => r.deep_link_path)).toContain(`/trips/${tripId}`);
    });

    it('T-REV-06: reject and request-reupload → trip DRAFT, proof status and reason, network.trip.ticket_rejected → TICKET_REJECTED queued; missing reason → VALIDATION_FAILED', async () => {
      const first = await pendingTicket();
      const missing = await adminPost(ops, `/tickets/${first.proofId}/reject`, {}).expect(400);
      expect((missing.body as { code: string }).code).toBe('VALIDATION_FAILED');
      const unknown = await adminPost(ops, `/tickets/${first.proofId}/reject`, {
        reason: 'NOT_A_REASON',
      }).expect(400);
      expect((unknown.body as { code: string }).code).toBe('VALIDATION_FAILED');

      expect(
        (
          await adminPost(senior, `/tickets/${first.proofId}/reject`, {
            reason: 'NAME_MISMATCH',
          }).expect(200)
        ).body,
      ).toEqual({ proofStatus: 'REJECTED', tripStatus: 'DRAFT' });
      expect((await tripRow(first.tripId))?.status).toBe('DRAFT');
      expect(await proofRow(first.proofId)).toEqual({
        verification_status: 'REJECTED',
        reject_reason: 'NAME_MISMATCH',
      });
      expect(await eventsOf('network.trip.ticket_rejected', first.tripId)).toEqual([
        expect.objectContaining({ reason: 'NAME_MISMATCH', reuploadAllowed: false }),
      ]);

      const second = await pendingTicket();
      expect(
        (
          await adminPost(ops, `/tickets/${second.proofId}/request-reupload`, {
            reason: 'UNREADABLE',
          }).expect(200)
        ).body,
      ).toEqual({ proofStatus: 'NEEDS_REUPLOAD', tripStatus: 'DRAFT' });
      expect(await proofRow(second.proofId)).toEqual({
        verification_status: 'NEEDS_REUPLOAD',
        reject_reason: 'UNREADABLE',
      });
      expect(await audits('TICKET_REVIEW_DECIDE', second.proofId)).toEqual([
        expect.objectContaining({
          reason_code: 'UNREADABLE',
          after: expect.objectContaining({
            decision: 'ASK_REUPLOAD',
            tripStatus: 'DRAFT',
          }) as unknown,
        }),
      ]);
      expect(decisions()).toEqual(
        expect.arrayContaining([
          ['TICKET', 'REJECT'],
          ['TICKET', 'ASK_REUPLOAD'],
        ]),
      );

      await drainAll();
      const queued = await owner.query<{
        user_id: string;
        channel: string;
        params: Record<string, unknown>;
        deep_link_path: string;
      }>(
        `SELECT user_id::text, channel, params, deep_link_path FROM app.ntf_notification
          WHERE template_code = 'TICKET_REJECTED' AND user_id = ANY($1::uuid[]) ORDER BY created_at, channel`,
        [[first.partner.userId, second.partner.userId]],
      );
      expect(
        queued.rows.filter((r) => r.channel === 'IN_APP').map((r) => [r.user_id, r.params]),
      ).toEqual([
        [
          first.partner.userId,
          { tripId: first.tripId, reason: 'NAME_MISMATCH', reuploadAllowed: false },
        ],
        [
          second.partner.userId,
          { tripId: second.tripId, reason: 'UNREADABLE', reuploadAllowed: true },
        ],
      ]);
      expect(queued.rows[0]?.deep_link_path).toBe(`/trips/${first.tripId}/ticket`);
    });

    it('T-REV-07: the ticket detail returns the PNR and writes one PNR_VIEW row per read; the list has no PNR', async () => {
      const { tripId, proofId } = await pendingTicket();
      const list = await adminGet(ops, '/tickets?limit=50').expect(200);
      expect(list.headers['cache-control']).toBe('no-store');
      const body = list.body as {
        items: { proofId: string; tripId: string; ageSeconds: number; hints: unknown }[];
        counts: { pending: number };
      };
      const row = body.items.find((i) => i.proofId === proofId);
      expect(row).toMatchObject({
        tripId,
        mode: 'TRAIN',
        trainNumber: '12345',
        ocrStatus: 'UNAVAILABLE',
      });
      expect(row?.ageSeconds).toBeGreaterThanOrEqual(0);
      expect(body.counts.pending).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(list.body)).not.toContain(PNR);

      const views = () =>
        owner.query<{ viewer_actor_id: string; purpose: string }>(
          `SELECT viewer_actor_id::text, purpose FROM app.rte_sensitive_access
            WHERE trip_id = $1 AND kind = 'PNR_VIEW' ORDER BY created_at, id`,
          [tripId],
        );
      const detail = await adminGet(ops, `/tickets/${proofId}`).expect(200);
      expect(detail.body).toMatchObject({ proofId, tripId, pnr: PNR, ocr: null });
      expect((detail.body as { downloadUrl: string }).downloadUrl).not.toBe('');
      clock.advance(1_000);
      await adminGet(senior, `/tickets/${proofId}`).expect(200);
      expect((await views()).rows).toEqual([
        { viewer_actor_id: ops.staffId, purpose: 'TICKET_REVIEW' },
        { viewer_actor_id: senior.staffId, purpose: 'TICKET_REVIEW' },
      ]);
      // A read writes no audit row; a refused read is logged.
      expect(await audits('TICKET_REVIEW_DECIDE', proofId)).toEqual([]);
      await adminGet(finance, `/tickets/${proofId}`).expect(403);
      expect((await views()).rows).toHaveLength(2);
      await adminGet(ops, `/tickets/not-a-uuid`).expect(404);
    });
  });

  describe('KYC review queue (§8)', () => {
    let firstHolder: Member;
    let duplicate: Member;
    let inconclusive: Member;
    let unreadable: Member;

    beforeAll(async () => {
      // The stub's duplicate identity: the first account passes, the second is a duplicate (IN_REVIEW).
      firstHolder = await kycWith('DUPLICATE');
      duplicate = await kycWith('DUPLICATE');
      inconclusive = await kycWith('INCONCLUSIVE');
      unreadable = await kycNameUnreadable();
    });

    it('T-REV-08: IN_REVIEW records (three causes) oldest first without names; the detail shows attempts, faceScoreBp, masked duplicates, no images (stub) and writes STAFF_REVEAL rows', async () => {
      expect((await kycRecordOf(firstHolder.userId)).status).toBe('VERIFIED');
      const list = await adminGet(ops, '/kyc/reviews').expect(200);
      const body = list.body as {
        items: { kycRecordId: string; userId: string; cause: string; faceScoreBp: number | null }[];
        counts: { inReview: number; overdue: number };
      };
      const mine = body.items.filter((i) =>
        [duplicate.userId, inconclusive.userId, unreadable.userId].includes(i.userId),
      );
      expect(mine.map((i) => [i.userId, i.cause])).toEqual([
        [duplicate.userId, 'DUPLICATE_IDENTITY'],
        [inconclusive.userId, 'INCONCLUSIVE'],
        [unreadable.userId, 'NAME_UNREADABLE'],
      ]);
      expect(body.counts.inReview).toBeGreaterThanOrEqual(3);
      expect(JSON.stringify(list.body)).not.toMatch(/Asha|Kumar|legalName/);

      const record = await kycRecordOf(duplicate.userId);
      const detail = (await adminGet(ops, `/kyc/reviews/${record.id}`).expect(200)).body as {
        legalName: string | null;
        dob: string | null;
        attempts: { status: string; faceScoreBp: number | null }[];
        duplicates: { kycRecordId: string; status: string; docLast4: string | null }[];
        documentImages: unknown[];
        faceScoreBp: number | null;
      };
      expect(detail.legalName).not.toBeNull();
      expect(detail.dob).not.toBeNull();
      expect(detail.faceScoreBp).toBe(9400);
      expect(detail.attempts).toHaveLength(1);
      expect(detail.documentImages).toEqual([]);
      const holder = await kycRecordOf(firstHolder.userId);
      expect(detail.duplicates.length).toBeGreaterThanOrEqual(1);
      for (const d of detail.duplicates) {
        expect(d).toMatchObject({ kycRecordId: holder.id, status: 'VERIFIED' });
        expect(Object.keys(d)).not.toContain('legalName');
      }
      const reveals = await owner.query<{
        field: string;
        viewer_actor_id: string;
        purpose: string;
      }>(
        `SELECT field, viewer_actor_id::text, purpose FROM app.idn_sensitive_access
          WHERE user_id = $1 AND kind = 'STAFF_REVEAL' ORDER BY field`,
        [duplicate.userId],
      );
      expect(reveals.rows).toEqual([
        { field: 'dob', viewer_actor_id: ops.staffId, purpose: 'KYC_REVIEW' },
        { field: 'legal_name', viewer_actor_id: ops.staffId, purpose: 'KYC_REVIEW' },
      ]);
      // A record without a name reveals only what it has.
      const blank = (
        await adminGet(ops, `/kyc/reviews/${(await kycRecordOf(unreadable.userId)).id}`).expect(200)
      ).body as { legalName: string | null; dob: string | null };
      expect(blank).toMatchObject({ legalName: null, dob: '1990-04-12' });
    });

    it('T-REV-13: the list shows slaDueAt = inReviewSince + CFG-KYC-REVIEW-SLA; the gauge reports the oldest age', async () => {
      const body = (await adminGet(ops, '/kyc/reviews').expect(200)).body as {
        items: { inReviewSince: string; slaDueAt: string; overdue: boolean }[];
      };
      expect(body.items.length).toBeGreaterThan(0);
      for (const item of body.items) {
        expect(Date.parse(item.slaDueAt) - Date.parse(item.inReviewSince)).toBe(24 * 3_600_000);
        expect(item.overdue).toBe(false);
      }
      const gauge = metricsNamed(apiMetrics, 'access.kyc.in_review_oldest_seconds').at(-1);
      const oldest = Math.floor(
        (clock.now().getTime() - Date.parse(body.items[0]?.inReviewSince ?? '')) / 1000,
      );
      expect(gauge?.['access.kyc.in_review_oldest_seconds']).toBe(oldest);
    });

    it('T-REV-09: approve INCONCLUSIVE → VERIFIED with decided_by_staff_id and access.kyc.verified; NAME_UNREADABLE needs legalName; a duplicate of a VERIFIED identity → STATE_CONFLICT; not IN_REVIEW → STATE_CONFLICT', async () => {
      const record = await kycRecordOf(inconclusive.userId);
      expect(
        (
          await adminPost(ops, `/kyc/reviews/${record.id}/approve`, {
            reason: 'DOCUMENT_CLEAR',
          }).expect(200)
        ).body,
      ).toMatchObject({ status: 'VERIFIED' });
      expect(await kycRecordOf(inconclusive.userId)).toMatchObject({
        status: 'VERIFIED',
        decided_by_staff_id: ops.staffId,
      });
      expect(await eventsOf('access.kyc.verified', record.id)).toEqual([
        expect.objectContaining({ userId: inconclusive.userId, kycRecordId: record.id }),
      ]);
      // Decided once.
      const again = await adminPost(ops, `/kyc/reviews/${record.id}/approve`, {
        reason: 'DOCUMENT_CLEAR',
      }).expect(409);
      expect((again.body as { code: string }).code).toBe('STATE_CONFLICT');

      const blank = await kycRecordOf(unreadable.userId);
      const needsName = await adminPost(ops, `/kyc/reviews/${blank.id}/approve`, {
        reason: 'DOCUMENT_CLEAR',
      }).expect(400);
      expect(needsName.body).toMatchObject({
        code: 'VALIDATION_FAILED',
        errors: [{ path: 'legalName', code: 'required' }],
      });
      await adminPost(ops, `/kyc/reviews/${blank.id}/approve`, {
        reason: 'DOCUMENT_CLEAR',
        legalName: 'Meera Joshi',
      }).expect(200);
      expect((await kycRecordOf(unreadable.userId)).status).toBe('VERIFIED');
      const me = await request(server)
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${unreadable.token}`)
        .expect(200);
      expect(me.body).toMatchObject({ profile: { displayFirstName: 'Meera', nameFromKyc: true } });

      const dup = await kycRecordOf(duplicate.userId);
      const conflict = await adminPost(ops, `/kyc/reviews/${dup.id}/approve`, {
        reason: 'DOCUMENT_CLEAR',
      }).expect(409);
      expect(conflict.body).toMatchObject({
        code: 'STATE_CONFLICT',
        cause: 'DUPLICATE_VERIFIED_IDENTITY',
      });
      expect((await kycRecordOf(duplicate.userId)).status).toBe('IN_REVIEW');
    });

    it('T-REV-10: reject FACE_MISMATCH → REJECTED, one retry counted, access.kyc.rejected with retriesLeft; DUPLICATE_IDENTITY → retriesLeft 0 and no new KYC session', async () => {
      const m = await kycWith('INCONCLUSIVE');
      const record = await kycRecordOf(m.userId);
      const res = await adminPost(ops, `/kyc/reviews/${record.id}/reject`, {
        reason: 'FACE_MISMATCH',
      }).expect(200);
      expect(res.body).toEqual({ status: 'REJECTED', retriesLeft: 2 });
      expect(await kycRecordOf(m.userId)).toMatchObject({
        status: 'REJECTED',
        retries_used: 1,
        outcome_reason: 'FACE_MISMATCH',
        decided_by_staff_id: ops.staffId,
      });
      expect(await eventsOf('access.kyc.rejected', record.id)).toEqual([
        {
          userId: m.userId,
          kycRecordId: record.id,
          outcomeReason: 'FACE_MISMATCH',
          retriesLeft: 2,
        },
      ]);
      // A resubmission reason is not a reject reason.
      const other = await kycWith('INCONCLUSIVE');
      const otherRecord = await kycRecordOf(other.userId);
      await adminPost(ops, `/kyc/reviews/${otherRecord.id}/reject`, {
        reason: 'FACE_UNCLEAR',
      }).expect(400);

      const dup = await kycRecordOf(duplicate.userId);
      expect(
        (
          await adminPost(senior, `/kyc/reviews/${dup.id}/reject`, {
            reason: 'DUPLICATE_IDENTITY',
          }).expect(200)
        ).body,
      ).toEqual({ status: 'REJECTED', retriesLeft: 0 });
      clock.advance(1_000);
      const blocked = await userPost(duplicate, '/kyc/sessions', {
        method: 'DIGILOCKER',
        kycPurposeVersion: KYC_PURPOSE,
      });
      expect((blocked.body as { code: string }).code).toBe('KYC_SESSION_NOT_ALLOWED');
    });

    it('T-REV-11: request resubmission → REJECTED (RESUBMISSION_REQUESTED), retries unchanged; the user can start a new session', async () => {
      const m = await kycWith('INCONCLUSIVE');
      const record = await kycRecordOf(m.userId);
      expect(
        (
          await adminPost(ops, `/kyc/reviews/${record.id}/request-resubmission`, {
            reason: 'FACE_UNCLEAR',
          }).expect(200)
        ).body,
      ).toEqual({ status: 'REJECTED', retriesLeft: 3 });
      expect(await kycRecordOf(m.userId)).toMatchObject({
        status: 'REJECTED',
        retries_used: 0,
        outcome_reason: 'RESUBMISSION_REQUESTED',
      });
      expect(await eventsOf('access.kyc.rejected', record.id)).toEqual([
        expect.objectContaining({ outcomeReason: 'RESUBMISSION_REQUESTED', retriesLeft: 3 }),
      ]);
      await startKyc(m);
    });

    it('T-REV-12: each of the three decisions writes one audit row with actor, reason and masked before/after in its transaction; a rollback leaves none', async () => {
      const approved = await kycRecordOf(inconclusive.userId);
      const rejected = await kycRecordOf(duplicate.userId);
      const rows = await audits('KYC_REVIEW_DECIDE');
      const byRecord = (id: string) => rows.filter((r) => r.entity_id === id);
      expect(byRecord(approved.id)).toEqual([
        expect.objectContaining({
          actor_type: 'STAFF',
          actor_id: ops.staffId,
          entity_type: 'kyc_record',
          reason_code: 'DOCUMENT_CLEAR',
          before: { status: 'IN_REVIEW', retriesUsed: 0 },
          after: expect.objectContaining({ decision: 'APPROVE', status: 'VERIFIED' }) as unknown,
        }),
      ]);
      expect(byRecord(rejected.id)).toEqual([
        expect.objectContaining({
          actor_id: senior.staffId,
          reason_code: 'DUPLICATE_IDENTITY',
          after: expect.objectContaining({ decision: 'REJECT', status: 'REJECTED' }) as unknown,
        }),
      ]);
      expect(rows.some((r) => r.reason_code === 'FACE_UNCLEAR')).toBe(true);
      // The staff-entered name is never in the audit row.
      expect(JSON.stringify(rows)).not.toContain('Meera');

      // A failure after the decision rolls the decision and its audit row back together.
      const m = await kycWith('INCONCLUSIVE');
      const record = await kycRecordOf(m.userId);
      const queue = app.get(KycQueue);
      const db = app.get(Db);
      const staff: Actor = { type: 'STAFF', id: ops.staffId, roles: ['OPS'] };
      await expect(
        db.tx(async () => {
          await queue.decide(record.id, 'REJECT', { reason: 'OTHER' }, staff);
          throw new Error('later failure');
        }),
      ).rejects.toThrow('later failure');
      expect(await audits('KYC_REVIEW_DECIDE', record.id)).toEqual([]);
      expect((await kycRecordOf(m.userId)).status).toBe('IN_REVIEW');
      expect(decisions()).toEqual(
        expect.arrayContaining([
          ['KYC', 'APPROVE'],
          ['KYC', 'REJECT'],
          ['KYC', 'REQUEST_RESUBMISSION'],
        ]),
      );
    });
  });

  describe('route-distance queue (§6)', () => {
    it('T-REV-14: accept fallback → item CLOSED with its decision, trip distance_review false, audited', async () => {
      const tripId = await fallbackTrip();
      await publishDistance(tripId);
      expect((await tripRow(tripId))?.distance_review).toBe(true);
      const item = await itemOf(tripId);
      const before = await stopsOf(tripId);

      const list = (await adminGet(ops, '/review-items').expect(200)).body as {
        items: { id: string; tripId: string; facts: { fallbackSegments: unknown[] } | null }[];
        counts: { open: number };
      };
      const listed = list.items.find((i) => i.id === item.id);
      expect(listed?.tripId).toBe(tripId);
      expect(listed?.facts?.fallbackSegments).toHaveLength(2);
      expect(list.counts.open).toBeGreaterThanOrEqual(1);
      const detail = (await adminGet(ops, `/review-items/${item.id}`).expect(200)).body as {
        stateEvents: { toStatus: string }[];
        stops: unknown[];
      };
      expect(detail.stateEvents.map((e) => e.toStatus)).toEqual(['OPEN']);
      expect(detail.stops).toHaveLength(3);

      expect((await adminPost(ops, `/review-items/${item.id}/start`).expect(200)).body).toEqual({
        status: 'IN_PROGRESS',
      });
      expect(
        (
          await adminPost(ops, `/review-items/${item.id}/route-distance/accept-fallback`, {
            reason: 'FALLBACK_ACCEPTABLE',
          }).expect(200)
        ).body,
      ).toEqual({ status: 'CLOSED' });
      expect(await itemOf(tripId)).toMatchObject({
        status: 'CLOSED',
        decision: 'ACCEPT_FALLBACK',
        decided_by_staff_id: ops.staffId,
      });
      expect((await tripRow(tripId))?.distance_review).toBe(false);
      // T-NET-10: distances unchanged.
      expect(await stopsOf(tripId)).toEqual(before);
      expect(await audits('ROUTE_DISTANCE_DECIDE', item.id)).toEqual([
        expect.objectContaining({
          actor_id: ops.staffId,
          entity_type: 'ops_review_item',
          reason_code: 'FALLBACK_ACCEPTABLE',
          before: expect.objectContaining({
            status: 'IN_PROGRESS',
            distanceReview: true,
          }) as unknown,
          after: expect.objectContaining({
            decision: 'ACCEPT_FALLBACK',
            status: 'CLOSED',
            distanceReview: false,
          }) as unknown,
        }),
      ]);
      expect(decisions()).toContainEqual(['ROUTE_DISTANCE', 'ACCEPT_FALLBACK']);
      // Closed items take no decision.
      await adminPost(ops, `/review-items/${item.id}/route-distance/accept-fallback`, {
        reason: 'FALLBACK_ACCEPTABLE',
      }).expect(409);
    });

    it('T-REV-15 / T-NET-10: override one of two fallback segments → item stays open with one remaining; the second → CLOSED, flag cleared; OPS_OVERRIDE rows carry the reason; later stops recomputed; the next trip on the pair uses the override', async () => {
      const tripId = await fallbackTrip();
      await publishDistance(tripId);
      const item = await itemOf(tripId);
      const [, middle, last] = await stopsOf(tripId);
      expect(middle?.distance_source).toBe('CITY_PAIR_FALLBACK');

      const bad = await adminPost(senior, `/review-items/${item.id}/route-distance/override`, {
        fromSeq: 0,
        toSeq: 2,
        distanceM: 1000,
        reason: 'ROAD_DISTANCE_CHECKED',
      }).expect(400);
      expect((bad.body as { code: string }).code).toBe('VALIDATION_FAILED');

      const first = await adminPost(senior, `/review-items/${item.id}/route-distance/override`, {
        fromSeq: 0,
        toSeq: 1,
        distanceM: 190_000,
        reason: 'ROAD_DISTANCE_CHECKED',
      }).expect(200);
      expect(first.body).toEqual({
        status: 'OPEN',
        remainingFallbackSegments: [{ fromSeq: 1, toSeq: 2 }],
      });
      const afterFirst = await stopsOf(tripId);
      expect(afterFirst[1]).toMatchObject({ cum_distance_m: 190_000, distance_source: 'ROUTING' });
      // The later stop moves by the same difference.
      expect(afterFirst[2]?.cum_distance_m).toBe(
        (last?.cum_distance_m ?? 0) - (middle?.cum_distance_m ?? 0) + 190_000,
      );
      expect((await tripRow(tripId))?.distance_review).toBe(true);
      expect((await itemOf(tripId)).status).toBe('OPEN');

      clock.advance(1_000); // UUIDv7 audit ids from the test clock: keep the two overrides in order
      const second = await adminPost(senior, `/review-items/${item.id}/route-distance/override`, {
        fromSeq: 1,
        toSeq: 2,
        distanceM: 480_000,
        reason: 'ROAD_DISTANCE_CHECKED',
        note: 'NH46 then NH39',
      }).expect(200);
      expect(second.body).toEqual({ status: 'CLOSED', remainingFallbackSegments: [] });
      expect(await stopsOf(tripId)).toEqual([
        expect.objectContaining({ seq: 0, cum_distance_m: 0 }),
        expect.objectContaining({ seq: 1, cum_distance_m: 190_000, distance_source: 'ROUTING' }),
        expect.objectContaining({ seq: 2, cum_distance_m: 670_000, distance_source: 'ROUTING' }),
      ]);
      expect((await tripRow(tripId))?.distance_review).toBe(false);
      expect(await itemOf(tripId)).toMatchObject({
        status: 'CLOSED',
        decision: 'OVERRIDE_SEGMENT',
      });
      const overrides = await owner.query<{
        distance_m: number;
        source: string;
        override_reason: string;
      }>(
        `SELECT distance_m, source, override_reason FROM app.rte_segment_distance
          WHERE from_place_id = $1 AND to_place_id = $2 AND mode = 'BUS'`,
        [place('Gangwal Bus Stand').id, place('ISBT Bhopal (Inter State Bus Terminal)').id],
      );
      expect(overrides.rows).toEqual([
        { distance_m: 190_000, source: 'OPS_OVERRIDE', override_reason: 'ROAD_DISTANCE_CHECKED' },
      ]);
      const audit = await audits('ROUTE_DISTANCE_DECIDE', item.id);
      expect(
        audit.map((a) => [a.before?.['distanceM'] !== undefined, a.after?.['distanceM']]),
      ).toEqual([
        [true, 190_000],
        [true, 480_000],
      ]);
      expect(audit[1]?.note).toBe('NH46 then NH39');

      // T-NET-10: the next trip on the overridden pairs uses the overrides and needs no review.
      const next = await fallbackTrip();
      await publishDistance(next);
      expect((await tripRow(next))?.distance_review).toBe(false);
      expect((await stopsOf(next)).map((s) => s.cum_distance_m)).toEqual([0, 190_000, 670_000]);
    });

    it('T-REV-16: trip cancelled while the item is open → decide → STATE_CONFLICT; close with a reason → CLOSED SUBJECT_CLOSED', async () => {
      // Nadra → Satna has no route in the fixture (the pairs above are overridden by now).
      const tripId = await fallbackTrip([
        'Sarwate Bus Stand',
        'Nadra Bus Stand',
        'Satna Bus Stand',
      ]);
      await publishDistance(tripId);
      const item = await itemOf(tripId);
      await owner.query(
        `UPDATE app.rte_trip SET status = 'CANCELLED', cancelled_at = $2, cancel_reason = 'PLANS_CHANGED'
          WHERE id = $1`,
        [tripId, clock.now()],
      );
      const moot = await adminPost(ops, `/review-items/${item.id}/route-distance/accept-fallback`, {
        reason: 'FALLBACK_ACCEPTABLE',
      }).expect(409);
      expect(moot.body).toMatchObject({ code: 'STATE_CONFLICT', currentStatus: 'CANCELLED' });
      expect((await itemOf(tripId)).status).toBe('OPEN');
      expect(
        (
          await adminPost(ops, `/review-items/${item.id}/close`, {
            reason: 'TRIP_CANCELLED',
          }).expect(200)
        ).body,
      ).toEqual({ status: 'CLOSED' });
      expect(await itemOf(tripId)).toMatchObject({ status: 'CLOSED', decision: 'SUBJECT_CLOSED' });
      expect(await audits('ROUTE_DISTANCE_DECIDE', item.id)).toEqual([
        expect.objectContaining({ reason_code: 'TRIP_CANCELLED' }),
      ]);
      await adminPost(ops, `/review-items/${item.id}/close`, { reason: 'TRIP_CANCELLED' }).expect(
        409,
      );
      await adminGet(ops, `/review-items/${randomUUID()}`).expect(404);
    });
  });

  describe('vehicle-document queue (§9, OP-6)', () => {
    it('lists pending documents, reveals one for review and decides it through network (one audit row, by network)', async () => {
      const partner = await member({ partner: true });
      const vehicle = await userPost(partner, '/vehicles', {
        registration: 'MP09QQ4321',
        makeModel: 'Maruti Swift',
        colour: 'White',
      }).expect(201);
      const vehicleId = (vehicle.body as { vehicleId: string }).vehicleId;
      clock.advance(1_000);
      const bytes = jpegBytes();
      const upload = await userPost(partner, `/vehicles/${vehicleId}/documents`, {
        contentType: 'image/jpeg',
        byteSize: bytes.length,
        kind: 'DRIVING_LICENCE',
        number: 'MP0920190004321',
        nameOnDocument: 'Ravi Shankar',
      }).expect(201);
      const doc = upload.body as { documentId: string; upload: { url: string } };
      expect(storage.put(doc.upload.url, bytes, 'image/jpeg')).toBe(200);
      await userPost(partner, `/vehicles/${vehicleId}/documents/${doc.documentId}/complete`, {
        sha256: sha256Hex(bytes),
      }).expect(200);

      const list = (await adminGet(ops, '/vehicle-documents').expect(200)).body as {
        items: { documentId: string; kind: string }[];
      };
      expect(list.items).toContainEqual(
        expect.objectContaining({ documentId: doc.documentId, kind: 'DRIVING_LICENCE' }),
      );
      const detail = (await adminGet(ops, `/vehicle-documents/${doc.documentId}`).expect(200))
        .body as Record<string, unknown>;
      expect(detail).toMatchObject({ documentId: doc.documentId, nameComparison: 'MISMATCH' });

      const unconfirmed = await adminPost(ops, `/vehicle-documents/${doc.documentId}/approve`, {
        reason: 'DOCUMENT_CLEAR',
      }).expect(400);
      expect((unconfirmed.body as { code: string }).code).toBe('VALIDATION_FAILED');
      expect(
        (
          await adminPost(ops, `/vehicle-documents/${doc.documentId}/approve`, {
            reason: 'DOCUMENT_CLEAR',
            nameMatchConfirmed: true,
            note: 'Name order differs',
          }).expect(200)
        ).body,
      ).toMatchObject({ documentStatus: 'VERIFIED' });
      expect(await audits('VEHICLE_REVIEW_DECIDE', doc.documentId)).toEqual([
        expect.objectContaining({
          actor_id: ops.staffId,
          reason_code: 'DOCUMENT_CLEAR',
          note: 'Name order differs',
        }),
      ]);
      expect(decisions()).toContainEqual(['VEHICLE_DOCUMENT', 'APPROVE']);
      await adminPost(ops, `/vehicle-documents/${doc.documentId}/reject`, {
        reason: 'OTHER',
      }).expect(409);
    });
  });

  it('T-REV-17: the authorisation matrix over the new commands and their read routes — SUPPORT and FINANCE refused (403 + AUTHZ_DENIED), OPS and SENIOR_ADMIN allowed', async () => {
    const id = randomUUID();
    const routes: Record<string, [method: 'get' | 'post', path: string][]> = {
      ROUTE_DISTANCE_DECIDE: [
        ['get', '/review-items'],
        ['get', `/review-items/${id}`],
        ['post', `/review-items/${id}/start`],
        ['post', `/review-items/${id}/route-distance/accept-fallback`],
        ['post', `/review-items/${id}/route-distance/override`],
        ['post', `/review-items/${id}/close`],
      ],
      TICKET_REVIEW_DECIDE: [
        ['get', '/tickets'],
        ['get', `/tickets/${id}`],
        ['post', `/tickets/${id}/approve`],
        ['post', `/tickets/${id}/reject`],
        ['post', `/tickets/${id}/request-reupload`],
      ],
      KYC_REVIEW_DECIDE: [
        ['get', '/kyc/reviews'],
        ['get', `/kyc/reviews/${id}`],
        ['post', `/kyc/reviews/${id}/approve`],
        ['post', `/kyc/reviews/${id}/reject`],
        ['post', `/kyc/reviews/${id}/request-resubmission`],
      ],
      VEHICLE_REVIEW_DECIDE: [
        ['get', '/vehicle-documents'],
        ['get', `/vehicle-documents/${id}`],
        ['post', `/vehicle-documents/${id}/approve`],
        ['post', `/vehicle-documents/${id}/reject`],
      ],
    };
    const members: Record<StaffRole, StaffMember> = {
      SUPPORT: await staffWith(['SUPPORT']),
      FINANCE: await staffWith(['FINANCE']),
      OPS: ops,
      SENIOR_ADMIN: senior,
    };
    const statuses: Record<string, number> = {};
    const expected: Record<string, number> = {};
    for (const [command, list] of Object.entries(routes)) {
      const permitted: readonly StaffRole[] =
        STAFF_COMMANDS[command as keyof typeof STAFF_COMMANDS].roles;
      expect([...permitted].sort()).toEqual(['OPS', 'SENIOR_ADMIN']);
      for (const role of STAFF_ROLES) {
        for (const [method, path] of list) {
          const res =
            method === 'get'
              ? await adminGet(members[role], path)
              : await adminPost(members[role], path, {});
          const key = `${role} ${method.toUpperCase()} ${path.replace(id, ':id')}`;
          statuses[key] = res.status === 403 ? 403 : 0;
          expected[key] = permitted.includes(role) ? 0 : 403;
        }
      }
    }
    expect(statuses).toEqual(expected);
    for (const role of ['SUPPORT', 'FINANCE'] as const) {
      const denied = (await audits('AUTHZ_DENIED')).filter(
        (r) => r.actor_id === members[role].staffId,
      );
      expect(denied).toHaveLength(20);
      expect(new Set(denied.map((r) => r.note))).toEqual(new Set(Object.keys(routes)));
    }
  });
});
