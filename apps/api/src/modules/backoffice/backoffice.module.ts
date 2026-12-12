import { type DynamicModule, Module, type OnModuleInit, type Provider } from '@nestjs/common';
import { MaintenanceModule, OrphanChecks } from '../../platform/maintenance/index.js';
import { ApprovalQueue } from './application/approval-queue.js';
import { PendingApprovalStore } from './application/pending-approval-store.js';
import { ApprovalsController } from './http/approvals.controller.js';

export interface BackofficeModuleOptions {
  /** The HTTP process: the approval endpoints (access spec §11.2, OP-15). */
  readonly serveHttp?: boolean;
}

/**
 * Orphan checks of the FK-less references to `adm_pending_approval` (schema §9.2; access spec §2.5; platform spec
 * §5.7): rows naming an approval that does not exist.
 */
export const APPROVAL_ORPHAN_CHECKS = [
  {
    name: 'backoffice.staff-grant-approval',
    sql: `SELECT g.id FROM app.idn_staff_role_grant g
           WHERE g.approval_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM app.adm_pending_approval a WHERE a.id = g.approval_id)`,
  },
  {
    name: 'backoffice.switch-approval',
    sql: `SELECT s.id FROM app.plt_switch s
           WHERE s.approval_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM app.adm_pending_approval a WHERE a.id = s.approval_id)`,
  },
  {
    name: 'backoffice.switch-change-approval',
    sql: `SELECT c.id FROM app.plt_switch_change c
           WHERE c.approval_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM app.adm_pending_approval a WHERE a.id = c.approval_id)`,
  },
] as const;

/**
 * `backoffice` (L8; architecture §6.1). Built early in P2-05 (Plan §10): `adm_pending_approval` with its kernel
 * `ApprovalStore` (`PendingApprovalStore`, passed to `ApprovalsModule` by AppModule and WorkerModule) and the
 * approval queue endpoints (HTTP process only).
 */
@Module({})
export class BackofficeModule implements OnModuleInit {
  constructor(private readonly orphanChecks: OrphanChecks) {}

  static forRoot(options: BackofficeModuleOptions = {}): DynamicModule {
    const providers: Provider[] = options.serveHttp === true ? [ApprovalQueue] : [];
    return {
      module: BackofficeModule,
      imports: [MaintenanceModule],
      controllers: options.serveHttp === true ? [ApprovalsController] : [],
      providers,
      exports: [],
    };
  }

  onModuleInit(): void {
    for (const check of APPROVAL_ORPHAN_CHECKS) this.orphanChecks.register(check);
  }
}

export { PendingApprovalStore };
