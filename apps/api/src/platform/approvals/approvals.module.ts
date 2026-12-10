import { type DynamicModule, Module } from '@nestjs/common';
import { ApprovalStore, UnavailableApprovalStore } from './approval-store.js';
import { Approvals } from './approvals.js';

/** Both processes. `store` defaults to "unavailable" until backoffice provides one (P2-05). */
@Module({})
export class ApprovalsModule {
  static forRoot(options: { store?: ApprovalStore } = {}): DynamicModule {
    return {
      module: ApprovalsModule,
      global: true,
      providers: [
        { provide: ApprovalStore, useValue: options.store ?? new UnavailableApprovalStore() },
        Approvals,
      ],
      exports: [Approvals, ApprovalStore],
    };
  }
}
