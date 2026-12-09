import { Module } from '@nestjs/common';

/**
 * Root module of the worker process: outbox relay, sweepers, scheduled jobs and provider polling
 * (architecture §5, §7.5). pg-boss is started only here, with schema migration disabled (P1-09).
 */
@Module({})
export class WorkerModule {}
