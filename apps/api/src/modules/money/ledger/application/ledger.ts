// Posting API (money spec §4.2; arch §8.5.4, §8.5.5): `Ledger.post` on the caller's transaction. Internal to money;
// other modules reach the ledger only through the contracts (`MoneyLedger.postDuesCharge`, §4.4, and the money use
// cases). Exactly once comes from the caller: it posts only inside the transaction whose conditional state transition
// wins (§4.2, OP-27), so there is no journal idempotency key.
import type { ActorType, LedgerRule } from '@goparcel/contracts';
import { LEDGER_ACCOUNTS } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { isSubLedger, type LedgerLine, validateJournal } from '../domain/lines.js';
import { Money } from '../domain/money.js';
import {
  accountId,
  addToPartyBalance,
  insertAccount,
  insertJournalEntry,
  insertPostings,
} from '../infrastructure/ledger.sql.js';

export interface PostingInput {
  readonly rule: LedgerRule;
  /** What caused the journal (`cause_type`, `cause_id`): e.g. `{ type: 'pay_payment_attempt', id }`. */
  readonly cause: { readonly type: string; readonly id: string | null };
  readonly actor: { readonly type: ActorType; readonly id: string | null };
  readonly providerRef?: string;
  /** A compensating journal: the entry it reverses (arch §8.5.4 "Reversal journals"). */
  readonly reversesEntryId?: string;
  readonly occurredAt: Date;
  readonly lines: readonly LedgerLine[];
}

export interface PostingOptions {
  /**
   * Runs after the journal and its postings are inserted and before the party balances are locked, so rows that
   * reference the journal (`ldg_dues_item`, rank 16; `ldg_contingent_credit`, rank 17) are written before the
   * balances (rank 18, always last). Used by `postDuesCharge` (§4.4).
   */
  readonly beforeBalances?: (journalEntryId: string) => Promise<void>;
}

const accountKey = (l: LedgerLine): string =>
  `${l.account}|${l.partyId ?? ''}|${l.bookingId ?? ''}`;

@Injectable()
export class Ledger {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /**
   * §4.2: validate; resolve account ids (insert missing sub-ledger rows); insert the journal and its signed postings;
   * for sub-ledger accounts lock `ldg_party_balance` ascending `account_id` (rank 18, last) and add Σ. Returns the
   * journal entry id. Must run inside a transaction (the deferred balance trigger checks the journal at commit).
   */
  async post(input: PostingInput, options: PostingOptions = {}): Promise<string> {
    validateJournal(input.rule, input.lines);
    return this.db.tx(async () => {
      const now = this.clock.now();
      const ids = await this.resolveAccounts(input.lines, now);
      const journalEntryId = uuidv7();
      await this.db.execute(
        insertJournalEntry,
        journalEntryId,
        now,
        input.rule,
        input.cause.type,
        input.cause.id,
        input.actor.type,
        input.actor.id,
        input.providerRef ?? null,
        input.reversesEntryId ?? null,
        input.occurredAt,
      );
      await this.db.execute(
        insertPostings,
        input.lines.map(() => uuidv7()),
        now,
        journalEntryId,
        input.lines.map((l) => ids.get(accountKey(l)) ?? ''),
        input.lines.map((l) => String(l.amountPaise)),
      );
      await options.beforeBalances?.(journalEntryId);
      await this.applyBalances(input.lines, ids, now);
      return journalEntryId;
    });
  }

  /**
   * One id per distinct account row, created on first use (§4.1). Rows are resolved in a fixed order (code, party,
   * booking) so two postings creating the same new rows cannot deadlock on the unique index.
   */
  private async resolveAccounts(
    lines: readonly LedgerLine[],
    now: Date,
  ): Promise<Map<string, string>> {
    const distinct = new Map<string, LedgerLine>();
    for (const line of lines) distinct.set(accountKey(line), line);
    const ids = new Map<string, string>();
    for (const key of [...distinct.keys()].sort()) {
      const line = distinct.get(key) as LedgerLine;
      const party = line.partyId ?? null;
      const booking = line.bookingId ?? null;
      let [row] = await this.db.query(accountId, line.account, party, booking);
      if (row === undefined) {
        await this.db.execute(
          insertAccount,
          uuidv7(),
          now,
          line.account,
          LEDGER_ACCOUNTS[line.account].type,
          party,
          booking,
        );
        [row] = await this.db.query(accountId, line.account, party, booking);
      }
      if (row === undefined) throw new Error(`ledger account ${key} could not be resolved`);
      ids.set(key, row.id);
    }
    return ids;
  }

  /** Arch §8.5.5: party balances move in the posting transaction, locked last, ascending account id. */
  private async applyBalances(
    lines: readonly LedgerLine[],
    ids: ReadonlyMap<string, string>,
    now: Date,
  ): Promise<void> {
    const deltas = new Map<string, number>();
    for (const line of lines) {
      if (!isSubLedger(line)) continue;
      const id = ids.get(accountKey(line)) as string;
      deltas.set(id, Money.add(deltas.get(id) ?? 0, line.amountPaise));
    }
    const accounts = [...deltas.keys()].sort();
    if (accounts.length === 0) return;
    await this.db.lockSet([{ table: 'ldg_party_balance', keys: accounts }]);
    for (const account of accounts) {
      await this.db.execute(addToPartyBalance, account, String(deltas.get(account)), now);
    }
  }
}
