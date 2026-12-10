import { Injectable, Logger } from '@nestjs/common';
import { AuditPartitions } from '../audit/audit-partitions.js';
import { Jobs } from './jobs.js';

export const PARTITIONS_QUEUE = 'platform.partitions';
/** 1st of each month, 02:00 Asia/Kolkata (platform spec §5.7). */
export const PARTITIONS_CRON = '0 2 1 * *';

/**
 * The kernel's own scheduled jobs (platform spec §5.7). `platform.partitions` runs monthly and once at worker
 * start; `platform.cleanup` and `platform.orphan-check` come with P1-17.
 */
@Injectable()
export class PlatformJobs {
  private readonly logger = new Logger('PlatformJobs');

  constructor(
    private readonly jobs: Jobs,
    private readonly partitions: AuditPartitions,
  ) {}

  async start(): Promise<void> {
    await this.jobs.ensureQueue({ name: PARTITIONS_QUEUE, policy: 'stately' });
    await this.jobs.schedule(
      PARTITIONS_QUEUE,
      PARTITIONS_CRON,
      {},
      { singletonKey: PARTITIONS_QUEUE },
    );
    await this.jobs.work(PARTITIONS_QUEUE, async () => {
      await this.partitions.run();
    });
    // Once at start, so a worker that was down on the 1st still keeps 12 months ahead. A failure here is
    // logged, not fatal: the monthly job retries, and 12 months of headroom leave time to fix it.
    try {
      await this.partitions.run();
    } catch (error) {
      this.logger.error(
        `${PARTITIONS_QUEUE} at start failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
