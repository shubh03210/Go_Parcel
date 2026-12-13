// Direct database access for states the screens cannot create yet (restrictions are opened by later phases:
// dues P5, reliability P7, risk P8). Local stack only: the owner role of `pnpm db:setup` (DIRECT_URL in
// .env.example), overridable with E2E_DATABASE_URL.
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const URL =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://owner:owner-local-only@127.0.0.1:54322/postgres';

async function withClient<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * Restricts the user with open system rows for `reasons`, opened in the given order one minute apart (the
 * screens must not rely on that order), as the access module does it: rows plus status RESTRICTED.
 */
export async function restrict(userId: string, reasons: readonly string[]): Promise<void> {
  await withClient(async (client) => {
    await client.query('BEGIN');
    const start = Date.now() - reasons.length * 60_000;
    for (const [i, reason] of reasons.entries()) {
      await client.query(
        `INSERT INTO app.idn_restriction
           (id, updated_at, user_id, reason, opened_at, opened_by_actor_type, note)
         VALUES ($1, now(), $2, $3, $4, 'SYSTEM', 'e2e')`,
        [randomUUID(), userId, reason, new Date(start + i * 60_000).toISOString()],
      );
    }
    await client.query(
      `UPDATE app.idn_user SET status = 'RESTRICTED', updated_at = now(), version = version + 1
        WHERE id = $1`,
      [userId],
    );
    await client.query('COMMIT');
  });
}
