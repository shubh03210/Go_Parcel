// Train prefill (network spec §4.1, §10.1, OP-4, OP-16; TRIP-001 inputs; INT-06): the schedule's stopping stations
// mapped to master-list stations by station code, with times, halt and cumulative distance. Stations missing from
// the master list are dropped and counted (`network.schedule.dropped_stations_total`); the cumulative distance
// stays measured from the schedule. Provider unavailable → `{ available: false }` (OP-20: the traveler then picks
// stations by hand and the distance falls back at publish).
import { TRAIN_NUMBER_PATTERN, type TrainScheduleResponse } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import type { LocalDateTime } from '../domain/ports.js';
import { stationsByCode } from '../infrastructure/routes.sql.js';
import { NetworkProviders } from './providers.js';

/** A schedule's India-time wall clock as an instant (IST is UTC+05:30 all year). */
export const istInstant = (local: LocalDateTime): string =>
  new Date(`${local}:00+05:30`).toISOString();

@Injectable()
export class TrainScheduleLookup {
  constructor(
    private readonly db: Db,
    private readonly metrics: Metrics,
    private readonly providers: NetworkProviders,
  ) {}

  /** `NOT_FOUND` for a train the provider does not know; `VALIDATION_FAILED` for a malformed number. */
  async lookup(trainNumber: string, date: string): Promise<TrainScheduleResponse> {
    if (!TRAIN_NUMBER_PATTERN.test(trainNumber)) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ path: 'number', code: 'invalid_format' }],
      });
    }
    const schedule = await this.providers.getSchedule(trainNumber, date);
    if (schedule.kind === 'UNAVAILABLE') return { available: false };
    if (schedule.kind === 'NOT_FOUND') throw new DomainError('NOT_FOUND');

    const places = await this.db.query(
      stationsByCode,
      schedule.stops.map((s) => s.stationCode),
    );
    const placeOf = new Map(places.map((p) => [p.code, p.id]));
    const stops = schedule.stops.flatMap((s) => {
      const placeId = placeOf.get(s.stationCode);
      if (placeId === undefined) return [];
      return [
        {
          placeId,
          stationCode: s.stationCode,
          schedArrival: s.arrival === null ? null : istInstant(s.arrival),
          schedDeparture: s.departure === null ? null : istInstant(s.departure),
          haltMinutes: s.haltMinutes,
          cumDistanceM: s.cumulativeDistanceM,
        },
      ];
    });
    const droppedStations = schedule.stops.length - stops.length;
    if (droppedStations > 0) {
      this.metrics.emit('network.schedule.dropped_stations_total', droppedStations, 'Count');
    }
    return { available: true, stops, droppedStations };
  }
}
