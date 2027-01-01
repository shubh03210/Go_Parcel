import { Module, type OnModuleInit } from '@nestjs/common';
import { OrphanChecks } from '../../platform/maintenance/index.js';
import { CustodyDeliveries } from './contracts/index.js';
import { CUSTODY_ORPHAN_CHECKS } from './infrastructure/orphan-checks.js';

/**
 * `custody` (L5; architecture §6.1). P4-04 created the skeleton with the `CustodyDeliveries` contract and its stubs
 * (marketplace spec §18.3, OP-11). P6-01 adds the `cur_*` tables (custody spec §2) and registers the orphan check of
 * the FK-less `cur_delivery.booking_id`; the use cases arrive with P6-02 onward.
 */
@Module({
  providers: [CustodyDeliveries],
  exports: [CustodyDeliveries],
})
export class CustodyModule implements OnModuleInit {
  constructor(private readonly orphanChecks: OrphanChecks) {}

  onModuleInit(): void {
    for (const check of CUSTODY_ORPHAN_CHECKS) this.orphanChecks.register(check);
  }
}
