// Train running status → stop estimates and the delay to report (network spec §12.1; TRIP-005; arch §8.14). Pure.
import { DELAY_MAX_MINUTES } from '@goparcel/contracts';
import type { RunningStatus } from './ports.js';

export interface StatusStop {
  readonly seq: number;
  /** The place's station code; stops without one are never matched. */
  readonly code: string | null;
  readonly schedArrival: Date | null;
  readonly schedDeparture: Date | null;
  readonly estArrival: Date | null;
  readonly estDeparture: Date | null;
}

export interface EstimateUpdate {
  readonly seq: number;
  readonly estArrival: Date | null;
  readonly estDeparture: Date | null;
}

export interface RunningStatusEffect {
  /** Stops whose estimate changed. */
  readonly updates: readonly EstimateUpdate[];
  /**
   * The trip's current delay in whole minutes: the largest delay among the matched stops not yet departed (the last
   * matched stop when every one has departed). Null when no stop matched.
   */
  readonly delayMinutes: number | null;
  /** The first matched stop not yet departed (or the last matched stop): `fromSeq` of the event. */
  readonly fromSeq: number | null;
}

const MINUTE_MS = 60_000;
const sameInstant = (a: Date | null, b: Date | null): boolean =>
  (a === null && b === null) || (a !== null && b !== null && a.getTime() === b.getTime());

/** Delay of one stop: estimate minus schedule, by arrival when both exist, else by departure. */
function delayOf(
  sched: { a: Date | null; d: Date | null },
  est: { a: Date | null; d: Date | null },
) {
  if (sched.a !== null && est.a !== null) return (est.a.getTime() - sched.a.getTime()) / MINUTE_MS;
  if (sched.d !== null && est.d !== null) return (est.d.getTime() - sched.d.getTime()) / MINUTE_MS;
  return null;
}

/**
 * Matches the provider's stops to the trip's by station code and returns the estimate updates and the current delay.
 * A null estimate from the provider leaves the stored one unchanged. Scheduled times are never touched (arch §8.2).
 */
export function runningStatusEffect(
  stops: readonly StatusStop[],
  status: RunningStatus,
): RunningStatusEffect {
  const byCode = new Map(status.stops.map((s) => [s.stationCode, s]));
  const updates: EstimateUpdate[] = [];
  const matched: { seq: number; delay: number | null; departed: boolean }[] = [];
  for (const stop of stops) {
    const live = stop.code === null ? undefined : byCode.get(stop.code);
    if (live === undefined) continue;
    const estArrival = live.estArrival ?? stop.estArrival;
    const estDeparture = live.estDeparture ?? stop.estDeparture;
    if (
      !sameInstant(estArrival, stop.estArrival) ||
      !sameInstant(estDeparture, stop.estDeparture)
    ) {
      updates.push({ seq: stop.seq, estArrival, estDeparture });
    }
    matched.push({
      seq: stop.seq,
      delay: delayOf(
        { a: stop.schedArrival, d: stop.schedDeparture },
        { a: estArrival, d: estDeparture },
      ),
      departed: live.actualDeparted,
    });
  }
  const ahead = matched.filter((m) => !m.departed);
  const last = matched.at(-1);
  const candidates = ahead.length > 0 ? ahead : last === undefined ? [] : [last];
  const delays = candidates.map((c) => c.delay).filter((d): d is number => d !== null);
  return {
    updates,
    delayMinutes: delays.length === 0 ? null : Math.round(Math.max(...delays)),
    fromSeq: candidates[0]?.seq ?? null,
  };
}

/**
 * Whether to emit `network.trip.delay_reported` (§12.1): the delay moved by at least the threshold since the last
 * emitted value (0 before the first), and there is a delay to report (1 … DELAY_MAX_MINUTES; larger is capped).
 */
export function delayToReport(
  current: number | null,
  lastEmitted: number,
  thresholdMinutes: number,
): number | null {
  if (current === null || current < 1) return null;
  const capped = Math.min(current, DELAY_MAX_MINUTES);
  return Math.abs(capped - lastEmitted) >= thresholdMinutes ? capped : null;
}
