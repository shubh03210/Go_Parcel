// Database errors raised by the kernel. P1-07 (`errors`) maps them to problem+json:
// DbUnavailableError → 503 SERVICE_UNAVAILABLE; LockOrderViolation and NoTransactionError → 500 INTERNAL_ERROR.

/** The database could not serve the request in time (lock timeout, statement timeout, connection lost). */
export class DbUnavailableError extends Error {
  readonly sqlState: string | undefined;

  constructor(reason: string, sqlState?: string, options?: ErrorOptions) {
    super(`database unavailable: ${reason}`, options);
    this.name = 'DbUnavailableError';
    this.sqlState = sqlState;
  }
}

/** A programming error: rows were locked out of the canonical order (architecture §7.2). */
export class LockOrderViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LockOrderViolation';
  }
}

/** A programming error: an operation that needs the current transaction ran outside `db.tx()`. */
export class NoTransactionError extends Error {
  constructor(operation: string) {
    super(`${operation} must run inside db.tx()`);
    this.name = 'NoTransactionError';
  }
}
