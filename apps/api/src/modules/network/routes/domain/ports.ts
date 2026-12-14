// Train-data, routing and ticket-OCR ports (network spec §6.1; INT-06, INT-07, INT-09; architecture §8.14). Vendor
// neutral: the vendors are not chosen (OQ-19), so the fakes and the stub are the only adapters; the sandbox slot is
// filled when a vendor is chosen (§6.2, §16.2). Adapters are thin clients that never run inside a database
// transaction (the NetworkProviders gateway enforces it, adds the timeout and counts every call). Every outcome is a
// result value; an adapter throws only on a network error (the gateway retries that once).
//
// Personal data never goes to the train-data or routing providers: only train numbers, dates and coordinates.

/** A calendar date in India time, `YYYY-MM-DD`. */
export type LocalDate = string;
/** A wall-clock date and time in India time, `YYYY-MM-DDTHH:mm` (no zone; IST is UTC+05:30 all year). */
export type LocalDateTime = string;

export interface GeoPoint {
  readonly lat: number;
  readonly lon: number;
}

/** The provider could not be reached, timed out or failed (counted; callers fall back, §7.1, §12.1). */
export interface ProviderUnavailable {
  readonly kind: 'UNAVAILABLE';
}
/** The provider does not know this train (on this date). */
export interface NotFound {
  readonly kind: 'NOT_FOUND';
}
/** The routing provider has no route between the two points for the mode. */
export interface NoRoute {
  readonly kind: 'NO_ROUTE';
}

export const PROVIDER_UNAVAILABLE: ProviderUnavailable = { kind: 'UNAVAILABLE' };
export const NOT_FOUND: NotFound = { kind: 'NOT_FOUND' };
export const NO_ROUTE: NoRoute = { kind: 'NO_ROUTE' };

/** One scheduled stop: stations the train passes without stopping are never listed (arch §8.2). */
export interface ScheduleStop {
  /** The station code, matched against `rte_place.code` (the code scheme is vendor-dependent, §16.2). */
  readonly stationCode: string;
  /** Null at the train's origin. Includes the day offset (a date-time, not a time of day). */
  readonly arrival: LocalDateTime | null;
  /** Null at the train's destination. */
  readonly departure: LocalDateTime | null;
  readonly haltMinutes: number;
  /** Days after the train's start date (0 at the origin). */
  readonly dayOffset: number;
  /** Route distance from the train's origin, in metres. */
  readonly cumulativeDistanceM: number;
}

export interface TrainSchedule {
  readonly kind: 'SCHEDULE';
  readonly trainNumber: string;
  /** The train's start date at its origin. */
  readonly date: LocalDate;
  readonly stops: readonly ScheduleStop[];
}

export interface RunningStatusStop {
  readonly stationCode: string;
  readonly estArrival: Date | null;
  readonly estDeparture: Date | null;
  /** The train has left this station. */
  readonly actualDeparted: boolean;
}

export interface RunningStatus {
  readonly kind: 'RUNNING_STATUS';
  /** When the provider last updated the position (`network.train_status.lag_seconds`). */
  readonly asOf: Date;
  readonly stops: readonly RunningStatusStop[];
}

export interface RouteDistanceResult {
  readonly kind: 'DISTANCE';
  readonly distanceM: number;
}

/** An uploaded object handed to the OCR provider (INT-09: only the ticket image goes there). */
export interface FileRef {
  readonly objectKey: string;
}

export interface TicketOcrResult {
  readonly kind: 'OCR';
  readonly name?: string;
  readonly date?: LocalDate;
  readonly number?: string;
  readonly origin?: string;
  readonly destination?: string;
  /** 0 … 1; the vendor's scale is mapped onto it (`TICKET_OCR_MIN_CONFIDENCE`, §16.2). */
  readonly confidence: number;
}

/** Shared by every adapter: a stable name for logs. */
interface Adapter {
  readonly name: string;
}

/** Injection token and contract of the train-data adapter (`TRAIN_DATA_ADAPTER`). */
export abstract class TrainDataProvider implements Adapter {
  abstract readonly name: string;
  abstract getSchedule(
    trainNumber: string,
    date: LocalDate,
  ): Promise<TrainSchedule | ProviderUnavailable | NotFound>;
  abstract getRunningStatus(
    trainNumber: string,
    date: LocalDate,
  ): Promise<RunningStatus | ProviderUnavailable | NotFound>;
}

/** Injection token and contract of the routing adapter (`ROUTING_ADAPTER`). */
export abstract class RoutingProvider implements Adapter {
  abstract readonly name: string;
  abstract distance(
    from: GeoPoint,
    to: GeoPoint,
    mode: 'BUS' | 'CAR',
  ): Promise<RouteDistanceResult | ProviderUnavailable | NoRoute>;
}

/** Injection token and contract of the ticket OCR adapter (`TICKET_OCR_ADAPTER`); first caller P3-04. */
export abstract class TicketOcrProvider implements Adapter {
  abstract readonly name: string;
  abstract extract(
    object: FileRef,
    mode: 'TRAIN' | 'BUS',
  ): Promise<TicketOcrResult | ProviderUnavailable>;
}
