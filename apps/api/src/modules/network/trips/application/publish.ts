// Trip publish (network spec §4.3; TRIP-001 workflow 2–4; arch §7.7, §8.1, §8.2; P3-04). Order of checks — the first
// failure wins and the whole transaction rolls back:
//   (route guard: SUSPENDED → ACCOUNT_SUSPENDED) → distance resolution OUTSIDE the transaction → in `db.tx`:
//   access.requireActive (rank 1) → KYC → profile (rank 2, share) + car vehicle (share) → trip FOR UPDATE (rank 6),
//   DRAFT → completeness → TICKET_REQUIRED → TRIP_TOO_SOON → insurance (car) → switches (direct read) →
//   distance apply → status change (23P01 → TRIP_OVERLAP) → outbox.
import type { Actor, TripPublishResponse } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { RouteDistance } from '../../routes/application/route-distance.js';
import { istDate } from '../domain/trip-rules.js';
import { insuranceExpiry, tripById } from '../infrastructure/trips.sql.js';
import { TripRecords } from './trip-records.js';
import { Trips } from './trips.js';

@Injectable()
export class TripPublisher {
  constructor(
    private readonly db: Db,
    private readonly metrics: Metrics,
    private readonly records: TripRecords,
    private readonly trips: Trips,
    private readonly distance: RouteDistance,
  ) {}

  /** `POST /trips/{id}/publish`: the traveler's own trip (else `NOT_FOUND`). */
  async publish(travelerId: string, tripId: string, actor: Actor): Promise<TripPublishResponse> {
    const before = await this.records.row(tripId, travelerId);
    let outcome = 'ERROR';
    try {
      // Step 2: provider calls and the segment cache, never inside a transaction (§7.1; the HTTP request's
      // idempotency transaction is left with `detached`).
      const distance = await this.db.detached(() => this.distance.resolve(tripId));
      const result = await this.db.tx(async () => {
        await this.records.requireActiveAndKyc(travelerId);
        await this.db.lockSet([
          { table: 'trv_traveler_profile', keys: [travelerId], mode: 'share' },
          ...(before.mode === 'CAR' && before.vehicle_id !== null
            ? [{ table: 'trv_vehicle', keys: [before.vehicle_id], mode: 'share' as const }]
            : []),
          { table: 'rte_trip', keys: [tripId] },
        ]);
        const trip = await this.records.load(tripId, travelerId);
        const { row } = trip;
        if (row.status !== 'DRAFT' || row.vehicle_id !== before.vehicle_id) {
          throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
        }

        const errors = await this.trips.completeness(trip);
        if (errors.length > 0) throw new DomainError('VALIDATION_FAILED', { errors });
        const proof = trip.proof;
        const ticketed = row.mode === 'TRAIN' || row.mode === 'BUS';
        if (
          ticketed &&
          (proof === null ||
            proof.sha256 === null ||
            (proof.verification_status !== 'PENDING' && proof.verification_status !== 'VERIFIED'))
        ) {
          throw new DomainError('TICKET_REQUIRED');
        }

        const firstDeparture = trip.stops[0]?.sched_departure ?? null;
        const lastArrival = trip.stops.at(-1)?.sched_arrival ?? null;
        await this.records.requireLeadTime(firstDeparture);
        if (row.mode === 'CAR' && row.vehicle_id !== null && lastArrival !== null) {
          // OP-13: the insurance must be valid on every date of the trip.
          const [insurance] = await this.db.query(insuranceExpiry, row.vehicle_id);
          if (
            insurance?.expires_on === null ||
            insurance?.expires_on === undefined ||
            insurance.expires_on < istDate(lastArrival)
          ) {
            throw new DomainError('VEHICLE_INSURANCE_EXPIRED');
          }
        }
        await this.records.requireSwitches(travelerId, row.mode);

        const applied = await this.distance.apply(tripId, distance);
        await this.trips.writeSchedule(tripId);

        const direct = !ticketed || proof?.verification_status === 'VERIFIED';
        await this.trips.overlapAware(() =>
          this.records.transition(tripId, 'DRAFT', 'PENDING_VERIFICATION', 'SUBMITTED', actor),
        );
        if (direct) {
          await this.records.transition(
            tripId,
            'PENDING_VERIFICATION',
            'PUBLISHED',
            ticketed ? 'TICKET_AUTO_VERIFIED' : 'NO_TICKET_NEEDED',
            actor,
          );
          const [published] = await this.db.query(tripById, tripId);
          if (published !== undefined) await this.records.emitPublished(published);
        }
        return {
          status: direct ? ('PUBLISHED' as const) : ('PENDING_VERIFICATION' as const),
          distanceReview: applied.distanceReview,
        };
      });
      outcome = result.status;
      return result;
    } catch (error) {
      if (error instanceof DomainError) outcome = error.code;
      throw error;
    } finally {
      this.metrics.emit('network.trip.publish_total', 1, 'Count', {
        mode: before.mode,
        outcome,
      });
    }
  }
}
