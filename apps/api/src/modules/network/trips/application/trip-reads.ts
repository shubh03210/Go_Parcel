// Reads (network spec §4.8, §14): the owner's trip view and list, free capacity and its reservation commands
// (rank 7), matchable stops, cash eligibility, cities and city pairs for higher modules.
import {
  SIZE_CLASSES,
  type SizeClass,
  type TripListResponse,
  type TripResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { decodeCursor, encodeCursor } from '../domain/trip-rules.js';
import {
  capacityOfTrips,
  cashEligibility,
  citiesByIds,
  cityPair,
  listTrips,
  type MatchableStopRow,
  matchableStops,
  releaseSlot,
  releaseWeight,
  reserveSlot,
  reserveWeight,
} from '../infrastructure/trips.sql.js';
import { type TripCapacity, TripRecords } from './trip-records.js';

@Injectable()
export class TripReads {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly records: TripRecords,
  ) {}

  /** `GET /trips/{id}` (§4.8): own trip; another user's or unknown → `NOT_FOUND`. */
  async get(ownerId: string, tripId: string): Promise<TripResponse> {
    const trip = await this.records.load(tripId, ownerId);
    return this.records.ownerView(trip, await this.config.get('CFG-SHORT-HALT-WARN-MINUTES'));
  }

  /** `GET /trips` (§4.8): own trips, newest first, cursor pagination. */
  async list(
    ownerId: string,
    query: { cursor?: string | undefined; limit?: number | undefined },
  ): Promise<TripListResponse> {
    const limit = query.limit ?? 20;
    const after = query.cursor === undefined ? null : decodeCursor(query.cursor);
    if (query.cursor !== undefined && after === null) {
      throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });
    }
    const rows = await this.db.query(
      listTrips,
      ownerId,
      after?.createdAt ?? null,
      after?.id ?? null,
      limit + 1,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => ({
        id: r.id,
        mode: r.mode,
        status: r.status,
        originPlaceId: r.origin_place_id,
        destinationPlaceId: r.destination_place_id,
        firstDepartureAt: r.first_departure_at?.toISOString() ?? null,
        lastArrivalAt: r.last_arrival_at?.toISOString() ?? null,
        createdAt: r.created_at.toISOString(),
      })),
      nextCursor:
        rows.length > limit && last !== undefined ? encodeCursor(last.created_at, last.id) : null,
    };
  }
}

export interface CapacityView {
  readonly slots: Readonly<Record<SizeClass, { total: number; used: number; free: number }>>;
  readonly weightCapG: number;
  readonly weightUsedG: number;
  readonly weightFreeG: number;
}

/** `capacity.get`, `capacity.reserve`, `capacity.release` (§5, §14; marketplace P4). */
@Injectable()
export class TripCapacityLedger {
  constructor(
    private readonly db: Db,
    private readonly records: TripRecords,
  ) {}

  /** Free capacity; read it under the caller's lock (arch §7.3). Null when the trip has no capacity yet. */
  async get(tripId: string): Promise<CapacityView | null> {
    const capacity: TripCapacity | null = await this.records.capacity(tripId);
    if (capacity === null) return null;
    const slots = Object.fromEntries(
      SIZE_CLASSES.map((c) => {
        const total = capacity.plan.slots[c];
        const used = capacity.use.slots[c];
        return [c, { total, used, free: total - used }];
      }),
    ) as Record<SizeClass, { total: number; used: number; free: number }>;
    return {
      slots,
      weightCapG: capacity.plan.weightCapG,
      weightUsedG: capacity.use.weightUsedG,
      weightFreeG: capacity.plan.weightCapG - capacity.use.weightUsedG,
    };
  }

  /**
   * `capacity.list(tripIds)` (§14, OP-8): free capacity of many trips in one unlocked read, for match lists (a hint;
   * `reserve` decides under the lock). Trips without capacity are absent.
   */
  async list(tripIds: readonly string[]): Promise<ReadonlyMap<string, CapacityView>> {
    const ids = [...new Set(tripIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.db.query(capacityOfTrips, ids);
    return new Map(
      rows.map((row) => {
        const slots = Object.fromEntries(
          SIZE_CLASSES.map((c) => {
            const slot = row.slots.find((s) => s.size_class === c);
            const total = slot?.slots_total ?? 0;
            const used = slot?.slots_used ?? 0;
            return [c, { total, used, free: total - used }];
          }),
        ) as Record<SizeClass, { total: number; used: number; free: number }>;
        return [
          row.trip_id,
          {
            slots,
            weightCapG: row.weight_cap_g,
            weightUsedG: row.weight_used_g,
            weightFreeG: row.weight_cap_g - row.weight_used_g,
          },
        ];
      }),
    );
  }

  /** One slot of `sizeClass` and `weightG`; weight then capacity (rank 7); `CAPACITY_UNAVAILABLE` when full. */
  async reserve(tripId: string, sizeClass: SizeClass, weightG: number): Promise<void> {
    await this.db.tx(async () => {
      await this.lock(tripId);
      const weight = await this.db.query(reserveWeight, tripId, weightG);
      const slot = weight.length === 0 ? [] : await this.db.query(reserveSlot, tripId, sizeClass);
      if (slot.length === 0) throw new DomainError('CAPACITY_UNAVAILABLE');
    });
  }

  /** Gives back what `reserve` took (booking cancelled or declined). */
  async release(tripId: string, sizeClass: SizeClass, weightG: number): Promise<void> {
    await this.db.tx(async () => {
      await this.lock(tripId);
      const weight = await this.db.query(releaseWeight, tripId, weightG);
      const slot = await this.db.query(releaseSlot, tripId, sizeClass);
      if (weight.length === 0 || slot.length === 0) {
        throw new Error(`capacity.release: nothing reserved on trip ${tripId}`);
      }
    });
  }

  private async lock(tripId: string): Promise<void> {
    await this.db.lockSet([
      { table: 'rte_trip_weight', keys: [tripId] },
      { table: 'rte_trip_capacity', keys: [tripId] },
    ]);
  }
}

export interface MatchableStop {
  readonly tripId: string;
  readonly travelerId: string;
  readonly mode: MatchableStopRow['mode'];
  readonly stopId: string;
  readonly seq: number;
  readonly placeId: string;
  readonly placeType: string;
  readonly cityId: string;
  readonly schedArrival: Date | null;
  readonly schedDeparture: Date | null;
  readonly estArrival: Date | null;
  readonly estDeparture: Date | null;
  readonly haltMinutes: number | null;
  readonly shortHalt: boolean;
  readonly cumDistanceM: number;
  readonly distanceSource: MatchableStopRow['distance_source'];
  readonly cashEnabled: boolean;
  readonly firstDepartureAt: Date;
  /** The trip's publish time (MATCH-002 tie-break, OP-7). */
  readonly publishedAt: Date | null;
  readonly placeName: string;
}

/** Matching, cash and master-data reads for marketplace and shipments (§2.5, §14). */
@Injectable()
export class NetworkLookups {
  constructor(private readonly db: Db) {}

  /** `matchable.listStops` over `rte_v_matchable_stop`; `shortHalt` below `shortHaltMinutes`. */
  async listStops(
    filter: { cityIds?: readonly string[]; tripIds?: readonly string[] },
    options: { shortHaltMinutes: number },
  ): Promise<MatchableStop[]> {
    const rows = await this.db.query(
      matchableStops,
      filter.cityIds === undefined ? null : [...filter.cityIds],
      filter.tripIds === undefined ? null : [...filter.tripIds],
      options.shortHaltMinutes,
    );
    return rows.map((r) => ({
      tripId: r.trip_id,
      travelerId: r.traveler_id,
      mode: r.mode,
      stopId: r.stop_id,
      seq: r.seq,
      placeId: r.place_id,
      placeType: r.place_type,
      cityId: r.city_id,
      schedArrival: r.sched_arrival,
      schedDeparture: r.sched_departure,
      estArrival: r.est_arrival,
      estDeparture: r.est_departure,
      haltMinutes: r.halt_minutes,
      shortHalt: r.short_halt,
      cumDistanceM: r.cum_distance_m,
      distanceSource: r.distance_source,
      cashEnabled: r.cash_enabled,
      firstDepartureAt: r.first_departure_at,
      publishedAt: r.published_at,
      placeName: r.place_name,
    }));
  }

  /** `cash.getEligibility` over `trv_v_cash_eligibility` (PD-19; PAY-003/004). */
  async cashEligibility(
    tripIds: readonly string[],
  ): Promise<{ tripId: string; travelerId: string; cashAllowed: boolean }[]> {
    const rows = await this.db.query(cashEligibility, [...tripIds]);
    return rows.map((r) => ({
      tripId: r.trip_id,
      travelerId: r.traveler_id,
      cashAllowed: r.cash_allowed,
    }));
  }

  /** `cities.get`: known cities, active or not (shipments checks `active`, PD-14). */
  async cities(ids: readonly string[]): Promise<
    {
      id: string;
      name: string;
      nameHi: string | null;
      state: string;
      isPilot: boolean;
      active: boolean;
    }[]
  > {
    const rows = await this.db.query(citiesByIds, [...ids]);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      nameHi: r.name_hi,
      state: r.state,
      isPilot: r.is_pilot,
      active: r.active,
    }));
  }

  /** `cityPairs.find` → `{ id, distanceM }` or null (the id is `SWITCH-CITY-PAIR`'s scope). */
  async cityPair(cityA: string, cityB: string): Promise<{ id: string; distanceM: number } | null> {
    const [row] = await this.db.query(cityPair, cityA, cityB);
    return row === undefined ? null : { id: row.id, distanceM: row.distance_m };
  }
}
