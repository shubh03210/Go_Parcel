import { type DynamicModule, Inject, Module, type OnModuleInit } from '@nestjs/common';
import { Clock } from '../../platform/clock/index.js';
import { Stage } from '../../platform/stage/index.js';
import { ScheduledJobRegistry } from '../../platform/sweep/index.js';
import { AccountStatusGuard } from '../access/contracts/index.js';
import {
  NETWORK_PROVIDER_OPTIONS,
  type NetworkProviderOptions,
  NetworkProviders,
} from './routes/application/providers.js';
import { RouteDistance } from './routes/application/route-distance.js';
import { RouteReview } from './routes/application/route-review.js';
import { MasterData } from './routes/application/master-data.js';
import { TrainScheduleLookup } from './routes/application/train-schedule.js';
import { TrainStatus } from './routes/application/train-status.js';
import { RoutingProvider, TicketOcrProvider, TrainDataProvider } from './routes/domain/ports.js';
import {
  FAKE_NETWORK_ADAPTERS,
  NETWORK_CREDENTIALS,
  type NetworkAdapterFactories,
} from './routes/infrastructure/adapters-from-env.js';
import { CitiesController, PlacesController } from './routes/http/places.controller.js';
import { TrainScheduleRateLimit, TrainsController } from './routes/http/trains.controller.js';
import {
  NetworkCapacity,
  NetworkMatching,
  NetworkRoutes,
  NetworkTickets,
  NetworkTrips,
  NetworkVehicles,
} from './contracts/index.js';
import { TravelSettings } from './travelers/application/travel-settings.js';
import { Vehicles } from './travelers/application/vehicles.js';
import { TravelersController } from './travelers/http/travelers.controller.js';
import { TripPublisher } from './trips/application/publish.js';
import { TicketOcrHandler, TripTickets } from './trips/application/tickets.js';
import { NetworkLookups, TripCapacityLedger, TripReads } from './trips/application/trip-reads.js';
import { TripRecords } from './trips/application/trip-records.js';
import { Trips } from './trips/application/trips.js';
import { TripUserCommands } from './trips/application/user-commands.js';
import { TripsController } from './trips/http/trips.controller.js';

export interface NetworkModuleOptions {
  /** The process's single AccessModule instance (its contracts: account guard, KYC status, legal-name check). */
  readonly access: DynamicModule;
  /** The HTTP process: the user routes (§10.1). */
  readonly serveHttp?: boolean;
  /** The worker: schedules `network.train-status` (§12.1) and runs `network.ocr-ticket` (§12.2). */
  readonly worker?: boolean;
  /** TRAIN_DATA_ADAPTER, ROUTING_ADAPTER, TICKET_OCR_ADAPTER (`networkAdaptersFromEnv`); default the fakes. */
  readonly adapters?: NetworkAdapterFactories;
  /** Provider call settings (tests: a short timeout). */
  readonly providers?: NetworkProviderOptions;
}

const MODULE_OPTIONS = Symbol('NETWORK_MODULE_OPTIONS');

/**
 * `network` (L3; architecture §6.1, network specification). P3-03: the train-data, routing and OCR ports with their
 * adapters (§6), route distance and the segment cache (§7.1–§7.3), the schedule prefill route (§4.1) and the worker
 * job `network.train-status` (§12.1). P3-04: trips — draft, publish, ticket proofs, edit, cancel, delay, the trip
 * routes (§10.1), the handler `network.ocr-ticket` (§12.2) and the contracts of §14. P3-05: the Travel Partner
 * profile and settings, vehicles and vehicle documents (§8) with their routes and the `vehicles.*` contracts. Calls only the kernel and
 * access's contracts. Needs the global kernel providers (Db, Clock, Config, Crypto, Files, Outbox, Metrics,
 * Switches, Stage, RateLimiter, ScheduledJobRegistry).
 */
@Module({})
export class NetworkModule implements OnModuleInit {
  constructor(
    private readonly stage: Stage,
    private readonly scheduledJobs: ScheduledJobRegistry,
    private readonly trainStatus: TrainStatus,
    @Inject(MODULE_OPTIONS) private readonly options: NetworkModuleOptions,
  ) {}

  onModuleInit(): void {
    // Stage A guard (platform spec §7.6): no vendor credential may be set in alpha (network spec §6.2).
    for (const { adapter, variable } of NETWORK_CREDENTIALS) {
      this.stage.registerLiveCredentialCheck({
        adapter,
        isLiveCredential: (env) => (env[variable] ?? '') !== '',
      });
    }
    if (this.options.worker === true) this.scheduledJobs.register(this.trainStatus);
  }

  static forRoot(options: NetworkModuleOptions): DynamicModule {
    const adapters = options.adapters ?? FAKE_NETWORK_ADAPTERS;
    const http = options.serveHttp === true;
    const worker = options.worker === true;
    return {
      module: NetworkModule,
      imports: [options.access],
      controllers: http
        ? [
            TrainsController,
            CitiesController,
            PlacesController,
            TripsController,
            TravelersController,
          ]
        : [],
      providers: [
        { provide: MODULE_OPTIONS, useValue: options },
        { provide: NETWORK_PROVIDER_OPTIONS, useValue: options.providers ?? {} },
        { provide: TrainDataProvider, inject: [Clock], useFactory: adapters.trainData },
        { provide: RoutingProvider, inject: [Clock], useFactory: adapters.routing },
        { provide: TicketOcrProvider, inject: [Clock], useFactory: adapters.ticketOcr },
        NetworkProviders,
        RouteDistance,
        RouteReview,
        TrainStatus,
        TripRecords,
        Trips,
        TripPublisher,
        TripTickets,
        TripReads,
        TripCapacityLedger,
        NetworkLookups,
        NetworkTrips,
        NetworkCapacity,
        NetworkMatching,
        NetworkRoutes,
        NetworkTickets,
        Vehicles,
        NetworkVehicles,
        ...(http
          ? [
              TrainScheduleLookup,
              MasterData,
              TrainScheduleRateLimit,
              AccountStatusGuard,
              TripUserCommands,
              TravelSettings,
            ]
          : []),
        ...(worker ? [TicketOcrHandler] : []),
      ],
      exports: [
        NetworkTrips,
        NetworkCapacity,
        NetworkMatching,
        NetworkRoutes,
        NetworkTickets,
        NetworkVehicles,
      ],
    };
  }
}
