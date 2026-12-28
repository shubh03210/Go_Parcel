// Trip rules without I/O (network spec §3.1, §4.1, §4.2, §4.4, §4.5; TRIP-001, TRIP-003, TRIP-006): stop
// normalisation, per-field draft validation, publish completeness, the edit policy and the state machine table.
// Unit-tested directly (T-TRP-28, T-TRP-32) and used by the trip commands.
import {
  COACH_PATTERN,
  GENERAL_COACH,
  PNR_PATTERN,
  SIZE_CLASSES,
  type SizeClass,
  TRAIN_NUMBER_PATTERN,
  type TravelMode,
  type TripStatus,
} from '@goparcel/contracts';

/** India Standard Time, UTC+05:30 (no daylight saving): `travel_date` and insurance dates are IST dates. */
const IST_OFFSET_MS = 330 * 60_000;

/** The IST calendar date (YYYY-MM-DD) of an instant. */
export function istDate(at: Date): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export interface FieldError {
  readonly path: string;
  readonly code: string;
}

/** A stop as stored (`rte_trip_stop`), before distance. */
export interface StopPlan {
  readonly placeId: string;
  readonly schedArrival: Date | null;
  readonly schedDeparture: Date | null;
  readonly haltMinutes: number | null;
}

export interface StopInput {
  readonly placeId: string;
  readonly schedArrival?: string | null | undefined;
  readonly schedDeparture?: string | null | undefined;
  readonly haltMinutes?: number | null | undefined;
}

const at = (iso: string | null | undefined): Date | null =>
  iso === null || iso === undefined ? null : new Date(iso);
const plusMinutes = (date: Date, minutes: number): Date =>
  new Date(date.getTime() + minutes * 60_000);

/**
 * Stops as the server stores them (§4.1, arch §8.2): bus and car `sched_departure = sched_arrival + halt` (the
 * client's departure is ignored); a train keeps the schedule's departure, the origin's missing arrival is its
 * departure, the destination's missing departure is its arrival plus halt, and a missing halt is the gap.
 */
export function planStops(mode: TravelMode, input: readonly StopInput[]): StopPlan[] {
  return input.map((stop) => {
    const halt = stop.haltMinutes ?? null;
    if (mode !== 'TRAIN') {
      const arrival = at(stop.schedArrival);
      return {
        placeId: stop.placeId,
        schedArrival: arrival,
        schedDeparture: arrival === null ? null : plusMinutes(arrival, halt ?? 0),
        haltMinutes: halt,
      };
    }
    const givenArrival = at(stop.schedArrival);
    const givenDeparture = at(stop.schedDeparture);
    const arrival = givenArrival ?? givenDeparture;
    const departure = givenDeparture ?? (arrival === null ? null : plusMinutes(arrival, halt ?? 0));
    const gap =
      arrival !== null && departure !== null
        ? Math.round((departure.getTime() - arrival.getTime()) / 60_000)
        : null;
    return {
      placeId: stop.placeId,
      schedArrival: arrival,
      schedDeparture: departure,
      haltMinutes: halt ?? (gap !== null && gap >= 0 ? gap : null),
    };
  });
}

/**
 * Per-field checks of a stop list at autosave (§4.1: format, master-list membership, ordering; never completeness):
 * unknown or inactive place, a place twice, departure before arrival, arrivals not strictly increasing.
 */
export function stopListErrors(
  stops: readonly StopPlan[],
  knownPlaceIds: ReadonlySet<string>,
): FieldError[] {
  const errors: FieldError[] = [];
  const seen = new Set<string>();
  let previous: StopPlan | null = null;
  for (const [i, stop] of stops.entries()) {
    const path = `stops[${String(i)}]`;
    if (!knownPlaceIds.has(stop.placeId))
      errors.push({ path: `${path}.placeId`, code: 'unknown_place' });
    else if (seen.has(stop.placeId)) errors.push({ path: `${path}.placeId`, code: 'duplicate' });
    seen.add(stop.placeId);
    if (
      stop.schedArrival !== null &&
      stop.schedDeparture !== null &&
      stop.schedDeparture < stop.schedArrival
    ) {
      errors.push({ path: `${path}.schedDeparture`, code: 'before_arrival' });
    }
    if (previous !== null && stop.schedArrival !== null) {
      const before = previous.schedDeparture ?? previous.schedArrival;
      if (
        (previous.schedArrival !== null && stop.schedArrival <= previous.schedArrival) ||
        (before !== null && stop.schedArrival < before)
      ) {
        errors.push({ path: `${path}.schedArrival`, code: 'not_increasing' });
      }
    }
    if (stop.schedArrival !== null) previous = stop;
  }
  return errors;
}

export interface CapacityPlan {
  readonly slots: Readonly<Record<SizeClass, number>>;
  readonly weightCapG: number;
}

export interface CapacityUse {
  readonly slots: Readonly<Record<SizeClass, number>>;
  readonly weightUsedG: number;
}

/**
 * Capacity checks (§4.1, §4.4): a class with slots must be allowed for the mode (`class_not_allowed`), the weight
 * cap at most the mode cap (`above_mode_cap`), and nothing below what is reserved (`below_reserved`).
 */
export function capacityErrors(
  capacity: CapacityPlan,
  allowedClasses: readonly SizeClass[],
  modeWeightCapG: number,
  used: CapacityUse | null,
): FieldError[] {
  const errors: FieldError[] = [];
  for (const sizeClass of SIZE_CLASSES) {
    const total = capacity.slots[sizeClass];
    if (total > 0 && !allowedClasses.includes(sizeClass)) {
      errors.push({ path: `capacity.${sizeClass}`, code: 'class_not_allowed' });
    } else if (used !== null && total < used.slots[sizeClass]) {
      errors.push({ path: `capacity.${sizeClass}`, code: 'below_reserved' });
    }
  }
  if (capacity.weightCapG > modeWeightCapG) {
    errors.push({ path: 'capacity.weightCapG', code: 'above_mode_cap' });
  } else if (used !== null && capacity.weightCapG < used.weightUsedG) {
    errors.push({ path: 'capacity.weightCapG', code: 'below_reserved' });
  }
  return errors;
}

/** Everything §4.2 looks at, decrypted. */
export interface TripFactsForPublish {
  readonly mode: TravelMode;
  readonly trainNumber: string | null;
  readonly travelDate: string | null;
  readonly coach: string | null;
  readonly seat: string | null;
  readonly seatPosition: string | null;
  readonly pnrSet: boolean;
  readonly vehicleVerified: boolean;
  readonly stops: readonly (StopPlan & { readonly cityId: string })[];
  readonly capacity: CapacityPlan | null;
}

export interface PublishLimits {
  readonly allowedClasses: readonly SizeClass[];
  readonly modeWeightCapG: number;
  readonly shortHaltMinutes: number;
}

/**
 * Publish completeness (§4.2; checked at publish and when a submitted trip is edited, never at autosave). Returns
 * every failing path. The ticket (`TICKET_REQUIRED`) is checked after these by the caller.
 */
export function completenessErrors(trip: TripFactsForPublish, limits: PublishLimits): FieldError[] {
  const errors: FieldError[] = [];
  const { stops } = trip;
  if (stops.length < 2) {
    errors.push({ path: 'stops', code: 'too_few' });
  } else {
    const origin = stops[0];
    const destination = stops[stops.length - 1];
    if (
      origin !== undefined &&
      destination !== undefined &&
      (origin.placeId === destination.placeId || origin.cityId === destination.cityId)
    ) {
      errors.push({ path: 'stops', code: 'same_origin_destination' });
    }
  }
  for (const [i, stop] of stops.entries()) {
    const path = `stops[${String(i)}]`;
    if (stop.schedArrival === null) errors.push({ path: `${path}.schedArrival`, code: 'required' });
    if (stop.schedDeparture === null)
      errors.push({ path: `${path}.schedDeparture`, code: 'required' });
    if (trip.mode === 'CAR' && (stop.haltMinutes ?? 0) < limits.shortHaltMinutes) {
      errors.push({ path: `${path}.haltMinutes`, code: 'below_minimum' });
    }
  }
  errors.push(
    ...stopListErrors(stops, new Set(stops.map((s) => s.placeId))).filter(
      (e) => e.code !== 'duplicate',
    ),
  );
  if (trip.capacity === null) {
    errors.push({ path: 'capacity', code: 'required' });
  } else {
    if (Object.values(trip.capacity.slots).every((n) => n === 0)) {
      errors.push({ path: 'capacity', code: 'no_slots' });
    }
    if (trip.capacity.weightCapG <= 0)
      errors.push({ path: 'capacity.weightCapG', code: 'required' });
    errors.push(
      ...capacityErrors(trip.capacity, limits.allowedClasses, limits.modeWeightCapG, null),
    );
  }
  if (trip.mode === 'TRAIN') {
    if (trip.trainNumber === null || !TRAIN_NUMBER_PATTERN.test(trip.trainNumber)) {
      errors.push({ path: 'trainNumber', code: 'required' });
    }
    if (trip.travelDate === null) errors.push({ path: 'travelDate', code: 'required' });
    if (!trip.pnrSet) errors.push({ path: 'pnr', code: 'required' });
  }
  if (trip.mode === 'TRAIN' || trip.mode === 'BUS') {
    if (trip.coach === null) errors.push({ path: 'coach', code: 'required' });
    if (trip.mode === 'TRAIN' && trip.coach === GENERAL_COACH) {
      if (trip.seatPosition === null) errors.push({ path: 'seatPosition', code: 'required' });
    } else if (trip.seat === null) {
      errors.push({ path: 'seat', code: 'required' });
    }
  }
  if (trip.mode === 'CAR' && !trip.vehicleVerified) {
    errors.push({ path: 'vehicleId', code: 'vehicle_not_verified' });
  }
  return errors;
}

/** Which fields a patch may carry per mode (§4.1); another mode's field → `not_for_mode`. */
export const MODE_FIELDS: Readonly<Record<TravelMode, readonly string[]>> = {
  TRAIN: ['trainNumber', 'travelDate', 'coach', 'seat', 'seatPosition', 'pnr'],
  BUS: ['coach', 'seat'],
  CAR: ['vehicleId'],
};

export const MODE_SPECIFIC_FIELDS = [
  'trainNumber',
  'travelDate',
  'vehicleId',
  'coach',
  'seat',
  'seatPosition',
  'pnr',
] as const;

/** Format checks the HTTP schema also does, for callers of the command (§4.1 patterns). */
export function formatErrors(patch: {
  readonly trainNumber?: string | null | undefined;
  readonly coach?: string | null | undefined;
  readonly pnr?: string | null | undefined;
}): FieldError[] {
  const errors: FieldError[] = [];
  if (typeof patch.trainNumber === 'string' && !TRAIN_NUMBER_PATTERN.test(patch.trainNumber)) {
    errors.push({ path: 'trainNumber', code: 'invalid_format' });
  }
  if (typeof patch.coach === 'string' && !COACH_PATTERN.test(patch.coach)) {
    errors.push({ path: 'coach', code: 'invalid_format' });
  }
  if (typeof patch.pnr === 'string' && !PNR_PATTERN.test(patch.pnr)) {
    errors.push({ path: 'pnr', code: 'invalid_format' });
  }
  return errors;
}

/** What an edit changes (§4.4), compared with the stored trip. */
export interface EditChanges {
  /** The stop list, a time or a halt. */
  readonly stops: boolean;
  /** `train_number`, `travel_date`, origin or destination, coach, seat, seat position, PNR (§4.5). */
  readonly ticketFields: boolean;
  readonly capacity: 'NONE' | 'INCREASE' | 'DECREASE';
  /** Anything else: `cashEnabled`, `vehicleId`. */
  readonly other: boolean;
}

export type EditDecision =
  | { readonly kind: 'ALLOWED'; readonly reverify: boolean }
  | { readonly kind: 'REFUSED'; readonly code: 'TRIP_LOCKED' | 'STATE_CONFLICT' };

/**
 * The edit table of §4.4. DRAFT: everything. PENDING_VERIFICATION: everything except the ticket fields (those need
 * a new upload, which needs a rejected or re-upload proof → STATE_CONFLICT). PUBLISHED without a live booking:
 * everything; a ticket-field change of a train or bus trip goes back to PENDING_VERIFICATION (OP-8). PUBLISHED with a
 * live booking: only capacity increases (delay is its own command), else `TRIP_LOCKED`. Other statuses: none.
 */
export function editDecision(
  status: TripStatus,
  mode: TravelMode,
  hasLiveBooking: boolean,
  changes: EditChanges,
): EditDecision {
  switch (status) {
    case 'DRAFT':
      return { kind: 'ALLOWED', reverify: false };
    case 'PENDING_VERIFICATION':
      return changes.ticketFields
        ? { kind: 'REFUSED', code: 'STATE_CONFLICT' }
        : { kind: 'ALLOWED', reverify: false };
    case 'PUBLISHED':
      if (
        hasLiveBooking &&
        (changes.stops || changes.ticketFields || changes.other || changes.capacity === 'DECREASE')
      ) {
        return { kind: 'REFUSED', code: 'TRIP_LOCKED' };
      }
      return { kind: 'ALLOWED', reverify: changes.ticketFields && mode !== 'CAR' };
    default:
      return { kind: 'REFUSED', code: 'STATE_CONFLICT' };
  }
}

/** INCREASE when nothing went down and something went up; DECREASE when anything went down. */
export function capacityChange(
  before: CapacityPlan | null,
  after: CapacityPlan | null,
): EditChanges['capacity'] {
  if (after === null) return 'NONE';
  const old: CapacityPlan = before ?? { slots: { S: 0, M: 0, L: 0 }, weightCapG: 0 };
  const pairs: [number, number][] = [
    ...SIZE_CLASSES.map((c): [number, number] => [old.slots[c], after.slots[c]]),
    [old.weightCapG, after.weightCapG],
  ];
  if (pairs.some(([a, b]) => b < a)) return 'DECREASE';
  if (pairs.some(([a, b]) => b > a)) return 'INCREASE';
  return 'NONE';
}

/** Trip commands of §3.1/§5 and the statuses each starts from. */
export const TRIP_TRANSITIONS = {
  submit: { from: ['DRAFT'], to: 'PENDING_VERIFICATION' },
  verify: { from: ['PENDING_VERIFICATION'], to: 'PUBLISHED' },
  reject: { from: ['PENDING_VERIFICATION'], to: 'DRAFT' },
  ticketFieldsChanged: { from: ['PUBLISHED'], to: 'PENDING_VERIFICATION' },
  cancel: { from: ['DRAFT', 'PENDING_VERIFICATION', 'PUBLISHED'], to: 'CANCELLED' },
  withdraw: { from: ['PUBLISHED'], to: 'WITHDRAWN' },
  restore: { from: ['WITHDRAWN'], to: 'PUBLISHED' },
  start: { from: ['PUBLISHED', 'WITHDRAWN'], to: 'IN_PROGRESS' },
  expire: { from: ['PENDING_VERIFICATION', 'PUBLISHED', 'WITHDRAWN'], to: 'EXPIRED' },
  complete: { from: ['IN_PROGRESS'], to: 'COMPLETED' },
} as const satisfies Record<string, { from: readonly TripStatus[]; to: TripStatus }>;

export type TripTransition = keyof typeof TRIP_TRANSITIONS;

export function canTransition(command: TripTransition, from: TripStatus): boolean {
  return (TRIP_TRANSITIONS[command].from as readonly TripStatus[]).includes(from);
}

/** Opaque list cursor: base64url of `<createdAt ISO>|<id>` (platform cursor conventions). */
export function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (iso === undefined || id === undefined) return null;
  const createdAt = new Date(iso);
  if (Number.isNaN(createdAt.getTime()) || !/^[0-9a-f-]{36}$/.test(id)) return null;
  return { createdAt, id };
}

/** What OCR read from a ticket (§4.5 step 3), as the match rules see it. */
export interface TicketRead {
  readonly confidence: number;
  readonly date?: string | undefined;
  readonly number?: string | undefined;
  readonly origin?: string | undefined;
  readonly destination?: string | undefined;
}

/** The trip facts a ticket is compared with (§4.5 step 3). */
export interface TicketTripFacts {
  readonly mode: TravelMode;
  readonly travelDate: string | null;
  readonly trainNumber: string | null;
  readonly origin: { readonly code: string | null; readonly name: string } | null;
  readonly destination: { readonly code: string | null; readonly name: string } | null;
}

/**
 * Per-field comparison of a ticket with its trip (§4.5 step 3; the mismatch hints of the ops ticket queue, backoffice
 * spec §7): date, train number (null for a bus), origin and destination (place code or name), and OCR confidence.
 */
export function ticketMatchHints(
  ocr: TicketRead,
  trip: TicketTripFacts,
  minConfidence: number,
): { dateMatch: boolean; numberMatch: boolean | null; routeMatch: boolean; confident: boolean } {
  const same = (a: string | undefined, b: string | null): boolean =>
    a !== undefined && b !== null && a.trim().toUpperCase() === b.trim().toUpperCase();
  const placeMatches = (
    read: string | undefined,
    place: { readonly code: string | null; readonly name: string } | null,
  ): boolean => place !== null && (same(read, place.code) || same(read, place.name));
  return {
    dateMatch: same(ocr.date, trip.travelDate),
    numberMatch: trip.mode === 'TRAIN' ? same(ocr.number, trip.trainNumber) : null,
    routeMatch:
      placeMatches(ocr.origin, trip.origin) && placeMatches(ocr.destination, trip.destination),
    confident: ocr.confidence >= minConfidence,
  };
}

/** OCR "clear match" (§4.5 step 3) given the name comparison access returned. */
export function isClearMatch(
  ocr: TicketRead,
  trip: TicketTripFacts,
  nameComparison: string,
  minConfidence: number,
): boolean {
  const hints = ticketMatchHints(ocr, trip, minConfidence);
  return (
    hints.confident &&
    hints.dateMatch &&
    hints.numberMatch !== false &&
    hints.routeMatch &&
    (nameComparison === 'MATCH' || nameComparison === 'NOT_PRESENT')
  );
}
