// Match lists (marketplace spec §4; MATCH-001 … MATCH-003, MATCH-006; arch §7.7, §8.3; P4-02):
//   forShipment() — `GET /shipments/{id}/matches`: legs (trip, A, B) for the sender's OPEN parcel, ranked (MATCH-002);
//   forTrip()     — `GET /trips/{id}/open-parcels`: the reverse query, OPEN parcels the traveler's PUBLISHED trip can
//                   carry between two of its stops.
// Both apply every MATCH-001 rule: the candidate statement (rules 1–4, 6, 7, cash opt-in) and then, on its rows,
// free capacity (rule 5, `network.capacity.list`), the cash throttle (rule 8, `money` dues read, P5-07), the custody
// cap (rule 9), the price (rule 10, `pricing.priceForMatch`, one snapshot) and the switches (rule 11, cached reads:
// a switch that hides every result is `SERVICE_PAUSED`, one that hides some omits them, OP-17). Reads only; nothing
// is locked — request, offer and accept re-check on locked rows (§4.5).
import {
  MATCH_PAGE_SIZE,
  MATCH_RESULTS_MAX,
  type MatchListQuery,
  type MatchListResponse,
  type MatchResultResponse,
  type MatchSort,
  type OpenParcelListQuery,
  type OpenParcelListResponse,
  type OpenParcelResponse,
  PAYMENT_METHOD_SWITCH,
  PAYMENT_METHODS,
  type PaymentMethod,
  type SizeClass,
  type SwitchRef,
  TRAVEL_MODE_SWITCH,
  TRAVEL_MODES,
  type TravelMode,
  declaredValueBand,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config, ConfigNotSetError } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Switches } from '../../../../platform/switches/index.js';
import { AccessProfiles, type PublicIdentity } from '../../../access/contracts/index.js';
import { MoneyDues } from '../../../money/contracts/index.js';
import {
  NetworkCapacity,
  NetworkMatching,
  NetworkTrips,
} from '../../../network/contracts/index.js';
import {
  ShipmentCommands,
  type ShipmentFacts,
  ShipmentPricing,
} from '../../../shipments/contracts/index.js';
import { requireSwitchesOn } from './switch-guard.js';
import { type Reputation, Reputations } from '../../reputation/application/reputation.js';
import {
  arrivalAt,
  custodyCap,
  type CustodyCapTier,
  decodeCursor,
  departureAt,
  earliestDeparture,
  encodeCursor,
  isShortHalt,
  MATCH_ORDER,
  OPEN_PARCEL_ORDER,
  parseResultKey,
  type RankFacts,
  resultKeyOf,
  withinCustodyCap,
} from '../domain/match-rules.js';
import {
  acceptEligibilityFacts,
  type LegRow,
  legsForShipment,
  legsForTrip,
  type OpenParcelLegRow,
  type PendingBookingRow,
  pendingBookingsOfShipment,
  pendingBookingsOfTrip,
  type StopColumns,
  stopOf,
} from '../infrastructure/matching.sql.js';

/** The parcel facts every rule needs, for one candidate leg. */
interface Candidate<R extends LegRow> {
  readonly row: R;
  readonly sizeClass: SizeClass;
  readonly weightG: number;
  readonly declaredValuePaise: number;
  readonly paymentMethod: PaymentMethod;
}

/** One leg of a trip: (trip, pickup stop, delivery stop). */
export interface LegRef {
  readonly tripId: string;
  readonly pickupStopId: string;
  readonly deliveryStopId: string;
}

/** `assertStillMatches` outcome (§4.5): the rule that failed, or OK. */
export type LegVerdict = 'OK' | 'RULE' | 'CUSTODY_CAP' | 'TOO_SOON';

/** The leg as accept re-reads it (§6.1 step 9): its departure from A (PD-01) and the two halts (PD-24). */
export interface AcceptLeg {
  readonly departure: Date | null;
  readonly pickupHaltMinutes: number | null;
  readonly deliveryHaltMinutes: number | null;
}

/** Any instant before every departure: the accept re-read leaves the time guard to its own step (§6.1 step 10). */
const BEFORE_ANY_DEPARTURE = new Date(0);

/** The parcel facts the rules need; null while the parcel is incomplete (only an OPEN parcel is complete). */
function parcelFacts(p: ShipmentFacts) {
  const {
    originCityId,
    destinationCityId,
    sizeClass,
    weightG,
    declaredValuePaise,
    paymentMethod,
    windowStart,
    windowEnd,
  } = p;
  if (
    originCityId === null ||
    destinationCityId === null ||
    sizeClass === null ||
    weightG === null ||
    declaredValuePaise === null ||
    paymentMethod === null ||
    windowStart === null ||
    windowEnd === null
  ) {
    return null;
  }
  return {
    originCityId,
    destinationCityId,
    sizeClass,
    weightG,
    declaredValuePaise,
    paymentMethod,
    windowStart,
    windowEnd,
  };
}

/** A leg that passed every rule, with its price. */
interface Kept<R extends LegRow> extends Candidate<R> {
  readonly pricePaise: number;
  readonly earningPaise: number;
}

const NO_REPUTATION = (userId: string): Reputation => ({
  userId,
  ratingAvg: null,
  ratingCount: 0,
  ratingSum: 0,
  marksInWindow: 0,
});
const NO_IDENTITY: PublicIdentity = { firstName: null, lastNameInitial: null, kycVerified: false };

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

const stopView = (s: StopColumns) => ({
  stopId: s.stop_id,
  placeId: s.place_id,
  placeName: s.place_name,
  cityId: s.city_id,
  schedArrival: iso(s.sched_arrival),
  schedDeparture: iso(s.sched_departure),
  estArrival: iso(s.est_arrival),
  estDeparture: iso(s.est_departure),
  haltMinutes: s.halt_minutes,
});

const party = (identity: PublicIdentity | undefined, reputation: Reputation) => ({
  firstName: identity?.firstName ?? null,
  lastNameInitial: identity?.lastNameInitial ?? null,
  kycVerified: identity?.kycVerified ?? false,
  ratingAvg: reputation.ratingAvg,
  ratingCount: reputation.ratingCount,
  reliabilityMarks: reputation.marksInWindow,
});

const legKey = (b: Pick<PendingBookingRow, 'pickup_stop_id' | 'delivery_stop_id'>, id: string) =>
  resultKeyOf(id, b.pickup_stop_id, b.delivery_stop_id);

/** Rule 3: the SQL kept only legs with an arrival inside the window, so it is never null here. */
const etaOf = (row: LegRow): Date => {
  const eta = arrivalAt({
    schedArrival: row.b_sched_arrival,
    schedDeparture: row.b_sched_departure,
    estArrival: row.b_est_arrival,
    estDeparture: row.b_est_departure,
  });
  if (eta === null) throw new Error(`matching: leg of trip ${row.trip_id} without an arrival`);
  return eta;
};

const invalidCursor = (): DomainError =>
  new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });

/** Sorted results → one page (§4.4): at most MATCH_RESULTS_MAX considered, MATCH_PAGE_SIZE per page. */
function page<T>(
  sorted: readonly T[],
  offset: number,
  view: MatchSort | 'open',
): { items: T[]; nextCursor: string | null } {
  const considered = sorted.slice(0, MATCH_RESULTS_MAX);
  const end = offset + MATCH_PAGE_SIZE;
  return {
    items: considered.slice(offset, end),
    nextCursor: end < considered.length ? encodeCursor(view, end) : null,
  };
}

@Injectable()
export class MatchFinder {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly switches: Switches,
    private readonly metrics: Metrics,
    private readonly shipments: ShipmentCommands,
    private readonly pricing: ShipmentPricing,
    private readonly trips: NetworkTrips,
    private readonly capacity: NetworkCapacity,
    private readonly network: NetworkMatching,
    private readonly profiles: AccessProfiles,
    private readonly dues: MoneyDues,
    private readonly reputations: Reputations,
  ) {}

  /** `GET /shipments/{id}/matches` (§4.4): the caller's parcel; another user's or unknown → `NOT_FOUND`. */
  async forShipment(
    userId: string,
    shipmentId: string,
    query: MatchListQuery,
  ): Promise<MatchListResponse> {
    const started = performance.now();
    const parcel = await this.shipments.getFacts(shipmentId);
    if (parcel.senderId !== userId) throw new DomainError('NOT_FOUND');
    const sort = query.sort ?? 'arrival';
    const offset = query.cursor === undefined ? 0 : decodeCursor(query.cursor, sort);
    if (offset === null) throw invalidCursor();
    const only = query.resultKey === undefined ? null : parseResultKey(query.resultKey);

    const pending = await this.db.query(pendingBookingsOfShipment, parcel.id);
    const base = {
      shipmentStatus: parcel.status,
      items: [] as MatchResultResponse[],
      pausedModes: [] as TravelMode[],
      requestsUsed: pending.filter((b) => b.status === 'REQUESTED' && b.initiator === 'SENDER')
        .length,
      requestsMax: await this.config.get('CFG-MAX-CONCURRENT-REQUESTS'),
      offersCount: pending.filter((b) => b.status === 'OFFERED').length,
      nextCursor: null as string | null,
    };
    const complete = parcelFacts(parcel);
    if (parcel.status !== 'OPEN' || complete === null) return base;
    const { pausedModes, kept } = await this.shipmentLegs(userId, complete, only);

    const now = this.clock.now();
    const travelerIds = kept.map((k) => k.row.traveler_id);
    const [identities, reputations, warnMinutes] = await Promise.all([
      this.profiles.getPublicIdentities(travelerIds),
      this.reputations.list(travelerIds, now),
      this.config.get('CFG-SHORT-HALT-WARN-MINUTES'),
    ]);
    const live = new Map(pending.map((b) => [legKey(b, b.trip_id), b]));
    const ranked = kept.map((k) => {
      const key = resultKeyOf(k.row.trip_id, k.row.a_stop_id, k.row.b_stop_id);
      const reputation = reputations.get(k.row.traveler_id) ?? NO_REPUTATION(k.row.traveler_id);
      const eta = etaOf(k.row);
      const booking = live.get(key);
      const item: MatchResultResponse = {
        resultKey: key,
        tripId: k.row.trip_id,
        mode: k.row.mode,
        traveler: {
          ...party(identities.get(k.row.traveler_id) ?? NO_IDENTITY, reputation),
          completedCount: k.row.completed_count,
        },
        pickupStop: stopView(stopOf(k.row, 'a')),
        deliveryStop: stopView(stopOf(k.row, 'b')),
        shortHalt: isShortHalt(k.row.a_halt_minutes, k.row.b_halt_minutes, warnMinutes),
        pricePaise: k.pricePaise,
        etaAt: eta.toISOString(),
        liveBooking: booking === undefined ? null : { id: booking.id, status: booking.status },
      };
      const facts: RankFacts = {
        arrival: eta,
        marks: reputation.marksInWindow,
        ratingCount: reputation.ratingCount,
        ratingSum: reputation.ratingSum,
        pricePaise: k.pricePaise,
        publishedAt: k.row.trip_published_at,
        resultKey: key,
      };
      return { item, facts };
    });
    ranked.sort((x, y) => MATCH_ORDER[sort](x.facts, y.facts));
    const result = page(
      ranked.map((r) => r.item),
      offset,
      sort,
    );
    this.report('shipment', started, ranked.length);
    return { ...base, pausedModes, ...result };
  }

  /** `GET /trips/{id}/open-parcels` (§4.4, MATCH-006): the caller's trip; another user's or unknown → `NOT_FOUND`. */
  async forTrip(
    userId: string,
    tripId: string,
    query: OpenParcelListQuery,
  ): Promise<OpenParcelListResponse> {
    const started = performance.now();
    const trip = await this.trips.getFacts(tripId);
    if (trip.travelerId !== userId) throw new DomainError('NOT_FOUND');
    const offset = query.cursor === undefined ? 0 : decodeCursor(query.cursor, 'open');
    if (offset === null) throw invalidCursor();
    const only = query.resultKey === undefined ? null : parseResultKey(query.resultKey);
    const base = { tripStatus: trip.status, items: [] as OpenParcelResponse[], nextCursor: null };
    if (trip.status !== 'PUBLISHED') return base;

    const kept = await this.tripLegs(trip, only);

    const now = this.clock.now();
    const senderIds = kept.map((k) => k.row.sender_id);
    const [identities, reputations, warnMinutes, pending] = await Promise.all([
      this.profiles.getPublicIdentities(senderIds),
      this.reputations.list(senderIds, now),
      this.config.get('CFG-SHORT-HALT-WARN-MINUTES'),
      this.db.query(pendingBookingsOfTrip, trip.id),
    ]);
    const live = new Map(pending.map((b) => [legKey(b, b.shipment_id), b]));
    const ranked = kept.map((k) => {
      const r = k.row;
      const key = resultKeyOf(r.shipment_id, r.a_stop_id, r.b_stop_id);
      const reputation = reputations.get(r.sender_id) ?? NO_REPUTATION(r.sender_id);
      const eta = etaOf(r);
      const booking = live.get(key);
      const item: OpenParcelResponse = {
        resultKey: key,
        shipmentId: r.shipment_id,
        sizeClass: r.size_class,
        weightG: r.weight_g,
        categoryName: r.category_name,
        description: r.description,
        fragile: r.fragile,
        originCityId: r.origin_city_id,
        destinationCityId: r.destination_city_id,
        pickupStop: stopView(stopOf(r, 'a')),
        deliveryStop: stopView(stopOf(r, 'b')),
        windowStart: r.window_start.toISOString(),
        windowEnd: r.window_end.toISOString(),
        declaredValueBand: declaredValueBand(r.declared_value_paise),
        paymentMethod: r.payment_method,
        shortHalt: isShortHalt(r.a_halt_minutes, r.b_halt_minutes, warnMinutes),
        sender: party(identities.get(r.sender_id) ?? NO_IDENTITY, reputation),
        earningPaise: k.earningPaise,
        etaAt: eta.toISOString(),
        liveBooking: booking === undefined ? null : { id: booking.id, status: booking.status },
      };
      const facts: RankFacts = {
        arrival: eta,
        marks: 0,
        ratingCount: 0,
        ratingSum: 0,
        pricePaise: k.pricePaise,
        publishedAt: r.shipment_published_at,
        resultKey: key,
      };
      return { item, facts };
    });
    ranked.sort((x, y) => OPEN_PARCEL_ORDER(x.facts, y.facts));
    const result = page(
      ranked.map((x) => x.item),
      offset,
      'open',
    );
    this.report('trip', started, ranked.length);
    return { ...base, ...result };
  }

  /**
   * The parcel view's legs (§4.1 rules 1–11) for an OPEN parcel's complete facts: the switches of §4.3 (new bookings,
   * the parcel's payment method and its city pair → `SERVICE_PAUSED`; paused modes omitted), the candidate statement,
   * then rules 5, 8–10. `only` keeps one leg (`?resultKey=`).
   */
  private async shipmentLegs(
    senderId: string,
    facts: NonNullable<ReturnType<typeof parcelFacts>>,
    only: { id: string; pickupStopId: string; deliveryStopId: string } | null,
  ): Promise<{ pausedModes: TravelMode[]; kept: Kept<LegRow>[] }> {
    const { originCityId, destinationCityId, sizeClass, weightG, paymentMethod } = facts;
    // Rule 11 (§4.3): new bookings, the parcel's payment method and its city pair hide every result.
    const pair = await this.network.cityPair(originCityId, destinationCityId);
    await this.requireOn([
      'SWITCH-NEW-BOOKINGS',
      PAYMENT_METHOD_SWITCH[paymentMethod],
      ...(pair === null ? [] : [{ key: 'SWITCH-CITY-PAIR' as const, scopeId: pair.id }]),
    ]);
    const pausedModes: TravelMode[] = [];
    for (const mode of TRAVEL_MODES) {
      if (!(await this.switches.isOn(TRAVEL_MODE_SWITCH[mode]))) pausedModes.push(mode);
    }

    const now = this.clock.now();
    const [sizeClasses, weightCaps, cutoffHours, payWindowMinutes] = await this.timeAndModeConfig();
    // Rule 6 and the mode switches.
    const modes = TRAVEL_MODES.filter(
      (m) =>
        !pausedModes.includes(m) && sizeClasses[m].includes(sizeClass) && weightG <= weightCaps[m],
    );
    const rows =
      modes.length === 0
        ? []
        : await this.db.query(
            legsForShipment,
            originCityId,
            destinationCityId,
            senderId,
            modes,
            facts.windowStart,
            facts.windowEnd,
            earliestDeparture(now, paymentMethod === 'ONLINE', cutoffHours, payWindowMinutes),
            paymentMethod !== 'ONLINE',
            only?.id ?? null,
          );
    const kept = await this.applyRules(
      rows
        .filter(
          (r) =>
            only === null ||
            (r.a_stop_id === only.pickupStopId && r.b_stop_id === only.deliveryStopId),
        )
        .map((row) => ({
          row,
          sizeClass,
          weightG,
          declaredValuePaise: facts.declaredValuePaise,
          paymentMethod,
        })),
    );
    return { pausedModes, kept };
  }

  /**
   * The traveler view's legs (§4.1 from the trip's side, the reverse query) for a PUBLISHED trip: the switches of §4.3
   * (new bookings and the trip's mode → `SERVICE_PAUSED`; parcels of a paused payment method or city pair omitted),
   * the candidate statement, then rules 5, 8–10. `only` keeps one leg (`?resultKey=`).
   */
  private async tripLegs(
    trip: { id: string; mode: TravelMode },
    only: { id: string; pickupStopId: string; deliveryStopId: string } | null,
  ): Promise<Kept<OpenParcelLegRow>[]> {
    // Rule 11 (§4.3): new bookings and the trip's mode hide every result; payment methods and city pairs some.
    await this.requireOn(['SWITCH-NEW-BOOKINGS', TRAVEL_MODE_SWITCH[trip.mode]]);
    const pausedMethods = new Set<PaymentMethod>();
    for (const method of PAYMENT_METHODS) {
      if (!(await this.switches.isOn(PAYMENT_METHOD_SWITCH[method]))) pausedMethods.add(method);
    }

    const now = this.clock.now();
    const [sizeClasses, weightCaps, cutoffHours, payWindowMinutes] = await this.timeAndModeConfig();
    const rows = await this.db.query(
      legsForTrip,
      trip.id,
      [...sizeClasses[trip.mode]],
      weightCaps[trip.mode],
      earliestDeparture(now, true, cutoffHours, payWindowMinutes),
      earliestDeparture(now, false, cutoffHours, payWindowMinutes),
      only?.id ?? null,
    );
    const pairOpen = await this.cityPairsOpen(rows);
    return this.applyRules(
      rows
        .filter(
          (r) =>
            !pausedMethods.has(r.payment_method) &&
            pairOpen.get(`${r.origin_city_id}:${r.destination_city_id}`) === true &&
            (only === null ||
              (r.a_stop_id === only.pickupStopId && r.b_stop_id === only.deliveryStopId)),
        )
        .map((row) => ({
          row,
          sizeClass: row.size_class,
          weightG: row.weight_g,
          declaredValuePaise: row.declared_value_paise,
          paymentMethod: row.payment_method,
        })),
    );
  }

  /**
   * Match alerts to senders (§11): the OPEN parcels a PUBLISHED trip matches on at least one leg, by the same rules as
   * the traveler view. Empty when the trip is not PUBLISHED or a switch hides every leg (§4.3).
   */
  async alertPairsForTrip(tripId: string): Promise<{ shipmentId: string; senderId: string }[]> {
    const trip = await this.trips.getFacts(tripId);
    if (trip.status !== 'PUBLISHED') return [];
    const kept = await this.unlessPaused(() => this.tripLegs(trip, null), []);
    const pairs = new Map<string, string>();
    for (const k of kept) pairs.set(k.row.shipment_id, k.row.sender_id);
    return [...pairs].map(([shipmentId, senderId]) => ({ shipmentId, senderId }));
  }

  /**
   * Match alerts to travelers (§11): the PUBLISHED trips an OPEN parcel matches on at least one leg, by the same rules
   * as the parcel view. Empty when the parcel is not OPEN or a switch hides every leg (§4.3).
   */
  async alertPairsForShipment(
    shipmentId: string,
  ): Promise<{ tripId: string; travelerId: string }[]> {
    const parcel = await this.shipments.getFacts(shipmentId);
    const facts = parcelFacts(parcel);
    if (parcel.status !== 'OPEN' || facts === null) return [];
    const { kept } = await this.unlessPaused(
      () => this.shipmentLegs(parcel.senderId, facts, null),
      {
        pausedModes: [],
        kept: [],
      },
    );
    const pairs = new Map<string, string>();
    for (const k of kept) pairs.set(k.row.trip_id, k.row.traveler_id);
    return [...pairs].map(([tripId, travelerId]) => ({ tripId, travelerId }));
  }

  /** A switch that hides every result (`SERVICE_PAUSED`) means nothing to alert. */
  private async unlessPaused<T>(work: () => Promise<T>, paused: T): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof DomainError && error.code === 'SERVICE_PAUSED') return paused;
      throw error;
    }
  }

  /**
   * Rules 5, 8 (throttle), 9 and 10 on candidate legs: free whole-trip capacity of the size class and enough weight;
   * cash parcels only for travelers who are not throttled; the custody cap; a price whose traveler earning meets
   * `CFG-MIN-TRAVELER-EARNING` (`{ available: false }` legs are dropped).
   */
  private async applyRules<R extends LegRow>(
    candidates: readonly Candidate<R>[],
  ): Promise<Kept<R>[]> {
    if (candidates.length === 0) return [];
    const fails = await this.ruleChecker(candidates);
    const eligible = candidates.filter((c) => fails(c) === null);
    const withDistance = eligible.filter((c) => c.row.b_cum_distance_m > c.row.a_cum_distance_m);
    const prices = await this.pricing.priceForMatch(
      withDistance.map((c) => ({
        sizeClass: c.sizeClass,
        distanceM: c.row.b_cum_distance_m - c.row.a_cum_distance_m,
        paymentMethod: c.paymentMethod,
      })),
    );
    const kept: Kept<R>[] = [];
    for (const [i, candidate] of withDistance.entries()) {
      const price = prices[i];
      if (price?.available === true) {
        kept.push({ ...candidate, pricePaise: price.pricePaise, earningPaise: price.earningPaise });
      }
    }
    return kept;
  }

  /**
   * Rules 5, 8 (throttle) and 9 for a batch of candidates, read once: the returned function names the first rule a
   * candidate fails — `RULE` (capacity, cash) or `CUSTODY_CAP` — or null.
   */
  private async ruleChecker<R extends LegRow>(
    candidates: readonly Candidate<R>[],
  ): Promise<(c: Candidate<R>) => 'RULE' | 'CUSTODY_CAP' | null> {
    const cashTravelers = candidates
      .filter((c) => c.paymentMethod !== 'ONLINE')
      .map((c) => c.row.traveler_id);
    const [capacity, throttled, tiers] = await Promise.all([
      this.capacity.list(candidates.map((c) => c.row.trip_id)),
      cashTravelers.length === 0
        ? Promise.resolve(new Set<string>() as ReadonlySet<string>)
        : this.dues.cashThrottled([...new Set(cashTravelers)]),
      this.custodyCapTiers(),
    ]);
    return (c) => {
      const free = capacity.get(c.row.trip_id);
      if (free === undefined || free.slots[c.sizeClass].free < 1 || free.weightFreeG < c.weightG) {
        return 'RULE';
      }
      if (
        c.paymentMethod !== 'ONLINE' &&
        (!c.row.cash_allowed || throttled.has(c.row.traveler_id))
      ) {
        return 'RULE';
      }
      const cap = custodyCap(tiers, c.row.completed_count);
      return withinCustodyCap(Number(c.row.exposure_paise), c.declaredValuePaise, cap)
        ? null
        : 'CUSTODY_CAP';
    };
  }

  /**
   * `assertStillMatches` for a request (§4.5, §5.1 step 8): MATCH-001 rules 1–9 for the sender's OPEN parcel and one
   * leg, on fresh reads after the caller locked the shipment and the trip FOR SHARE. Rule 10 (minimum earning) is
   * the quote's (`QUOTE_UNAVAILABLE` `BELOW_MIN_EARNING`); the switches are checked before the locks. `TOO_SOON` = the
   * online time guard (OP-16) on a leg that otherwise matches. A custody-cap failure is `RULE` at request (§5.1).
   */
  async checkRequestLeg(senderId: string, parcel: ShipmentFacts, leg: LegRef): Promise<LegVerdict> {
    const facts = parcelFacts(parcel);
    if (facts === null) return 'RULE';
    const [sizeClasses, weightCaps, cutoffHours, payWindowMinutes] = await this.timeAndModeConfig();
    const modes = TRAVEL_MODES.filter(
      (m) => sizeClasses[m].includes(facts.sizeClass) && facts.weightG <= weightCaps[m],
    );
    if (modes.length === 0) return 'RULE';
    const now = this.clock.now();
    const rows = await this.db.query(
      legsForShipment,
      facts.originCityId,
      facts.destinationCityId,
      senderId,
      modes,
      facts.windowStart,
      facts.windowEnd,
      earliestDeparture(now, false, cutoffHours, payWindowMinutes),
      facts.paymentMethod !== 'ONLINE',
      leg.tripId,
    );
    const row = rows.find(
      (r) => r.a_stop_id === leg.pickupStopId && r.b_stop_id === leg.deliveryStopId,
    );
    if (row === undefined) return 'RULE';
    const candidate = { row, ...facts };
    const failed = (await this.ruleChecker([candidate]))(candidate);
    if (failed !== null) return 'RULE';
    return this.timeGuard(row, facts.paymentMethod, now, cutoffHours, payWindowMinutes);
  }

  /**
   * Eligibility of an offer "as at accept" (§5.2 step 5; BOOK-008 workflow 1): the reverse query for one parcel and
   * leg of the traveler's trip — rules 1–9 incl. cash and the custody cap (`CUSTODY_CAP`), the sender ACTIVE and KYC
   * VERIFIED (views), and the online time guard (`TOO_SOON`, OP-16).
   */
  async checkOfferLeg(
    trip: { id: string; mode: TravelMode },
    shipmentId: string,
    leg: Omit<LegRef, 'tripId'>,
  ): Promise<LegVerdict> {
    const [sizeClasses, weightCaps, cutoffHours, payWindowMinutes] = await this.timeAndModeConfig();
    const now = this.clock.now();
    const cashEarliest = earliestDeparture(now, false, cutoffHours, payWindowMinutes);
    const rows = await this.db.query(
      legsForTrip,
      trip.id,
      [...sizeClasses[trip.mode]],
      weightCaps[trip.mode],
      cashEarliest,
      cashEarliest,
      shipmentId,
    );
    const row = rows.find(
      (r) => r.a_stop_id === leg.pickupStopId && r.b_stop_id === leg.deliveryStopId,
    );
    if (row === undefined) return 'RULE';
    const candidate = {
      row,
      sizeClass: row.size_class,
      weightG: row.weight_g,
      declaredValuePaise: row.declared_value_paise,
      paymentMethod: row.payment_method,
    };
    const failed = (await this.ruleChecker([candidate]))(candidate);
    if (failed !== null) return failed;
    return this.timeGuard(row, row.payment_method, now, cutoffHours, payWindowMinutes);
  }

  /**
   * Accept §6.1 step 5 (arch §7.3), after the caller locked the traveler profile: a cash booking needs `cash_allowed`
   * (opt-in and trip switch) and a traveler who is not cash-throttled (OP-10) → `RULE`; then the custody cap on
   * `bkg_v_traveler_exposure` (AAP counts) → `CUSTODY_CAP`.
   */
  async checkAcceptEligibility(input: {
    tripId: string;
    travelerId: string;
    paymentMethod: PaymentMethod;
    declaredValuePaise: number;
  }): Promise<LegVerdict> {
    const [facts] = await this.db.query(acceptEligibilityFacts, input.tripId);
    if (facts === undefined) return 'RULE';
    if (input.paymentMethod !== 'ONLINE') {
      if (!facts.cash_allowed) return 'RULE';
      if ((await this.dues.cashThrottled([input.travelerId])).has(input.travelerId)) return 'RULE';
    }
    const cap = custodyCap(await this.custodyCapTiers(), facts.completed_count);
    return withinCustodyCap(Number(facts.exposure_paise), input.declaredValuePaise, cap)
      ? 'OK'
      : 'CUSTODY_CAP';
  }

  /**
   * `assertStillMatches` at accept (§6.1 step 9), on fresh reads after the caller locked the shipment, the bookings
   * and the trip FOR SHARE: MATCH-001 rules 1–4 (cities, PUBLISHED trip, arrival at B in the window — a delay that
   * moved it out fails here), 6 (mode, size class, weight cap) and 7 (not own trip), with the traveler still ACTIVE
   * and VERIFIED. Cash and the cap are step 5, the time guard step 10 and capacity step 13, each with its own code, so
   * they are not repeated here. Null = the leg no longer matches (`NO_LONGER_MATCHES`).
   */
  async checkAcceptLeg(
    senderId: string,
    parcel: ShipmentFacts,
    leg: LegRef,
  ): Promise<AcceptLeg | null> {
    const facts = parcelFacts(parcel);
    if (facts === null) return null;
    const [sizeClasses, weightCaps] = await this.timeAndModeConfig();
    const modes = TRAVEL_MODES.filter(
      (m) => sizeClasses[m].includes(facts.sizeClass) && facts.weightG <= weightCaps[m],
    );
    if (modes.length === 0) return null;
    const rows = await this.db.query(
      legsForShipment,
      facts.originCityId,
      facts.destinationCityId,
      senderId,
      modes,
      facts.windowStart,
      facts.windowEnd,
      BEFORE_ANY_DEPARTURE,
      false,
      leg.tripId,
    );
    const row = rows.find(
      (r) => r.a_stop_id === leg.pickupStopId && r.b_stop_id === leg.deliveryStopId,
    );
    if (row === undefined) return null;
    return {
      departure: departureAt({
        schedArrival: row.a_sched_arrival,
        schedDeparture: row.a_sched_departure,
        estArrival: row.a_est_arrival,
        estDeparture: row.a_est_departure,
      }),
      pickupHaltMinutes: row.a_halt_minutes,
      deliveryHaltMinutes: row.b_halt_minutes,
    };
  }

  private timeAndModeConfig() {
    return Promise.all([
      this.config.get('CFG-MODE-SIZE-CLASSES'),
      this.config.get('CFG-MODE-WEIGHT-CAP'),
      this.config.get('CFG-BOOKING-CUTOFF'),
      this.config.get('CFG-PAY-WINDOW'),
    ]);
  }

  /** OP-16: an ONLINE booking needs departure from A ≥ now + cutoff + pay window (BR-26). */
  private timeGuard(
    row: LegRow,
    paymentMethod: PaymentMethod,
    now: Date,
    cutoffHours: number,
    payWindowMinutes: number,
  ): LegVerdict {
    if (paymentMethod !== 'ONLINE') return 'OK';
    const departure = departureAt({
      schedArrival: row.a_sched_arrival,
      schedDeparture: row.a_sched_departure,
      estArrival: row.a_est_arrival,
      estDeparture: row.a_est_departure,
    });
    const earliest = earliestDeparture(now, true, cutoffHours, payWindowMinutes);
    return departure !== null && departure >= earliest ? 'OK' : 'TOO_SOON';
  }

  /** `CFG-TRAVELER-CUSTODY-VALUE-CAP`; with no value the cap fails closed (OP-1: no legs). */
  private async custodyCapTiers(): Promise<readonly CustodyCapTier[]> {
    try {
      return await this.config.get('CFG-TRAVELER-CUSTODY-VALUE-CAP');
    } catch (error) {
      if (error instanceof ConfigNotSetError) return [];
      throw error;
    }
  }

  /** `SWITCH-CITY-PAIR` per distinct city pair of the rows (scope = the pair's id; no pair row = ON). */
  private async cityPairsOpen(rows: readonly OpenParcelLegRow[]): Promise<Map<string, boolean>> {
    const open = new Map<string, boolean>();
    for (const r of rows) {
      const key = `${r.origin_city_id}:${r.destination_city_id}`;
      if (open.has(key)) continue;
      const pair = await this.network.cityPair(r.origin_city_id, r.destination_city_id);
      open.set(key, pair === null || (await this.switches.isOn('SWITCH-CITY-PAIR', pair.id)));
    }
    return open;
  }

  /** `SERVICE_PAUSED` with every paused switch (`switches`) and the first as `switchKey` (§4.3; cached read). */
  private requireOn(refs: readonly SwitchRef[]): Promise<void> {
    return requireSwitchesOn(this.switches, refs);
  }

  /** `marketplace.match.latency_ms{view}` and `marketplace.match.results{view}` (§19). */
  private report(view: 'shipment' | 'trip', started: number, results: number): void {
    this.metrics.emit('marketplace.match.latency_ms', performance.now() - started, 'Milliseconds', {
      view,
    });
    this.metrics.emit('marketplace.match.results', results, 'Count', { view });
  }
}
