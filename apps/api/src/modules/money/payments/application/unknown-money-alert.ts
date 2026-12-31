// The money UNKNOWN alert (money spec §7.5, §9; architecture §8.6): for each kind of money movement whose outcome
// can be UNKNOWN (refunds from P5-05, release instructions from P5-06a, payout legs from P8), every sweep sets the
// gauge `money.unknown.oldest_age_seconds{kind}` (0 when none) and, for each row UNKNOWN longer than
// `CFG-UNKNOWN-MONEY-ALERT-MINUTES`, raises an error log and a Sentry alert at most once per row per hour (the memory
// is per worker process, as the messaging health alert). Ids and ages only, never personal data.
import { Injectable, Logger } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { reportAlert } from '../../../../platform/logging/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
export const UNKNOWN_MONEY_GAUGE = 'money.unknown.oldest_age_seconds';

export interface UnknownMoneyKind {
  /** The gauge's `kind` label, e.g. `REFUND`, `RELEASE_INSTRUCTION`. */
  readonly kind: string;
  /** The log message, e.g. `refund outcome unknown for too long`. */
  readonly message: string;
  /** The log field that carries the row id, e.g. `refundId`. */
  readonly idField: string;
  /** The sweeper raising it (the Sentry alert key). */
  readonly source: string;
}

@Injectable()
export class UnknownMoneyAlert {
  private readonly logger = new Logger('MoneyUnknownAlert');
  /** `<kind>:<id>` → when its last alert was raised. */
  private readonly alerted = new Map<string, number>();

  constructor(
    private readonly config: Config,
    private readonly metrics: Metrics,
  ) {}

  /** `rows`: the kind's UNKNOWN rows, oldest first (age from `submitted_at`). */
  async check(
    spec: UnknownMoneyKind,
    rows: readonly { id: string; submitted_at: Date | null }[],
    now: Date,
  ): Promise<void> {
    const ageMs = (at: Date | null): number => now.getTime() - (at?.getTime() ?? now.getTime());
    const oldest = rows[0];
    this.metrics.emit(
      UNKNOWN_MONEY_GAUGE,
      oldest === undefined ? 0 : Math.max(0, Math.floor(ageMs(oldest.submitted_at) / 1000)),
      'Seconds',
      { kind: spec.kind },
    );
    const prefix = `${spec.kind}:`;
    const live = new Set(rows.map((r) => prefix + r.id));
    for (const key of this.alerted.keys()) {
      if (key.startsWith(prefix) && !live.has(key)) this.alerted.delete(key);
    }
    const threshold = (await this.config.get('CFG-UNKNOWN-MONEY-ALERT-MINUTES')) * MINUTE_MS;
    for (const row of rows) {
      const age = ageMs(row.submitted_at);
      if (age < threshold) continue;
      const key = prefix + row.id;
      const last = this.alerted.get(key);
      if (last !== undefined && now.getTime() - last < HOUR_MS) continue;
      this.alerted.set(key, now.getTime());
      const ageMinutes = Math.floor(age / MINUTE_MS);
      this.logger.error({
        msg: spec.message,
        alert: 'P2',
        kind: spec.kind,
        [spec.idField]: row.id,
        ageMinutes,
      });
      reportAlert(
        `${spec.source}:${spec.kind}`,
        `${spec.kind} ${row.id} UNKNOWN for ${String(ageMinutes)} min`,
        { [spec.idField]: row.id, ageMinutes },
      );
    }
  }
}
