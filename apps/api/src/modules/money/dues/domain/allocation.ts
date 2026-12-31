// Allocation of a dues link payment (money spec §10.5 step 2; arch §8.5.4 allocation rule, E14, E15, E27; PD-35).
// Pure: walk the person's outstanding items oldest first applying min(remaining, outstanding); split the applied
// amounts into the part not written off (E14) and the written-off part (E27); the excess is refunded. Each contingent
// credit of a paid item is funded up to ⌊credit × paid_after / item amount⌋ (the full credit once the item is paid):
// on an item not written off the increment is E15; on a written-off item the lapsed credit is revived inside E27.
import type { DuesRole } from '@goparcel/contracts';
import type { ContingentCreditStatus } from '@goparcel/contracts';

export interface PlanItem {
  readonly id: string;
  readonly role: DuesRole;
  readonly amountPaise: number;
  readonly paidPaise: number;
  readonly reversedPaise: number;
  readonly writtenOff: boolean;
}

export interface PlanCredit {
  readonly id: string;
  readonly travelerId: string;
  readonly duesItemId: string;
  readonly bookingId: string | null;
  readonly amountPaise: number;
  readonly fundedPaise: number;
  readonly status: ContingentCreditStatus;
}

export interface AppliedItem {
  readonly itemId: string;
  readonly role: DuesRole;
  readonly amountPaise: number;
  /** The item's paid amount before this payment (the conditional update checks it). */
  readonly paidBeforePaise: number;
  readonly writtenOff: boolean;
}

export interface CreditFunding {
  readonly credit: PlanCredit;
  /** The increment s. */
  readonly amountPaise: number;
  readonly fundedAfterPaise: number;
  readonly statusAfter: Extract<ContingentCreditStatus, 'PARTIALLY_FUNDED' | 'FUNDED'>;
  /** A lapsed credit of a written-off item, revived through E27. */
  readonly revival: boolean;
}

export interface AllocationPlan {
  readonly applied: readonly AppliedItem[];
  /** Σ applied to items not written off (the E14 part). */
  readonly e14Paise: number;
  /** Σ applied to written-off items (A27). */
  readonly e27Paise: number;
  /** X = A − Σ applied, refunded (`DUES_OVERPAYMENT`). */
  readonly excessPaise: number;
  readonly fundings: readonly CreditFunding[];
  /** Total outstanding of the planned items after the payment. */
  readonly outstandingAfterPaise: number;
}

export function planAllocation(
  paidPaise: number,
  items: readonly PlanItem[],
  credits: readonly PlanCredit[],
): AllocationPlan {
  let remaining = paidPaise;
  let e14 = 0;
  let e27 = 0;
  let outstandingAfter = 0;
  const applied: AppliedItem[] = [];
  const paidAfter = new Map<string, { item: PlanItem; paid: number }>();
  for (const item of items) {
    const outstanding = item.amountPaise - item.paidPaise - item.reversedPaise;
    if (outstanding <= 0) continue;
    const take = Math.min(remaining, outstanding);
    outstandingAfter += outstanding - take;
    if (take <= 0) continue;
    remaining -= take;
    applied.push({
      itemId: item.id,
      role: item.role,
      amountPaise: take,
      paidBeforePaise: item.paidPaise,
      writtenOff: item.writtenOff,
    });
    if (item.writtenOff) e27 += take;
    else e14 += take;
    paidAfter.set(item.id, { item, paid: item.paidPaise + take });
  }
  const fundings: CreditFunding[] = [];
  for (const credit of credits) {
    const paid = paidAfter.get(credit.duesItemId);
    if (paid === undefined) continue;
    const target =
      paid.paid >= paid.item.amountPaise
        ? credit.amountPaise
        : Math.floor((credit.amountPaise * paid.paid) / paid.item.amountPaise);
    const increment = Math.min(target, credit.amountPaise) - credit.fundedPaise;
    if (increment <= 0) continue;
    const fundedAfter = credit.fundedPaise + increment;
    fundings.push({
      credit,
      amountPaise: increment,
      fundedAfterPaise: fundedAfter,
      statusAfter: fundedAfter >= credit.amountPaise ? 'FUNDED' : 'PARTIALLY_FUNDED',
      revival: paid.item.writtenOff,
    });
  }
  return {
    applied,
    e14Paise: e14,
    e27Paise: e27,
    excessPaise: remaining,
    fundings,
    outstandingAfterPaise: outstandingAfter,
  };
}
