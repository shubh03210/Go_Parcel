// Shipments seeds (Plan P3-02; shipments spec §2.5, §8, OP-9, OP-10): categories with the PRD SHIP-002 prohibited
// baseline, and the alpha-draft pricing values in config.yaml. Per OP-10 the config keys are the source of the
// bands and prices; `shipments.sync-price-config` (P3-07) projects them into prc_distance_band / prc_price_table,
// so P3-02 writes no table rows.
import { SIZE_CLASSES, type ConfigValue, type StoredConfigKey } from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfigFile } from '../../scripts/config-apply.mts';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

/** PRD SHIP-002 prohibited baseline [PROPOSED; product owner and counsel]. */
const PROHIBITED = [
  'NARCOTICS',
  'WEAPONS',
  'HAZARDOUS',
  'CASH_INSTRUMENTS',
  'JEWELLERY',
  'ALCOHOL_TOBACCO',
  'PRESCRIPTION_MEDICINES',
  'LIVE_ANIMALS_PLANTS',
  'PERISHABLE_FOOD',
];

/** A value from config.yaml, validated by `config:apply`'s loader. */
const configValue = <K extends StoredConfigKey>(key: K): ConfigValue<K> => {
  const entry = loadConfigFile().get(key);
  if (entry === undefined) throw new Error(`${key} is not in config.yaml`);
  return entry.value as ConfigValue<K>;
};

const roundHalfUp = (numerator: number, denominator: number): number =>
  Math.floor((2 * numerator + denominator) / (2 * denominator));

describe('shipments seeds (P3-02)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
  });

  afterAll(async () => {
    await owner.end();
    await database.stop();
  });

  it('categories: the PRD SHIP-002 baseline is prohibited, the pilot categories are selectable, all active', async () => {
    const rows = await owner.query<{
      code: string;
      name: string;
      name_hi: string | null;
      prohibited: boolean;
      active: boolean;
    }>('SELECT code, name, name_hi, prohibited, active FROM app.shp_category ORDER BY code');
    expect(
      rows.rows
        .filter((r) => r.prohibited)
        .map((r) => r.code)
        .sort(),
    ).toEqual([...PROHIBITED].sort());
    const allowed = rows.rows.filter((r) => !r.prohibited).map((r) => r.code);
    expect(allowed).toContain('DOCUMENTS');
    expect(allowed).toContain('OTHER');
    expect(allowed.length).toBeGreaterThanOrEqual(5);
    for (const row of rows.rows) {
      expect(row.code).toMatch(/^[A-Z][A-Z0-9_]{1,39}$/);
      expect(row.name.length, row.code).toBeGreaterThan(2);
      expect(row.name_hi, row.code).toBeNull(); // never machine-translated
      expect(row.active, row.code).toBe(true);
    }
  });

  it('OP-10: no price rows are seeded; the tables are filled from config by shipments.sync-price-config', async () => {
    const counts = await owner.query<{ bands: string; prices: string }>(
      `SELECT (SELECT count(*) FROM app.prc_distance_band) AS bands,
              (SELECT count(*) FROM app.prc_price_table) AS prices`,
    );
    expect(counts.rows[0]).toEqual({ bands: '0', prices: '0' });
  });

  it('OP-9: the alpha-draft bands are contiguous from 0 km with an open last band (0–100, 100–250, 250–500, 500+ km)', () => {
    const bands = configValue('CFG-DISTANCE-BANDS');
    expect(bands.map((b) => [b.fromM / 1000, b.toM === null ? null : b.toM / 1000])).toEqual([
      [0, 100],
      [100, 250],
      [250, 500],
      [500, null],
    ]);
  });

  it('OP-9: the alpha-draft price table has one price per size class and band, rising with distance and size', () => {
    const bands = configValue('CFG-DISTANCE-BANDS').map((b) => b.code);
    const prices = configValue('PRICE_TABLE');
    const grid = SIZE_CLASSES.map((size) =>
      bands.map((band) => {
        const cells = prices.filter((p) => p.sizeClass === size && p.band === band);
        expect(cells, `${size}/${band}`).toHaveLength(1);
        return (cells[0]?.pricePaise ?? 0) / 100;
      }),
    );
    expect(prices).toHaveLength(SIZE_CLASSES.length * bands.length);
    // INR the sender pays (product owner, 14 Dec 2026).
    expect(grid).toEqual([
      [99, 149, 199, 249],
      [149, 199, 279, 349],
      [199, 279, 379, 479],
    ]);
    // L is offered only by car (CFG-MODE-SIZE-CLASSES).
    const classes = configValue('CFG-MODE-SIZE-CLASSES');
    expect(classes.CAR).toContain('L');
    expect(classes.TRAIN).not.toContain('L');
    expect(classes.BUS).not.toContain('L');
  });

  it('OP-9: every alpha-draft price leaves the traveler at least CFG-MIN-TRAVELER-EARNING (shipments §8.1, cash rounding included)', () => {
    const pct = configValue('CFG-COMMISSION-PCT');
    const gst = configValue('CFG-GST-RATE');
    const minCommission = configValue('CFG-MIN-COMMISSION');
    const minEarning = configValue('CFG-MIN-TRAVELER-EARNING');
    expect([minCommission, minEarning]).toEqual([1500, 5000]); // INR 15, INR 50
    for (const { pricePaise } of configValue('PRICE_TABLE')) {
      for (const p of [pricePaise, Math.ceil(pricePaise / 1000) * 1000]) {
        const c = Math.max(roundHalfUp(p * pct, 10_000), minCommission);
        const g = roundHalfUp(c * gst, 10_000);
        expect(p - c - g, String(p)).toBeGreaterThanOrEqual(minEarning);
      }
    }
  });

  it('OP-9 / OP-22: alpha-draft sizes and mode weight caps (millimetres, grams)', () => {
    expect(configValue('CFG-SIZE-DIMENSIONS')).toEqual({
      S: { lengthMm: 300, widthMm: 200, heightMm: 100, maxWeightG: 2000 },
      M: { lengthMm: 450, widthMm: 350, heightMm: 200, maxWeightG: 7000 },
      L: { lengthMm: 600, widthMm: 450, heightMm: 300, maxWeightG: 15_000 },
    });
    const caps = configValue('CFG-MODE-WEIGHT-CAP');
    expect(caps).toEqual({ TRAIN: 15_000, BUS: 15_000, CAR: 30_000 });
    // The largest class a mode carries fits in its trip weight cap.
    const sizes = configValue('CFG-SIZE-DIMENSIONS');
    for (const mode of ['TRAIN', 'BUS', 'CAR'] as const) {
      for (const size of configValue('CFG-MODE-SIZE-CLASSES')[mode]) {
        expect(sizes[size].maxWeightG, `${mode}/${size}`).toBeLessThanOrEqual(caps[mode]);
      }
    }
  });
});
