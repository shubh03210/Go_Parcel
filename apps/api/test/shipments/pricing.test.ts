// Pricing against a migrated database with the alpha seeds and config (Plan P3-07; shipments spec §8.2 … §8.5,
// §12; OP-10, OP-12): T-PRC-03 quotes from the trip's route distance, T-PRC-04 estimate ≠ quote, the integration
// parts of T-PRC-07 and T-PRC-08, and T-PRC-09 the projection of the pricing config into the price tables
// (`shipments.sync-price-config`), including the one-time projection on first deploy. The contracts and the handler
// run in the worker's modules (worker_rw) on a test clock; trips and parcels are inserted as rows (owner).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { applyConfig, loadConfigFile } from '../../scripts/config-apply.mts';
import { ShipmentPricing } from '../../src/modules/shipments/contracts/index.js';
import { ShipmentEstimates } from '../../src/modules/shipments/pricing/application/estimate.js';
import { PriceConfigSync } from '../../src/modules/shipments/pricing/application/price-config-sync.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed } from '../support/messaging-app';
import { rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const INDORE = '9d558757-6ccc-5e45-9ff0-4a4c0db1cf50';
const BHOPAL = '3b882e15-e6d5-5361-8aa3-89176b457716';
const SATNA = '03ccc047-fa70-5878-8dac-28beb1bbc279';
const MINUTE = 60_000;
const MIGRATION = resolve(
  __dirname,
  '../../prisma/migrations/20261228120000_price_config_projection/migration.sql',
);
const RULES_V1 =
  'CFG-COMMISSION-PCT@1;CFG-MIN-COMMISSION@1;CFG-GST-RATE@1;CFG-MIN-TRAVELER-EARNING@1';

describe('pricing (P3-07)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let worker: TestWorker;
  let pricing: ShipmentPricing;
  let sync: PriceConfigSync;
  const clock = new TestClock('2026-12-28T06:00:00Z');
  const logs = captureLogs();
  const metrics: string[] = [];
  let senderId: string;
  let travelerId: string;
  const places = new Map<string, string>();

  const codeOf = async (work: Promise<unknown>): Promise<[string, unknown]> => {
    try {
      await work;
    } catch (error) {
      if (error instanceof DomainError) return [error.code, error.extra];
      throw error;
    }
    return ['ok', undefined];
  };
  const quoteCount = async (): Promise<number> =>
    Number(
      (await owner.query<{ n: string }>('SELECT count(*) AS n FROM app.prc_quote')).rows[0]?.n,
    );
  const openSet = async () =>
    (
      await owner.query<{
        code: string;
        size_class: string;
        price_paise: number;
        config_version: string;
      }>(
        `SELECT b.code, p.size_class, p.price_paise, p.config_version
           FROM app.prc_price_table p JOIN app.prc_distance_band b ON b.id = p.band_id
          WHERE p.effective_to IS NULL ORDER BY p.size_class, b.min_m`,
      )
    ).rows;
  /** A parcel row (size S unless given) with the origin and destination. */
  const parcel = (over: Record<string, unknown> = {}) =>
    rows.shipment(owner, senderId, {
      origin_city_id: INDORE,
      destination_city_id: BHOPAL,
      size_class: 'S',
      ...over,
    });
  /** A BUS trip with stops [city, cumulative metres, source] at seq 0, 1, …; returns the trip and stop ids. */
  const trip = async (
    stops: readonly [string, number | null, string | null][],
  ): Promise<{ id: string; stops: string[] }> => {
    const id = await rows.trip(owner, travelerId);
    const ids: string[] = [];
    for (const [i, [city, cum, source]] of stops.entries()) {
      const place = await rows.place(owner, city, { name: `Stand ${String(places.size)}` });
      places.set(place, city);
      ids.push(
        await rows.stop(owner, id, place, { seq: i, cum_distance_m: cum, distance_source: source }),
      );
    }
    return { id, stops: ids };
  };
  /** Runs config:apply with config.yaml changed by `edit` (a reviewed change of the source keys, ADMIN-007). */
  const applyEdited = async (edit: (file: Record<string, { value: unknown }>) => void) => {
    const file = Object.fromEntries(
      [...loadConfigFile()].map(([key, entry]) => [key, { ...entry }]),
    ) as Record<string, { value: unknown }>;
    edit(file);
    const dir = mkdtempSync(join(tmpdir(), 'goparcel-config-'));
    try {
      const path = join(dir, 'config.yaml');
      writeFileSync(path, stringify(file));
      return await applyConfig(database.urls.owner, { file: path, now: clock.now() });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs,
      metricLines: metrics,
    });
    pricing = worker.app.get(ShipmentPricing);
    sync = worker.app.get(PriceConfigSync);
    senderId = await rows.user(owner);
    travelerId = await rows.user(owner);
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await owner.end();
    await database.stop();
  });

  // Runs first: the tables start empty.
  it('T-PRC-09: first deploy — before any projection quotes are NOT_PRICED; the migration emits the config events once and the handler fills the empty tables; replays change nothing', async () => {
    const shipment = await parcel();
    const t = await trip([
      [INDORE, 0, 'SCHEDULE'],
      [BHOPAL, 190_000, 'ROUTING'],
    ]);
    const input = {
      shipmentId: shipment,
      tripId: t.id,
      pickupStopId: t.stops[0] ?? '',
      deliveryStopId: t.stops[1] ?? '',
      paymentMethod: 'ONLINE',
    } as const;
    expect(await codeOf(pricing.createQuote(input))).toEqual([
      'QUOTE_UNAVAILABLE',
      { reason: 'NOT_PRICED' },
    ]);
    expect(await quoteCount()).toBe(0);

    // The config events of the deploy that stored the values were handled before this handler existed.
    await owner.query(`UPDATE app.plt_outbox SET relayed_at = $1 WHERE relayed_at IS NULL`, [
      clock.now(),
    ]);
    const sql = readFileSync(MIGRATION, 'utf8');
    await owner.query(sql);
    const emitted = await owner.query<{ payload: { key: string; version: number } }>(
      `SELECT payload FROM app.plt_outbox WHERE relayed_at IS NULL ORDER BY payload->>'key'`,
    );
    expect(emitted.rows.map((r) => r.payload)).toEqual([
      { key: 'CFG-DISTANCE-BANDS', version: 1 },
      { key: 'PRICE_TABLE', version: 1 },
    ]);
    // Two events, one projection: the second run finds the set already open.
    expect(await worker.drain(['shipments'])).toBe(2);
    const set = await openSet();
    expect(set).toHaveLength(12);
    expect(new Set(set.map((r) => r.config_version))).toEqual(
      new Set(['PRICE_TABLE@1;CFG-DISTANCE-BANDS@1']),
    );
    expect(set.filter((r) => r.size_class === 'S').map((r) => [r.code, r.price_paise])).toEqual([
      ['D0_100', 9_900],
      ['D100_250', 14_900],
      ['D250_500', 19_900],
      ['D500_PLUS', 24_900],
    ]);
    const bands = await owner.query<{ code: string; min_m: number; max_m: number | null }>(
      `SELECT code, min_m, max_m FROM app.prc_distance_band WHERE effective_to IS NULL ORDER BY min_m`,
    );
    expect(bands.rows).toEqual([
      { code: 'D0_100', min_m: 0, max_m: 100_000 },
      { code: 'D100_250', min_m: 100_000, max_m: 250_000 },
      { code: 'D250_500', min_m: 250_000, max_m: 500_000 },
      { code: 'D500_PLUS', min_m: 500_000, max_m: null },
    ]);

    // The migration again (a replay) emits nothing once the table has rows; a direct run changes nothing.
    await owner.query(sql);
    expect(
      (await owner.query('SELECT 1 FROM app.plt_outbox WHERE relayed_at IS NULL')).rowCount,
    ).toBe(0);
    expect(await sync.sync()).toBe('UNCHANGED');
    expect(await openSet()).toEqual(set);
    // An unrelated key's event does not run the projection.
    await sync.onConfigChanged({ key: 'CFG-QUOTE-TTL', version: 1 });
    expect(await openSet()).toEqual(set);

    // Now priced.
    clock.advance(MINUTE);
    const quote = await pricing.createQuote(input);
    expect(quote).toMatchObject({ band: 'D100_250', pricePaise: 14_900 });
  });

  it('T-PRC-03: createQuote — distance = delivery − pickup cumulative distance; fallback source when either stop has it; same parcel on two trips → two prices; the record has inputs, amounts, config_version and valid_until = now + CFG-QUOTE-TTL', async () => {
    const shipment = await parcel();
    const t = await trip([
      [INDORE, 0, 'SCHEDULE'],
      [BHOPAL, 120_000, 'ROUTING'],
      [SATNA, 420_000, 'CITY_PAIR_FALLBACK'],
    ]);
    const [s0, s1, s2] = t.stops as [string, string, string];
    const base = { shipmentId: shipment, tripId: t.id, paymentMethod: 'ONLINE' } as const;
    clock.advance(MINUTE);
    const now = clock.now();
    const q01 = await pricing.createQuote({ ...base, pickupStopId: s0, deliveryStopId: s1 });
    expect(q01).toMatchObject({
      shipmentId: shipment,
      tripId: t.id,
      pickupStopId: s0,
      deliveryStopId: s1,
      distanceM: 120_000,
      distanceSource: 'ROUTING',
      band: 'D100_250',
      pricePaise: 14_900,
      commissionPaise: 2_235,
      gstPaise: 402,
      earningPaise: 12_263,
      paymentMethod: 'ONLINE',
      configVersion: `PRICE_TABLE@1;CFG-DISTANCE-BANDS@1;${RULES_V1}`,
    });
    expect(q01.validUntil.getTime()).toBe(now.getTime() + 30 * MINUTE);
    const [stored] = (
      await owner.query<{ price_paise: number; config_version: string; valid_until: Date }>(
        'SELECT price_paise, config_version, valid_until FROM app.prc_quote WHERE id = $1',
        [q01.id],
      )
    ).rows;
    expect(stored).toEqual({
      price_paise: 14_900,
      config_version: q01.configVersion,
      valid_until: q01.validUntil,
    });
    expect(await pricing.getQuote(q01.id)).toEqual(q01);

    // The delivery stop's fallback marks the pair (OP-12); 300 km → D250_500.
    const q12 = await pricing.createQuote({ ...base, pickupStopId: s1, deliveryStopId: s2 });
    expect(q12).toMatchObject({
      distanceM: 300_000,
      distanceSource: 'CITY_PAIR_FALLBACK',
      band: 'D250_500',
    });
    // Cash on a second method: rounded up to ₹10.
    const cod = await pricing.createQuote({
      ...base,
      pickupStopId: s0,
      deliveryStopId: s1,
      paymentMethod: 'COD',
    });
    expect(cod).toMatchObject({ pricePaise: 15_000, paymentMethod: 'COD' });
    // The pickup stop's fallback also marks the pair.
    const t2 = await trip([
      [INDORE, 0, 'CITY_PAIR_FALLBACK'],
      [BHOPAL, 600_000, 'ROUTING'],
    ]);
    const other = await pricing.createQuote({
      ...base,
      tripId: t2.id,
      pickupStopId: t2.stops[0] ?? '',
      deliveryStopId: t2.stops[1] ?? '',
    });
    expect(other).toMatchObject({
      distanceSource: 'CITY_PAIR_FALLBACK',
      band: 'D500_PLUS',
      pricePaise: 24_900,
    });
    // Same parcel, two trips → two prices.
    expect(other.pricePaise).not.toBe(q01.pricePaise);
    expect(metricsNamed(metrics, 'pricing.quote_created_total').map((m) => m['source'])).toEqual(
      expect.arrayContaining(['ROUTING', 'CITY_PAIR_FALLBACK']),
    );

    // Refused inputs: no row.
    const before = await quoteCount();
    const t3 = await trip([
      [INDORE, null, null],
      [SATNA, 400_000, 'ROUTING'],
    ]);
    const cases: [Record<string, string>, string][] = [
      [{ pickupStopId: s1, deliveryStopId: s0 }, 'deliveryStopId'],
      [{ pickupStopId: s0, deliveryStopId: t2.stops[1] ?? '' }, 'deliveryStopId'],
      [{ pickupStopId: t2.stops[0] ?? '', deliveryStopId: s1 }, 'pickupStopId'],
      [
        { tripId: t3.id, pickupStopId: t3.stops[0] ?? '', deliveryStopId: t3.stops[1] ?? '' },
        'pickupStopId',
      ],
    ];
    for (const [over, path] of cases) {
      const [code, extra] = await codeOf(
        pricing.createQuote({ ...base, pickupStopId: s0, deliveryStopId: s1, ...over }),
      );
      expect(code, JSON.stringify(over)).toBe('VALIDATION_FAILED');
      expect((extra as { errors: { path: string }[] }).errors[0]?.path).toBe(path);
    }
    expect(
      (
        await codeOf(
          pricing.createQuote({
            ...base,
            tripId: randomUUID(),
            pickupStopId: s0,
            deliveryStopId: s1,
          }),
        )
      )[0],
    ).toBe('NOT_FOUND');
    expect(
      (
        await codeOf(
          pricing.createQuote({
            ...base,
            shipmentId: randomUUID(),
            pickupStopId: s0,
            deliveryStopId: s1,
          }),
        )
      )[0],
    ).toBe('NOT_FOUND');
    const sizeless = await parcel({ size_class: null });
    expect(
      (
        await codeOf(
          pricing.createQuote({
            ...base,
            shipmentId: sizeless,
            pickupStopId: s0,
            deliveryStopId: s1,
          }),
        )
      )[0],
    ).toBe('VALIDATION_FAILED');
    expect(await quoteCount()).toBe(before);
    expect((await codeOf(pricing.getQuote(randomUUID())))[0]).toBe('NOT_FOUND');
  });

  it('T-PRC-04: the estimate (city-pair distance) is never the quote (route distance): a route longer than the pair prices differently, and the estimate writes nothing', async () => {
    const pair = (
      await owner.query<{ distance_m: number }>(
        `SELECT distance_m FROM app.rte_city_pair_distance
          WHERE (city_a_id, city_b_id) IN (($1::uuid, $2::uuid), ($2::uuid, $1::uuid))`,
        [INDORE, BHOPAL],
      )
    ).rows[0]?.distance_m;
    expect(pair).toBeGreaterThanOrEqual(100_000);
    expect(pair).toBeLessThan(250_000);
    const shipment = await parcel();
    const before = await quoteCount();
    const estimate = await worker.app.get(ShipmentEstimates).estimate(senderId, shipment);
    expect(estimate).toEqual({
      available: true,
      estimatePaise: 14_900,
      distanceM: pair,
      band: 'D100_250',
    });
    expect(await quoteCount()).toBe(before);

    const t = await trip([
      [INDORE, 0, 'SCHEDULE'],
      [BHOPAL, 260_000, 'ROUTING'],
    ]);
    const quote = await pricing.createQuote({
      shipmentId: shipment,
      tripId: t.id,
      pickupStopId: t.stops[0] ?? '',
      deliveryStopId: t.stops[1] ?? '',
      paymentMethod: 'ONLINE',
    });
    expect(quote).toMatchObject({ distanceM: 260_000, band: 'D250_500', pricePaise: 19_900 });
    expect(quote.pricePaise).not.toBe(estimate.estimatePaise);
    // priceForMatch: the same calculation, nothing written.
    const legs = await pricing.priceForMatch([
      { sizeClass: 'S', distanceM: 260_000, paymentMethod: 'ONLINE' },
      { sizeClass: 'L', distanceM: 50_000, paymentMethod: 'CASH_PICKUP' },
    ]);
    expect(legs).toEqual([
      expect.objectContaining({
        available: true,
        pricePaise: 19_900,
        earningPaise: quote.earningPaise,
      }),
      expect.objectContaining({ available: true, band: 'D0_100', pricePaise: 20_000 }),
    ]);
    expect(await quoteCount()).toBe(before + 1);
  });

  it('T-PRC-07: an earning below CFG-MIN-TRAVELER-EARNING → createQuote QUOTE_UNAVAILABLE (BELOW_MIN_EARNING), no row', async () => {
    const shipment = await parcel();
    const t = await trip([
      [INDORE, 0, 'SCHEDULE'],
      [BHOPAL, 50_000, 'ROUTING'],
    ]);
    const input = {
      shipmentId: shipment,
      tripId: t.id,
      pickupStopId: t.stops[0] ?? '',
      deliveryStopId: t.stops[1] ?? '',
      paymentMethod: 'ONLINE',
    } as const;
    const config = worker.app.get(Config);
    await owner.query(
      `UPDATE app.plt_config_value SET value = '9000'::jsonb WHERE key = 'CFG-MIN-TRAVELER-EARNING'`,
    );
    await config.reload();
    try {
      const before = await quoteCount();
      // S, 50 km: ₹99 − ₹15 − ₹2.70 = ₹81.30 < ₹90.
      expect(await codeOf(pricing.createQuote(input))).toEqual([
        'QUOTE_UNAVAILABLE',
        { reason: 'BELOW_MIN_EARNING' },
      ]);
      expect(await quoteCount()).toBe(before);
      expect(metricsNamed(metrics, 'pricing.unpriced_total').map((m) => m['reason'])).toContain(
        'BELOW_MIN_EARNING',
      );
      expect(
        (
          await pricing.priceForMatch([
            { sizeClass: 'S', distanceM: 50_000, paymentMethod: 'ONLINE' },
          ])
        )[0],
      ).toEqual({
        available: false,
        reason: 'BELOW_MIN_EARNING',
      });
    } finally {
      await owner.query(
        `UPDATE app.plt_config_value SET value = '5000'::jsonb WHERE key = 'CFG-MIN-TRAVELER-EARNING'`,
      );
      await config.reload();
    }
    expect((await pricing.createQuote(input)).earningPaise).toBe(8_130);
  });

  it('T-PRC-09 / T-PRC-08: a PRICE_TABLE change → a new effective set, the old one closed; existing quotes keep their amounts and config_version; isUsable ends at valid_until', async () => {
    const shipment = await parcel();
    const t = await trip([
      [INDORE, 0, 'SCHEDULE'],
      [BHOPAL, 190_000, 'ROUTING'],
    ]);
    const input = {
      shipmentId: shipment,
      tripId: t.id,
      pickupStopId: t.stops[0] ?? '',
      deliveryStopId: t.stops[1] ?? '',
      paymentMethod: 'ONLINE',
    } as const;
    clock.advance(MINUTE);
    const old = await pricing.createQuote(input);
    expect(old.pricePaise).toBe(14_900);
    const quoteRow = async (id: string): Promise<unknown> =>
      (
        await owner.query<Record<string, unknown>>('SELECT * FROM app.prc_quote WHERE id = $1', [
          id,
        ])
      ).rows[0];
    const oldRow = await quoteRow(old.id);

    clock.advance(MINUTE);
    const changedAt = clock.now();
    const result = await applyEdited((file) => {
      const table = file['PRICE_TABLE']?.value as {
        sizeClass: string;
        band: string;
        pricePaise: number;
      }[];
      for (const entry of table) if (entry.sizeClass === 'S') entry.pricePaise += 1_000;
    });
    expect(result.changed).toEqual([{ key: 'PRICE_TABLE', version: 2 }]);
    clock.advance(1);
    const projectedAt = clock.now();
    expect(await worker.drain(['shipments'])).toBe(1);
    expect(changedAt.getTime()).toBeLessThan(projectedAt.getTime());

    const set = await openSet();
    expect(new Set(set.map((r) => r.config_version))).toEqual(
      new Set(['PRICE_TABLE@2;CFG-DISTANCE-BANDS@1']),
    );
    expect(set.find((r) => r.size_class === 'S' && r.code === 'D100_250')?.price_paise).toBe(
      15_900,
    );
    expect(set.find((r) => r.size_class === 'M' && r.code === 'D100_250')?.price_paise).toBe(
      19_900,
    );
    // The previous set is closed at the projection time; bands get a new set too.
    const closed = await owner.query<{ n: string; config_version: string }>(
      `SELECT count(*) AS n, config_version FROM app.prc_price_table WHERE effective_to = $1 GROUP BY config_version`,
      [projectedAt],
    );
    expect(closed.rows).toEqual([
      { n: '12', config_version: 'PRICE_TABLE@1;CFG-DISTANCE-BANDS@1' },
    ]);
    const bandSets = await owner.query<{ open: string; closed: string }>(
      `SELECT count(*) FILTER (WHERE effective_to IS NULL) AS open,
              count(*) FILTER (WHERE effective_to = $1) AS closed FROM app.prc_distance_band`,
      [projectedAt],
    );
    expect(bandSets.rows[0]).toEqual({ open: '4', closed: '4' });

    // The existing quote is untouched (append-only); a new one uses the new set.
    expect(await quoteRow(old.id)).toEqual(oldRow);
    expect(await pricing.getQuote(old.id)).toEqual(old);
    const fresh = await pricing.createQuote(input);
    expect(fresh).toMatchObject({
      pricePaise: 15_900,
      configVersion: `PRICE_TABLE@2;CFG-DISTANCE-BANDS@1;${RULES_V1}`,
    });
    // PRICE-003: the TTL limits only creating a request or offer.
    expect(pricing.isUsable(old, new Date(old.validUntil.getTime() - 1))).toBe(true);
    expect(pricing.isUsable(old, old.validUntil)).toBe(false);
  });

  it('T-PRC-09: concurrent runs project once; an inconsistent pair of keys is not projected and the open set stays', async () => {
    const set = await openSet();
    // Bands change: both keys' runs race; one projects, the other finds the set open.
    clock.advance(MINUTE);
    await owner.query(
      `UPDATE app.plt_config_value SET value = $1::jsonb, version = version + 1 WHERE key = 'CFG-DISTANCE-BANDS'`,
      [
        JSON.stringify([
          { code: 'D0_100', fromM: 0, toM: 120_000 },
          { code: 'D100_250', fromM: 120_000, toM: 250_000 },
          { code: 'D250_500', fromM: 250_000, toM: 500_000 },
          { code: 'D500_PLUS', fromM: 500_000, toM: null },
        ]),
      ],
    );
    const outcomes = await Promise.all([sync.sync(), sync.sync()]);
    expect(outcomes.sort()).toEqual(['PROJECTED', 'UNCHANGED']);
    const next = await openSet();
    expect(new Set(next.map((r) => r.config_version))).toEqual(
      new Set(['PRICE_TABLE@2;CFG-DISTANCE-BANDS@2']),
    );
    expect(next.map((r) => r.price_paise)).toEqual(set.map((r) => r.price_paise));
    const shipment = await parcel();
    const t = await trip([
      [INDORE, 0, 'SCHEDULE'],
      [BHOPAL, 110_000, 'ROUTING'],
    ]);
    // 110 km is now in the first band.
    expect(
      await pricing.createQuote({
        shipmentId: shipment,
        tripId: t.id,
        pickupStopId: t.stops[0] ?? '',
        deliveryStopId: t.stops[1] ?? '',
        paymentMethod: 'ONLINE',
      }),
    ).toMatchObject({ band: 'D0_100', pricePaise: 10_900 });

    // A price for a band the bands key does not have: refused before anything is written.
    clock.advance(MINUTE);
    await owner.query(
      `UPDATE app.plt_config_value
          SET value = value || '[{"sizeClass":"S","band":"D9_UNKNOWN","pricePaise":4242}]'::jsonb,
              version = version + 1
        WHERE key = 'PRICE_TABLE'`,
    );
    logs.clear();
    expect(await sync.sync()).toBe('INVALID');
    expect(await openSet()).toEqual(next);
    expect(logs.text()).toContain('D9_UNKNOWN');
    expect(logs.text()).not.toContain('4242');
  });
});
