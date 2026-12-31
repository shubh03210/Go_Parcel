// Daily dues jobs (money spec §10.6, §10.7, §17.2; arch §7.6; P5-07):
// - `money.dues-age` (00:30 IST [PROPOSED]): emits `money.dues.changed { personId }` for every person whose dues
//   policy rule (§11: total ≥ CFG-DUES-BLOCK or oldest unpaid ≥ CFG-DUES-MAX-AGE-DAYS) differs from "`DUES` ∈
//   open_reasons" — items that just crossed the age, and any drift (a config change). The policy handler
//   (`money.dues-policy`, P5-07a) is a no-op when nothing changes, so a repeated run is harmless.
// - `money.writeoff-candidates` (01:00 IST [PROPOSED], report only): one structured log line with counts and ids and
//   the gauge `money.writeoff.candidates{role}`; the finance console (P9-05) lists the same query live.
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import type { ScheduledJobSpec } from '../../../../platform/sweep/index.js';
import {
  type CandidateRow,
  duesPolicyDrift,
  writeOffCandidates,
} from '../infrastructure/dues.sql.js';

const DAY_MS = 24 * 60 * 60_000;
export const WRITEOFF_CANDIDATES_GAUGE = 'money.writeoff.candidates';

@Injectable()
export class DuesAgeJob implements ScheduledJobSpec {
  readonly name = 'money.dues-age';
  readonly cron = '30 0 * * *';

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
  ) {}

  async run(): Promise<void> {
    await this.emitDrift();
  }

  /** One run; returns the people it emitted `money.dues.changed` for. */
  async emitDrift(): Promise<string[]> {
    const [block, maxAgeDays] = await Promise.all([
      this.config.get('CFG-DUES-BLOCK'),
      this.config.get('CFG-DUES-MAX-AGE-DAYS'),
    ]);
    const cutoff = new Date(this.clock.now().getTime() - maxAgeDays * DAY_MS);
    const people = (await this.db.query(duesPolicyDrift, block, cutoff)).map((r) => r.person_id);
    for (const personId of people) {
      await this.db.tx(() =>
        this.outbox.emit({
          name: 'money.dues.changed',
          aggregateType: 'idn_user',
          aggregateId: personId,
          payload: { personId },
        }),
      );
    }
    this.metrics.emit('money.dues_age.emitted_total', people.length, 'Count');
    return people;
  }
}

@Injectable()
export class WriteOffCandidates implements ScheduledJobSpec {
  readonly name = 'money.writeoff-candidates';
  readonly cron = '0 1 * * *';
  private readonly logger = new Logger('WriteOffCandidates');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
  ) {}

  async run(): Promise<void> {
    const candidates = await this.list();
    const ids = (role: CandidateRow['role']) =>
      candidates.filter((c) => c.role === role).map((c) => c.id);
    const sender = ids('SENDER');
    const traveler = ids('TRAVELER');
    this.metrics.emit(WRITEOFF_CANDIDATES_GAUGE, sender.length, 'Count', { role: 'SENDER' });
    this.metrics.emit(WRITEOFF_CANDIDATES_GAUGE, traveler.length, 'Count', { role: 'TRAVELER' });
    this.logger.log({
      msg: 'dues write-off candidates',
      senderCount: sender.length,
      travelerCount: traveler.length,
      senderItemIds: sender,
      travelerItemIds: traveler,
    });
  }

  /** §10.7: the current candidates, oldest first; `onlyIds` limits the check (the write-off handler, §10.8). */
  async list(onlyIds: readonly string[] | null = null): Promise<CandidateRow[]> {
    const [senderDays, travelerDays] = await Promise.all([
      this.config.get('CFG-SENDER-DUES-WRITEOFF-DAYS'),
      this.config.get('CFG-WRITEOFF-AFTER-DAYS'),
    ]);
    const now = this.clock.now().getTime();
    return this.db.query(
      writeOffCandidates,
      new Date(now - senderDays * DAY_MS),
      new Date(now - travelerDays * DAY_MS),
      onlyIds === null ? null : [...onlyIds],
    );
  }
}
