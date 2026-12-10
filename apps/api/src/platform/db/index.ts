// Public surface of the kernel `db` component (platform spec §3.1). Modules import from here only.
export { Db, type DbConfig, type LockEntry, type LockMode, type TxClient } from './db.js';
export { DbModule } from './db.module.js';
export { DbUnavailableError, LockOrderViolation, NoTransactionError } from './errors.js';
export { LOCK_ORDER, type LockOrder, type LockTarget, type LockedTable } from './lock-order.js';
export { DatabaseClockInSqlError, defineSql, type SqlStatement } from './sql.js';
export { sqlStateOf } from './sql-state.js';
