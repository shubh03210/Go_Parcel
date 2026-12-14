import { Injectable } from '@nestjs/common';
import { ScheduledJobRegistry } from '../sweep/scheduled-job-registry.js';
import { Sweep } from '../sweep/sweep.js';
import { SweeperRegistry } from '../sweep/sweeper-registry.js';
import { Jobs } from './jobs.js';

/**
 * Schedules every registered sweeper as a pg-boss cron job (platform spec §5.5 step 4). The queue is
 * `stately` and each run is sent with singletonKey = sweeper name, so at most one run of a sweeper is
 * queued at a time however many workers are up; the lease rows keep parallel runs from working an id twice.
 * The modules' other scheduled jobs (ScheduledJobRegistry, platform spec §5.4) get the same stately cron queue.
 */
@Injectable()
export class Sweepers {
  constructor(
    private readonly jobs: Jobs,
    private readonly sweep: Sweep,
    private readonly registry: SweeperRegistry,
    private readonly scheduled: ScheduledJobRegistry,
  ) {}

  async start(): Promise<void> {
    for (const spec of this.registry.all()) {
      await this.cron(spec.name, spec.cron, async () => {
        await this.sweep.run(spec);
      });
    }
    for (const spec of this.scheduled.all()) {
      await this.cron(spec.name, spec.cron, () => spec.run());
    }
  }

  private async cron(name: string, cron: string, run: () => Promise<void>): Promise<void> {
    await this.jobs.ensureQueue({ name, policy: 'stately' });
    await this.jobs.schedule(name, cron, {}, { singletonKey: name });
    await this.jobs.work(name, run);
  }
}
