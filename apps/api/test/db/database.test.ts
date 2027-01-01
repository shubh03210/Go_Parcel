// Database foundation (Plan P1-05; architecture §10.6, §11.5; docs/approved/modules/platform.md §2, §11).
// One Testcontainers database, prepared like every environment: bootstrap roles, then `prisma migrate deploy`.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { checkRegistry, readRegistry } from '../support/raw-objects';

const SCHEMA = readFileSync(resolve(__dirname, '../../prisma/schema.prisma'), 'utf8');

/** Tables whose model carries the `/// append-only` doc comment in schema.prisma (schema §1.2 "append"). */
const APPEND_ONLY = [
  ...SCHEMA.matchAll(/\/\/\/ append-only[^\n]*\nmodel \w+ \{[^}]*?@@map\("(\w+)"\)/g),
].map((m) => m[1] ?? '');

/** Kernel tables purged by `platform.cleanup` (schema §11; platform spec §2.2, OP-2). */
const PURGED = [
  'plt_idempotency_record',
  'plt_sweep_lease',
  'plt_outbox',
  'plt_processed_event',
  'plt_rate_limit_bucket',
  'plt_message_dispatch',
];

/**
 * Tables the API may delete rows from (platform spec §2.2): saved recipients (access spec OP-7), a DRAFT trip's
 * stops when its stop list is replaced (network spec OP-7 a).
 */
const API_DELETES = ['usr_saved_recipient', 'rte_trip_stop'];

/** Module tables only the worker may delete from (platform spec §2.2): notifications past retention (comms OP-15). */
const WORKER_DELETES = ['ntf_notification'];

/** Tables both runtime roles may delete from: never-published drafts (shipments spec OP-11). */
const BOTH_DELETE = ['shp_shipment'];

const ALL_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
];

async function sqlState(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    return (error as { code?: string }).code ?? 'no-code';
  }
  return 'ok';
}

/**
 * `[sql, params]` that creates two users, a city, a place, a trip with two stops, a draft parcel and a delivery
 * (CTE `d`), then runs `tail` (further CTEs ending in the INSERT under test). `$1` is a fresh id, `$2` the time.
 */
function deliveryRow(tail: string, now: Date): [string, unknown[]] {
  return [
    `WITH s AS (INSERT INTO app.idn_user (id, updated_at, status, phone_hmac)
                VALUES (gen_random_uuid(), $2, 'ACTIVE', gen_random_bytes(32)) RETURNING id),
          tr AS (INSERT INTO app.idn_user (id, updated_at, status, phone_hmac)
                 VALUES (gen_random_uuid(), $2, 'ACTIVE', gen_random_bytes(32)) RETURNING id),
          ci AS (INSERT INTO app.rte_city (id, updated_at, name, state, centroid)
                 VALUES (gen_random_uuid(), $2, 'City ' || gen_random_uuid()::text, 'Test State', 'POINT(77.2 28.6)') RETURNING id),
          pl AS (INSERT INTO app.rte_place (id, updated_at, city_id, type, name, location)
                 SELECT gen_random_uuid(), $2, id, 'BUS_STAND', 'Test place', 'POINT(77.2 28.6)' FROM ci RETURNING id),
          pm AS (INSERT INTO app.rte_place (id, updated_at, city_id, type, name, location)
                 SELECT gen_random_uuid(), $2, id, 'BUS_STAND', 'Test place 2', 'POINT(77.3 28.7)' FROM ci RETURNING id),
          t AS (INSERT INTO app.rte_trip (id, updated_at, traveler_id, mode) SELECT gen_random_uuid(), $2, id, 'BUS' FROM tr
                RETURNING id, traveler_id),
          sa AS (INSERT INTO app.rte_trip_stop (id, updated_at, trip_id, seq, place_id)
                 SELECT gen_random_uuid(), $2, t.id, 0, pl.id FROM t, pl RETURNING id),
          sb AS (INSERT INTO app.rte_trip_stop (id, updated_at, trip_id, seq, place_id)
                 SELECT gen_random_uuid(), $2, t.id, 1, pm.id FROM t, pm RETURNING id),
          sh AS (INSERT INTO app.shp_shipment (id, updated_at, sender_id) SELECT gen_random_uuid(), $2, id FROM s RETURNING id),
          d AS (INSERT INTO app.cur_delivery (id, updated_at, booking_id, shipment_id, trip_id, sender_id, traveler_id, status,
                  pickup_stop_id, delivery_stop_id, expected_arrival_at, recipient_token_hash, recipient_token_enc)
                SELECT $1, $2, gen_random_uuid(), sh.id, t.id, s.id, t.traveler_id, 'PENDING_PICKUP', sa.id, sb.id, $2,
                       sha256(gen_random_bytes(16)), gen_random_bytes(32)
                  FROM sh, t, s, sa, sb RETURNING id),
          ${tail}`,
    [randomUUID(), now],
  ];
}

/** A valid new row for each append-only table, as `[sql, params]`. */
function appendRow(table: string): [string, unknown[]] {
  const now = new Date();
  switch (table) {
    case 'plt_config_change':
      return [
        `INSERT INTO app.plt_config_change (id, created_at, key, new_value, changed_by, approved_by, reason)
         VALUES ($1, $2, 'CFG-TEST', '1', 'dev-a', 'po', 'test')`,
        [randomUUID(), now],
      ];
    case 'plt_switch_change':
      return [
        `INSERT INTO app.plt_switch_change (id, created_at, key, from_state, to_state, changed_by_staff_id, reason)
         VALUES ($1, $2, 'SWITCH-PAYOUTS', 'ON', 'PAUSED', $3, 'test')`,
        [randomUUID(), now, randomUUID()],
      ];
    case 'plt_audit_log':
      return [
        `INSERT INTO app.plt_audit_log (id, created_at, actor_type, action, entity_type)
         VALUES ($1, $2, 'SYSTEM', 'TEST', 'test')`,
        [randomUUID(), now],
      ];
    // Access tables (P2-01): the parent rows are created in the same statement.
    case 'idn_sensitive_access':
    case 'usr_consent':
      return [
        `WITH u AS (INSERT INTO app.idn_user (id, updated_at, status, phone_hmac)
                    VALUES ($1, $2, 'ACTIVE', gen_random_bytes(32)) RETURNING id)
         ${
           table === 'usr_consent'
             ? `INSERT INTO app.usr_consent (id, created_at, user_id, kind, version, accepted)
                SELECT $3, $2, id, 'TERMS', '1', true FROM u`
             : `INSERT INTO app.idn_sensitive_access (id, created_at, user_id, kind, field, viewer_actor_type, purpose)
                SELECT $3, $2, id, 'CONTACT_DECRYPT', 'phone', 'SYSTEM', 'notification:test' FROM u`
         }`,
        [randomUUID(), now, randomUUID()],
      ];
    case 'kyc_dedup_signal':
      return [
        `WITH u AS (INSERT INTO app.idn_user (id, updated_at, status, phone_hmac)
                    VALUES ($1, $2, 'ACTIVE', gen_random_bytes(32)) RETURNING id),
              k AS (INSERT INTO app.kyc_record (id, updated_at, user_id) SELECT $3, $2, id FROM u RETURNING id)
         INSERT INTO app.kyc_dedup_signal (id, created_at, kyc_record_id, signal_type, signal_hmac)
         SELECT $4, $2, id, 'DOC_HMAC', gen_random_bytes(32) FROM k`,
        [randomUUID(), now, randomUUID(), randomUUID()],
      ];
    // Network and shipments tables (P3-01): a traveler, a city with two places, a bus trip with two stops and a
    // draft shipment are created in the same statement.
    case 'rte_sensitive_access':
    case 'rte_trip_delay':
    case 'shp_declaration':
    case 'shp_sensitive_access':
    case 'prc_quote': {
      const parents = `WITH u AS (INSERT INTO app.idn_user (id, updated_at, status, phone_hmac)
                    VALUES ($1, $2, 'ACTIVE', gen_random_bytes(32)) RETURNING id),
              c AS (INSERT INTO app.rte_city (id, updated_at, name, state, centroid)
                    VALUES ($3, $2, 'City', $9, 'POINT(77.2 28.6)') RETURNING id),
              p AS (INSERT INTO app.rte_place (id, updated_at, city_id, type, name, location)
                    SELECT x, $2, c.id, 'BUS_STAND', 'Stand', 'POINT(77.2 28.6)'
                      FROM c, unnest(ARRAY[$4::uuid, $5::uuid]) AS x RETURNING id),
              t AS (INSERT INTO app.rte_trip (id, updated_at, traveler_id, mode) SELECT $6, $2, id, 'BUS' FROM u RETURNING id),
              s AS (INSERT INTO app.rte_trip_stop (id, updated_at, trip_id, seq, place_id)
                    SELECT p.id, $2, t.id, CASE WHEN p.id = $4::uuid THEN 0 ELSE 1 END, p.id FROM t, p RETURNING id),
              sh AS (INSERT INTO app.shp_shipment (id, updated_at, sender_id) SELECT $7, $2, id FROM u RETURNING id)`;
      const insert: Record<string, string> = {
        rte_sensitive_access: `INSERT INTO app.rte_sensitive_access (id, created_at, trip_id, kind, viewer_actor_type, purpose)
          SELECT $8, $2, id, 'PNR_VIEW', 'STAFF', 'ticket_review' FROM t`,
        rte_trip_delay: `INSERT INTO app.rte_trip_delay (id, created_at, trip_id, from_seq, delay_minutes, reason, source, actor_type)
          SELECT $8, $2, id, 0, 30, 'OWN', 'TRAVELER', 'USER' FROM t`,
        shp_declaration: `INSERT INTO app.shp_declaration (id, created_at, shipment_id, text_version, typed_name_enc, signed_at)
          SELECT $8, $2, id, '2026-12-01', gen_random_bytes(48), $2 FROM sh`,
        shp_sensitive_access: `INSERT INTO app.shp_sensitive_access (id, created_at, shipment_id, kind, field, viewer_actor_type, purpose)
          SELECT $8, $2, id, 'STAFF_REVEAL', 'recipient_phone', 'STAFF', 'support' FROM sh`,
        prc_quote: `INSERT INTO app.prc_quote (id, created_at, shipment_id, trip_id, pickup_stop_id, delivery_stop_id,
            distance_m, distance_source, band_code, price_paise, commission_paise, gst_paise, earning_paise,
            payment_method, config_version, valid_until)
          SELECT $8, $2, sh.id, t.id, $4, $5, 1000, 'ROUTING', 'B1', 10000, 2000, 360, 7640, 'ONLINE', 'v1', $2 FROM sh, t`,
      };
      return [
        `${parents} ${insert[table] ?? ''}`,
        [
          randomUUID(),
          now,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      ];
    }
    case 'idn_state_event':
    case 'kyc_state_event':
    case 'rte_state_event':
    case 'trv_state_event':
    case 'shp_state_event':
    case 'ops_state_event':
    case 'bkg_state_event':
    case 'pay_state_event':
    case 'ldg_state_event':
      return [
        `INSERT INTO app.${table} (id, created_at, aggregate_type, aggregate_id, to_status, cause, actor_type, request_id)
         VALUES ($1, $2, 'user', $3, 'ACTIVE', 'SIGN_UP', 'SYSTEM', 'req-test')`,
        [randomUUID(), now, randomUUID()],
      ];
    // Marketplace (P4-01): a user, a draft shipment and a trip are created in the same statement.
    case 'mtc_alert_log':
      return [
        `WITH u AS (INSERT INTO app.idn_user (id, updated_at, status, phone_hmac)
                    VALUES ($1, $2, 'ACTIVE', gen_random_bytes(32)) RETURNING id),
              t AS (INSERT INTO app.rte_trip (id, updated_at, traveler_id, mode) SELECT $3, $2, id, 'BUS' FROM u RETURNING id),
              sh AS (INSERT INTO app.shp_shipment (id, updated_at, sender_id) SELECT $4, $2, id FROM u RETURNING id)
         INSERT INTO app.mtc_alert_log (id, created_at, user_id, shipment_id, trip_id, direction, sent_on)
         SELECT $5, $2, u.id, sh.id, t.id, 'TO_SENDER', '2026-12-28' FROM u, sh, t`,
        [randomUUID(), now, randomUUID(), randomUUID(), randomUUID()],
      ];
    // Money (P5-01). A journal is balanced at commit (deferred trigger), so the journal and its two postings on the
    // seeded global accounts are inserted in one statement, whichever of the two tables is under test.
    case 'pay_provider_event':
      return [
        `INSERT INTO app.pay_provider_event (id, created_at, provider, event_id, event_type, payload_enc, signature_valid)
         VALUES ($1, $2, 'fake', $3, 'payment.captured', gen_random_bytes(32), true)`,
        [randomUUID(), now, randomUUID()],
      ];
    case 'pay_provider_call':
      return [
        `INSERT INTO app.pay_provider_call (id, created_at, kind, target_type, target_id, ref, attempt_no, outcome, duration_ms)
         VALUES ($1, $2, 'ORDER', 'PAYMENT_ATTEMPT', $3::uuid, 'order:' || $3::text, 1, 'OK', 42)`,
        [randomUUID(), now, randomUUID()],
      ];
    case 'ldg_journal_entry':
    case 'ldg_posting':
      return [
        `WITH j AS (INSERT INTO app.ldg_journal_entry (id, created_at, rule, cause_type, actor_type, occurred_at)
                    VALUES ($1, $2, 'E21', 'test', 'SYSTEM', $2) RETURNING id)
         INSERT INTO app.ldg_posting (id, created_at, journal_entry_id, account_id, amount_paise)
         SELECT gen_random_uuid(), $2, j.id, a.id, x.amount
           FROM j CROSS JOIN (VALUES ('bank_operating', 100::bigint), ('owner_funding', -100::bigint)) AS x(code, amount)
           JOIN app.ldg_account a ON a.code = x.code AND a.party_id IS NULL AND a.booking_id IS NULL`,
        [randomUUID(), now],
      ];
    // Custody and support cases (P6-01): parties, a trip with two stops, a delivery and the parent row are created in
    // the same statement.
    case 'cur_state_event':
      return [
        `INSERT INTO app.cur_state_event (id, created_at, aggregate_type, aggregate_id, to_status, cause, actor_type, request_id)
         VALUES ($1, $2, 'delivery', $3, 'PENDING_PICKUP', 'CONFIRMED', 'SYSTEM', 'req-test')`,
        [randomUUID(), now, randomUUID()],
      ];
    case 'cur_handover_claim':
      return deliveryRow(
        `st AS (INSERT INTO app.cur_handover_stage (id, updated_at, delivery_id, stage, seat_reveal_at, window_starts_at,
                  sync_due_at) SELECT gen_random_uuid(), $2, id, 'PICKUP', $2, $2, $2 FROM d RETURNING id)
         INSERT INTO app.cur_handover_claim (id, created_at, handover_stage_id, claimed_by_party)
         SELECT gen_random_uuid(), $2, id, 'SENDER' FROM st`,
        now,
      );
    case 'cur_custody_event':
      return deliveryRow(
        `x AS (SELECT 1)
         INSERT INTO app.cur_custody_event (id, created_at, delivery_id, type, actor_type)
         SELECT gen_random_uuid(), $2, id, 'PICKED_UP', 'USER' FROM d`,
        now,
      );
    case 'cur_evidence_access':
      return deliveryRow(
        `ev AS (INSERT INTO app.cur_evidence (id, updated_at, delivery_id, stage, uploaded_by_actor_type)
                SELECT gen_random_uuid(), $2, id, 'PICKUP', 'USER' FROM d RETURNING id),
         sf AS (INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
                VALUES (gen_random_uuid(), $2, 'Test Staff', gen_random_bytes(32), gen_random_bytes(32)) RETURNING id)
         INSERT INTO app.cur_evidence_access (id, created_at, evidence_id, staff_user_id, reason_code)
         SELECT gen_random_uuid(), $2, ev.id, sf.id, 'LEGAL' FROM ev, sf`,
        now,
      );
    case 'cur_sensitive_access':
      return deliveryRow(
        `x AS (SELECT 1)
         INSERT INTO app.cur_sensitive_access (id, created_at, delivery_id, kind, viewer_actor_type, purpose)
         SELECT gen_random_uuid(), $2, id, 'CODE_DISPLAY', 'USER', 'ui' FROM d`,
        now,
      );
    case 'cur_recipient_report':
      return deliveryRow(
        `se AS (INSERT INTO app.cur_recipient_session (id, updated_at, delivery_id, session_hmac)
                SELECT gen_random_uuid(), $2, id, gen_random_bytes(32) FROM d RETURNING id, delivery_id)
         INSERT INTO app.cur_recipient_report (id, created_at, delivery_id, session_id, type, description_enc)
         SELECT gen_random_uuid(), $2, delivery_id, id, 'OTHER', gen_random_bytes(32) FROM se`,
        now,
      );
    case 'cur_exception_report':
      return deliveryRow(
        `x AS (SELECT 1)
         INSERT INTO app.cur_exception_report (id, created_at, delivery_id, cause, description_enc, reported_by_user_id)
         SELECT gen_random_uuid(), $2, d.id, 'LOSS_REPORTED', gen_random_bytes(32), s.id FROM d, s`,
        now,
      );
    case 'ops_support_message':
      return deliveryRow(
        `c AS (INSERT INTO app.ops_support_case (id, updated_at, raised_by_type, delivery_id, category)
               SELECT gen_random_uuid(), $2, 'RECIPIENT', id, 'RECIPIENT_REPORT' FROM d RETURNING id)
         INSERT INTO app.ops_support_message (id, created_at, case_id, author_type, body_enc)
         SELECT gen_random_uuid(), $2, id, 'SYSTEM', gen_random_bytes(32) FROM c`,
        now,
      );
    default:
      throw new Error(`no test row for append-only table ${table}`);
  }
}

describe('database foundation (P1-05)', () => {
  let db: MigratedDatabase;
  let admin: pg.Client;
  let owner: pg.Client;
  let api: pg.Client;
  let worker: pg.Client;

  beforeAll(async () => {
    db = await startMigratedDatabase();
    [admin, owner, api, worker] = await Promise.all([
      db.connect('admin'),
      db.connect('owner'),
      db.connect('api'),
      db.connect('worker'),
    ]);
  }, 240_000);

  afterAll(async () => {
    await Promise.all([admin, owner, api, worker].map((c) => c.end()));
    await db.stop();
  });

  describe('T-DB-05 drift check and raw-SQL registry (architecture §11.5)', () => {
    const driftStatements = (): string[] =>
      db
        .prisma([
          'migrate',
          'diff',
          '--from-config-datasource',
          '--to-schema',
          'prisma/schema.prisma',
          '--script',
        ])
        .split(/;\s*\n/)
        .map((s) => s.replace(/--.*$/gm, '').trim())
        .filter((s) => s.length > 0);

    it('a freshly migrated database has no Prisma drift', () => {
      expect(driftStatements()).toEqual([]);
    });

    it('every registered raw object exists and every raw object is registered', async () => {
      expect(readRegistry().length).toBeGreaterThan(0);
      expect(await checkRegistry(admin)).toEqual({ missing: [], unregistered: [] });
    });

    it('a manual column change shows up in the Prisma drift diff', async () => {
      await owner.query('ALTER TABLE app.plt_outbox ADD COLUMN manual_x integer');
      try {
        expect(driftStatements().join('\n')).toMatch(/DROP COLUMN "manual_x"/);
      } finally {
        await owner.query('ALTER TABLE app.plt_outbox DROP COLUMN manual_x');
      }
    });

    it('a dropped raw object is invisible to Prisma but caught by the registry check', async () => {
      await owner.query(
        'ALTER TABLE app.plt_switch DROP CONSTRAINT plt_switch_state_chk; DROP INDEX app.plt_outbox_unrelayed_idx',
      );
      try {
        expect(driftStatements()).toEqual([]);
        expect((await checkRegistry(admin)).missing).toEqual([
          'check:plt_switch_state_chk',
          'partial_index:plt_outbox_unrelayed_idx',
        ]);
      } finally {
        await owner.query(`
          ALTER TABLE app.plt_switch ADD CONSTRAINT plt_switch_state_chk CHECK (state IN ('ON', 'PAUSED'));
          CREATE INDEX plt_outbox_unrelayed_idx ON app.plt_outbox (created_at) WHERE relayed_at IS NULL`);
      }
    });

    it('a raw object added by hand without a registry entry fails the check', async () => {
      await owner.query(
        'ALTER TABLE app.plt_outbox ADD CONSTRAINT manual_chk CHECK (attempts >= 0)',
      );
      try {
        expect((await checkRegistry(admin)).unregistered).toEqual(['check:manual_chk']);
      } finally {
        await owner.query('ALTER TABLE app.plt_outbox DROP CONSTRAINT manual_chk');
      }
    });
  });

  describe('T-DB-03 grant rule for every table (platform spec §2.2)', () => {
    it('the schema marks the append-only kernel tables', () => {
      expect(APPEND_ONLY.sort()).toEqual([
        'bkg_state_event',
        'cur_custody_event',
        'cur_evidence_access',
        'cur_exception_report',
        'cur_handover_claim',
        'cur_recipient_report',
        'cur_sensitive_access',
        'cur_state_event',
        'idn_sensitive_access',
        'idn_state_event',
        'kyc_dedup_signal',
        'kyc_state_event',
        'ldg_journal_entry',
        'ldg_posting',
        'ldg_state_event',
        'mtc_alert_log',
        'ops_state_event',
        'ops_support_message',
        'pay_provider_call',
        'pay_provider_event',
        'pay_state_event',
        'plt_audit_log',
        'plt_config_change',
        'plt_switch_change',
        'prc_quote',
        'rte_sensitive_access',
        'rte_state_event',
        'rte_trip_delay',
        'shp_declaration',
        'shp_sensitive_access',
        'shp_state_event',
        'trv_state_event',
        'usr_consent',
      ]);
    });

    it('runtime roles hold exactly the privileges the rule gives each table', async () => {
      const { rows } = await admin.query<{ table: string; role: string; privs: string[] }>(
        `SELECT c.relname AS table, r.role,
                array(SELECT p FROM unnest($1::text[]) p WHERE has_table_privilege(r.role, c.oid, p)) AS privs
           FROM pg_class c CROSS JOIN unnest(array['api_rw', 'worker_rw']) AS r(role)
          WHERE c.relnamespace = 'app'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
          ORDER BY 1, 2`,
        [ALL_PRIVILEGES],
      );
      const expected = (table: string, role: string): string[] => {
        if (table === '_prisma_migrations') return [];
        if (APPEND_ONLY.includes(table)) return ['SELECT', 'INSERT'];
        if (BOTH_DELETE.includes(table)) return ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
        if ((PURGED.includes(table) || WORKER_DELETES.includes(table)) && role === 'worker_rw')
          return ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
        if (API_DELETES.includes(table) && role === 'api_rw')
          return ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
        return ['SELECT', 'INSERT', 'UPDATE'];
      };
      expect(rows.length).toBeGreaterThan(20);
      for (const row of rows) {
        expect({ table: row.table, role: row.role, privs: row.privs }).toEqual({
          table: row.table,
          role: row.role,
          privs: expected(row.table, row.role),
        });
      }
    });

    it('runtime roles cannot reach partitions directly, only through the parent table', async () => {
      const { rows } = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_class c CROSS JOIN unnest(array['api_rw', 'worker_rw']) AS r(role)
          WHERE c.relnamespace = 'app'::regnamespace AND c.relispartition
            AND has_table_privilege(r.role, c.oid, 'SELECT')`,
      );
      expect(rows[0]?.n).toBe(0);
    });

    it('runtime roles cannot create objects in app or public', async () => {
      for (const client of [api, worker]) {
        expect(await sqlState(client.query('CREATE TABLE app.x_manual (i int)'))).toBe('42501');
        expect(await sqlState(client.query('CREATE TABLE public.x_manual (i int)'))).toBe('42501');
      }
    });
  });

  describe('T-DB-04 runtime roles cannot modify append-only tables (NFR-DATA-02, arch §10.5)', () => {
    it.each([
      ['api_rw', 'api'],
      ['worker_rw', 'worker'],
    ] as const)('%s may insert but not update or delete', async (_role, which) => {
      const client = which === 'api' ? api : worker;
      for (const table of APPEND_ONLY) {
        const [sql, params] = appendRow(table);
        expect(await sqlState(client.query(sql, params)), table).toBe('ok');
        expect(await sqlState(client.query(`UPDATE app.${table} SET id = id`)), table).toBe(
          '42501',
        );
        expect(await sqlState(client.query(`DELETE FROM app.${table}`)), table).toBe('42501');
      }
    });

    it('the trigger rejects changes even for the owner role', async () => {
      for (const table of APPEND_ONLY) {
        const [sql, params] = appendRow(table);
        await owner.query(sql, params);
        expect(await sqlState(owner.query(`UPDATE app.${table} SET id = id`)), table).toBe('P0001');
        expect(await sqlState(owner.query(`DELETE FROM app.${table}`)), table).toBe('P0001');
      }
    });

    it('only the worker may delete from purged kernel tables', async () => {
      expect(await sqlState(api.query('DELETE FROM app.plt_outbox'))).toBe('42501');
      expect(await sqlState(worker.query('DELETE FROM app.plt_outbox'))).toBe('ok');
    });
  });

  describe('kernel constraints (schema §8.6)', () => {
    it('one switch row per key and scope, with NULL scopes equal', async () => {
      const insert = (key: string, scope: string | null): Promise<unknown> =>
        api.query(
          `INSERT INTO app.plt_switch (id, key, scope_id, state, changed_at) VALUES ($1, $2, $3, 'ON', $4)`,
          [randomUUID(), key, scope, new Date()],
        );
      // SWITCH-PAYOUTS is seeded (P1-12), so a second row with a NULL scope is a duplicate.
      expect(await sqlState(insert('SWITCH-PAYOUTS', null))).toBe('23505');
      expect(await sqlState(insert('SWITCH-CITY-PAIR', null))).toBe('23514');
      expect(await sqlState(insert('SWITCH-CITY-PAIR', randomUUID()))).toBe('ok');
    });

    it('at most one open messaging incident', async () => {
      const open = (): Promise<unknown> =>
        api.query(
          `INSERT INTO app.plt_messaging_incident (id, updated_at, cause, opened_at, opened_by)
           VALUES ($1, $2, 'WHATSAPP_FAILING', $2, 'SYSTEM')`,
          [randomUUID(), new Date()],
        );
      expect(await sqlState(open())).toBe('ok');
      expect(await sqlState(open())).toBe('23505');
    });

    it('a resumed switch needs an approval and a config change needs two people', async () => {
      expect(
        await sqlState(
          api.query(
            `INSERT INTO app.plt_switch_change (id, created_at, key, from_state, to_state, changed_by_staff_id, reason)
             VALUES ($1, $2, 'SWITCH-PAYOUTS', 'PAUSED', 'ON', $3, 'resume')`,
            [randomUUID(), new Date(), randomUUID()],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          api.query(
            `INSERT INTO app.plt_config_change (id, created_at, key, new_value, changed_by, approved_by, reason)
             VALUES ($1, $2, 'CFG-TEST', '1', 'same', 'same', 'test')`,
            [randomUUID(), new Date()],
          ),
        ),
      ).toBe('23514');
    });
  });

  describe('audit-log partitions (schema §1.3a; platform spec OP-4)', () => {
    const partitionCount = async (): Promise<number> => {
      const { rows } = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'app.plt_audit_log'::regclass`,
      );
      return rows[0]?.n ?? 0;
    };

    it('the migration creates the current month, the next 12 and a DEFAULT partition', async () => {
      expect(await partitionCount()).toBe(14);
    });

    it('the worker extends the horizon through the function and a second call is a no-op', async () => {
      const call = `SELECT app.plt_ensure_partitions('plt_audit_log', 12, (date_trunc('month', CURRENT_DATE) + interval '3 months')::date) AS n`;
      expect((await worker.query<{ n: number }>(call)).rows[0]?.n).toBe(3);
      expect((await worker.query<{ n: number }>(call)).rows[0]?.n).toBe(0);
      expect(await partitionCount()).toBe(17);
    });

    it('the API cannot call it and it refuses other tables', async () => {
      expect(
        await sqlState(api.query(`SELECT app.plt_ensure_partitions('plt_audit_log', 1)`)),
      ).toBe('42501');
      expect(
        await sqlState(worker.query(`SELECT app.plt_ensure_partitions('plt_outbox', 1)`)),
      ).toBe('22023');
      expect(
        await sqlState(api.query(`SELECT app.plt_default_partition_rows('plt_audit_log')`)),
      ).toBe('42501');
      expect(
        await sqlState(worker.query(`SELECT app.plt_default_partition_rows('plt_outbox')`)),
      ).toBe('22023');
    });

    it('rows land in their month, and rows beyond the horizon in DEFAULT', async () => {
      const where = async (createdAt: string): Promise<string> => {
        const id = randomUUID();
        await api.query(
          `INSERT INTO app.plt_audit_log (id, created_at, actor_type, action, entity_type)
           VALUES ($1, $2, 'SYSTEM', 'TEST', 'test')`,
          [id, createdAt],
        );
        const { rows } = await admin.query<{ part: string }>(
          `SELECT tableoid::regclass::text AS part FROM app.plt_audit_log WHERE id = $1`,
          [id],
        );
        return rows[0]?.part ?? '';
      };
      const now = new Date();
      const month = String(now.getUTCMonth() + 1).padStart(2, '0');
      expect(await where(now.toISOString())).toBe(
        `app.plt_audit_log_y${String(now.getUTCFullYear())}m${month}`,
      );
      expect(await where('2100-01-01T00:00:00Z')).toBe('app.plt_audit_log_default');
    });
  });

  describe('pg-boss schema (architecture §7.6: the API never uses pg-boss)', () => {
    it('the worker may use tables the owner creates there; the API may not', async () => {
      await owner.query('CREATE TABLE pgboss.t_manual (id int)');
      try {
        expect(await sqlState(worker.query('INSERT INTO pgboss.t_manual VALUES (1)'))).toBe('ok');
        expect(await sqlState(worker.query('DELETE FROM pgboss.t_manual'))).toBe('ok');
        expect(await sqlState(api.query('SELECT * FROM pgboss.t_manual'))).toBe('42501');
      } finally {
        await owner.query('DROP TABLE pgboss.t_manual');
      }
    });
  });

  it('bootstrap and migrations are safe to re-run', async () => {
    await db.bootstrap();
    expect(db.prisma(['migrate', 'deploy'])).toMatch(/No pending migrations/);
    expect(await checkRegistry(admin)).toEqual({ missing: [], unregistered: [] });
  });
});
