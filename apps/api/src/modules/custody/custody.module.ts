import { type DynamicModule, Inject, Module, type OnModuleInit } from '@nestjs/common';
import { OrphanChecks } from '../../platform/maintenance/index.js';
import { SweeperRegistry } from '../../platform/sweep/index.js';
import { AccountStatusGuard } from '../access/contracts/index.js';
import { Deliveries } from './application/deliveries.js';
import { HandoverCodes } from './application/handover-codes.js';
import { CodeRegeneration } from './application/regenerate.js';
import { TripDelayHandler } from './application/trip-delay.js';
import { CodeDisplay } from './application/code-display.js';
import { Handovers } from './application/handover.js';
import { OfflineHandovers } from './application/offline.js';
import { DeliveryMonitor } from './application/monitor.js';
import {
  Approaches,
  OverdueSweeper,
  PackingGap,
  RevealSweeper,
  SyncSweeper,
} from './application/reveal-alerts.js';
import { ApproachController } from './http/approach.controller.js';
import { EvidenceController, EvidenceRateLimit } from './http/evidence.controller.js';
import { Evidence, EvidenceIntegritySource, PhotoSweeper } from './application/evidence.js';
import { EvidenceExport } from './application/evidence-export.js';
import { FileIntegrity } from '../../platform/files/index.js';
import { HandoverClaimsController } from './http/claims.controller.js';
import {
  RecipientLinkResolver,
  RecipientLinks,
  RecipientOtpDelivery,
  RecipientOtps,
  RecipientReports,
  RecipientSessions,
} from './application/recipient-access.js';
import {
  RecipientCodeDisplayRateLimit,
  RecipientController,
  RecipientOtpVerifyRateLimit,
  RecipientReportRateLimit,
  RecipientSessionGuard,
} from './http/recipient.controller.js';
import {
  CustodyDeliveries,
  CustodyEvidence,
  CustodyEvidenceExport,
  CustodyHandover,
  CustodyRecipient,
  CustodyMonitor,
  CustodyReports,
  RecipientAccess,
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
  /** The process's single ShipmentsModule instance (the recipient phone for the recipient OTP, §10.2; P6-07). */
  readonly shipments: DynamicModule;
  /** The HTTP process: the code routes (§14). */
  readonly serveHttp?: boolean;
  /**
   * The worker process: the handler `custody.on-trip-delay` (§4.2) and the sweepers `custody.sweep-reveal`,
   * `custody.sweep-sync`, `custody.sweep-overdue` (§8, P6-05), `custody.sweep-photos` and the evidence source of
   * `files.integrity-sweep` (§9.3, §9.5, P6-06).
   */
  readonly worker?: boolean;
}

const MODULE_OPTIONS = Symbol('CUSTODY_MODULE_OPTIONS');

/**
 * `custody` (L5; architecture §6.1, custody specification). P4-04 created the skeleton with the `CustodyDeliveries`
 * contract and its stubs (marketplace spec §18.3). P6-01 added the `cur_*` tables and the orphan check of the FK-less
 * `cur_delivery.booking_id`. P6-02: delivery creation with stage rounds, codes and the recipient token (§4), the
 * trip-completion read, the recipient-link read for comms, the delay handler (worker) and the counterparty
 * regenerate route (HTTP, §5.3). P6-03: the handover commands (`CustodyHandover`, §5.4, §6), the exception-report
 * read and the code display route (§5.2). P6-04: the offline support (`OfflineHandovers`, §7): stage status and the OP-11
 * pending-report marker for marketplace, and the handover-claim route (HTTP). P6-05: the reveal, sync and overdue
 * sweepers (worker), the approach route (HTTP), the seat gate (`CustodyHandover.seatFor`) and the packing-gap check
 * (called by the evidence upload, P6-06). P6-06: evidence upload, reads, staff view, signed export (HTTP), the photo
 * sweeper and the integrity-sweep source (worker). P6-07: recipient access — the kernel `RecipientResolver`, OTP,
 * session, codes, regenerate, claim and report routes (HTTP), the recipient-report read and the OTP delivery-report
 * handler (worker). Needs the global kernel providers (Db, Clock, Config, Crypto, Metrics, Outbox, Audit).
 */
@Module({})
export class CustodyModule implements OnModuleInit {
  constructor(
    private readonly orphanChecks: OrphanChecks,
    private readonly sweepers: SweeperRegistry,
    private readonly revealSweeper: RevealSweeper,
    private readonly syncSweeper: SyncSweeper,
    private readonly overdueSweeper: OverdueSweeper,
    private readonly photoSweeper: PhotoSweeper,
    private readonly integrity: FileIntegrity,
    private readonly integritySource: EvidenceIntegritySource,
    @Inject(MODULE_OPTIONS) private readonly options: CustodyModuleOptions,
  ) {}

  static forRoot(options: CustodyModuleOptions): DynamicModule {
    const http = options.serveHttp === true;
    return {
      module: CustodyModule,
      imports: [options.access, options.network, options.shipments],
      controllers: http
        ? [
            HandoverCodesController,
            HandoverClaimsController,
            ApproachController,
            EvidenceController,
            RecipientController,
          ]
        : [],
      providers: [
        { provide: MODULE_OPTIONS, useValue: options },
        Deliveries,
        Approaches,
        PackingGap,
        RevealSweeper,
        SyncSweeper,
        OverdueSweeper,
        Evidence,
        PhotoSweeper,
        EvidenceIntegritySource,
        CustodyEvidence,
        HandoverCodes,
        CodeRegeneration,
        Handovers,
        OfflineHandovers,
        CustodyDeliveries,
        CustodyRecipient,
        CustodyHandover,
        CustodyReports,
        DeliveryMonitor,
        CustodyMonitor,
        RecipientLinks,
        RecipientSessions,
        RecipientOtps,
        RecipientReports,
        RecipientAccess,
        ...(http
          ? [
              RecipientLinkResolver,
              RecipientSessionGuard,
              RecipientOtpVerifyRateLimit,
              RecipientCodeDisplayRateLimit,
              RecipientReportRateLimit,
              AccountStatusGuard,
              RegenerateVerifyRateLimit,
              CodeDisplay,
              CodeDisplayRateLimit,
              EvidenceRateLimit,
              EvidenceExport,
              CustodyEvidenceExport,
            ]
          : []),
        ...(options.worker === true ? [TripDelayHandler, RecipientOtpDelivery] : []),
      ],
      exports: [
        CustodyDeliveries,
        CustodyRecipient,
        CustodyHandover,
        CustodyReports,
        CustodyEvidence,
        CustodyMonitor,
        RecipientAccess,
        ...(http
          ? [CustodyEvidenceExport, RecipientLinkResolver, RecipientSessionGuard, RecipientSessions]
          : []),
      ],
    };
  }

  onModuleInit(): void {
    for (const check of CUSTODY_ORPHAN_CHECKS) this.orphanChecks.register(check);
    if (this.options.worker !== true) return;
    this.sweepers.register(this.revealSweeper);
    this.sweepers.register(this.syncSweeper);
    this.sweepers.register(this.overdueSweeper);
    this.sweepers.register(this.photoSweeper);
    this.integrity.register(this.integritySource);
  }
}
