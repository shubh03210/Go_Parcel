import { Module, type OnModuleInit } from '@nestjs/common';
import { OrphanChecks } from '../../platform/maintenance/index.js';
import { ScheduledJobRegistry } from '../../platform/sweep/index.js';
import { BeneficiaryReads } from './beneficiaries/application/beneficiary-reads.js';
import {
  MoneyBeneficiaries,
  MoneyCash,
  MoneyCheckout,
  MoneyDues,
  MoneyHolds,
  MoneyLedger,
  MoneyPayables,
  MoneyReconciliation,
  MoneyRefunds,
  MoneyReleases,
  MoneyReserve,
  MoneyTax,
} from './contracts/index.js';
import { CashConfirmations } from './cash/application/cash-confirmations.js';
import { OnlineEarnings } from './ledger/application/online-earning.js';
import { FyGross } from './tax/application/fy-gross.js';
import { DuesAgeJob, WriteOffCandidates } from './dues/application/dues-jobs.js';
import { DuesReads } from './dues/application/dues-reads.js';
import { WriteOffs } from './dues/application/write-off.js';
import { MONEY_ORPHAN_CHECKS } from './infrastructure/orphan-checks.js';
import { BalanceProof } from './ledger/application/balance-proof.js';
import { DuesCharges } from './ledger/application/dues-charges.js';
import { Ledger } from './ledger/application/ledger.js';
import { Holds } from './payables/application/holds.js';
import { PayableItemStates, Payables } from './payables/application/payables.js';
import { Releases } from './payables/application/releases.js';
import { ReconciliationItems } from './reconciliation/application/items.js';
import { Reserve } from './reconciliation/application/reserve.js';

/**
 * `money` (L2; architecture §6.1). P3-06 created the skeleton with the `MoneyDues` contract and its stub (shipments
 * spec §5.4, OP-16). P5-01 adds the money and ledger tables and registers the orphan checks of their FK-less
 * references (money spec §2.3). P5-02 adds the ledger core (§4): the posting API, rule builders, the dues-charge
 * entry point `MoneyLedger.postDuesCharge` and the job `ledger.balance-proof`. The job is registered in both processes
 * (the registry is shared kernel state); only the worker schedules it, as for sweepers. Needs the global kernel
 * providers Db, Clock, Outbox, Metrics, OrphanChecks and ScheduledJobRegistry. P5-04 adds the `MoneyCheckout` and
 * `MoneyRefunds` contracts, which delegate to the global `PaymentsModule` (the process must import it). P5-06 adds
 * `MoneyPayables`, `MoneyHolds` and `MoneyReleases` (§8; staff hold commands audit, so the kernel Audit is needed).
 * P5-07 makes `MoneyDues` real (§10.2 reads, §10.8 write-off: the `DUES_WRITE_OFF` approval handler, registered when
 * the kernel Approvals is present) and registers the jobs `money.dues-age` and `money.writeoff-candidates` (§10.6,
 * §10.7). Dues links, their payment and the `/me/dues` routes need the payment port and live in `PaymentsModule`.
 * P5-08 adds `MoneyBeneficiaries` (§12.2 `getVerified`, §19 `anonymiseSubject`); the `/me/beneficiaries` routes live
 * in `BeneficiariesModule` (they need the HTTP access instance). P5-09 adds `MoneyReconciliation` (§13.1 items,
 * `RECONCILIATION_RESOLVE`) and `MoneyReserve` (§13.2, the `RESERVE_FUND` / `RESERVE_TOP_UP` approval handlers); the
 * job `money.reconcile` needs the payment port and lives in `PaymentsModule`. P6-03 adds `MoneyCash` (cash
 * confirmations), `MoneyLedger.postOnlineEarning` (E2 + ESCROW item) and `MoneyTax` (`pay_person_fy_gross`, §4.6).
 */
@Module({
  providers: [
    MoneyCash,
    MoneyTax,
    CashConfirmations,
    OnlineEarnings,
    FyGross,
    MoneyBeneficiaries,
    BeneficiaryReads,
    MoneyDues,
    MoneyLedger,
    MoneyCheckout,
    MoneyRefunds,
    MoneyPayables,
    MoneyHolds,
    MoneyReleases,
    PayableItemStates,
    Payables,
    Holds,
    Releases,
    Ledger,
    DuesCharges,
    BalanceProof,
    DuesReads,
    WriteOffs,
    DuesAgeJob,
    WriteOffCandidates,
    ReconciliationItems,
    Reserve,
    MoneyReconciliation,
    MoneyReserve,
  ],
  exports: [
    MoneyCash,
    MoneyTax,
    MoneyReconciliation,
    MoneyReserve,
    MoneyBeneficiaries,
    MoneyDues,
    MoneyLedger,
    MoneyCheckout,
    MoneyRefunds,
    MoneyPayables,
    MoneyHolds,
    MoneyReleases,
  ],
})
export class MoneyModule implements OnModuleInit {
  constructor(
    private readonly orphanChecks: OrphanChecks,
    private readonly scheduledJobs: ScheduledJobRegistry,
    private readonly balanceProof: BalanceProof,
    private readonly duesAge: DuesAgeJob,
    private readonly writeOffCandidates: WriteOffCandidates,
  ) {}

  onModuleInit(): void {
    for (const check of MONEY_ORPHAN_CHECKS) this.orphanChecks.register(check);
    this.scheduledJobs.register(this.balanceProof);
    this.scheduledJobs.register(this.duesAge);
    this.scheduledJobs.register(this.writeOffCandidates);
  }
}
