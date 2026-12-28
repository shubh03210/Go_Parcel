// Travel Partner profile and settings (network spec §8.1; PD-19, OP-4, OP-24; arch §7.7). `PATCH /me/travel-settings`
// creates the profile on first use and records the rules step and the cash opt-in. Creating the profile and the
// first cash opt-in are refused with SERVICE_PAUSED while `SWITCH-TRAVELER-ONBOARDING` is paused, and need an ACTIVE
// account (RESTRICTED → ACCOUNT_RESTRICTED); everything else is open to existing Travel Partners.
// Locks: the user FOR SHARE (rank 1), then the profile FOR UPDATE (rank 2).
import type { TravelSettingsResponse, TravelSettingsUpdateRequest } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Switches } from '../../../../platform/switches/index.js';
import { AccessAccounts } from '../../../access/contracts/index.js';
import { everPublished } from '../../trips/infrastructure/trips.sql.js';
import {
  insertProfile,
  profileOf,
  updateProfile,
  vehiclesOfOwner,
} from '../infrastructure/travelers.sql.js';

@Injectable()
export class TravelSettings {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly switches: Switches,
    private readonly accounts: AccessAccounts,
  ) {}

  /** `GET /me/travel-settings` (§8.1, OP-4): what the onboarding checklist and `/settings/travel` need. */
  async get(userId: string): Promise<TravelSettingsResponse> {
    const [[profile], published, vehicles] = await Promise.all([
      this.db.query(profileOf, userId),
      this.db.query(everPublished, userId),
      this.db.query(vehiclesOfOwner, userId),
    ]);
    return {
      exists: profile !== undefined,
      cashOptIn: profile?.cash_opt_in ?? false,
      rulesAcceptedAt: profile?.rules_accepted_at?.toISOString() ?? null,
      hasPublishedTrip: published.length > 0,
      vehicles: vehicles.map((v) => ({ id: v.id, status: v.status })),
    };
  }

  /** `PATCH /me/travel-settings` (§8.1). */
  async update(
    userId: string,
    input: TravelSettingsUpdateRequest,
  ): Promise<TravelSettingsResponse> {
    await this.db.tx(async () => {
      // Read before the locks to know which checks apply; a stale read can only ask for a check too many.
      const [before] = await this.db.query(profileOf, userId);
      const creating = before === undefined;
      const firstOptIn = input.cashOptIn === true && (before?.cash_opt_in_at ?? null) === null;
      if (creating || firstOptIn) {
        await this.accounts.requireActive(userId); // rank 1, FOR SHARE
        await requireOnboarding(this.switches);
      } else {
        await this.db.lockSet([{ table: 'idn_user', keys: [userId], mode: 'share' }]);
      }
      const now = this.clock.now();
      if (creating) await this.db.execute(insertProfile, userId, now);
      await this.db.lockSet([{ table: 'trv_traveler_profile', keys: [userId] }]);
      const [locked] = await this.db.query(profileOf, userId);
      if (locked === undefined) throw new Error('profile missing after insert');
      await this.db.execute(
        updateProfile,
        userId,
        now,
        input.cashOptIn ?? null,
        input.rulesAccepted === true,
      );
    });
    return this.get(userId);
  }
}

/**
 * `SWITCH-TRAVELER-ONBOARDING` (cached read, arch §7.7): SERVICE_PAUSED names the switch as `switchKey` too, as the
 * trip publish does (§4.3).
 */
export async function requireOnboarding(switches: Switches): Promise<void> {
  try {
    await switches.requireOn(['SWITCH-TRAVELER-ONBOARDING']);
  } catch (error) {
    if (error instanceof DomainError && error.code === 'SERVICE_PAUSED') {
      throw new DomainError('SERVICE_PAUSED', {
        switches: ['SWITCH-TRAVELER-ONBOARDING'],
        switchKey: 'SWITCH-TRAVELER-ONBOARDING',
      });
    }
    throw error;
  }
}
