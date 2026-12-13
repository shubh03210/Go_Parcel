// First senior administrators (access spec §6.3, OP-14 (c); Plan P2-05): `pnpm --filter api staff:seed`
// (src/staff-seed.ts reads the people interactively and calls this). One transaction, serialised by an advisory
// lock: refuses when an ACTIVE senior administrator already exists or when fewer than two people are given (the
// two-person rule needs two); creates each person ACTIVE with a SENIOR_ADMIN grant whose grantor, approver and
// approval are NULL, and a new TOTP secret, stored encrypted and confirmed by the person's first sign-in code
// (within TOTP_ENROLMENT_WINDOW_HOURS). Audited with actor SYSTEM. The otpauth URIs are returned once, for the
// operator's terminal; they are never logged or stored in plain text.
import { normalizePhoneE164, SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Audit } from '../../../platform/audit/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import {
  activeHolders,
  insertGrant,
  insertStaffUser,
  seedLock,
} from '../infrastructure/staff.sql.js';
import { newTotpSecret, totpSecretContext, totpUri } from './totp.js';

export interface SeedPerson {
  readonly name: string;
  /** As typed; normalised to E.164 (India only). */
  readonly phone: string;
}

export interface SeededPerson {
  readonly staffUserId: string;
  readonly name: string;
  readonly phoneLast4: string;
  /** Shown once to the operator; the person adds it to an authenticator app. */
  readonly otpauthUri: string;
}

/** A refusal of the seed: the message names the rule, never a value. */
export class StaffSeedRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaffSeedRefused';
  }
}

export const MIN_SEED_PEOPLE = 2;

@Injectable()
export class StaffSeed {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly audit: Audit,
  ) {}

  async seed(people: readonly SeedPerson[]): Promise<SeededPerson[]> {
    if (people.length < MIN_SEED_PEOPLE) {
      throw new StaffSeedRefused(
        `at least ${String(MIN_SEED_PEOPLE)} people are needed, so the two-person rule can work`,
      );
    }
    const normalised = people.map((p, i) => {
      const name = p.name.trim();
      if (name.length < 2 || name.length > 80) {
        throw new StaffSeedRefused(`person ${String(i + 1)}: the name must be 2–80 characters`);
      }
      let phone: string | undefined;
      try {
        phone = normalizePhoneE164(p.phone);
      } catch {
        phone = undefined;
      }
      if (phone?.startsWith('+91') !== true) {
        throw new StaffSeedRefused(`person ${String(i + 1)}: not an Indian mobile number`);
      }
      return { name, phone };
    });
    if (new Set(normalised.map((p) => p.phone)).size !== normalised.length) {
      throw new StaffSeedRefused('the same number was given twice');
    }

    const system = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID } as const;
    return this.db.tx(async () => {
      await this.db.query(seedLock);
      const [holders] = await this.db.query(activeHolders, 'SENIOR_ADMIN');
      if ((holders?.n ?? 0) > 0) {
        throw new StaffSeedRefused('an active senior administrator already exists');
      }
      const now = this.clock.now();
      const seeded: SeededPerson[] = [];
      for (const [i, person] of normalised.entries()) {
        const staffUserId = uuidv7({ msecs: now.getTime() });
        const secret = newTotpSecret();
        const [created] = await this.db.query(
          insertStaffUser,
          staffUserId,
          now,
          person.name,
          await this.crypto.encrypt(
            Buffer.from(person.phone, 'utf8'),
            `idn_staff_user.phone_enc:${staffUserId}`,
          ),
          this.crypto.blindIndex('PHONE', person.phone),
          await this.crypto.encrypt(secret, totpSecretContext(staffUserId)),
        );
        if (created === undefined) {
          throw new StaffSeedRefused(
            `person ${String(i + 1)}: this number already has a staff account`,
          );
        }
        await this.db.execute(
          insertGrant,
          uuidv7({ msecs: now.getTime() }),
          now,
          staffUserId,
          'SENIOR_ADMIN',
          null,
          null,
          null,
        );
        await this.audit.record({
          action: 'STAFF_SEED',
          entityType: 'idn_staff_user',
          entityId: staffUserId,
          reasonCode: 'FIRST_SENIOR_ADMINISTRATORS',
          actor: system,
          before: null,
          after: {
            staffUserId,
            status: 'ACTIVE',
            roles: ['SENIOR_ADMIN'],
            phoneLast4: person.phone.slice(-4),
          },
        });
        seeded.push({
          staffUserId,
          name: person.name,
          phoneLast4: person.phone.slice(-4),
          otpauthUri: totpUri(secret, staffUserId),
        });
      }
      return seeded;
    });
  }
}
