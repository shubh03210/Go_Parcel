// Pure matching rules (marketplace spec §4; MATCH-001, MATCH-002, PD-10, PD-24, PD-25, PD-50). No I/O, no clock.
import { MATCH_SORTS, type MatchSort, RESULT_KEY_PATTERN } from '@goparcel/contracts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

interface StopTimes {
  readonly schedArrival: Date | null;
  readonly schedDeparture: Date | null;
  readonly estArrival: Date | null;
  readonly estDeparture: Date | null;
}

/** Rule 3: arrival at B is the latest estimate where one exists, otherwise the schedule. */
export function arrivalAt(stop: StopTimes): Date | null {
  return stop.estArrival ?? stop.schedArrival;
}

/** Rule 4 (PD-01): departure from A is the earlier of the schedule and the latest estimate. */
export function departureAt(stop: StopTimes): Date | null {
  if (stop.schedDeparture === null) return stop.estDeparture;
  if (stop.estDeparture === null) return stop.schedDeparture;
  return stop.estDeparture < stop.schedDeparture ? stop.estDeparture : stop.schedDeparture;
}

/**
 * Rule 4 with OP-16: the earliest departure from A a new booking may have. Cash: `now + CFG-BOOKING-CUTOFF`; online:
 * also the pay window, because an online booking accepted later than that can never be paid in time (BR-26).
 */
export function earliestDeparture(
  now: Date,
  online: boolean,
  cutoffHours: number,
  payWindowMinutes: number,
): Date {
  return new Date(
    now.getTime() + cutoffHours * HOUR_MS + (online ? payWindowMinutes * MINUTE_MS : 0),
  );
}

/** PD-24: a halt below `CFG-SHORT-HALT-WARN-MINUTES` at either stop (no halt known = not short). */
export function isShortHalt(
  pickupHalt: number | null,
  deliveryHalt: number | null,
  warnMinutes: number,
): boolean {
  return (
    (pickupHalt !== null && pickupHalt < warnMinutes) ||
    (deliveryHalt !== null && deliveryHalt < warnMinutes)
  );
}

export interface CustodyCapTier {
  readonly minCompletedDeliveries: number;
  readonly capPaise: number;
}

/** Rule 9 (PD-10, PD-25): the last tier whose minimum the traveler's completed deliveries reach; 0 without tiers. */
export function custodyCap(tiers: readonly CustodyCapTier[], completedCount: number): number {
  let cap = 0;
  for (const tier of [...tiers].sort(
    (x, y) => x.minCompletedDeliveries - y.minCompletedDeliveries,
  )) {
    if (tier.minCompletedDeliveries <= completedCount) cap = tier.capPaise;
  }
  return cap;
}

/** Rule 9: headroom for the declared value — live exposure plus this parcel within the cap. */
export function withinCustodyCap(
  exposurePaise: number,
  declaredValuePaise: number,
  capPaise: number,
): boolean {
  return exposurePaise + declaredValuePaise <= capPaise;
}

/** `<id>.<pickupStopId>.<deliveryStopId>` (OP-18). */
export function resultKeyOf(id: string, pickupStopId: string, deliveryStopId: string): string {
  return `${id}.${pickupStopId}.${deliveryStopId}`;
}

export function parseResultKey(
  key: string,
): { id: string; pickupStopId: string; deliveryStopId: string } | null {
  if (!RESULT_KEY_PATTERN.test(key)) return null;
  const [id, pickupStopId, deliveryStopId] = key.split('.') as [string, string, string];
  return { id, pickupStopId, deliveryStopId };
}

/** The ranking facts of one result (MATCH-002). */
export interface RankFacts {
  readonly arrival: Date;
  readonly marks: number;
  readonly ratingCount: number;
  readonly ratingSum: number;
  readonly pricePaise: number;
  readonly publishedAt: Date | null;
  readonly resultKey: string;
}

type Comparator = (x: RankFacts, y: RankFacts) => number;

const byArrival: Comparator = (x, y) => x.arrival.getTime() - y.arrival.getTime();
/** Fewer non-voided marks in the window first (the reliability score, OP-19). */
const byReliability: Comparator = (x, y) => x.marks - y.marks;
/** Higher average first; unrated after rated. Compared exactly (cross-multiplied), not on the rounded average. */
const byRating: Comparator = (x, y) => {
  if (x.ratingCount === 0 || y.ratingCount === 0) {
    return (x.ratingCount === 0 ? 1 : 0) - (y.ratingCount === 0 ? 1 : 0);
  }
  return y.ratingSum * x.ratingCount - x.ratingSum * y.ratingCount;
};
const byPrice: Comparator = (x, y) => x.pricePaise - y.pricePaise;
/** Earliest published first; unknown last. */
const byPublished: Comparator = (x, y) => {
  if (x.publishedAt === null || y.publishedAt === null) {
    return (x.publishedAt === null ? 1 : 0) - (y.publishedAt === null ? 1 : 0);
  }
  return x.publishedAt.getTime() - y.publishedAt.getTime();
};
const byKey: Comparator = (x, y) =>
  x.resultKey < y.resultKey ? -1 : x.resultKey > y.resultKey ? 1 : 0;

const chain =
  (...comparators: Comparator[]): Comparator =>
  (x, y) => {
    for (const compare of comparators) {
      const result = compare(x, y);
      if (result !== 0) return result;
    }
    return 0;
  };

/**
 * MATCH-002, PD-50 (§4.2): `arrival` = arrival, reliability, rating, published, key; `rating` = rating first, then the
 * same; `price` = price first, then the same. The result key makes ties stable. No paid placement.
 */
export const MATCH_ORDER: Readonly<Record<MatchSort, Comparator>> = {
  arrival: chain(byArrival, byReliability, byRating, byPublished, byKey),
  rating: chain(byRating, byArrival, byReliability, byPublished, byKey),
  price: chain(byPrice, byArrival, byReliability, byRating, byPublished, byKey),
};

/** Traveler view (§4.4): earliest arrival at B, then the parcel's publish time, then the key. */
export const OPEN_PARCEL_ORDER: Comparator = chain(byArrival, byPublished, byKey);

/** A page position in a sorted list, opaque to the client (arch §9.1 cursor pagination). */
export function encodeCursor(view: MatchSort | 'open', offset: number): string {
  return Buffer.from(JSON.stringify({ v: view, o: offset }), 'utf8').toString('base64url');
}

/** Null when the cursor is malformed or was issued for another sort. */
export function decodeCursor(cursor: string, view: MatchSort | 'open'): number | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { v, o } = parsed as { v?: unknown; o?: unknown };
    const known = v === 'open' || (MATCH_SORTS as readonly unknown[]).includes(v);
    if (!known || v !== view || typeof o !== 'number' || !Number.isInteger(o) || o < 0) return null;
    return o;
  } catch {
    return null;
  }
}
