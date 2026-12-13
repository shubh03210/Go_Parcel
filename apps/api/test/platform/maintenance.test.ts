// Kernel maintenance jobs (Plan P1-17; platform spec §5.7; tests T-JOB-01, T-JOB-02). Runs as worker_rw, the
// only role allowed to DELETE the purged kernel tables, on a migrated database.
import 'reflect-metadata';
import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { DbModule, DatabaseClockInSqlError } from '../../src/platform/db/index.js';
import { createLogger, PinoNestLogger } from '../../src/platform/logging/index.js';
import { Cleanup, MaintenanceModule, OrphanChecks } from '../../src/platform/maintenance/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

const NOW = '2026-12-10T06:00:00.000Z';
const DAY = 24 * 60 * 60 * 1000;
/** A time relative to NOW, as an ISO string. */
const at = (offsetMs: number): string => new Date(Date.parse(NOW) + offsetMs).toISOString();
const uuid = (n: number): string => `0193b0a0-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

/** Stands in for a module that owns FK-less references (schema §9.2). */
@Injectable()
class TestReferences implements OnModuleInit {
  constructor(private readonly orphans: OrphanChecks) {}

  onModuleInit(): void {
    this.orphans.register({
      name: 'test.child-parent',
      sql: 'SELECT c.id FROM app.t_child c LEFT JOIN app.t_parent p ON p.id = c.parent_id WHERE p.id IS NULL',
    });
    this.orphans.register({ name: 'test.broken', sql: 'SELECT id FROM app.t_missing_table' });
    this.orphans.register({
      name: 'test.clean',
      sql: 'SELECT c.id FROM app.t_child c WHERE false',
    });
  }
}

@Module({ providers: [TestReferences] })
class TestReferencesModule {}

describe('kernel maintenance (P1-17)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: TestingModule;
  const logs = captureLogs();

  const count = async (table: string): Promise<number> =>
    (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.${table}`)).rows[0]?.n ??
    0;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await owner.query(`
      CREATE TABLE app.t_parent (id uuid PRIMARY KEY);
      CREATE TABLE app.t_child (id uuid PRIMARY KEY, parent_id uuid NOT NULL);
      GRANT SELECT, INSERT, DELETE ON app.t_parent, app.t_child TO worker_rw;
    `);
    app = await Test.createTestingModule({
      imports: [
        ClockModule,
        DbModule.forRoot({ url: database.urls.worker, poolMax: 3 }),
        MaintenanceModule,
        TestReferencesModule,
      ],
    })
      .overrideProvider(Clock)
      .useValue(new TestClock(NOW))
      .compile();
    app.useLogger(
      new PinoNestLogger(createLogger({ service: 'worker', destination: logs.stream })),
    );
    await app.init();
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    logs.clear();
    await owner.query(`
      TRUNCATE app.plt_idempotency_record, app.plt_sweep_lease, app.plt_outbox, app.plt_processed_event,
               app.plt_rate_limit_bucket, app.plt_message_dispatch, app.t_parent, app.t_child`);
  });

  it('T-JOB-01: cleanup deletes only rows past their retention, in batches', async () => {
    // For each table: rows just past the cutoff (deleted) and just inside it (kept).
    const seed = async (n: number, expired: boolean, i0: number) => {
      for (let i = i0; i < i0 + n; i++) {
        const id = uuid(i);
        const shift = expired ? -60_000 : 60_000;
        await owner.query(
          `INSERT INTO app.plt_idempotency_record
             (actor_type, actor_id, key, request_hash, status, response_status, created_at, expires_at)
           VALUES ('USER', $1, $1, '\\x00', 'COMPLETED', 200, $2, $2)`,
          [id, at(shift)],
        );
        await owner.query(
          `INSERT INTO app.plt_sweep_lease (sweeper, entity_id, claimed_by, claimed_until)
           VALUES ('test.sweep', $1, 'w', $2)`,
          [id, at(-DAY + shift)],
        );
        await owner.query(
          `INSERT INTO app.plt_outbox (id, event_name, aggregate_type, aggregate_id, payload, created_at, relayed_at)
           VALUES ($1, 'platform.config.changed', 'config', $1, '{}', $2, $2)`,
          [id, at(-30 * DAY + shift)],
        );
        await owner.query(
          `INSERT INTO app.plt_processed_event (event_id, handler, processed_at) VALUES ($1, 'test.h', $2)`,
          [id, at(-30 * DAY + shift)],
        );
        await owner.query(
          `INSERT INTO app.plt_rate_limit_bucket (bucket_key, tokens, refilled_at) VALUES ($1, 1, $2)`,
          [`write:USER:${id}`, at(-DAY + shift)],
        );
        await owner.query(
          `INSERT INTO app.plt_message_dispatch
             (id, updated_at, kind, subject_type, subject_id, channel, adapter, template, language, status,
              requested_at)
           VALUES ($1, $2, 'AUTH', 'idn_otp_challenge', $1, 'WHATSAPP', 'console', 'goparcel_auth_code', 'en',
                   'REQUESTED', $2)`,
          [id, at(-30 * DAY + shift)],
        );
      }
    };
    await seed(7, true, 1);
    await seed(2, false, 100);
    // An unrelayed event is never purged, however old.
    await owner.query(
      `INSERT INTO app.plt_outbox (id, event_name, aggregate_type, aggregate_id, payload, created_at)
       VALUES ($1, 'platform.config.changed', 'config', $1, '{}', $2)`,
      [uuid(500), at(-365 * DAY)],
    );

    const deleted = await app.get(Cleanup).run(3);

    expect(deleted).toEqual({
      plt_idempotency_record: 7,
      plt_sweep_lease: 7,
      plt_outbox: 7,
      plt_processed_event: 7,
      plt_rate_limit_bucket: 7,
      plt_message_dispatch: 7,
    });
    for (const table of [
      'plt_idempotency_record',
      'plt_sweep_lease',
      'plt_processed_event',
      'plt_rate_limit_bucket',
      'plt_message_dispatch',
    ]) {
      expect(await count(table), table).toBe(2);
    }
    expect(await count('plt_outbox')).toBe(3);
    // Nothing left to do: a second run deletes nothing.
    expect(Object.values(await app.get(Cleanup).run(3))).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('T-JOB-02: an orphan found by a registered check raises the alert; a broken check does not stop the others', async () => {
    await owner.query(`
      INSERT INTO app.t_parent VALUES ('${uuid(1)}');
      INSERT INTO app.t_child VALUES ('${uuid(11)}', '${uuid(1)}'), ('${uuid(12)}', '${uuid(2)}'),
                                     ('${uuid(13)}', '${uuid(3)}');`);
    const findings = await app.get(OrphanChecks).run();
    expect(findings).toEqual([
      { name: 'test.child-parent', count: 2, sample: [uuid(12), uuid(13)] },
    ]);
    const errors = logs.lines().filter((l) => l['level'] === 'error');
    expect(errors).toEqual([
      expect.objectContaining({ check: 'test.child-parent', count: 2, context: 'OrphanCheck' }),
      expect.objectContaining({ check: 'test.broken', context: 'OrphanCheck' }),
    ]);
  });

  it('finds nothing when every reference resolves', async () => {
    await owner.query(`
      INSERT INTO app.t_parent VALUES ('${uuid(1)}');
      INSERT INTO app.t_child VALUES ('${uuid(11)}', '${uuid(1)}');`);
    expect(await app.get(OrphanChecks).run()).toEqual([]);
  });

  it('runs checks read-only and refuses bad registrations', async () => {
    const orphans = app.get(OrphanChecks);
    expect(orphans.names()).toEqual(['test.child-parent', 'test.broken', 'test.clean']);
    expect(() => {
      orphans.register({ name: 'test.child-parent', sql: 'SELECT 1 AS id' });
    }).toThrow(/registered twice/);
    expect(() => {
      orphans.register({ name: 'Bad Name', sql: 'SELECT 1 AS id' });
    }).toThrow(/<module>\.<name>/);
    expect(() => {
      orphans.register({
        name: 'test.clock',
        sql: 'SELECT id FROM app.t_child WHERE now() > now()',
      });
    }).toThrow(DatabaseClockInSqlError);
    // A data-modifying check fails inside its read-only transaction and changes nothing.
    orphans.register({
      name: 'test.writer',
      sql: 'SELECT id FROM app.t_child WHERE app.t_write_probe()',
    });
    await owner.query(`
      CREATE FUNCTION app.t_write_probe() RETURNS boolean LANGUAGE sql AS
        $$ INSERT INTO app.t_parent VALUES ('${uuid(999)}') RETURNING true $$;
      GRANT EXECUTE ON FUNCTION app.t_write_probe() TO worker_rw;
      INSERT INTO app.t_child VALUES ('${uuid(11)}', '${uuid(1)}');`);
    await orphans.run();
    expect(await count('t_parent')).toBe(0);
    expect(
      logs
        .lines()
        .some((l) => l['check'] === 'test.writer' && /read-only/.test(String(l['error']))),
    ).toBe(true);
  });
});
