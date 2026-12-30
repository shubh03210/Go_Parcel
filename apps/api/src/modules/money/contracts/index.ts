// Contracts `money` offers to other modules (architecture §6.2; shipments spec §5.4, OP-16). In P3 the money module
// is only this skeleton: the dues read that parcel publish needs; P4-02 adds the traveler cash throttle (marketplace
// OP-10). P5-07 replaces the implementation with the real
// sender dues (PAY-010, PD-58); the contract does not change. No `money` tables exist before P5.
import { Injectable } from '@nestjs/common';
import {
  type DuesChargeInput,
  type DuesChargeResult,
  DuesCharges,
} from '../ledger/application/dues-charges.js';

export type { DuesChargeInput, DuesChargeResult } from '../ledger/application/dues-charges.js';
export type { DuesChargeRule } from '../ledger/application/dues-charges.js';
export type { LedgerLine } from '../ledger/domain/lines.js';

/** `money.dues.*` (shipments spec §5.4). */
@Injectable()
export class MoneyDues {
  /**
   * `money.dues.hasUnpaidSenderDues(userId)`: true when the user has any unpaid sender dues, of any amount
   * (PAY-010, PD-58; arch §7.3 "checked first"). Stub until P5-07: no dues exist, so always false.
   */
  readonly hasUnpaidSenderDues: (userId: string) => Promise<boolean> = () => Promise.resolve(false);

  /**
   * `money.dues.cashThrottled(travelerIds)` (marketplace spec §18.3, OP-10): the travelers whose unpaid dues reach
   * `CFG-DUES-THROTTLE`, who may not take cash parcels (BR-33, PD-19; MATCH-001 rule 8). Stub until P5-07 (which reads
   * `ldg_v_party_dues`): no dues exist, so always the empty set.
   */
  readonly cashThrottled: (travelerIds: readonly string[]) => Promise<ReadonlySet<string>> = () =>
    Promise.resolve(new Set<string>());
}

/** `money.ledger.*` (money spec §4.4, §20.1): commands join the caller's transaction. */
@Injectable()
export class MoneyLedger {
  constructor(private readonly duesCharges: DuesCharges) {}

  /**
   * The one way other modules create dues (money spec §4.4; arch §8.5.4 E8, E9, E13, E17, E20, E23, E25): inserts the
   * dues item (rank 16), the optional OPEN contingent credit (rank 17) and the journal (Dr `<role>_dues_receivable`;
   * the caller's signed `creditLines`; Cr `traveler_earnings_contingent` for the contingent share), moves the party
   * balances (rank 18, last) and emits `money.dues.changed` and `money.dues.item_created`. Callers: P5 tests (seeding),
   * custody/marketplace P6-03 (E8, E9), marketplace P7 (E13, E17, E20, E23, E25).
   */
  postDuesCharge(input: DuesChargeInput): Promise<DuesChargeResult> {
    return this.duesCharges.post(input);
  }
}
