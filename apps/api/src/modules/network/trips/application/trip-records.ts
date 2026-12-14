// Shared trip persistence for the trip commands (network spec §3.1, §4, §11.1): loading a trip with its stops,
// capacity and current ticket proof (decrypted for the owner), conditional status changes with their state event,
// the encrypted columns and the onward checks every path to PUBLISHED re-runs (§4.3 steps 3.1, 3.2, 3.6, 3.8).
import {
  type Actor,
  SIZE_CLASSES,
  type SizeClass,
  type TICKET_REJECT_REASONS,
  type TripResponse,
  type TripStatus,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Crypto } from '../../../../platform/crypto/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { Switches } from '../../../../platform/switches/index.js';
import { AccessAccounts, AccessKyc } from '../../../access/contracts/index.js';
import type { CapacityPlan, CapacityUse } from '../domain/trip-rules.js';
import {
  capacityOfTrip,
  currentProof,
  everPublished,
  insertTripStateEvent,
  type ProofRow,
  type StopRow,
  stopsOfTrip,
  transitionTrip,
  tripById,
  type TripRow,
  weightOfTrip,
} from '../infrastructure/trips.sql.js';

export type TripSecretColumn = 'coach_enc' | 'seat_enc' | 'seat_position_enc' | 'pnr_enc';

/** AAD of an encrypted trip column (§4.1, §11.1): `rte_trip.<column>:<tripId>`. */
export const tripContext = (column: TripSecretColumn, tripId: string): string =>
  `rte_trip.${column}:${tripId}`;

/** AAD of the OCR result (§4.5 step 3). */
export const ocrContext = (proofId: string): string => `rte_ticket_proof.ocr_result_enc:${proofId}`;

export interface TripCapacity {
  readonly plan: CapacityPlan;
  readonly use: CapacityUse;
}

export interface LoadedTrip {
  readonly row: TripRow;
  readonly stops: readonly StopRow[];
  readonly capacity: TripCapacity | null;
  readonly proof: ProofRow | null;
}

const toIso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

@Injectable()
export class TripRecords {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly config: Config,
    private readonly outbox: Outbox,
    private readonly switches: Switches,
    private readonly accounts: AccessAccounts,
    private readonly kyc: AccessKyc,
  ) {}

  /** The trip row; `NOT_FOUND` when absent or (with `ownerId`) someone else's — no existence leak (§10.1). */
  async row(tripId: string, ownerId?: string): Promise<TripRow> {
    const [row] = isUuid(tripId) ? await this.db.query(tripById, tripId) : [];
    if (row === undefined || (ownerId !== undefined && row.traveler_id !== ownerId)) {
      throw new DomainError('NOT_FOUND');
    }
    return row;
  }

  async load(tripId: string, ownerId?: string): Promise<LoadedTrip> {
    const row = await this.row(tripId, ownerId);
    const [stops, capacity, [proof]] = await Promise.all([
      this.db.query(stopsOfTrip, tripId),
      this.capacity(tripId),
      this.db.query(currentProof, tripId),
    ]);
    return { row, stops, capacity, proof: proof ?? null };
  }

  async capacity(tripId: string): Promise<TripCapacity | null> {
    const [weight] = await this.db.query(weightOfTrip, tripId);
    if (weight === undefined) return null;
    const rows = await this.db.query(capacityOfTrip, tripId);
    const slots = { S: 0, M: 0, L: 0 } as Record<SizeClass, number>;
    const used = { S: 0, M: 0, L: 0 } as Record<SizeClass, number>;
    for (const r of rows) {
      slots[r.size_class] = r.slots_total;
      used[r.size_class] = r.slots_used;
    }
    return {
      plan: { slots, weightCapG: weight.weight_cap_g },
      use: { slots: used, weightUsedG: weight.weight_used_g },
    };
  }

  async encrypt(
    column: TripSecretColumn,
    tripId: string,
    value: string | null,
  ): Promise<Buffer | null> {
    return value === null
      ? null
      : this.crypto.encrypt(Buffer.from(value, 'utf8'), tripContext(column, tripId));
  }

  async decrypt(
    column: TripSecretColumn,
    tripId: string,
    value: Uint8Array | null,
  ): Promise<string | null> {
    return value === null
      ? null
      : (await this.crypto.decrypt(Buffer.from(value), tripContext(column, tripId))).toString(
          'utf8',
        );
  }

  /**
   * A status change under the caller's FOR UPDATE lock (§3.1): conditional UPDATE from `from`; zero rows →
   * `STATE_CONFLICT` with the current status. Writes the state event in the same transaction.
   */
  async transition(
    tripId: string,
    from: TripStatus,
    to: TripStatus,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    const now = this.clock.now();
    const updated = await this.db.query(transitionTrip, tripId, from, to, now);
    if (updated.length === 0) await this.conflict(tripId);
    await this.stateEvent(tripId, from, to, cause, actor);
  }

  async stateEvent(
    tripId: string,
    from: TripStatus | null,
    to: TripStatus,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    await this.db.execute(
      insertTripStateEvent,
      uuidv7(),
      this.clock.now(),
      tripId,
      from,
      to,
      cause,
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }

  /** Throws `STATE_CONFLICT` with the trip's current status. */
  async conflict(tripId: string): Promise<never> {
    const [row] = await this.db.query(tripById, tripId);
    throw new DomainError('STATE_CONFLICT', { currentStatus: row?.status ?? 'UNKNOWN' });
  }

  /**
   * The onward checks of every path to PUBLISHED (§4.3 steps 3.1, 3.2, 3.6, 3.8; re-run on OCR auto-verify and staff
   * approve, §4.5, §9). Locks the user FOR SHARE (rank 1), so it runs before the trip lock.
   */
  async requirePublishable(
    travelerId: string,
    mode: TripRow['mode'],
    firstDepartureAt: Date | null,
  ): Promise<void> {
    await this.accounts.requireActive(travelerId);
    await this.requireKyc(travelerId);
    await this.requireLeadTime(firstDepartureAt);
    await this.requireSwitches(travelerId, mode);
  }

  /** §4.3 steps 3.1 and 3.2: the account is ACTIVE (user locked FOR SHARE, rank 1) and KYC is VERIFIED. */
  async requireActiveAndKyc(travelerId: string): Promise<void> {
    await this.accounts.requireActive(travelerId);
    await this.requireKyc(travelerId);
  }

  async requireKyc(travelerId: string): Promise<void> {
    const kycStatus = await this.kyc.getKycStatus(travelerId);
    if (kycStatus !== 'VERIFIED') throw new DomainError('KYC_REQUIRED', { kycStatus });
  }

  /** `first_departure_at < now + CFG-TRIP-MIN-LEAD` → `TRIP_TOO_SOON` (§4.3 step 3.6). */
  async requireLeadTime(firstDepartureAt: Date | null): Promise<void> {
    const leadHours = await this.config.get('CFG-TRIP-MIN-LEAD');
    const earliest = this.clock.now().getTime() + leadHours * 3_600_000;
    if (firstDepartureAt === null || firstDepartureAt.getTime() < earliest) {
      throw new DomainError('TRIP_TOO_SOON');
    }
  }

  /** `SWITCH-MODE-<mode>`, and `SWITCH-TRAVELER-ONBOARDING` for a first trip (§4.3 step 3.8, arch §7.7). */
  async requireSwitches(travelerId: string, mode: TripRow['mode']): Promise<void> {
    const first = (await this.db.query(everPublished, travelerId)).length === 0;
    try {
      await this.switches.requireOnTx([
        `SWITCH-MODE-${mode}`,
        ...(first ? (['SWITCH-TRAVELER-ONBOARDING'] as const) : []),
      ]);
    } catch (error) {
      // The kernel names every paused switch (`switches`); §4.3 also names the first as `switchKey`.
      if (error instanceof DomainError && error.code === 'SERVICE_PAUSED') {
        const switches = (error.extra?.['switches'] ?? []) as readonly string[];
        throw new DomainError('SERVICE_PAUSED', { switches, switchKey: switches[0] ?? null });
      }
      throw error;
    }
  }

  /**
   * PENDING_VERIFICATION → PUBLISHED after a ticket verification (OCR or staff, §4.5, §9) with
   * `network.trip.published` and `network.trip.verified`. The caller holds the trip lock and ran the onward checks.
   */
  async publishVerified(
    row: TripRow,
    cause: 'TICKET_AUTO_VERIFIED' | 'TICKET_APPROVED',
    actor: Actor,
  ): Promise<void> {
    await this.transition(row.id, 'PENDING_VERIFICATION', 'PUBLISHED', cause, actor);
    await this.emitPublished(row);
    await this.outbox.emit({
      name: 'network.trip.verified',
      aggregateType: 'rte_trip',
      aggregateId: row.id,
      payload: {
        tripId: row.id,
        travelerId: row.traveler_id,
        by: cause === 'TICKET_AUTO_VERIFIED' ? 'OCR' : 'STAFF',
      },
    });
  }

  async emitPublished(row: TripRow): Promise<void> {
    if (row.first_departure_at === null) throw new Error('a published trip has a first departure');
    await this.outbox.emit({
      name: 'network.trip.published',
      aggregateType: 'rte_trip',
      aggregateId: row.id,
      payload: {
        tripId: row.id,
        travelerId: row.traveler_id,
        mode: row.mode,
        firstDepartureAt: row.first_departure_at.toISOString(),
      },
    });
  }

  /** The owner's view (§4.8): coach and seat decrypted (own data, not logged), the PNR only as `pnrSet`. */
  async ownerView(trip: LoadedTrip, shortHaltMinutes: number): Promise<TripResponse> {
    const { row } = trip;
    const proof = trip.proof;
    return {
      id: row.id,
      mode: row.mode,
      status: row.status,
      trainNumber: row.train_number,
      travelDate: row.travel_date,
      vehicleId: row.vehicle_id,
      coach: await this.decrypt('coach_enc', row.id, row.coach_enc),
      seat: await this.decrypt('seat_enc', row.id, row.seat_enc),
      seatPosition: await this.decrypt('seat_position_enc', row.id, row.seat_position_enc),
      pnrSet: row.pnr_enc !== null,
      cashEnabled: row.cash_enabled,
      distanceReview: row.distance_review,
      firstDepartureAt: toIso(row.first_departure_at),
      lastArrivalAt: toIso(row.last_arrival_at),
      publishedAt: toIso(row.published_at),
      cancelledAt: toIso(row.cancelled_at),
      cancelReason: row.cancel_reason,
      stops: trip.stops.map((s) => stopView(s, shortHaltMinutes)),
      capacity:
        trip.capacity === null
          ? null
          : {
              ...(Object.fromEntries(
                SIZE_CLASSES.map((c) => [
                  c,
                  {
                    total: trip.capacity?.plan.slots[c] ?? 0,
                    used: trip.capacity?.use.slots[c] ?? 0,
                  },
                ]),
              ) as Record<SizeClass, { total: number; used: number }>),
              weightCapG: trip.capacity.plan.weightCapG,
              weightUsedG: trip.capacity.use.weightUsedG,
            },
      ticket:
        proof === null
          ? null
          : {
              proofId: proof.id,
              status: proof.verification_status,
              uploaded: proof.sha256 !== null,
              rejectReason: proof.reject_reason as (typeof TICKET_REJECT_REASONS)[number] | null,
            },
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export function stopView(s: StopRow, shortHaltMinutes: number): TripResponse['stops'][number] {
  return {
    id: s.id,
    seq: s.seq,
    placeId: s.place_id,
    schedArrival: toIso(s.sched_arrival),
    schedDeparture: toIso(s.sched_departure),
    estArrival: toIso(s.est_arrival),
    estDeparture: toIso(s.est_departure),
    haltMinutes: s.halt_minutes,
    shortHalt: s.halt_minutes !== null && s.halt_minutes < shortHaltMinutes,
    cumDistanceM: s.cum_distance_m,
    distanceSource: s.distance_source,
  };
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
