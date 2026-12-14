// `FakeRoutingAdapter` (ROUTING_ADAPTER=fake; network spec §6.2, §16.1, OP-23): deterministic road distance =
// great-circle distance × 1.25, except for the "no route" pairs of the fixture, which exercise the city-pair fallback
// (§7.1). Every call is recorded (tests count provider calls, T-NET-03).
import {
  type GeoPoint,
  NO_ROUTE,
  type NoRoute,
  PROVIDER_UNAVAILABLE,
  type ProviderUnavailable,
  type RouteDistanceResult,
  RoutingProvider,
} from '../domain/ports.js';
import { FIXTURE_NO_ROUTE } from './fake-fixtures.js';

/** Fake road distance = great-circle × this. */
export const FAKE_ROAD_FACTOR = 1.25;
const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle (haversine) distance in metres. */
export function greatCircleM(a: GeoPoint, b: GeoPoint): number {
  const rad = (deg: number): number => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

const pointKey = (p: GeoPoint): string => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;

export interface FakeRoutingCall {
  readonly from: GeoPoint;
  readonly to: GeoPoint;
  readonly mode: 'BUS' | 'CAR';
}

export class FakeRoutingAdapter extends RoutingProvider {
  readonly name = 'fake';
  readonly calls: FakeRoutingCall[] = [];
  private readonly noRoute = new Set<string>();
  private unavailable = false;
  private hanging = false;

  constructor(noRoute: typeof FIXTURE_NO_ROUTE = FIXTURE_NO_ROUTE) {
    super();
    for (const [from, to] of noRoute) this.addNoRoute(from, to);
  }

  /** Tests: no route from `from` to `to` (one direction). */
  addNoRoute(from: GeoPoint, to: GeoPoint): void {
    this.noRoute.add(`${pointKey(from)}>${pointKey(to)}`);
  }

  setUnavailable(on: boolean): void {
    this.unavailable = on;
  }

  /** Tests: every call hangs (never answers) while on. */
  setHanging(on: boolean): void {
    this.hanging = on;
  }

  distance(
    from: GeoPoint,
    to: GeoPoint,
    mode: 'BUS' | 'CAR',
  ): Promise<RouteDistanceResult | ProviderUnavailable | NoRoute> {
    this.calls.push({ from, to, mode });
    if (this.hanging) return new Promise<never>(() => undefined);
    if (this.unavailable) return Promise.resolve(PROVIDER_UNAVAILABLE);
    if (this.noRoute.has(`${pointKey(from)}>${pointKey(to)}`)) return Promise.resolve(NO_ROUTE);
    return Promise.resolve({
      kind: 'DISTANCE',
      distanceM: Math.round(greatCircleM(from, to) * FAKE_ROAD_FACTOR),
    });
  }
}
