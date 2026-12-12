// Port for stored approvals (platform spec §7.2). Backoffice implements it on `adm_pending_approval`
// (`PendingApprovalStore`, P2-05; access spec §6.5), writing on the current Db transaction; the kernel keeps an
// in-memory store for its own tests and an "unavailable" store for processes built without backoffice.
import type { ApprovalAction } from '@goparcel/contracts';

/** EXECUTED is stored by backoffice as APPROVED with `executed_at` (access spec §6.5). */
export type ApprovalStatus = 'PENDING' | 'EXECUTED' | 'REJECTED' | 'EXPIRED';

export interface StoredApproval {
  readonly id: string;
  readonly action: ApprovalAction;
  readonly targetType: string;
  readonly targetId: string | null;
  readonly payload: unknown;
  readonly reasonCode: string;
  readonly proposedBy: string;
  readonly expiresAt: Date;
  readonly status: ApprovalStatus;
  /** The staff member who approved (EXECUTED) or rejected (REJECTED) it. */
  readonly decidedBy: string | null;
}

export abstract class ApprovalStore {
  abstract insert(approval: StoredApproval): Promise<void>;
  /**
   * Reads the approval and locks it for this transaction (FOR UPDATE, rank 0). A PENDING approval whose
   * `expiresAt` is not after `now` comes back EXPIRED, and the store records that so it outlives a rollback of the
   * caller's request.
   */
  abstract getForUpdate(id: string, now: Date): Promise<StoredApproval | undefined>;
  /** PENDING → EXECUTED with the approver; false if it was not PENDING (executes at most once). */
  abstract markExecuted(id: string, approvedBy: string, at: Date): Promise<boolean>;
  /** PENDING → REJECTED with the rejecter; false if it was not PENDING. */
  abstract markRejected(id: string, rejectedBy: string, at: Date): Promise<boolean>;
}

/** Kernel tests only: no transaction semantics. */
export class InMemoryApprovalStore extends ApprovalStore {
  readonly rows = new Map<string, StoredApproval>();

  insert(approval: StoredApproval): Promise<void> {
    this.rows.set(approval.id, approval);
    return Promise.resolve();
  }

  getForUpdate(id: string, now: Date): Promise<StoredApproval | undefined> {
    const row = this.rows.get(id);
    if (row?.status === 'PENDING' && row.expiresAt.getTime() <= now.getTime()) {
      const expired: StoredApproval = { ...row, status: 'EXPIRED' };
      this.rows.set(id, expired);
      return Promise.resolve(expired);
    }
    return Promise.resolve(row);
  }

  markExecuted(id: string, approvedBy: string): Promise<boolean> {
    return Promise.resolve(this.decide(id, 'EXECUTED', approvedBy));
  }

  markRejected(id: string, rejectedBy: string): Promise<boolean> {
    return Promise.resolve(this.decide(id, 'REJECTED', rejectedBy));
  }

  private decide(id: string, status: ApprovalStatus, decidedBy: string): boolean {
    const row = this.rows.get(id);
    if (row?.status !== 'PENDING') return false;
    this.rows.set(id, { ...row, status, decidedBy });
    return true;
  }
}

/** A process built without backoffice's store (kernel tests that never propose). */
export class UnavailableApprovalStore extends ApprovalStore {
  private static error(): Error {
    return new Error('approvals need adm_pending_approval (backoffice PendingApprovalStore)');
  }

  insert(): Promise<void> {
    return Promise.reject(UnavailableApprovalStore.error());
  }

  getForUpdate(): Promise<StoredApproval | undefined> {
    return Promise.reject(UnavailableApprovalStore.error());
  }

  markExecuted(): Promise<boolean> {
    return Promise.reject(UnavailableApprovalStore.error());
  }

  markRejected(): Promise<boolean> {
    return Promise.reject(UnavailableApprovalStore.error());
  }
}
