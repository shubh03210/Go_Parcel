// The pending-approval queue (access spec §6.5, OP-15; PRD §3.5 ✋): `GET /admin/approvals` lists what the caller's
// roles may decide; approve and reject go through the kernel `approvals` (platform spec §7.2), which checks the
// role, refuses the proposer, executes the registered handler on approval and audits every step. Screens: P9-07.
import {
  type Actor,
  type PendingApproval,
  roleMayRun,
  STAFF_COMMANDS,
  type StaffCommandName,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { validate as isUuid } from 'uuid';
import { Approvals } from '../../../platform/approvals/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { expireDue, pendingApprovals } from '../infrastructure/pending-approval.sql.js';
import { toStored } from './pending-approval-store.js';

/** At most this many approvals per list (pilot volumes are a handful; oldest first). */
export const APPROVAL_LIST_LIMIT = 100;

@Injectable()
export class ApprovalQueue {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly approvals: Approvals,
  ) {}

  /** PENDING approvals of the commands the caller's roles may decide; expired ones are marked EXPIRED first. */
  async list(actor: Actor): Promise<PendingApproval[]> {
    const commands = (Object.keys(STAFF_COMMANDS) as StaffCommandName[]).filter(
      (name) => STAFF_COMMANDS[name].mode === 'TWO_PERSON' && roleMayRun(actor.roles ?? [], name),
    );
    if (commands.length === 0) return [];
    return this.db.tx(async () => {
      const now = this.clock.now();
      await this.db.query(expireDue, null, now);
      const rows = await this.db.query(pendingApprovals, commands, APPROVAL_LIST_LIMIT);
      return rows.map((row) => {
        const stored = toStored(row);
        return {
          id: stored.id,
          command: stored.action,
          targetType: stored.targetType,
          targetId: stored.targetId,
          data: stored.payload,
          reason: stored.reasonCode,
          proposedBy: stored.proposedBy,
          status: 'PENDING' as const,
          createdAt: row.created_at.toISOString(),
          expiresAt: stored.expiresAt.toISOString(),
        };
      });
    });
  }

  approve(approvalId: string, actor: Actor): Promise<void> {
    return this.approvals.approve(this.idOf(approvalId), actor);
  }

  reject(approvalId: string, actor: Actor): Promise<void> {
    return this.approvals.reject(this.idOf(approvalId), actor);
  }

  private idOf(approvalId: string): string {
    if (!isUuid(approvalId)) throw new DomainError('NOT_FOUND');
    return approvalId.toLowerCase();
  }
}
