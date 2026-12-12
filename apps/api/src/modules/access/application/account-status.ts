// Suspend and reinstate (access spec §3.1, §6.4, §9.4; PRD §3.2, §3.5; AUTH-003, AUTH-005; arch §7.1, §8.1):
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
import {
  openRestrictionReasons,
  setUserStatus,
  type UserStatusRow,
  userStatusById,
} from '../infrastructure/recovery.sql.js';
import { Sessions } from './sessions.js';

const HOUR_MS = 60 * 60 * 1000;

/** State-event cause of a reinstatement (§3.1). */
export const REINSTATE_CAUSE = 'REINSTATED';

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

/** A staff actor must hold a role of the command; the system may always run it (a staff endpoint checks first). */
function requireMayRun(actor: Actor, command: 'USER_SUSPEND'): void {
  if (actor.type === 'SYSTEM') return;
  if (actor.type === 'STAFF' && roleMayRun(actor.roles ?? [], command)) return;
  throw new DomainError('FORBIDDEN');
}
