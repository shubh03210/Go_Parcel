// Release-instruction state machine (money spec §9, §9.1; architecture §7.1, §8.7 M4, AD-35; P5-06a): the
// submission of a PLANNED instruction to the provider after commit (handler `money.submit-release` on
// `money.release.planned`), DONE → E4 (PLATFORM_SHARE, RETAINED; DEDUCTIONS and E6d are P8), UNKNOWN resolved only by
// `fetchTransferByRef` (not found ≥ 10 min after `submitted_at` → resubmitted with the same reference), FAILED →
// SUBMITTED as a new attempt with `release:<owner>:<kind>:<n>` while `attempt_no < CFG-REFUND-RETRIES`, and the last
// failure terminal with one `RETRIES_EXHAUSTED` reconciliation item (OP-6). Mirrors refunds (§7, `refunds.ts`).
//
// Every provider call runs outside a transaction (§5.4) and is logged in `pay_provider_call` (each attempt's ref).
// Every change is a conditional transition on the locked instruction (rank 14.3 → ledger), so E4 exists at most once
// per instruction, whichever of the webhook, the poll or the sweep gets there first (OP-27).
import {
  type ActorType,
  isReleaseInstructionTransition,
  RELEASE_INSTRUCTION_AGGREGATE,
  RELEASE_INSTRUCTION_KINDS,
  type ReleaseInstructionKind,
  type ReleaseInstructionStatus,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import type { EventPayload } from '@goparcel/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { OnEvent } from '../../../../platform/outbox/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { Ledger } from '../../ledger/application/ledger.js';
import { e4Release } from '../../ledger/domain/rules.js';
import { insertPayStateEvent } from '../infrastructure/attempt.sql.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
  type ProviderMovement,
  type ProviderResult,
} from '../infrastructure/provider/port.js';
import {
  insertReleaseRetriesExhaustedItem,
  releaseInstructionById,
  releaseInstructionByOwner,
  type ReleaseInstructionRow,
  retryReleaseInstruction,
  setReleaseProviderRef,
  transitionReleaseInstruction,
} from '../infrastructure/release-instruction.sql.js';
import { ReconciliationItems } from '../../reconciliation/application/items.js';
import { ProviderCalls } from './provider-calls.js';

/** §9: a reference the provider does not know is resubmitted (same ref) this long after `submitted_at`. */
export const RELEASE_RESUBMIT_AFTER_MS = 10 * 60_000;

const IST_OFFSET_MS = 5.5 * 60 * 60_000;
const istDate = (at: Date): string =>
  new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** `release:<owner>:<kind>` (attempt 1) or `release:<owner>:<kind>:<n>` (money spec §9). */
const RELEASE_REF = new RegExp(
  `^release:(${UUID}):(${RELEASE_INSTRUCTION_KINDS.join('|')})(?::(\\d{1,4}))?$`,
  'i',
);

interface Actor {
  readonly type: ActorType;
  readonly id: string | null;
}

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const PROVIDER: Actor = { type: 'PROVIDER', id: null };

/** What one step did to a release instruction. */
export type ReleaseStepResult =
  | 'DONE'
  | 'FAILED'
  /** Failed on its last attempt: one `RETRIES_EXHAUSTED` item. */
  | 'FAILED_TERMINAL'
  | 'UNKNOWN'
  /** Submitted (first time, a retry or a resubmission) and accepted, result pending. */
  | 'SUBMITTED'
  /** The provider has no transfer for the reference yet, and it is too early to resubmit. */
  | 'WAITING'
  /** The provider could not be read (TIMEOUT / FAILED fetch). */
  | 'PROVIDER_UNAVAILABLE'
  /** Nothing to do (state already moved on, an earlier reference's failure, or not due). */
  | 'UNCHANGED';

@Injectable()
export class ReleaseInstructions {
  private readonly logger = new Logger('MoneyReleaseInstructions');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly ledger: Ledger,
    private readonly calls: ProviderCalls,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly reconItems: ReconciliationItems,
  ) {}

  /**
   * The instruction a `release:` reference of any of its attempts names (§9.1), with the reference normalised to the
   * stored form; undefined when the reference is malformed or names no instruction.
   */
  async byRef(ref: string): Promise<{ readonly id: string; readonly ref: string } | undefined> {
    const match = RELEASE_REF.exec(ref);
    const owner = match?.[1];
    const kind = match?.[2]?.toUpperCase() as ReleaseInstructionKind | undefined;
    if (owner === undefined || kind === undefined) return undefined;
    const [row] = await this.db.query(releaseInstructionByOwner, owner.toLowerCase(), kind);
    if (row === undefined) return undefined;
    const attempt = match?.[3];
    const normalised = `release:${owner.toLowerCase()}:${kind}${attempt === undefined ? '' : `:${String(Number(attempt))}`}`;
    return { id: row.id, ref: normalised };
  }

  /** §9 submit: PLANNED → SUBMITTED (own transaction), then `transferHeld`. A second call does nothing. */
  submit(instructionId: string): Promise<ReleaseStepResult> {
    return this.outsideTx(async () => {
      const [row] = await this.db.query(releaseInstructionById, instructionId);
      if (row?.status !== 'PLANNED') return 'UNCHANGED';
      if (row.kind === 'DEDUCTIONS') return this.deductionsWaitForP8(row);
      const submittedAt = this.clock.now();
      const won = await this.db.tx(async () => {
        await this.lock(instructionId);
        return this.transition(row, 'SUBMITTED', 'SUBMIT', SYSTEM, { submittedAt });
      });
      if (!won) return 'UNCHANGED';
      return this.callProvider({ ...row, status: 'SUBMITTED', submitted_at: submittedAt });
    });
  }

  /**
   * §9 one step for a due instruction. FAILED with attempts left → retry with the next reference; SUBMITTED / UNKNOWN
   * → `fetchTransferByRef(current ref)`: found → apply; not found ≥ 10 min after `submitted_at` → resubmit with the
   * same reference; else wait. `only` limits the statuses a caller acts on.
   */
  resolve(
    instructionId: string,
    only: readonly ReleaseInstructionStatus[],
  ): Promise<ReleaseStepResult> {
    return this.outsideTx(async () => {
      const [row] = await this.db.query(releaseInstructionById, instructionId);
      if (row === undefined || !only.includes(row.status)) return 'UNCHANGED';
      if (row.status === 'FAILED') {
        const retries = await this.config.get('CFG-REFUND-RETRIES');
        return row.attempt_no < retries ? this.retry(row) : 'UNCHANGED';
      }
      if (row.status !== 'SUBMITTED' && row.status !== 'UNKNOWN') return 'UNCHANGED';
      const fetched = this.observe(
        'fetchTransferByRef',
        await this.provider.fetchTransferByRef(row.ref),
      );
      if (fetched.outcome === 'OK' && fetched.data !== undefined) {
        return this.applyMovement(row.id, row.ref, fetched.data);
      }
      if (fetched.outcome !== 'NOT_FOUND') return 'PROVIDER_UNAVAILABLE';
      const since = row.submitted_at?.getTime() ?? 0;
      if (this.clock.now().getTime() - since < RELEASE_RESUBMIT_AFTER_MS) return 'WAITING';
      return this.callProvider(row);
    });
  }

  /**
   * §9, §9.1: applies the provider's status of `ref` (any reference of the instruction). SUCCEEDED from SUBMITTED,
   * UNKNOWN or FAILED (success reported later on an earlier reference) → DONE + E4 once; FAILED counts only for the
   * current reference; PENDING keeps the provider id.
   */
  async applyMovement(
    instructionId: string,
    ref: string,
    movement: ProviderMovement,
  ): Promise<ReleaseStepResult> {
    if (movement.status === 'SUCCEEDED') return this.done(instructionId, movement.id);
    if (movement.status === 'FAILED') return this.fail(instructionId, ref, movement.failureCode);
    await this.outsideTx(() =>
      this.db.execute(setReleaseProviderRef, instructionId, ref, movement.id, this.clock.now()),
    );
    return 'UNCHANGED';
  }

  /** FAILED → SUBMITTED with `attempt_no + 1` and `release:<owner>:<kind>:<attempt_no + 1>`, then the provider call. */
  private async retry(row: ReleaseInstructionRow): Promise<ReleaseStepResult> {
    const now = this.clock.now();
    const next = await this.db.tx(async () => {
      await this.lock(row.id);
      const [updated] = await this.db.query(retryReleaseInstruction, row.id, now, row.attempt_no);
      if (updated === undefined) return undefined;
      await this.stateEvent(
        row.id,
        'FAILED',
        'SUBMITTED',
        `RETRY:${String(updated.attempt_no)}`,
        SYSTEM,
      );
      this.metrics.emit('money.release.retry_total', 1, 'Count', { kind: row.kind });
      return updated;
    });
    if (next === undefined) return 'UNCHANGED';
    return this.callProvider({
      ...row,
      status: 'SUBMITTED',
      ref: next.ref,
      attempt_no: next.attempt_no,
      submitted_at: now,
      provider_ref: null,
    });
  }

  /** `transferHeld(ref, MERCHANT, amount)` outside any transaction, logged, then its outcome applied (§9 submit). */
  private async callProvider(row: ReleaseInstructionRow): Promise<ReleaseStepResult> {
    if (row.kind === 'DEDUCTIONS') return this.deductionsWaitForP8(row);
    const raw = await this.provider.transferHeld(row.ref, { kind: 'PLATFORM' }, row.amount_paise);
    const result = await this.calls.record(
      {
        kind: 'TRANSFER',
        target: { type: 'RELEASE_INSTRUCTION', id: row.id },
        ref: row.ref,
        attemptNo: row.attempt_no,
        providerRef: raw.data?.id ?? null,
      },
      raw,
    );
    if (result.outcome === 'OK' && result.data !== undefined) {
      const applied = await this.applyMovement(row.id, row.ref, result.data);
      return applied === 'UNCHANGED' ? 'SUBMITTED' : applied;
    }
    if (result.outcome === 'FAILED' || result.outcome === 'NOT_FOUND') {
      // The provider answered that nothing moved (a transfer call has no "not found" result of its own).
      return this.fail(row.id, row.ref, result.failureCode ?? 'PROVIDER_FAILED');
    }
    // TIMEOUT: the outcome is unknown; fetch by reference once before deciding (vendor criterion 4).
    const fetched = this.observe(
      'fetchTransferByRef',
      await this.provider.fetchTransferByRef(row.ref),
    );
    if (fetched.outcome === 'OK' && fetched.data !== undefined) {
      const applied = await this.applyMovement(row.id, row.ref, fetched.data);
      return applied === 'UNCHANGED' ? 'SUBMITTED' : applied;
    }
    if (row.status !== 'SUBMITTED') return 'UNKNOWN';
    const moved = await this.db.tx(async () => {
      const current = await this.lockAndRead(row.id);
      if (current?.status !== 'SUBMITTED' || current.ref !== row.ref) return false;
      return this.transition(current, 'UNKNOWN', 'PROVIDER_TIMEOUT', SYSTEM);
    });
    return moved ? 'UNKNOWN' : 'UNCHANGED';
  }

  /** DONE + E4 in one transaction, only for the transaction that wins (§9 DONE). */
  private done(instructionId: string, providerRef: string): Promise<ReleaseStepResult> {
    return this.outsideTx(() =>
      this.db.tx(async () => {
        const row = await this.lockAndRead(instructionId);
        if (row === undefined) return 'UNCHANGED';
        if (row.status !== 'SUBMITTED' && row.status !== 'UNKNOWN' && row.status !== 'FAILED') {
          return 'UNCHANGED';
        }
        if (row.booking_id === null) return this.deductionsWaitForP8(row);
        const now = this.clock.now();
        const won = await this.transition(row, 'DONE', 'PROVIDER_SUCCEEDED', PROVIDER, {
          providerRef,
          resolvedAt: now,
        });
        if (!won) return 'UNCHANGED';
        await this.ledger.post({
          ...e4Release({ bookingId: row.booking_id, amountPaise: row.amount_paise }),
          cause: { type: RELEASE_INSTRUCTION_AGGREGATE, id: row.id },
          actor: PROVIDER,
          occurredAt: now,
        });
        this.metrics.emit('money.release.done_total', 1, 'Count', { kind: row.kind });
        return 'DONE';
      }),
    );
  }

  /**
   * SUBMITTED / UNKNOWN → FAILED for the current reference (an earlier reference's failure changes nothing). On the
   * last attempt (`attempt_no ≥ CFG-REFUND-RETRIES`) the same transaction opens one `RETRIES_EXHAUSTED` item (§9).
   */
  private fail(
    instructionId: string,
    ref: string,
    code: string | null,
  ): Promise<ReleaseStepResult> {
    return this.outsideTx(async () => {
      let exhausted = undefined as string | undefined;
      const result = await this.db.tx(async (): Promise<ReleaseStepResult> => {
        const row = await this.lockAndRead(instructionId);
        if (row === undefined || row.ref !== ref) return 'UNCHANGED';
        if (row.status !== 'SUBMITTED' && row.status !== 'UNKNOWN') return 'UNCHANGED';
        const failure = (code ?? 'PROVIDER_FAILED').slice(0, 60);
        const won = await this.transition(row, 'FAILED', `PROVIDER_FAILED:${failure}`, PROVIDER);
        if (!won) return 'UNCHANGED';
        this.metrics.emit('money.release.failed_total', 1, 'Count', {
          kind: row.kind,
          attempt: String(row.attempt_no),
        });
        const retries = await this.config.get('CFG-REFUND-RETRIES');
        if (row.attempt_no < retries) return 'FAILED';
        const now = this.clock.now();
        const [item] = await this.db.query(
          insertReleaseRetriesExhaustedItem,
          uuidv7(),
          now,
          istDate(now),
          row.ref,
          row.amount_paise,
          row.booking_id,
          row.id,
        );
        exhausted = item?.id;
        this.logger.error({
          msg: 'release instruction failed on its last attempt (reconciliation item for finance)',
          alert: 'P2',
          instructionId: row.id,
          kind: row.kind,
          attemptNo: row.attempt_no,
        });
        return 'FAILED_TERMINAL';
      });
      // Architecture §8.6: RETRIES_EXHAUSTED holds the booking's payable items (money spec §13.1), in its own
      // transaction after the commit (items rank 12 must not follow a rank-14.3 instruction lock); the daily
      // `money.reconcile` places any hold missed here.
      if (exhausted !== undefined) await this.reconItems.ensureHold(exhausted);
      return result;
    });
  }

  /** DEDUCTIONS instructions are planned, submitted and posted (E6d) by the P8 payout run. */
  private deductionsWaitForP8(row: ReleaseInstructionRow): ReleaseStepResult {
    this.logger.warn({
      msg: 'DEDUCTIONS release instructions are handled from P8',
      instructionId: row.id,
    });
    return 'UNCHANGED';
  }

  private async lock(instructionId: string): Promise<void> {
    await this.db.lockSet([{ table: 'pay_release_instruction', keys: [instructionId] }]);
  }

  private async lockAndRead(instructionId: string): Promise<ReleaseInstructionRow | undefined> {
    await this.lock(instructionId);
    const [row] = await this.db.query(releaseInstructionById, instructionId);
    return row;
  }

  /** A conditional transition (money spec §3: RELEASE_INSTRUCTION_TRANSITIONS only) with its `pay_state_event`. */
  private async transition(
    row: ReleaseInstructionRow,
    to: ReleaseInstructionStatus,
    cause: string,
    actor: Actor,
    change: { submittedAt?: Date; providerRef?: string; resolvedAt?: Date } = {},
  ): Promise<boolean> {
    if (!isReleaseInstructionTransition(row.status, to)) {
      throw new Error(`release instruction transition ${row.status} → ${to} is not allowed`);
    }
    const [updated] = await this.db.query(
      transitionReleaseInstruction,
      row.id,
      row.status,
      to,
      this.clock.now(),
      change.submittedAt ?? null,
      change.providerRef ?? null,
      change.resolvedAt ?? null,
    );
    if (updated === undefined) return false;
    await this.stateEvent(row.id, row.status, to, cause, actor);
    this.metrics.emit('money.release.transition_total', 1, 'Count', { from: row.status, to });
    return true;
  }

  private async stateEvent(
    instructionId: string,
    from: ReleaseInstructionStatus | null,
    to: ReleaseInstructionStatus,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    await this.db.execute(
      insertPayStateEvent,
      uuidv7(),
      this.clock.now(),
      RELEASE_INSTRUCTION_AGGREGATE,
      instructionId,
      from,
      to,
      cause.slice(0, 120),
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }

  /** Provider calls never run inside a transaction (money spec §5.4). */
  private outsideTx<T>(call: () => Promise<T>): Promise<T> {
    return this.db.inTransaction() ? this.db.detached(call) : call();
  }

  private observe<T>(op: string, result: ProviderResult<T>): ProviderResult<T> {
    this.metrics.emit('money.provider.call_total', 1, 'Count', { op, outcome: result.outcome });
    this.metrics.emit('money.provider.latency_ms', result.durationMs, 'Milliseconds', { op });
    return result;
  }
}

/** Handler `money.submit-release` (money spec §9) on `money.release.planned`, after the plan committed. */
@Injectable()
export class SubmitReleaseHandler {
  constructor(private readonly releases: ReleaseInstructions) {}

  @OnEvent('money.release.planned', { handler: 'money.submit-release' })
  async onPlanned(payload: EventPayload<'money.release.planned'>): Promise<void> {
    await this.releases.submit(payload.instructionId);
  }
}
