import { type DynamicModule, Module, type OnModuleInit } from '@nestjs/common';
import { OrphanChecks } from '../../platform/maintenance/index.js';
import { AccountStatusGuard } from '../access/contracts/index.js';
import { Deliveries } from './application/deliveries.js';
import { HandoverCodes } from './application/handover-codes.js';
import { CodeRegeneration } from './application/regenerate.js';
import { TripDelayHandler } from './application/trip-delay.js';
import { CodeDisplay } from './application/code-display.js';
import { Handovers } from './application/handover.js';
import { OfflineHandovers } from './application/offline.js';
import { HandoverClaimsController } from './http/claims.controller.js';
import {
  CustodyDeliveries,
  CustodyHandover,
  CustodyRecipient,
  CustodyReports,
} from './contracts/index.js';
import {
  CodeDisplayRateLimit,
  HandoverCodesController,
  RegenerateVerifyRateLimit,
} from './http/codes.controller.js';
import { CUSTODY_ORPHAN_CHECKS } from './infrastructure/orphan-checks.js';

export interface CustodyModuleOptions {
  /** The process's single AccessModule instance (account guard, `CODE_REGEN` OTP). */
  readonly access: DynamicModule;
  /** The process's single NetworkModule instance (trip facts for stage times). */
  readonly network: DynamicModule;
  /** The HTTP process: the code routes (§14). */
  readonly serveHttp?: boolean;
  /** The worker process: the handler `custody.on-trip-delay` (§4.2). */
  readonly worker?: boolean;
}

/**
 * `custody` (L5; architecture §6.1, custody specification). P4-04 created the skeleton with the `CustodyDeliveries`
 * contract and its stubs (marketplace spec §18.3). P6-01 added the `cur_*` tables and the orphan check of the FK-less
 * `cur_delivery.booking_id`. P6-02: delivery creation with stage rounds, codes and the recipient token (§4), the
 * trip-completion read, the recipient-link read for comms, the delay handler (worker) and the counterparty
 * regenerate route (HTTP, §5.3). P6-03: the handover commands (`CustodyHandover`, §5.4, §6), the exception-report
 * read and the code display route (§5.2). P6-04: the offline support (`OfflineHandovers`, §7): stage status and the OP-11
 * pending-report marker for marketplace, and the handover-claim route (HTTP). Needs the global kernel providers (Db, Clock, Config, Crypto, Metrics, Outbox, Audit).
 */
@Module({})
export class CustodyModule implements OnModuleInit {
  constructor(private readonly orphanChecks: OrphanChecks) {}

  static forRoot(options: CustodyModuleOptions): DynamicModule {
    const http = options.serveHttp === true;
    return {
      module: CustodyModule,
      imports: [options.access, options.network],
      controllers: http ? [HandoverCodesController, HandoverClaimsController] : [],
      providers: [
        Deliveries,
        HandoverCodes,
        CodeRegeneration,
        Handovers,
        OfflineHandovers,
        CustodyDeliveries,
        CustodyRecipient,
        CustodyHandover,
        CustodyReports,
        ...(http
          ? [AccountStatusGuard, RegenerateVerifyRateLimit, CodeDisplay, CodeDisplayRateLimit]
          : []),
        ...(options.worker === true ? [TripDelayHandler] : []),
      ],
      exports: [CustodyDeliveries, CustodyRecipient, CustodyHandover, CustodyReports],
    };
  }

  onModuleInit(): void {
    for (const check of CUSTODY_ORPHAN_CHECKS) this.orphanChecks.register(check);
  }
}
