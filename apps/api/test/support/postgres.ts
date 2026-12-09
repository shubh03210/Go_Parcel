// Testcontainers Postgres for integration tests (TRD §7, TD-16). The image tag is read from the root
// docker-compose.yml, so local development and tests always run the same Supabase Postgres + PostGIS.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { parse } from 'yaml';

interface ComposeFile {
  services: { db: { image: string } };
}

const composePath = resolve(__dirname, '../../../../docker-compose.yml');

export const POSTGRES_IMAGE = (parse(readFileSync(composePath, 'utf8')) as ComposeFile).services.db
  .image;

const PASSWORD = 'test-only';

export interface TestPostgres {
  container: StartedTestContainer;
  /** Superuser connection string for the `postgres` database. */
  url: string;
}

/**
 * Starts a throwaway database. Call `container.stop()` when done (Testcontainers also reaps it).
 *
 * Not `@testcontainers/postgresql`: that module always sets POSTGRES_USER, and the Supabase image's init
 * scripts then fail ("role supabase_admin does not exist"). Only POSTGRES_PASSWORD is set here, as in
 * docker-compose.yml. The wait uses TCP: during init the image runs a temporary socket-only server, so
 * `pg_isready -h localhost` succeeds only once the final server is up.
 */
export async function startPostgres(): Promise<TestPostgres> {
  const container = await new GenericContainer(POSTGRES_IMAGE)
    .withEnvironment({ POSTGRES_PASSWORD: PASSWORD })
    .withExposedPorts(5432)
    .withWaitStrategy(
      Wait.forAll([
        Wait.forSuccessfulCommand('pg_isready -U postgres -h localhost'),
        Wait.forListeningPorts(),
      ]),
    )
    .withStartupTimeout(120_000)
    .start();
  const url = `postgresql://postgres:${PASSWORD}@${container.getHost()}:${String(container.getMappedPort(5432))}/postgres`;
  return { container, url };
}
