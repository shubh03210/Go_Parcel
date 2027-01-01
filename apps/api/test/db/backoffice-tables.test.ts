// Review-item tables (Plan P3-08; schema §8.4, §1.3; docs/approved/modules/backoffice.md §2): T-DB-OPS-01 — CHECK
// lists equal the contracts, each added CHECK, the unique `source_event_id`, the partial unique open route item per
// trip and the due index definition; P4-08a adds the RELIABILITY_REVIEW subject rule (`user_id`) and the partial
// unique open reliability review per traveler (marketplace spec §8.3, OP-21). Grants (no DELETE; append-only `ops_state_event`, T-DB-03 / T-DB-04) and the
// raw-object registry (T-DB-05) are in database.test.ts.
import { randomUUID } from 'node:crypto';
import { ACTOR_TYPES, REVIEW_ITEM_STATUSES, REVIEW_ITEM_TYPES } from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { CHECK, NOW, UNIQUE, insertRow, rows, sqlState } from '../support/rows';

describe('review-item tables (P3-08)', () => {
  let db: MigratedDatabase;
  let owner: pg.Client;
  let worker: pg.Client;
  let traveler: string;
  let staff: string;

  beforeAll(async () => {
    db = await startMigratedDatabase();
    [owner, worker] = await Promise.all([db.connect('owner'), db.connect('worker')]);
    traveler = await rows.user(worker);
    staff = await rows.staff(worker);
  }, 240_000);

  afterAll(async () => {
    await Promise.all([owner, worker].map((c) => c.end()));
    await db.stop();
  });

  const item = (over: Record<string, unknown> = {}) =>
    insertRow(worker, 'ops_review_item', {
      id: randomUUID(),
      updated_at: NOW,
      type: 'ROUTE_DISTANCE_FALLBACK',
      source_event_id: randomUUID(),
      sla_due_at: NOW,
      ...over,
    });
  const trip = () => rows.trip(worker, traveler);

  describe('T-DB-OPS-01 CHECK value lists equal the contracts lists', () => {
    const cases: [string, string, readonly string[]][] = [
      ['ops_review_item', 'ops_review_item_type_chk', REVIEW_ITEM_TYPES],
      ['ops_review_item', 'ops_review_item_status_chk', REVIEW_ITEM_STATUSES],
      ['ops_state_event', 'ops_state_event_actor_type_chk', ACTOR_TYPES],
    ];

    it.each(cases)('%s %s', async (table, name, list) => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
          WHERE c.conrelid = $1::regclass AND c.conname = $2`,
        [`app.${table}`, name],
      );
      expect(defs).toHaveLength(1);
      const values = [...(defs[0]?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1]);
      expect(values.sort()).toEqual([...list].sort());
    });
  });

  describe('T-DB-OPS-01 each added CHECK and index rejects a bad row', () => {
    it('defaults: a new item is OPEN, not alerted, without a decision', async () => {
      const id = await item({ trip_id: await trip() });
      const { rows: found } = await owner.query<Record<string, unknown>>(
        `SELECT status, decision, decided_at, sla_alerted_at, version FROM app.ops_review_item WHERE id = $1`,
        [id],
      );
      expect(found[0]).toEqual({
        status: 'OPEN',
        decision: null,
        decided_at: null,
        sla_alerted_at: null,
        version: 0,
      });
    });

    it('type and status lists; a route item names its trip', async () => {
      const t = await trip();
      expect(await sqlState(item({ trip_id: t, type: 'VERIFY_DELAY' }))).toBe(CHECK);
      expect(await sqlState(item({ trip_id: t, status: 'DONE' }))).toBe(CHECK);
      expect(await sqlState(item({ trip_id: null }))).toBe(CHECK);
    });

    it('a decision is dated, a date has a decision, and DECIDED has a decision', async () => {
      const closed = { status: 'CLOSED' };
      expect(
        await sqlState(item({ trip_id: await trip(), ...closed, decision: 'SUBJECT_CLOSED' })),
      ).toBe(CHECK);
      expect(await sqlState(item({ trip_id: await trip(), ...closed, decided_at: NOW }))).toBe(
        CHECK,
      );
      expect(await sqlState(item({ trip_id: await trip(), status: 'DECIDED' }))).toBe(CHECK);
      await item({
        trip_id: await trip(),
        status: 'DECIDED',
        decision: 'ACCEPT_FALLBACK',
        decided_at: NOW,
        decided_by_staff_id: staff,
      });
      await item({ trip_id: await trip(), ...closed, decision: 'SUBJECT_CLOSED', decided_at: NOW });
    });

    it('source_event_id is unique (one item per source event)', async () => {
      const source = randomUUID();
      await item({ trip_id: await trip(), source_event_id: source });
      expect(await sqlState(item({ trip_id: await trip(), source_event_id: source }))).toBe(UNIQUE);
    });

    it('one open route item per trip; a closed one does not count', async () => {
      const t = await trip();
      const first = await item({ trip_id: t });
      expect(await sqlState(item({ trip_id: t }))).toBe(UNIQUE);
      expect(await sqlState(item({ trip_id: t, status: 'IN_PROGRESS' }))).toBe(UNIQUE);
      await worker.query(
        `UPDATE app.ops_review_item SET status = 'CLOSED', decision = 'SUBJECT_CLOSED', decided_at = $2
          WHERE id = $1`,
        [first, NOW],
      );
      await item({ trip_id: t });
    });

    it('P4-08a: a RELIABILITY_REVIEW item names its traveler (user_id FK); one open review per traveler; a closed one does not count', async () => {
      const review = (over: Record<string, unknown> = {}) =>
        item({ type: 'RELIABILITY_REVIEW', user_id: traveler, ...over });
      expect(await sqlState(review({ user_id: null }))).toBe(CHECK);
      expect(await sqlState(review({ user_id: randomUUID() }))).toBe('23503');
      const first = await review();
      expect(await sqlState(review())).toBe(UNIQUE);
      expect(await sqlState(review({ status: 'IN_PROGRESS' }))).toBe(UNIQUE);
      await worker.query(
        `UPDATE app.ops_review_item SET status = 'CLOSED', decision = 'SUBJECT_CLOSED', decided_at = $2
          WHERE id = $1`,
        [first, NOW],
      );
      await review();
      // Another type for the same user is not limited by the reliability rule.
      await item({ trip_id: await trip(), user_id: traveler });
    });

    it('P5-08: a BENEFICIARY_NAME_REVIEW item names its account holder (user_id); one open name review per person', async () => {
      const review = (over: Record<string, unknown> = {}) =>
        item({ type: 'BENEFICIARY_NAME_REVIEW', user_id: traveler, ...over });
      expect(await sqlState(review({ user_id: null }))).toBe(CHECK);
      const first = await review();
      expect(await sqlState(review())).toBe(UNIQUE);
      expect(await sqlState(review({ status: 'IN_PROGRESS' }))).toBe(UNIQUE);
      await worker.query(
        `UPDATE app.ops_review_item SET status = 'CLOSED', decision = 'SUBJECT_CLOSED', decided_at = $2
          WHERE id = $1`,
        [first, NOW],
      );
      await review();
    });

    it('partial indexes: the SLA due index (open, not alerted), the open route item per trip, the open reliability review per traveler, the open name review per person and (P6-01) the open item per type and delivery', async () => {
      const { rows: defs } = await owner.query<{ name: string; def: string }>(
        `SELECT indexname AS name, indexdef AS def FROM pg_indexes
          WHERE schemaname = 'app' AND tablename = 'ops_review_item' AND indexdef LIKE '% WHERE %' ORDER BY 1`,
      );
      expect(defs.map((d) => d.name)).toEqual([
        'ops_review_item_open_beneficiary_user_key',
        'ops_review_item_open_delivery_key',
        'ops_review_item_open_reliability_user_key',
        'ops_review_item_open_route_trip_key',
        'ops_review_item_sla_due_idx',
      ]);
      expect(defs[0]?.def).toMatch(/CREATE UNIQUE INDEX .* \(type, user_id\) WHERE/);
      expect(defs[1]?.def).toMatch(/CREATE UNIQUE INDEX .* \(type, delivery_id\) WHERE/);
      expect(defs[2]?.def).toMatch(/CREATE UNIQUE INDEX .* \(type, user_id\) WHERE/);
      expect(defs[3]?.def).toMatch(/CREATE UNIQUE INDEX .* \(type, trip_id\) WHERE/);
      expect(defs[4]?.def).toMatch(
        /\(sla_due_at\) WHERE \(\(sla_alerted_at IS NULL\) AND \(status = ANY \(ARRAY\['OPEN'::text, 'IN_PROGRESS'::text\]\)\)\)/,
      );
    });

    it('ops_state_event: actor type list', async () => {
      const event = (actorType: string) =>
        insertRow(worker, 'ops_state_event', {
          id: randomUUID(),
          created_at: NOW,
          aggregate_type: 'review_item',
          aggregate_id: randomUUID(),
          to_status: 'OPEN',
          cause: 'network.trip.distance_fallback',
          actor_type: actorType,
          request_id: 'req-test',
        });
      expect(await sqlState(event('ROBOT'))).toBe(CHECK);
      await event('SYSTEM');
    });
  });
});
