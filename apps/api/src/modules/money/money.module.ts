import { Module, type OnModuleInit } from '@nestjs/common';
import { OrphanChecks } from '../../platform/maintenance/index.js';
import { ScheduledJobRegistry } from '../../platform/sweep/index.js';
import { MoneyDues, MoneyLedger } from './contracts/index.js';
import { MONEY_ORPHAN_CHECKS } from './infrastructure/orphan-checks.js';
import { BalanceProof } from './ledger/application/balance-proof.js';
import { DuesCharges } from './ledger/application/dues-charges.js';
import { Ledger } from './ledger/application/ledger.js';

/**
 * `money` (L2; architecture §6.1). P3-06 created the skeleton with the `MoneyDues` contract and its stub (shipments
 * spec §5.4, OP-16). P5-01 adds the money and ledger tables and registers the orphan checks of their FK-less
 * references (money spec §2.3). P5-02 adds the ledger core (§4): the posting API, rule builders, the dues-charge
 * entry point `MoneyLedger.postDuesCharge` and the job `ledger.balance-proof`. The job is registered in both processes
 * (the registry is shared kernel state); only the worker schedules it, as for sweepers. Needs the global kernel
 * providers Db, Clock, Outbox, Metrics, OrphanChecks and ScheduledJobRegistry.
 */
@Module({
  providers: [MoneyDues, MoneyLedger, Ledger, DuesCharges, BalanceProof],
  exports: [MoneyDues, MoneyLedger],
})
export class MoneyModule implements OnModuleInit {
  constructor(
    private readonly orphanChecks: OrphanChecks,
    private readonly scheduledJobs: ScheduledJobRegistry,
    private readonly balanceProof: BalanceProof,
  ) {}

  onModuleInit(): void {
    for (const check of MONEY_ORPHAN_CHECKS) this.orphanChecks.register(check);
    this.scheduledJobs.register(this.balanceProof);
  }
}
