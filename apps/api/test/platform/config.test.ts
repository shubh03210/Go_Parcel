// Kernel config (Plan P1-11; architecture §12; platform spec §6, tests T-CFG-02 … T-CFG-04).
// `config:apply` runs as owner, as CD does; the service reads as api_rw.
import 'reflect-metadata';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { CONFIG, alphaDraftConfigKeys, pilotRequiredConfigKeys } from '@goparcel/contracts';
import type pg from 'pg';
import { parse, stringify } from 'yaml';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG_FILE, applyConfig, loadConfigFile } from '../../scripts/config-apply.mts';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import {
  Config,
  ConfigModule,
  ConfigNotSetError,
  ConfigStartupError,
} from '../../src/platform/config/index.js';
import { DbModule } from '../../src/platform/db/index.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

type ConfigFile = Record<
  string,
  { value: unknown; changedBy: string; approvedBy: string; reason: string }
>;

const dir = mkdtempSync(join(tmpdir(), 'goparcel-config-'));
let fileCount = 0;
const writeConfig = (content: ConfigFile): string => {
  const file = join(dir, `config-${String((fileCount += 1))}.yaml`);
  writeFileSync(file, stringify(content));
  return file;
};
const seed = (): ConfigFile => parse(readFileSync(CONFIG_FILE, 'utf8')) as ConfigFile;

/** Values for every key the Stage P check requires (test-only numbers, none equal to an alpha-draft value). */
const PILOT_VALUES: Record<string, unknown> = {
  'CFG-PAYOUT-RUN-SCHEDULE': { frequency: 'DAILY', timeIst: '10:00' },
  'CFG-MODE-WEIGHT-CAP': { TRAIN: 5000, BUS: 5000, CAR: 10_000 },
  'CFG-SIZE-DIMENSIONS': {
    S: { lengthMm: 300, widthMm: 200, heightMm: 100, maxWeightG: 1000 },
    M: { lengthMm: 450, widthMm: 350, heightMm: 200, maxWeightG: 5000 },
    L: { lengthMm: 600, widthMm: 400, heightMm: 400, maxWeightG: 10_000 },
  },
  'CFG-DISTANCE-BANDS': [
    { code: 'B1', fromM: 0, toM: 250_000 },
    { code: 'B2', fromM: 250_000, toM: null },
  ],
  PRICE_TABLE: [{ sizeClass: 'S', band: 'B1', pricePaise: 19_900 }],
  'CFG-MIN-COMMISSION': 2000,
  'CFG-MIN-TRAVELER-EARNING': 6000,
  'CFG-SENDER-CANCEL-FEE': 2900,
  'CFG-SENDER-LATE-REFUND-PCT': 5000,
  'CFG-TRAVELER-COMP-SHARE': 5000,
  'CFG-MISSED-HANDOVER-FEE': 4900,
  'CFG-MISSED-FEE-TRAVELER-SHARE': 5000,
  'CFG-ABANDON-DAYS': 30,
  'CFG-TRAVELER-CUSTODY-VALUE-CAP': [{ minCompletedDeliveries: 0, capPaise: 500_000 }],
  'CFG-PRIVACY-REQUEST-SLA-DAYS': 30,
};
const withPilotValues = (base: ConfigFile): ConfigFile => {
  const out = { ...base };
  for (const [key, value] of Object.entries(PILOT_VALUES)) {
    out[key] = { value, changedBy: 'engineering', approvedBy: 'product-owner', reason: 'test' };
  }
  return out;
};

describe('kernel config (P1-11)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  const now = new Date('2026-12-10T06:00:00.000Z');

  const start = async (stage: 'alpha' | 'pilot', clock = new TestClock(now)) => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ClockModule,
        DbModule.forRoot({ url: database.urls.api, poolMax: 2 }),
        ConfigModule.forRoot({ stage }),
      ],
    })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
    return { app: moduleRef, config: moduleRef.get(Config), clock };
  };

  const rows = async (table: string): Promise<Record<string, unknown>[]> =>
    (await owner.query<Record<string, unknown>>(`SELECT * FROM app.${table} ORDER BY key`)).rows;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
  });

  afterAll(async () => {
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    // Append-only tables refuse DELETE even from owner; TRUNCATE is the test reset.
    await owner.query('TRUNCATE app.plt_config_value, app.plt_config_change, app.plt_outbox');
  });

  it('the seed file parses: every PRD value, the alpha-draft values, no other TBD key, no derived key', () => {
    const entries = loadConfigFile();
    expect(entries.size).toBe(77);
    const alphaDraft = new Set<string>(alphaDraftConfigKeys());
    for (const key of pilotRequiredConfigKeys()) {
      if (key === 'CFG-TRAVELER-CLAIM-TOTAL' || alphaDraft.has(key)) continue;
      expect(entries.has(key), key).toBe(false);
    }
    expect(entries.has('CFG-TRAVELER-CLAIM-TOTAL')).toBe(true);
  });

  it('P3-02: each alpha-draft key in the seed file holds exactly its registry alpha-draft value', () => {
    const entries = loadConfigFile();
    for (const key of alphaDraftConfigKeys()) {
      const def = CONFIG[key];
      expect(entries.get(key)?.value, key).toEqual(
        'alphaDraft' in def ? def.alphaDraft : undefined,
      );
      expect(entries.get(key)?.reason, key).toMatch(/alpha-draft/i);
    }
  });

  it('T-CFG-02: config:apply writes value, version, change row and event once; a second run is a no-op', async () => {
    const first = await applyConfig(database.urls.owner, { now });
    expect(first.changed).toHaveLength(77);
    expect(first.changed.every((c) => c.version === 1)).toBe(true);
    expect(await rows('plt_config_value')).toHaveLength(77);
    const changes = await rows('plt_config_change');
    expect(changes).toHaveLength(77);
    expect(changes[0]).toMatchObject({
      old_value: null,
      changed_by: 'engineering',
      approved_by: 'product-owner',
    });
    const events = await owner.query<{ payload: { key: string; version: number } }>(
      `SELECT payload FROM app.plt_outbox WHERE event_name = 'platform.config.changed'`,
    );
    expect(events.rowCount).toBe(77);

    const second = await applyConfig(database.urls.owner, { now });
    expect(second.changed).toEqual([]);
    expect(await rows('plt_config_change')).toHaveLength(77);

    // Change one value: only that key gets version 2, a change row with the old value, and one event.
    const changed = seed();
    changed['CFG-OTP-TTL'] = {
      value: 10,
      changedBy: 'engineering',
      approvedBy: 'product-owner',
      reason: 'test',
    };
    const later = new Date(now.getTime() + 60_000);
    const third = await applyConfig(database.urls.owner, {
      file: writeConfig(changed),
      now: later,
    });
    expect(third.changed).toEqual([{ key: 'CFG-OTP-TTL', version: 2 }]);
    const history = await owner.query(
      `SELECT old_value, new_value FROM app.plt_config_change WHERE key = 'CFG-OTP-TTL' ORDER BY created_at, id`,
    );
    expect(history.rows).toEqual([
      { old_value: null, new_value: 5 },
      { old_value: 5, new_value: 10 },
    ]);
    const event = await owner.query(
      `SELECT payload FROM app.plt_outbox WHERE payload->>'key' = 'CFG-OTP-TTL' ORDER BY created_at`,
    );
    expect(event.rows.map((r: { payload: unknown }) => r.payload)).toEqual([
      { key: 'CFG-OTP-TTL', version: 1 },
      { key: 'CFG-OTP-TTL', version: 2 },
    ]);
  });

  it('T-CFG-02: object key order does not count as a change', async () => {
    await applyConfig(database.urls.owner, { now });
    const reordered = seed();
    reordered['CFG-OTP-RATE-LIMIT'] = {
      value: { windowMinutes: 60, max: 5 },
      changedBy: 'engineering',
      approvedBy: 'product-owner',
      reason: 'test',
    };
    expect(
      (await applyConfig(database.urls.owner, { file: writeConfig(reordered), now })).changed,
    ).toEqual([]);
  });

  it('T-CFG-03: changed_by = approved_by is rejected by the CHECK and by config:apply', async () => {
    await expect(
      owner.query(
        `INSERT INTO app.plt_config_change (id, created_at, key, new_value, changed_by, approved_by, reason)
         VALUES (gen_random_uuid(), $1, 'CFG-OTP-TTL', '5', 'same', 'same', 'r')`,
        [now],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const selfApproved = seed();
    selfApproved['CFG-OTP-TTL'] = { value: 5, changedBy: 'same', approvedBy: 'same', reason: 'r' };
    await expect(
      applyConfig(database.urls.owner, { file: writeConfig(selfApproved), now }),
    ).rejects.toThrow(/CFG-OTP-TTL.*different people/);
  });

  it('config:apply refuses unknown keys, derived keys and invalid values, naming keys not values, and writes nothing', async () => {
    const bad = seed();
    bad['CFG-NOT-A-KEY'] = { value: 1, changedBy: 'a', approvedBy: 'b', reason: 'r' };
    bad['CFG-MIN-PAYMENT-HOLD'] = { value: 17, changedBy: 'a', approvedBy: 'b', reason: 'r' };
    bad['CFG-COMMISSION-PCT'] = {
      value: 987_654_321,
      changedBy: 'a',
      approvedBy: 'b',
      reason: 'r',
    };
    const error: unknown = await applyConfig(database.urls.owner, {
      file: writeConfig(bad),
      now,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('CFG-NOT-A-KEY');
    expect(message).toContain('CFG-MIN-PAYMENT-HOLD');
    expect(message).toContain('CFG-COMMISSION-PCT.value');
    expect(message).not.toContain('987654321');
    expect(await rows('plt_config_value')).toEqual([]);
  });

  it('reads typed values as api_rw and snapshots them with versions', async () => {
    await applyConfig(database.urls.owner, { now });
    const { app, config } = await start('alpha');
    try {
      expect(config.isLoaded()).toBe(true);
      expect(await config.get('CFG-COMMISSION-PCT')).toBe(1500);
      expect(await config.get('CFG-OTP-RATE-LIMIT')).toEqual({ max: 5, windowMinutes: 60 });
      expect(await config.snapshot(['CFG-COMMISSION-PCT', 'CFG-GST-RATE'])).toEqual([
        { key: 'CFG-COMMISSION-PCT', version: 1, value: 1500 },
        { key: 'CFG-GST-RATE', version: 1, value: 1800 },
      ]);
      await expect(config.get('CFG-ABANDON-DAYS')).rejects.toBeInstanceOf(ConfigNotSetError);
    } finally {
      await app.close();
    }
  });

  it('the cache is at most 30 s old; the event handler reloads at once', async () => {
    await applyConfig(database.urls.owner, { now });
    const { app, config, clock } = await start('alpha');
    try {
      expect(await config.get('CFG-OTP-TTL')).toBe(5);
      const changed = seed();
      changed['CFG-OTP-TTL'] = {
        value: 7,
        changedBy: 'engineering',
        approvedBy: 'product-owner',
        reason: 't',
      };
      await applyConfig(database.urls.owner, { file: writeConfig(changed), now });

      clock.advance(29_999);
      expect(await config.get('CFG-OTP-TTL')).toBe(5);
      clock.advance(1);
      expect(await config.get('CFG-OTP-TTL')).toBe(7);

      changed['CFG-OTP-TTL'] = {
        value: 8,
        changedBy: 'engineering',
        approvedBy: 'product-owner',
        reason: 't',
      };
      await applyConfig(database.urls.owner, { file: writeConfig(changed), now });
      await config.onConfigChanged();
      expect(await config.get('CFG-OTP-TTL')).toBe(8);
    } finally {
      await app.close();
    }
  });

  it('a stored value that fails its schema is treated as unset', async () => {
    await applyConfig(database.urls.owner, { now });
    await owner.query(`UPDATE app.plt_config_value SET value = '"five"' WHERE key = 'CFG-OTP-TTL'`);
    const { app, config } = await start('alpha');
    try {
      await expect(config.get('CFG-OTP-TTL')).rejects.toBeInstanceOf(ConfigNotSetError);
    } finally {
      await app.close();
    }
  });

  it('T-CFG-04: Stage P start with a missing TBD key or an alpha-draft value fails naming the keys; alpha only warns', async () => {
    await applyConfig(database.urls.owner, { now });
    const alpha = await start('alpha');
    expect(await alpha.config.get('PRICE_TABLE')).toHaveLength(12); // alpha runs on the alpha-draft values
    await alpha.app.close();

    const error = await start('pilot').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigStartupError);
    const { missing, alphaDraft } = error as ConfigStartupError;
    expect(missing).toContain('CFG-PRIVACY-REQUEST-SLA-DAYS');
    expect(missing).not.toContain('CFG-TRAVELER-CLAIM-TOTAL');
    expect(missing).not.toContain('PRICE_TABLE');
    // Shipments OP-9 / network OP-22: the alpha-draft values are set but not accepted as final.
    expect([...alphaDraft].sort()).toEqual([...alphaDraftConfigKeys()].sort());
    expect((error as Error).message).toMatch(/alpha-draft config values: .*PRICE_TABLE/);

    // With every required key set, Stage P starts.
    await applyConfig(database.urls.owner, { file: writeConfig(withPilotValues(seed())), now });
    const pilot = await start('pilot');
    expect(await pilot.config.get('CFG-ABANDON-DAYS')).toBe(30);
    await pilot.app.close();

    // CFG-TRAVELER-CLAIM-TOTAL has a PRD value but is still required by name (architecture §12).
    await owner.query(`TRUNCATE app.plt_config_value`);
    const withoutClaimTotal = withPilotValues(seed());
    delete withoutClaimTotal['CFG-TRAVELER-CLAIM-TOTAL'];
    await applyConfig(database.urls.owner, { file: writeConfig(withoutClaimTotal), now });
    await expect(start('pilot')).rejects.toMatchObject({
      missing: ['CFG-TRAVELER-CLAIM-TOTAL'],
      alphaDraft: [],
    });

    // One key back on its alpha-draft value is enough to refuse Stage P.
    await owner.query(`TRUNCATE app.plt_config_value`);
    const oneAlpha = withPilotValues(seed());
    const seeded = seed()['CFG-MIN-COMMISSION'];
    if (seeded === undefined) throw new Error('seed has no CFG-MIN-COMMISSION');
    oneAlpha['CFG-MIN-COMMISSION'] = seeded;
    await applyConfig(database.urls.owner, { file: writeConfig(oneAlpha), now });
    await expect(start('pilot')).rejects.toMatchObject({
      missing: [],
      alphaDraft: ['CFG-MIN-COMMISSION'],
    });
  });
});
