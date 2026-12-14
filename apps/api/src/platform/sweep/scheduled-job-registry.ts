import { Injectable } from '@nestjs/common';

/**
 * A module's scheduled job that is not a sweeper (platform spec §5.4): one cron run that does its own work, such as
 * network's `network.train-status` provider poll (network spec §12.1), which groups trips by train rather than
 * leasing ids one by one.
 */
export interface ScheduledJobSpec {
  /** `<module>.<name>`; also the pg-boss queue name. */
  readonly name: string;
  /** Cron expression in Asia/Kolkata. */
  readonly cron: string;
  /** One run; runs outside any transaction. A throw fails the run (logged, reported); the next run retries. */
  run(): Promise<void>;
}

const JOB_NAME = /^[a-z]+\.[a-z][a-z0-9-]*$/;

/**
 * Scheduled jobs declared by the modules (each registers its own in `onModuleInit`, like sweepers). The worker
 * schedules each one at start as a `stately` cron queue with singleton key = name (platform/jobs); the HTTP process
 * never runs them.
 */
@Injectable()
export class ScheduledJobRegistry {
  private readonly jobs = new Map<string, ScheduledJobSpec>();

  register(spec: ScheduledJobSpec): void {
    if (!JOB_NAME.test(spec.name)) throw new Error(`job "${spec.name}" is not <module>.<name>`);
    if (this.jobs.has(spec.name)) throw new Error(`job "${spec.name}" is registered twice`);
    this.jobs.set(spec.name, spec);
  }

  all(): readonly ScheduledJobSpec[] {
    return [...this.jobs.values()];
  }
}
