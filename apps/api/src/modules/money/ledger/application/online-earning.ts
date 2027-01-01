// E2 at the online delivery (money spec §4.6; custody spec §6.3 step 5, OP-5; arch §8.5.4; P6-03): the journal and
// the traveler's ESCROW `EARNING` payable item PENDING_WINDOW (ON_HOLD under an active hold, e.g. the early-delivery
// hold placed just before), and the earning event in `pay_person_fy_gross` (rank 17.5), all before the party balances
// (rank 18) and on the caller's transaction. Posted only in the transaction that wins the delivery transition.
import type { ActorType } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Payables } from '../../payables/application/payables.js';
import { FyGross } from '../../tax/application/fy-gross.js';
import { e2OnlineEarning } from '../domain/rules.js';
import { Ledger } from './ledger.js';

export interface OnlineEarningInput {
  readonly bookingId: string;
  readonly travelerId: string;
  readonly pricePaise: number;
  readonly commissionPaise: number;
  readonly gstPaise: number;
  readonly earningPaise: number;
  readonly cause: { readonly type: string; readonly id: string | null };
  readonly actor: { readonly type: ActorType; readonly id: string | null };
  /** The verification time: the earning event's FY (arch §8.15). Omitted → no gross update (P7 callers decide). */
  readonly grossEarningAt?: Date;
}

export interface OnlineEarningResult {
  readonly journalEntryId: string;
  readonly payableItemId: string;
}

@Injectable()
export class OnlineEarnings {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly ledger: Ledger,
    private readonly payables: Payables,
    private readonly fyGross: FyGross,
  ) {}

  async post(input: OnlineEarningInput): Promise<OnlineEarningResult> {
    const rule = e2OnlineEarning(input);
    return this.db.tx(async () => {
      let payableItemId = '';
      const journalEntryId = await this.ledger.post(
        {
          rule: rule.rule,
          cause: input.cause,
          actor: input.actor,
          occurredAt: this.clock.now(),
          lines: rule.lines,
        },
        {
          beforeBalances: async (journalId) => {
            const item = await this.payables.create({
              personId: input.travelerId,
              personRole: 'TRAVELER',
              source: 'EARNING',
              funding: 'ESCROW',
              bookingId: input.bookingId,
              amountPaise: input.earningPaise,
              journalEntryId: journalId,
              start: 'PENDING_WINDOW',
            });
            payableItemId = item.itemId;
            if (input.grossEarningAt !== undefined) {
              await this.fyGross.add(input.travelerId, input.earningPaise, input.grossEarningAt);
            }
          },
        },
      );
      return { journalEntryId, payableItemId };
    });
  }
}
