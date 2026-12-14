// Job `network.train-status` (network spec §12.1; architecture §8.14; TRIP-005): every TRAIN_STATUS_POLL_MINUTES the
// worker polls the running status of every PUBLISHED, WITHDRAWN or IN_PROGRESS train trip in the window
// [first departure − TRAIN_STATUS_LEAD, last arrival + CFG-TRIP-OVERDUE-GRACE] — every published train trip, because
// network (L3) cannot see bookings (OP-10) — with one provider call per (train number, travel date). Each trip is
// then updated in its own short transaction (trip FOR UPDATE, rank 6): stop estimates matched by station code, and
// when the delay moved by ≥ TRAIN_DELAY_EVENT_THRESHOLD_MINUTES since the last report, one `rte_trip_delay` row
// (RUNNING_STATUS, OUTSIDE_CONTROL, OP-6) and `network.trip.delay_reported`. Provider unavailable → nothing changes
// and the next run retries. No state transitions (IN_PROGRESS comes from P4-05).
import {
  SYSTEM_ACTOR_ID,
  TRAIN_DELAY_EVENT_THRESHOLD_MINUTES,
  TRAIN_STATUS_LEAD,
  TRAIN_STATUS_POLL_MINUTES,
} from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import type { ScheduledJobSpec } from '../../../../platform/sweep/index.js';
import type { RunningStatus } from '../domain/ports.js';
import { delayToReport, runningStatusEffect } from '../domain/running-status.js';
import {
  insertRunningStatusDelay,
  lastRunningStatusDelay,
  lockedTrainTrip,
  setStopEstimate,
  statusStops,
  type TrainTripRow,
  trainTripsInWindow,
} from '../infrastructure/routes.sql.js';
import { NetworkProviders } from './providers.js';

export const TRAIN_STATUS_JOB = 'network.train-status';
const POLLED_STATUSES = new Set(['PUBLISHED', 'WITHDRAWN', 'IN_PROGRESS']);
const HOUR_MS = 60 * 60 * 1000;

export interface TrainStatusRun {
  /** (train, date) groups in the window = provider calls made. */
  readonly groups: number;
  /** Groups whose provider call failed or did not know the train. */
  readonly unavailable: number;
  readonly tripsUpdated: number;
  readonly delaysReported: number;
}

@Injectable()
export class TrainStatus implements ScheduledJobSpec {
  readonly name = TRAIN_STATUS_JOB;
  readonly cron = `*/${String(TRAIN_STATUS_POLL_MINUTES)} * * * *`;
  private readonly logger = new Logger('TrainStatus');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly outbox: Outbox,
    private readonly providers: NetworkProviders,
  ) {}

  async run(): Promise<void> {
    await this.poll();
  }

  /** One poll; outside any transaction (provider calls first, then one short transaction per trip). */
  async poll(): Promise<TrainStatusRun> {
    const now = this.clock.now();
    const graceHours = await this.config.get('CFG-TRIP-OVERDUE-GRACE');
    const trips = await this.db.query(
      trainTripsInWindow,
      new Date(now.getTime() + TRAIN_STATUS_LEAD),
      new Date(now.getTime() - graceHours * HOUR_MS),
    );
    const groups = new Map<string, TrainTripRow[]>();
    for (const trip of trips) {
      const key = `${trip.train_number}|${trip.travel_date}`;
      groups.set(key, [...(groups.get(key) ?? []), trip]);
    }
    let unavailable = 0;
    let tripsUpdated = 0;
    let delaysReported = 0;
    for (const group of groups.values()) {
      const first = group[0];
      if (first === undefined) continue;
      const status = await this.providers.getRunningStatus(first.train_number, first.travel_date);
      if (status.kind !== 'RUNNING_STATUS') {
        unavailable += 1;
        continue;
      }
      this.metrics.emit(
        'network.train_status.lag_seconds',
        Math.max(0, (this.clock.now().getTime() - status.asOf.getTime()) / 1000),
        'Seconds',
      );
      for (const trip of group) {
        try {
          const result = await this.db.tx(() => this.applyToTrip(trip.id, status));
          if (result.updated) tripsUpdated += 1;
          if (result.reported) delaysReported += 1;
        } catch (error) {
          // One trip's failure must not stop the others; the next run retries it.
          this.logger.warn(
            `trip ${trip.id}: running status not applied: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    return { groups: groups.size, unavailable, tripsUpdated, delaysReported };
  }

  private async applyToTrip(
    tripId: string,
    status: RunningStatus,
  ): Promise<{ updated: boolean; reported: boolean }> {
    await this.db.lockSet([{ table: 'rte_trip', keys: [tripId] }]);
    const [trip] = await this.db.query(lockedTrainTrip, tripId);
    if (trip === undefined || trip.mode !== 'TRAIN' || !POLLED_STATUSES.has(trip.status)) {
      return { updated: false, reported: false };
    }
    const stops = await this.db.query(statusStops, tripId);
    const effect = runningStatusEffect(
      stops.map((s) => ({
        seq: s.seq,
        code: s.code,
        schedArrival: s.sched_arrival,
        schedDeparture: s.sched_departure,
        estArrival: s.est_arrival,
        estDeparture: s.est_departure,
      })),
      status,
    );
    const now = this.clock.now();
    for (const update of effect.updates) {
      await this.db.execute(
        setStopEstimate,
        tripId,
        update.seq,
        update.estArrival,
        update.estDeparture,
        now,
      );
    }
    const [last] = await this.db.query(lastRunningStatusDelay, tripId);
    const delayMinutes = delayToReport(
      effect.delayMinutes,
      last?.delay_minutes ?? 0,
      TRAIN_DELAY_EVENT_THRESHOLD_MINUTES,
    );
    if (delayMinutes === null || effect.fromSeq === null) {
      return { updated: effect.updates.length > 0, reported: false };
    }
    await this.db.execute(
      insertRunningStatusDelay,
      uuidv7(),
      now,
      tripId,
      effect.fromSeq,
      delayMinutes,
      SYSTEM_ACTOR_ID,
    );
    await this.outbox.emit({
      name: 'network.trip.delay_reported',
      aggregateType: 'rte_trip',
      aggregateId: tripId,
      payload: {
        tripId,
        fromSeq: effect.fromSeq,
        delayMinutes,
        reason: 'OUTSIDE_CONTROL',
        source: 'RUNNING_STATUS',
      },
    });
    return { updated: effect.updates.length > 0, reported: true };
  }
}
