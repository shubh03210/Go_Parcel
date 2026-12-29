// Contracts `money` offers to other modules (architecture §6.2; shipments spec §5.4, OP-16). In P3 the money module
// is only this skeleton: the dues read that parcel publish needs; P4-02 adds the traveler cash throttle (marketplace
// OP-10). P5-07 replaces the implementation with the real
// sender dues (PAY-010, PD-58); the contract does not change. No `money` tables exist before P5.
import { Injectable } from '@nestjs/common';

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
