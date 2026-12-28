// Contracts `money` offers to other modules (architecture §6.2; shipments spec §5.4, OP-16). In P3 the money module
// is only this skeleton: the dues read that parcel publish needs. P5-07 replaces the implementation with the real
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
}
