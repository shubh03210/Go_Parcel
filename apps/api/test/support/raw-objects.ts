// Raw-SQL registry check (architecture §11.5 check 2; platform spec §2.4). Prisma's drift diff cannot see these
// objects, so this compares prisma/raw-objects.yaml with pg_catalog in both directions.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';
import { parse } from 'yaml';

export type RawKind =
  | 'extension'
  | 'function'
  | 'partitioned_table'
  | 'partition'
  | 'partial_index'
  | 'unique_nulls_not_distinct'
  | 'check'
  | 'exclusion'
  | 'trigger'
  | 'view';

export interface RawObject {
  kind: RawKind;
  name: string;
  table?: string;
  migration: string;
}

export const REGISTRY_PATH = resolve(__dirname, '../../prisma/raw-objects.yaml');

export function readRegistry(): RawObject[] {
  return parse(readFileSync(REGISTRY_PATH, 'utf8')) as RawObject[];
}

const key = (kind: string, name: string): string => `${kind}:${name}`;

/**
 * Objects of the registry's kinds that exist in the database. Objects Postgres clones onto partitions
 * (indexes, CHECKs, triggers of a partitioned parent) are left out: the parent's object is the one registered.
 */
export async function presentRawObjects(client: pg.Client): Promise<Set<string>> {
  const { rows } = await client.query<{ kind: string; name: string }>(`
    SELECT 'extension' AS kind, extname AS name FROM pg_extension
      WHERE extname IN ('postgis', 'btree_gist', 'pgcrypto')
    UNION ALL
    SELECT 'function', p.proname FROM pg_proc p
      WHERE p.pronamespace = 'app'::regnamespace
    UNION ALL
    SELECT 'partitioned_table', c.relname FROM pg_class c
      WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'p'
    UNION ALL
    SELECT 'partition', c.relname FROM pg_class c
      WHERE c.relnamespace = 'app'::regnamespace AND c.relispartition
        AND pg_get_expr(c.relpartbound, c.oid) = 'DEFAULT'
    UNION ALL
    SELECT 'partial_index', ic.relname FROM pg_index i
      JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_class tc ON tc.oid = i.indrelid
      WHERE tc.relnamespace = 'app'::regnamespace AND NOT tc.relispartition AND i.indpred IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM pg_constraint x WHERE x.conindid = i.indexrelid AND x.contype = 'x')
    UNION ALL
    SELECT 'unique_nulls_not_distinct', ic.relname FROM pg_index i
      JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_class tc ON tc.oid = i.indrelid
      WHERE tc.relnamespace = 'app'::regnamespace AND NOT tc.relispartition AND i.indnullsnotdistinct
    UNION ALL
    SELECT 'check', con.conname FROM pg_constraint con JOIN pg_class tc ON tc.oid = con.conrelid
      WHERE tc.relnamespace = 'app'::regnamespace AND NOT tc.relispartition AND con.contype = 'c'
    UNION ALL
    SELECT 'exclusion', con.conname FROM pg_constraint con JOIN pg_class tc ON tc.oid = con.conrelid
      WHERE tc.relnamespace = 'app'::regnamespace AND NOT tc.relispartition AND con.contype = 'x'
    UNION ALL
    SELECT 'trigger', t.tgname FROM pg_trigger t JOIN pg_class tc ON tc.oid = t.tgrelid
      WHERE tc.relnamespace = 'app'::regnamespace AND NOT t.tgisinternal AND t.tgparentid = 0
    UNION ALL
    SELECT 'view', c.relname FROM pg_class c
      WHERE c.relnamespace = 'app'::regnamespace AND c.relkind IN ('v', 'm')
  `);
  return new Set(rows.map((r) => key(r.kind, r.name)));
}

/** Registered objects missing from the database, and raw objects in the database that are not registered. */
export async function checkRegistry(
  client: pg.Client,
): Promise<{ missing: string[]; unregistered: string[] }> {
  const registered = new Set(readRegistry().map((o) => key(o.kind, o.name)));
  const present = await presentRawObjects(client);
  return {
    missing: [...registered].filter((k) => !present.has(k)).sort(),
    unregistered: [...present].filter((k) => !registered.has(k)).sort(),
  };
}
