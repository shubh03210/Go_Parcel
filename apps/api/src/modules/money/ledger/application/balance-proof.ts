// Job `ledger.balance-proof` (money spec §4.5, §17.2, §23 time [PROPOSED]; arch §8.5.5): nightly at 03:00 IST, in
// one READ ONLY transaction, it proves (a) every party balance = Σ its account's postings, (b) Σ of all postings = 0,
// (c) every dues item's paid amount = Σ its active allocations, (d) every contingent credit is funded at most its
// amount and its proportional share of its dues item's paid part. Each failing check is one P1 alert: an error log
// with the count and up to 5 ids (no personal data: ledger ids only), a Sentry alert grouped by check, and the metric
// `ledger.balance_proof.failures_total{check}`. It never corrects anything.
import { Injectable, Logger } from '@nestjs/common';
import { Db, defineSql, type SqlStatement } from '../../../../platform/db/index.js';
import { reportAlert } from '../../../../platform/logging/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import type { ScheduledJobSpec } from '../../../../platform/sweep/index.js';
import {
  proofContingentFunding,
  proofDuesAllocations,
  proofPartyBalances,
  proofPostingsSum,
  type ProofRow,
} from '../infrastructure/ledger.sql.js';

export const BALANCE_PROOF_JOB = 'ledger.balance-proof';
/** 03:00 every day, Asia/Kolkata (the scheduler's time zone; money spec §23 [PROPOSED]). */
export const BALANCE_PROOF_CRON = '0 3 * * *';
export const BALANCE_PROOF_METRIC = 'ledger.balance_proof.failures_total';

export const BALANCE_PROOF_CHECKS = [
  'party_balance',
  'postings_sum',
  'dues_allocations',
  'contingent_funding',
] as const;
export type BalanceProofCheck = (typeof BALANCE_PROOF_CHECKS)[number];

const STATEMENTS: Record<BalanceProofCheck, SqlStatement<[], ProofRow>> = {
  party_balance: proofPartyBalances,
  postings_sum: proofPostingsSum,
  dues_allocations: proofDuesAllocations,
  contingent_funding: proofContingentFunding,
};

export interface BalanceProofFailure {
  readonly check: BalanceProofCheck;
  readonly count: number;
  /** Up to 5 ids: accounts, journals, dues items or contingent credits. */
  readonly sample: readonly string[];
}

const readOnly = defineSql<[]>('SET TRANSACTION READ ONLY');

@Injectable()
export class BalanceProof implements ScheduledJobSpec {
  readonly name = BALANCE_PROOF_JOB;
  readonly cron = BALANCE_PROOF_CRON;
  private readonly logger = new Logger('BalanceProof');

  constructor(
    private readonly db: Db,
    private readonly metrics: Metrics,
  ) {}

  async run(): Promise<void> {
    await this.prove();
  }

  /** One proof; returns the failing checks (empty = the ledger proves). */
  async prove(): Promise<readonly BalanceProofFailure[]> {
    const results = await this.db.tx(async () => {
      await this.db.execute(readOnly);
      const found: BalanceProofFailure[] = [];
      for (const check of BALANCE_PROOF_CHECKS) {
        const [row] = await this.db.query(STATEMENTS[check]);
        found.push({ check, count: row?.n ?? 0, sample: row?.sample ?? [] });
      }
      return found;
    });
    for (const { check, count } of results) {
      this.metrics.emit(BALANCE_PROOF_METRIC, count, 'Count', { check });
    }
    const failures = results.filter((r) => r.count > 0);
    for (const failure of failures) {
      this.logger.error({
        msg: `ledger balance proof failed: ${failure.check}`,
        alert: 'P1',
        check: failure.check,
        count: failure.count,
        sample: failure.sample,
      });
      reportAlert(
        `${BALANCE_PROOF_JOB}:${failure.check}`,
        `ledger balance proof ${failure.check}: ${String(failure.count)} difference(s)`,
        { count: failure.count, sample: failure.sample },
      );
    }
    return failures;
  }
}
