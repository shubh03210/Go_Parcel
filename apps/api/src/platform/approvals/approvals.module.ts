import { type DynamicModule, Module, type Type } from '@nestjs/common';
import { ApprovalStore, UnavailableApprovalStore } from './approval-store.js';
import { Approvals } from './approvals.js';

export interface ApprovalsModuleOptions {
  /** A ready store instance (kernel tests: the in-memory store). */
  readonly store?: ApprovalStore;
  /**
   * The store as an injectable class: backoffice's `PendingApprovalStore` on `adm_pending_approval` in the
   * running processes (access spec §6.5). It may depend only on global kernel providers; AppModule and
   * WorkerModule pass it, so the kernel never imports a module itself.
   */
  readonly storeClass?: Type<ApprovalStore>;
}

/** Both processes. Without a store it uses UnavailableApprovalStore (every call fails). */
@Module({})
export class ApprovalsModule {
  static forRoot(options: ApprovalsModuleOptions = {}): DynamicModule {
    const store =
      options.storeClass !== undefined
        ? { provide: ApprovalStore, useClass: options.storeClass }
        : { provide: ApprovalStore, useValue: options.store ?? new UnavailableApprovalStore() };
    return {
      module: ApprovalsModule,
      global: true,
      providers: [store, Approvals],
      exports: [Approvals, ApprovalStore],
    };
  }
}
