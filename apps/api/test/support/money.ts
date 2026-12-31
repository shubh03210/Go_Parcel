// Test-only dues seeding (money spec §4.4; Plan P5 exit): calls the real contract `MoneyLedger.postDuesCharge` with
// E23-shaped lines (arch §8.5.4: Dr sender_dues_receivable F; Cr missed_handover_fee_revenue (F − S); Cr
// traveler_earnings_contingent S). Never exposed over HTTP.
import type { DuesChargeResult, MoneyLedger } from '../../src/modules/money/contracts/index.js';
import type { Db } from '../../src/platform/db/index.js';

export interface SeedDues {
  readonly senderId: string;
  readonly feePaise: number;
  /** The traveler's contingent share S (an OPEN contingent credit); omitted = no share. */
  readonly traveler?: { readonly id: string; readonly sharePaise: number };
  readonly bookingId?: string;
}

export function seedSenderDues(
  db: Db,
  ledger: MoneyLedger,
  seed: SeedDues,
): Promise<DuesChargeResult> {
  const share = seed.traveler?.sharePaise ?? 0;
  const revenue = seed.feePaise - share;
  return db.tx(() =>
    ledger.postDuesCharge({
      rule: 'E23',
      personId: seed.senderId,
      role: 'SENDER',
      source: 'MISSED_HANDOVER_FEE',
      ...(seed.bookingId === undefined ? {} : { bookingId: seed.bookingId }),
      amountPaise: seed.feePaise,
      creditLines:
        revenue > 0 ? [{ account: 'missed_handover_fee_revenue', amountPaise: -revenue }] : [],
      ...(seed.traveler === undefined
        ? {}
        : { contingent: { travelerId: seed.traveler.id, amountPaise: seed.traveler.sharePaise } }),
      cause: { type: 'test', id: null },
      actor: { type: 'SYSTEM', id: '00000000-0000-0000-0000-000000000000' },
    }),
  );
}

export interface SeedTravelerDues {
  readonly travelerId: string;
  readonly amountPaise: number;
  /** Default CASH_COMMISSION; `COMPENSATION_RECOVERY` for the traveler write-off rule (money spec §10.7). */
  readonly source?: 'CASH_COMMISSION' | 'COMPENSATION_RECOVERY';
  readonly bookingId?: string;
}

/**
 * Test-only traveler dues (money spec §4.4) through the real contract, E8-shaped (arch §8.5.4: Dr
 * traveler_dues_receivable C; Cr commission_revenue C). The source only labels the item.
 */
export function seedTravelerDues(
  db: Db,
  ledger: MoneyLedger,
  seed: SeedTravelerDues,
): Promise<DuesChargeResult> {
  return db.tx(() =>
    ledger.postDuesCharge({
      rule: 'E8',
      personId: seed.travelerId,
      role: 'TRAVELER',
      source: seed.source ?? 'CASH_COMMISSION',
      ...(seed.bookingId === undefined ? {} : { bookingId: seed.bookingId }),
      amountPaise: seed.amountPaise,
      creditLines: [{ account: 'commission_revenue', amountPaise: -seed.amountPaise }],
      cause: { type: 'test', id: null },
      actor: { type: 'SYSTEM', id: '00000000-0000-0000-0000-000000000000' },
    }),
  );
}
