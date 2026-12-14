// Network seeds (Plan P3-02; network spec §2.6, test T-NET-08; ROUTE-001, ROUTE-002, OP-16). The seed migration
// is generated from the reviewed CSVs in prisma/seeds/network/ by scripts/network-seed.mts; the test corridor in
// test/fixtures/network-seed/ goes through the same loader. The `GET /cities` and `GET /places` filters of
// T-NET-08 are tested with those endpoints (network spec §10.1), which a later P3 task adds.
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NETWORK_SEED_DIR,
  NetworkSeedError,
  SEED_UPDATED_BY,
  applyNetworkSeed,
  networkSeedMigration,
  readNetworkSeed,
} from '../../scripts/network-seed.mts';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

const MIGRATIONS = resolve(__dirname, '../../prisma/migrations');
const FIXTURE = resolve(__dirname, '../fixtures/network-seed');

/** A copy of the test corridor with `edit` applied to one file; returns the directory. */
function fixtureWith(file: string, edit: (text: string) => string): string {
  const dir = mkdtempSync(join(tmpdir(), 'goparcel-network-seed-'));
  cpSync(FIXTURE, dir, { recursive: true });
  writeFileSync(join(dir, file), edit(readFileSync(join(dir, file), 'utf8')));
  return dir;
}

function seedProblems(dir: string): string[] {
  try {
    readNetworkSeed(dir);
  } catch (error) {
    if (error instanceof NetworkSeedError) return [...error.problems];
    throw error;
  }
  return [];
}

describe('network seeds (P3-02)', () => {
  const seed = readNetworkSeed();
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

  it('the latest seed_network migration is exactly the generator output for the reviewed CSVs', () => {
    const latest = readdirSync(MIGRATIONS)
      .filter((name) => /^\d{14}_seed_network/.test(name))
      .sort()
      .at(-1);
    expect(latest, 'no seed_network migration').toBeDefined();
    const committed = readFileSync(join(MIGRATIONS, latest ?? '', 'migration.sql'), 'utf8');
    expect(committed).toBe(networkSeedMigration(seed));
    // The source note (ROUTE-001) is recorded in the migration header.
    expect(committed).toMatch(/MUST BE REVIEWED BY OPS BEFORE THE PILOT/);
    expect(committed).toMatch(/station-data source: TBD/);
  });

  it('T-NET-08: the seed loads every city, place and city pair of the CSVs', async () => {
    const cities = await owner.query<{ id: string; name: string; is_pilot: boolean }>(
      'SELECT id, name, is_pilot FROM app.rte_city WHERE id = ANY($1::uuid[]) ORDER BY name',
      [seed.cities.map((c) => c.id)],
    );
    expect(cities.rowCount).toBe(seed.cities.length);
    // Alpha seed corridor (product owner, 14 Dec 2026): Indore – Bhopal – Satna.
    expect(cities.rows.filter((c) => c.is_pilot).map((c) => c.name)).toEqual([
      'Bhopal',
      'Indore',
      'Satna',
    ]);
    const places = await owner.query<{ count: string }>(
      'SELECT count(*) FROM app.rte_place WHERE id = ANY($1::uuid[])',
      [seed.places.map((p) => p.id)],
    );
    expect(Number(places.rows[0]?.count)).toBe(seed.places.length);
    const pairs = await owner.query<{ distance_m: number; updated_by: string }>(
      'SELECT distance_m, updated_by FROM app.rte_city_pair_distance WHERE id = ANY($1::uuid[])',
      [seed.pairs.map((p) => p.id)],
    );
    expect(pairs.rowCount).toBe(seed.pairs.length);
    expect(pairs.rows.every((p) => p.updated_by === SEED_UPDATED_BY && p.distance_m > 0)).toBe(
      true,
    );
    // Coordinates are stored as given (WGS 84).
    const indb = await owner.query<{ lon: number; lat: number; city: string }>(
      `SELECT ST_X(p.location::geometry) AS lon, ST_Y(p.location::geometry) AS lat, c.name AS city
         FROM app.rte_place p JOIN app.rte_city c ON c.id = p.city_id
        WHERE p.type = 'STATION' AND p.code = 'INDB'`,
    );
    expect(indb.rows).toEqual([{ lon: 75.868, lat: 22.718, city: 'Indore' }]);
  });

  it('T-NET-08: every STATION has its station code, unique, as in the CSV (OP-16)', async () => {
    const stations = await owner.query<{ code: string | null; city: string }>(
      `SELECT p.code, c.name AS city FROM app.rte_place p JOIN app.rte_city c ON c.id = p.city_id
        WHERE p.type = 'STATION' ORDER BY p.code`,
    );
    expect(stations.rows.every((s) => s.code !== null && /^[A-Z]{1,5}$/.test(s.code))).toBe(true);
    const expected = seed.places
      .filter((p) => p.type === 'STATION')
      .map((p) => p.code)
      .sort();
    expect(stations.rows.map((s) => s.code)).toEqual(expected);
    expect(new Set(expected).size).toBe(expected.length);
    // The main stations of the three corridor cities are associated with their city.
    const cityOf = new Map(stations.rows.map((s) => [s.code, s.city]));
    expect(cityOf.get('INDB')).toBe('Indore');
    expect(cityOf.get('BPL')).toBe('Bhopal');
    expect(cityOf.get('RKMP')).toBe('Bhopal');
    expect(cityOf.get('STA')).toBe('Satna');
  });

  it('T-NET-08: every pilot city pair has a distance, with its SWITCH-CITY-PAIR row ON', async () => {
    const missing = await owner.query(
      `SELECT a.name, b.name
         FROM app.rte_city a JOIN app.rte_city b ON a.id < b.id
        WHERE a.is_pilot AND b.is_pilot AND a.active AND b.active
          AND NOT EXISTS (SELECT 1 FROM app.rte_city_pair_distance d
                           WHERE d.city_a_id = a.id AND d.city_b_id = b.id)`,
    );
    expect(missing.rows).toEqual([]);
    const pilotPairs = await owner.query<{ count: string }>(
      `SELECT count(*) FROM app.rte_city a JOIN app.rte_city b ON a.id < b.id
        WHERE a.is_pilot AND b.is_pilot`,
    );
    expect(Number(pilotPairs.rows[0]?.count)).toBe(3);
    const switches = await owner.query<{ state: string }>(
      `SELECT s.state FROM app.plt_switch s
         JOIN app.rte_city_pair_distance d ON d.id = s.scope_id
        WHERE s.key = 'SWITCH-CITY-PAIR'`,
    );
    expect(switches.rows.map((s) => s.state)).toEqual(seed.pairs.map(() => 'ON'));
  });

  it('T-NET-08 / ROUTE-002: each pilot city has public meeting points and a bus stand; no Hindi name is machine-made', async () => {
    const perCity = await owner.query<{ name: string; meeting: string; bus: string }>(
      `SELECT c.name,
              count(*) FILTER (WHERE p.type = 'MEETING_POINT' AND p.is_public AND p.active) AS meeting,
              count(*) FILTER (WHERE p.type = 'BUS_STAND' AND p.active) AS bus
         FROM app.rte_city c JOIN app.rte_place p ON p.city_id = c.id
        WHERE c.is_pilot GROUP BY c.name ORDER BY c.name`,
    );
    expect(perCity.rows.map((r) => r.name)).toEqual(['Bhopal', 'Indore', 'Satna']);
    for (const row of perCity.rows) {
      expect(Number(row.meeting), row.name).toBeGreaterThan(0);
      expect(Number(row.bus), row.name).toBeGreaterThan(0);
    }
    // Hindi names come only from a native speaker (never machine-translated): empty in this seed.
    const hindi = await owner.query(
      `SELECT 1 FROM app.rte_city WHERE name_hi IS NOT NULL
       UNION ALL SELECT 1 FROM app.rte_place WHERE name_hi IS NOT NULL`,
    );
    expect(hindi.rowCount).toBe(0);
  });

  it('T-NET-08: the test corridor loads with the same loader; a re-run changes nothing; a CSV change updates in place', async () => {
    const corridor = readNetworkSeed(FIXTURE);
    await applyNetworkSeed(owner, corridor);
    const state = async () =>
      (
        await owner.query<{ id: string; version: number; distance_m: number }>(
          'SELECT id, version, distance_m FROM app.rte_city_pair_distance WHERE id = $1',
          [corridor.pairs[0]?.id],
        )
      ).rows;
    expect(await state()).toEqual([{ id: corridor.pairs[0]?.id, version: 0, distance_m: 120_000 }]);
    const places = await owner.query<{
      code: string | null;
      is_public: boolean;
      address: string | null;
    }>(
      'SELECT code, is_public, address FROM app.rte_place WHERE id = ANY($1::uuid[]) ORDER BY name',
      [corridor.places.map((p) => p.id)],
    );
    expect(places.rowCount).toBe(7);
    expect(places.rows.find((p) => p.address !== null)?.address).toBe('Station Road, Alphapur');
    expect(places.rows.filter((p) => !p.is_public)).toHaveLength(1);

    await applyNetworkSeed(owner, corridor);
    expect(await state()).toEqual([{ id: corridor.pairs[0]?.id, version: 0, distance_m: 120_000 }]);

    const changed = readNetworkSeed(
      fixtureWith('city_pairs.csv', (t) =>
        t.replace('alphapur,betanagar,120', 'betanagar,alphapur,130'),
      ),
    );
    await applyNetworkSeed(owner, changed);
    expect(await state()).toEqual([{ id: corridor.pairs[0]?.id, version: 1, distance_m: 130_000 }]);
    const switchRows = await owner.query(
      `SELECT 1 FROM app.plt_switch WHERE key = 'SWITCH-CITY-PAIR' AND scope_id = $1`,
      [corridor.pairs[0]?.id],
    );
    expect(switchRows.rowCount).toBe(1);
  });

  it('the loader refuses bad CSVs, naming the file, line and field', () => {
    expect(seedProblems(FIXTURE)).toEqual([]);
    expect(seedProblems(NETWORK_SEED_DIR)).toEqual([]);

    const cases: [string, (t: string) => string, RegExp][] = [
      [
        'places.csv',
        (t) => t.replace('Alphapur Junction,,TQAP', 'Alphapur Junction,,'),
        /places\.csv:3: code: a STATION needs its station code/,
      ],
      ['places.csv', (t) => t.replace(',TQGG,', ',TQAP,'), /places\.csv:4: duplicate STATION code/],
      ['places.csv', (t) => t.replace(',TQGG,', ',tqgg,'), /places\.csv:4: code:/],
      [
        'places.csv',
        (t) => t.replace('t-gammaganj,gammaganj', 't-gammaganj,nowhere'),
        /places\.csv:4: city nowhere/,
      ],
      [
        'places.csv',
        (t) =>
          t.replace(
            'MEETING_POINT,Betanagar station entrance,,,21.501,79.802,,true',
            'MEETING_POINT,Betanagar station entrance,,,21.501,79.802,,false',
          ),
        /pilot city betanagar has no public meeting point/,
      ],
      ['places.csv', (t) => t.replace('21.301,79.401', '79.401,21.301'), /places\.csv:4: lat:/],
      [
        'places.csv',
        (t) => t.replace(',STATION,Gammaganj,', ',DEPOT,Gammaganj,'),
        /places\.csv:4: type:/,
      ],
      [
        'cities.csv',
        (t) =>
          t.replace(
            'gammaganj,Gammaganj,,Test State,21.300,79.400,false',
            'gammaganj,Gammaganj,,Test State,21.300,79.400,true',
          ),
        /pilot pair alphapur\|gammaganj has no distance/,
      ],
      ['cities.csv', (t) => t.replace('key,name,', 'id,name,'), /cities\.csv:2: header must be/],
      ['city_pairs.csv', (t) => `${t}betanagar,alphapur,99\n`, /city_pairs\.csv:4: duplicate pair/],
      [
        'city_pairs.csv',
        (t) => `${t}alphapur,alphapur,10\n`,
        /city_pairs\.csv:4: a pair needs two different cities/,
      ],
      ['city_pairs.csv', (t) => t.replace(',120', ',0'), /city_pairs\.csv:3: distance_km:/],
    ];
    for (const [file, edit, expected] of cases) {
      const problems = seedProblems(fixtureWith(file, edit));
      expect(problems.join('\n'), String(expected)).toMatch(expected);
    }
  });
});
