// Platform-share and retained-fee release instructions (money spec §8.3; architecture §8.7 M4, M5, AD-35; P5-06):
// `plan` on the caller's transaction inserts the PLANNED row (rank 14.3) with `ref = release:<bookingId>:<kind>`,
// attempt 1, and emits `money.release.planned` (own event). Submitting it to the provider (`transferHeld`), DONE → E4,
// UNKNOWN / FAILED handling and the sweeper are the release-instruction state machine of P5-06a (§9). Callers: the
// completion sweep (E3 → PLATFORM_SHARE C + G, P7) and online sender cancel with retention (E12 → RETAINED, P7-02).
import {
  type BookingReleaseKind,
  BOOKING_RELEASE_KINDS,
  RELEASE_INSTRUCTION_AGGREGATE,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { insertPayStateEvent } from '../../payments/infrastructure/attempt.sql.js';
import {
  insertReleaseInstruction,
  releaseInstructionOfBooking,
} from '../infrastructure/payable.sql.js';

/** `MoneyReleases.plan` input (money spec §8.3). */
export interface ReleasePlan {
  readonly kind: BookingReleaseKind;
  readonly bookingId: string;
  readonly amountPaise: number;
  /** Why (e.g. `COMPLETED`, `SENDER_CANCEL`); kept in the state event. */
  readonly cause: string;
}

export interface PlannedRelease {
  readonly instructionId: string;
  readonly ref: string;
  /** False when the booking already had an instruction of this kind (returned unchanged). */
  readonly created: boolean;
}

@Injectable()
export class Releases {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
  ) {}

  plan(input: ReleasePlan): Promise<PlannedRelease> {
    if (!(BOOKING_RELEASE_KINDS as readonly string[]).includes(input.kind)) {
      return Promise.reject(new DomainError('VALIDATION_FAILED'));
    }
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      return Promise.reject(new DomainError('VALIDATION_FAILED'));
    }
    return this.db.tx(async () => {
      const id = uuidv7();
      const now = this.clock.now();
      const [inserted] = await this.db.query(
        insertReleaseInstruction,
        id,
        now,
        input.kind,
        input.bookingId,
        input.amountPaise,
      );
      if (inserted === undefined) {
        const [existing] = await this.db.query(
          releaseInstructionOfBooking,
          input.bookingId,
          input.kind,
        );
        if (existing === undefined) throw new Error('release insert conflicted but no row found');
        return { instructionId: existing.id, ref: existing.ref, created: false };
      }
      await this.db.execute(
        insertPayStateEvent,
        uuidv7(),
        now,
        RELEASE_INSTRUCTION_AGGREGATE,
        id,
        null,
        'PLANNED',
        `PLAN:${input.cause}`.slice(0, 120),
        'SYSTEM',
        null,
        RequestContext.requestId() ?? 'none',
      );
      await this.outbox.emit({
        name: 'money.release.planned',
        aggregateType: RELEASE_INSTRUCTION_AGGREGATE,
        aggregateId: id,
        payload: { instructionId: id },
      });
      return { instructionId: id, ref: inserted.ref, created: true };
    });
  }
}
