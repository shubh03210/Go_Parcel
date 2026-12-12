// Account status commands (access spec §3.1, §3.2, §6.4, §9.4, §10; PRD §3.2, §3.5; AUTH-003, AUTH-005; arch §7.1,
// §8.1):
// - `access.restrict` / `access.liftRestriction` (P2-08a): open or lift an `idn_restriction` row; ACTIVE ↔
//   RESTRICTED while the account is neither SUSPENDED, PENDING_DELETION nor DELETED (then only the rows change);
//   `status_reason` = the oldest open reason; `access.user.restricted` once per ACTIVE → RESTRICTED (the cascade
//   runs once), `access.user.reinstated` on the last lift; an audit row when staff act.
// - `access.requireActive` (P2-08a): the eligibility check of higher modules (`ACCOUNT_RESTRICTED`,
//   `ACCOUNT_SUSPENDED`).
// - `access.suspend(userId, reason, actor)` (`USER_SUSPEND`, ⚠ OPS / SA): ACTIVE or RESTRICTED → SUSPENDED with
//   `status_reason` = the suspension reason (OP-23), every session revoked (`SUSPENDED`), a state event (the appeal
//   subject), `access.user.suspended` and an audit row, in one transaction. No-op when already SUSPENDED.
// - `access.reinstate` (`USER_REINSTATE`, ✋ SA): proposed through the kernel `approvals`; the registered handler
//   runs in the approver's transaction: SUSPENDED → ACTIVE, or RESTRICTED while restriction rows are open (it lifts
//   none), with a state event, `access.user.reinstated` and the approver's audit row.
// Locks (§2.4): idn_user (update) → idn_restriction → idn_session (bulk revoke).
import {
  type Actor,
  APPROVAL_TTL_HOURS,
  type RestrictionReason,
  roleMayRun,
  STAFF_REASON_CODE,
  SUSPENSION_REASONS,
  type SuspensionReason,
} from '@goparcel/contracts';
import { Injectable, type OnModuleInit, Optional } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { z } from 'zod';
import { type ApprovalContext, Approvals } from '../../../platform/approvals/index.js';
import { Audit } from '../../../platform/audit/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { insertUserStateEvent } from '../infrastructure/account.sql.js';
import { openRestrictionReasons as openReasonsInBannerOrder } from '../infrastructure/profile.sql.js';
import {
  openRestrictionReasons,
  setUserStatus,
  type UserStatusRow,
  userStatusById,
} from '../infrastructure/recovery.sql.js';
import {
  insertRestriction,
  liftOpenRestriction,
  openRestrictionOf,
  setStatusReason,
} from '../infrastructure/restriction.sql.js';
import {
  assertRestrictionReason,
  RESTRICTION_LIFTED_CAUSE,
  requireActiveStatus,
  requireMayLift,
  requireMayOpen,
} from './restriction-rules.js';
import { Sessions } from './sessions.js';

const HOUR_MS = 60 * 60 * 1000;

/** State-event cause of a reinstatement (§3.1). */
export const REINSTATE_CAUSE = 'REINSTATED';

/** What `access.restrict` did (§10): the open row of the reason, and whether this call opened it. */
export interface RestrictResult {
  readonly restrictionId: string;
  readonly opened: boolean;
}

/** Approval payload `data` of `USER_REINSTATE`: ids only (schema §8.4). */
const reinstatePayload = z.object({ userId: z.uuid() }).strict();

@Injectable()
export class AccountStatus implements OnModuleInit {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly audit: Audit,
    private readonly outbox: Outbox,
    private readonly sessions: Sessions,
    @Optional() private readonly approvals?: Approvals,
  ) {}

  onModuleInit(): void {
    // The two-person reinstatement runs only as an executed approval (platform spec §7.2; access spec §6.4).
    this.approvals?.register('USER_REINSTATE', (payload, context) =>
      this.executeReinstate(reinstatePayload.parse(payload).userId, context),
    );
  }

  /**
   * `access.suspend` (§9.4), on the caller's transaction. Returns whether the status changed (false when already
   * SUSPENDED). Errors: `NOT_FOUND` (unknown account), `STATE_CONFLICT` (`currentStatus`) from PENDING_DELETION or
   * DELETED, `FORBIDDEN` for an actor that may not run `USER_SUSPEND`.
   */
  async suspend(userId: string, reason: SuspensionReason, actor: Actor): Promise<boolean> {
    if (!(SUSPENSION_REASONS as readonly string[]).includes(reason)) {
      throw new Error(`${reason} is not a suspension reason`);
    }
    requireMayRun(actor, 'USER_SUSPEND');
    if (!isUuid(userId)) throw new DomainError('NOT_FOUND');
    return this.db.tx(async () => {
      const user = await this.lockUser(userId);
      if (user.status === 'SUSPENDED') return false;
      if (user.status !== 'ACTIVE' && user.status !== 'RESTRICTED') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: user.status });
      }
      const now = this.clock.now();
      await this.changeStatus(userId, now, user, 'SUSPENDED', reason);
      const stateEventId = await this.stateEvent(
        userId,
        now,
        user.status,
        'SUSPENDED',
        reason,
        actor,
      );
      const revokedSessions = await this.sessions.revokeAll(
        { type: 'USER', id: userId },
        'SUSPENDED',
      );
      await this.outbox.emit({
        name: 'access.user.suspended',
        aggregateType: 'idn_user',
        aggregateId: userId,
        payload: { userId, stateEventId },
      });
      await this.audit.record({
        action: 'USER_SUSPEND',
        entityType: 'idn_user',
        entityId: userId,
        reasonCode: reason,
        actor,
        before: { status: user.status, statusReason: user.status_reason },
        after: { status: 'SUSPENDED', statusReason: reason, stateEventId, revokedSessions },
      });
      return true;
    });
  }

  /**
   * Proposes `USER_REINSTATE` (§9.4); the caller answers `202 APPROVAL_REQUIRED` with the id. Errors: `NOT_FOUND`,
   * `STATE_CONFLICT` (`currentStatus`) when the account is not SUSPENDED (checked again at execution),
   * `VALIDATION_FAILED` for a reason that is not a reason code, `FORBIDDEN` (kernel: not a senior administrator).
   */
  async proposeReinstate(
    userId: string,
    reasonCode: string,
    actor: Actor,
  ): Promise<{ approvalId: string }> {
    if (this.approvals === undefined) throw new Error('reinstatement needs the kernel approvals');
    if (!STAFF_REASON_CODE.test(reasonCode)) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'reason', code: 'invalid_format' }],
      });
    }
    if (!isUuid(userId)) throw new DomainError('NOT_FOUND');
    const [user] = await this.db.query(userStatusById, userId);
    if (user === undefined || user.status === 'DELETED') throw new DomainError('NOT_FOUND');
    if (user.status !== 'SUSPENDED') {
      throw new DomainError('STATE_CONFLICT', { currentStatus: user.status });
    }
    return this.approvals.propose({
      action: 'USER_REINSTATE',
      targetType: 'idn_user',
      targetId: userId,
      payload: { userId },
      reasonCode,
      proposer: actor,
      expiresAt: new Date(this.clock.now().getTime() + APPROVAL_TTL_HOURS * HOUR_MS),
    });
  }

  /** The approved reinstatement (`access.reinstate`), in the approver's transaction after the kernel locked it. */
  private async executeReinstate(userId: string, context: ApprovalContext): Promise<void> {
    const user = await this.lockUser(userId);
    if (user.status !== 'SUSPENDED') {
      throw new DomainError('STATE_CONFLICT', { currentStatus: user.status });
    }
    const open = await this.db.query(openRestrictionReasons, userId);
    const to = open.length > 0 ? 'RESTRICTED' : 'ACTIVE';
    const statusReason = open[0]?.reason ?? null;
    const now = this.clock.now();
    const approver: Actor = { type: 'STAFF', id: context.approvedBy };
    await this.changeStatus(userId, now, user, to, statusReason);
    const stateEventId = await this.stateEvent(
      userId,
      now,
      'SUSPENDED',
      to,
      REINSTATE_CAUSE,
      approver,
    );
    await this.outbox.emit({
      name: 'access.user.reinstated',
      aggregateType: 'idn_user',
      aggregateId: userId,
      payload: { userId, status: to },
    });
    await this.audit.record({
      action: 'USER_REINSTATE',
      entityType: 'idn_user',
      entityId: userId,
      reasonCode: context.reasonCode,
      actor: approver,
      before: { status: user.status, statusReason: user.status_reason },
      after: {
        status: to,
        statusReason,
        stateEventId,
        proposedBy: context.proposedBy,
        approvedBy: context.approvedBy,
        approvalId: context.approvalId,
      },
    });
  }

  /**
   * `access.restrict` (§10), on the caller's transaction. Opens a row for the reason unless one is open (then a
   * no-op that returns it). ACTIVE → RESTRICTED with `status_reason` = the oldest open reason, a state event
   * (cause = the reason) and `access.user.restricted`; already RESTRICTED → `status_reason` recomputed, no event;
   * SUSPENDED, PENDING_DELETION, DELETED → the row only. A staff actor's call is audited (`USER_RESTRICT`).
   * Errors: `FORBIDDEN` (an actor that may not open the reason, §3.2), `NOT_FOUND` (unknown account).
   */
  async restrict(
    userId: string,
    reason: RestrictionReason,
    actor: Actor,
    note?: string,
  ): Promise<RestrictResult> {
    assertRestrictionReason(reason);
    requireMayOpen(reason, actor);
    if (!isUuid(userId)) throw new DomainError('NOT_FOUND');
    return this.db.tx(async () => {
      const user = await this.lockUser(userId);
      const [open] = await this.db.query(openRestrictionOf, userId, reason);
      if (open !== undefined) return { restrictionId: open.id, opened: false };
      const now = this.clock.now();
      const restrictionId = uuidv7({ msecs: now.getTime() });
      await this.db.execute(
        insertRestriction,
        restrictionId,
        now,
        userId,
        reason,
        actor.type,
        actorIdOf(actor),
        note ?? null,
      );
      let after: { status: string; statusReason: string | null; stateEventId?: string } = {
        status: user.status,
        statusReason: user.status_reason,
      };
      if (user.status === 'ACTIVE') {
        const statusReason = await this.oldestOpenReason(userId);
        await this.changeStatus(userId, now, user, 'RESTRICTED', statusReason);
        const stateEventId = await this.stateEvent(
          userId,
          now,
          'ACTIVE',
          'RESTRICTED',
          reason,
          actor,
        );
        await this.outbox.emit({
          name: 'access.user.restricted',
          aggregateType: 'idn_user',
          aggregateId: userId,
          payload: { userId, reason, restrictionId },
        });
        after = { status: 'RESTRICTED', statusReason, stateEventId };
      } else if (user.status === 'RESTRICTED') {
        after = { status: 'RESTRICTED', statusReason: await this.recomputeReason(userId, now) };
      }
      if (actor.type === 'STAFF') {
        await this.audit.record({
          action: 'USER_RESTRICT',
          entityType: 'idn_user',
          entityId: userId,
          reasonCode: reason,
          note: note ?? null,
          actor,
          before: { status: user.status, statusReason: user.status_reason },
          after: { ...after, restrictionId },
        });
      }
      return { restrictionId, opened: true };
    });
  }

  /**
   * `access.liftRestriction` (§10), on the caller's transaction. Lifts the open row of the reason; returns false
   * (no-op) when none is open. The last lift of a RESTRICTED account → ACTIVE, a state event and
   * `access.user.reinstated { status: 'ACTIVE' }`; otherwise `status_reason` is recomputed. A staff actor's call is
   * audited (`USER_LIFT_RESTRICTION`). Errors: `RESTRICTION_NOT_LIFTABLE` (staff and `DUES`, PD-58), `FORBIDDEN`
   * (another actor the reason does not allow, §3.2), `NOT_FOUND`.
   */
  async liftRestriction(
    userId: string,
    reason: RestrictionReason,
    actor: Actor,
    note?: string,
  ): Promise<boolean> {
    assertRestrictionReason(reason);
    requireMayLift(reason, actor);
    if (!isUuid(userId)) throw new DomainError('NOT_FOUND');
    return this.db.tx(async () => {
      const user = await this.lockUser(userId);
      const now = this.clock.now();
      const [lifted] = await this.db.query(
        liftOpenRestriction,
        userId,
        reason,
        now,
        actor.type,
        actorIdOf(actor),
      );
      if (lifted === undefined) return false;
      let after: { status: string; statusReason: string | null; stateEventId?: string } = {
        status: user.status,
        statusReason: user.status_reason,
      };
      if (user.status === 'RESTRICTED') {
        const statusReason = await this.oldestOpenReason(userId);
        if (statusReason === null) {
          await this.changeStatus(userId, now, user, 'ACTIVE', null);
          const stateEventId = await this.stateEvent(
            userId,
            now,
            'RESTRICTED',
            'ACTIVE',
            RESTRICTION_LIFTED_CAUSE,
            actor,
          );
          await this.outbox.emit({
            name: 'access.user.reinstated',
            aggregateType: 'idn_user',
            aggregateId: userId,
            payload: { userId, status: 'ACTIVE' },
          });
          after = { status: 'ACTIVE', statusReason: null, stateEventId };
        } else {
          after = { status: 'RESTRICTED', statusReason: await this.recomputeReason(userId, now) };
        }
      }
      if (actor.type === 'STAFF') {
        await this.audit.record({
          action: 'USER_LIFT_RESTRICTION',
          entityType: 'idn_user',
          entityId: userId,
          reasonCode: reason,
          note: note ?? null,
          actor,
          before: { status: user.status, statusReason: user.status_reason },
          after: { ...after, restrictionId: lifted.id },
        });
      }
      return true;
    });
  }

  /**
   * `access.requireActive` (§10), on the caller's transaction: FOR SHARE (FOR UPDATE with `forUpdate`) on the
   * user, then ACTIVE passes; RESTRICTED → `ACCOUNT_RESTRICTED` (`restrictionReasons`, banner order); SUSPENDED →
   * `ACCOUNT_SUSPENDED`; PENDING_DELETION → `FORBIDDEN`; DELETED or unknown → `NOT_FOUND`.
   */
  async requireActive(userId: string, options: { forUpdate?: boolean } = {}): Promise<void> {
    if (!isUuid(userId)) throw new DomainError('NOT_FOUND');
    await this.db.tx(async () => {
      await this.db.lockSet([
        {
          table: 'idn_user',
          keys: [userId],
          ...(options.forUpdate === true ? {} : { mode: 'share' as const }),
        },
      ]);
      const [user] = await this.db.query(userStatusById, userId);
      const reasons =
        user?.status === 'RESTRICTED'
          ? (await this.db.query(openReasonsInBannerOrder, userId)).map((r) => {
              assertRestrictionReason(r.reason);
              return r.reason;
            })
          : [];
      requireActiveStatus(user?.status, reasons);
    });
  }

  /** The oldest open reason (§3.1 `status_reason`), or null when no row is open. */
  private async oldestOpenReason(userId: string): Promise<RestrictionReason | null> {
    const [oldest] = await this.db.query(openRestrictionReasons, userId);
    if (oldest === undefined) return null;
    assertRestrictionReason(oldest.reason);
    return oldest.reason;
  }

  /** A RESTRICTED account keeps its status; `status_reason` follows the oldest open row (§3.1). */
  private async recomputeReason(userId: string, now: Date): Promise<string | null> {
    const statusReason = await this.oldestOpenReason(userId);
    await this.db.execute(setStatusReason, userId, now, 'RESTRICTED', statusReason);
    return statusReason;
  }

  /** Locks the user and its restriction rows (§2.4) and reads the status; `NOT_FOUND` for an unknown account. */
  private async lockUser(userId: string): Promise<UserStatusRow> {
    await this.db.lockSet([
      { table: 'idn_user', keys: [userId] },
      { table: 'idn_restriction', keys: [userId] },
    ]);
    const [user] = await this.db.query(userStatusById, userId);
    if (user === undefined) throw new DomainError('NOT_FOUND');
    return user;
  }

  private async changeStatus(
    userId: string,
    now: Date,
    from: UserStatusRow,
    to: string,
    statusReason: string | null,
  ): Promise<void> {
    const changed = await this.db.execute(
      setUserStatus,
      userId,
      now,
      from.status,
      to,
      statusReason,
    );
    // The row is locked, so the status read above is current.
    if (changed !== 1) throw new Error(`idn_user ${userId} changed under its lock`);
  }

  private async stateEvent(
    userId: string,
    now: Date,
    from: string,
    to: string,
    cause: string,
    actor: Actor,
  ): Promise<string> {
    const id = uuidv7({ msecs: now.getTime() });
    await this.db.execute(
      insertUserStateEvent,
      id,
      now,
      userId,
      from,
      to,
      cause,
      actor.type,
      actor.type === 'SYSTEM' ? null : actor.id,
      RequestContext.requestId() ?? 'none',
    );
    return id;
  }
}

/** The actor id stored with a row: none for the system (schema §1.3a). */
const actorIdOf = (actor: Actor): string | null => (actor.type === 'SYSTEM' ? null : actor.id);

/** A staff actor must hold a role of the command; the system may always run it (a staff endpoint checks first). */
function requireMayRun(actor: Actor, command: 'USER_SUSPEND'): void {
  if (actor.type === 'SYSTEM') return;
  if (actor.type === 'STAFF' && roleMayRun(actor.roles ?? [], command)) return;
  throw new DomainError('FORBIDDEN');
}
