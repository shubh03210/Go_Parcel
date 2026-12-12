// Kernel `approvals`: the two-person mechanism only (platform spec §7.2; PRD §3.5 ✋ actions; architecture
// §10.1). A proposer stores an approval; a different staff member holding a permitted role approves it, and
// the registered action handler runs once, in the approver's transaction — or rejects it. Every step is
// audited. The store (`adm_pending_approval`) is backoffice's (access spec §6.5).
import {
  type Actor,
  type ApprovalAction,
  STAFF_COMMANDS,
  isApprovalAction,
  roleMayRun,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Audit } from '../audit/audit.js';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { DomainError } from '../errors/domain-error.js';
import { Idempotency } from '../idempotency/idempotency.js';
import { ApprovalStore, type StoredApproval } from './approval-store.js';

function mayRun(actor: Actor, action: ApprovalAction): boolean {
  return actor.type === 'STAFF' && roleMayRun(actor.roles ?? [], action);
}

export interface ApprovalContext {
  readonly approvalId: string;
  readonly proposedBy: string;
  readonly approvedBy: string;
  readonly reasonCode: string;
}

export type ApprovalHandler = (payload: unknown, context: ApprovalContext) => Promise<void>;

export interface Proposal {
  readonly action: ApprovalAction;
  readonly targetType: string;
  readonly targetId: string | null;
  readonly payload: unknown;
  readonly reasonCode: string;
  readonly proposer: Actor;
  readonly expiresAt: Date;
}

@Injectable()
export class Approvals {
  private readonly handlers = new Map<ApprovalAction, ApprovalHandler>();

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly audit: Audit,
    private readonly store: ApprovalStore,
  ) {}

  /** Each two-person command registers its handler once (by its owning module, at start). */
  register(action: ApprovalAction, handler: ApprovalHandler): void {
    if (!isApprovalAction(action)) throw new Error(`${String(action)} is not a two-person command`);
    if (this.handlers.has(action))
      throw new Error(`approval handler ${action} is registered twice`);
    this.handlers.set(action, handler);
  }

  /** Stores the proposal and audits it; the HTTP layer answers `202 APPROVAL_REQUIRED` with the id. */
  async propose(proposal: Proposal): Promise<{ approvalId: string }> {
    if (!mayRun(proposal.proposer, proposal.action)) throw new DomainError('FORBIDDEN');
    if (!this.handlers.has(proposal.action)) throw new Error(`no handler for ${proposal.action}`);
    const now = this.clock.now();
    if (proposal.expiresAt.getTime() <= now.getTime())
      throw new Error('approval expiry is in the past');
    const approvalId = uuidv7({ msecs: now.getTime() });
    await this.db.tx(async () => {
      await this.store.insert({
        id: approvalId,
        action: proposal.action,
        targetType: proposal.targetType,
        targetId: proposal.targetId,
        payload: proposal.payload,
        reasonCode: proposal.reasonCode,
        proposedBy: proposal.proposer.id,
        expiresAt: proposal.expiresAt,
        status: 'PENDING',
        decidedBy: null,
      });
      await this.audit.record({
        action: `APPROVAL_PROPOSED:${proposal.action}`,
        entityType: proposal.targetType,
        entityId: proposal.targetId,
        reasonCode: proposal.reasonCode,
        actor: proposal.proposer,
        after: { approvalId, action: proposal.action, payload: proposal.payload },
      });
    });
    return { approvalId };
  }

  /**
   * Approves and executes. FORBIDDEN if the approver is the proposer or lacks a permitted role; NOT_FOUND if
   * unknown, expired or already decided. The handler runs in the same transaction as the approval.
   */
  async approve(approvalId: string, approver: Actor): Promise<void> {
    await this.db.tx(async () => {
      const now = this.clock.now();
      const approval = await this.pending(approvalId, now);
      this.requireDecider(approver, approval);
      const handler = this.handlers.get(approval.action);
      if (handler === undefined) throw new Error(`no handler for ${approval.action}`);
      if (!(await this.store.markExecuted(approvalId, approver.id, now))) {
        throw new DomainError('NOT_FOUND');
      }
      await handler(approval.payload, {
        approvalId,
        proposedBy: approval.proposedBy,
        approvedBy: approver.id,
        reasonCode: approval.reasonCode,
      });
      await this.audit.record({
        action: `APPROVAL_EXECUTED:${approval.action}`,
        entityType: approval.targetType,
        entityId: approval.targetId,
        reasonCode: approval.reasonCode,
        actor: approver,
        before: { approvalId, proposedBy: approval.proposedBy, status: 'PENDING' },
        after: { approvalId, approvedBy: approver.id, status: 'EXECUTED' },
      });
    });
  }

  /**
   * Rejects a pending approval: nothing is executed. The same rules as `approve` (a different staff member with a
   * permitted role; NOT_FOUND if unknown, expired or already decided). Audited as `APPROVAL_REJECTED:<action>`.
   */
  async reject(approvalId: string, rejecter: Actor): Promise<void> {
    await this.db.tx(async () => {
      const now = this.clock.now();
      const approval = await this.pending(approvalId, now);
      this.requireDecider(rejecter, approval);
      if (!(await this.store.markRejected(approvalId, rejecter.id, now))) {
        throw new DomainError('NOT_FOUND');
      }
      await this.audit.record({
        action: `APPROVAL_REJECTED:${approval.action}`,
        entityType: approval.targetType,
        entityId: approval.targetId,
        reasonCode: approval.reasonCode,
        actor: rejecter,
        before: { approvalId, proposedBy: approval.proposedBy, status: 'PENDING' },
        after: { approvalId, rejectedBy: rejecter.id, status: 'REJECTED' },
      });
    });
  }

  /**
   * The approver or rejecter: a staff member with a permitted role who is not the proposer. A refusal is FORBIDDEN
   * and, inside an idempotent request, is audited as `AUTHZ_DENIED` after the rollback (PRD admin common AC 1).
   */
  private requireDecider(actor: Actor, approval: StoredApproval): void {
    if (mayRun(actor, approval.action) && actor.id !== approval.proposedBy) return;
    if (Idempotency.inRequest()) {
      Idempotency.afterRollback(() => this.audit.record(Audit.deniedEntry(actor, approval.action)));
    }
    throw new DomainError('FORBIDDEN');
  }

  /** The approval, locked, if it is still PENDING and not expired; otherwise NOT_FOUND. */
  private async pending(approvalId: string, now: Date): Promise<StoredApproval> {
    const approval = await this.store.getForUpdate(approvalId, now);
    if (approval?.status !== 'PENDING') throw new DomainError('NOT_FOUND');
    if (approval.expiresAt.getTime() <= now.getTime()) throw new DomainError('NOT_FOUND');
    return approval;
  }

  /** Mode of a staff command, for callers deciding whether to propose or run directly. */
  static modeOf(action: keyof typeof STAFF_COMMANDS): 'AUDITED' | 'TWO_PERSON' {
    return STAFF_COMMANDS[action].mode;
  }
}
