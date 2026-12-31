// `money.reconcile` (money spec §13.1; PAY-008; architecture §8.6 reconciliation table; P5-09). Daily at 07:00 IST
// [PROPOSED] for yesterday in IST, and re-runnable for any date (`reconcile(date)`).
//
// 1. Fetch the settlement reports of the window — the run date and the `CFG-SETTLEMENT-TOLERANCE-DAYS` days before
//    it — outside any transaction. A report answering TIMEOUT / FAILED is retried with backoff; if it still fails the
//    run alerts and stops before concluding anything (nothing is concluded from a missing report). The payout report
//    joins with the payout run (P8).
// 2. Each row of the run date's report is matched by its GoParcel reference:
//    - CAPTURE `order:<attemptId>`: no attempt → ORPHAN_CAPTURE + E24 (global escrow); attempt not SUCCEEDED →
//      provider truth (`applyAttemptStatus`; marketplace refunds a capture the booking cannot take) and the item is
//      resolved when applied; a second payment on an attempt that succeeded with another → ORPHAN_CAPTURE + E24;
//      amount ≠ the attempt's → AMOUNT_MISMATCH + hold + E24 for the difference.
//    - LINK_PAYMENT `link:<linkId>`: as captures, with the money at `provider_merchant_balance`; a link not PAID →
//      STATUS_MISMATCH (provider truth, §10.4); a second payment on a link already PAID (P5-07 §10.9) → ORPHAN_CAPTURE
//      + E24 for finance to refund.
//    - REFUND / TRANSFER: the refund or release instruction not SUCCEEDED / DONE → STATUS_MISMATCH (provider truth,
//      §7.3, §9) resolved when applied; amount differs → AMOUNT_MISMATCH + hold + E24; unknown ref → STATUS_MISMATCH
//      for finance.
//    - Every row with a fee posts E4f once (per provider row id); a fee other than the adapter's fee schedule opens
//      FEE_VARIANCE (OP-24; no hold).
// 3. Every ledger fact of the window (attempts SUCCEEDED, refunds SUCCEEDED, instructions DONE, links PAID) is looked
//    for in the window's reports: found → its SETTLEMENT_PENDING item is resolved; not found and younger than the
//    tolerance → SETTLEMENT_PENDING; not found at the tolerance → MISSING_AT_PROVIDER + hold.
// 4. Open items that should hold their booking get their hold (RETRIES_EXHAUSTED items once the booking has items);
//    any OPEN item older than 3 days → alert.
//
// Exactly once without a lease of its own: items are one OPEN row per `(type, provider_ref)` and never reopened once
// resolved, E24 posts only with the item insert that created it, E4f is serialised per provider row (advisory lock +
// the partial unique index `ldg_journal_entry_e4f_provider_ref_key`), holds are idempotent on `recon:<itemId>` and
// provider truth applies conditional transitions. Two runs of one date at once therefore change nothing twice.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import type { ScheduledJobSpec } from '../../../../platform/sweep/index.js';
import { Ledger } from '../../ledger/application/ledger.js';
import { e24Unmatched, e4fProviderFee } from '../../ledger/domain/rules.js';
import { ProviderTruth } from '../../payments/application/provider-truth.js';
import { ReleaseInstructions } from '../../payments/application/release-instructions.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
  type ProviderResult,
  type SettlementRow,
} from '../../payments/infrastructure/provider/port.js';
import {
  anyItemByRef,
  attemptForRecon,
  e4fPosted,
  type LedgerFactRow,
  ledgerFactsBetween,
  linkForRecon,
  lockFeeRow,
  openItemByRef,
  refundForRecon,
  releaseForRecon,
  staleOpenItems,
} from '../infrastructure/reconciliation.sql.js';
import { istDate, type OpenItemInput, ReconciliationItems } from './items.js';

const DAY_MS = 24 * 60 * 60_000;
const IST_OFFSET_MS = 5.5 * 60 * 60_000;
const STALE_ITEM_DAYS = 3;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ORDER_REF = new RegExp(`^order:(${UUID})$`, 'i');
const LINK_REF = new RegExp(`^link:(${UUID})$`, 'i');
const REFUND_REF = new RegExp(`^refund:(${UUID})(?::\\d{1,4})?$`, 'i');
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PROVIDER = { type: 'PROVIDER', id: null } as const;

/** The money of a row and where it sits at the provider (E24, E4f). */
interface RowMoney {
  /** The holder of the money the row moved: escrow (booking row, or global without one) or the merchant balance. */
  readonly holder: 'ESCROW' | 'MERCHANT';
  readonly bookingId: string | null;
}

export interface ReconcileSummary {
  readonly date: string;
  readonly rows: number;
  readonly facts: number;
  /** Rows whose provider truth could not be read (TIMEOUT): re-run the date. */
  readonly unresolved: number;
}

/** The report could not be read after the retries (§13.1 step 1). */
export class SettlementReportUnavailable extends Error {
  constructor(readonly date: string) {
    super(`settlement report for ${date} unavailable`);
  }
}

/** `YYYY-MM-DD` ± days. */
const addDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
/** The instant an IST calendar day starts. */
const istStart = (day: string): Date =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) - IST_OFFSET_MS);
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS);

@Injectable()
export class ReconcileJob implements ScheduledJobSpec {
  readonly name = 'money.reconcile';
  readonly cron = '0 7 * * *';
  /** Waits between report fetch attempts (§13.1 "retry with backoff"); tests shorten them. */
  retryDelaysMs: readonly number[] = [2_000, 10_000, 30_000];
  private readonly logger = new Logger('ReconcileJob');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly ledger: Ledger,
    private readonly items: ReconciliationItems,
    private readonly truth: ProviderTruth,
    private readonly releases: ReleaseInstructions,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async run(): Promise<void> {
    await this.reconcile(addDays(istDate(this.clock.now()), -1));
  }

  async reconcile(date: string): Promise<ReconcileSummary> {
    if (!DATE.test(date)) throw new Error(`reconcile date ${date} is not YYYY-MM-DD`);
    const tolerance = await this.config.get('CFG-SETTLEMENT-TOLERANCE-DAYS');
    const first = addDays(date, -tolerance);
    // Step 1: every report of the window before anything is concluded.
    const reports = new Map<string, readonly SettlementRow[]>();
    for (let day = first; day <= date; day = addDays(day, 1)) {
      reports.set(day, await this.fetchReport(day));
    }
    // Step 2: the run date's rows.
    let unresolved = 0;
    const rows = reports.get(date) ?? [];
    for (const row of rows) {
      if (!(await this.reconcileRow(row, date))) unresolved += 1;
    }
    // Step 3: the ledger facts of the window.
    const seen = new Set<string>();
    for (const report of reports.values()) {
      for (const row of report) {
        const key = await this.targetKey(row);
        if (key !== undefined) seen.add(key);
      }
    }
    const facts = await this.db.query(
      ledgerFactsBetween,
      istStart(first),
      istStart(addDays(date, 1)),
    );
    for (const fact of facts) {
      await this.reconcileFact(fact, seen, date, tolerance);
    }
    // Step 4: holds and the age alert.
    await this.items.ensureHolds();
    await this.alertStale();
    this.metrics.emit('money.reconcile.rows_total', rows.length, 'Count');
    if (unresolved > 0) {
      this.logger.error({
        msg: 'reconciliation left rows unresolved (provider unavailable); re-run the date',
        alert: 'P2',
        date,
        unresolved,
      });
    }
    this.logger.log({ msg: 'reconciliation run', date, rows: rows.length, facts: facts.length });
    return { date, rows: rows.length, facts: facts.length, unresolved };
  }

  // --- step 1 ------------------------------------------------------------------------------------------------------

  private async fetchReport(day: string): Promise<readonly SettlementRow[]> {
    let result: ProviderResult<readonly SettlementRow[]> | undefined;
    for (let attempt = 0; ; attempt++) {
      result = await this.outsideTx(() => this.provider.fetchSettlementReport(day));
      this.metrics.emit('money.provider.call_total', 1, 'Count', {
        op: 'fetchSettlementReport',
        outcome: result.outcome,
      });
      if (result.outcome === 'OK' && result.data !== undefined) return result.data;
      const delay = this.retryDelaysMs[attempt];
      if (delay === undefined) break;
      await new Promise((r) => setTimeout(r, delay));
    }
    this.metrics.emit('money.reconcile.report_unavailable_total', 1, 'Count');
    this.logger.error({
      msg: 'settlement report unavailable; reconciliation stopped (nothing concluded)',
      alert: 'P2',
      date: day,
      outcome: result.outcome,
    });
    throw new SettlementReportUnavailable(day);
  }

  // --- step 2 ------------------------------------------------------------------------------------------------------

  /** One row of the run date's report. False when provider truth could not be read. */
  private async reconcileRow(row: SettlementRow, date: string): Promise<boolean> {
    let money: RowMoney;
    let applied = true;
    switch (row.kind) {
      case 'CAPTURE':
        [money, applied] = await this.captureRow(row, date);
        break;
      case 'LINK_PAYMENT':
        [money, applied] = await this.linkPaymentRow(row, date);
        break;
      case 'REFUND':
        [money, applied] = await this.refundRow(row, date);
        break;
      case 'TRANSFER':
        [money, applied] = await this.transferRow(row, date);
        break;
    }
    await this.fee(row, money, date);
    return applied;
  }

  private async captureRow(row: SettlementRow, date: string): Promise<[RowMoney, boolean]> {
    const attemptId = row.ref === null ? undefined : ORDER_REF.exec(row.ref)?.[1]?.toLowerCase();
    let [attempt] = attemptId === undefined ? [] : await this.db.query(attemptForRecon, attemptId);
    const global: RowMoney = { holder: 'ESCROW', bookingId: null };
    if (attempt === undefined) {
      await this.unknownMoney(row, date, global, null);
      return [global, true];
    }
    const target = { type: 'PAYMENT_ATTEMPT', id: attempt.id } as const;
    const booking: RowMoney = { holder: 'ESCROW', bookingId: attempt.booking_id };
    if (attempt.status === 'SUCCEEDED' && attempt.provider_payment_id === row.providerId) {
      await this.compareAmount(row, date, attempt.amount_paise, booking, target, 'IN');
      return [booking, true];
    }
    // Already handled at capture (§6.2 amount/order mismatch: E24 posted with that item).
    if ((await this.db.query(anyItemByRef, 'AMOUNT_MISMATCH', row.providerId)).length > 0) {
      return [global, true];
    }
    if (attempt.status !== 'SUCCEEDED') {
      const outcome = await this.truth.applyAttemptStatus(attempt.id);
      if (outcome.kind === 'PROVIDER_UNAVAILABLE') return [global, false];
      [attempt] = await this.db.query(attemptForRecon, attempt.id);
      if (attempt?.status === 'SUCCEEDED' && attempt.provider_payment_id === row.providerId) {
        await this.openAndResolve(
          {
            type: 'ORPHAN_CAPTURE',
            providerRef: row.providerId,
            runDate: date,
            actualPaise: row.amountPaise,
            bookingId: attempt.booking_id,
            target,
          },
          'APPLIED',
        );
        return [booking, true];
      }
      if ((await this.db.query(anyItemByRef, 'AMOUNT_MISMATCH', row.providerId)).length > 0) {
        return [global, true];
      }
    }
    // A capture the attempt does not account for (a second payment on the order): unknown money.
    await this.unknownMoney(row, date, global, target, attempt?.booking_id ?? null);
    return [global, true];
  }

  private async linkPaymentRow(row: SettlementRow, date: string): Promise<[RowMoney, boolean]> {
    const merchant: RowMoney = { holder: 'MERCHANT', bookingId: null };
    const linkId = row.ref === null ? undefined : LINK_REF.exec(row.ref)?.[1]?.toLowerCase();
    let [link] = linkId === undefined ? [] : await this.db.query(linkForRecon, linkId);
    if (link === undefined) {
      await this.unknownMoney(row, date, merchant, null);
      return [merchant, true];
    }
    const target = { type: 'DUES_PAYMENT_LINK', id: link.id } as const;
    if (link.status !== 'PAID') {
      const item = await this.items.open({
        type: 'STATUS_MISMATCH',
        providerRef: row.providerId,
        runDate: date,
        actualPaise: row.amountPaise,
        target,
      });
      const outcome = await this.truth.applyLinkStatus(link.id);
      if (outcome.kind === 'PROVIDER_UNAVAILABLE') return [merchant, false];
      [link] = await this.db.query(linkForRecon, link.id);
      if (link?.status !== 'PAID') return [merchant, true];
      if (item !== undefined) await this.items.resolveBySystem(item.id, 'APPLIED');
    }
    if (link.provider_payment_id === row.providerId) {
      await this.compareAmount(row, date, link.paid_amount_paise ?? 0, merchant, target, 'IN');
      return [merchant, true];
    }
    // A second payment on a link already PAID (§10.9): left here for finance to refund.
    await this.unknownMoney(row, date, merchant, target);
    return [merchant, true];
  }

  private async refundRow(row: SettlementRow, date: string): Promise<[RowMoney, boolean]> {
    const refundId = row.ref === null ? undefined : REFUND_REF.exec(row.ref)?.[1]?.toLowerCase();
    let [refund] = refundId === undefined ? [] : await this.db.query(refundForRecon, refundId);
    if (refund === undefined) {
      await this.items.open({
        type: 'STATUS_MISMATCH',
        providerRef: row.providerId,
        runDate: date,
        actualPaise: row.amountPaise,
      });
      return [{ holder: 'ESCROW', bookingId: null }, true];
    }
    const money: RowMoney =
      refund.dues_payment_link_id !== null || refund.booking_id === null
        ? { holder: 'MERCHANT', bookingId: null }
        : { holder: 'ESCROW', bookingId: refund.booking_id };
    const target = { type: 'REFUND', id: refund.id } as const;
    if (refund.status !== 'SUCCEEDED') {
      const item = await this.items.open({
        type: 'STATUS_MISMATCH',
        providerRef: row.providerId,
        runDate: date,
        expectedPaise: refund.amount_paise,
        actualPaise: row.amountPaise,
        bookingId: refund.booking_id,
        target,
      });
      const outcome = await this.truth.applyRefundStatus(refund.id, row.ref?.toLowerCase());
      if (outcome.kind === 'PROVIDER_UNAVAILABLE') return [money, false];
      [refund] = await this.db.query(refundForRecon, refund.id);
      if (refund?.status !== 'SUCCEEDED') return [money, true];
      if (item !== undefined) await this.items.resolveBySystem(item.id, 'APPLIED');
    }
    await this.compareAmount(row, date, refund.amount_paise, money, target, 'OUT');
    return [money, true];
  }

  private async transferRow(row: SettlementRow, date: string): Promise<[RowMoney, boolean]> {
    const named = row.ref === null ? undefined : await this.releases.byRef(row.ref);
    let [instruction] = named === undefined ? [] : await this.db.query(releaseForRecon, named.id);
    const merchant: RowMoney = { holder: 'MERCHANT', bookingId: null };
    if (instruction === undefined || named === undefined) {
      await this.items.open({
        type: 'STATUS_MISMATCH',
        providerRef: row.providerId,
        runDate: date,
        actualPaise: row.amountPaise,
      });
      return [merchant, true];
    }
    const target = { type: 'RELEASE_INSTRUCTION', id: instruction.id } as const;
    if (instruction.status !== 'DONE') {
      const item = await this.items.open({
        type: 'STATUS_MISMATCH',
        providerRef: row.providerId,
        runDate: date,
        expectedPaise: instruction.amount_paise,
        actualPaise: row.amountPaise,
        bookingId: instruction.booking_id,
        target,
      });
      const outcome = await this.truth.applyReleaseStatus(instruction.id, named.ref);
      if (outcome.kind === 'PROVIDER_UNAVAILABLE') return [merchant, false];
      [instruction] = await this.db.query(releaseForRecon, instruction.id);
      if (instruction?.status !== 'DONE') return [merchant, true];
      if (item !== undefined) await this.items.resolveBySystem(item.id, 'APPLIED');
    }
    const escrow: RowMoney = { holder: 'ESCROW', bookingId: instruction.booking_id };
    await this.compareAmount(row, date, instruction.amount_paise, escrow, target, 'OUT');
    return [merchant, true];
  }

  /**
   * AMOUNT_MISMATCH: hold (with the item) and E24 for the difference held at the provider — d = provider − ledger for
   * money in (captures, link payments), ledger − provider for money out (refunds, transfers); lines swap when d < 0.
   */
  private async compareAmount(
    row: SettlementRow,
    date: string,
    ledgerPaise: number,
    money: RowMoney,
    target: NonNullable<OpenItemInput['target']>,
    direction: 'IN' | 'OUT',
  ): Promise<void> {
    if (row.amountPaise === ledgerPaise) return;
    const d = direction === 'IN' ? row.amountPaise - ledgerPaise : ledgerPaise - row.amountPaise;
    await this.db.tx(async () => {
      const item = await this.items.open({
        type: 'AMOUNT_MISMATCH',
        providerRef: row.providerId,
        runDate: date,
        expectedPaise: ledgerPaise,
        actualPaise: row.amountPaise,
        bookingId: money.bookingId,
        target,
      });
      if (item?.created !== true) return;
      await this.ledger.post({
        ...e24Unmatched({ amountPaise: d, holder: money.holder }),
        cause: { type: 'pay_reconciliation_item', id: item.id },
        actor: PROVIDER,
        providerRef: row.providerId,
        occurredAt: this.clock.now(),
      });
    });
  }

  /** ORPHAN_CAPTURE for money no GoParcel row accounts for: E24 with the item that created it (§13.1). */
  private async unknownMoney(
    row: SettlementRow,
    date: string,
    money: RowMoney,
    target: OpenItemInput['target'],
    bookingId: string | null = null,
  ): Promise<void> {
    await this.db.tx(async () => {
      const item = await this.items.open({
        type: 'ORPHAN_CAPTURE',
        providerRef: row.providerId,
        runDate: date,
        actualPaise: row.amountPaise,
        bookingId,
        target: target ?? null,
      });
      if (item?.created !== true) return;
      await this.ledger.post({
        ...e24Unmatched({ amountPaise: row.amountPaise, holder: money.holder }),
        cause: { type: 'pay_reconciliation_item', id: item.id },
        actor: PROVIDER,
        providerRef: row.providerId,
        occurredAt: this.clock.now(),
      });
    });
  }

  private async openAndResolve(input: OpenItemInput, resolution: string): Promise<void> {
    await this.db.tx(async () => {
      const item = await this.items.open(input);
      if (item !== undefined) await this.items.resolveBySystem(item.id, resolution);
    });
  }

  /** E4f once per provider fee row; FEE_VARIANCE when the fee is not the adapter's schedule (OP-24; no hold). */
  private async fee(row: SettlementRow, money: RowMoney, date: string): Promise<void> {
    if (row.feePaise > 0) {
      await this.db.tx(async () => {
        await this.db.query(lockFeeRow, row.providerId);
        const [posted] = await this.db.query(e4fPosted, row.providerId);
        if (posted?.found === true) return;
        await this.ledger.post({
          ...e4fProviderFee(
            money.holder === 'MERCHANT'
              ? { feePaise: row.feePaise, from: 'MERCHANT' }
              : money.bookingId === null
                ? { feePaise: row.feePaise, from: 'ESCROW' }
                : { feePaise: row.feePaise, from: 'ESCROW', bookingId: money.bookingId },
          ),
          cause: { type: 'settlement_row', id: null },
          actor: PROVIDER,
          providerRef: row.providerId,
          occurredAt: this.clock.now(),
        });
      });
    }
    const expected = this.provider.expectedFeePaise(row);
    if (row.feePaise !== expected) {
      await this.items.open({
        type: 'FEE_VARIANCE',
        providerRef: row.providerId,
        runDate: date,
        expectedPaise: expected,
        actualPaise: row.feePaise,
        bookingId: money.bookingId,
      });
    }
  }

  // --- step 3 ------------------------------------------------------------------------------------------------------

  /** `<target type>:<id>` of the money row a report row names, if any. */
  private async targetKey(row: SettlementRow): Promise<string | undefined> {
    if (row.ref === null) return undefined;
    const order = ORDER_REF.exec(row.ref)?.[1];
    if (row.kind === 'CAPTURE' && order !== undefined)
      return `PAYMENT_ATTEMPT:${order.toLowerCase()}`;
    const link = LINK_REF.exec(row.ref)?.[1];
    if (row.kind === 'LINK_PAYMENT' && link !== undefined)
      return `DUES_PAYMENT_LINK:${link.toLowerCase()}`;
    const refund = REFUND_REF.exec(row.ref)?.[1];
    if (row.kind === 'REFUND' && refund !== undefined) return `REFUND:${refund.toLowerCase()}`;
    if (row.kind === 'TRANSFER') {
      const named = await this.releases.byRef(row.ref);
      if (named !== undefined) return `RELEASE_INSTRUCTION:${named.id}`;
    }
    return undefined;
  }

  private async reconcileFact(
    fact: LedgerFactRow,
    seen: ReadonlySet<string>,
    date: string,
    tolerance: number,
  ): Promise<void> {
    const target = { type: fact.target_type, id: fact.target_id };
    if (seen.has(`${fact.target_type}:${fact.target_id}`)) {
      const [pending] = await this.db.query(openItemByRef, 'SETTLEMENT_PENDING', fact.ref);
      if (pending !== undefined) await this.items.resolveBySystem(pending.id, 'FOUND');
      return;
    }
    const age = daysBetween(istDate(fact.at), date);
    if (age < tolerance) {
      await this.items.open({
        type: 'SETTLEMENT_PENDING',
        providerRef: fact.ref,
        runDate: date,
        expectedPaise: fact.amount_paise,
        bookingId: fact.booking_id,
        target,
      });
      return;
    }
    await this.db.tx(async () => {
      const [pending] = await this.db.query(openItemByRef, 'SETTLEMENT_PENDING', fact.ref);
      if (pending !== undefined)
        await this.items.resolveBySystem(pending.id, 'MISSING_AT_PROVIDER');
      await this.items.open({
        type: 'MISSING_AT_PROVIDER',
        providerRef: fact.ref,
        runDate: date,
        expectedPaise: fact.amount_paise,
        bookingId: fact.booking_id,
        target,
      });
    });
  }

  // --- step 4 ------------------------------------------------------------------------------------------------------

  private async alertStale(): Promise<void> {
    const cutoff = new Date(this.clock.now().getTime() - STALE_ITEM_DAYS * DAY_MS);
    const [stale] = await this.db.query(staleOpenItems, cutoff);
    const n = stale?.n ?? 0;
    this.metrics.emit('money.reconcile.stale_open_items', n, 'Count');
    if (n > 0) {
      this.logger.error({
        msg: 'reconciliation items open longer than 3 days',
        alert: 'P2',
        count: n,
        oldestCreatedAt: stale?.oldest?.toISOString() ?? null,
      });
    }
  }

  /** Provider calls never run inside a transaction (money spec §5.4). */
  private outsideTx<T>(call: () => Promise<T>): Promise<T> {
    return this.db.inTransaction() ? this.db.detached(call) : call();
  }
}
