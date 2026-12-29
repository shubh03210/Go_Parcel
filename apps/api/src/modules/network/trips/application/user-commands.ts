// The traveler's trip routes that stay in network (network spec §10.1): create and delay, with own-trip checks
// (another user's trip → NOT_FOUND) and the response shapes. Edit and cancel are marketplace routes since P4-11
// (OP-27): they cancel REQUESTED/OFFERED bookings and call `trips.edit` / `trips.cancel` in the same transaction.
import type {
  Actor,
  TravelMode,
  TripDelayReason,
  TripDelayResponse,
  TripResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { stopView, TripRecords } from './trip-records.js';
import { TripReads } from './trip-reads.js';
import { Trips } from './trips.js';

@Injectable()
export class TripUserCommands {
  constructor(
    private readonly config: Config,
    private readonly records: TripRecords,
    private readonly trips: Trips,
    private readonly reads: TripReads,
  ) {}

  async create(userId: string, mode: TravelMode): Promise<TripResponse> {
    const id = await this.trips.create(userId, mode, this.actor(userId));
    return this.reads.get(userId, id);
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
}
