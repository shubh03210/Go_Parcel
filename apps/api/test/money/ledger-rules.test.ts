// Ledger rule builders, journal validation and the Money helper (Plan P5-02; money spec §4.1–§4.3; arch §8.5.4;
// TRD TD-06). T-LDG-05: the lines and sums of every rule P5 posts — E1, E4, E4f, E10, E11, E14 (with overpayment),
// E15, E21, E22 ×2, E24 (both signs), E26, E27 (s > 0 and s = 0). Pure; the database side is in ledger.test.ts.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  InvalidPostingError,
  type LedgerLine,
  validateJournal,
} from '../../src/modules/money/ledger/domain/lines.js';
import { Money, MoneyError } from '../../src/modules/money/ledger/domain/money.js';
import {
  e10RefundRequested,
  e11RefundSucceeded,
  e14DuesPaid,
  e15ContingentFunded,
  e1Capture,
  e21TravelerWriteOff,
  e22ReserveFund,
  e22ReserveTopUp,
  e24Unmatched,
  e26SenderWriteOff,
  e27LinkRecovery,
  e4fProviderFee,
  e4PlatformShare,
  type RuleJournal,
} from '../../src/modules/money/ledger/domain/rules.js';

const BOOKING = randomUUID();
const SENDER = randomUUID();
const TRAVELER = randomUUID();
const TRAVELER_2 = randomUUID();

/** `account[:party|booking] amount` per line, for readable expectations. */
const show = (j: RuleJournal): string[] =>
  j.lines.map((l) => {
    const where = l.partyId ?? l.bookingId;
    const tag =
      where === undefined
        ? ''
        : `:${{ [BOOKING]: 'b', [SENDER]: 's', [TRAVELER]: 't', [TRAVELER_2]: 't2' }[where] ?? '?'}`;
    return `${l.account}${tag} ${String(l.amountPaise)}`;
  });

/** Every built journal is valid for the posting API (rule, ≥ 2 lines, Σ = 0, scopes). */
const valid = (j: RuleJournal): RuleJournal => {
  validateJournal(j.rule, j.lines);
  return j;
};

describe('ledger rule builders (P5-02)', () => {
  it('T-LDG-05: E1, E4, E4f, E10, E11 lines and sums', () => {
    expect(show(valid(e1Capture({ bookingId: BOOKING, pricePaise: 50_000 })))).toEqual([
      'provider_escrow:b 50000',
      'customer_funds_held:b -50000',
    ]);
    const e4 = valid(
      e4PlatformShare({ bookingId: BOOKING, commissionPaise: 7_500, gstPaise: 1_350 }),
    );
    expect(e4.rule).toBe('E4');
    expect(show(e4)).toEqual(['provider_merchant_balance 8850', 'provider_escrow:b -8850']);
    expect(
      show(valid(e4fProviderFee({ feePaise: 1_000, from: 'ESCROW', bookingId: BOOKING }))),
    ).toEqual(['gateway_fees 1000', 'provider_escrow:b -1000']);
    expect(show(valid(e4fProviderFee({ feePaise: 1_000, from: 'ESCROW' })))).toEqual([
      'gateway_fees 1000',
      'provider_escrow -1000',
    ]);
    expect(show(valid(e4fProviderFee({ feePaise: 30, from: 'MERCHANT' })))).toEqual([
      'gateway_fees 30',
      'provider_merchant_balance -30',
    ]);
    expect(show(valid(e10RefundRequested({ bookingId: BOOKING, refundPaise: 20_000 })))).toEqual([
      'customer_funds_held:b 20000',
      'refunds_in_transit -20000',
    ]);
    expect(
      show(
        valid(e11RefundSucceeded({ refundPaise: 20_000, source: 'ONLINE', bookingId: BOOKING })),
      ),
    ).toEqual(['refunds_in_transit 20000', 'provider_escrow:b -20000']);
    expect(
      show(valid(e11RefundSucceeded({ refundPaise: 500, source: 'DUES_OVERPAYMENT' }))),
    ).toEqual(['refunds_in_transit 500', 'provider_merchant_balance -500']);
  });

  it('T-LDG-05: E14 under, exact and over payment (overpayment to refunds_in_transit), split by role oldest first', () => {
    const owed = [
      { role: 'SENDER' as const, amountPaise: 3_000 },
      { role: 'TRAVELER' as const, amountPaise: 2_000 },
      { role: 'SENDER' as const, amountPaise: 1_000 },
    ];
    // Under: 4 000 covers the first sender item and half the traveler item.
    expect(show(valid(e14DuesPaid({ personId: SENDER, paidPaise: 4_000, owed })))).toEqual([
      'provider_merchant_balance 4000',
      'sender_dues_receivable:s -3000',
      'traveler_dues_receivable:s -1000',
    ]);
    // Exact.
    expect(show(valid(e14DuesPaid({ personId: SENDER, paidPaise: 6_000, owed })))).toEqual([
      'provider_merchant_balance 6000',
      'sender_dues_receivable:s -4000',
      'traveler_dues_receivable:s -2000',
    ]);
    // Over: A − O = 1 500 is refunded (M8 → E11).
    const over = valid(e14DuesPaid({ personId: SENDER, paidPaise: 7_500, owed }));
    expect(over.rule).toBe('E14');
    expect(show(over)).toEqual([
      'provider_merchant_balance 7500',
      'sender_dues_receivable:s -4000',
      'traveler_dues_receivable:s -2000',
      'refunds_in_transit -1500',
    ]);
  });

  it('T-LDG-05: E15, E21, E22 ×2 lines and sums', () => {
    expect(show(valid(e15ContingentFunded({ travelerId: TRAVELER, fundedPaise: 333 })))).toEqual([
      'traveler_earnings_contingent:t 333',
      'traveler_earnings_payable:t -333',
    ]);
    expect(show(valid(e21TravelerWriteOff({ travelerId: TRAVELER, amountPaise: 900 })))).toEqual([
      'bad_debt_expense 900',
      'traveler_dues_receivable:t -900',
    ]);
    const fund = valid(e22ReserveFund({ amountPaise: 1_000_000 }));
    const topUp = valid(e22ReserveTopUp({ amountPaise: 250_000 }));
    expect([fund.rule, topUp.rule]).toEqual(['E22', 'E22']);
    expect(show(fund)).toEqual(['bank_reserve 1000000', 'owner_funding -1000000']);
    expect(show(topUp)).toEqual(['provider_merchant_balance 250000', 'bank_reserve -250000']);
  });

  it('T-LDG-05: E24 both signs on the global escrow row or the merchant balance', () => {
    expect(show(valid(e24Unmatched({ amountPaise: 1_200, holder: 'ESCROW' })))).toEqual([
      'provider_escrow 1200',
      'suspense -1200',
    ]);
    expect(show(valid(e24Unmatched({ amountPaise: -700, holder: 'MERCHANT' })))).toEqual([
      'provider_merchant_balance -700',
      'suspense 700',
    ]);
    expect(() => e24Unmatched({ amountPaise: 0, holder: 'ESCROW' })).toThrow(InvalidPostingError);
  });

  it('T-LDG-05: E26 with and without contingent shares', () => {
    expect(
      show(
        valid(
          e26SenderWriteOff({
            senderId: SENDER,
            amountPaise: 10_000,
            contingent: [{ travelerId: TRAVELER, amountPaise: 4_000 }],
          }),
        ),
      ),
    ).toEqual([
      'bad_debt_expense 6000',
      'traveler_earnings_contingent:t 4000',
      'sender_dues_receivable:s -10000',
    ]);
    expect(
      show(valid(e26SenderWriteOff({ senderId: SENDER, amountPaise: 10_000, contingent: [] }))),
    ).toEqual(['bad_debt_expense 10000', 'sender_dues_receivable:s -10000']);
    expect(() =>
      e26SenderWriteOff({
        senderId: SENDER,
        amountPaise: 100,
        contingent: [{ travelerId: TRAVELER, amountPaise: 101 }],
      }),
    ).toThrow(InvalidPostingError);
  });

  it('T-LDG-05: E27 link form with s > 0 and s = 0', () => {
    expect(
      show(
        valid(
          e27LinkRecovery({
            paidPaise: 10_000,
            revived: [
              { travelerId: TRAVELER, amountPaise: 3_000 },
              { travelerId: TRAVELER_2, amountPaise: 1_000 },
            ],
          }),
        ),
      ),
    ).toEqual([
      'provider_merchant_balance 10000',
      'bad_debt_recovery -6000',
      'traveler_earnings_payable:t -3000',
      'traveler_earnings_payable:t2 -1000',
    ]);
    const traveler = valid(e27LinkRecovery({ paidPaise: 2_500, revived: [] }));
    expect(traveler.rule).toBe('E27');
    expect(show(traveler)).toEqual(['provider_merchant_balance 2500', 'bad_debt_recovery -2500']);
    expect(() =>
      e27LinkRecovery({ paidPaise: 100, revived: [{ travelerId: TRAVELER, amountPaise: 200 }] }),
    ).toThrow(InvalidPostingError);
  });

  it('T-LDG-04: the posting API refuses a scope mismatch, an unbalanced or one-line journal and a zero line', () => {
    const line = (
      l: Partial<LedgerLine> & Pick<LedgerLine, 'account' | 'amountPaise'>,
    ): LedgerLine => l;
    const refuse = (rule: string, lines: LedgerLine[], message: RegExp) => {
      expect(() => {
        validateJournal(rule, lines);
      }).toThrow(message);
    };
    refuse(
      'E4',
      [
        line({ account: 'provider_merchant_balance', partyId: SENDER, amountPaise: 1 }),
        line({ account: 'provider_escrow', bookingId: BOOKING, amountPaise: -1 }),
      ],
      /global account/,
    );
    refuse(
      'E15',
      [
        line({ account: 'traveler_earnings_contingent', amountPaise: 1 }),
        line({ account: 'traveler_earnings_payable', partyId: TRAVELER, amountPaise: -1 }),
      ],
      /needs a party/,
    );
    refuse(
      'E15',
      [
        line({
          account: 'traveler_earnings_contingent',
          partyId: TRAVELER,
          bookingId: BOOKING,
          amountPaise: 1,
        }),
        line({ account: 'traveler_earnings_payable', partyId: TRAVELER, amountPaise: -1 }),
      ],
      /not per booking/,
    );
    refuse(
      'E10',
      [
        line({ account: 'customer_funds_held', amountPaise: 1 }),
        line({ account: 'refunds_in_transit', amountPaise: -1 }),
      ],
      /needs a booking/,
    );
    refuse(
      'E1',
      [
        line({ account: 'provider_escrow', bookingId: BOOKING, partyId: SENDER, amountPaise: 1 }),
        line({ account: 'customer_funds_held', bookingId: BOOKING, amountPaise: -1 }),
      ],
      /not per party/,
    );
    refuse(
      'E1',
      [
        line({ account: 'suspense', amountPaise: 0 }),
        line({ account: 'bank_operating', amountPaise: 0 }),
      ],
      /non-zero/,
    );
    refuse(
      'E1',
      [
        line({ account: 'suspense', amountPaise: 2 }),
        line({ account: 'bank_operating', amountPaise: -1 }),
      ],
      /sum to 1/,
    );
    refuse(
      'E1',
      [
        line({ account: 'suspense', amountPaise: 0.5 }),
        line({ account: 'bank_operating', amountPaise: -0.5 }),
      ],
      /integer/,
    );
    refuse('E1', [line({ account: 'suspense', amountPaise: 1 })], /at least two/);
    refuse(
      'E16',
      [
        line({ account: 'suspense', amountPaise: 1 }),
        line({ account: 'bank_operating', amountPaise: -1 }),
      ],
      /unknown rule/,
    );
  });

  it('Money helper: integer paise only, half-up percentages, proportions rounded down', () => {
    expect(Money.add(1, 2, -3)).toBe(0);
    expect(Money.subtract(5, 7)).toBe(-2);
    expect(Money.percentHalfUp(50_000, 1_500)).toBe(7_500);
    // 18 %: of 75 = 13.5 → 14 and of 25 = 4.5 → 5 (half up); of 2 = 0.36 → 0.
    expect(Money.percentHalfUp(75, 1_800)).toBe(14);
    expect(Money.percentHalfUp(25, 1_800)).toBe(5);
    expect(Money.percentHalfUp(2, 1_800)).toBe(0);
    // Large amounts keep precision (BigInt products).
    expect(Money.percentHalfUp(9_000_000_000_000, 9_999)).toBe(8_999_100_000_000);
    expect(Money.proportionDown(1_000, 1, 3)).toBe(333);
    expect(Money.proportionDown(1_000, 2, 3)).toBe(666);
    expect(Money.proportionDown(1_000, 3, 3)).toBe(1_000);
    expect(() => Money.add(0.1, 0.2)).toThrow(MoneyError);
    expect(() => Money.proportionDown(10, 4, 3)).toThrow(MoneyError);
    expect(() => Money.assertPositive(0)).toThrow(MoneyError);
    expect(() => Money.add(Number.MAX_SAFE_INTEGER, 1)).toThrow(MoneyError);
  });
});
