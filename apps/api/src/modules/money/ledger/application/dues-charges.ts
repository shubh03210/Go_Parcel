// Dues charge entry point (money spec §4.4; arch §8.5.4 E8, E9, E13, E17, E20, E23, E25; BR-38): the one way dues
// are created. On the caller's transaction: the journal (Dr `<role>_dues_receivable` of the person; the caller's
// other lines; Cr traveler_earnings_contingent of the traveler for a contingent share), then the dues item (rank 16)
// and the optional OPEN contingent credit (rank 17) referencing it, then the party balances (rank 18, last), and the
// outbox events `money.dues.changed` and `money.dues.item_created`.
import type { ActorType, DuesRole, DuesSource, LedgerRule } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { credit, debit, InvalidPostingError, type LedgerLine } from '../domain/lines.js';
import { Money } from '../domain/money.js';
import { FyGross } from '../../tax/application/fy-gross.js';
import { insertContingentCredit, insertDuesItem } from '../infrastructure/ledger.sql.js';
import { Ledger } from './ledger.js';

/** The rules that create a dues item (arch §8.5.4) and the role whose receivable each one debits. */
export const DUES_CHARGE_RULES = {
  E8: 'TRAVELER',
  E9: 'TRAVELER',
  E13: 'SENDER',
  E17: 'TRAVELER',
  E20: 'TRAVELER',
  E23: 'SENDER',
  E25: 'SENDER',
} as const satisfies Partial<Record<LedgerRule, DuesRole>>;
export type DuesChargeRule = keyof typeof DUES_CHARGE_RULES;

/** Rules with a traveler's contingent share (BR-38): E13, E23, E25. */
const CONTINGENT_RULES: ReadonlySet<DuesChargeRule> = new Set(['E13', 'E23', 'E25']);

export interface DuesChargeInput {
  readonly rule: DuesChargeRule;
  readonly personId: string;
  readonly role: DuesRole;
  readonly source: DuesSource;
  readonly bookingId?: string;
  /** The dues item amount = the receivable debit. */
  readonly amountPaise: number;
  /**
   * The journal's other lines, signed (credit −, debit +), built by the caller's rule builder: e.g. E8 Cr
   * commission_revenue C, Cr gst_payable G; E17 also Dr compensation_expense X. Without the receivable debit and the
   * contingent credit, which this entry point adds.
   */
  readonly creditLines: readonly LedgerLine[];
  /** The traveler's contingent share S (E13, E23) or E (E25): an OPEN `ldg_contingent_credit`. */
  readonly contingent?: { readonly travelerId: string; readonly amountPaise: number };
  readonly cause: { readonly type: string; readonly id: string | null };
  readonly actor: { readonly type: ActorType; readonly id: string | null };
  /**
   * An earning event of the charged traveler (E8 cash pickup, E9 COD delivery; money spec §4.6, custody spec OP-6):
   * `amountPaise` (the earning E) is added to `pay_person_fy_gross` of `personId` for the FY of `at`, inside the
   * journal's window (rank 17.5, before the party balances).
   */
  readonly grossEarning?: { readonly amountPaise: number; readonly at: Date };
}

export interface DuesChargeResult {
  readonly duesItemId: string;
  readonly journalEntryId: string;
  readonly contingentCreditId: string | null;
}

const RECEIVABLE = {
  SENDER: 'sender_dues_receivable',
  TRAVELER: 'traveler_dues_receivable',
} as const;

@Injectable()
export class DuesCharges {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly ledger: Ledger,
    private readonly outbox: Outbox,
    private readonly fyGross: FyGross,
  ) {}

  async post(input: DuesChargeInput): Promise<DuesChargeResult> {
    if (!(input.rule in DUES_CHARGE_RULES))
      throw new InvalidPostingError(`${input.rule} creates no dues`);
    if (DUES_CHARGE_RULES[input.rule] !== input.role) {
      throw new InvalidPostingError(
        `${input.rule} charges ${DUES_CHARGE_RULES[input.rule]} dues, not ${input.role}`,
      );
    }
    if (input.contingent !== undefined && !CONTINGENT_RULES.has(input.rule)) {
      throw new InvalidPostingError(`${input.rule} has no contingent share`);
    }
    Money.assertPositive(input.amountPaise);
    const lines: LedgerLine[] = [
      debit(RECEIVABLE[input.role], input.amountPaise, { partyId: input.personId }),
      ...input.creditLines,
    ];
    if (input.contingent !== undefined) {
      lines.push(
        credit('traveler_earnings_contingent', input.contingent.amountPaise, {
          partyId: input.contingent.travelerId,
        }),
      );
    }
    const duesItemId = uuidv7();
    const contingentCreditId = input.contingent === undefined ? null : uuidv7();
    return this.db.tx(async () => {
      const journalEntryId = await this.ledger.post(
        {
          rule: input.rule,
          cause: input.cause,
          actor: input.actor,
          occurredAt: this.clock.now(),
          lines,
        },
        {
          beforeBalances: async (journalId) => {
            const now = this.clock.now();
            await this.db.execute(
              insertDuesItem,
              duesItemId,
              now,
              input.personId,
              input.role,
              input.source,
              input.bookingId ?? null,
              input.amountPaise,
              journalId,
            );
            if (input.contingent !== undefined && contingentCreditId !== null) {
              await this.db.execute(
                insertContingentCredit,
                contingentCreditId,
                now,
                input.contingent.travelerId,
                duesItemId,
                input.bookingId ?? null,
                input.contingent.amountPaise,
              );
            }
            if (input.grossEarning !== undefined) {
              await this.fyGross.add(
                input.personId,
                input.grossEarning.amountPaise,
                input.grossEarning.at,
              );
            }
          },
        },
      );
      await this.outbox.emit({
        name: 'money.dues.changed',
        aggregateType: 'ldg_dues_item',
        aggregateId: duesItemId,
        payload: { personId: input.personId },
      });
      await this.outbox.emit({
        name: 'money.dues.item_created',
        aggregateType: 'ldg_dues_item',
        aggregateId: duesItemId,
        payload: {
          personId: input.personId,
          duesItemId,
          role: input.role,
          source: input.source,
          amountPaise: input.amountPaise,
        },
      });
      return { duesItemId, journalEntryId, contingentCreditId };
    });
  }
}
