import { type DynamicModule, Inject, Module, type OnModuleInit, type Type } from '@nestjs/common';
import { SweeperRegistry } from '../../platform/sweep/index.js';
import { AccountStatusGuard } from '../access/contracts/index.js';
import { ShipmentCommands } from './contracts/index.js';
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
  /** The worker: the draft-retention sweeper (§7.1) and the PD-42 handler (§7.2). */
  readonly worker?: boolean;
}

const MODULE_OPTIONS = Symbol('SHIPMENTS_MODULE_OPTIONS');

/**
 * `shipments` (L4; architecture §6.1, shipments specification). P3-06: parcels — draft and autosave, declaration and
 * publish gates, withdraw, cancel, the reads, the §6.3 contracts, the draft-retention sweeper and the PD-42 reset
 * handler. Calls the kernel and the contracts of access, money (the dues stub until P5-07) and network. Needs the
 * global kernel providers (Db, Clock, Config, Crypto, Outbox, Metrics, Switches, SweeperRegistry). Pricing (P3-07)
 * joins this module in `pricing/`.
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
        ...(http ? [AccountStatusGuard] : []),
      ],
      exports: [ShipmentCommands],
    };
  }
}
