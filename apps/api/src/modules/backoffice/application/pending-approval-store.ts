// The kernel port `ApprovalStore` on `adm_pending_approval` (access spec §6.5; platform spec §7.2). Backoffice code,
// created early with the staff tables (Plan P2-05, §10). Writes on the current Db transaction.
//
// | Kernel field                         | Column                                              |
// | `action`                             | `command`                                           |
// | `targetType`, `targetId`, `payload`  | `payload` jsonb `{ targetType, targetId, data }`    |
// | `reasonCode`                         | `reason`                                            |
// | `proposedBy`                         | `proposed_by_staff_id`                              |
// | `expiresAt`                          | `expires_at`                                        |
// | EXECUTED / REJECTED + decider        | APPROVED (+ `executed_at`) / REJECTED, `decided_*`  |
//
// `getForUpdate` locks the row (rank 0, architecture §7.2). A PENDING row past `expires_at` is set to EXPIRED when
// read; inside a request that then fails (NOT_FOUND), an after-rollback hook writes it again so it is kept.
import { isApprovalAction } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import {
  ApprovalStore,
  type ApprovalStatus,
  type StoredApproval,
} from '../../../platform/approvals/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { Idempotency } from '../../../platform/idempotency/index.js';
import {
  type ApprovalRow,
  approvalById,
  decideApproval,
  expireDue,
  insertApproval,
} from '../infrastructure/pending-approval.sql.js';

interface StoredPayload {
  readonly targetType: string;
  readonly targetId: string | null;
  readonly data: unknown;
}

const STATUS: Readonly<Record<string, ApprovalStatus>> = {
  PENDING: 'PENDING',
  APPROVED: 'EXECUTED',
  REJECTED: 'REJECTED',
  EXPIRED: 'EXPIRED',
};

@Injectable()
export class PendingApprovalStore extends ApprovalStore {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {
    super();
  }

  async insert(approval: StoredApproval): Promise<void> {
    const payload: StoredPayload = {
      targetType: approval.targetType,
      targetId: approval.targetId,
      data: approval.payload,
    };
    await this.db.execute(
      insertApproval,
      approval.id,
      this.clock.now(),
      approval.action,
      JSON.stringify(payload),
      approval.reasonCode,
      approval.proposedBy,
      approval.expiresAt,
    );
  }

  async getForUpdate(id: string, now: Date): Promise<StoredApproval | undefined> {
    await this.db.lockSet([{ table: 'adm_pending_approval', keys: [id] }]);
    const expired = await this.db.query(expireDue, id, now);
    if (expired.length > 0 && Idempotency.inRequest()) {
      // The caller answers NOT_FOUND, which rolls the request back: record the expiry again afterwards.
      Idempotency.afterRollback(async () => {
        await this.db.lockSet([{ table: 'adm_pending_approval', keys: [id] }]);
        await this.db.execute(expireDue, id, now);
      });
    }
    const [row] = await this.db.query(approvalById, id);
    return row === undefined ? undefined : toStored(row);
  }

  async markExecuted(id: string, approvedBy: string, at: Date): Promise<boolean> {
    return (await this.db.query(decideApproval, id, 'APPROVED', approvedBy, at)).length === 1;
  }

  async markRejected(id: string, rejectedBy: string, at: Date): Promise<boolean> {
    return (await this.db.query(decideApproval, id, 'REJECTED', rejectedBy, at)).length === 1;
  }
}

/** Maps a row to the kernel's view; refuses a row whose command is not a two-person command. */
export function toStored(row: ApprovalRow): StoredApproval {
  if (!isApprovalAction(row.command)) {
    throw new Error(`adm_pending_approval ${row.id}: ${row.command} is not a two-person command`);
  }
  const status = STATUS[row.status];
  if (status === undefined) throw new Error(`adm_pending_approval ${row.id}: unknown status`);
  const payload = row.payload as Partial<StoredPayload> | null;
  return {
    id: row.id,
    action: row.command,
    targetType: typeof payload?.targetType === 'string' ? payload.targetType : 'unknown',
    targetId: typeof payload?.targetId === 'string' ? payload.targetId : null,
    payload: payload?.data ?? null,
    reasonCode: row.reason,
    proposedBy: row.proposed_by_staff_id,
    expiresAt: row.expires_at,
    status,
    decidedBy: row.decided_by_staff_id,
  };
}
