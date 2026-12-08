// Architecture §14.1 item 3(e) / §11.5: drift check together with the raw-SQL registry (Plan P0-06, P1-05).
//
// Spike finding (Prisma 7.10.1): `migrate diff --from-config-datasource --to-schema` does NOT see partial
// indexes or CHECK constraints at all — not when they exist, not when they are dropped, not when someone
// adds one by hand. It does see columns and plain indexes. So the CI check has two halves:
//   1. Prisma drift diff must be empty (catches modelled objects: tables, columns, plain indexes, FKs);
//   2. every object in raw-objects.yaml must exist in pg_catalog (catches raw objects Prisma cannot see).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_URL } from './helpers.js';

type RawObject = { name: string; kind: 'index' | 'check'; table: string };

function driftStatements(): string[] {
  const out = execFileSync(
    process.execPath,
    ['node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--script'],
    { env: { ...process.env, SPIKE_OWNER_URL: OWNER_URL }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return out.split(/;\s*\n/).map((s) => s.replace(/--.*$/gm, '').trim()).filter((s) => s.length > 0);
}

function registry(): RawObject[] {
  const text = readFileSync('raw-objects.yaml', 'utf8');
  return text.split(/^- /m).slice(1).map((block) => {
    const field = (k: string) => block.match(new RegExp(`(?:^|\\n)\\s*${k}:\\s*(\\S+)`))?.[1]!;
    return { name: field('name'), kind: field('kind') as RawObject['kind'], table: field('table') };
  });
}

async function missingRawObjects(c: pg.Client): Promise<string[]> {
  const missing: string[] = [];
  for (const o of registry()) {
    const sql = o.kind === 'index'
      ? `SELECT 1 FROM pg_indexes WHERE schemaname || '.' || tablename = $1 AND indexname = $2`
      : `SELECT 1 FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2 AND contype = 'c'`;
    const r = await c.query(sql, [o.table, o.name]);
    if (r.rowCount === 0) missing.push(o.name);
  }
  return missing;
}

describe('(e) drift check with the raw-SQL registry', () => {
  const c = new pg.Client({ connectionString: OWNER_URL });
  beforeAll(async () => { await c.connect(); });
  afterAll(async () => { await c.end(); });

  it('a migrated database has no Prisma drift and every registered raw object exists', async () => {
    expect(registry().length).toBe(2);
    expect(driftStatements()).toEqual([]);
    expect(await missingRawObjects(c)).toEqual([]);
  });

  it('a manual column change is reported by the Prisma drift diff', async () => {
    await c.query('ALTER TABLE app.spk_trip ADD COLUMN manual_x int');
    try {
      expect(driftStatements().join('\n')).toMatch(/DROP COLUMN "manual_x"/);
    } finally {
      await c.query('ALTER TABLE app.spk_trip DROP COLUMN manual_x');
    }
  });

  it('a dropped raw object is invisible to Prisma but caught by the registry check', async () => {
    await c.query('ALTER TABLE app.spk_trip DROP CONSTRAINT spk_trip_reserved_within_capacity_chk');
    await c.query('DROP INDEX app.spk_due_item_open_due_idx');
    try {
      expect(driftStatements()).toEqual([]); // Prisma is blind to both
      expect((await missingRawObjects(c)).sort()).toEqual(['spk_due_item_open_due_idx', 'spk_trip_reserved_within_capacity_chk']);
    } finally {
      await c.query(`CREATE INDEX "spk_due_item_open_due_idx" ON "app"."spk_due_item" ("due_at") WHERE "status" = 'OPEN'`);
      await c.query(`ALTER TABLE "app"."spk_trip" ADD CONSTRAINT "spk_trip_reserved_within_capacity_chk" CHECK ("reserved" >= 0 AND "reserved" <= "capacity")`);
    }
  });
});
