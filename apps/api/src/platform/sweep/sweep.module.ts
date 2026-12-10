import { Global, Module } from '@nestjs/common';
import { Sweep } from './sweep.js';
import { SweeperRegistry } from './sweeper-registry.js';

@Global()
@Module({ providers: [Sweep, SweeperRegistry], exports: [Sweep, SweeperRegistry] })
export class SweepModule {}
