import {
  type DynamicModule,
  Inject,
  Module,
  type OnModuleInit,
  type Provider,
} from '@nestjs/common';
import { MaintenanceModule, OrphanChecks } from '../../platform/maintenance/index.js';
import { SweeperRegistry } from '../../platform/sweep/index.js';
import { ApprovalQueue } from './application/approval-queue.js';
import { PendingApprovalStore } from './application/pending-approval-store.js';
import { KycQueue } from './application/kyc-queue.js';
import { RouteDistanceQueue } from './application/route-distance-queue.js';
import { TicketQueue } from './application/ticket-queue.js';
import { VehicleQueue } from './application/vehicle-queue.js';
import { ApprovalsController } from './http/approvals.controller.js';
import { KycReviewsController } from './http/kyc-reviews.controller.js';
import { ReviewItemsController } from './http/review-items.controller.js';
import { TicketsController } from './http/tickets.controller.js';
import { VehicleDocumentsController } from './http/vehicle-documents.controller.js';
import { DeliveryEvidenceController } from './http/delivery-evidence.controller.js';
import { EvidenceAccessCommands } from './application/evidence-access.js';
import { SupportCaseSubscriber } from './application/support-case-subscriber.js';
import { SupportCases } from './application/support-cases.js';
import { SupportCasesController } from './http/support-cases.controller.js';
import { DeliveryMonitorReads } from './application/delivery-monitor.js';
import { DeliveriesMonitorController } from './http/deliveries.controller.js';
import { ReviewItemSubscriber } from './review-items/application/review-item-subscriber.js';
import { ReviewItems } from './review-items/application/review-items.js';
import { ReviewItemSlaSweeper } from './review-items/application/sla-sweeper.js';

export interface BackofficeModuleOptions {
  /** The process's single NetworkModule instance (its contracts: trip facts for the review-item SLA, §5.1). */
  readonly network: DynamicModule;
  /**
   * The process's single AccessModule instance; required with `serveHttp` (its `AccessKycReview` contract backs the
   * KYC queue, §8; P3-10a).
   */
  readonly access?: DynamicModule;
  /**
   * The HTTP process: the approval endpoints (access spec §11.2, OP-15) and the P3 staff queues — route distance,
   * tickets, KYC, vehicle documents (§6 … §11; P3-10a).
   */
  readonly serveHttp?: boolean;
  /** The worker: the review-item subscribers (§4) and the SLA sweeper (§5) (backoffice spec, P3-08). */
  readonly worker?: boolean;
  /**
   * The process's single CustodyModule instance; required with `worker` (its `CustodyDeliveries` contract names the trip
   * of a `DELIVERY_OVERDUE` item; custody spec §8.6, P6-05) and with `serveHttp` (the staff evidence view and signed
   * export, `CustodyEvidence` / `CustodyEvidenceExport`; custody spec §9.4, §9.6, P6-06).
   */
  readonly custody?: DynamicModule;
  /**
   * The process's single MarketplaceModule instance; required with `serveHttp` (its `MarketplaceMonitor` contract gives
   * the delivery monitor's booking facts and pending-sync reports; custody spec §13, P6-09a).
   */
  readonly marketplace?: DynamicModule;
}

const MODULE_OPTIONS = Symbol('BACKOFFICE_MODULE_OPTIONS');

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
 * approval queue endpoints (HTTP process only). P3-08 (backoffice specification §2 … §5): the review-item core —
 * `ReviewItems` (state machine), the subscriber `network.trip.distance_fallback` → `ROUTE_DISTANCE_FALLBACK` and the
 * SLA sweeper `backoffice.sweep-review-item-sla` (worker only). P3-10a (§6 … §11): the staff queues and their
 * decisions (HTTP only) over network's and access's contracts. Needs the global kernel providers (Db, Clock,
 * Outbox, Metrics, SweeperRegistry) and network's contracts. P6-07 (custody spec §11): the support-case core
 * (`SupportCases.openCase`), its three subscribers (worker only) and the staff reads `/admin/support-cases` (HTTP).
 * P6-09a (custody spec §13): the delivery monitor `/admin/deliveries` (HTTP; needs the marketplace instance).
 */
@Module({})
export class BackofficeModule implements OnModuleInit {
  constructor(
    private readonly orphanChecks: OrphanChecks,
    private readonly sweepers: SweeperRegistry,
    private readonly slaSweeper: ReviewItemSlaSweeper,
    @Inject(MODULE_OPTIONS) private readonly options: BackofficeModuleOptions,
  ) {}

  static forRoot(options: BackofficeModuleOptions): DynamicModule {
    const http = options.serveHttp === true;
    if (http && options.access === undefined) {
      throw new Error('BackofficeModule: serveHttp needs the AccessModule instance');
    }
    if ((options.worker === true || http) && options.custody === undefined) {
      throw new Error('BackofficeModule: worker and serveHttp need the CustodyModule instance');
    }
    if (http && options.marketplace === undefined) {
      throw new Error('BackofficeModule: serveHttp needs the MarketplaceModule instance');
    }
    const providers: Provider[] = [
      { provide: MODULE_OPTIONS, useValue: options },
      ReviewItems,
      ReviewItemSlaSweeper,
      SupportCases,
      ...(options.worker === true ? [ReviewItemSubscriber, SupportCaseSubscriber] : []),
      ...(http
        ? [
            ApprovalQueue,
            RouteDistanceQueue,
            TicketQueue,
            KycQueue,
            VehicleQueue,
            EvidenceAccessCommands,
            DeliveryMonitorReads,
          ]
        : []),
    ];
    return {
      module: BackofficeModule,
      imports: [
        MaintenanceModule,
        options.network,
        ...(http && options.access !== undefined ? [options.access] : []),
        ...(options.custody !== undefined ? [options.custody] : []),
        ...(http && options.marketplace !== undefined ? [options.marketplace] : []),
      ],
      controllers: http
        ? [
            ApprovalsController,
            ReviewItemsController,
            TicketsController,
            KycReviewsController,
            VehicleDocumentsController,
            DeliveryEvidenceController,
            SupportCasesController,
            DeliveriesMonitorController,
          ]
        : [],
      providers,
      exports: [],
    };
  }

  onModuleInit(): void {
    for (const check of APPROVAL_ORPHAN_CHECKS) this.orphanChecks.register(check);
    if (this.options.worker === true) this.sweepers.register(this.slaSweeper);
  }
}

export { PendingApprovalStore };
