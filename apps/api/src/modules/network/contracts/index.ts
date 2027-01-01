// Contracts `network` offers to other modules (network spec §5, §14; architecture §6.2). The only files of this
// module another module may import. Commands run on the caller's transaction (`db.tx` joins) and assume the caller
// holds the higher-ranked locks (arch §7.2).
import type {
  Actor,
  SizeClass,
  TicketDecision,
  TicketRejectReason,
  TravelMode,
  TripCancelReason,
  TripResponse,
  TripStatus,
  VehicleDocumentDecision,
  VehicleDocumentStatus,
  VehicleStatus,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import type { DistanceOutcome } from '../routes/application/route-distance.js';
import {
  type OverrideOutcome,
  RouteReview,
  type RouteReviewFacts,
} from '../routes/application/route-review.js';
import {
  type DocumentDecisionInput,
  type PendingVehicleDocument,
  type VehicleDocumentReview,
  Vehicles,
} from '../travelers/application/vehicles.js';
import {
  type PendingTicket,
  type TicketDecisionOutcome,
  type TicketReview,
  TripTickets,
} from '../trips/application/tickets.js';
import {
  type CapacityView,
  type MatchableStop,
  NetworkLookups,
  TripCapacityLedger,
  TripReads,
} from '../trips/application/trip-reads.js';
import {
  type EditOptions,
  type TripFacts,
  type TripPatch,
  Trips,
} from '../trips/application/trips.js';

export type { CapacityView, MatchableStop } from '../trips/application/trip-reads.js';
export type {
  PendingTicket,
  TicketDecisionOutcome,
  TicketHints,
  TicketReview,
} from '../trips/application/tickets.js';
export type { EditOptions, TripFacts, TripPatch } from '../trips/application/trips.js';
export type { DistanceOutcome } from '../routes/application/route-distance.js';
export type {
  OverrideOutcome,
  ReviewSegment,
  RouteReviewFacts,
} from '../routes/application/route-review.js';
export type {
  DocumentDecisionInput,
  PendingVehicleDocument,
  VehicleDocumentReview,
} from '../travelers/application/vehicles.js';

/** `trips.*` (§5, §14): lifecycle commands, sweeper reads, facts, locks, seat reveal and retention. */
@Injectable()
export class NetworkTrips {
  constructor(
    private readonly trips: Trips,
    private readonly reads: TripReads,
  ) {}

  /** Before the caller's transaction: the distance plan an edit of a submitted trip's route needs (§4.4). */
  prepareEdit(tripId: string, patch: TripPatch): Promise<DistanceOutcome | undefined> {
    return this.trips.prepareEdit(tripId, patch);
  }

  /** §4.4: `{ material }`; `TRIP_LOCKED` with a live booking unless only capacity increases. */
  edit(tripId: string, patch: TripPatch, options: EditOptions): Promise<{ material: boolean }> {
    return this.trips.edit(tripId, patch, options);
  }

  /** §4.6: `CANCEL_NOT_ALLOWED` outside DRAFT, PENDING_VERIFICATION, PUBLISHED; `note` required for OTHER. */
  cancel(tripId: string, reason: TripCancelReason, actor: Actor, note?: string): Promise<void> {
    return this.trips.cancel(tripId, reason, actor, note);
  }

  withdraw(tripId: string, cause: string, actor?: Actor): Promise<void> {
    return this.trips.withdraw(tripId, cause, actor);
  }

  restore(tripId: string, actor?: Actor): Promise<void> {
    return this.trips.restore(tripId, actor);
  }

  start(tripId: string, actor?: Actor): Promise<void> {
    return this.trips.start(tripId, actor);
  }

  expire(tripId: string, actor?: Actor): Promise<void> {
    return this.trips.expire(tripId, actor);
  }

  complete(tripId: string, actor?: Actor): Promise<void> {
    return this.trips.complete(tripId, actor);
  }

  listDueStart(now: Date, limit?: number): Promise<string[]> {
    return this.trips.listDueStart(now, limit);
  }

  listDueExpire(now: Date, limit?: number): Promise<string[]> {
    return this.trips.listDueExpire(now, limit);
  }

  /** IN_PROGRESS trips with `last_arrival_at ≤ now` (marketplace `sweep-trip-progress`, marketplace OP-7). */
  listDueComplete(now: Date, limit?: number): Promise<string[]> {
    return this.trips.listDueComplete(now, limit);
  }

  /** The traveler's trip ids in `statuses` (marketplace P4-07 cascade and resume publish; marketplace OP-7). */
  listIdsByTraveler(travelerId: string, statuses: readonly TripStatus[]): Promise<string[]> {
    return this.trips.listIdsByTraveler(travelerId, statuses);
  }

  /** The travel mode of each listed trip in one query (custody spec §13: delivery monitor rows, P6-09a). */
  modesOf(tripIds: readonly string[]): Promise<ReadonlyMap<string, TravelMode>> {
    return this.trips.modesOf(tripIds);
  }

  getFacts(tripId: string): Promise<TripFacts> {
    return this.trips.getFacts(tripId);
  }

  /**
   * §4.8: the owner's view of one trip (the `PATCH /trips/{id}` response, served by marketplace P4-11, OP-27);
   * another user's trip → `NOT_FOUND`.
   */
  ownerView(ownerId: string, tripId: string): Promise<TripResponse> {
    return this.reads.get(ownerId, tripId);
  }

  lockForShare(tripId: string): Promise<void> {
    return this.trips.lock(tripId, 'share');
  }

  lockForUpdate(tripId: string): Promise<void> {
    return this.trips.lock(tripId, 'update');
  }

  /** §11.2: logged (`SEAT_REVEAL`, booking id) in the same transaction. */
  revealSeat(
    tripId: string,
    bookingId: string,
    viewer: Actor,
  ): Promise<{ coach: string | null; seat: string | null; seatPosition: string | null }> {
    return this.trips.revealSeat(tripId, bookingId, viewer);
  }

  /** §11.3 (P9 retention): returns how many trips were purged. */
  purgeTripSecrets(before: Date): Promise<number> {
    return this.trips.purgeTripSecrets(before);
  }
}

/** `capacity.*` (§5, §14; rank 7). */
@Injectable()
export class NetworkCapacity {
  constructor(private readonly ledger: TripCapacityLedger) {}

  get(tripId: string): Promise<CapacityView | null> {
    return this.ledger.get(tripId);
  }

  /** OP-8: free capacity of many trips, unlocked (match lists); trips without capacity are absent. */
  list(tripIds: readonly string[]): Promise<ReadonlyMap<string, CapacityView>> {
    return this.ledger.list(tripIds);
  }

  reserve(tripId: string, sizeClass: SizeClass, weightG: number): Promise<void> {
    return this.ledger.reserve(tripId, sizeClass, weightG);
  }

  release(tripId: string, sizeClass: SizeClass, weightG: number): Promise<void> {
    return this.ledger.release(tripId, sizeClass, weightG);
  }
}

/** `matchable.listStops`, `cash.getEligibility`, `cities.get`, `cityPairs.find` (§14). */
@Injectable()
export class NetworkMatching {
  constructor(private readonly lookups: NetworkLookups) {}

  listStops(
    filter: { cityIds?: readonly string[]; tripIds?: readonly string[] },
    options: { shortHaltMinutes: number },
  ): Promise<MatchableStop[]> {
    return this.lookups.listStops(filter, options);
  }

  cashEligibility(
    tripIds: readonly string[],
  ): Promise<{ tripId: string; travelerId: string; cashAllowed: boolean }[]> {
    return this.lookups.cashEligibility(tripIds);
  }

  cities(ids: readonly string[]): Promise<
    {
      id: string;
      name: string;
      nameHi: string | null;
      state: string;
      isPilot: boolean;
      active: boolean;
    }[]
  > {
    return this.lookups.cities(ids);
  }

  cityPair(cityA: string, cityB: string): Promise<{ id: string; distanceM: number } | null> {
    return this.lookups.cityPair(cityA, cityB);
  }
}

/** `tickets.*` (§9; backoffice P3-10a). */
@Injectable()
export class NetworkTickets {
  constructor(private readonly tickets: TripTickets) {}

  listPending(options?: {
    cursor?: string;
    limit?: number;
  }): Promise<{ items: PendingTicket[]; nextCursor: string | null }> {
    return this.tickets.listPending(options);
  }

  /** How many proofs the queue holds (backoffice spec §7 counts). */
  countPending(): Promise<number> {
    return this.tickets.countPending();
  }

  /** Writes one `PNR_VIEW` row with the staff actor and purpose (§11.2). */
  getForReview(proofId: string, staff: Actor, purpose: string): Promise<TicketReview> {
    return this.tickets.getForReview(proofId, staff, purpose);
  }

  decide(
    proofId: string,
    decision: TicketDecision,
    reason: TicketRejectReason | null,
    staff: Actor,
  ): Promise<TicketDecisionOutcome> {
    return this.tickets.decide(proofId, decision, reason, staff);
  }
}

/**
 * `routes.*` (§7.4, §14; backoffice route-distance queue and `ROUTE_DISTANCE_DECIDE`, P3-10a). Commands lock the trip
 * (rank 6) on the caller's transaction; the caller audits them.
 */
@Injectable()
export class NetworkRoutes {
  constructor(private readonly review: RouteReview) {}

  /** Facts per trip: mode, status, cities, stops with distances, the segments still on the city-pair fallback. */
  listReview(tripIds: readonly string[]): Promise<RouteReviewFacts[]> {
    return this.review.listReview(tripIds);
  }

  /** `distance_review = false`; distances unchanged. `STATE_CONFLICT` for an ended trip. */
  acceptFallback(
    tripId: string,
    staff: Actor,
  ): Promise<{ distanceReviewBefore: boolean; distanceReviewAfter: false }> {
    return this.review.acceptFallback(tripId, staff);
  }

  /** OPS_OVERRIDE segment row, later stops recomputed, flag cleared when no fallback is left. */
  overrideSegment(
    tripId: string,
    fromSeq: number,
    toSeq: number,
    distanceM: number,
    reason: string,
    staff: Actor,
  ): Promise<OverrideOutcome> {
    return this.review.overrideSegment(tripId, fromSeq, toSeq, distanceM, reason, staff);
  }
}

/** `vehicles.*` (§8.3, §14, OP-14; backoffice vehicle-document queue and `VEHICLE_REVIEW_DECIDE`, P3-10a). */
@Injectable()
export class NetworkVehicles {
  constructor(private readonly vehicles: Vehicles) {}

  listPendingDocuments(options?: {
    cursor?: string;
    limit?: number;
  }): Promise<{ items: PendingVehicleDocument[]; nextCursor: string | null }> {
    return this.vehicles.listPendingDocuments(options);
  }

  /** Decrypts the number and name on the document; audited with the purpose (§11.2). */
  getDocumentForReview(
    documentId: string,
    staff: Actor,
    purpose: string,
  ): Promise<VehicleDocumentReview> {
    return this.vehicles.getDocumentForReview(documentId, staff, purpose);
  }

  /** Licence approval needs a MATCH with the KYC legal name or `nameMatchConfirmed`; audited. */
  decideDocument(
    documentId: string,
    decision: VehicleDocumentDecision,
    input: DocumentDecisionInput,
    staff: Actor,
  ): Promise<{ documentStatus: VehicleDocumentStatus; vehicleStatus: VehicleStatus }> {
    return this.vehicles.decideDocument(documentId, decision, input, staff);
  }
}
