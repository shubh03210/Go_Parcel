import { Module, type OnModuleInit } from '@nestjs/common';
import { OrphanChecks } from '../../platform/maintenance/index.js';
import { MoneyDues } from './contracts/index.js';
import { MONEY_ORPHAN_CHECKS } from './infrastructure/orphan-checks.js';

/**
 * `money` (L2; architecture §6.1). P3-06 created the skeleton with the `MoneyDues` contract and its stub (shipments
 * spec §5.4, OP-16). P5-01 adds the money and ledger tables and registers the orphan checks of their FK-less
 * references (money spec §2.3); the use cases arrive from P5-02. Needs the global kernel provider OrphanChecks.
 */
@Module({
  providers: [MoneyDues],
  exports: [MoneyDues],
})
export class MoneyModule implements OnModuleInit {
  constructor(private readonly orphanChecks: OrphanChecks) {}

  onModuleInit(): void {
    for (const check of MONEY_ORPHAN_CHECKS) this.orphanChecks.register(check);
  }
}
