import { Injectable } from '@nestjs/common';
import { Sweep } from '../sweep/sweep.js';
import { SweeperRegistry } from '../sweep/sweeper-registry.js';
import { Jobs } from './jobs.js';

/**
 * Schedules every registered sweeper as a pg-boss cron job (platform spec §5.5 step 4). The queue is
 * `stately` and each run is sent with singletonKey = sweeper name, so at most one run of a sweeper is
 * queued at a time however many workers are up; the lease rows keep parallel runs from working an id twice.
 */
@Injectable()
export class Sweepers {
  constructor(
    private readonly jobs: Jobs,
    private readonly sweep: Sweep,
    private readonly registry: SweeperRegistry,
  ) {}

  async start(): Promise<void> {
    for (const spec of this.registry.all()) {
      await this.jobs.ensureQueue({ name: spec.name, policy: 'stately' });
      await this.jobs.schedule(spec.name, spec.cron, {}, { singletonKey: spec.name });
      await this.jobs.work(spec.name, async () => {
        await this.sweep.run(spec);
      });
    }
  }
}
