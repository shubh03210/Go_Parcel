// Finds the Postgres SQLSTATE behind an error. Prisma 7 with the pg adapter throws
// PrismaClientKnownRequestError (code P2010 etc.) and keeps the original SQLSTATE at
// `meta.driverAdapterError.cause.originalCode`; plain `pg` errors carry it as `code`. A Prisma error's own
// `code` (Pxxxx) is never a SQLSTATE, even though both are five characters (Postgres has P0001 too).

const SQLSTATE = /^[0-9A-Z]{5}$/;

function candidates(value: Record<string, unknown>): unknown[] {
  const meta = value['meta'] as Record<string, unknown> | undefined;
  const adapter = meta?.['driverAdapterError'] as Record<string, unknown> | undefined;
  const adapterCause = adapter?.['cause'] as Record<string, unknown> | undefined;
  const prismaError = typeof value['name'] === 'string' && value['name'].startsWith('Prisma');
  return [
    adapterCause?.['originalCode'],
    value['originalCode'],
    meta?.['code'],
    prismaError ? undefined : value['code'],
  ];
}

export function sqlStateOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && typeof current === 'object' && current !== null; depth++) {
    const value = current as Record<string, unknown>;
    for (const candidate of candidates(value)) {
      if (typeof candidate === 'string' && SQLSTATE.test(candidate)) return candidate;
    }
    current = value['cause'];
  }
  return undefined;
}

/** Deadlock and serialization failures: safe to retry the whole transaction (architecture §7.2). */
export const RETRYABLE_SQLSTATES: ReadonlySet<string> = new Set(['40P01', '40001']);

/** Lock and statement timeouts: the database is too busy right now (→ 503). */
export const UNAVAILABLE_SQLSTATES: ReadonlySet<string> = new Set(['55P03', '57014']);
