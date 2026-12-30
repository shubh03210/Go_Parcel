// Journal lines and their validation (money spec §4.1, §4.2 step 1; arch §8.5.3–§8.5.5). Pure. A line is signed:
// debit +, credit − (schema §6.2 `ldg_posting.amount_paise`).
import {
  LEDGER_ACCOUNTS,
  LEDGER_RULES,
  type LedgerAccountCode,
  type LedgerRule,
} from '@goparcel/contracts';
import { Money } from './money.js';

export interface LedgerLine {
  readonly account: LedgerAccountCode;
  /** PER_PARTY accounts: the person. */
  readonly partyId?: string;
  /** PER_BOOKING accounts: the booking (`provider_escrow` without one = the global row, E24 and E4f). */
  readonly bookingId?: string;
  /** Signed integer paise: debit +, credit −; never 0. */
  readonly amountPaise: number;
}

/** A posting that breaks §4.2 step 1. A programming error of the caller, never a user error. */
export class InvalidPostingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPostingError';
  }
}

/** Accounts whose global row also takes postings (money not yet matched to a booking: E24, E4f). */
const GLOBAL_ROW_ALLOWED: ReadonlySet<LedgerAccountCode> = new Set(['provider_escrow']);

export const debit = (
  account: LedgerAccountCode,
  amountPaise: number,
  where: Pick<LedgerLine, 'partyId' | 'bookingId'> = {},
): LedgerLine => ({ account, ...where, amountPaise: Money.assertPositive(amountPaise) });

export const credit = (
  account: LedgerAccountCode,
  amountPaise: number,
  where: Pick<LedgerLine, 'partyId' | 'bookingId'> = {},
): LedgerLine => ({
  account,
  ...where,
  amountPaise: Money.negate(Money.assertPositive(amountPaise)),
});

/** True when the line's account keeps a party balance (a per-party or per-booking row; arch §8.5.5). */
export const isSubLedger = (line: Pick<LedgerLine, 'partyId' | 'bookingId'>): boolean =>
  line.partyId !== undefined || line.bookingId !== undefined;

/** The account's scope matches the line (money spec §4.1). */
export function scopeError(line: LedgerLine): string | null {
  const def = LEDGER_ACCOUNTS[line.account] as
    (typeof LEDGER_ACCOUNTS)[LedgerAccountCode] | undefined;
  if (def === undefined) return `unknown account ${line.account as string}`;
  const hasParty = line.partyId !== undefined;
  const hasBooking = line.bookingId !== undefined;
  switch (def.scope) {
    case 'GLOBAL':
      return hasParty || hasBooking ? `${line.account} is a global account` : null;
    case 'PER_PARTY':
      if (hasBooking) return `${line.account} is per party, not per booking`;
      return hasParty ? null : `${line.account} needs a party`;
    case 'PER_BOOKING':
      if (hasParty) return `${line.account} is per booking, not per party`;
      return hasBooking || GLOBAL_ROW_ALLOWED.has(line.account)
        ? null
        : `${line.account} needs a booking`;
  }
}

/**
 * §4.2 step 1: rule in `LEDGER_RULES`; ≥ 2 lines; integer non-zero amounts summing to 0 (also enforced at commit by
 * the deferred trigger `ldg_journal_balanced`); every line's scope matches its account.
 */
export function validateJournal(
  rule: string,
  lines: readonly LedgerLine[],
): asserts rule is LedgerRule {
  if (!(LEDGER_RULES as readonly string[]).includes(rule))
    throw new InvalidPostingError(`unknown rule ${rule}`);
  if (lines.length < 2)
    throw new InvalidPostingError(`${rule}: a journal needs at least two lines`);
  for (const line of lines) {
    if (!Number.isSafeInteger(line.amountPaise) || line.amountPaise === 0) {
      throw new InvalidPostingError(
        `${rule}: ${line.account} amount must be non-zero integer paise`,
      );
    }
    const error = scopeError(line);
    if (error !== null) throw new InvalidPostingError(`${rule}: ${error}`);
  }
  const sum = Money.add(...lines.map((l) => l.amountPaise));
  if (sum !== 0) throw new InvalidPostingError(`${rule}: lines sum to ${String(sum)}, not 0`);
}
