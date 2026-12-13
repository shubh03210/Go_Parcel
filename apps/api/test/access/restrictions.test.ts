// Restriction model (Plan P2-08a; access spec §3.1, §3.2, §10, §12, §13.1, §14, §17: T-RST-01 … T-RST-04, T-RST-06
// and T-RST-07 (integration parts), T-STF-06 for USER_RESTRICT and USER_LIFT_RESTRICTION). T-RST-08 is in
// recovery.test.ts with the reinstatement it needs; T-RST-09 is an E2E test of the web app (P2-10). Runs the HTTP
// app as api_rw on a migrated database with a fake messaging adapter and a test clock.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { type Actor, LEGAL_DOCUMENTS, type StaffRole, SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { AccessAccounts } from '../../src/modules/access/contracts/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db } from '../../src/platform/db/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';

const COOLDOWN_S = 30; // CFG-OTP-RESEND-COOLDOWN
const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const CHECK_VIOLATION = '23514';

interface SignedIn {
  userId: string;
  token: string;
}

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

describe('access restriction model (P2-08a)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let crypto: Crypto;
  let db: Db;
  let accounts: AccessAccounts;
  const messaging = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-12T06:00:00.000Z');
  const logs = captureLogs();

  let seq = 0;
  const newPhone = (): string => `+9196${String(++seq).padStart(8, '0')}`;

  const signIn = async (): Promise<SignedIn> => {
    const phone = newPhone();
    clock.advance((COOLDOWN_S + 1) * 1000);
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
    return { userId: claimsOf(token)['sub'] as string, token };
  };

  const getMe = (token: string) =>
    request(server).get('/api/v1/me').set('Authorization', `Bearer ${token}`).send();

  /** A staff actor with the roles (the restriction commands read only `type`, `id` and `roles`). */
  const addStaff = async (roles: StaffRole[]): Promise<Actor> => {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
       VALUES ($1, $2, 'Staff Tester', $3, $4)`,
      [id, clock.now(), Buffer.from('x'), crypto.blindIndex('PHONE', newPhone())],
    );
    return { type: 'STAFF', id, roles };
  };

  const userRow = async (userId: string) =>
    (
      await owner.query<{ status: string; status_reason: string | null }>(
        `SELECT status, status_reason FROM app.idn_user WHERE id = $1`,
        [userId],
      )
    ).rows[0];
  const restrictionsOf = async (userId: string) =>
    (
      await owner.query<{
        id: string;
        reason: string;
        opened_by_actor_type: string;
        opened_by_actor_id: string | null;
        note: string | null;
        lifted_at: Date | null;
        lifted_by_actor_type: string | null;
        lifted_by_actor_id: string | null;
      }>(
        `SELECT id::text AS id, reason, opened_by_actor_type, opened_by_actor_id::text AS opened_by_actor_id, note,
                lifted_at, lifted_by_actor_type, lifted_by_actor_id::text AS lifted_by_actor_id
           FROM app.idn_restriction WHERE user_id = $1 ORDER BY opened_at, id`,
        [userId],
      )
    ).rows;
  const eventsOf = async (name: string, userId: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox
          WHERE event_name = $1 AND payload->>'userId' = $2 ORDER BY created_at, id`,
        [name, userId],
      )
    ).rows.map((r) => r.payload);
  const stateEventsOf = async (userId: string) =>
    (
      await owner.query<{
        id: string;
        from_status: string | null;
        to_status: string;
        cause: string;
        actor_type: string;
        actor_id: string | null;
      }>(
        `SELECT id::text AS id, from_status, to_status, cause, actor_type, actor_id::text AS actor_id
           FROM app.idn_state_event WHERE aggregate_id = $1 AND from_status IS NOT NULL
          ORDER BY created_at, id`,
        [userId],
      )
    ).rows;
  const audits = async (action: string, entityId: string) =>
    (
      await owner.query<{
        actor_type: string;
        actor_id: string | null;
        reason_code: string | null;
        note: string | null;
        before: unknown;
        after: unknown;
      }>(
        `SELECT actor_type, actor_id::text AS actor_id, reason_code, note, before, after FROM app.plt_audit_log
          WHERE action = $1 AND entity_id = $2 ORDER BY created_at, id`,
        [action, entityId],
      )
    ).rows;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs,
      metricLines: [],
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    crypto = app.get(Crypto);
    db = app.get(Db);
    accounts = app.get(AccessAccounts);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
    messaging.clear();
  });

  it('T-RST-01 + T-STF-06: STAFF and RISK open, lift RISK → still RESTRICTED (reason STAFF), lift STAFF → ACTIVE, reinstated once', async () => {
    const ops = await addStaff(['OPS']);
    const s = await signIn();

    const first = await accounts.restrict(s.userId, 'STAFF', ops, 'repeated no-shows');
    expect(first.opened).toBe(true);
    expect(await userRow(s.userId)).toEqual({ status: 'RESTRICTED', status_reason: 'STAFF' });
    clock.advance(1000);
    const second = await accounts.restrict(s.userId, 'RISK', SYSTEM);
    expect(second.opened).toBe(true);
    expect(await userRow(s.userId)).toEqual({ status: 'RESTRICTED', status_reason: 'STAFF' });
    expect(await eventsOf('access.user.restricted', s.userId)).toEqual([
      { userId: s.userId, reason: 'STAFF', restrictionId: first.restrictionId },
    ]);
    expect(await restrictionsOf(s.userId)).toMatchObject([
      {
        id: first.restrictionId,
        reason: 'STAFF',
        opened_by_actor_type: 'STAFF',
        opened_by_actor_id: ops.id,
        note: 'repeated no-shows',
        lifted_at: null,
      },
      {
        id: second.restrictionId,
        reason: 'RISK',
        opened_by_actor_type: 'SYSTEM',
        opened_by_actor_id: null,
        note: null,
        lifted_at: null,
      },
    ]);

    // Lift RISK: STAFF is still open → RESTRICTED, no reinstated event.
    clock.advance(1000);
    expect(await accounts.liftRestriction(s.userId, 'RISK', ops)).toBe(true);
    expect(await userRow(s.userId)).toEqual({ status: 'RESTRICTED', status_reason: 'STAFF' });
    expect(await eventsOf('access.user.reinstated', s.userId)).toEqual([]);

    // Lift STAFF: none open → ACTIVE, reinstated once.
    clock.advance(1000);
    expect(await accounts.liftRestriction(s.userId, 'STAFF', ops, 'appeal upheld')).toBe(true);
    expect(await userRow(s.userId)).toEqual({ status: 'ACTIVE', status_reason: null });
    expect(await eventsOf('access.user.reinstated', s.userId)).toEqual([
      { userId: s.userId, status: 'ACTIVE' },
    ]);
    expect(await restrictionsOf(s.userId)).toMatchObject([
      { reason: 'STAFF', lifted_by_actor_type: 'STAFF', lifted_by_actor_id: ops.id },
      { reason: 'RISK', lifted_by_actor_type: 'STAFF', lifted_by_actor_id: ops.id },
    ]);
    // A second lift is a no-op.
    expect(await accounts.liftRestriction(s.userId, 'STAFF', ops)).toBe(false);
    expect(await eventsOf('access.user.reinstated', s.userId)).toHaveLength(1);

    // State events: ACTIVE → RESTRICTED (cause = reason), RESTRICTED → ACTIVE.
    const states = await stateEventsOf(s.userId);
    expect(states).toMatchObject([
      {
        from_status: 'ACTIVE',
        to_status: 'RESTRICTED',
        cause: 'STAFF',
        actor_type: 'STAFF',
        actor_id: ops.id,
      },
      {
        from_status: 'RESTRICTED',
        to_status: 'ACTIVE',
        cause: 'RESTRICTION_LIFTED',
        actor_type: 'STAFF',
        actor_id: ops.id,
      },
    ]);

    // T-STF-06: one audit row per staff command that changed something, in its transaction; the system's
    // restriction is not audited.
    expect(await audits('USER_RESTRICT', s.userId)).toEqual([
      {
        actor_type: 'STAFF',
        actor_id: ops.id,
        reason_code: 'STAFF',
        note: 'repeated no-shows',
        before: { status: 'ACTIVE', statusReason: null },
        after: {
          status: 'RESTRICTED',
          statusReason: 'STAFF',
          stateEventId: states[0]?.id,
          restrictionId: first.restrictionId,
        },
      },
    ]);
    expect(await audits('USER_LIFT_RESTRICTION', s.userId)).toEqual([
      {
        actor_type: 'STAFF',
        actor_id: ops.id,
        reason_code: 'RISK',
        note: null,
        before: { status: 'RESTRICTED', statusReason: 'STAFF' },
        after: {
          status: 'RESTRICTED',
          statusReason: 'STAFF',
          restrictionId: second.restrictionId,
        },
      },
      {
        actor_type: 'STAFF',
        actor_id: ops.id,
        reason_code: 'STAFF',
        note: 'appeal upheld',
        before: { status: 'RESTRICTED', statusReason: 'STAFF' },
        after: {
          status: 'ACTIVE',
          statusReason: null,
          stateEventId: states[1]?.id,
          restrictionId: first.restrictionId,
        },
      },
    ]);
  });

  it('status_reason follows the oldest open row when the oldest is lifted', async () => {
    const ops = await addStaff(['SENIOR_ADMIN']);
    const s = await signIn();
    await accounts.restrict(s.userId, 'RISK', ops);
    clock.advance(1000);
    await accounts.restrict(s.userId, 'RELIABILITY', SYSTEM);
    expect((await userRow(s.userId))?.status_reason).toBe('RISK');
    await accounts.liftRestriction(s.userId, 'RISK', ops);
    expect(await userRow(s.userId)).toEqual({ status: 'RESTRICTED', status_reason: 'RELIABILITY' });
    // A new row of a lifted reason is a new row (never reopened).
    clock.advance(1000);
    await accounts.restrict(s.userId, 'RISK', SYSTEM);
    expect((await restrictionsOf(s.userId)).map((r) => [r.reason, r.lifted_at === null])).toEqual([
      ['RISK', false],
      ['RELIABILITY', true],
      ['RISK', true],
    ]);
    expect((await userRow(s.userId))?.status_reason).toBe('RELIABILITY');
  });

  it('T-RST-02: staff lift of DUES → RESTRICTION_NOT_LIFTABLE, the row stays open; the system lifts it; the CHECK refuses a STAFF lifter', async () => {
    const ops = await addStaff(['OPS']);
    const s = await signIn();
    const dues = await accounts.restrict(s.userId, 'DUES', SYSTEM);
    expect(await userRow(s.userId)).toEqual({ status: 'RESTRICTED', status_reason: 'DUES' });

    await expect(accounts.liftRestriction(s.userId, 'DUES', ops)).rejects.toMatchObject({
      code: 'RESTRICTION_NOT_LIFTABLE',
    });
    expect(await restrictionsOf(s.userId)).toMatchObject([{ reason: 'DUES', lifted_at: null }]);
    expect(await audits('USER_LIFT_RESTRICTION', s.userId)).toEqual([]);

    // Staff cannot open DUES either, nor the system lift a staff-lifted reason.
    await expect(accounts.restrict(s.userId, 'DUES', ops)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(accounts.liftRestriction(s.userId, 'RISK', SYSTEM)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    // The database is the backstop (§2.1 idn_restriction_dues_system_chk).
    const direct = await owner
      .query(
        `UPDATE app.idn_restriction
            SET lifted_at = $2, lifted_by_actor_type = 'STAFF', lifted_by_actor_id = $3
          WHERE id = $1`,
        [dues.restrictionId, clock.now(), ops.id],
      )
      .then(
        () => null,
        (error: unknown) => (error as { code?: string }).code,
      );
    expect(direct).toBe(CHECK_VIOLATION);

    // Money's dues policy lifts it (PD-58).
    expect(await accounts.liftRestriction(s.userId, 'DUES', SYSTEM)).toBe(true);
    expect(await userRow(s.userId)).toEqual({ status: 'ACTIVE', status_reason: null });
    expect(await restrictionsOf(s.userId)).toMatchObject([
      { reason: 'DUES', lifted_by_actor_type: 'SYSTEM', lifted_by_actor_id: null },
    ]);
  });

  it('T-RST-03: three open reasons → GET /me lists all, ordered DUES, RELIABILITY, others', async () => {
    const ops = await addStaff(['OPS']);
    const s = await signIn();
    await accounts.restrict(s.userId, 'STAFF', ops);
    clock.advance(1000);
    await accounts.restrict(s.userId, 'RELIABILITY', SYSTEM);
    clock.advance(1000);
    await accounts.restrict(s.userId, 'DUES', SYSTEM);
    expect((await getMe(s.token).expect(200)).body).toMatchObject({
      status: 'RESTRICTED',
      statusReason: 'STAFF',
      restrictionReasons: ['DUES', 'RELIABILITY', 'STAFF'],
    });
  });

  it('T-RST-04: restrict twice with the same reason → one row, one event; a second reason → no event', async () => {
    const s = await signIn();
    const first = await accounts.restrict(s.userId, 'RELIABILITY', SYSTEM);
    const again = await accounts.restrict(s.userId, 'RELIABILITY', SYSTEM);
    expect(again).toEqual({ restrictionId: first.restrictionId, opened: false });
    expect(await restrictionsOf(s.userId)).toHaveLength(1);
    expect(await eventsOf('access.user.restricted', s.userId)).toEqual([
      { userId: s.userId, reason: 'RELIABILITY', restrictionId: first.restrictionId },
    ]);
    await accounts.restrict(s.userId, 'DUES', SYSTEM);
    expect(await eventsOf('access.user.restricted', s.userId)).toHaveLength(1);
    expect(await stateEventsOf(s.userId)).toHaveLength(1);
    // Concurrent restricts of one reason: the user lock serialises them; one row, one event.
    const t = await signIn();
    const both = await Promise.all([
      accounts.restrict(t.userId, 'RISK', SYSTEM),
      accounts.restrict(t.userId, 'RISK', SYSTEM),
    ]);
    expect(both.map((r) => r.opened).sort()).toEqual([false, true]);
    expect(await restrictionsOf(t.userId)).toHaveLength(1);
    expect(await eventsOf('access.user.restricted', t.userId)).toHaveLength(1);
  });

  it('restrict and lift change only the rows while SUSPENDED or PENDING_DELETION; unknown → NOT_FOUND; who may run them', async () => {
    const ops = await addStaff(['OPS']);
    const support = await addStaff(['SUPPORT']);
    const s = await signIn();
    await accounts.suspend(s.userId, 'DISPUTE', ops);
    await accounts.restrict(s.userId, 'RISK', ops);
    expect(await userRow(s.userId)).toEqual({ status: 'SUSPENDED', status_reason: 'DISPUTE' });
    expect(await accounts.liftRestriction(s.userId, 'RISK', ops)).toBe(true);
    expect(await userRow(s.userId)).toEqual({ status: 'SUSPENDED', status_reason: 'DISPUTE' });
    expect(await eventsOf('access.user.restricted', s.userId)).toEqual([]);
    expect(await eventsOf('access.user.reinstated', s.userId)).toEqual([]);
    expect(await audits('USER_RESTRICT', s.userId)).toMatchObject([
      {
        before: { status: 'SUSPENDED', statusReason: 'DISPUTE' },
        after: { status: 'SUSPENDED', statusReason: 'DISPUTE' },
      },
    ]);

    const pending = await signIn();
    await owner.query(`UPDATE app.idn_user SET status = 'PENDING_DELETION' WHERE id = $1`, [
      pending.userId,
    ]);
    await accounts.restrict(pending.userId, 'DUES', SYSTEM);
    expect((await userRow(pending.userId))?.status).toBe('PENDING_DELETION');
    expect(await restrictionsOf(pending.userId)).toHaveLength(1);

    await expect(accounts.restrict(randomUUID(), 'RISK', SYSTEM)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(accounts.liftRestriction('not-a-uuid', 'RISK', ops)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const active = await signIn();
    await expect(accounts.restrict(active.userId, 'STAFF', support)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(accounts.restrict(active.userId, 'STAFF', SYSTEM)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      accounts.restrict(active.userId, 'RISK', { type: 'USER', id: active.userId }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await restrictionsOf(active.userId)).toEqual([]);
    expect((await userRow(active.userId))?.status).toBe('ACTIVE');
  });

  it('restrict on the caller transaction rolls back with it', async () => {
    const s = await signIn();
    await expect(
      db.tx(async () => {
        await accounts.restrict(s.userId, 'RISK', SYSTEM);
        throw new Error('caller failed');
      }),
    ).rejects.toThrow('caller failed');
    expect(await userRow(s.userId)).toEqual({ status: 'ACTIVE', status_reason: null });
    expect(await restrictionsOf(s.userId)).toEqual([]);
    expect(await eventsOf('access.user.restricted', s.userId)).toEqual([]);
  });

  describe('requireActive (§10)', () => {
    it('T-RST-07: DUES and RISK open → ACCOUNT_RESTRICTED with both reasons; ACTIVE passes', async () => {
      const s = await signIn();
      await accounts.requireActive(s.userId);
      await accounts.restrict(s.userId, 'RISK', SYSTEM);
      clock.advance(1000);
      await accounts.restrict(s.userId, 'DUES', SYSTEM);
      await expect(accounts.requireActive(s.userId)).rejects.toMatchObject({
        code: 'ACCOUNT_RESTRICTED',
        extra: { restrictionReasons: ['DUES', 'RISK'] },
      });
      await expect(
        db.tx(() => accounts.requireActive(s.userId, { forUpdate: true })),
      ).rejects.toMatchObject({ code: 'ACCOUNT_RESTRICTED' });
    });

    it('T-RST-06: SUSPENDED → ACCOUNT_SUSPENDED (open rows too); PENDING_DELETION → FORBIDDEN; unknown → NOT_FOUND', async () => {
      const ops = await addStaff(['OPS']);
      const s = await signIn();
      await accounts.restrict(s.userId, 'RISK', SYSTEM);
      await accounts.suspend(s.userId, 'RISK', ops);
      await expect(accounts.requireActive(s.userId)).rejects.toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
      });
      const pending = await signIn();
      await owner.query(`UPDATE app.idn_user SET status = 'PENDING_DELETION' WHERE id = $1`, [
        pending.userId,
      ]);
      await expect(accounts.requireActive(pending.userId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(accounts.requireActive(randomUUID())).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(accounts.requireActive('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('holds the user FOR SHARE until the caller commits, so a restriction waits for it (arch §8.1)', async () => {
      const s = await signIn();
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let checked: () => void = () => undefined;
      const afterCheck = new Promise<void>((resolve) => {
        checked = resolve;
      });
      const order: string[] = [];
      const eligibility = db.tx(async () => {
        await accounts.requireActive(s.userId);
        checked();
        await held;
        order.push('eligible-commit');
      });
      await afterCheck;
      const restriction = accounts.restrict(s.userId, 'RISK', SYSTEM).then(() => {
        order.push('restricted');
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(order).toEqual([]);
      release();
      await Promise.all([eligibility, restriction]);
      expect(order).toEqual(['eligible-commit', 'restricted']);
    });
  });
});
