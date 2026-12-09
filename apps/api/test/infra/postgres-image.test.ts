// P1-03: Testcontainers runs the same Supabase Postgres image as docker-compose.yml and the Supabase
// project (Postgres 17.12, PostGIS 3.3.7; TRD TD-16, spike report P0-09a).
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POSTGRES_IMAGE, startPostgres, type TestPostgres } from '../support/postgres.js';

let db: TestPostgres | undefined;
let client: Client | undefined;

beforeAll(async () => {
  db = await startPostgres();
  client = new Client({ connectionString: db.url });
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client?.end();
  await db?.container.stop();
});

describe('Testcontainers Postgres', () => {
  it('uses the pinned Supabase image from docker-compose.yml', () => {
    expect(POSTGRES_IMAGE).toMatch(/^supabase\/postgres:17\.12\.\d+\.\d+$/);
  });

  it('runs Postgres 17.12 with PostGIS 3.3.7 available', async () => {
    if (!client) throw new Error('no database client');
    const version = await client.query<{ server_version: string }>('SHOW server_version');
    expect(version.rows[0]?.server_version).toMatch(/^17\.12\b/);

    const postgis = await client.query<{ default_version: string }>(
      "SELECT default_version FROM pg_available_extensions WHERE name = 'postgis'",
    );
    expect(postgis.rows[0]?.default_version).toBe('3.3.7');
  });
});
