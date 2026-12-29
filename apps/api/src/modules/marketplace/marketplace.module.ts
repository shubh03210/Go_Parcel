import { type DynamicModule, Module, type Type } from '@nestjs/common';
import { AccountStatusGuard } from '../access/contracts/index.js';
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
  /** The HTTP process: the match lists (§13.1). */
  readonly serveHttp?: boolean;
}

/**
 * `marketplace` (L6; architecture §6.1, marketplace specification). P4-02: `matching/` — the parcel's match list and
 * the trip's open-parcel list with the switches — and `reputation/` reads (`MarketplaceReputation`). Calls the
 * kernel and the contracts of access, money, network and shipments; reads their published views (arch §6.2 rule 2).
 * Needs the global kernel providers (Db, Clock, Config, Metrics, Switches, RateLimiter). Bookings (`booking/`) come
 * with P4-03 onward.
 */
@Module({})
export class MarketplaceModule {
  static forRoot(options: MarketplaceModuleOptions): DynamicModule {
    const http = options.serveHttp === true;
    return {
      module: MarketplaceModule,
      imports: [options.access, options.network, options.shipments, options.money],
      controllers: http ? [ShipmentMatchesController, TripOpenParcelsController] : [],
      providers: [
        Reputations,
        MarketplaceReputation,
        MatchFinder,
        ...(http ? [AccountStatusGuard, MatchRateLimit] : []),
      ],
      exports: [MarketplaceReputation],
    };
  }
}
