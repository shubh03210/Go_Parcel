// Shipments and pricing tables (Plan P3-01; schema §7.2; docs/approved/modules/shipments.md §2): CHECK lists
// equal the contracts, T-DB-SHP-02 (each added CHECK and index; the band overlap exclusion) and the structural
// part of T-DB-SHP-01. Grants incl. DELETE on shp_shipment (T-DB-03, OP-11) and the registry (T-DB-05) are in
// database.test.ts.
import { randomUUID } from 'node:crypto';
import {
  ACTOR_TYPES,
  DESCRIPTION_LENGTH,
  PAYMENT_METHODS,
  SHIPMENT_SENSITIVE_ACCESS_KINDS,
  SHIPMENT_SENSITIVE_FIELDS,
  SHIPMENT_STATUSES,
  SIZE_CLASSES,
  STOP_DISTANCE_SOURCES,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import {
  CHECK,
  EXCLUSION,
  NOW,
  UNIQUE,
  insertRow,
  publishedShipment,
  randomBytes,
  rows,
  sqlState,
} from '../support/rows';

describe('shipments and pricing tables (P3-01)', () => {
  let db: MigratedDatabase;
  let owner: pg.Client;
  let api: pg.Client;
  let worker: pg.Client;
  let sender: string;
  let cityA: string;
  let cityB: string;
  let category: string;

  beforeAll(async () => {
    db = await startMigratedDatabase();
    [owner, api, worker] = await Promise.all([
      db.connect('owner'),
      db.connect('api'),
      db.connect('worker'),
    ]);
    sender = await rows.user(api);
    cityA = await rows.city(api);
    cityB = await rows.city(api);
    category = await rows.category(api);
  }, 240_000);

  afterAll(async () => {
    await Promise.all([owner, api, worker].map((c) => c.end()));
    await db.stop();
  });

  const published = (over: Record<string, unknown> = {}) =>
    rows.shipment(api, sender, { ...publishedShipment(cityA, cityB, category), ...over });

  describe('CHECK value lists equal the contracts lists', () => {
    const cases: [string, string, readonly string[]][] = [
      ['shp_shipment', 'shp_shipment_status_chk', SHIPMENT_STATUSES],
      ['shp_shipment', 'shp_shipment_payment_method_chk', PAYMENT_METHODS],
      ['shp_shipment', 'shp_shipment_size_class_chk', SIZE_CLASSES],
      ['shp_sensitive_access', 'shp_sensitive_access_kind_chk', SHIPMENT_SENSITIVE_ACCESS_KINDS],
      ['shp_sensitive_access', 'shp_sensitive_access_field_chk', SHIPMENT_SENSITIVE_FIELDS],
      ['shp_sensitive_access', 'shp_sensitive_access_viewer_chk', ACTOR_TYPES],
      ['shp_state_event', 'shp_state_event_actor_type_chk', ACTOR_TYPES],
      ['prc_price_table', 'prc_price_table_size_class_chk', SIZE_CLASSES],
      ['prc_quote', 'prc_quote_distance_source_chk', STOP_DISTANCE_SOURCES],
      ['prc_quote', 'prc_quote_payment_method_chk', PAYMENT_METHODS],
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

    it('the description CHECK uses DESCRIPTION_LENGTH', async () => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'shp_shipment_description_chk'`,
      );
      expect(defs[0]?.def).toContain(
        `(char_length(description) >= ${String(DESCRIPTION_LENGTH.min)}) AND (char_length(description) <= ${String(DESCRIPTION_LENGTH.max)})`,
      );
    });
  });

  describe('T-DB-SHP-02 each added CHECK and index rejects a bad row', () => {
    it('shp_category: unique code in upper-case snake form', async () => {
      await rows.category(api, { code: 'BOOKS' });
      expect(await sqlState(rows.category(api, { code: 'BOOKS' }))).toBe(UNIQUE);
      expect(await sqlState(rows.category(api, { code: 'books' }))).toBe(CHECK);
      expect(await sqlState(rows.category(api, { code: 'B' }))).toBe(CHECK);
      expect(await sqlState(rows.category(api, { code: '1BOOKS' }))).toBe(CHECK);
    });

    it('shipments spec OP-1: a DRAFT may be empty; every input field is required once published', async () => {
      await rows.shipment(api, sender);
      await published();
      for (const column of [
        'origin_city_id',
        'destination_city_id',
        'size_class',
        'weight_g',
        'category_id',
        'description',
        'declared_value_paise',
        'window_start',
        'window_end',
        'payment_method',
      ]) {
        expect(await sqlState(published({ [column]: null })), column).toBe(CHECK);
      }
      expect(await sqlState(published({ recipient_consent: false }))).toBe(CHECK);
      for (const status of ['LOCKED', 'IN_DELIVERY', 'CLOSED', 'EXPIRED']) {
        expect(await sqlState(published({ status, weight_g: null })), status).toBe(CHECK);
      }
      // A cancelled draft keeps whatever it had.
      await rows.shipment(api, sender, { status: 'CANCELLED', cancelled_at: NOW });
    });

    it('shipments spec OP-1, OP-4: the recipient contact is required in live states unless sending to oneself', async () => {
      for (const status of ['OPEN', 'LOCKED', 'IN_DELIVERY']) {
        expect(
          await sqlState(
            published({ status, recipient_phone_enc: null, recipient_phone_hmac: null }),
          ),
          status,
        ).toBe(CHECK);
        expect(await sqlState(published({ status, recipient_name_enc: null })), status).toBe(CHECK);
      }
      await published({
        recipient_is_sender: true,
        recipient_name_enc: null,
        recipient_phone_enc: null,
        recipient_phone_hmac: null,
      });
      // CLOSED and EXPIRED parcels may have their recipient data anonymised (schema §10).
      for (const status of ['CLOSED', 'EXPIRED']) {
        await published({
          status,
          recipient_name_enc: null,
          recipient_phone_enc: null,
          recipient_phone_hmac: null,
        });
      }
    });

    it('T-SHP-09 (DB part, OP-4): "send to myself" stores no recipient name or phone', async () => {
      expect(
        await sqlState(
          rows.shipment(api, sender, {
            recipient_is_sender: true,
            recipient_name_enc: randomBytes(),
          }),
        ),
      ).toBe(CHECK);
      expect(
        await sqlState(
          rows.shipment(api, sender, {
            recipient_is_sender: true,
            recipient_phone_enc: randomBytes(),
            recipient_phone_hmac: randomBytes(),
          }),
        ),
      ).toBe(CHECK);
    });

    it('shp_shipment: status, cities, size, weight, value, window, payment method, phone pairs, cancelled', async () => {
      const draft = (over: Record<string, unknown>) => rows.shipment(api, sender, over);
      expect(await sqlState(draft({ status: 'PAUSED' }))).toBe(CHECK);
      expect(await sqlState(draft({ origin_city_id: cityA, destination_city_id: cityA }))).toBe(
        CHECK,
      );
      expect(await sqlState(draft({ size_class: 'XL' }))).toBe(CHECK);
      expect(await sqlState(draft({ weight_g: 0 }))).toBe(CHECK);
      expect(await sqlState(draft({ declared_value_paise: 99 }))).toBe(CHECK);
      expect(await sqlState(draft({ declared_value_paise: 500_001 }))).toBe(CHECK);
      await draft({ declared_value_paise: 500_000 });
      await draft({ declared_value_paise: 100 });
      expect(await sqlState(draft({ window_start: NOW, window_end: NOW }))).toBe(CHECK);
      expect(await sqlState(draft({ payment_method: 'UPI' }))).toBe(CHECK);
      expect(await sqlState(draft({ recipient_phone_enc: randomBytes() }))).toBe(CHECK);
      expect(await sqlState(draft({ recipient_phone_hmac: randomBytes() }))).toBe(CHECK);
      expect(await sqlState(draft({ status: 'CANCELLED' }))).toBe(CHECK);
      expect(await sqlState(draft({ cancelled_at: NOW }))).toBe(CHECK);
    });

    it('T-SHP-05 (DB part): the description CHECK rejects 4 and 201 characters', async () => {
      const draft = (description: string) => rows.shipment(api, sender, { description });
      expect(await sqlState(draft('abcd'))).toBe(CHECK);
      expect(await sqlState(draft('x'.repeat(201)))).toBe(CHECK);
      await draft('abcde');
      await draft('x'.repeat(200));
    });

    it('partial indexes cover OPEN parcels by city pair, the expiry sweep and the draft-retention sweep (OP-11)', async () => {
      const { rows: defs } = await owner.query<{ name: string; def: string }>(
        `SELECT indexname AS name, indexdef AS def FROM pg_indexes
          WHERE schemaname = 'app' AND tablename = 'shp_shipment' AND indexdef LIKE '% WHERE %' ORDER BY 1`,
      );
      expect(defs.map((d) => d.name)).toEqual([
        'shp_shipment_draft_retention_idx',
        'shp_shipment_expiry_due_idx',
        'shp_shipment_open_city_pair_idx',
      ]);
      expect(defs[0]?.def).toMatch(
        /\(updated_at\) WHERE \(\(status = 'DRAFT'::text\) AND \(published_at IS NULL\)\)/,
      );
    });

    it('shp_sensitive_access: kind, field and viewer type', async () => {
      const s = await published();
      const access = (kind: string, field: string, viewer: string) =>
        insertRow(api, 'shp_sensitive_access', {
          id: randomUUID(),
          created_at: NOW,
          shipment_id: s,
          kind,
          field,
          viewer_actor_type: viewer,
          purpose: 'notification:test',
        });
      expect(await sqlState(access('PEEK', 'recipient_phone', 'SYSTEM'))).toBe(CHECK);
      expect(await sqlState(access('RECIPIENT_CONTACT_DECRYPT', 'recipient_email', 'SYSTEM'))).toBe(
        CHECK,
      );
      expect(await sqlState(access('RECIPIENT_CONTACT_DECRYPT', 'recipient_phone', 'ROBOT'))).toBe(
        CHECK,
      );
      await access('RECIPIENT_CONTACT_DECRYPT', 'recipient_phone', 'SYSTEM');
    });

    it('prc_distance_band: ordered bounds; no overlapping bands in overlapping periods; one code per period', async () => {
      const band = (
        code: string,
        min: number,
        max: number | null,
        from: string,
        to: string | null,
      ) =>
        insertRow(api, 'prc_distance_band', {
          id: randomUUID(),
          updated_at: NOW,
          code,
          min_m: min,
          max_m: max,
          effective_from: new Date(from),
          effective_to: to === null ? null : new Date(to),
        });
      expect(await sqlState(band('BX', 100, 100, '2026-01-01T00:00:00Z', null))).toBe(CHECK);
      expect(await sqlState(band('BX', -1, 100, '2026-01-01T00:00:00Z', null))).toBe(CHECK);
      const first = '2026-01-01T00:00:00Z';
      const switchAt = '2027-01-01T00:00:00Z';
      await band('B1', 0, 50_000, first, switchAt);
      await band('B2', 50_000, null, first, switchAt);
      // Overlaps an existing band in the same period.
      expect(await sqlState(band('B3', 40_000, 60_000, first, switchAt))).toBe(EXCLUSION);
      expect(await sqlState(band('B3', 100_000, null, '2026-06-01T00:00:00Z', null))).toBe(
        EXCLUSION,
      );
      // The next effective set starts where the previous one ends.
      await band('B1', 0, 80_000, switchAt, null);
      await band('B2', 80_000, null, switchAt, null);
      expect(await sqlState(band('B9', 200_000, 300_000, first, '2026-02-01T00:00:00Z'))).toBe(
        EXCLUSION,
      );
      expect(await sqlState(band('B8', 0, 10, switchAt, null))).toBe(EXCLUSION);
    });

    it('prc_price_table: size class, positive price, one price per class, band and start', async () => {
      const bandId = await insertRow(api, 'prc_distance_band', {
        id: randomUUID(),
        updated_at: NOW,
        code: 'P1',
        min_m: 0,
        max_m: 10,
        // A period no other test's band covers
        effective_from: new Date('2025-01-01T00:00:00Z'),
        effective_to: new Date('2025-06-01T00:00:00Z'),
      });
      const price = (size: string, paise: number) =>
        insertRow(api, 'prc_price_table', {
          id: randomUUID(),
          updated_at: NOW,
          size_class: size,
          band_id: bandId,
          price_paise: paise,
          effective_from: new Date('2030-01-01T00:00:00Z'),
          config_version: 'alpha-draft',
        });
      expect(await sqlState(price('XL', 10_000))).toBe(CHECK);
      expect(await sqlState(price('S', 0))).toBe(CHECK);
      await price('S', 10_000);
      expect(await sqlState(price('S', 12_000))).toBe(UNIQUE);
    });

    it('prc_quote: P = C + G + E; known source and method; positive distance; two different stops', async () => {
      const shipment = await published();
      const trip = await rows.trip(api, await rows.user(api));
      const [p1, p2] = [await rows.place(api, cityA), await rows.place(api, cityB)];
      const pickup = await rows.stop(api, trip, p1, { seq: 0 });
      const delivery = await rows.stop(api, trip, p2, { seq: 1 });
      const quote = (over: Record<string, unknown>) =>
        insertRow(api, 'prc_quote', {
          id: randomUUID(),
          created_at: NOW,
          shipment_id: shipment,
          trip_id: trip,
          pickup_stop_id: pickup,
          delivery_stop_id: delivery,
          distance_m: 120_000,
          distance_source: 'ROUTING',
          band_code: 'B2',
          price_paise: 10_000,
          commission_paise: 2000,
          gst_paise: 360,
          earning_paise: 7640,
          payment_method: 'ONLINE',
          config_version: 'PRICE_TABLE@1;CFG-DISTANCE-BANDS@1',
          valid_until: NOW,
          ...over,
        });
      expect(await sqlState(quote({ earning_paise: 7641 }))).toBe(CHECK);
      expect(await sqlState(quote({ distance_source: 'OPS_OVERRIDE' }))).toBe(CHECK);
      expect(await sqlState(quote({ payment_method: 'UPI' }))).toBe(CHECK);
      expect(await sqlState(quote({ distance_m: 0 }))).toBe(CHECK);
      expect(await sqlState(quote({ delivery_stop_id: pickup }))).toBe(CHECK);
      await quote({});
    });
  });

  describe('deleting never-published drafts (shipments spec §7, OP-11)', () => {
    it('the API and the worker may delete a draft row', async () => {
      const a = await rows.shipment(api, sender);
      const b = await rows.shipment(api, sender);
      expect(await sqlState(api.query('DELETE FROM app.shp_shipment WHERE id = $1', [a]))).toBe(
        'ok',
      );
      expect(await sqlState(worker.query('DELETE FROM app.shp_shipment WHERE id = $1', [b]))).toBe(
        'ok',
      );
    });
  });

  describe('shp_v_open_shipment (P4-02; marketplace OP-6, schema §11)', () => {
    it('OPEN parcels only, with the category name; never the recipient or the declaration', async () => {
      const open = await published({ description: 'Two books, wrapped' });
      const draft = await rows.shipment(api, sender, { origin_city_id: cityA });
      const locked = await published({ status: 'LOCKED' });
      const { rows: found, fields } = await api.query<Record<string, unknown>>(
        'SELECT * FROM app.shp_v_open_shipment WHERE shipment_id = ANY($1::uuid[])',
        [[open, draft, locked]],
      );
      expect(fields.map((f) => f.name)).toEqual([
        'shipment_id',
        'sender_id',
        'origin_city_id',
        'destination_city_id',
        'size_class',
        'weight_g',
        'category_id',
        'category_name',
        'description',
        'fragile',
        'declared_value_paise',
        'window_start',
        'window_end',
        'payment_method',
        'published_at',
        'expires_at',
      ]);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        shipment_id: open,
        sender_id: sender,
        category_name: 'Documents',
        description: 'Two books, wrapped',
      });
      // Both processes read it.
      expect((await worker.query('SELECT 1 FROM app.shp_v_open_shipment LIMIT 1')).rowCount).toBe(
        1,
      );
    });
  });

  describe('T-DB-SHP-01 (structure): recipient data and the typed name are stored only as ciphertext', () => {
    it('recipient name and phone, phone blind index, typed name and IP blind index are bytea; no plain-text copy exists', async () => {
      const { rows: cols } = await owner.query<{ table: string; column: string; type: string }>(
        `SELECT table_name AS table, column_name AS column, data_type AS type FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name ~ '^(shp|prc)_'`,
      );
      const types = new Map(cols.map((c) => [`${c.table}.${c.column}`, c.type]));
      for (const column of [
        'shp_shipment.recipient_name_enc',
        'shp_shipment.recipient_phone_enc',
        'shp_shipment.recipient_phone_hmac',
        'shp_declaration.typed_name_enc',
        'shp_declaration.ip_hmac',
      ]) {
        expect(types.get(column), column).toBe('bytea');
      }
      for (const { table, column, type } of cols) {
        if (/_(enc|hmac)$/.test(column)) expect(`${table}.${column}:${type}`).toMatch(/:bytea$/);
        expect(`${table}.${column}`).not.toMatch(
          /\.(recipient_name|recipient_phone|typed_name|ip|phone)$/,
        );
      }
    });
  });
});
