// Traveler gross per financial year (arch §8.15; money spec §2.4, §4.6; custody spec OP-5, OP-6; P6-03): the
// withholding hook's input, updated at every earning event (cash pickup, online delivery, COD delivery; P7 outcomes)
// with the traveler's earning E. On the caller's transaction at rank 17.5 — after dues items and contingent credits,
// before the party balances (rank 18) — so the posting contracts call it inside their journal window. Exactly once
// per event because it runs only in the transaction that wins the stage's transition.
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db, defineSql } from '../../../../platform/db/index.js';
import { Money } from '../../ledger/domain/money.js';
import { financialYearIst } from '../domain/fy.js';

/** $1 person, $2 fy, $3 now: the row, created at 0 when missing (a new row waits only on the same key). */
const ensureRow = defineSql<[string, string, Date]>(`
  INSERT INTO app.pay_person_fy_gross (person_id, fy, gross_paise, updated_at)
  VALUES ($1::uuid, $2, 0, $3::timestamptz)
  ON CONFLICT (person_id, fy) DO NOTHING`);

/** $1 person, $2 fy, $3 amount, $4 now. */
const addToGross = defineSql<[string, string, string, Date]>(`
  UPDATE app.pay_person_fy_gross
     SET gross_paise = gross_paise + $3::bigint, updated_at = $4::timestamptz
   WHERE person_id = $1::uuid AND fy = $2`);

@Injectable()
export class FyGross {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Adds `amountPaise` to `(personId, fy(at))`; returns the FY. */
  async add(personId: string, amountPaise: number, at: Date): Promise<string> {
    Money.assertPositive(amountPaise);
    const fy = financialYearIst(at);
    await this.db.tx(async () => {
      const now = this.clock.now();
      await this.db.execute(ensureRow, personId, fy, now);
      await this.db.lockSet([{ table: 'pay_person_fy_gross', keys: [personId] }]);
      await this.db.execute(addToGross, personId, fy, String(amountPaise), now);
    });
    return fy;
  }
}
