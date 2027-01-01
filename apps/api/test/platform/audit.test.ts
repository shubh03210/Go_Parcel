// Kernel audit and its partitions (Plan P1-14; architecture §10.5; platform spec §7.3, §5.7; tests T-AUD-01 …
// T-AUD-03). Commands run as api_rw; `platform.partitions` runs as worker_rw, as in the worker.
import 'reflect-metadata';
import { Test, type TestingModule } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@goparcel/contracts';
import { Audit, AuditModule, AuditPartitions, REDACTED } from '../../src/platform/audit/index.js';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { Db, DbModule } from '../../src/platform/db/index.js';
import { RequestContext } from '../../src/platform/request/index.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

const STAFF: Actor = { type: 'STAFF', id: '0193b0a0-0000-7000-8000-0000000000a1', roles: ['OPS'] };
const ENTITY = '0193b0a0-0000-7000-8000-0000000000e1';
const REQUEST = '0193b0a0-0000-7000-8000-0000000000f1';

describe('kernel audit (P1-14)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let api: TestingModule;
  let worker: TestingModule;
  let audit: Audit;
  let db: Db;
  const clock = new TestClock('2026-12-10T06:00:00.000Z');

  const moduleFor = async (url: string): Promise<TestingModule> => {
    const mod = await Test.createTestingModule({
      imports: [ClockModule, DbModule.forRoot({ url, poolMax: 2 }), AuditModule],
    })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    mod.useLogger(false);
    await mod.init();
    return mod;
  };

  const rowsFor = async (action: string) =>
    (
      await owner.query<Record<string, unknown>>(
        `SELECT actor_type, actor_id, action, entity_type, entity_id, reason_code, note, before, after, request_id
           FROM app.plt_audit_log WHERE action = $1`,
        [action],
      )
    ).rows;

  /** Runs `work` as if inside a request by STAFF. */
  const inRequest = <T>(work: () => Promise<T>): Promise<T> =>
    RequestContext.run({ requestId: REQUEST, actor: STAFF }, work);

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    // The migration creates partitions from the real current month; the rows below use the test
    // clock's month, so make sure that month has its own partition (not DEFAULT) whatever today is.
    await owner.query(`SELECT app.plt_ensure_partitions('plt_audit_log', 1, '2026-12-01')`);
    api = await moduleFor(database.urls.api);
    worker = await moduleFor(database.urls.worker);
    audit = api.get(Audit);
    db = api.get(Db);
  }, 240_000);

  afterAll(async () => {
    await api.close();
    await worker.close();
    await owner.end();
    await database.stop();
  });

  it('T-AUD-01: writes actor, reason code, masked before/after and request id in the command transaction', async () => {
    await inRequest(() =>
      db.tx(() =>
        audit.record({
          action: 'TEST_COMMIT',
          entityType: 'thing',
          entityId: ENTITY,
          reasonCode: 'SUPPORT_REQUEST',
          note: 'checked by phone',
          before: { status: 'OPEN' },
          after: { status: 'CLOSED' },
        }),
      ),
    );
    expect(await rowsFor('TEST_COMMIT')).toEqual([
      {
        actor_type: 'STAFF',
        actor_id: STAFF.id,
        action: 'TEST_COMMIT',
        entity_type: 'thing',
        entity_id: ENTITY,
        reason_code: 'SUPPORT_REQUEST',
        note: 'checked by phone',
        before: { status: 'OPEN' },
        after: { status: 'CLOSED' },
        request_id: REQUEST,
      },
    ]);
  });

  it('T-AUD-01: the audit row rolls back with its command', async () => {
    await expect(
      inRequest(() =>
        db.tx(async () => {
          await audit.record({ action: 'TEST_ROLLBACK', entityType: 'thing', entityId: ENTITY });
          throw new Error('command failed');
        }),
      ),
    ).rejects.toThrow('command failed');
    expect(await rowsFor('TEST_ROLLBACK')).toEqual([]);
  });

  it('T-AUD-01: refuses to write outside a transaction or without an actor', async () => {
    await expect(
      inRequest(() => audit.record({ action: 'TEST_NO_TX', entityType: 'thing', entityId: null })),
    ).rejects.toThrow();
    await expect(
      db.tx(() => audit.record({ action: 'TEST_NO_ACTOR', entityType: 'thing', entityId: null })),
    ).rejects.toThrow(/no actor/);
  });

  it('T-AUD-02: personal fields are masked; ciphertext and blind indexes are dropped', async () => {
    audit.registerPersonalFields('parcel', ['contents']);
    const masked = audit.mask(
      {
        status: 'BOOKED',
        reasonCode: 'FRAUD',
        phone: '+919876543210',
        phoneLast4: '3210',
        recipient: { fullName: 'Asha', address: '12 MG Road', pincode: '560001' },
        pnr_masked: 'XXXX123',
        handoverCode: '482913',
        phoneHmac: 'aa',
        pnr_enc: 'bb',
        blob: new Uint8Array([1, 2]),
        contents: 'documents',
        seats: [{ seatNumber: '12A', coach: 'B2' }],
        createdAt: null,
      },
      'parcel',
    );
    expect(masked).toEqual({
      status: 'BOOKED',
      reasonCode: 'FRAUD',
      phone: REDACTED,
      phoneLast4: '3210',
      recipient: { fullName: REDACTED, address: REDACTED, pincode: REDACTED },
      pnr_masked: 'XXXX123',
      handoverCode: REDACTED,
      contents: REDACTED,
      seats: [{ seatNumber: REDACTED, coach: 'B2' }],
      createdAt: null,
    });

    await inRequest(() =>
      db.tx(() =>
        audit.record({
          action: 'TEST_MASK',
          entityType: 'parcel',
          entityId: ENTITY,
          before: { phone: '+919876543210', status: 'A' },
          after: { phone: '+919876543211', status: 'B' },
        }),
      ),
    );
    const [row] = await rowsFor('TEST_MASK');
    expect(row?.['before']).toEqual({ phone: REDACTED, status: 'A' });
    expect(row?.['after']).toEqual({ phone: REDACTED, status: 'B' });
    expect(JSON.stringify(row)).not.toContain('98765');
  });

  it('a denied staff command is recorded in its own transaction, never inside another', async () => {
    await RequestContext.run({ requestId: REQUEST }, () =>
      audit.recordDenied(STAFF, 'SWITCH_PAUSE'),
    );
    const rows = await rowsFor('AUTHZ_DENIED');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      note: 'SWITCH_PAUSE',
      actor_id: STAFF.id,
      request_id: REQUEST,
    });
    await expect(db.tx(() => audit.recordDenied(STAFF, 'SWITCH_PAUSE'))).rejects.toThrow(
      /outside a transaction/,
    );
  });

  describe('T-AUD-03: platform.partitions', () => {
    const partitions = async (): Promise<string[]> =>
      (
        await owner.query<{ name: string }>(
          `SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
            WHERE i.inhparent = 'app.plt_audit_log'::regclass ORDER BY 1`,
        )
      ).rows.map((r) => r.name);

    it('creates the current month and 12 ahead as worker_rw, and is idempotent', async () => {
      clock.set('2028-03-15T20:00:00.000Z');
      const first = await worker.get(AuditPartitions).run();
      expect(first.defaultRows).toBe(0);
      expect(first.created).toBeGreaterThan(0);
      const names = await partitions();
      for (let i = 0; i <= 12; i++) {
        const month = new Date(Date.UTC(2028, 2 + i, 1));
        const suffix = `y${String(month.getUTCFullYear())}m${String(month.getUTCMonth() + 1).padStart(2, '0')}`;
        expect(names).toContain(`plt_audit_log_${suffix}`);
      }
      expect(await worker.get(AuditPartitions).run()).toEqual({ created: 0, defaultRows: 0 });
    });

    it('a row in the DEFAULT partition raises the alert', async () => {
      await owner.query(
        `INSERT INTO app.plt_audit_log (id, created_at, actor_type, actor_id, action, entity_type)
         VALUES ('0193b0a0-0000-7000-8000-0000000000d1', '2040-01-01T00:00:00Z', 'SYSTEM', NULL, 'TEST_FAR_FUTURE', 'thing')`,
      );
      const alerts: string[] = [];
      worker.useLogger({
        log: () => undefined,
        warn: () => undefined,
        error: (message: unknown) => {
          alerts.push(String(message));
        },
      });
      const run = await worker.get(AuditPartitions).run();
      expect(run.defaultRows).toBe(1);
      expect(alerts.some((m) => m.includes('ALERT platform.partitions.default-rows'))).toBe(true);
    });
  });
});
