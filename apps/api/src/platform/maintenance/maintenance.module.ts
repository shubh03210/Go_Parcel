import { Global, Module } from '@nestjs/common';
import { Cleanup } from './cleanup.js';
import { OrphanChecks } from './orphan-checks.js';

/**
 * Kernel maintenance (platform spec §5.7): the cleanup rules and the orphan-check registry. Imported by both
 * processes so modules can register checks anywhere; only the worker schedules and runs them.
 */
@Global()
@Module({ providers: [Cleanup, OrphanChecks], exports: [Cleanup, OrphanChecks] })
export class MaintenanceModule {}
