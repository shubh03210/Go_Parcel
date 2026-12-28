import { type DynamicModule, Inject, Module, type OnModuleInit, type Type } from '@nestjs/common';
import { SweeperRegistry } from '../../platform/sweep/index.js';
import { AccountStatusGuard } from '../access/contracts/index.js';
import { ShipmentCommands, ShipmentPricing } from './contracts/index.js';
import { ShipmentEstimates } from './pricing/application/estimate.js';
import { PriceConfigSync } from './pricing/application/price-config-sync.js';
import { Pricing } from './pricing/application/pricing.js';
import {
  DraftRetentionSweeper,
  ResetDraftsHandler,
} from './shipments/application/draft-deletion.js';
import { ShipmentDrafts } from './shipments/application/drafts.js';
import { ShipmentLifecycle } from './shipments/application/lifecycle.js';
import { ShipmentPublisher } from './shipments/application/publish.js';
import { ShipmentReads } from './shipments/application/shipment-reads.js';
import { ShipmentRecords } from './shipments/application/shipment-records.js';
import {
  EstimateRateLimit,
  ShipmentCategoriesController,
  ShipmentsController,
} from './shipments/http/shipments.controller.js';

export interface ShipmentsModuleOptions {
  /** The process's single AccessModule instance (account guard, KYC status, contact for "send to myself"). */
  readonly access: DynamicModule;
  /** The process's single NetworkModule instance (cities, city pairs). */
  readonly network: DynamicModule;
  /** The `money` module (its `MoneyDues` contract; the stub until P5-07). */
  readonly money: Type | DynamicModule;
  /** The HTTP process: the parcel routes (§9). */
  readonly serveHttp?: boolean;
  /** The worker: the draft-retention sweeper (§7.1); the event handlers (§7.2, §8.2) run in the worker. */
  readonly worker?: boolean;
}

const MODULE_OPTIONS = Symbol('SHIPMENTS_MODULE_OPTIONS');

/**
 * `shipments` (L4; architecture §6.1, shipments specification). P3-06: parcels — draft and autosave, declaration and
 * publish gates, withdraw, cancel, the reads, the §6.3 contracts, the draft-retention sweeper and the PD-42 reset
 * handler. Calls the kernel and the contracts of access, money (the dues stub until P5-07) and network. Needs the
 * global kernel providers (Db, Clock, Config, Crypto, Outbox, Metrics, Switches, SweeperRegistry, RateLimiter).
 * P3-07 adds `pricing/`: the price function, quotes (`ShipmentPricing`), the draft estimate and the handler
 * `shipments.sync-price-config` (OP-10).
 */
@Module({})
export class ShipmentsModule implements OnModuleInit {
  constructor(
    private readonly sweepers: SweeperRegistry,
    private readonly retention: DraftRetentionSweeper,
    @Inject(MODULE_OPTIONS) private readonly options: ShipmentsModuleOptions,
  ) {}

  onModuleInit(): void {
    if (this.options.worker === true) this.sweepers.register(this.retention);
  }

  static forRoot(options: ShipmentsModuleOptions): DynamicModule {
    const http = options.serveHttp === true;
    return {
      module: ShipmentsModule,
      imports: [options.access, options.network, options.money],
      controllers: http ? [ShipmentCategoriesController, ShipmentsController] : [],
      providers: [
        { provide: MODULE_OPTIONS, useValue: options },
        ShipmentRecords,
        ShipmentDrafts,
        ShipmentPublisher,
        ShipmentLifecycle,
        ShipmentReads,
        ShipmentCommands,
        DraftRetentionSweeper,
        ResetDraftsHandler,
        Pricing,
        ShipmentPricing,
        ShipmentEstimates,
        PriceConfigSync,
        ...(http ? [AccountStatusGuard, EstimateRateLimit] : []),
      ],
      exports: [ShipmentCommands, ShipmentPricing],
    };
  }
}
