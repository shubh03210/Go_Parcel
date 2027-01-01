// Cash confirmations (PAY-003/004; money spec §4.6; custody spec §6.1, OP-3, OP-5; P6-03). The traveler's "Cash ₹X
// received" tap records the row in its own transaction (rank 10.1 insert); pickup / delivery of a cash or COD booking
// lock it (rank 10.1) before the code is checked. No posting here: E8 / E9 follow at verification.
import type { CashStage } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Money } from '../../ledger/domain/money.js';
import {
  type CashConfirmationRow,
  cashConfirmationOf,
  insertCashConfirmation,
} from '../infrastructure/cash.sql.js';

export interface CashConfirmationInput {
  readonly deliveryId: string;
  readonly stage: CashStage;
  readonly amountPaise: number;
  readonly confirmedBy: string;
}

export interface CashConfirmationView {
  readonly confirmationId: string;
  readonly deliveryId: string;
  readonly stage: CashStage;
  readonly amountPaise: number;
  readonly confirmedBy: string;
  readonly confirmedAt: Date;
  readonly disputed: boolean;
}

const view = (row: CashConfirmationRow): CashConfirmationView => ({
  confirmationId: row.id,
  deliveryId: row.delivery_id,
  stage: row.stage,
  amountPaise: row.amount_paise,
  confirmedBy: row.confirmed_by_user_id,
  confirmedAt: row.created_at,
  disputed: row.disputed_at !== null,
});

@Injectable()
export class CashConfirmations {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Inserts the confirmation; a repeat returns the existing row with `created: false`. */
  async record(
    input: CashConfirmationInput,
  ): Promise<CashConfirmationView & { readonly created: boolean }> {
    Money.assertPositive(input.amountPaise);
    return this.db.tx(async () => {
      const [inserted] = await this.db.query(
        insertCashConfirmation,
        uuidv7(),
        this.clock.now(),
        input.deliveryId,
        input.stage,
        input.amountPaise,
        input.confirmedBy,
      );
      if (inserted !== undefined) return { ...view(inserted), created: true };
      const [existing] = await this.db.query(cashConfirmationOf, input.deliveryId, input.stage);
      if (existing === undefined) throw new Error('cash confirmation vanished after a conflict');
      return { ...view(existing), created: false };
    });
  }

  /** The confirmation locked at rank 10.1 and re-read, or null when the traveler has not confirmed. */
  /** The confirmation of a delivery stage without a lock (the recipient page, custody spec §10.3), or null. */
  async get(deliveryId: string, stage: CashStage): Promise<CashConfirmationView | null> {
    const [found] = await this.db.query(cashConfirmationOf, deliveryId, stage);
    return found === undefined ? null : view(found);
  }

  async lock(deliveryId: string, stage: CashStage): Promise<CashConfirmationView | null> {
    return this.db.tx(async () => {
      const [found] = await this.db.query(cashConfirmationOf, deliveryId, stage);
      if (found === undefined) return null;
      await this.db.lockSet([{ table: 'pay_cash_confirmation', keys: [found.id] }]);
      const [locked] = await this.db.query(cashConfirmationOf, deliveryId, stage);
      return locked === undefined ? null : view(locked);
    });
  }
}
