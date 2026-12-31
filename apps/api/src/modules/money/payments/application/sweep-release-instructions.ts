// `money.sweep-release-instructions` (money spec §9; architecture §7.6, §8.7; P5-06a): a leased sweeper (kernel
// `sweep`, `plt_sweep_lease`) every 2 minutes over release instructions UNKNOWN, and FAILED with attempts left
// (`attempt_no < CFG-REFUND-RETRIES`; due index `pay_release_instruction_due_idx`), each resolved by
// `ReleaseInstructions.resolve` (fetch by the current reference, resubmit with the same reference after 10 minutes,
// or retry with the next reference). Terminal FAILED rows drop out of the due set.
//
// Alert: every run sets the gauge `money.unknown.oldest_age_seconds{kind=RELEASE_INSTRUCTION}` and alerts on
// instructions UNKNOWN longer than `CFG-UNKNOWN-MONEY-ALERT-MINUTES` (§7.5, `UnknownMoneyAlert`).
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import type { SweeperSpec } from '../../../../platform/sweep/index.js';
import {
  dueReleaseInstructionIds,
  unknownReleaseInstructions,
} from '../infrastructure/release-instruction.sql.js';
import { ReleaseInstructions } from './release-instructions.js';
import { UnknownMoneyAlert } from './unknown-money-alert.js';

const ALERT_SCAN_LIMIT = 500;

@Injectable()
export class SweepReleaseInstructionsSweeper implements SweeperSpec {
  readonly name = 'money.sweep-release-instructions';
  readonly cron = '*/2 * * * *';

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly releases: ReleaseInstructions,
    private readonly alert: UnknownMoneyAlert,
  ) {}

  async listDue(now: Date, limit: number): Promise<readonly string[]> {
    await this.alertOnOldUnknown(now);
    const retries = await this.config.get('CFG-REFUND-RETRIES');
    return (await this.db.query(dueReleaseInstructionIds, retries, limit)).map((r) => r.id);
  }

  async work(id: string): Promise<void> {
    await this.releases.resolve(id, ['UNKNOWN', 'FAILED']);
  }

  /** The gauge and the per-row alert (§7.5, §9). */
  async alertOnOldUnknown(now: Date): Promise<void> {
    await this.alert.check(
      {
        kind: 'RELEASE_INSTRUCTION',
        message: 'release instruction outcome unknown for too long',
        idField: 'instructionId',
        source: this.name,
      },
      await this.db.query(unknownReleaseInstructions, ALERT_SCAN_LIMIT),
      now,
    );
  }
}
