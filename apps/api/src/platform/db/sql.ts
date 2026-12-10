// Typed raw SQL (architecture §11.5): locks, conditional updates and anything Prisma cannot express. Each
// module defines its statements in its `infrastructure/` and runs them with `db.query(statement, …params)`,
// which uses the current transaction. Every statement gets an integration test.
//
// Time comes from the injected clock as a parameter, never from the database (platform spec §3.2): a
// statement that calls now(), CURRENT_TIMESTAMP, CURRENT_DATE or LOCALTIMESTAMP is refused when defined.

const DATABASE_CLOCK =
  /\b(now\s*\(|current_timestamp\b|current_date\b|localtimestamp\b|clock_timestamp\s*\()/i;

declare const paramsBrand: unique symbol;
declare const rowBrand: unique symbol;

export interface SqlStatement<Params extends readonly unknown[], Row> {
  readonly text: string;
  /** Type-only markers; never set at runtime. */
  readonly [paramsBrand]?: Params;
  readonly [rowBrand]?: Row;
}

export class DatabaseClockInSqlError extends Error {
  constructor() {
    super(
      'SQL must take the time as a parameter from the injected clock, not from now() (platform spec §3.2)',
    );
    this.name = 'DatabaseClockInSqlError';
  }
}

/** Declares a statement with positional parameters ($1, $2 …) and the row type it returns. */
export function defineSql<Params extends readonly unknown[], Row = never>(
  text: string,
): SqlStatement<Params, Row> {
  if (DATABASE_CLOCK.test(text)) throw new DatabaseClockInSqlError();
  return { text };
}
