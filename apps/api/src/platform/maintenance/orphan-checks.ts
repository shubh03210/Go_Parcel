// `platform.orphan-check` (platform spec §5.7; schema §9.2; architecture §11.3). Every module that owns a
// reference without a foreign key registers a check: a SELECT returning the ids of rows whose target is
// missing. The kernel runs each check read-only and raises one alert per failing check (a P2 alert).
import { Injectable, Logger } from '@nestjs/common';
import { Db } from '../db/db.js';
import { defineSql, type SqlStatement } from '../db/sql.js';
import { reportAlert } from '../logging/sentry.js';

export interface OrphanCheck {
  /** `<module>.<reference>`, e.g. `marketplace.delivery-booking`. */
  readonly name: string;
  /** Returns one row per orphan, `id` = the referencing row's id. Read-only; no database clock. */
  readonly sql: string;
}

export interface OrphanFinding {
  readonly name: string;
  readonly count: number;
  /** Up to 5 ids (row ids only, never personal data). */
  readonly sample: readonly string[];
}

const CHECK_NAME = /^[a-z]+\.[a-z0-9-]+$/;
const SAMPLE = 5;

@Injectable()
export class OrphanChecks {
  private readonly logger = new Logger('OrphanCheck');
  private readonly checks = new Map<
    string,
    SqlStatement<[], { n: number; sample: string[] | null }>
  >();

  constructor(private readonly db: Db) {}

  /** Called by the owning module in onModuleInit; the SQL is checked when registered. */
  register(check: OrphanCheck): void {
    if (!CHECK_NAME.test(check.name))
      throw new Error(`orphan check "${check.name}" is not <module>.<name>`);
    if (this.checks.has(check.name)) throw new Error(`orphan check ${check.name} registered twice`);
    this.checks.set(
      check.name,
      defineSql(`
        SELECT count(*)::int AS n, (array_agg(o.id::text ORDER BY o.id))[1:${String(SAMPLE)}] AS sample
          FROM (${check.sql}) AS o`),
    );
  }

  names(): readonly string[] {
    return [...this.checks.keys()];
  }

  /** Runs every check; alerts for each one that finds orphans. A check that errors is reported, not fatal. */
  async run(): Promise<readonly OrphanFinding[]> {
    const findings: OrphanFinding[] = [];
    for (const [name, statement] of this.checks) {
      try {
        const [row] = await this.db.tx(async () => {
          await this.db.execute(readOnly);
          return this.db.query(statement);
        });
        const count = row?.n ?? 0;
        if (count === 0) continue;
        const finding = { name, count, sample: row?.sample ?? [] };
        findings.push(finding);
        this.logger.error({
          msg: `orphans found by ${name}`,
          check: name,
          count,
          sample: finding.sample,
        });
        reportAlert(`orphan:${name}`, `orphan check ${name}: ${String(count)} orphan(s)`, {
          count,
          sample: finding.sample,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error({ msg: `orphan check ${name} failed`, check: name, error: message });
        reportAlert(`orphan-check-failed:${name}`, `orphan check ${name} failed: ${message}`, {});
      }
    }
    return findings;
  }
}

const readOnly = defineSql<[]>('SET TRANSACTION READ ONLY');
