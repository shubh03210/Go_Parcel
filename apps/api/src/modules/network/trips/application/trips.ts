// Trip commands (network spec §4.1, §4.4, §4.6, §4.7, §5; TRIP-001, TRIP-003, TRIP-004, TRIP-005, TRIP-006). Every
// command runs on the caller's transaction (`db.tx` joins) and assumes the caller holds the higher-ranked locks
// (the user FOR SHARE, rank 1): the HTTP routes take them first; from P4 marketplace P4-11 calls these commands.
import {
  type Actor,
  GENERAL_COACH,
  SIZE_CLASSES,
  type SizeClass,
  SYSTEM_ACTOR_ID,
  type TravelMode,
  type TripCancelReason,
  type TripDelayReason,
  type TripStatus,
  type TripUpdateRequest,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db, sqlStateOf } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { type DistanceOutcome, RouteDistance } from '../../routes/application/route-distance.js';
import {
  canTransition,
  type CapacityPlan,
  capacityChange,
  capacityErrors,
  completenessErrors,
  editDecision,
  type EditChanges,
  type FieldError,
  formatErrors,
  istDate,
  MODE_FIELDS,
  MODE_SPECIFIC_FIELDS,
  planStops,
  type StopPlan,
  stopListErrors,
  TRIP_TRANSITIONS,
  type TripTransition,
} from '../domain/trip-rules.js';
import {
  activePlaces,
  cancelTrip,
  deleteStopsById,
  dueCompleteTrips,
  tripIdsByTraveler,
  tripModesOf,
  dueTrips,
  insertStop,
  insertTravelerDelay,
  insertTrip,
  parkStops,
  rewriteStop,
  insertSensitiveAccess,
  purgeSecrets,
  setCashEnabled,
  setCoach,
  setPnr,
  setSchedule,
  setSeat,
  setSeatPosition,
  setTrainNumber,
  setTravelDate,
  setVehicle,
  shiftEstimates,
  type StopRow,
  stopsOfTrip,
  travelerProfile,
  tripById,
  type TripRow,
  upsertCapacity,
  upsertWeight,
  vehicleOfOwner,
} from '../infrastructure/trips.sql.js';
import { type LoadedTrip, TripRecords } from './trip-records.js';

export const SYSTEM_ACTOR: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };

/** The fields a PATCH or `trips.edit` may carry (§4.1, §4.4). */
export type TripPatch = TripUpdateRequest;

export interface EditOptions {
  readonly actor: Actor;
  /** The caller's answer (§4.4): a booking in ACCEPTED_AWAITING_PAYMENT, CONFIRMED or IN_FULFILMENT exists. */
  readonly hasLiveBooking: boolean;
  /** `trips.prepareEdit` for a submitted trip whose stops or train change (computed before the transaction). */
  readonly plan?: DistanceOutcome | undefined;
}

export interface TripFacts {
  readonly id: string;
  readonly travelerId: string;
  readonly mode: TravelMode;
  readonly status: TripRow['status'];
  readonly firstDepartureAt: Date | null;
  readonly lastArrivalAt: Date | null;
  readonly cashEnabled: boolean;
  readonly distanceReview: boolean;
  readonly stops: readonly {
    readonly id: string;
    readonly seq: number;
    readonly placeId: string;
    /** The master-list place name (marketplace P4-03: the booking's stops). */
    readonly placeName: string;
    readonly cityId: string;
    readonly placeType: string;
    readonly schedArrival: Date | null;
    readonly schedDeparture: Date | null;
    readonly estArrival: Date | null;
    readonly estDeparture: Date | null;
    readonly haltMinutes: number | null;
    readonly cumDistanceM: number | null;
    readonly distanceSource: StopRow['distance_source'];
  }[];
}

const OVERLAP = '23P01';
const FOREIGN_KEY_VIOLATION = '23503';
const STOP_DELETE_SAVEPOINT = 'trip_stop_delete';

const sameTime = (a: Date | null, b: Date | null): boolean =>
  (a === null && b === null) || (a !== null && b !== null && a.getTime() === b.getTime());

@Injectable()
export class Trips {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly outbox: Outbox,
    private readonly records: TripRecords,
    private readonly distance: RouteDistance,
  ) {}

  /**
   * `POST /trips` (§4.1 step 1): a DRAFT; needs a Travel Partner profile whose rules were accepted (OP-1, OP-24),
   * else `TRAVEL_SETUP_REQUIRED`. `cash_enabled` starts as the profile's opt-in (PD-19). No KYC for a draft.
   */
  async create(travelerId: string, mode: TravelMode, actor: Actor): Promise<string> {
    return this.db.tx(async () => {
      const [profile] = await this.db.query(travelerProfile, travelerId);
      if (profile?.rules_accepted_at === null || profile?.rules_accepted_at === undefined) {
        throw new DomainError('TRAVEL_SETUP_REQUIRED');
      }
      const id = uuidv7();
      await this.db.execute(
        insertTrip,
        id,
        this.clock.now(),
        travelerId,
        mode,
        profile.cash_opt_in,
      );
      await this.records.stateEvent(id, null, 'DRAFT', 'CREATED', actor);
      return id;
    });
  }

  /**
   * Before the edit's transaction (§4.4): the distance of a submitted trip's new stop list (or of its stops under a
   * new train number or date), so the edit can write it under the lock. Undefined when nothing needs it.
   */
  async prepareEdit(tripId: string, patch: TripPatch): Promise<DistanceOutcome | undefined> {
    const row = await this.records.row(tripId);
    if (row.status === 'DRAFT') return undefined;
    if (
      patch.stops === undefined &&
      patch.trainNumber === undefined &&
      patch.travelDate === undefined
    ) {
      return undefined;
    }
    const placeIds =
      patch.stops?.map((s) => s.placeId) ??
      (await this.db.query(stopsOfTrip, tripId)).map((s) => s.place_id);
    return this.distance.resolveFor({
      mode: row.mode,
      trainNumber: patch.trainNumber !== undefined ? patch.trainNumber : row.train_number,
      travelDate: patch.travelDate !== undefined ? patch.travelDate : row.travel_date,
      placeIds,
    });
  }

  /**
   * `trips.edit` (§4.4) — autosave of a DRAFT and edits of a submitted trip. Per-field validation (§4.1) →
   * `VALIDATION_FAILED`; the edit table → `TRIP_LOCKED` / `STATE_CONFLICT`; a submitted trip is re-validated (§4.2)
   * and its distance re-applied; a ticket-field change of a PUBLISHED train or bus trip → PENDING_VERIFICATION
   * (OP-8). Returns `material` (stops, times, seat or ticket fields of a submitted trip changed) for P4-11.
   */
  async edit(
    tripId: string,
    patch: TripPatch,
    options: EditOptions,
  ): Promise<{ material: boolean }> {
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      const trip = await this.records.load(tripId);
      const { row } = trip;
      const secrets = {
        coach: await this.records.decrypt('coach_enc', row.id, row.coach_enc),
        seat: await this.records.decrypt('seat_enc', row.id, row.seat_enc),
        seatPosition: await this.records.decrypt(
          'seat_position_enc',
          row.id,
          row.seat_position_enc,
        ),
        pnr: await this.records.decrypt('pnr_enc', row.id, row.pnr_enc),
      };

      const errors: FieldError[] = [];
      for (const field of MODE_SPECIFIC_FIELDS) {
        if (patch[field] !== undefined && !MODE_FIELDS[row.mode].includes(field)) {
          errors.push({ path: field, code: 'not_for_mode' });
        }
      }
      errors.push(...formatErrors(patch));
      const coachAfter = patch.coach !== undefined ? patch.coach : secrets.coach;
      if (
        typeof patch.seatPosition === 'string' &&
        row.mode === 'TRAIN' &&
        coachAfter !== GENERAL_COACH
      ) {
        errors.push({ path: 'seatPosition', code: 'general_coach_only' });
      }

      let stops: StopPlan[] | null = null;
      if (patch.stops !== undefined) {
        stops = planStops(row.mode, patch.stops);
        const known = new Set(
          (
            await this.db.query(
              activePlaces,
              stops.map((s) => s.placeId),
            )
          ).map((p) => p.id),
        );
        errors.push(...stopListErrors(stops, known));
      }
      if (typeof patch.vehicleId === 'string' && row.mode === 'CAR') {
        const [vehicle] = await this.db.query(vehicleOfOwner, patch.vehicleId, row.traveler_id);
        if (vehicle === undefined) errors.push({ path: 'vehicleId', code: 'vehicle_not_verified' });
      }
      if (patch.cashEnabled === true && !row.cash_enabled) {
        const [profile] = await this.db.query(travelerProfile, row.traveler_id);
        if (profile?.cash_opt_in !== true) {
          errors.push({ path: 'cashEnabled', code: 'cash_not_opted_in' });
        }
      }
      let capacity: CapacityPlan | null = null;
      if (patch.capacity !== undefined) {
        capacity = {
          slots: {
            S: patch.capacity.S ?? 0,
            M: patch.capacity.M ?? 0,
            L: patch.capacity.L ?? 0,
          },
          weightCapG: patch.capacity.weightCapG,
        };
        const limits = await this.modeLimits(row.mode);
        errors.push(
          ...capacityErrors(
            capacity,
            limits.allowedClasses,
            limits.modeWeightCapG,
            trip.capacity?.use ?? null,
          ),
        );
      }
      if (errors.length > 0) throw new DomainError('VALIDATION_FAILED', { errors });

      const changes = this.changes(trip, secrets, patch, stops, capacity);
      const decision = editDecision(row.status, row.mode, options.hasLiveBooking, changes);
      if (decision.kind === 'REFUSED') {
        if (decision.code === 'TRIP_LOCKED') throw new DomainError('TRIP_LOCKED');
        throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      }

      await this.write(row, patch, secrets, stops, capacity);
      if (row.status === 'DRAFT') return { material: false };

      // A submitted trip (§4.4): re-validate, re-apply the distance, re-derive the schedule.
      await this.requireComplete(tripId);
      const routeChanged =
        stops !== null || patch.trainNumber !== undefined || patch.travelDate !== undefined;
      if (routeChanged) {
        if (options.plan === undefined) {
          throw new Error(
            'trips.edit: a submitted trip whose route changes needs trips.prepareEdit',
          );
        }
        await this.distance.apply(tripId, options.plan);
        await this.writeSchedule(tripId);
      }
      if (decision.reverify) {
        await this.records.transition(
          tripId,
          'PUBLISHED',
          'PENDING_VERIFICATION',
          'TICKET_FIELDS_CHANGED',
          options.actor,
        );
      } else if (row.status === 'PUBLISHED' && changes.capacity === 'INCREASE') {
        await this.outbox.emit({
          name: 'network.trip.capacity_increased',
          aggregateType: 'rte_trip',
          aggregateId: tripId,
          payload: { tripId },
        });
      }
      return { material: changes.stops || changes.ticketFields };
    });
  }

  /** `trips.cancel` (§4.6): from DRAFT, PENDING_VERIFICATION or PUBLISHED; else `CANCEL_NOT_ALLOWED`. */
  async cancel(
    tripId: string,
    reason: TripCancelReason,
    actor: Actor,
    note?: string,
  ): Promise<void> {
    if (reason === 'OTHER' && (note === undefined || note.trim() === '')) {
      throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'note', code: 'required' }] });
    }
    await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      const row = await this.records.row(tripId);
      if (!canTransition('cancel', row.status)) throw new DomainError('CANCEL_NOT_ALLOWED');
      const updated = await this.db.query(
        cancelTrip,
        tripId,
        row.status,
        this.clock.now(),
        reason,
        note?.trim() ?? null,
      );
      if (updated.length === 0) await this.records.conflict(tripId);
      await this.records.stateEvent(tripId, row.status, 'CANCELLED', `CANCELLED:${reason}`, actor);
    });
  }

  /**
   * `POST /trips/{id}/delay` (§4.7; TRIP-005): shifts the estimates of the stops from `fromSeq` (default: the next
   * stop not yet departed); scheduled times never change. PUBLISHED, WITHDRAWN or IN_PROGRESS, also with a live
   * booking. Stores the reason (OP-6) and emits `network.trip.delay_reported`.
   */
  async delay(
    tripId: string,
    input: { delayMinutes: number; fromSeq?: number | undefined; reason: TripDelayReason },
    actor: Actor,
  ): Promise<StopRow[]> {
    return this.db.tx(async () => {
      await this.db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      const row = await this.records.row(tripId);
      if (!['PUBLISHED', 'WITHDRAWN', 'IN_PROGRESS'].includes(row.status)) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      }
      const stops = await this.db.query(stopsOfTrip, tripId);
      const now = this.clock.now();
      let fromSeq = input.fromSeq;
      if (fromSeq === undefined) {
        fromSeq = stops.find((s) => {
          const leaves = s.est_departure ?? s.sched_departure ?? s.est_arrival ?? s.sched_arrival;
          return leaves !== null && leaves > now;
        })?.seq;
        if (fromSeq === undefined) {
          throw new DomainError('VALIDATION_FAILED', {
            errors: [{ path: 'fromSeq', code: 'no_stop_ahead' }],
          });
        }
      } else if (!stops.some((s) => s.seq === fromSeq)) {
        throw new DomainError('VALIDATION_FAILED', {
          errors: [{ path: 'fromSeq', code: 'unknown_stop' }],
        });
      }
      await this.db.execute(shiftEstimates, tripId, fromSeq, input.delayMinutes, now);
      await this.db.execute(
        insertTravelerDelay,
        uuidv7(),
        now,
        tripId,
        fromSeq,
        input.delayMinutes,
        input.reason,
        actor.type,
        actor.id,
      );
      await this.outbox.emit({
        name: 'network.trip.delay_reported',
        aggregateType: 'rte_trip',
        aggregateId: tripId,
        payload: {
          tripId,
          fromSeq,
          delayMinutes: input.delayMinutes,
          reason: input.reason,
          source: 'TRAVELER',
        },
      });
      return this.db.query(stopsOfTrip, tripId);
    });
  }

  /** `trips.withdraw` (§5; P4-07): PUBLISHED → WITHDRAWN, cause `WITHDRAWN:<restriction>`. */
  withdraw(tripId: string, cause: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    return this.move(tripId, 'withdraw', `WITHDRAWN:${cause}`, actor);
  }

  /** `trips.restore` (§5): WITHDRAWN → PUBLISHED only before the first departure; emits `network.trip.published`. */
  async restore(tripId: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      const row = await this.records.row(tripId);
      if (
        !canTransition('restore', row.status) ||
        row.first_departure_at === null ||
        row.first_departure_at <= this.clock.now()
      ) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      }
      await this.records.transition(tripId, row.status, 'PUBLISHED', 'RESTORED', actor);
      await this.records.emitPublished(row);
    });
  }

  /** `trips.start` (§5; P4-05): PUBLISHED or WITHDRAWN → IN_PROGRESS. */
  start(tripId: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    return this.move(tripId, 'start', 'STARTED', actor);
  }

  /** `trips.expire` (§5; P4-05; OP-9): PENDING_VERIFICATION, PUBLISHED or WITHDRAWN → EXPIRED. */
  expire(tripId: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    return this.move(tripId, 'expire', 'EXPIRED', actor);
  }

  /** `trips.complete` (§5; custody P6, which asserts every delivery is terminal): IN_PROGRESS → COMPLETED. */
  complete(tripId: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    return this.move(tripId, 'complete', 'COMPLETED', actor);
  }

  /** Sweeper read (§5, arch §7.6): PUBLISHED or WITHDRAWN trips whose first departure has passed. */
  async listDueStart(now: Date, limit = 100): Promise<string[]> {
    return (await this.db.query(dueTrips, now, ['PUBLISHED', 'WITHDRAWN'], limit)).map((r) => r.id);
  }

  /** Sweeper read (§5; OP-9): as `listDueStart`, plus trips still PENDING_VERIFICATION at their departure. */
  async listDueExpire(now: Date, limit = 100): Promise<string[]> {
    return (
      await this.db.query(dueTrips, now, ['PENDING_VERIFICATION', 'PUBLISHED', 'WITHDRAWN'], limit)
    ).map((r) => r.id);
  }

  /** Sweeper read (§5; marketplace OP-7): IN_PROGRESS trips whose last arrival has passed, for the completion check. */
  /** `trips.listIdsByTraveler` (§5; marketplace OP-7): the traveler's trip ids in `statuses` (cascade, resume). */
  async listIdsByTraveler(travelerId: string, statuses: readonly TripStatus[]): Promise<string[]> {
    return (await this.db.query(tripIdsByTraveler, travelerId, [...statuses])).map((r) => r.id);
  }

  /** `trips.modesOf` (P6-09a monitor rows): the travel mode per listed trip id (lower-case keys); unknown ids absent. */
  async modesOf(tripIds: readonly string[]): Promise<ReadonlyMap<string, TravelMode>> {
    if (tripIds.length === 0) return new Map();
    const rows = await this.db.query(tripModesOf, [
      ...new Set(tripIds.map((t) => t.toLowerCase())),
    ]);
    return new Map(rows.map((r) => [r.id.toLowerCase(), r.mode]));
  }

  async listDueComplete(now: Date, limit = 100): Promise<string[]> {
    return (await this.db.query(dueCompleteTrips, now, limit)).map((r) => r.id);
  }

  /** `trips.getFacts` (§14): ids, times and distances; no personal data (no coach, seat or PNR). */
  async getFacts(tripId: string): Promise<TripFacts> {
    const row = await this.records.row(tripId);
    const stops = await this.db.query(stopsOfTrip, tripId);
    return {
      id: row.id,
      travelerId: row.traveler_id,
      mode: row.mode,
      status: row.status,
      firstDepartureAt: row.first_departure_at,
      lastArrivalAt: row.last_arrival_at,
      cashEnabled: row.cash_enabled,
      distanceReview: row.distance_review,
      stops: stops.map((s) => ({
        id: s.id,
        seq: s.seq,
        placeId: s.place_id,
        placeName: s.place_name,
        cityId: s.city_id,
        placeType: s.place_type,
        schedArrival: s.sched_arrival,
        schedDeparture: s.sched_departure,
        estArrival: s.est_arrival,
        estDeparture: s.est_departure,
        haltMinutes: s.halt_minutes,
        cumDistanceM: s.cum_distance_m,
        distanceSource: s.distance_source,
      })),
    };
  }

  /** `trips.lockForShare` / `trips.lockForUpdate` (§14; rank 6) on the caller's transaction. */
  async lock(tripId: string, mode: 'share' | 'update'): Promise<void> {
    await this.db.lockSet([
      {
        table: 'rte_trip',
        keys: [tripId],
        ...(mode === 'share' ? { mode: 'share' as const } : {}),
      },
    ]);
  }

  /**
   * `trips.revealSeat` (§11.2; custody P6): coach, seat and seat position decrypted for the counterparty of a booking,
   * with one `SEAT_REVEAL` row (booking id set) in the same transaction.
   */
  async revealSeat(
    tripId: string,
    bookingId: string,
    viewer: Actor,
  ): Promise<{ coach: string | null; seat: string | null; seatPosition: string | null }> {
    return this.db.tx(async () => {
      const row = await this.records.row(tripId);
      await this.db.execute(
        insertSensitiveAccess,
        uuidv7(),
        this.clock.now(),
        tripId,
        'SEAT_REVEAL',
        viewer.type,
        viewer.id,
        bookingId,
        'HANDOVER',
      );
      return {
        coach: await this.records.decrypt('coach_enc', row.id, row.coach_enc),
        seat: await this.records.decrypt('seat_enc', row.id, row.seat_enc),
        seatPosition: await this.records.decrypt(
          'seat_position_enc',
          row.id,
          row.seat_position_enc,
        ),
      };
    });
  }

  /** `purgeTripSecrets(before)` (§11.3; P9 retention): nulls PNR, coach and seat of trips that ended before. */
  async purgeTripSecrets(before: Date): Promise<number> {
    return this.db.tx(
      async () => (await this.db.query(purgeSecrets, before, this.clock.now())).length,
    );
  }

  /** Publish completeness of the stored trip (§4.2) → `VALIDATION_FAILED` with every failing path. */
  async requireComplete(tripId: string): Promise<LoadedTrip> {
    const trip = await this.records.load(tripId);
    const errors = await this.completeness(trip);
    if (errors.length > 0) throw new DomainError('VALIDATION_FAILED', { errors });
    return trip;
  }

  async completeness(trip: LoadedTrip): Promise<FieldError[]> {
    const { row } = trip;
    let vehicleVerified = false;
    if (row.mode === 'CAR' && row.vehicle_id !== null) {
      const [vehicle] = await this.db.query(vehicleOfOwner, row.vehicle_id, row.traveler_id);
      vehicleVerified = vehicle?.status === 'VERIFIED';
    }
    return completenessErrors(
      {
        mode: row.mode,
        trainNumber: row.train_number,
        travelDate: row.travel_date,
        coach: await this.records.decrypt('coach_enc', row.id, row.coach_enc),
        seat: await this.records.decrypt('seat_enc', row.id, row.seat_enc),
        seatPosition: await this.records.decrypt(
          'seat_position_enc',
          row.id,
          row.seat_position_enc,
        ),
        pnrSet: row.pnr_enc !== null,
        vehicleVerified,
        stops: trip.stops.map((s) => ({
          placeId: s.place_id,
          cityId: s.city_id,
          schedArrival: s.sched_arrival,
          schedDeparture: s.sched_departure,
          haltMinutes: s.halt_minutes,
        })),
        capacity: trip.capacity?.plan ?? null,
      },
      await this.modeLimits(row.mode),
    );
  }

  /**
   * Derives `travel_date`, `first_departure_at`, `last_arrival_at` from the stops (§4.2). A train keeps the date the
   * traveler gave (the train's start date, which the schedule is read for). Overlap → `TRIP_OVERLAP`.
   */
  async writeSchedule(tripId: string): Promise<void> {
    const [row] = await this.db.query(tripById, tripId);
    const stops = await this.db.query(stopsOfTrip, tripId);
    const first = stops[0]?.sched_departure ?? null;
    const last = stops.at(-1)?.sched_arrival ?? null;
    const travelDate =
      row?.mode === 'TRAIN' ? row.travel_date : first === null ? null : istDate(first);
    await this.overlapAware(() =>
      this.db.execute(setSchedule, tripId, travelDate, first, last, this.clock.now()),
    );
  }

  /** Runs a statement that can violate the trips' exclusion constraint; 23P01 → `TRIP_OVERLAP` (TRIP-001). */
  async overlapAware<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (sqlStateOf(error) === OVERLAP) throw new DomainError('TRIP_OVERLAP');
      throw error;
    }
  }

  async modeLimits(mode: TravelMode): Promise<{
    allowedClasses: readonly SizeClass[];
    modeWeightCapG: number;
    shortHaltMinutes: number;
  }> {
    const classes = await this.config.get('CFG-MODE-SIZE-CLASSES');
    const caps = await this.config.get('CFG-MODE-WEIGHT-CAP');
    return {
      allowedClasses: classes[mode],
      modeWeightCapG: caps[mode],
      shortHaltMinutes: await this.config.get('CFG-SHORT-HALT-WARN-MINUTES'),
    };
  }

  private async move(
    tripId: string,
    command: TripTransition,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    await this.db.tx(async () => {
      await this.db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
      const row = await this.records.row(tripId);
      if (!canTransition(command, row.status)) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      }
      await this.records.transition(tripId, row.status, TRIP_TRANSITIONS[command].to, cause, actor);
    });
  }

  private changes(
    trip: LoadedTrip,
    secrets: {
      coach: string | null;
      seat: string | null;
      seatPosition: string | null;
      pnr: string | null;
    },
    patch: TripPatch,
    stops: StopPlan[] | null,
    capacity: CapacityPlan | null,
  ): EditChanges {
    const { row } = trip;
    const differs = <T>(next: T | undefined, current: T): boolean =>
      next !== undefined && next !== current;
    let stopsChanged = false;
    let endsChanged = false;
    if (stops !== null) {
      const current = trip.stops;
      stopsChanged =
        stops.length !== current.length ||
        stops.some((s, i) => {
          const c = current[i];
          return (
            c === undefined ||
            c.place_id !== s.placeId ||
            !sameTime(c.sched_arrival, s.schedArrival) ||
            !sameTime(c.sched_departure, s.schedDeparture) ||
            c.halt_minutes !== s.haltMinutes
          );
        });
      endsChanged =
        stops[0]?.placeId !== current[0]?.place_id ||
        stops.at(-1)?.placeId !== current.at(-1)?.place_id;
    }
    const ticketFields =
      endsChanged ||
      differs(patch.trainNumber, row.train_number) ||
      differs(patch.travelDate, row.travel_date) ||
      differs(patch.coach, secrets.coach) ||
      differs(patch.seat, secrets.seat) ||
      differs(patch.seatPosition, secrets.seatPosition) ||
      differs(patch.pnr, secrets.pnr);
    return {
      stops: stopsChanged,
      ticketFields,
      capacity: capacityChange(trip.capacity?.plan ?? null, capacity),
      other:
        differs(patch.cashEnabled, row.cash_enabled) || differs(patch.vehicleId, row.vehicle_id),
    };
  }

  private async write(
    row: TripRow,
    patch: TripPatch,
    secrets: {
      coach: string | null;
      seat: string | null;
      seatPosition: string | null;
      pnr: string | null;
    },
    stops: StopPlan[] | null,
    capacity: CapacityPlan | null,
  ): Promise<void> {
    const now = this.clock.now();
    const id = row.id;
    if (patch.trainNumber !== undefined && patch.trainNumber !== row.train_number) {
      await this.db.execute(setTrainNumber, id, patch.trainNumber, now);
    }
    if (patch.travelDate !== undefined && patch.travelDate !== row.travel_date) {
      await this.db.execute(setTravelDate, id, patch.travelDate, now);
    }
    if (patch.vehicleId !== undefined && patch.vehicleId !== row.vehicle_id) {
      await this.db.execute(setVehicle, id, patch.vehicleId, now);
    }
    if (patch.coach !== undefined && patch.coach !== secrets.coach) {
      await this.db.execute(
        setCoach,
        id,
        await this.records.encrypt('coach_enc', id, patch.coach),
        now,
      );
    }
    if (patch.seat !== undefined && patch.seat !== secrets.seat) {
      await this.db.execute(
        setSeat,
        id,
        await this.records.encrypt('seat_enc', id, patch.seat),
        now,
      );
    }
    if (patch.seatPosition !== undefined && patch.seatPosition !== secrets.seatPosition) {
      await this.db.execute(
        setSeatPosition,
        id,
        await this.records.encrypt('seat_position_enc', id, patch.seatPosition),
        now,
      );
    }
    if (patch.pnr !== undefined && patch.pnr !== secrets.pnr) {
      await this.db.execute(setPnr, id, await this.records.encrypt('pnr_enc', id, patch.pnr), now);
    }
    if (patch.cashEnabled !== undefined && patch.cashEnabled !== row.cash_enabled) {
      await this.db.execute(setCashEnabled, id, patch.cashEnabled, now);
    }
    if (stops !== null) await this.replaceStops(id, stops, now);
    if (capacity !== null) {
      await this.db.lockSet([
        { table: 'rte_trip_weight', keys: [id] },
        { table: 'rte_trip_capacity', keys: [id] },
      ]);
      await this.db.execute(upsertWeight, id, capacity.weightCapG);
      for (const sizeClass of SIZE_CLASSES) {
        await this.db.execute(upsertCapacity, id, sizeClass, capacity.slots[sizeClass]);
      }
    }
  }

  /**
   * Replace semantics (§4.1, OP-7) under the trip lock; distances are re-applied by the caller. A place that stays on
   * the list keeps its stop row and id (quotes and bookings reference stop ids, schema §2: no delete of a referenced
   * stop); removed places are deleted. A removed stop that a quote or booking references → `VALIDATION_FAILED`
   * `stops` / `stop_in_use` (marketplace P4-11): the traveler cancels the trip and creates a new one instead.
   */
  private async replaceStops(tripId: string, stops: readonly StopPlan[], now: Date): Promise<void> {
    const existing = await this.db.query(stopsOfTrip, tripId);
    const kept = new Map(existing.map((s) => [s.place_id, s.id]));
    const wanted = new Set(stops.map((s) => s.placeId));
    const removed = existing.filter((s) => !wanted.has(s.place_id)).map((s) => s.id);
    if (removed.length > 0) {
      await this.db.savepoint(STOP_DELETE_SAVEPOINT);
      try {
        await this.db.execute(deleteStopsById, tripId, removed);
      } catch (error) {
        if (sqlStateOf(error) !== FOREIGN_KEY_VIOLATION) throw error;
        await this.db.rollbackToSavepoint(STOP_DELETE_SAVEPOINT);
        throw new DomainError('VALIDATION_FAILED', {
          errors: [{ path: 'stops', code: 'stop_in_use' }],
        });
      }
      await this.db.releaseSavepoint(STOP_DELETE_SAVEPOINT);
    }
    await this.db.execute(parkStops, tripId);
    for (const [seq, stop] of stops.entries()) {
      const keptId = kept.get(stop.placeId);
      if (keptId !== undefined && !removed.includes(keptId)) {
        await this.db.execute(
          rewriteStop,
          keptId,
          now,
          seq,
          stop.schedArrival,
          stop.schedDeparture,
          stop.haltMinutes,
        );
        continue;
      }
      await this.db.execute(
        insertStop,
        uuidv7(),
        now,
        tripId,
        seq,
        stop.placeId,
        stop.schedArrival,
        stop.schedDeparture,
        stop.haltMinutes,
      );
    }
  }
}
