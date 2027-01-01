// Stage times (custody spec §4.2; arch §8.9, PD-27, OP-27): pure functions of the trip's stop times. The server clock
// is the only "now"; device times never enter here.
import type { TravelMode } from '@goparcel/contracts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The stop times custody reads from `network.trips.getFacts` (ordered by `seq`). */
export interface StopTimes {
  readonly id: string;
  readonly seq: number;
  readonly schedArrival: Date | null;
  readonly schedDeparture: Date | null;
  readonly estArrival: Date | null;
  readonly estDeparture: Date | null;
}

export interface StageTimeSettings {
  /** `CFG-SEAT-REVEAL-LEAD` (hours). */
  readonly revealLeadHours: number;
  /** `CFG-HANDOVER-SYNC-MINUTES`. */
  readonly syncMinutes: number;
}

export interface StageTimes {
  readonly windowStartsAt: Date;
  readonly seatRevealAt: Date;
  readonly syncDueAt: Date;
}

const later = (a: Date | null, b: Date | null): Date | null =>
  a === null ? b : b === null ? a : a.getTime() >= b.getTime() ? a : b;

function stopOf(stops: readonly StopTimes[], stopId: string): { stop: StopTimes; index: number } {
  const index = stops.findIndex((s) => s.id.toLowerCase() === stopId.toLowerCase());
  const stop = stops[index];
  if (stop === undefined) throw new Error(`stop ${stopId} is not on the trip`);
  return { stop, index };
}

function required(value: Date | null, what: string): Date {
  if (value === null) throw new Error(`the trip stop has no ${what}`);
  return value;
}

/**
 * `window_starts_at`: the scheduled arrival at the stop (first stop: the scheduled departure); the other scheduled
 * time when that one is missing.
 */
export function windowStartsAt(stops: readonly StopTimes[], stopId: string): Date {
  const { stop, index } = stopOf(stops, stopId);
  const primary = index === 0 ? stop.schedDeparture : stop.schedArrival;
  const other = index === 0 ? stop.schedArrival : stop.schedDeparture;
  return required(primary ?? other, 'scheduled time');
}

/**
 * `sync_due_at`: the later of the scheduled and estimated departure from the stop (last stop: arrival) plus
 * `CFG-HANDOVER-SYNC-MINUTES`; arrival when the stop has no departure time.
 */
export function syncDueAt(stops: readonly StopTimes[], stopId: string, syncMinutes: number): Date {
  const { stop, index } = stopOf(stops, stopId);
  const lastStop = index === stops.length - 1;
  const departure = later(stop.schedDeparture, stop.estDeparture);
  const arrival = later(stop.schedArrival, stop.estArrival);
  const base = required(lastStop ? (arrival ?? departure) : (departure ?? arrival), 'time');
  return new Date(base.getTime() + syncMinutes * MINUTE_MS);
}

/**
 * Every time of a new stage round at the stop. `seat_reveal_at` = window − `CFG-SEAT-REVEAL-LEAD`; car trips reveal at
 * the confirmation time (HAND-001: the meeting point is shown after confirmation; OP-27).
 */
export function stageTimes(
  stops: readonly StopTimes[],
  stopId: string,
  mode: TravelMode,
  confirmedAt: Date,
  settings: StageTimeSettings,
): StageTimes {
  const window = windowStartsAt(stops, stopId);
  return {
    windowStartsAt: window,
    seatRevealAt:
      mode === 'CAR'
        ? confirmedAt
        : new Date(window.getTime() - settings.revealLeadHours * HOUR_MS),
    syncDueAt: syncDueAt(stops, stopId, settings.syncMinutes),
  };
}

/**
 * `cur_delivery.expected_arrival_at`: the estimated arrival at the delivery stop if known, else the scheduled one
 * (train: the running-status estimate, arch §8.9); the scheduled departure if the stop has no arrival time.
 */
export function expectedArrivalAt(stops: readonly StopTimes[], deliveryStopId: string): Date {
  const { stop } = stopOf(stops, deliveryStopId);
  return required(stop.estArrival ?? stop.schedArrival ?? stop.schedDeparture, 'arrival time');
}
