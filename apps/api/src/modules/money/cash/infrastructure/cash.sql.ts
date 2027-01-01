// Cash confirmations (schema §6.1; money spec §4.6; custody spec §6.1, OP-3; P6-03). UNIQUE `(delivery_id, stage)`.
import type { CashStage } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface CashConfirmationRow {
  id: string;
  delivery_id: string;
  stage: CashStage;
  amount_paise: number;
  confirmed_by_user_id: string;
  created_at: Date;
  disputed_at: Date | null;
}

const COLUMNS = `id::text, delivery_id::text, stage, amount_paise, confirmed_by_user_id::text, created_at, disputed_at`;

/** $1 id, $2 now, $3 delivery, $4 stage, $5 amount, $6 confirmed by. A repeat inserts nothing. */
export const insertCashConfirmation = defineSql<
  [string, Date, string, CashStage, number, string],
  CashConfirmationRow
>(`
  INSERT INTO app.pay_cash_confirmation
    (id, created_at, updated_at, delivery_id, stage, amount_paise, confirmed_by_user_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6::uuid)
  ON CONFLICT (delivery_id, stage) DO NOTHING
  RETURNING ${COLUMNS}`);

export const cashConfirmationOf = defineSql<[string, CashStage], CashConfirmationRow>(`
  SELECT ${COLUMNS} FROM app.pay_cash_confirmation WHERE delivery_id = $1::uuid AND stage = $2`);
