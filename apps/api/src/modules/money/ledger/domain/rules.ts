// Rule builders (money spec §4.3; arch §8.5.4 is the source of every line): one pure function per posting rule,
// returning the rule code and its signed lines (debit +, credit −) for the given amounts and parties. P5 builds the
// rules P5 posts — E1, E4, E4f, E10, E11, E14, E15, E21, E22 (fund and top-up), E24, E26, E27 (link form); the
// remaining rules are added by the tasks that post them. Zero-amount lines are left out (a posting is never 0), so a
// rule whose optional part is 0 (E14 without overpayment, E27 with s = 0) has fewer lines.
import type { DuesRole, LedgerRule } from '@goparcel/contracts';
import { credit, debit, InvalidPostingError, type LedgerLine } from './lines.js';
import { Money } from './money.js';

export interface RuleJournal {
  readonly rule: LedgerRule;
  readonly lines: readonly LedgerLine[];
}

const journal = (rule: LedgerRule, lines: readonly (LedgerLine | null)[]): RuleJournal => ({
  rule,
  lines: lines.filter((l): l is LedgerLine => l !== null),
});

/** A credit line, or nothing when the amount is 0. */
const creditIf = (
  account: LedgerLine['account'],
  amountPaise: number,
  where: Pick<LedgerLine, 'partyId' | 'bookingId'> = {},
): LedgerLine | null =>
  Money.assertNonNegative(amountPaise) === 0 ? null : credit(account, amountPaise, where);

const debitIf = (
  account: LedgerLine['account'],
  amountPaise: number,
  where: Pick<LedgerLine, 'partyId' | 'bookingId'> = {},
): LedgerLine | null =>
  Money.assertNonNegative(amountPaise) === 0 ? null : debit(account, amountPaise, where);

const duesReceivable = (role: DuesRole): LedgerLine['account'] =>
  role === 'SENDER' ? 'sender_dues_receivable' : 'traveler_dues_receivable';

/** A traveler's share of a dues item or of a revival (E26, E27). */
export interface TravelerShare {
  readonly travelerId: string;
  readonly amountPaise: number;
}

/** E1 online capture: Dr provider_escrow P; Cr customer_funds_held P (both the booking's). */
export function e1Capture(input: { bookingId: string; pricePaise: number }): RuleJournal {
  const at = { bookingId: input.bookingId };
  return journal('E1', [
    debit('provider_escrow', input.pricePaise, at),
    credit('customer_funds_held', input.pricePaise, at),
  ]);
}

/** E4 platform share released: Dr provider_merchant_balance (C + G); Cr provider_escrow (C + G) of the booking. */
export function e4PlatformShare(input: {
  bookingId: string;
  commissionPaise: number;
  gstPaise: number;
}): RuleJournal {
  const share = Money.add(
    Money.assertNonNegative(input.commissionPaise),
    Money.assertNonNegative(input.gstPaise),
  );
  return journal('E4', [
    debit('provider_merchant_balance', share),
    credit('provider_escrow', share, { bookingId: input.bookingId }),
  ]);
}

/**
 * E4 of a release instruction DONE (money spec §8.3, §9): the instruction's amount (C + G for PLATFORM_SHARE, the
 * retained fee for RETAINED), lines as `e4PlatformShare`.
 */
export function e4Release(input: { bookingId: string; amountPaise: number }): RuleJournal {
  return e4PlatformShare({
    bookingId: input.bookingId,
    commissionPaise: input.amountPaise,
    gstPaise: 0,
  });
}

/**
 * E4f provider fee F: Dr gateway_fees F; Cr provider_escrow F (where the provider took it from escrow: the booking's
 * row, or the global row when unmatched) or provider_merchant_balance F.
 */
export function e4fProviderFee(
  input: { feePaise: number } & ({ from: 'ESCROW'; bookingId?: string } | { from: 'MERCHANT' }),
): RuleJournal {
  const from =
    input.from === 'MERCHANT'
      ? credit('provider_merchant_balance', input.feePaise)
      : credit(
          'provider_escrow',
          input.feePaise,
          input.bookingId === undefined ? {} : { bookingId: input.bookingId },
        );
  return journal('E4f', [debit('gateway_fees', input.feePaise), from]);
}

/** E10 online refund requested (full or partial) R: Dr customer_funds_held R (booking); Cr refunds_in_transit R. */
export function e10RefundRequested(input: { bookingId: string; refundPaise: number }): RuleJournal {
  return journal('E10', [
    debit('customer_funds_held', input.refundPaise, { bookingId: input.bookingId }),
    credit('refunds_in_transit', input.refundPaise),
  ]);
}

/**
 * E11 refund succeeded R: Dr refunds_in_transit R; Cr provider_escrow R of the booking (online refund) or
 * provider_merchant_balance R (dues overpayment refund, M8).
 */
export function e11RefundSucceeded(
  input: { refundPaise: number } & (
    { source: 'ONLINE'; bookingId: string } | { source: 'DUES_OVERPAYMENT' }
  ),
): RuleJournal {
  const from =
    input.source === 'ONLINE'
      ? credit('provider_escrow', input.refundPaise, { bookingId: input.bookingId })
      : credit('provider_merchant_balance', input.refundPaise);
  return journal('E11', [debit('refunds_in_transit', input.refundPaise), from]);
}

/**
 * E14 dues paid by link, amount A, owed O (dues not written off): Dr provider_merchant_balance A; Cr
 * dues_receivable min(A, O); Cr refunds_in_transit (A − O) if A > O. `owed` lists the person's outstanding dues not
 * written off in allocation order (oldest item first, arch §8.5.4 allocation rule), so a payment covering both roles
 * is split by item; lines of one role are summed. Written-off dues are paid through E27, never here.
 */
export function e14DuesPaid(input: {
  personId: string;
  paidPaise: number;
  owed: readonly { role: DuesRole; amountPaise: number }[];
}): RuleJournal {
  let remaining = Money.assertPositive(input.paidPaise, 'paidPaise');
  const applied: Record<DuesRole, number> = { SENDER: 0, TRAVELER: 0 };
  for (const item of input.owed) {
    const take = Money.min(remaining, Money.assertNonNegative(item.amountPaise));
    applied[item.role] = Money.add(applied[item.role], take);
    remaining = Money.subtract(remaining, take);
  }
  const at = { partyId: input.personId };
  return journal('E14', [
    debit('provider_merchant_balance', input.paidPaise),
    creditIf(duesReceivable('SENDER'), applied.SENDER, at),
    creditIf(duesReceivable('TRAVELER'), applied.TRAVELER, at),
    creditIf('refunds_in_transit', remaining),
  ]);
}

/** E15 contingent credit funded s: Dr traveler_earnings_contingent s; Cr traveler_earnings_payable s (traveler). */
export function e15ContingentFunded(input: {
  travelerId: string;
  fundedPaise: number;
}): RuleJournal {
  const at = { partyId: input.travelerId };
  return journal('E15', [
    debit('traveler_earnings_contingent', input.fundedPaise, at),
    credit('traveler_earnings_payable', input.fundedPaise, at),
  ]);
}

/** E21 traveler dues written off: Dr bad_debt_expense; Cr traveler_dues_receivable (traveler). */
export function e21TravelerWriteOff(input: {
  travelerId: string;
  amountPaise: number;
}): RuleJournal {
  return journal('E21', [
    debit('bad_debt_expense', input.amountPaise),
    credit('traveler_dues_receivable', input.amountPaise, { partyId: input.travelerId }),
  ]);
}

/** E22 reserve, owner funds it: Dr bank_reserve; Cr owner_funding. */
export function e22ReserveFund(input: { amountPaise: number }): RuleJournal {
  return journal('E22', [
    debit('bank_reserve', input.amountPaise),
    credit('owner_funding', input.amountPaise),
  ]);
}

/** E22 reserve top-up to the merchant balance (M10): Dr provider_merchant_balance; Cr bank_reserve. */
export function e22ReserveTopUp(input: { amountPaise: number }): RuleJournal {
  return journal('E22', [
    debit('provider_merchant_balance', input.amountPaise),
    credit('bank_reserve', input.amountPaise),
  ]);
}

/**
 * E24 unmatched provider money d (signed): Dr provider_escrow (global row) or provider_merchant_balance d; Cr
 * suspense d. A negative d (the provider holds less than the ledger) turns both lines round.
 */
export function e24Unmatched(input: {
  amountPaise: number;
  holder: 'ESCROW' | 'MERCHANT';
}): RuleJournal {
  const d = Money.assert(input.amountPaise);
  if (d === 0) throw new InvalidPostingError('E24 needs a non-zero amount');
  const holder = input.holder === 'ESCROW' ? 'provider_escrow' : 'provider_merchant_balance';
  return journal('E24', [
    { account: holder, amountPaise: d },
    { account: 'suspense', amountPaise: Money.negate(d) },
  ]);
}

/**
 * E26 sender dues written off (PD-35), F with linked contingent S: Dr bad_debt_expense (F − S); Dr
 * traveler_earnings_contingent S (each linked traveler's unfunded share); Cr sender_dues_receivable F.
 */
export function e26SenderWriteOff(input: {
  senderId: string;
  amountPaise: number;
  contingent: readonly TravelerShare[];
}): RuleJournal {
  const shares = input.contingent.map((s) => Money.assertNonNegative(s.amountPaise));
  const s = Money.add(...shares);
  const expense = Money.subtract(Money.assertPositive(input.amountPaise), s);
  if (expense < 0)
    throw new InvalidPostingError('E26: contingent share exceeds the written-off amount');
  return journal('E26', [
    debitIf('bad_debt_expense', expense),
    ...input.contingent.map((c) =>
      debitIf('traveler_earnings_contingent', c.amountPaise, { partyId: c.travelerId }),
    ),
    credit('sender_dues_receivable', input.amountPaise, { partyId: input.senderId }),
  ]);
}

/**
 * E27 payment after write-off, link form, A reviving lapsed credits s (s = 0 for traveler dues): Dr
 * provider_merchant_balance A; Cr bad_debt_recovery (A − s); Cr traveler_earnings_payable s (each revived traveler).
 * The netting form belongs to the payout run (P8).
 */
export function e27LinkRecovery(input: {
  paidPaise: number;
  revived: readonly TravelerShare[];
}): RuleJournal {
  const s = Money.add(...input.revived.map((r) => Money.assertNonNegative(r.amountPaise)));
  const recovery = Money.subtract(Money.assertPositive(input.paidPaise, 'paidPaise'), s);
  if (recovery < 0) throw new InvalidPostingError('E27: revived credits exceed the payment');
  return journal('E27', [
    debit('provider_merchant_balance', input.paidPaise),
    creditIf('bad_debt_recovery', recovery),
    ...input.revived.map((r) =>
      creditIf('traveler_earnings_payable', r.amountPaise, { partyId: r.travelerId }),
    ),
  ]);
}

/**
 * E2 online earning at delivery (arch §8.5.4; money spec §4.6, custody spec §6.3; P6-03): Dr customer_funds_held P
 * (the booking's); Cr traveler_earnings_pending E (the traveler), commission_revenue C, gst_payable G. P = E + C + G.
 */
export function e2OnlineEarning(input: {
  bookingId: string;
  travelerId: string;
  pricePaise: number;
  commissionPaise: number;
  gstPaise: number;
  earningPaise: number;
}): RuleJournal {
  const parts = Money.add(
    Money.assertNonNegative(input.earningPaise),
    Money.assertNonNegative(input.commissionPaise),
    Money.assertNonNegative(input.gstPaise),
  );
  if (parts !== input.pricePaise) {
    throw new InvalidPostingError(
      `E2: price ${String(input.pricePaise)} is not earning + commission + GST (${String(parts)})`,
    );
  }
  return journal('E2', [
    debit('customer_funds_held', input.pricePaise, { bookingId: input.bookingId }),
    creditIf('traveler_earnings_pending', input.earningPaise, { partyId: input.travelerId }),
    creditIf('commission_revenue', input.commissionPaise),
    creditIf('gst_payable', input.gstPaise),
  ]);
}

/**
 * The credit lines of E8 (cash at pickup) and E9 (COD at delivery) for `postDuesCharge` (arch §8.5.4; custody spec
 * §6.2 step 6): Cr commission_revenue C, Cr gst_payable G; the dues item is C + G.
 */
export function cashCommissionLines(input: {
  commissionPaise: number;
  gstPaise: number;
}): LedgerLine[] {
  return [
    creditIf('commission_revenue', input.commissionPaise),
    creditIf('gst_payable', input.gstPaise),
  ].filter((l): l is LedgerLine => l !== null);
}
