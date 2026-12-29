import { Module } from '@nestjs/common';
import { CustodyDeliveries } from './contracts/index.js';

/**
 * `custody` (L5; architecture §6.1). P4-04 creates only the skeleton with the `CustodyDeliveries` contract and its stubs
 * (marketplace spec §18.3, OP-11); the custody module itself is built in P6.
 */
@Module({
  providers: [CustodyDeliveries],
  exports: [CustodyDeliveries],
})
export class CustodyModule {}
