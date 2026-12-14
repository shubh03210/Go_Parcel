import { Global, Module } from '@nestjs/common';
import { ScheduledJobRegistry } from './scheduled-job-registry.js';
import { Sweep } from './sweep.js';
import { SweeperRegistry } from './sweeper-registry.js';

@Global()
@Module({
  providers: [Sweep, SweeperRegistry, ScheduledJobRegistry],
  exports: [Sweep, SweeperRegistry, ScheduledJobRegistry],
})
export class SweepModule {}
