import { Injectable, Logger, Optional } from '@nestjs/common';
import { AuditPartitions } from '../audit/audit-partitions.js';
import { FileIntegrity } from '../files/file-integrity.js';
import { Cleanup } from '../maintenance/cleanup.js';
import { OrphanChecks } from '../maintenance/orphan-checks.js';
import { MessagingHealth } from '../messaging/messaging-health.js';
import { Jobs } from './jobs.js';

export const PARTITIONS_QUEUE = 'platform.partitions';
/** 1st of each month, 02:00 Asia/Kolkata (platform spec §5.7). */
export const PARTITIONS_CRON = '0 2 1 * *';

export const ORPHAN_CHECK_QUEUE = 'platform.orphan-check';
/** Nightly 02:30 Asia/Kolkata (platform spec §5.7). */
export const ORPHAN_CHECK_CRON = '30 2 * * *';

export const CLEANUP_QUEUE = 'platform.cleanup';
/** Daily 03:00 Asia/Kolkata (platform spec §5.7). */
export const CLEANUP_CRON = '0 3 * * *';

export const MESSAGING_HEALTH_QUEUE = 'platform.messaging-health';
/** Every minute (platform spec §14.9). */
export const MESSAGING_HEALTH_CRON = '* * * * *';

export const INTEGRITY_SWEEP_QUEUE = 'files.integrity-sweep';
/** Daily 04:00 Asia/Kolkata, after the other nightly jobs (platform spec §8). */
export const INTEGRITY_SWEEP_CRON = '0 4 * * *';

/**
 * The kernel's own scheduled jobs (platform spec §5.7, §8). `platform.partitions` runs monthly and once at
 * worker start; `platform.orphan-check` nightly; `platform.cleanup` daily; `files.integrity-sweep` daily
 * (a skeleton until modules register file sources).
 */
@Injectable()
export class PlatformJobs {
  private readonly logger = new Logger('PlatformJobs');

  constructor(
    private readonly jobs: Jobs,
    private readonly partitions: AuditPartitions,
    private readonly integrity: FileIntegrity,
    private readonly cleanup: Cleanup,
    private readonly orphans: OrphanChecks,
    /** Absent only when a test worker runs without MessagingModule. */
    @Optional() private readonly messagingHealth?: MessagingHealth,
  ) {}

  async start(): Promise<void> {
    await this.scheduled(PARTITIONS_QUEUE, PARTITIONS_CRON, async () => {
      await this.partitions.run();
    });
    await this.scheduled(ORPHAN_CHECK_QUEUE, ORPHAN_CHECK_CRON, async () => {
      await this.orphans.run();
    });
    await this.scheduled(CLEANUP_QUEUE, CLEANUP_CRON, async () => {
      await this.cleanup.run();
    });
    const health = this.messagingHealth;
    if (health !== undefined) {
      await this.scheduled(MESSAGING_HEALTH_QUEUE, MESSAGING_HEALTH_CRON, async () => {
        await health.run();
      });
    }
    await this.scheduled(INTEGRITY_SWEEP_QUEUE, INTEGRITY_SWEEP_CRON, async () => {
      await this.integrity.run();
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

  /** A stately queue with one cron schedule (singletonKey = queue: at most one run queued at a time). */
  private async scheduled(queue: string, cron: string, run: () => Promise<void>): Promise<void> {
    await this.jobs.ensureQueue({ name: queue, policy: 'stately' });
    await this.jobs.schedule(queue, cron, {}, { singletonKey: queue });
    await this.jobs.work(queue, run);
  }
}
