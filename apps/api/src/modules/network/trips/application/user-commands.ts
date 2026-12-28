// The traveler's trip routes (network spec §10.1): own-trip checks (another user's trip → NOT_FOUND), the user
// lock (rank 1, FOR SHARE) the commands assume, provider work outside the transaction, and the response shapes.
// In P3 there are no bookings, so edits pass `hasLiveBooking: false` (§4.4); from P4 these routes go through
// marketplace P4-11.
import type {
  Actor,
  TravelMode,
  TripCancelReason,
  TripDelayReason,
  TripDelayResponse,
  TripResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { stopView, TripRecords } from './trip-records.js';
import { TripReads } from './trip-reads.js';
import { type TripPatch, Trips } from './trips.js';

@Injectable()
export class TripUserCommands {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly records: TripRecords,
    private readonly trips: Trips,
    private readonly reads: TripReads,
  ) {}

  async create(userId: string, mode: TravelMode): Promise<TripResponse> {
    const id = await this.trips.create(userId, mode, this.actor(userId));
    return this.reads.get(userId, id);
  }

  async update(userId: string, tripId: string, patch: TripPatch): Promise<TripResponse> {
    await this.records.row(tripId, userId);
    const plan = await this.db.detached(() => this.trips.prepareEdit(tripId, patch));
    await this.db.tx(async () => {
      await this.lockUser(userId);
      await this.trips.edit(tripId, patch, {
        actor: this.actor(userId),
        hasLiveBooking: false,
        plan,
      });
    });
    return this.reads.get(userId, tripId);
  }

  async cancel(
    userId: string,
    tripId: string,
    reason: TripCancelReason,
    note: string | undefined,
  ): Promise<{ status: 'CANCELLED' }> {
    await this.records.row(tripId, userId);
    await this.db.tx(async () => {
      await this.lockUser(userId);
      await this.trips.cancel(tripId, reason, this.actor(userId), note);
    });
    return { status: 'CANCELLED' };
  }

  async delay(
    userId: string,
    tripId: string,
    input: { delayMinutes: number; fromSeq?: number | undefined; reason: TripDelayReason },
  ): Promise<TripDelayResponse> {
    await this.records.row(tripId, userId);
    const stops = await this.trips.delay(tripId, input, this.actor(userId));
    const shortHalt = await this.config.get('CFG-SHORT-HALT-WARN-MINUTES');
    return { stops: stops.map((s) => stopView(s, shortHalt)) };
  }

  actor(userId: string): Actor {
    return { type: 'USER', id: userId };
  }

  private async lockUser(userId: string): Promise<void> {
    await this.db.lockSet([{ table: 'idn_user', keys: [userId], mode: 'share' }]);
  }
}
