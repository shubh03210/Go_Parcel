// Port for stored approvals (platform spec §7.2). Backoffice implements it on `adm_pending_approval` in
// P2-05, writing on the current Db transaction; until then the kernel has an in-memory store for tests and
// an "unavailable" store for the running app (no staff endpoints exist before P2-05).
import type { ApprovalAction } from '@goparcel/contracts';

export type ApprovalStatus = 'PENDING' | 'EXECUTED';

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
  readonly approvedBy: string | null;
}

export abstract class ApprovalStore {
  abstract insert(approval: StoredApproval): Promise<void>;
  /** Reads the approval and locks it for this transaction (the store's own row lock). */
  abstract getForUpdate(id: string): Promise<StoredApproval | undefined>;
  /** PENDING → EXECUTED with the approver; false if it was not PENDING (executes at most once). */
  abstract markExecuted(id: string, approvedBy: string, at: Date): Promise<boolean>;
}

/** Kernel tests only: no transaction semantics. */
export class InMemoryApprovalStore extends ApprovalStore {
  readonly rows = new Map<string, StoredApproval>();

  insert(approval: StoredApproval): Promise<void> {
    this.rows.set(approval.id, approval);
    return Promise.resolve();
  }

  getForUpdate(id: string): Promise<StoredApproval | undefined> {
    return Promise.resolve(this.rows.get(id));
  }

  markExecuted(id: string, approvedBy: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (row?.status !== 'PENDING') return Promise.resolve(false);
    this.rows.set(id, { ...row, status: 'EXECUTED', approvedBy });
    return Promise.resolve(true);
  }
}

/** The running app's store until backoffice provides `adm_pending_approval` (P2-05). */
export class UnavailableApprovalStore extends ApprovalStore {
  private static error(): Error {
    return new Error('approvals need adm_pending_approval (backoffice, P2-05)');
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
}
