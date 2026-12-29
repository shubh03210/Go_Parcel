import { type DynamicModule, Module, type Type } from '@nestjs/common';
import { AccountStatusGuard } from '../access/contracts/index.js';
import { BookingAcceptance } from './booking/application/accept.js';
import { BookingRecords } from './booking/application/booking-records.js';
import { BookingViews } from './booking/application/booking-views.js';
import { BookingRequests } from './booking/application/requests.js';
import { BookingResponses } from './booking/application/responses.js';
import { BookingsController, TripOffersController } from './booking/http/bookings.controller.js';
import { MarketplaceReputation } from './contracts/index.js';
import { MatchFinder } from './matching/application/matching.js';
import {
  MatchRateLimit,
  ShipmentMatchesController,
  TripOpenParcelsController,
} from './matching/http/matching.controller.js';
import { Reputations } from './reputation/application/reputation.js';

export interface MarketplaceModuleOptions {
  /** The process's single AccessModule instance (account guard, public identities). */
  readonly access: DynamicModule;
  /** The process's single NetworkModule instance (trip facts, capacity, city pairs). */
  readonly network: DynamicModule;
  /** The process's single ShipmentsModule instance (parcel facts, pricing). */
  readonly shipments: DynamicModule;
  /** The `money` module (its `MoneyDues` contract; stubs until P5-07). */
  readonly money: Type | DynamicModule;
  /** The `custody` module (its `CustodyDeliveries` contract; stubs until P6-02, spec §18.3, OP-11). */
  readonly custody: Type | DynamicModule;
  /** The HTTP process: the match lists, requests, offers, accept, reject and withdraw (§13.1). */
  readonly serveHttp?: boolean;
}

/**
 * `marketplace` (L6; architecture §6.1, marketplace specification). P4-02: `matching/` — the parcel's match list and
 * the trip's open-parcel list with the switches — and `reputation/` reads (`MarketplaceReputation`). Calls the
 * kernel and the contracts of access, money, network and shipments; reads their published views (arch §6.2 rule 2).
 * P4-03: `booking/` — requests, offers, reject, decline and withdraw. P4-04: accept (with the `custody` skeleton). Needs the global kernel providers (Db, Clock,
 * Config, Metrics, Switches, RateLimiter, Outbox).
 */
@Module({})
export class MarketplaceModule {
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
          ]
        : [],
      providers: [
        Reputations,
        MarketplaceReputation,
        MatchFinder,
        BookingRecords,
        BookingViews,
        BookingRequests,
        BookingResponses,
        BookingAcceptance,
        ...(http ? [AccountStatusGuard, MatchRateLimit] : []),
      ],
      exports: [MarketplaceReputation],
    };
  }
}
