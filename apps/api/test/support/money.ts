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
