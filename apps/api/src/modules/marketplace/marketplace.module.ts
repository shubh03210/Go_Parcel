import { type DynamicModule, Inject, Module, type OnModuleInit, type Type } from '@nestjs/common';
import { SweeperRegistry } from '../../platform/sweep/index.js';
import { AccountStatusGuard } from '../access/contracts/index.js';
import { BookingAcceptance } from './booking/application/accept.js';
import { HandoverUseCases } from './booking/application/handovers.js';
import { PendingReports, PendingReportSweeper } from './booking/application/pending-reports.js';
import { RecipientViews } from './booking/application/recipient-view.js';
import {
  RecipientDeliverRateLimit,
  RecipientViewController,
} from './booking/http/recipient.controller.js';
import {
  HandoverSubmitRateLimit,
  HandoversController,
  TripHandoversController,
} from './booking/http/handovers.controller.js';
import { TripHandovers } from './booking/application/trip-handovers.js';
import { DeliveryBackfill } from './booking/application/backfill.js';
import { BookingCancellation } from './booking/application/cancel.js';
import { BookingPayments, PaymentDueSweeper } from './booking/application/payments.js';
import { BookingReads } from './booking/application/booking-reads.js';
import { BookingRecords } from './booking/application/booking-records.js';
import { BookingViews } from './booking/application/booking-views.js';
import { RestrictionCascade } from './booking/application/cascade.js';
import { TripParcelChanges } from './booking/application/changes.js';
import { BookingRequests } from './booking/application/requests.js';
import { BookingResponses } from './booking/application/responses.js';
import {
  RequestExpirySweeper,
  ShipmentExpirySweeper,
  TripProgressSweeper,
} from './booking/application/sweepers.js';
import {
  BookingsController,
  CheckoutRateLimit,
  TripOffersController,
} from './booking/http/bookings.controller.js';
import {
  ShipmentChangesController,
  TripChangesController,
} from './booking/http/changes.controller.js';
import { MarketplaceMonitor, MarketplaceReputation } from './contracts/index.js';
import { MonitorFacts } from './booking/application/monitor-facts.js';
import { DeliveryViews } from './booking/application/delivery-view.js';
import { MatchAlerts } from './matching/application/alerts.js';
import { MatchFinder } from './matching/application/matching.js';
import {
  MatchRateLimit,
  ShipmentMatchesController,
  TripOpenParcelsController,
} from './matching/http/matching.controller.js';
import { ReliabilityMarks } from './reputation/application/reliability-marks.js';
import {
  ReliabilityCheckHandler,
  ReliabilityThreshold,
} from './reputation/application/reliability-threshold.js';
import { Reputations } from './reputation/application/reputation.js';

export interface MarketplaceModuleOptions {
  /** The process's single AccessModule instance (account guard, public identities). */
  readonly access: DynamicModule;
  /** The process's single NetworkModule instance (trip facts, capacity, city pairs). */
  readonly network: DynamicModule;
  /** The process's single ShipmentsModule instance (parcel facts, pricing). */
  readonly shipments: DynamicModule;
  /** The `money` module (`MoneyDues`, real reads since P5-07; `MoneyCheckout`, `MoneyRefunds` from P5-04). */
  readonly money: Type | DynamicModule;
  /** The process's single CustodyModule instance (`CustodyDeliveries`: delivery creation and the trip-completion read, P6-02). */
  readonly custody: Type | DynamicModule;
  /** The HTTP process: the match lists, requests, offers, accept, reject, withdraw and cancel (§13.1), the §9 trip and parcel changes. */
  readonly serveHttp?: boolean;
  /**
   * The worker process: the sweepers `sweep-requests`, `sweep-shipment-expiry`, `sweep-trip-progress` (§10) and the
   * match-alert handlers (§11), the restriction cascade and resume publish (§12), the reliability check (§8), and
   * `sweep-pending-reports` (custody spec §7.3, P6-04).
   */
  readonly worker?: boolean;
}

const MODULE_OPTIONS = Symbol('MARKETPLACE_MODULE_OPTIONS');

/**
 * `marketplace` (L6; architecture §6.1, marketplace specification). P4-02: `matching/` — the parcel's match list and
 * the trip's open-parcel list with the switches — and `reputation/` reads (`MarketplaceReputation`). Calls the
 * kernel and the contracts of access, money, network and shipments; reads their published views (arch §6.2 rule 2).
 * P4-03: `booking/` — requests, offers, reject, decline and withdraw. P4-04: accept (with the `custody` skeleton).
 * P4-05: the §10 sweepers, registered in the worker only. P4-06: the §11 match-alert handlers (worker only). P4-07: the §12 cascade and resume-publish handlers (worker only). P4-08: the §7 cancel while awaiting payment and the reliability marks. P4-08a: the §8 reliability threshold (`marketplace.check-reliability`, worker only). P4-09: the booking reads (`GET /bookings`, `GET /bookings/{id}`). P4-11: the §9 trip and parcel changes (`PATCH /trips/{id}`, `POST /trips/{id}/cancel`, `POST /shipments/{id}/withdraw`, `/cancel`; OP-27). P5-04: online payment (money spec §6.1, §6.3, §6.4): `POST /bookings/{id}/payments`, the handler `marketplace.confirm-on-capture` (runs in the worker) and the sweeper `marketplace.sweep-payment-due` (worker only); needs the global `PaymentsModule` behind `MoneyCheckout`/`MoneyRefunds`. Needs the global kernel providers (Db, Clock, Config, Metrics,
 * Switches, RateLimiter, Outbox, SweeperRegistry).
 */
@Module({})
export class MarketplaceModule implements OnModuleInit {
  constructor(
    private readonly sweepers: SweeperRegistry,
    private readonly requestSweeper: RequestExpirySweeper,
    private readonly shipmentSweeper: ShipmentExpirySweeper,
    private readonly tripSweeper: TripProgressSweeper,
    private readonly paymentDueSweeper: PaymentDueSweeper,
    private readonly pendingReportSweeper: PendingReportSweeper,
    @Inject(MODULE_OPTIONS) private readonly options: MarketplaceModuleOptions,
  ) {}

  static forRoot(options: MarketplaceModuleOptions): DynamicModule {
    const http = options.serveHttp === true;
    return {
      module: MarketplaceModule,
      imports: [options.access, options.network, options.shipments, options.money, options.custody],
      controllers: http
        ? [
            ShipmentMatchesController,
            TripOpenParcelsController,
            BookingsController,
            TripOffersController,
            TripChangesController,
            ShipmentChangesController,
            HandoversController,
            TripHandoversController,
            RecipientViewController,
          ]
        : [],
      providers: [
        { provide: MODULE_OPTIONS, useValue: options },
        Reputations,
        MarketplaceReputation,
        MonitorFacts,
        MarketplaceMonitor,
        MatchFinder,
        BookingRecords,
        BookingViews,
        BookingReads,
        BookingRequests,
        BookingResponses,
        BookingAcceptance,
        BookingCancellation,
        TripParcelChanges,
        ReliabilityMarks,
        ReliabilityThreshold,
        RequestExpirySweeper,
        ShipmentExpirySweeper,
        TripProgressSweeper,
        BookingPayments,
        PaymentDueSweeper,
        DeliveryBackfill,
        HandoverUseCases,
        PendingReports,
        PendingReportSweeper,
        ...(http
          ? [
              AccountStatusGuard,
              MatchRateLimit,
              CheckoutRateLimit,
              HandoverSubmitRateLimit,
              RecipientViews,
              RecipientDeliverRateLimit,
              DeliveryViews,
              TripHandovers,
            ]
          : []),
        ...(options.worker === true
          ? [MatchAlerts, RestrictionCascade, ReliabilityCheckHandler]
          : []),
      ],
      exports: [MarketplaceReputation, MarketplaceMonitor],
    };
  }

  onModuleInit(): void {
    if (this.options.worker !== true) return;
    this.sweepers.register(this.requestSweeper);
    this.sweepers.register(this.shipmentSweeper);
    this.sweepers.register(this.tripSweeper);
    this.sweepers.register(this.paymentDueSweeper);
    this.sweepers.register(this.pendingReportSweeper);
  }
}
